import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const scope = { threadId: 'management', messageId: 'turn' }
const local = { id: 'proc', name: 'Local', transport: 'stdio', command: 'fixture', enabled: true, args: ['--mode', 'readonly'], env: { FIELD: 'local-value' } }
const remote = { id: 'web', name: 'Web', transport: 'http', url: 'https://example.invalid/path?test=query-value', headers: { FIELD: 'remote-value' }, enabled: true }
const names = ['list_mcp_servers', 'create_mcp_server', 'update_mcp_server', 'delete_mcp_server', 'test_mcp_server']

async function fixture(t, options = {}) {
  const load = await loadModules(t, [{
    name: 'stub-mcp-test',
    enforce: 'pre',
    resolveId: id => id === '../plugins/mcp-client-manager' ? '\0stub-mcp-test' : null,
    load: id => id === '\0stub-mcp-test' ? [
      "export { validateMcpServerConfig } from '/src/main/plugins/mcp-client-manager.ts'",
      "export const stub = {}",
      "export const testMcpServerConnection = async config => stub.reply ?? ({ ok: true, tools: [{ name: config.name }] })"
    ].join('\n') : null
  }])
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { stub } = await load('../plugins/mcp-client-manager')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { prepareToolsForLoading } = await load('/src/main/agent/tool-loading.ts')
  const data = { scheduledTasks: [], mcpClients: structuredClone([remote, local]) }
  const db = {
    getSettings: () => structuredClone(data),
    saveSettings: patch => Object.assign(data, patch),
    listHosts: () => []
  }
  const gate = new ApprovalGate()
  t.after(() => gate.rejectAllPending())
  const scopes = []
  const parts = []
  const sync = []
  const executor = new AgentToolExecutor({
    ...scope, db, initialHosts: [], localDirs: [], localFiles: [], approvalPolicy: 'full-auto',
    userGoal: 'manage', approvalGate: gate, upsertPart: part => parts.push(part),
    onDataChanged: scope => scopes.push(scope), mcpClientManager: { syncConfigs: configs => sync.push(configs) },
    ...options
  })
  const tools = prepareToolsForLoading(createAgentTools(executor))
  let id = 0
  const run = (name, input, toolCallId = 'invoke-' + id++) =>
    tools[name].execute(tools[name].inputSchema.parse({ reason: 'test', ...input }), { toolCallId })
  return { run, tools, gate, data, scopes, parts, sync, stub, load }
}

test('MCP management preserves discovery, stdio restrictions and transport-specific field replacement', async t => {
  const { run, tools, data, scopes, sync } = await fixture(t)
  assert.deepEqual(Object.keys(tools).filter(name => /_mcp_servers?$/.test(name)), names)
  assert.deepEqual(names.filter(name => tools[name].deferLoading), names.slice(1))
  const list = await run('list_mcp_servers')
  assert.deepEqual(list.servers.map(s => s.id), ['web', 'proc'])
  assert.doesNotMatch(JSON.stringify(list), /local-value|remote-value|query-value/)
  const changed = await run('update_mcp_server', { serverId: 'proc', name: 'Renamed', verify: true })
  assert.deepEqual(changed.connectionTest.sampleNames, ['Renamed'])
  assert.deepEqual(data.mcpClients[1], { ...local, name: 'Renamed' })
  await run('update_mcp_server', { serverId: 'proc', env: { ' X ': 'new' }, args: ['  flag ', ''] })
  assert.deepEqual(data.mcpClients[1].env, { X: 'new' })
  assert.deepEqual(data.mcpClients[1].args, ['flag'])
  await run('update_mcp_server', { serverId: 'proc', transport: 'sse', url: 'https://example.invalid/api' })
  assert.equal(data.mcpClients[1].env, undefined)
  assert.deepEqual(data.mcpClients[1].headers, {})
  assert.deepEqual(scopes, ['mcp', 'mcp', 'mcp'])
  assert.equal(sync.length, 3)
  const restricted = await fixture(t, { allowLocalExecution: false })
  assert.deepEqual((await restricted.run('list_mcp_servers')).servers.map(s => s.id), ['web'])
  for (const [name, input] of [
    ['create_mcp_server', { name: 'new', command: 'fixture' }],
    ['update_mcp_server', { serverId: 'proc', transport: 'http', url: remote.url }],
    ['update_mcp_server', { serverId: 'web', transport: 'stdio', command: 'fixture' }],
    ['test_mcp_server', { serverId: 'proc' }],
    ['delete_mcp_server', { serverId: 'proc' }]
  ]) assert.match((await restricted.run(name, input)).error, /本机/)
  assert.deepEqual(restricted.sync, [])
})

