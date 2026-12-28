import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const scope = { threadId: 'active', messageId: 'command' }
const cwd = realpathSync(process.cwd())
const command = { hostId: 'host', command: 'pwd', reason: 'test', summary: 'inspect' }
const names = ['exec_command', 'run_background_command', 'write_stdin', 'list_exec_sessions', 'close_exec_session']

async function fixture(t, options = {}) {
  const load = await loadModules(t)
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { prepareToolsForLoading, getActiveToolNames } = await load('/src/main/agent/tool-loading.ts')
  const host = { id: 'host', alias: 'remote', username: 'user', hostname: 'example.invalid' }
  const gate = new ApprovalGate()
  t.after(() => gate.rejectAllPending())
  const calls = []
  const parts = []
  const result = { ok: true, state: 'exited', exitCode: 0, succeeded: true, output: '', durationMs: 10 }
  const manager = kind => {
    const local = kind === 'local'
    const session = {
      kind, sessionId: kind, ownerThreadId: scope.threadId, hostId: local ? '-1' : host.id,
      hostAlias: kind, command: 'pwd', cwd: local ? cwd : '/srv', running: true
    }
    const sessions = [
      session, { ...session, sessionId: kind + '-other', ownerThreadId: 'other' },
      { ...session, sessionId: kind + '-hidden', hostId: 'unknown', cwd: dirname(cwd) }
    ]
    return {
      getExecSession: id => sessions.find(row => row.sessionId === id),
      getExecSessionTail: () => '',
      listExecSessions: id => sessions.filter(row => row.ownerThreadId === id),
      async execUnified(...args) {
        const opts = args.at(-1)
        calls.push({ kind, command: args.at(-2), opts })
        return opts.backgroundTask ? { ...result, sessionId: kind, running: true, state: 'running' } : result
      },
      async writeExecStdin(id, chars, opts) { calls.push({ kind, id, chars, opts }); return result },
      closeExecSession(id) { calls.push({ kind, id }); return true }
    }
  }
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed((options.initialHosts ?? [host]).map(h => h.id)),
    ...scope, db: { listHosts: () => [host], getAuditLogBySessionId: () => null }, initialHosts: [host],
    localDirs: [cwd], localFiles: [], approvalPolicy: 'full-auto', approvalGate: gate,
    userGoal: 'test', sshManager: manager('remote'), localShellManager: manager('local'),
    upsertPart: part => parts.push(part), ...options
  })
  const tools = prepareToolsForLoading(createAgentTools(executor))
  let id = 0
  const run = (name, input, toolCallId = 'call-' + id++, abortSignal) =>
    tools[name].execute(tools[name].inputSchema.parse(input), { toolCallId, abortSignal })
  return { tools, gate, run, calls, parts, getActiveToolNames, executor }
}

test('command tools retain names, activation, output handling and target-specific options', async t => {
  const { tools, run, calls, getActiveToolNames } = await fixture(t)
  const active = getActiveToolNames(tools, { hasAuthorizedHosts: false, hasBrowserPages: false, hasSubAgents: false })
  assert.deepEqual(Object.keys(tools).filter(name => names.includes(name)), names)
  assert.deepEqual(names.filter(name => active.includes(name) && tools[name].deferLoading), ['run_background_command'])
  assert.deepEqual(names.filter(name => tools[name].toModelOutput), names.slice(0, 3))
  for (const hostId of ['host', '-1']) {
    const local = hostId === '-1'
    const input = { ...command, hostId, cwd: local ? cwd : '/service', shell: 'bash', tty: true }
    const controller = new AbortController()
    for (const name of names.slice(0, 2)) {
      const background = name === 'run_background_command'
      const result = await run(name, { ...input, yieldMs: 2100, execTimeoutMs: 5000 }, name + hostId, controller.signal)
      assert.equal(result.ok, true)
      const { kind, command: sent, opts } = calls.at(-1)
      assert.equal(kind, local ? 'local' : 'remote')
      assert.equal(sent, input.command)
      assert.equal(opts.ownerThreadId, scope.threadId)
      assert.equal(opts.tty, true)
      assert.equal(opts.shell, local ? 'bash' : undefined)
      assert.equal(opts.cwd, input.cwd)
      assert.equal(opts.yieldMs, background ? 500 : 2100)
      assert.equal(opts.maxChars, background ? 4000 : undefined)
      assert.equal(opts.execTimeoutMs, background ? undefined : 5000)
      assert.equal(opts.abortSignal, background ? undefined : controller.signal)
      assert.equal(opts.label, background ? input.summary : undefined)
      assert.equal(Boolean(opts.backgroundTask), background)
    }
  }
  assert.equal(tools.exec_command.inputSchema.safeParse({ ...command, maxChars: 60000 }).success, true)
  assert.equal(tools.run_background_command.inputSchema.safeParse({ ...command, maxChars: 12001 }).success, false)
})

