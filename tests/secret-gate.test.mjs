import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const secretContext = {
  threadId: 'thread-secret',
  messageId: 'message-secret',
  toolCallId: 'tool-secret',
  title: 'SSH 密码',
  question: '请输入 root 的 SSH 密码',
  purpose: 'ssh_password',
  hostId: 'host-secret',
  hostAlias: 'PG-204',
  username: 'root'
}

test('secret gate keeps values out of responses and binds them to the thread and host', async t => {
  const load = await loadModules(t)
  const { SecretGate } = await load('/src/main/agent/secret-gate.ts')
  const gate = new SecretGate()
  const pending = gate.waitForResponse(secretContext)

  assert.equal(gate.isActive('tool-secret'), true)
  assert.equal(
    gate.respond({
      threadId: 'other-thread',
      messageId: 'message-secret',
      toolCallId: 'tool-secret',
      value: 'TopSecret!'
    }).accepted,
    false
  )
  assert.equal(
    gate.respond({
      threadId: 'thread-secret',
      messageId: 'message-secret',
      toolCallId: 'tool-secret',
      value: ''
    }).accepted,
    false
  )
  const response = gate.respond({
    threadId: 'thread-secret',
    messageId: 'message-secret',
    toolCallId: 'tool-secret',
    value: 'TopSecret!'
  })
  assert.equal(response.accepted, true)
  assert.equal(response.status, 'provided')
  assert.doesNotMatch(JSON.stringify(response), /TopSecret/)

  const outcome = await pending
  assert.equal(outcome.outcome, 'provided')
  assert.match(outcome.secretId, /^secret-/)
  assert.doesNotMatch(JSON.stringify(outcome), /TopSecret/)

  const resolved = gate.resolveForUse(outcome.secretId, {
    threadId: 'thread-secret',
    allowedHostIds: ['host-secret']
  })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.password, 'TopSecret!')
  assert.equal(resolved.hostId, 'host-secret')
  assert.equal(resolved.username, 'root')
  assert.equal(
    gate.resolveForLocalSession(outcome.secretId, { threadId: 'thread-secret' }).ok,
    false
  )

  assert.equal(
    gate.resolveForUse(outcome.secretId, {
      threadId: 'other-thread',
      allowedHostIds: ['host-secret']
    }).ok,
    false
  )
  assert.equal(
    gate.resolveForUse(outcome.secretId, {
      threadId: 'thread-secret',
      allowedHostIds: ['host-other']
    }).ok,
    false
  )

  const duplicate = gate.respond({
    threadId: 'thread-secret',
    messageId: 'message-secret',
    toolCallId: 'tool-secret',
    value: 'DifferentSecret!'
  })
  assert.equal(duplicate.accepted, true)
  assert.doesNotMatch(JSON.stringify(duplicate), /DifferentSecret/)

  gate.clearThread('thread-secret')
  assert.equal(
    gate.resolveForUse(outcome.secretId, {
      threadId: 'thread-secret',
      allowedHostIds: ['host-secret']
    }).ok,
    false
  )
})

