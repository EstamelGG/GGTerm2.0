import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

async function fixture(t, policy = 'full-auto') {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { getActiveToolNames, prepareToolsForLoading } = await load('/src/main/agent/tool-loading.ts')
  const host = {
    id: 'host', alias: 'server', hostname: '127.0.0.1', port: 22, username: 'user',
    accounts: [{ id: 'a', username: 'user', isDefault: true }, { id: 'b', username: 'other' }]
  }
  const all = [host, { ...host, id: 'outside' }]
  const mapped = (id, status, hostId = host.id) => ({
    id, status, hostId, hostAlias: host.alias, direction: 'remote',
    bindAddress: '127.0.0.1', bindPort: 19000, targetHost: '127.0.0.1', targetPort: 3000
  })
  const rows = [
    mapped('running', 'active'), mapped('failed', 'error'), mapped('pending', 'starting'),
    mapped('off', 'stopped'), mapped('other', 'active', 'outside')
  ]
  const deleted = []
  const manager = {
    list: () => rows, get: id => rows.find(row => row.id === id),
    close(id) { deleted.push(id); return true },
    setEnabled() { assert.fail('close must preserve its delete semantics') },
    rename() { assert.fail('unexpected rename') }, create() { assert.fail('unexpected create') }
  }
  const parts = []
  const gate = new ApprovalGate()
  const scope = { threadId: 'forward', messageId: 'turn' }
  t.after(() => gate.rejectAllPending())
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed([host.id]),
    ...scope, db: { listHosts: () => all }, initialHosts: [host], hostAccountScope: { host: ['a'] },
    localDirs: [], localFiles: [], approvalGate: gate, approvalPolicy: policy,
    portForwardManager: manager, upsertPart: part => parts.push(part)
  })
  const tools = prepareToolsForLoading(createAgentTools(executor))
  const active = getActiveToolNames(tools, {
    hasAuthorizedHosts: true, hasBrowserPages: false, hasSubAgents: false
  })
  return { tools, gate, parts, scope, deleted, active }
}

test('agent port mapping tools preserve names, schema, deferred visibility and lifecycle guidance', async t => {
  const { tools, active } = await fixture(t)
  const names = Object.keys(tools).filter(name => name.includes('port_forward'))
  assert.deepEqual(names, ['list_port_forwards', 'create_port_forward', 'update_port_forward', 'close_port_forward'])
  assert.deepEqual(names.filter(name => active.includes(name) && !tools[name].deferLoading), ['list_port_forwards'])
  for (const name of names.slice(1)) assert.equal(tools[name].deferLoading, true)
  const create = tools.create_port_forward.inputSchema
  const base = {
    hostId: ' host ', direction: 'local', bindPort: 8000, targetHost: 'localhost',
    targetPort: 3000, name: ' rule ', accountId: 'a', reason: 'request'
  }
  assert.deepEqual(create.parse(base), { ...base, name: 'rule', hostId: 'host' })
  for (const invalid of [{ bindPort: 0 }, { targetPort: 65536 }, { reason: '' }, { name: 'x'.repeat(101) }]) {
    assert.equal(create.safeParse({ ...base, ...invalid }).success, false)
  }
  assert.match(tools.list_port_forwards.description, /disabled/i)
  assert.match(tools.create_port_forward.description, /enabled.*restart/i)
  assert.match(tools.close_port_forward.description, /delete.*saved.*rule/i)
  assert.match(tools.close_port_forward.description, /disable/i)
})

test('agent port mappings retain host and account checks, including lookups by forwardId', async t => {
  const { tools, deleted } = await fixture(t)
  const listed = await tools.list_port_forwards.execute({}, { toolCallId: 'list' })
  assert.deepEqual(listed.forwards.map(row => row.id), ['running', 'failed', 'pending'])
  for (const [name, input] of [
    ['list_port_forwards', { hostId: 'outside' }],
    ['create_port_forward', { hostId: 'outside' }],
    ['create_port_forward', { hostId: 'host', accountId: 'b' }],
    ['update_port_forward', { forwardId: 'other', name: 'rename' }],
    ['close_port_forward', { forwardId: 'other' }]
  ]) {
    const result = await tools[name].execute(input, { toolCallId: name + JSON.stringify(input) })
    assert.equal(result.ok, false)
    assert.match(result.error, /授权|账号/)
  }
  assert.deepEqual(deleted, [])
})

test('close requires mutation approval and deletes even a known disabled rule', async t => {
  const { tools, gate, scope, parts, deleted } = await fixture(t, 'confirm-all')
  const close = toolCallId => tools.close_port_forward.execute(
    { forwardId: 'off', reason: 'delete saved mapping' }, { toolCallId }
  )
  const declined = close('decline')
  assert.deepEqual(deleted, [])
  const pending = parts.find(part => part.type === 'approval-request')
  assert.ok(pending)
  assert.match(pending.command, /删除/)
  assert.match(pending.summary, /永久删除已保存/)
  assert.ok(gate.decide('decline', 'rejected', scope))
  assert.equal((await declined).ok, false)
  assert.deepEqual(deleted, [])
  const allowed = close('accept')
  assert.ok(gate.decide('accept', 'approved', scope))
  assert.deepEqual(await allowed, { ok: true, forwardId: 'off' })
  assert.deepEqual(deleted, ['off'])
})
