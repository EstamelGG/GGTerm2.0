// One query per worker. Only the owning main process opens and closes the verified
// descriptor, and it keeps it open until this worker has exited, even on abort.
import { readSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import type { ResultQuery, QueryReply } from './result-query'

class QueryError extends Error {}

function get(row: unknown, key: string): unknown {
  if (row !== null && typeof row === 'object' && Object.hasOwn(row, key)) {
    return (row as Record<string, unknown>)[key]
  }
  throw new QueryError('Missing field: ' + key)
}

// A reviver forces V8 to retain source positions for every input field.
// Walk the parsed tree in place, including records skipped by pagination.
function checkNumbers(value: unknown, depth = 0): void {
  if (typeof value === 'number' && (!Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    throw new QueryError('Unsafe numeric precision. Use rawOffset to inspect the original text.')
  }
  if (depth > 256) throw new QueryError('JSON is nested too deeply. Use rawOffset.')
  if (Array.isArray(value)) {
    for (const item of value) checkNumbers(item, depth + 1)
  } else if (value && typeof value === 'object') {
    for (const key in value) checkNumbers((value as Record<string, unknown>)[key], depth + 1)
  }
}

function readJson(fd: number, size: number): unknown {
  const bytes = Buffer.allocUnsafe(size)
  let pos = 0
  while (pos < size) {
    const read = readSync(fd, bytes, pos, size - pos, pos)
    if (!read) throw new QueryError('Result changed during the read.')
    pos += read
  }
  return JSON.parse(bytes.toString('utf8'))
}

function query(fd: number, size: number, input: ResultQuery): QueryReply {
  const { resultId, path = [], offset = 0, limit = 5, fields, groupBy, where } = input
  let data = readJson(fd, size)
  checkNumbers(data)
  for (const key of path) data = get(data, key)
  if (!Array.isArray(data)) {
    if (!data || typeof data !== 'object') throw new QueryError('Select an array or object')
    if (fields || where || groupBy) throw new QueryError('Select an array before projecting, filtering or grouping.')
    const keys = Object.keys(data)
    const page = keys.slice(offset, offset + limit)
    if (JSON.stringify(page).length > 3200) throw new QueryError('Field names exceed the response budget.')
    return { ok: true, resultId, keys: page, totalKeys: keys.length,
      ...(offset + page.length < keys.length ? { nextOffset: offset + page.length } : {}) }
  }
  const rows: unknown[] = []
  let remaining = 3199
  let matched = 0
  let full = false
  function append(value: unknown) {
    remaining -= JSON.stringify(value).length + 1
    if (remaining < 0) {
      if (!rows.length) throw new QueryError('Row too large. Select fewer fields or use rawOffset.')
      full = true
      return
    }
    rows.push(value)
    full = rows.length >= limit
  }
  const counts = new Map<unknown, number>()
  for (const row of data) {
    if (where && get(row, where.field) !== where.equals) continue
    matched++
    if (groupBy) {
      const value = get(row, groupBy)
      if (value !== null && typeof value === 'object') throw new QueryError('Group by a scalar field')
      counts.set(value, (counts.get(value) ?? 0) + 1)
      if (counts.size > 20000) throw new QueryError('Too many groups. Narrow the input first.')
    } else if (matched > offset && !full) {
      append(fields ? Object.fromEntries(fields.map(key => [key, get(row, key)])) : row)
    }
  }
  if (groupBy) {
    const sorted = Array.from(counts, ([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count)
    for (let i = offset; !full && i < sorted.length; i++) append(sorted[i])
  }
  const next = offset + rows.length
  return { ok: true, resultId, total: data.length, matched, rows,
    ...(next < (groupBy ? counts.size : matched) ? { nextOffset: next } : {}) }
}

try {
  parentPort!.postMessage(query(workerData.fd, workerData.size, workerData.input))
} catch (error) {
  // Parser exceptions can quote private source data. Only report controlled messages.
  parentPort!.postMessage({ ok: false, error: error instanceof QueryError
    ? error.message : 'Result unavailable or invalid in this conversation. Do not automatically rerun the source tool.' })
}