test('agent MCP checks bound tool catalogs without dropping counts, leaking descriptions or changing saved state', async t => {
  const { run, data, parts, stub, load } = await fixture(t)
  const { ModelTranscriptCollector } = await load('/src/main/agent/model-transcript.ts')
  const id = { serverId: 'web' }
  const tools = Array.from({ length: 200 }, (_, i) => ({
    name: '目录_' + i, description: '目录详情'.repeat(50), readOnly: true
  }))
  stub.reply = { ok: true, tools, serverInfo: { name: 'demo', version: '1' } }
  const checked = await run('test_mcp_server', id)
  const created = await run('create_mcp_server', { name: 'new', url: remote.url, enabled: false })
  const updated = await run('update_mcp_server', { ...id, verify: true })
  assert.equal(data.mcpClients.at(-1).enabled, false)
  for (const summary of [checked, created.connectionTest, updated.connectionTest]) {
    assert.equal(summary.toolCount, 200)
    assert.equal(summary.hasMore, true)
    assert.deepEqual(summary.sampleNames, tools.slice(0, 5).map(t => t.name))
    assert.deepEqual(summary.serverInfo, stub.reply.serverInfo)
    assert.ok(!('tools' in summary))
  }
  const collector = new ModelTranscriptCollector({})
  const call = { toolName: 'test_mcp_server', toolCallId: 'test', input: id }
  collector.addToolCall(call)
  await collector.addToolResult({ ...call, output: checked })
  collector.finishStep()
  const replay = JSON.parse(JSON.stringify(collector.finalize()))
  assert.deepEqual(replay[1].content[0].output.value, checked)
  assert.doesNotMatch(JSON.stringify([replay, parts, created, updated]), /目录详情|remote-value|query-value/)
  for (const count of [0, 1]) {
    stub.reply = { ok: true, tools: tools.slice(0, count) }
    const result = await run('test_mcp_server', id)
    assert.equal(result.toolCount, count)
    assert.equal(result.hasMore, false)
  }
  stub.reply = { ok: true, tools: [{ name: '长'.repeat(900) }], serverInfo: { name: '大'.repeat(900) } }
  const large = (await run('update_mcp_server', { ...id, verify: true })).connectionTest
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 2048)
  assert.equal(large.toolCount, 1)
  assert.equal(large.hasMore, true)
  assert.deepEqual(large.sampleNames, [])
  stub.reply = { ok: false, error: '401 raw-credential' }
  const failed = await run('update_mcp_server', { ...id, name: 'Saved', verify: true })
  assert.ok(failed.ok && !failed.connectionTest.ok)
  assert.equal(data.mcpClients[0].name, 'Saved')
  assert.doesNotMatch(JSON.stringify([failed, parts]), /raw-credential/)
  assert.ok(!('connectionTest' in await run('update_mcp_server', { ...id, enabled: false })))
})

test('MCP edits with the same visible action cannot reuse an approval for different headers or verification flags', async t => {
  const { run, data, parts, scopes } = await fixture(t)
  const original = { serverId: 'web', headers: { FIELD: 'first-value' } }
  const saved = await run('update_mcp_server', original, 'edit')
  assert.equal(saved.ok, true)
  assert.deepEqual(await run('update_mcp_server', original, 'edit'), saved)
  for (const edit of [{ headers: { FIELD: 'second-value' } }, { verify: true }]) {
    assert.equal((await run('update_mcp_server', { ...original, ...edit }, 'edit')).status, 'rejected')
  }
  assert.equal(data.mcpClients[0].headers.FIELD, 'first-value')
  assert.deepEqual(scopes, ['mcp'])
  assert.doesNotMatch(JSON.stringify([saved, parts]), /first-value|second-value|query-value/)
})