test('session ownership, listing scope and local access restrictions are enforced', async t => {
  for (const allowLocalExecution of [true, false]) {
    const { run, calls } = await fixture(t, { allowLocalExecution })
    const listed = await run('list_exec_sessions', {})
    assert.deepEqual(listed.sessions.map(s => s.sessionId), allowLocalExecution ? ['remote', 'local'] : ['remote'])
    for (const name of ['write_stdin', 'close_exec_session']) {
      for (const sessionId of ['local-other', 'remote-other', 'local-hidden', 'remote-hidden', 'missing']) {
        assert.equal((await run(name, { sessionId })).ok, false)
      }
      assert.equal((await run(name, { sessionId: 'local' })).ok, allowLocalExecution)
      assert.equal((await run(name, { sessionId: 'remote' })).ok, true)
    }
    for (const name of names.slice(0, 2)) {
      for (const target of [{ hostId: 'unknown' }, { hostId: '-1', cwd: dirname(cwd) }]) {
        assert.equal((await run(name, { ...command, ...target })).ok, false)
      }
    }
    assert.equal(calls.length, allowLocalExecution ? 4 : 2)
  }
})

test('same call ID only replays matching arguments, including parameters absent from previews', async t => {
  const { run, calls } = await fixture(t)
  for (const [name, input, change] of [
    ['exec_command', command, { cwd: '/elsewhere' }],
    ['run_background_command', command, { tty: true }],
    ['write_stdin', { sessionId: 'local', chars: '' }, { yieldMs: 1000 }]
  ]) {
    const n = calls.length
    assert.equal((await run(name, input, name)).ok, true)
    assert.equal((await run(name, input, name)).ok, true)
    assert.equal((await run(name, { ...input, ...change }, name)).status, 'rejected')
    assert.equal(calls.length, n + 1)
  }
})

test('background launch waits for approval and stops on cancellation before approval', async t => {
  const { run, parts, gate, calls } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const controller = new AbortController()
  const pending = run('run_background_command', command, 'pending', controller.signal)
  assert.equal(parts.at(-1).status, 'pending')
  controller.abort()
  assert.equal((await pending).status, 'rejected')
  assert.equal(gate.decide('pending', 'approved', scope), null)
  assert.deepEqual(calls, [])
})

test('two-host disk check can cancel and retry one approval without repeating the other command', async t => {
  const hosts = ['web', 'db'].map(id => ({ id, alias: id, username: 'ops', hostname: id + '.invalid' }))
  const sent = []
  const { run, gate } = await fixture(t, {
    userGoal: 'Check root disk use on web and db', approvalPolicy: 'confirm-all',
    initialHosts: hosts, db: { listHosts: () => hosts, getAuditLogBySessionId: () => null },
    sshManager: {
      async execUnified(host, cmd) {
        sent.push([host.id, cmd])
        return { ok: true, output: host.id === 'web' ? '42% /' : '95% /',
          state: 'exited', exitCode: 0, succeeded: true, durationMs: 1 }
      }
    }
  })
  const check = (hostId, id, signal) => run('exec_command', {
    hostId, command: 'df -P /', reason: 'Inspect disk space', summary: 'Check ' + hostId
  }, id, signal)
  const controller = new AbortController()
  const web = check('web', 'web-1')
  const db = check('db', 'db-1', controller.signal)
  controller.abort()
  assert.equal((await db).status, 'rejected')
  assert.equal(gate.decide('db-1', 'approved', scope), null)
  assert.ok(gate.decide('web-1', 'approved', scope))
  assert.equal((await web).output, '42% /')
  assert.deepEqual(sent, [['web', 'df -P /']])
  const retry = check('db', 'db-2')
  assert.ok(gate.decide('db-2', 'approved', scope))
  assert.equal((await retry).output, '95% /')
  assert.equal((await check('db', 'db-2')).output, '95% /')
  assert.equal((await check('unscoped', 'other')).ok, false)
  assert.deepEqual(sent, [['web', 'df -P /'], ['db', 'df -P /']])
})

test('run cancellation reaches foreground execution and stdin, leaving launched background tasks detached', async t => {
  const owner = new AbortController()
  const { run, calls } = await fixture(t, { abortSignal: owner.signal })
  const step = new AbortController()
  await run('exec_command', command, 'foreground', step.signal)
  await run('write_stdin', { sessionId: 'remote' }, 'stdin')
  await run('run_background_command', command, 'service', step.signal)
  owner.abort()
  assert.equal(calls[0].opts.abortSignal.aborted, true)
  assert.equal(calls[1].opts.abortSignal.aborted, true)
  assert.equal(calls[2].opts.abortSignal, undefined)
})

test('revoking a grant during approval prevents command launch and access to an existing session', async t => {
  const { run, gate, calls, executor } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const pending = [
    run('exec_command', command, 'launch'),
    run('run_background_command', command, 'background'),
    run('write_stdin', { sessionId: 'remote', chars: 'y' }, 'input'),
    run('close_exec_session', { sessionId: 'remote' }, 'close')
  ]
  executor.removeAuthorizedHost('host')
  for (const id of ['launch', 'background', 'input', 'close']) {
    assert.ok(gate.decide(id, 'approved', scope))
  }
  for (const result of await Promise.all(pending)) {
    assert.equal(result.ok, false)
    assert.match(result.error, /授权/)
  }
  assert.deepEqual(calls, [])
})
