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
