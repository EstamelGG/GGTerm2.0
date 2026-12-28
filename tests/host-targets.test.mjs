import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const a = { id: 'host-123', alias: '邮箱服务器', hostname: '192.0.2.1', port: 22, folderId: 'east', username: 'ops' }
const b = { ...a, id: 'host-456', alias: '邮箱服务器0', hostname: '192.0.2.2', folderId: 'west' }
const hop = { ...a, id: 'jump', alias: '跳板', hostname: '192.0.2.3' }
const scope = { threadId: 't', messageId: 'now' }
async function fixture(t, text, { hosts = [a, b, hop], authorized = hosts, scheduled, policy = 'full-auto', delegated } = {}) {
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
  const hostTargets = HostTargetGate.forTurn(parseComposerInput(text, hosts), hosts, scheduled)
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
    ...scope, userGoal: text, db, sshManager, initialHosts: authorized, approvalGate, approvalPolicy: policy,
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
  return { exec, run, calls, parts, gate, approvalGate, executor }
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
  const { exec, calls, parts, approvalGate } = await fixture(t, '@host-123 查看 CPU')
  for (const id of [a.alias, '-1', b.id, hop.id]) {
    assert.equal((await exec(id)).ok, false)
  }
  assert.equal(approvalGate.approvePending(scope), 0)
  assert.deepEqual(calls, [])
  assert.equal((await exec(a.id)).ok, true)
  assert.equal(calls[0][0], a.id)
  assert.ok(parts.every(p => p.type !== 'user-choice-request'))
})

test('description-only commands proceed directly to normal approval with the actual endpoint', async t => {
  const { exec, parts, approvalGate, calls } = await fixture(t, '检查邮箱服务', { policy: 'confirm-all' })
  const pending = exec(b.id, 'cmd')
  assert.deepEqual(parts.map(p => p.type), ['approval-request'])
  assert.equal(parts[0].hostId, b.id)
  assert.deepEqual(parts[0].hostLocation, { folderPath: '站点 / 上海', hostname: b.hostname, port: b.port })
  assert.deepEqual(calls, [])
  assert.ok(approvalGate.decide('cmd', 'approved', scope))
  assert.equal((await pending).ok, true)
  assert.equal(calls[0][0], b.id)
  assert.equal(parts.at(-1).hostLocation.hostname, b.hostname)
})

test('changed connection configuration during normal approval still blocks dispatch', async t => {
  const hosts = [a, b]
  const f = await fixture(t, '检查邮件服务', { hosts, policy: 'confirm-all' })
  const pending = f.exec(a.id, 'cmd')
  hosts[0] = { ...a, hostname: '192.0.2.99' }
  assert.ok(f.approvalGate.decide('cmd', 'approved', scope))
  assert.equal((await pending).ok, false)
  assert.deepEqual(f.calls, [])
})

test('a fresh turn can switch hosts without inheriting an earlier mention', async t => {
  const first = await fixture(t, '@host-123 查看负载')
  assert.equal((await first.exec(a.id)).ok, true)
  assert.equal((await first.exec(b.id)).ok, false)
  const next = await fixture(t, '检查另一台的内存')
  assert.equal((await next.exec(b.id)).ok, true)
  assert.deepEqual(next.calls.map(c => c[0]), [b.id])
  const last = await fixture(t, '@host-456 查看负载')
  assert.equal((await last.exec(a.id)).ok, false)
  assert.equal((await last.exec(b.id)).ok, true)
})

test('parallel authorized operations show both targets without any host choice', async t => {
  for (const text of ['再看看内存', '@host-123 @host-456 查看内存']) {
    const f = await fixture(t, text)
    const results = await Promise.all([f.exec(a.id), f.exec(b.id)])
    assert.ok(results.every(result => result.ok))
    assert.deepEqual(f.calls.map(c => c[0]), [a.id, b.id])
    assert.ok(f.parts.every(p => p.type === 'execution-badge'))
    assert.deepEqual(f.parts.filter(p => p.status === 'completed').map(p => [p.hostId, p.hostLocation.hostname]),
      [[a.id, a.hostname], [b.id, b.hostname]])
  }
})

