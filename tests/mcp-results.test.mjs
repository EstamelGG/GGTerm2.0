import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, utimesSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

async function fixture(t) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-mcp-results-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  app.getPath = () => dir
  const { createExternalMcpTools } = await load('/src/main/plugins/mcp-agent-tools.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  db.insertThread(createThreadRecord('thread-a', { title: 'test', projectId: null, hostIds: [], localFiles: [], localDirs: [] }, db.getSettings()))
  const executor = (threadId, allowLocalExecution = true) => ({
    deps: { threadId, allowLocalExecution, db },
    authorizeLocalDirectory() {},
    runGated: async options => options.execute()
  })
  async function call(result) {
    const tools = createExternalMcpTools(executor('thread-a'), [{
      name: 'metrics', serverId: 's', serverName: 'srv', readOnly: false,
      callTool: async () => result
    }])
    const tool = tools.mcp_srv_metrics
    const output = await tool.execute({}, { toolCallId: 'test' })
    return (await tool.toModelOutput({ output })).value
  }
  const query = (request, thread = 'thread-a') =>
    createAgentTools(executor(thread)).query_tool_result.execute(request, { toolCallId: 'q' })
  return { call, query, db, load }
}

test('mixed MCP payload is queryable without putting 10,000 rows into model history', async t => {
  const { call, query, db, load } = await fixture(t)
  const rows = Array.from({ length: 10000 }, (_, id) => ({
    id, host: 'h' + (id % 10), failed: id % 2 === 0, detail: 'raw-evidence'
  }))
  const output = await call({
    structuredContent: { rows },
    content: [{ type: 'text', text: '10000 items' }, { type: 'resource_link', uri: 'sample://evidence', name: 'data' }]
  })
  assert.equal(output.delivery, 'file')
  assert.ok(output.resultId)
  assert.deepEqual(output.rows, {
    path: ['structuredContent', 'rows'], rowCount: 10000, firstRowFields: ['id', 'host', 'failed', 'detail']
  })
  assert.ok(JSON.stringify(output).length < 1500)
  assert.doesNotMatch(JSON.stringify(output), /raw-evidence/)
  const file = JSON.parse(readFileSync(output.outputFile, 'utf8'))
  assert.deepEqual(file.structuredContent.rows, rows)
  assert.match(file.text, /sample:\/\/evidence/)
  const request = { resultId: output.resultId, path: ['structuredContent', 'rows'],
    where: { field: 'failed', equals: true }, groupBy: 'host', limit: 5 }
  const summary = await query(request)
  assert.equal(summary.total, 10000)
  assert.equal(summary.matched, 5000)
  assert.deepEqual(summary.rows, [0, 2, 4, 6, 8].map(i => ({ value: 'h' + i, count: 1000 })))
  assert.equal((await query(request, 'thread-b')).ok, false)
  assert.equal((await query({ ...request, resultId: '../' + output.resultId })).ok, false)
  const { runStorageMaintenance } = await load('/src/main/local/storage-maintenance.ts')
  utimesSync(output.outputFile, 1, 1)
  runStorageMaintenance(db, { tmpTtlMs: 0 })
  assert.deepEqual(await query(request), summary)
  unlinkSync(output.outputFile)
  assert.equal((await query(request)).ok, false)
})

test('inline MCP output preserves numeric text and avoids duplicating equivalent content', async t => {
  const { call } = await fixture(t)
  const raw = '{"id":9007199254740993}'
  const output = await call({ content: [{ type: 'text', text: raw }] })
  assert.equal(output.content, raw)
  const payload = { items: [1, 2] }
  const data = await call({ structuredContent: payload, content: [{ type: 'text', text: JSON.stringify(payload) }] })
  assert.deepEqual(data.content, payload)
  const error = await call({ isError: true, structuredContent: { code: 400 }, content: [{ type: 'text', text: 'invalid input' }] })
  assert.equal(error.ok, false)
  assert.equal(error.isError, true)
  assert.equal(error.content.structuredContent.code, 400)
  assert.equal(error.content.text, 'invalid input')
})

test('an oversized JSON result is explicitly partial and never presented as valid JSON', async t => {
  const { call, query } = await fixture(t)
  const raw = '{"text":"' + '测'.repeat(10_700_000) + '"}'
  const output = await call({ content: [{ type: 'text', text: raw }] })
  assert.equal(output.delivery, 'file')
  assert.equal(output.truncated, true)
  assert.equal(output.format, 'text')
  assert.equal(output.originalBytes, Buffer.byteLength(raw))
  assert.ok(output.outputBytes <= 32_000_000)
  assert.doesNotMatch(output.note, /完整 MCP/)
  assert.equal((await query({ resultId: output.resultId })).ok, false)
})

test('forked history resolves results independently when the source file is gone', async t => {
  const { call, query, db } = await fixture(t)
  const result = await call({ structuredContent: { rows: Array.from({ length: 100 }, (_, i) => ({ i })) } })
  db.upsertMessage({ id: 'message', threadId: 'thread-a', role: 'assistant', parts: [], createdAt: 1 })
  db.saveMessageModelTranscript('message', 'thread-a', [{
    role: 'tool', content: [{ type: 'tool-result', toolName: 'mcp_srv_metrics', toolCallId: 's1',
      output: { type: 'json', value: result } }]
  }])
  const fork = db.forkThread('thread-a')
  const transcript = db.getModelTranscriptsByThread(fork.thread.id)[fork.messages[0].id]
  const saved = transcript[0].content[0].output.value
  assert.notEqual(saved.outputFile, result.outputFile)
  unlinkSync(result.outputFile)
  assert.equal(JSON.parse(readFileSync(saved.outputFile, 'utf8')).rows.length, 100)
  const page = await query({ resultId: saved.resultId, path: ['rows'], fields: ['i'], offset: 98 }, fork.thread.id)
  assert.deepEqual(page.rows, [{ i: 98 }, { i: 99 }])
})