test('request_secret returns only a handle and the SSH password stays in main-process options', async t => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { SecretGate } = await load('/src/main/agent/secret-gate.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')

  const host = createHostRecord('host-secret', {
    alias: 'PG-204',
    hostname: '10.0.0.204',
    port: 22,
    username: 'root',
    authMethod: 'password'
  })
  const secretGate = new SecretGate()
  const parts = []
  let capturedOptions = null
  const sshManager = {
    listDirectory: async (_host, path, options) => {
      capturedOptions = options
      return { ok: true, path, entries: [], total: 0, truncated: false }
    }
  }
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed([host.id]),
    db: { listHosts: () => [host] },
    sshManager,
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'thread-secret',
    approvalGate: new ApprovalGate(),
    secretGate,
    model: {},
    approvalPolicy: 'readonly-auto',
    threadId: 'thread-secret',
    messageId: 'message-secret',
    localDirs: [],
    localFiles: [],
    initialHosts: [host],
    userGoal: '',
    upsertPart: (part) => parts.push(part)
  })
  const tools = createAgentTools(executor)
  const request = tools.request_secret
  assert.ok(request)

  const pending = request.execute(
    {
      title: 'SSH 密码',
      question: '请输入 root 的 SSH 密码',
      hostId: host.id,
      username: 'root',
      purpose: 'ssh_password'
    },
    {
      toolCallId: 'tool-secret',
      messages: [],
      abortSignal: new AbortController().signal
    }
  )
  await Promise.resolve()
  assert.equal(parts.length, 1)
  assert.equal(parts[0].type, 'secret-request')
  assert.equal(parts[0].status, 'pending')

  assert.equal(
    secretGate.respond({
      threadId: 'thread-secret',
      messageId: 'message-secret',
      toolCallId: 'tool-secret',
      value: 'TopSecret!'
    }).accepted,
    true
  )
  const provided = await pending
  assert.equal(provided.ok, true)
  assert.equal(provided.provided, true)
  assert.doesNotMatch(JSON.stringify(provided), /TopSecret/)
  assert.doesNotMatch(JSON.stringify(parts), /TopSecret/)
  const providedPart = parts.at(-1)
  assert.equal(providedPart.status, 'provided')
  assert.equal('value' in providedPart, false)

  const sftpList = tools.sftp_list
  assert.ok(sftpList)
  const listed = await sftpList.execute(
    {
      hostId: host.id,
      path: '.',
      reason: '验证安全密码仅进入主进程连接选项',
      secretId: provided.secretId
    },
    {
      toolCallId: 'tool-sftp',
      messages: [],
      abortSignal: new AbortController().signal
    }
  )
  assert.equal(listed.ok, true)
  assert.doesNotMatch(JSON.stringify(listed), /TopSecret/)
  assert.equal(capturedOptions?.secretOverride?.hostId, host.id)
  assert.equal(capturedOptions?.secretOverride?.username, 'root')
  assert.equal(capturedOptions?.secretOverride?.password, 'TopSecret!')
})

test('SshManager uses a supplied secret override only in memory for target authentication', async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const host = createHostRecord('host-secret', {
    alias: 'PG-204',
    hostname: '10.0.0.204',
    port: 22,
    username: 'root',
    authMethod: 'password',
    password: 'stored-password'
  })
  const manager = new SshManager()
  let config = null
  manager.connectClient = async (nextConfig) => {
    config = nextConfig
    return { end() {} }
  }
  const result = await manager.openDedicatedClient(
    host,
    {
      allHosts: [host],
      secretOverride: {
        hostId: host.id,
        username: 'secure-user',
        password: 'TopSecret!'
      }
    },
    1_000
  )
  assert.equal(result.ok, true)
  assert.equal(config?.username, 'secure-user')
  assert.equal(config?.password, 'TopSecret!')
  assert.doesNotMatch(JSON.stringify({ ok: result.ok }), /TopSecret/)
})

