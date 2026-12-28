import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const a = { id: 'host-123', alias: '邮箱服务器', hostname: '192.0.2.1', port: 22, folderId: 'east', username: 'ops' }
const b = { ...a, id: 'host-456', alias: '邮箱服务器0', hostname: '192.0.2.2', folderId: 'west' }
const hop = { ...a, id: 'jump', alias: '跳板', hostname: '192.0.2.3' }
const scope = { threadId: 't', messageId: 'now' }
const previous = (...hosts) => [{
  role: 'assistant', id: 'then',
  parts: hosts.map(host => ({
    type: 'execution-badge', toolName: 'exec_command', status: 'completed', hostId: host.id,
    hostLocation: { hostname: host.hostname, port: host.port, folderPath: '' }
  }))
}]

async function fixture(t, text, { history = [], hosts = [a, b, hop], scheduled, policy = 'full-auto', delegated } = {}) {
  const load = await loadModules(t)
  const { parseComposerInput } = await load('/src/shared/composer-directives.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { UserChoiceGate } = await load('/src/main/agent/user-choice-gate.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const gate = new UserChoiceGate()
  const approvalGate = new ApprovalGate()
  const parts = []
  const calls = []
  const controller = new AbortController()
  t.after(() => { controller.abort(); gate.dispose(); approvalGate.rejectAllPending() })
  const db = {
    listHosts: () => hosts,
    listFolders: () => [{ id: 'root', name: '站点' }, { id: 'east', name: '北京', parentId: 'root' }, { id: 'west', name: '上海', parentId: 'root' }],
    getAuditLogBySessionId: () => null
  }
  const upsertPart = part => parts.push(part)
  const hostTargets = HostTargetGate.forTurn({
    ...scope, gate, upsertPart, db, abortSignal: controller.signal
  }, parseComposerInput(text, hosts), history, hosts, scheduled)
  const result = { ok: true, state: 'exited', output: 'ok', exitCode: 0, durationMs: 1 }
  const sshManager = {
    async execUnified(host, cmd, opts) { calls.push([host.id, cmd, opts.addressId]); return result },
    async listDirectory(host) { calls.push(host.id); return { ok: true, entries: [] } },
    async testConnection({ target }) { calls.push(target.hostId); return { ok: true, summary: 'ok' } },
    getExecSession(sessionId) {
      return { sessionId, kind: 'remote', ownerThreadId: 't', hostId: b.id, hostAlias: b.alias,
        hostLocation: { hostname: b.hostname, port: b.port, folderPath: '上海' }, command: 'sh' }
    },
    getExecSessionTail: () => '',
    async writeExecStdin() { calls.push('stdin'); return result },
    closeExecSession() { calls.push('close'); return true }
  }
  const executor = new AgentToolExecutor({
    ...scope, userGoal: text, db, sshManager, initialHosts: hosts, approvalGate, approvalPolicy: policy,
    hostTargets, delegatedHostIds: delegated, upsertPart, userChoiceGate: gate, abortSignal: controller.signal,
    subAgentManager: {}, modelDefaults: {}, localDirs: [process.cwd()], localFiles: [],
    localShellManager: { execUnified: async () => { calls.push('local'); return result } },
    portForwardManager: { get: () => ({ hostId: b.id, hostAlias: b.alias, id: 'f', name: 'test', direction: 'local', bindAddress: '127.0.0.1', bindPort: 9000, targetHost: 'localhost', targetPort: 80 }),
      close: () => { calls.push('forward'); return true } }
  })
  const tools = createAgentTools(executor)
  let n = 0
  const run = (name, input, toolCallId = String(++n)) => tools[name].execute(
    tools[name].inputSchema.parse({ reason: 'test', ...input }), { toolCallId })
  const exec = (hostId, id) => run('exec_command', { hostId, command: 'uptime', summary: 'inspect' }, id)
  const choose = selectedOptionId => {
    const card = parts.findLast(p => p.hostTargetChoice && p.status === 'pending')
    assert.ok(card, 'target choice is visible before dispatch')
    assert.equal(gate.respond({ ...scope, toolCallId: card.toolCallId, selectedOptionId }).accepted, true)
  }
  return { exec, run, calls, parts, choose, gate, approvalGate, controller, executor }
}

test('bound selection survives duplicate labels and refuses stale/deleted aliases and addresses', async t => {
  const { hostMentionToken, getMentionCandidates, parseComposerInput: parse, bindHostMentions } =
    await (await loadModules(t))('/src/shared/composer-directives.ts')
  const same = { ...b, alias: a.alias }
  const hosts = [a, same]
  const candidate = getMentionCandidates('邮箱', hosts, []).find(c => c.id === b.id)
  const raw = '@' + candidate.insertToken
  assert.deepEqual(parse(raw, hosts).mentionedHostIds, [b.id])
  assert.ok(parse(raw, [a]).hostMentionError)
  assert.ok(parse('@邮箱服务器', hosts).hostMentionError)
  assert.deepEqual(parse('@邮箱服务器备库', [a]).mentionedHostIds, [])
  assert.deepEqual(parse('@host-123', [{ ...b, alias: a.id }, a]).mentionedHostIds, [a.id])
  const name = '@邮箱服务器 查看 CPU'
  const saved = bindHostMentions(name, parse(name, [a]), [a])
  assert.ok(parse(saved, [same]).hostMentionError)
  const unusual = { ...a, alias: '邮箱 @ 东区 | 1 {x}' }
  assert.deepEqual(parse('@' + hostMentionToken(unusual), [unusual]).mentionedHostIds, [a.id])
  const changed = { ...a, hostname: '192.0.2.111' }
  const pinned = bindHostMentions('@192.0.2.1', parse('@192.0.2.1', [a]), [a])
  assert.ok(parse(pinned, [changed]).hostMentionError)
})

test('manual endpoint matching uses all hosts, never falls back to another port or a username alias', async t => {
  const { parseComposerInput: parse } = await (await loadModules(t))('/src/shared/composer-directives.ts')
  const hosts = [a, { ...b, hostname: a.hostname, port: 2222 }]
  assert.deepEqual(parse('@192.0.2.1:2222', hosts).mentionedHostIds, [b.id])
  assert.deepEqual(parse('@192.0.2.1:5555', hosts).mentionedHostIds, [])
  assert.ok(parse('@192.0.2.1', hosts).hostMentionError)
  assert.deepEqual(parse('@ops@192.0.2.1:22', [{ ...b, alias: 'ops' }, a]).mentionedHostIds, [a.id])
  assert.ok(parse('@192.0.2.1', [{ ...b, alias: a.hostname }, a]).hostMentionError)
})

test('an explicit target cannot be replaced with a similar authorized name, a jump or local shell', async t => {
  const { exec, calls, parts, choose, approvalGate, gate } = await fixture(t, '@host-123 查看 CPU')
  assert.equal((await exec(a.alias)).ok, false)
  assert.equal((await exec('-1')).ok, false)
  const wrong = exec(b.id)
  assert.deepEqual(calls, [])
  const card = parts.at(-1)
  assert.equal(card.allowOther, false)
  assert.match(card.options.find(o => o.id === 'host:' + b.id).description, /站点 \/ 上海.*192\.0\.2\.2:22.*host-456/)
  assert.equal(approvalGate.approvePending(scope), 0)
  for (const overrides of [{ messageId: 'stale', selectedOptionId: 'host:' + b.id }, { selectedOptionId: 'host:jump' }, { customText: 'yes' }]) {
    assert.equal(gate.respond({ ...scope, toolCallId: card.toolCallId, ...overrides }).accepted, false)
  }
  choose('host:' + a.id)
  assert.equal((await wrong).ok, false)
  assert.equal((await exec(b.id)).ok, false)
  const directHop = exec(hop.id)
  choose('cancel')
  assert.equal((await directHop).ok, false)
  assert.deepEqual(calls, [])
  assert.equal((await exec(a.id)).ok, true)
  assert.equal(calls[0][0], a.id)
})

test('confirmation and command approval are independent; correct selection allows a switch only for this turn', async t => {
  const { exec, parts, choose, approvalGate, calls } = await fixture(t, '@邮箱服务器 检查', { policy: 'confirm-all' })
  const pending = exec(b.id, 'cmd')
  assert.equal(approvalGate.decide('cmd', 'approved', scope), null)
  choose('host:' + b.id)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(parts.at(-1).type, 'approval-request')
  assert.deepEqual(calls, [])
  assert.ok(approvalGate.decide('cmd', 'approved', scope))
  assert.equal((await pending).ok, true)
  assert.equal(calls[0][0], b.id)
  assert.equal(parts.at(-1).hostLocation.hostname, b.hostname)
})

test('description-only turns wait even in full-auto; cancellation and changed configuration fail closed', async t => {
  const f = await fixture(t, '查一下邮箱服务器')
  const pending = f.exec(a.id)
  assert.deepEqual(f.calls, [])
  f.controller.abort()
  assert.equal((await pending).ok, false)
  assert.deepEqual(f.calls, [])
  const hosts = [a, b]
  const g = await fixture(t, '检查邮件服务', { hosts })
  const changed = g.exec(a.id)
  hosts[0] = { ...a, hostname: '192.0.2.99' }
  g.choose('host:' + a.id)
  assert.equal((await changed).ok, false)
  assert.deepEqual(g.calls, [])
})

test('single target continues, inventory reads do not count, fresh mentions replace previous IDs', async t => {
  const history = previous(a)
  history[0].parts.push({ ...previous(b)[0].parts[0], toolName: 'get_host_details' })
  const f = await fixture(t, '再看看内存', { history })
  assert.equal((await f.exec(a.id)).ok, true)
  assert.ok(!f.parts.some(p => p.hostTargetChoice))
  const g = await fixture(t, '@邮箱服务器0 切换', { history })
  assert.equal((await g.exec(b.id)).ok, true)
  const old = g.exec(a.id)
  g.choose('cancel')
  assert.equal((await old).ok, false)
  assert.deepEqual(g.calls.map(c => c[0]), [b.id])
})

test('parallel follow-ups share one choice, and only the ID(s) selected can dispatch', async t => {
  for (const answer of ['host:' + b.id, 'previous']) {
    const f = await fixture(t, '再看看内存', { history: previous(a, b) })
    const pending = Promise.all([f.exec(a.id), f.exec(b.id)])
    assert.deepEqual(f.calls, [])
    assert.equal(f.parts.filter(p => p.hostTargetChoice).length, 1)
    f.choose(answer)
    const results = await pending
    if (answer === 'previous') assert.deepEqual(results[0].confirmedHostIds, [a.id, b.id])
    assert.deepEqual(results.map(r => r.ok), [answer === 'previous', true])
    assert.deepEqual(f.calls.map(c => c[0]), answer === 'previous' ? [a.id, b.id] : [b.id])
  }
})

test('interactions, SFTP, connection tests and forward IDs cannot evade the same target check', async t => {
  const f = await fixture(t, '@host-123 检查')
  const pending = Promise.all([
    f.run('write_stdin', { sessionId: 'old', chars: 'uptime' }),
    f.run('close_exec_session', { sessionId: 'old' }),
    f.run('sftp_list', { hostId: b.id, path: '/' }),
    f.run('test_host_connection', { hostId: b.id }),
    f.run('close_port_forward', { forwardId: 'f' })
  ])
  f.choose('cancel')
  assert.ok((await pending).every(r => !r.ok))
  assert.deepEqual(f.calls, [])
})

test('selected secondary address is injected by code and cannot be changed in arguments', async t => {
  const addresses = [{ id: 'primary', hostname: a.hostname, port: 22, isDefault: true },
    { id: 'second', hostname: '192.0.2.22', port: 2222 }]
  const f = await fixture(t, '@192.0.2.22:2222 查看', { hosts: [{ ...a, addresses }] })
  assert.equal((await f.exec(a.id)).ok, true)
  assert.equal(f.calls[0][2], 'second')
  assert.equal((await f.run('test_host_connection', { hostId: a.id, addressId: 'primary' })).ok, false)
  assert.equal(f.calls.length, 1)
})

test('scheduled tasks and delegated scopes may narrow but never acquire new targets', async t => {
  const f = await fixture(t, 'check', { scheduled: [a.id] })
  assert.equal((await f.exec(hop.id)).ok, false)
  assert.equal((await f.exec(a.id)).ok, true)
  assert.ok(!f.parts.some(p => p.hostTargetChoice))
  const child = await fixture(t, '@host-123 @host-456', { delegated: new Set([b.id]) })
  assert.equal((await child.exec(a.id)).ok, false)
  assert.equal((await child.exec(b.id)).ok, true)
  assert.equal(child.executor.getSubAgentParentContext().hostTargets, child.executor.hostTargets)
})

test('changing the host behind an interactive session while awaiting approval prevents dispatch', async t => {
  const f = await fixture(t, '@host-456', { policy: 'confirm-all' })
  const pending = f.run('write_stdin', { sessionId: 'old', chars: 'uptime' }, 'write')
  const { sshManager } = f.executor.deps
  const original = sshManager.getExecSession('old')
  sshManager.getExecSession = () => ({ ...original, hostId: a.id })
  assert.ok(f.approvalGate.decide('write', 'approved', scope))
  assert.equal((await pending).ok, false)
  assert.deepEqual(f.calls, [])
})

test('creating a future run on a different authorized host requires a target decision', async t => {
  const f = await fixture(t, '@host-123')
  const pending = f.run('create_scheduled_task', {
    hostIds: [b.id], name: 'demo', prompt: 'check memory',
    schedule: { kind: 'interval', everyMinutes: 30, timezone: 'UTC' }
  })
  f.choose('cancel')
  assert.equal((await pending).status, 'rejected')
})

test('a regular model-generated answer does not establish a target, even for the same ID', async t => {
  const f = await fixture(t, '检查邮箱服务')
  const answer = f.gate.waitForResponse({
    ...scope, toolCallId: 'regular', question: '执行主机', allowOther: false,
    options: [{ id: 'host:' + b.id, label: b.alias }]
  })
  assert.equal(f.gate.respond({ ...scope, toolCallId: 'regular', selectedOptionId: 'host:' + b.id }).accepted, true)
  await answer
  const pending = f.exec(b.id)
  assert.deepEqual(f.calls, [])
  f.choose('cancel')
  assert.equal((await pending).ok, false)
})

test('failed calls and changed addresses cannot silently reduce the last turn to one host', async t => {
  const history = previous(a, b)
  history[0].parts[1].status = 'failed'
  const f = await fixture(t, '再看看内存', { history })
  const first = f.exec(a.id)
  assert.deepEqual(f.calls, [])
  f.choose('host:' + b.id)
  assert.equal((await first).ok, false)
  assert.deepEqual(f.calls, [])
  const changed = await fixture(t, '继续', {
    history: previous(a, b), hosts: [{ ...a, hostname: '192.0.2.15' }, b]
  })
  const second = changed.exec(a.id)
  assert.equal(changed.parts.at(-1).options.some(o => o.id === 'previous'), false)
  changed.choose('cancel')
  assert.equal((await second).ok, false)
  assert.deepEqual(changed.calls, [])
})
