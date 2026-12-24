import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'
import { collectBackgroundTasks } from '../src/main/shell/background-tasks.ts'

test('collectBackgroundTasks keeps active and completed conversation-owned background sessions', () => {
  const tasks = collectBackgroundTasks([
    {
      sessionId: 'older',
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      command: 'python3 -m http.server 8080',
      cwd: '/workspace',
      tty: false,
      running: true,
      state: 'running',
      succeeded: null,
      createdAt: 100,
      lastActivityAt: 120,
      ownerThreadId: 'thread-a',
      backgroundTask: true,
      label: '临时 Web 服务'
    },
    {
      sessionId: 'newer',
      kind: 'remote',
      hostId: 'host-a',
      hostAlias: 'Server A',
      command: 'tail -f app.log',
      tty: false,
      running: true,
      state: 'running',
      succeeded: null,
      createdAt: 200,
      lastActivityAt: 220,
      ownerThreadId: 'thread-b',
      backgroundTask: true,
      label: '查看应用日志'
    },
    {
      sessionId: 'foreground',
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      command: 'sleep 30',
      tty: false,
      running: true,
      state: 'running',
      succeeded: null,
      createdAt: 300,
      lastActivityAt: 320,
      ownerThreadId: 'thread-a'
    },
    {
      sessionId: 'closed',
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      command: 'echo done',
      tty: false,
      running: false,
      state: 'exited',
      succeeded: true,
      createdAt: 400,
      lastActivityAt: 420,
      ownerThreadId: 'thread-a',
      backgroundTask: true
    }
  ])

  assert.deepEqual(
    tasks.map((task) => task.sessionId),
    ['closed', 'newer', 'older']
  )
  assert.equal(tasks[2].label, '临时 Web 服务')
  assert.equal(tasks[0].state, 'exited')
  assert.equal(tasks[1].hostId, 'host-a')
  assert.equal('hostId' in tasks[2], false)
})

test('collectBackgroundTasks restores persisted background-task history', () => {
  const tasks = collectBackgroundTasks([], [
    {
      sessionId: 'stopped-task',
      threadId: 'thread-a',
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      command: 'python3 -m http.server 8080',
      label: '临时 Web 服务',
      cwd: '/workspace',
      tty: false,
      backgroundTask: true,
      running: false,
      state: 'terminated',
      exitCode: null,
      createdAt: 100,
      lastActivityAt: 250
    }
  ])

  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].label, '临时 Web 服务')
  assert.equal(tasks[0].state, 'terminated')
  assert.equal(tasks[0].lastActivityAt, 250)
})

test('stopping a thread turn preserves dedicated background tasks', async (t) => {
  const load = await loadModules(t)
  const { ShellSessionManager } = await load('/src/main/shell/shell-session-manager.ts')
  class TestManager extends ShellSessionManager {
    kind = 'local'
  }
  const manager = new TestManager()
  let foregroundClosed = 0
  let backgroundClosed = 0
  manager.execSessions.set('foreground', {
    ownerThreadId: 'thread-a',
    backgroundTask: false,
    close: () => {
      foregroundClosed += 1
    }
  })
  manager.execSessions.set('background', {
    ownerThreadId: 'thread-a',
    backgroundTask: true,
    close: () => {
      backgroundClosed += 1
    }
  })

  assert.equal(
    manager.closeShellSessionsForThread('thread-a', { includeBackgroundTasks: false }),
    1
  )
  assert.equal(foregroundClosed, 1)
  assert.equal(backgroundClosed, 0)
  assert.equal(manager.execSessions.has('background'), true)

  assert.equal(manager.closeShellSessionsForThread('thread-a'), 1)
  assert.equal(backgroundClosed, 1)
})

test('run_background_command marks the exec session as a conversation-scoped task', async (t) => {
  const load = await loadModules(t)
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const captured = []
  const localShellManager = {
    execUnified: async (_command, options) => {
      captured.push(options)
      return {
        ok: true,
        state: 'running',
        succeeded: null,
        sessionId: 'local-exec-bg',
        running: true,
        output: '',
        exitCode: null,
        durationMs: 500,
        tty: false,
        hostAlias: '本机'
      }
    }
  }
  const executor = new AgentToolExecutor({
    db: {},
    sshManager: {},
    localShellManager,
    browserController: null,
    browserOwnerKey: 'thread-bg',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'full-auto',
    threadId: 'thread-bg',
    messageId: 'message-bg',
    localDirs: [process.cwd()],
    localFiles: [],
    initialHosts: [],
    userGoal: '',
    upsertPart: () => {}
  })
  const tools = createAgentTools(executor)
  const result = await tools.run_background_command.execute(
    {
      command: 'echo server',
      summary: '启动临时 Web 服务',
      hostId: '-1',
      cwd: process.cwd(),
      reason: '用户需要一个临时 Web 服务'
    },
    { toolCallId: 'tool-bg' }
  )

  assert.equal(result.sessionId, 'local-exec-bg')
  assert.equal(captured.length, 1)
  assert.equal(captured[0].backgroundTask, true)
  assert.equal(captured[0].label, '启动临时 Web 服务')
  assert.equal(captured[0].ownerThreadId, 'thread-bg')
  assert.equal(captured[0].yieldMs, 500)
  assert.equal(captured[0].execTimeoutMs, undefined)
  assert.equal(captured[0].abortSignal, undefined)
})
