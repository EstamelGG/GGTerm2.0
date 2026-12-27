/// <reference types="electron-vite/node" />
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { readToolResultExcerpt, withToolResult } from '../local/tool-results'
import createJsonWorker from './result-query-worker.ts?nodeWorker'
import type { AgentToolExecutor } from './tool-runtime'

const field = z.string().min(1).max(128)
const schema = z.strictObject({
  resultId: z.string().max(64),
  rawOffset: z.number().int().min(0).optional().describe(
    'Read a raw text excerpt by character offset, starting at 0. Use nextRawOffset for the next excerpt. Omit all filters and pagination fields.'
  ),
  contains: z.string().min(1).max(256).optional().describe('Plain text only. Literal, case-sensitive substring of each line.'),
  path: z.array(field).max(10).optional(),
  where: z.object({ field, equals: z.union([z.string().max(256), z.number(), z.boolean(), z.null()]) }).optional(),
  fields: z.array(field).min(1).max(20).optional(),
  groupBy: field.optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(50).optional()
})

export type ResultQuery = z.infer<typeof schema>
export type QueryReply =
  | { ok: true; resultId: string; rows: unknown[]; total: number; matched: number; nextOffset?: number }
  | { ok: true; resultId: string; keys: string[]; totalKeys: number; nextOffset?: number }
  | { ok: false; error: string }

// Limit simultaneous whole-document parses, including across sub-agents.
const queued: Array<() => void> = []
let active = 0
async function queryJson(threadId: string, input: ResultQuery, signal?: AbortSignal): Promise<QueryReply> {
  if (active >= 2) {
    if (queued.length >= 8) throw new Error('Too many pending queries. Wait for a result before retrying.')
    await new Promise<void>((resolve, reject) => {
      const next = () => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }
      function cancel() {
        queued.splice(queued.indexOf(next), 1)
        reject(signal?.reason)
      }
      queued.push(next)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  } else {
    active++
  }
  try {
    signal?.throwIfAborted()
    return await withToolResult(threadId, input.resultId, (file, size) => new Promise<QueryReply>((resolve, reject) => {
      signal?.throwIfAborted()
      const worker = createJsonWorker({
        workerData: { fd: file.fd, size, input },
        resourceLimits: { maxOldGenerationSizeMb: 192 }
      })
      let reply: QueryReply | undefined
      const cancel = () => { void worker.terminate() }
      signal?.addEventListener('abort', cancel, { once: true })
      worker.once('message', value => { reply = value })
      worker.once('error', () => { reply = undefined })
      worker.once('exit', code => {
        signal?.removeEventListener('abort', cancel)
        if (signal?.aborted) reject(signal.reason)
        else if (code !== 0 || !reply) reject(new Error('JSON query could not finish. Use rawOffset or narrow the source.'))
        else resolve(reply)
      })
    }))
  } finally {
    const next = queued.shift()
    if (next) next()
    else active--
  }
}

async function queryText(threadId: string, input: ResultQuery, signal?: AbortSignal) {
  const { resultId, offset = 0, limit = 5, contains } = input
  if (input.path?.length || input.fields || input.where || input.groupBy) {
    throw new Error('Use contains, offset and limit for plain text.')
  }
  return withToolResult(threadId, resultId, async (file, size) => {
    const rows: string[] = []
    let total = 0
    let matched = 0
    let remaining = 3199
    function accept(line: string, matches = !contains || line.includes(contains)) {
      total++
      if (!matches) return
      matched++
      if (matched <= offset || rows.length >= limit || remaining < 0) return
      // Avoid serializing a long line when even its unescaped form cannot fit.
      remaining = line.length > remaining ? -1 : remaining - JSON.stringify(line).length - 1
      if (remaining >= 0) rows.push(line)
      else if (!rows.length) throw new Error('Line too large. Use rawOffset for bounded excerpts.')
    }
    // Even a whole file without newlines must not become a single main-process
    // string. Keep a prefix too long to return and just enough for split matches.
    let prefix = ''
    let suffix = ''
    let found = !contains
    function extend(fragment: string) {
      if (prefix.length < 3200) prefix += fragment.slice(0, 3200 - prefix.length)
      if (contains && !found) {
        const scan = suffix + fragment
        found = scan.includes(contains)
        suffix = contains.length > 1 ? scan.slice(1 - contains.length) : ''
      }
    }
    let lastCR = false
    if (size) {
      const stream = file.createReadStream({ encoding: 'utf8', autoClose: false, end: size - 1, signal })
      for await (const chunk of stream) {
        const data = lastCR && chunk.startsWith('\n') ? chunk.slice(1) : chunk
        lastCR = chunk.endsWith('\r')
        const lines: string[] = data.split(/\r\n?|\n/)
        extend(lines[0]!)
        if (lines.length === 1) continue
        accept(prefix, found)
        prefix = suffix = ''
        found = !contains
        for (let i = 1; i < lines.length - 1; i++) accept(lines[i]!)
        extend(lines.at(-1)!)
      }
    }
    if (prefix || !size) accept(prefix, found)
    const next = offset + rows.length
    return { ok: true, resultId, total, matched, rows, ...(next < matched ? { nextOffset: next } : {}) }
  })
}

async function query(threadId: string, input: ResultQuery, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const { resultId, rawOffset } = input
  if (rawOffset !== undefined) {
    if (Object.keys(input).some(key => key !== 'resultId' && key !== 'rawOffset')) {
      throw new Error('Use rawOffset alone with resultId')
    }
    return { ok: true, resultId, rawOffset, ...await readToolResultExcerpt(threadId, resultId, rawOffset, signal) }
  }
  if (resultId.endsWith('.json')) {
    if (input.contains) throw new Error('Use where for JSON or contains for plain text.')
    return queryJson(threadId, input, signal)
  }
  return queryText(threadId, input, signal)
}

export function createResultQueryTool(executor: AgentToolExecutor): ToolSet[string] {
  return tool({
    description: 'Inspect a complete saved tool result by ID. Use rawOffset for long lines or original numeric text. Object paths list keys. For arrays select fields, filter by equality, group by a field for counts descending, or page with offset and limit. Plain text returns lines filtered by contains.',
    inputSchema: schema,
    execute: async (input, options) => executor.runGated({
      toolName: 'query_tool_result',
      toolCallId: options.toolCallId,
      abortSignal: options.abortSignal,
      callIdentity: input,
      action: '查询会话结果 ' + input.resultId,
      reason: '在本地筛选和统计已保存的工具结果',
      category: 'readonly',
      hostAlias: '本机',
      audit: true,
      execute: async () => {
        const { threadId, allowLocalExecution, abortSignal } = executor.deps
        if (allowLocalExecution === false) return { ok: false, error: 'Local result access is disabled.' }
        const signal = abortSignal && options.abortSignal
          ? AbortSignal.any([abortSignal, options.abortSignal]) : abortSignal ?? options.abortSignal
        try {
          return await query(threadId, schema.parse(input), signal)
        } catch (error) {
          if (signal?.aborted) return { ok: false, error: 'Result query cancelled.' }
          const message = error instanceof Error ? error.message : ''
          return { ok: false, error: error instanceof Error && 'code' in error
            ? 'Result unavailable or invalid in this conversation. Do not automatically rerun the source tool.'
            : message.slice(0, 256) }
        }
      },
      summarize: result => result.ok ? '已查询工具结果' : '工具结果查询失败'
    })
  })
}