test('pending MCP updates, deletes and tests stop if the approved configuration has changed', async t => {
  const { run, gate, data, scopes, sync } = await fixture(t, { approvalPolicy: 'confirm-all' })
  for (const name of ['update_mcp_server', 'delete_mcp_server', 'test_mcp_server']) {
    const pending = run(name, { serverId: 'web', enabled: false }, name)
    const newer = { ...remote, headers: { FIELD: name } }
    data.mcpClients[0] = newer
    assert.ok(gate.decide(name, 'approved', scope))
    assert.equal((await pending).ok, false, name)
    assert.deepEqual(data.mcpClients[0], newer)
  }
  assert.deepEqual(scopes, [])
  assert.deepEqual(sync, [])
})

test('scheduled task CRUD only refreshes scheduled tasks', async t => {
  const { run, scopes, data } = await fixture(t)
  const saved = await run('create_scheduled_task', {
    name: 'demo', prompt: 'test', schedule: { kind: 'interval', timezone: 'UTC', everyMinutes: 30 }
  })
  assert.equal(saved.ok, true)
  const taskId = saved.task.id
  assert.equal((await run('update_scheduled_task', { taskId, enabled: false }, 'edit')).ok, true)
  assert.equal((await run('update_scheduled_task', { taskId, enabled: true }, 'edit')).status, 'rejected')
  assert.equal(data.scheduledTasks[0].enabled, false)
  assert.equal((await run('delete_scheduled_task', { taskId })).ok, true)
  assert.deepEqual(data.scheduledTasks, [])
  assert.deepEqual(scopes, ['scheduledTasks', 'scheduledTasks', 'scheduledTasks'])
})

test('creation protects URL metadata and reports disabled servers accurately', async t => {
  const { run, data, parts } = await fixture(t)
  const url = 'https://url-user:url-data@example.invalid/service?field=query-value#fragment-value'
  const created = await run('create_mcp_server', { name: 'disabled', url, enabled: false, verify: false })
  assert.equal(created.ok, true)
  assert.equal(data.mcpClients.at(-1).url, url)
  assert.match(created.message, /未启用/)
  assert.doesNotMatch(JSON.stringify([created, parts]), /url-user|url-data|query-value|fragment-value/)
})

test('MCP approval rechecks conflicting names and preserves unrelated concurrent edits', async t => {
  const { run, data, gate, sync } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const input = { serverId: 'web', name: 'replacement' }
  const conflict = run('update_mcp_server', input, 'conflict')
  data.mcpClients[1].name = 'REPLACEMENT'
  assert.ok(gate.decide('conflict', 'approved', scope))
  assert.match((await conflict).error, /同名/)
  assert.equal(sync.length, 0)
  const allowed = run('update_mcp_server', { ...input, name: 'new' }, 'allowed')
  data.mcpClients[1].name = 'other'
  assert.ok(gate.decide('allowed', 'approved', scope))
  assert.equal((await allowed).ok, true)
  assert.deepEqual(data.mcpClients.map(row => row.name), ['new', 'other'])
})

test('saved stdio arguments and URL paths never enter server summaries or status parts', async t => {
  const { run, data, parts } = await fixture(t)
  const url = 'https://name:user-credential@example.invalid/hook/path-credential?query-credential=value#fragment'
  const args = ['--token', 'positional-credential', '--password=flag-credential', 'unmarked-credential']
  data.mcpClients[0].url = url
  data.mcpClients[1].args = args
  const list = await run('list_mcp_servers')
  const edit = await run('update_mcp_server', { serverId: 'proc', enabled: false })
  const check = await run('test_mcp_server', { serverId: 'web' })
  assert.equal(list.servers[0].url, 'https://example.invalid/…')
  assert.equal(list.servers[1].args.length, args.length)
  assert.equal(list.servers[0].urlRedacted, true)
  assert.equal(list.servers[1].argsRedacted, true)
  assert.equal((await run('update_mcp_server', { serverId: 'web', url: list.servers[0].url })).ok, false)
  assert.equal((await run('update_mcp_server', { serverId: 'proc', args: list.servers[1].args })).ok, false)
  assert.doesNotMatch(JSON.stringify([list, edit, check, parts]), /-credential|#fragment/)
  assert.deepEqual(data.mcpClients[1].args, args)
  assert.equal(data.mcpClients[0].url, url)
})