test('forks rebase managed built-in results without touching ordinary file references', async t => {
  const { db, load, query } = await fixture(t)
  const { saveToolResult } = await load('/src/main/local/tool-results.ts')
  const saved = await saveToolResult('thread-a', '[{"n":42}]', 'json', false)
  const missing = await saveToolResult('thread-a', 'expired', 'text', false)
  unlinkSync(missing.outputFile)
  const part = (toolName, value) => ({
    type: 'tool-result', toolName, toolCallId: toolName, output: { type: 'json', value }
  })
  const tools = ['exec_command', 'write_stdin', 'run_background_command', 'local_read_file', 'sftp_read']
  const ordinary = { ok: true, outputFile: '/project/report.json' }
  db.upsertMessage({ id: 'a', threadId: 'thread-a', role: 'assistant', parts: [], createdAt: 1 })
  db.saveMessageModelTranscript('a', 'thread-a', [{
    role: 'tool', content: [
      ...tools.map(name => part(name, { ok: true, ...saved, delivery: 'file' })),
      part('local_read_file', { ok: true, ...missing, delivery: 'file' }),
      part('save_report', ordinary)
    ]
  }])
  const { thread, messages } = db.forkThread('thread-a')
  unlinkSync(saved.outputFile)
  const [{ content }] = db.getModelTranscriptsByThread(thread.id)[messages[0].id]
  for (const { output: { value } } of content.slice(0, tools.length)) {
    assert.ok(value.outputFile.includes(thread.id))
    assert.equal(value.resultId, saved.resultId)
    assert.equal(readFileSync(value.outputFile, 'utf8'), '[{"n":42}]')
  }
  assert.deepEqual((await query({ resultId: saved.resultId }, thread.id)).rows, [{ n: 42 }])
  assert.equal(content.at(-2).output.value.unavailable, true)
  assert.equal(content.at(-2).output.value.outputFile, undefined)
  assert.deepEqual(content.at(-1).output.value, ordinary)
})

test('a declared MCP result schema is checked without repeating the call on failure', async t => {
  const { load } = await fixture(t)
  const { createExternalMcpTools } = await load('/src/main/plugins/mcp-agent-tools.ts')
  const executor = { deps: { threadId: 'thread-a' }, runGated: options => options.execute() }
  const binding = {
    name: 'stats', serverId: 's', serverName: 'api',
    outputSchema: { type: 'object', required: ['total'], properties: { total: { type: 'integer' } } },
    callTool: t.mock.fn(async input => ({ structuredContent: input, content: [] }))
  }
  const tool = createExternalMcpTools(executor, [binding]).mcp_api_stats
  const valid = await tool.execute({ total: 4 }, { toolCallId: 'a' })
  assert.equal(valid.ok, true)
  const invalid = await tool.execute({ total: 'four' }, { toolCallId: 'b' })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /schema/i)
  assert.equal(binding.callTool.mock.callCount(), 2)
})

test('a large result is never silently downgraded to inline if its artifact directory cannot be created', async t => {
  const { call, load } = await fixture(t)
  const { getSessionArtifactsDir } = await load('/src/main/local/resource-library.ts')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(getSessionArtifactsDir('thread-a'), 'mcp-results'), 'occupied')
  await assert.rejects(call({ content: [{ type: 'text', text: 'x'.repeat(500) }] }), /directory/)
})

test('concurrent MCP writes reserve the shared quota and publish only complete files', async t => {
  const { load } = await fixture(t)
  const { saveToolResult, readToolResult } = await load('/src/main/local/tool-results.ts')
  const { truncateSync, readdirSync } = await import('node:fs')
  const { dirname } = await import('node:path')
  // Sparse files leave exactly three bytes available for two simultaneous writes.
  for (let i = 0; i < 4; i++) {
    const { outputFile } = await saveToolResult('thread-a', '', 'text', false)
    truncateSync(outputFile, i === 0 ? 31_999_997 : 32_000_000)
  }
  const writes = await Promise.allSettled(['甲', '乙'].map(text => saveToolResult('thread-a', text, 'text', false)))
  assert.equal(writes[0].status, 'fulfilled')
  assert.equal(writes[1].status, 'rejected')
  assert.match(writes[1].reason.message, /storage limit/)
  const { outputFile, resultId } = writes[0].value
  assert.equal(await readToolResult('thread-a', resultId), '甲')
  assert.equal(readdirSync(dirname(outputFile)).length, 5)
  unlinkSync(outputFile)
  assert.equal((await saveToolResult('thread-a', '乙', 'text', false)).outputBytes, 3)
})

test('a fork drops expired and legacy source paths even when there is no artifact folder', async t => {
  const { db } = await fixture(t)
  db.upsertMessage({ id: 'old', threadId: 'thread-a', role: 'assistant', parts: [], createdAt: 1 })
  const old = { ok: true, delivery: 'file', outputFile: '/old/thread-a/tmp/mcp-results/legacy.json' }
  db.saveMessageModelTranscript('old', 'thread-a', [{
    role: 'tool', content: [{ type: 'tool-result', toolName: 'mcp_srv_metrics', toolCallId: 'legacy',
      output: { type: 'json', value: old } }]
  }])
  const fork = db.forkThread('thread-a')
  const [{ content }] = db.getModelTranscriptsByThread(fork.thread.id)[fork.messages[0].id]
  const result = content[0].output.value
  assert.equal(result.outputFile, undefined)
  assert.equal(result.unavailable, true)
  assert.equal(db.getModelTranscriptsByThread('thread-a').old[0].content[0].output.value.outputFile, old.outputFile)
})