test('write_stdin submits a stored secret to an interactive prompt without exposing it', async t => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { SecretGate } = await load('/src/main/agent/secret-gate.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')

  const host = createHostRecord('host-secret', {
    alias: 'PG-204',
    hostname: '10.0.0.204',
    port: 22,
    username: 'root',
    authMethod: 'password'
  })
  const secretGate = new SecretGate()
  const parts = []
  const audits = []
  const writes = []
  const session = {
    sessionId: 'exec-sudo',
    kind: 'local',
    hostId: '-1',
    hostAlias: '本机',
    command: "sudo -S -p 'SUDOPROMPT:' true",
    cwd: process.cwd(),
    tty: false,
    running: true,
    state: 'running',
    succeeded: null,
    createdAt: 1,
    lastActivityAt: 1,
    ownerThreadId: 'thread-secret'
  }
  const localShellManager = {
    getExecSession: (id) => (id === 'exec-sudo' ? session : null),
    getExecSessionTail: () => 'SUDOPROMPT:',
    writeExecStdin: async (sessionId, chars, options) => {
      writes.push({ sessionId, chars, options })
      options.onOutput?.('stdout', `echoed ${chars}`)
      return {
        ok: true,
        state: 'running',
        succeeded: null,
        sessionId,
        running: true,
        output: `echoed ${chars}`,
        exitCode: null,
        durationMs: 5,
        tty: false,
        hostAlias: '本机'
      }
    },
    closeExecSession: () => true,
    getExecSessionView: () => null,
    listExecSessions: () => [],
    closeShellSessionsForThread: () => {}
  }
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed([host.id]),
    db: {
      getAuditLogBySessionId: () => null,
      getSettings: () => ({}),
      listHosts: () => [host]
    },
    sshManager: { getExecSession: () => null, getExecSessionView: () => null },
    localShellManager,
    browserController: null,
    browserOwnerKey: 'thread-secret',
    approvalGate: new ApprovalGate(),
    secretGate,
    model: {},
    approvalPolicy: 'full-auto',
    threadId: 'thread-secret',
    messageId: 'message-secret',
    localDirs: [process.cwd()],
    localFiles: [],
    initialHosts: [host],
    userGoal: '',
    upsertPart: (part) => parts.push(part),
    onAuditUpdate: (entry) => audits.push(entry)
  })
  const tools = createAgentTools(executor)

  const pending = tools.request_secret.execute(
    {
      title: 'sudo 密码',
      question: '请输入本机 sudo 密码',
      purpose: 'generic'
    },
    {
      toolCallId: 'tool-local-secret',
      messages: [],
      abortSignal: new AbortController().signal
    }
  )
  await Promise.resolve()
  assert.equal(
    secretGate.respond({
      threadId: 'thread-secret',
      messageId: 'message-secret',
      toolCallId: 'tool-local-secret',
      value: 'TopSecret!'
    }).accepted,
    true
  )
  const provided = await pending
  assert.equal(provided.ok, true)
  assert.doesNotMatch(JSON.stringify(provided), /TopSecret/)

  const combined = await tools.write_stdin.execute(
    {
      sessionId: 'exec-sudo',
      chars: 'oops\n',
      secretId: provided.secretId
    },
    {
      toolCallId: 'tool-stdin-combined',
      messages: [],
      abortSignal: new AbortController().signal
    }
  )
  assert.equal(combined.ok, false)
  assert.equal(writes.length, 0)

  const written = await tools.write_stdin.execute(
    {
      sessionId: 'exec-sudo',
      secretId: provided.secretId
    },
    {
      toolCallId: 'tool-stdin-secret',
      messages: [],
      abortSignal: new AbortController().signal
    }
  )
  assert.equal(written.ok, true)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].chars, 'TopSecret!\n')
  assert.equal(writes[0].options.sensitiveInput, true)
  assert.equal(writes[0].options.redactSecret, 'TopSecret!')
  assert.doesNotMatch(JSON.stringify(written), /TopSecret/)
  assert.doesNotMatch(JSON.stringify(parts), /TopSecret/)
  assert.doesNotMatch(JSON.stringify(audits), /TopSecret/)
})

test('task activity marks a pending secret prompt as waiting for password input', async t => {
  const load = await loadModules(t)
  const { getTaskActivityLayout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )
  const layout = getTaskActivityLayout([
    {
      id: 'secret-1',
      type: 'secret-request',
      toolCallId: 'tool-secret',
      question: '请输入 SSH 密码',
      hostAlias: 'PG-204',
      username: 'root',
      status: 'pending'
    }
  ])
  assert.equal(layout.status, '等待输入密码')
  assert.equal(layout.steps[0].type, 'secret-request')
})
