import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('exec results separate API success, process state, exit code and running state', {
  skip: process.platform === 'win32'
}, async t => {
  const load = await loadModules(t)
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const manager = new LocalShellManager()
  t.after(() => manager.disposeAll())
  const options = { shell: 'sh', tty: false }

  const succeeded = await manager.execUnified('printf ok', options)
  assert.equal(succeeded.ok, true)
  assert.equal(succeeded.state, 'exited')
  assert.equal(succeeded.succeeded, true)
  assert.equal(succeeded.exitCode, 0)
  assert.equal(succeeded.output, 'ok')

  const nonZero = await manager.execUnified('printf partial; exit 7', options)
  assert.equal(nonZero.ok, true)
  assert.equal(nonZero.state, 'exited')
  assert.equal(nonZero.succeeded, false)
  assert.equal(nonZero.exitCode, 7)
  assert.equal(nonZero.output, 'partial')

  const running = await manager.execUnified('read line; printf "%s" "$line"', {
    ...options,
    yieldMs: 200
  })
  assert.equal(running.ok, true)
  assert.equal(running.state, 'running')
  assert.equal(running.running, true)
  assert.equal(running.succeeded, null)
  assert.equal(running.exitCode, null)
  assert.ok(running.sessionId)

  const finished = await manager.writeExecStdin(running.sessionId, 'answer\n')
  assert.equal(finished.ok, true)
  assert.equal(finished.state, 'exited')
  assert.equal(finished.running, false)
  assert.equal(finished.succeeded, true)
  assert.equal(finished.exitCode, 0)
  assert.equal(finished.output, 'answer')
})

test('audit keeps non-zero probes as completed with exit code and updates background sessions', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const audits = []
  const parts = []
  const executor = new AgentToolExecutor({
    db,
    initialHosts: [],
    localDirs: [],
    localFiles: [],
    threadId: 'thread',
    messageId: 'message',
    approvalPolicy: 'full-auto',
    approvalGate: new ApprovalGate(),
    upsertPart: part => parts.push(part),
    onAuditUpdate: entry => {
      db.insertAuditLog(entry)
      audits.push(entry)
    },
    sshManager: { getExecSessionView: () => null },
    localShellManager: { getExecSessionView: () => null }
  })
  const baseOptions = {
    toolName: 'exec_command',
    toolCallId: 'call-1',
    action: '探测日志',
    reason: '确认登录失败记录',
    category: 'readonly',
    hostAlias: '本机'
  }

  const probe = await executor.runGated({
    ...baseOptions,
    execute: async () => ({
      ok: true,
      state: 'exited',
      succeeded: false,
      running: false,
      exitCode: 1,
      output: '0',
      durationMs: 12,
      tty: false,
      hostAlias: '本机'
    }),
    summarize: value => `命令已结束（exit ${value.exitCode}）`
  })
  assert.equal(probe.ok, true)
  assert.equal(probe.exitCode, 1)
  const probeAudit = audits.at(-1)
  assert.equal(probeAudit.status, 'completed')
  assert.equal(probeAudit.exitCode, 1)
  const probePart = parts.at(-1)
  assert.equal(probePart.type, 'execution-badge')
  assert.equal(probePart.status, 'completed')
  assert.equal(probePart.exitCode, 1)
  assert.equal(probePart.background, undefined)

  await executor.runGated({
    ...baseOptions,
    toolCallId: 'call-2',
    execute: async () => ({
      ok: true,
      state: 'running',
      succeeded: null,
      running: true,
      sessionId: 'session-bg',
      exitCode: null,
      output: 'started',
      durationMs: 20,
      tty: false,
      hostAlias: '本机'
    }),
    summarize: () => '仍在运行'
  })
  const runningAudit = audits.at(-1)
  assert.equal(runningAudit.status, 'running')
  assert.equal(runningAudit.sessionId, 'session-bg')
  const runningPart = parts.at(-1)
  assert.equal(runningPart.status, 'completed')
  assert.equal(runningPart.background, true)
  assert.equal(runningPart.execSessionId, 'session-bg')

  const completed = db.completeAuditLogForExecSession('session-bg', {
    status: 'completed',
    exitCode: 2,
    outputPreview: 'finished with warning'
  })
  assert.equal(completed.id, runningAudit.id)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.exitCode, 2)
  assert.equal(
    db.completeAuditLogForExecSession('session-bg', { status: 'failed' }),
    null
  )

  db.insertAuditLog({
    id: 'audit-session',
    threadId: 'thread',
    hostId: '',
    hostAlias: '本机',
    timestamp: '12:00',
    command: 'sleep 1',
    summary: '等待',
    category: 'readonly',
    status: 'running',
    sessionId: 'session-poll'
  })
  const polled = []
  const pollExecutor = new AgentToolExecutor({
    db,
    initialHosts: [],
    localDirs: [],
    localFiles: [],
    threadId: 'thread',
    messageId: 'message',
    approvalPolicy: 'full-auto',
    approvalGate: new ApprovalGate(),
    upsertPart: () => {},
    onAuditUpdate: entry => {
      db.insertAuditLog(entry)
      polled.push(entry)
    },
    sshManager: { getExecSessionView: () => null },
    localShellManager: { getExecSessionView: () => null }
  })
  const pollOptions = {
    toolName: 'write_stdin',
    toolCallId: 'call-poll',
    action: '读取命令会话输出',
    reason: '轮询输出',
    category: 'readonly',
    hostAlias: '本机',
    execSessionId: 'session-poll',
    auditSessionId: 'session-poll',
    audit: false
  }
  await pollExecutor.runGated({
    ...pollOptions,
    execute: async () => ({
      ok: true,
      state: 'running',
      succeeded: null,
      running: true,
      sessionId: 'session-poll',
      exitCode: null,
      output: '',
      durationMs: 5,
      tty: false,
      hostAlias: '本机'
    }),
    summarize: () => '仍在运行'
  })
  assert.equal(polled.length, 0)

  await pollExecutor.runGated({
    ...pollOptions,
    toolCallId: 'call-poll-2',
    execute: async () => ({
      ok: true,
      state: 'exited',
      succeeded: false,
      running: false,
      exitCode: 3,
      output: 'done',
      durationMs: 5,
      tty: false,
      hostAlias: '本机'
    }),
    summarize: value => `命令已结束（exit ${value.exitCode}）`
  })
  assert.equal(polled.length, 1)
  assert.equal(polled[0].id, 'audit-session')
  assert.equal(polled[0].status, 'completed')
  assert.equal(polled[0].exitCode, 3)
  assert.equal(new Set(audits.map(entry => entry.id)).size, 2)
})