test('a turn without mentions still needs a valid grant, including for newly authorized hosts', async t => {
  const f = await fixture(t, '查一下邮箱', { authorized: [a] })
  assert.equal((await f.exec(b.id)).ok, false)
  assert.deepEqual(f.calls, [])
  f.executor.grantTemporaryResources({ hostIds: [b.id] }, 60000)
  assert.equal((await f.exec(b.id)).ok, true)
  assert.ok(f.parts.every(p => p.type !== 'user-choice-request'))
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
  const empty = await fixture(t, 'check', { scheduled: [] })
  assert.equal((await empty.exec(a.id)).ok, false)
  const f = await fixture(t, 'check', { scheduled: [a.id] })
  assert.equal((await f.exec(hop.id)).ok, false)
  assert.equal((await f.exec(a.id)).ok, true)
  assert.ok(f.parts.every(p => p.type !== 'user-choice-request'))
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

test('creating a future run on another host cannot bypass an explicit mention', async t => {
  const f = await fixture(t, '@host-123')
  const pending = f.run('create_scheduled_task', {
    hostIds: [b.id], name: 'demo', prompt: 'check memory',
    schedule: { kind: 'interval', everyMinutes: 30, timezone: 'UTC' }
  })
  assert.equal((await pending).status, 'rejected')
})

test('a regular model-generated answer does not establish a target, even for the same ID', async t => {
  const f = await fixture(t, '@host-123 检查邮箱服务')
  const answer = f.gate.waitForResponse({
    ...scope, toolCallId: 'regular', question: '执行主机', allowOther: false,
    options: [{ id: 'host:' + b.id, label: b.alias }]
  })
  assert.equal(f.gate.respond({ ...scope, toolCallId: 'regular', selectedOptionId: 'host:' + b.id }).accepted, true)
  await answer
  assert.equal((await f.exec(b.id)).ok, false)
  assert.deepEqual(f.calls, [])
})

test('editing around equal labels keeps the identity at each position, even when one is deleted', async t => {
  const load = await loadModules(t)
  const { hostMentionView, formatHostMentions } = await load('/src/shared/host-mentions.ts')
  const { hostMentionToken, parseComposerInput, deriveThreadTitleFromPrompt } = await load('/src/shared/composer-directives.ts')
  const hosts = [a, { ...b, alias: a.alias }]
  const [first, second] = hosts.map(h => '@' + hostMentionToken(h))
  const alias = '@' + a.alias
  const source = first + ' ' + second
  const view = hostMentionView(source)
  assert.equal(view.text, alias + ' ' + alias)
  assert.equal(view.toDisplay(first.length), alias.length)
  assert.equal(view.toSource(alias.length + 1), first.length + 1)
  assert.equal(view.toSource(view.text.length), source.length)
  assert.equal(view.edit(alias, 0).source, second)
  assert.equal(view.edit(alias, alias.length).source, first)
  const edit = view.edit(alias + ' 和 ' + alias, alias.length + 3)
  assert.equal(edit.source, first + ' 和 ' + second)
  assert.equal(edit.caret, first.length + 3)
  assert.deepEqual(parseComposerInput(edit.source, hosts).mentionedHostIds, [a.id, b.id])
  assert.equal(formatHostMentions(edit.source, 'id'), '@host-123 和 @host-456')
  assert.equal(deriveThreadTitleFromPrompt(second + ' 查看 CPU', hosts), alias + ' 查看 CPU')
})

test('bound names are atomic and special characters stay readable without changing saved IDs', async t => {
  const load = await loadModules(t)
  const { hostMentionView, formatHostMentions } = await load('/src/shared/host-mentions.ts')
  const { hostMentionToken } = await load('/src/shared/composer-directives.ts')
  const label = '网关 | 北京 @ 50% {A}'
  const raw = '@' + hostMentionToken({ ...a, alias: label })
  const view = hostMentionView(raw + ' 检查')
  assert.equal(view.text, '@' + label + ' 检查')
  assert.equal(view.edit('请' + view.text, 1).source, '请' + raw + ' 检查')
  assert.equal(formatHostMentions(raw, 'id'), '@host-123')
  assert.equal(hostMentionView('@' + hostMentionToken(b)).edit('@' + a.alias, a.alias.length + 1).source, '')
  assert.equal(formatHostMentions('@{broken} @foo'), '@{broken} @foo')
})
