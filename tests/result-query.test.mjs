import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const dir = mkdtempSync(join(tmpdir(), 'ggterm-query-'))
const loader = await createModuleLoader()
after(async () => {
  await loader.close()
  rmSync(dir, { recursive: true, force: true })
})
const { app } = await loader.load('electron')
app.getPath = () => dir
const { createResultQueryTool } = await loader.load('/src/main/agent/result-query.ts')
const { saveToolResult } = await loader.load('/src/main/local/tool-results.ts')
const save = async (text, format = 'json') => (await saveToolResult('owner', text, format, false)).resultId
function query(resultId, options = {}, deps = {}, abortSignal) {
  const tool = createResultQueryTool({
    deps: { threadId: 'owner', ...deps }, runGated: action => action.execute()
  })
  return tool.execute({ resultId, ...options }, { toolCallId: 'call', abortSignal })
}

test('line search uses a literal, counts only matching rows for pagination and handles mixed line breaks', async () => {
  const input = 'head\r\nwarn[0].*中文\rskip\nwarn[0].*🙂\nwarn[0].*tail\n'
  const id = await save(input, 'text')
  assert.deepEqual(await query(id, { contains: '[0].*', limit: 2 }), {
    ok: true, resultId: id, total: 5, matched: 3, rows: ['warn[0].*中文', 'warn[0].*🙂'], nextOffset: 2
  })
  assert.deepEqual((await query(id, { contains: '[0].*', offset: 2 })).rows, ['warn[0].*tail'])
  assert.equal((await query(id, { contains: 'missing' })).matched, 0)
  const split = await save('x'.repeat(65535) + '\r\n🙂\n\n', 'text')
  assert.deepEqual((await query(split, { offset: 1 })).rows, ['🙂', ''])
  assert.equal((await query(split)).ok, false)
  assert.deepEqual((await query(split, { contains: '🙂' })).rows, ['🙂'])
})

test('multi-chunk lines match across boundaries without returning a partial line', async () => {
  const line = 'z'.repeat(65536 * 5 - 2) + 'abcdef' + 'z'.repeat(65536)
  const id = await save(line + '\nabc\ndef\nabcdef', 'text')
  const first = await query(id, { contains: 'abcdef' })
  assert.equal(first.ok, false)
  assert.match(first.error, /rawOffset/)
  const second = await query(id, { contains: 'abcdef', offset: 1 })
  assert.equal(second.total, 4)
  assert.equal(second.matched, 2)
  assert.deepEqual(second.rows, ['abcdef'])
  assert.deepEqual((await query(id, { contains: 'c', offset: 1 })).rows, ['abc', 'abcdef'])
})

test('grouping, field selection, own properties, escaped keys and response size survive large nested records', async () => {
  const rows = Array.from({ length: 24000 }, (_, i) => ({ id: i, flag: i % 2 === 0, group: i % 3, body: '稿'.repeat(64) }))
  const resultId = await save(JSON.stringify({ 'x.y': { '*': rows }, meta: { ok: true } }))
  const path = ['x.y', '*']
  assert.deepEqual((await query(resultId, { limit: 1 })).keys, ['x.y'])
  assert.deepEqual((await query(resultId, { path, fields: ['id'], offset: 23998 })).rows, [{ id: 23998 }, { id: 23999 }])
  const page = await query(resultId, { path, limit: 50 })
  assert.ok(page.rows.length > 1 && page.rows.length < 50)
  assert.equal(page.nextOffset, page.rows.length)
  assert.ok(JSON.stringify(page.rows).length <= 3200)
  const groups = await query(resultId, { path, where: { field: 'flag', equals: true }, groupBy: 'group', limit: 2 })
  assert.equal(groups.matched, 12000)
  assert.deepEqual(groups.rows, [{ value: 0, count: 4000 }, { value: 2, count: 4000 }])
  assert.equal(groups.nextOffset, 2)
  assert.equal((await query(resultId, { path, fields: ['toString'] })).ok, false)
  assert.equal((await query(resultId, { path, contains: '稿' })).ok, false)
})

test('protected result scope, invalid JSON, unsafe numeric precision and mixed query modes fail closed', async () => {
  const resultId = await save('[{"n":1}]')
  assert.equal((await query(resultId, {}, { allowLocalExecution: false })).ok, false)
  assert.equal((await query(resultId, { rawOffset: 0 }, { threadId: 'other' })).ok, false)
  assert.equal((await query(resultId, { rawOffset: 0, path: [] })).ok, false)
  const bad = await save('{"leak-me": /not-json/}')
  const invalid = await query(bad)
  assert.equal(invalid.ok, false)
  assert.doesNotMatch(invalid.error, /leak-me|not-json/)
  const unsafe = await save('[{"n":1},{"n":9007199254740993}]')
  assert.equal((await query(unsafe, { limit: 1 })).ok, false)
  assert.match((await query(unsafe, { rawOffset: 0 })).text, /9007199254740993/)
})

test('cancelling a query releases the worker and does not affect the next request', async () => {
  const id = await save('[0' + ',1'.repeat(1500000) + ']')
  for (const useRunSignal of [false, true]) {
    const controller = new AbortController()
    const pending = useRunSignal
      ? query(id, {}, { abortSignal: controller.signal })
      : query(id, {}, {}, controller.signal)
    setTimeout(() => controller.abort(), 1)
    const result = await pending
    assert.equal(result.ok, false)
    assert.match(result.error, /cancel|abort/i)
  }
  assert.equal((await query(id, { limit: 1 })).total, 1500001)
})

test('concurrent queries cap the backlog, free cancelled queue slots and drain without losing capacity', async () => {
  const id = await save('[1]')
  const controller = new AbortController()
  const first = [query(id), query(id)]
  const queued = query(id, {}, {}, controller.signal)
  const waiting = Array.from({ length: 7 }, () => query(id))
  const overflow = query(id)
  controller.abort()
  const replacement = query(id)

  assert.match((await overflow).error, /pending queries/)
  assert.match((await queued).error, /cancel/i)
  for (const reply of await Promise.all([...first, ...waiting, replacement])) {
    assert.deepEqual(reply.rows, [1])
  }
  assert.deepEqual((await query(id)).rows, [1])
})