test('finished exec sessions append an exit marker to the shell transcript', {
  skip: process.platform === 'win32'
}, async t => {
  const load = await loadModules(t)
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const manager = new LocalShellManager()
  t.after(() => manager.disposeAll())
  const options = { shell: 'sh', tty: false, yieldMs: 200 }

  const succeeded = await manager.execUnified('read line; printf done', options)
  assert.ok(succeeded.sessionId)
  await manager.writeExecStdin(succeeded.sessionId, 'ok\n')
  const successView = manager.getExecSessionView(succeeded.sessionId)
  assert.ok(successView)
  assert.match(successView.transcript, /done[\s\S]*\[任务已结束 · 退出码 0\]\s*$/)

  const failed = await manager.execUnified('read line; exit 3', options)
  assert.ok(failed.sessionId)
  await manager.writeExecStdin(failed.sessionId, 'ok\n')
  const failedView = manager.getExecSessionView(failed.sessionId)
  assert.ok(failedView)
  assert.match(failedView.transcript, /\[任务已结束 · 退出码 3\]\s*$/)
})

test('interactive session snapshots exclude background tasks and non-tty commands', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const base = {
    kind: 'local',
    hostId: '',
    hostAlias: '本机',
    command: 'demo',
    cwd: '/tmp',
    running: true,
    exitCode: null,
    transcript: '',
    createdAt: Date.now(),
    lastActivityAt: Date.now()
  }
  db.saveExecSessionSnapshot({
    ...base,
    sessionId: 'interactive-tty',
    tty: true,
    backgroundTask: false
  })
  db.saveExecSessionSnapshot({
    ...base,
    sessionId: 'background-tty',
    tty: true,
    backgroundTask: true
  })
  db.saveExecSessionSnapshot({
    ...base,
    sessionId: 'plain-command',
    tty: false,
    backgroundTask: false
  })

  assert.deepEqual(
    db.listInteractiveExecSessionSnapshots().map((session) => session.sessionId),
    ['interactive-tty']
  )
})

test('background task snapshots preserve labels and terminal states', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const base = {
    kind: 'local',
    hostId: '',
    hostAlias: '本机',
    command: 'python3 -m http.server 8080',
    cwd: '/tmp',
    tty: false,
    backgroundTask: true,
    transcript: 'serving',
    createdAt: 100,
    lastActivityAt: 200
  }
  db.saveExecSessionSnapshot({
    ...base,
    sessionId: 'background-running',
    running: true,
    state: 'running',
    label: '临时 Web 服务',
    exitCode: null
  })
  db.saveExecSessionSnapshot({
    ...base,
    sessionId: 'background-stopped',
    running: false,
    state: 'terminated',
    label: '日志监听',
    exitCode: null,
    createdAt: 150,
    lastActivityAt: 300
  })
  db.saveExecSessionSnapshot({
    ...base,
    sessionId: 'foreground',
    backgroundTask: false,
    running: true,
    state: 'running',
    exitCode: null
  })

  const snapshots = db.listBackgroundTaskSnapshots()
  assert.deepEqual(
    snapshots.map((session) => session.sessionId),
    ['background-stopped', 'background-running']
  )
  assert.equal(snapshots[0].label, '日志监听')
  assert.equal(snapshots[0].state, 'terminated')
  assert.equal(snapshots[1].label, '临时 Web 服务')
  assert.equal(snapshots[1].state, 'running')
})

test('live interactive session list excludes background tasks and non-tty sessions', async t => {
  const load = await loadModules(t)
  const { ShellSessionManager } = await load('/src/main/shell/shell-session-manager.ts')
  class TestManager extends ShellSessionManager {
    kind = 'local'
  }
  const manager = new TestManager()
  const transcript = {
    offset: 0,
    read: () => ({ transcript: '', offset: 0 }),
    finish: () => {}
  }
  const session = (id, overrides = {}) => ({
    id,
    kind: 'local',
    hostId: '',
    hostAlias: '本机',
    command: 'demo',
    createdAt: 1,
    lastActivityAt: 1,
    tty: true,
    ownerThreadId: 'thread',
    backgroundTask: false,
    closed: false,
    state: 'running',
    exitCode: null,
    transcript,
    ...overrides
  })
  manager.execSessions.set('interactive-live', session('interactive-live'))
  manager.execSessions.set(
    'background-live',
    session('background-live', { backgroundTask: true })
  )
  manager.execSessions.set('plain-live', session('plain-live', { tty: false }))

  assert.deepEqual(
    manager.listInteractiveExecSessions('thread').map((item) => item.sessionId),
    ['interactive-live']
  )
})
