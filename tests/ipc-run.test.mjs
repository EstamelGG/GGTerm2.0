import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { ipcFixture } from './ipc-fixture.mjs'

test('IPC requires both identifiers and never changes a queue or a different active turn', async t => {
  const { invoke, runtime } = await ipcFixture(t)
  const update = t.mock.fn((thread, msg) => thread === 'a' && msg === 'now')
  runtime.updateApprovalPolicy = update
  const change = data => invoke('AGENT_APPROVAL_POLICY_UPDATE', { approvalPolicy: 'full-auto', ...data })
  assert.equal(change({}).ok, false)
  assert.equal(change({ threadId: 'a' }).ok, false)
  assert.equal(update.mock.callCount(), 0)
  assert.equal(change({ threadId: 'a', messageId: 'old' }).ok, false)
  assert.equal(change({ threadId: 'a', messageId: 'now' }).ok, true)
  assert.deepEqual(update.mock.calls.at(-1).arguments, ['a', 'now', 'full-auto'])
})

test('scheduler follows real run failures, rejects overlap and never publishes a phantom message', async t => {
  const { db, runtime, invoke, notifications, task } = await ipcFixture(t)
  const start = () => invoke('SCHEDULED_TASK_RUN', task.id)
  const status = () => db.getSettings().scheduledTasks[0].lastRunStatus
  const inputs = []
  runtime.run = async options => {
    inputs.push(options)
    options.onFailure()
    return { parts: [{ id: 'error', type: 'text', text: 'failed' }] }
  }
  const first = start()
  assert.equal(first.ok, true)
  const messages = () => db.listMessagesByThread(first.threadId)
  assert.equal(status(), 'running')
  assert.equal(start().ok, false)
  assert.equal(messages().length, 2)
  invoke('SCHEDULED_TASKS_UPDATE', [{ ...task, name: 'edited' }])
  assert.equal(status(), 'running')
  await nextTurn()
  assert.equal(status(), 'failed')
  assert.equal(messages().at(-1).status, 'failed')
  assert.equal(messages().some(item => item.isStreaming), false)
  assert.equal(notifications.length, 1)
  assert.deepEqual(inputs[0].localDirs, [])
  assert.equal(inputs[0].allowLocalExecution, false)
  assert.equal(inputs[0].approvalPolicy, 'confirm-all')
  runtime.run = async () => ({ parts: [] })
  assert.equal(start().threadId, first.threadId)
  await nextTurn()
  assert.equal(status(), 'completed')
  assert.equal(notifications.length, 1)
})

test('a scheduled cancellation cannot be reported as a success by the UI stream', async t => {
  const { db, invoke, runtime } = await ipcFixture(t)
  runtime.run = async () => ({ parts: [] })
  const { threadId } = invoke('SCHEDULED_TASK_RUN', 'job')
  assert.equal(invoke('THREAD_STOP_AGENT', { threadId }).ok, true)
  await nextTurn()
  assert.equal(db.getSettings().scheduledTasks[0].lastRunStatus, 'cancelled')
  assert.equal(db.listMessagesByThread(threadId).at(-1).isStreaming, false)
})

test('a scheduled task without a model cannot start or leave a streaming message', async t => {
  const { db, invoke } = await ipcFixture(t)
  db.saveSecret('model_api_key', null)
  assert.equal(invoke('SCHEDULED_TASK_RUN', 'job').ok, false)
  assert.equal(db.getSettings().scheduledTasks[0].lastRunStatus, 'failed')
  assert.equal(db.listThreads().length, 0)
})

test('disabling local execution hides file tools, blocks local sessions and propagates to children', async t => {
  const { load, dir, db, runtime } = await ipcFixture(t)
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  runtime.approvalGate.grantTemporaryResources('t', { localDirs: [dir] }, 60_000)
  const executor = new AgentToolExecutor({
    db, allowLocalExecution: false, approvalPolicy: 'full-auto', approvalGate: runtime.approvalGate,
    threadId: 't', messageId: 'm', localDirs: [dir], localFiles: ['old'], initialHosts: [],
    sshManager: { getExecSession: () => null, listExecSessions: () => [] },
    localShellManager: {}, modelDefaults: {}, subAgentManager: {}, upsertPart() {}
  })
  const tools = createAgentTools(executor)
  assert.deepEqual(executor.allLocalDirs, [])
  assert.deepEqual(executor.allLocalFiles, [])
  assert.equal(executor.getSubAgentParentContext().allowLocalExecution, false)
  assert.equal(tools.local_read_file, undefined)
  assert.equal(tools.sftp_download, undefined)
  assert.ok(tools.sftp_read)
  db.saveSettings({ mcpClients: [{ id: 'proc', name: 'fixture', enabled: true, transport: 'stdio', command: 'fixture' }] })
  for (const name of ['create_mcp_server', 'update_mcp_server', 'test_mcp_server']) {
    const result = await tools[name].execute({ serverId: 'proc', command: 'fixture', reason: 'test' }, { toolCallId: name })
    assert.equal(result.ok, false, name)
    assert.match(result.error, /本机/, name)
  }
  for (const name of ['exec_command', 'run_background_command', 'write_stdin',
    'close_exec_session', 'request_resource_authorization']) {
    const output = await tools[name].execute({
      hostId: '-1', sessionId: 'test', command: 'pwd', localDirs: [dir], reason: 'test'
    }, { toolCallId: name })
    assert.equal(output.ok, false, name)
    assert.match(output.error, /本机/, name)
  }
})

test('stream updates do not decode conversation history or reopen settled messages', async t => {
  const { db, runtime, invoke } = await ipcFixture(t)
  const part = { id: 'part', type: 'text', text: 'answer' }
  let update
  let queries
  const reads = []
  runtime.run = async options => {
    update = options.onPartUpdate
    queries = t.mock.method(db, 'listMessagesByThread')
    let history = 1 // The triggering user message precedes the streaming assistant.
    for (const count of [1, 100, 1000]) {
      while (history < count) {
        db.upsertMessage({
          id: 'history-' + history, threadId: options.threadId, role: 'user', createdAt: history++, parts: [part]
        })
      }
      const before = queries.mock.callCount()
      for (let i = 0; i < 25; i++) update(part, [part])
      reads.push(queries.mock.callCount() - before)
    }
    return { parts: [part] }
  }
  const { threadId } = invoke('SCHEDULED_TASK_RUN', 'job')
  await nextTurn()
  const before = queries.mock.callCount()
  const revised = { ...part, text: 'updated' }
  update(revised, [revised])
  assert.equal(queries.mock.callCount(), before)
  assert.deepEqual(reads, [0, 0, 0])
  const message = db.listMessagesByThread(threadId).at(-1)
  assert.equal(message.isStreaming, false)
  assert.equal(message.parts[0].text, 'updated')
  db.deleteThread(threadId)
  assert.doesNotThrow(() => update(part, [part]))
})

test('a synchronous preflight failure settles the pending message and leaves the conversation reusable', async t => {
  const { db, invoke, runtime } = await ipcFixture(t)
  const read = t.mock.method(db, 'getModelTranscriptsByThread', () => { throw new Error('history unavailable') })
  const failed = invoke('SCHEDULED_TASK_RUN', 'job')
  assert.equal(failed.ok, false)
  const threadId = db.listThreads()[0].id
  const last = db.listMessagesByThread(threadId).at(-1)
  assert.equal(last.isStreaming, false)
  assert.equal(last.status, 'failed')
  assert.match(last.parts.at(-1).text, /history unavailable/)
  assert.equal(db.getSettings().scheduledTasks[0].lastRunStatus, 'failed')
  read.mock.restore()
  runtime.run = async () => ({ parts: [] })
  const next = invoke('THREAD_SEND_MESSAGE', {
    threadId, content: 'retry', hostIds: [], localFiles: [], localDirs: [], approvalPolicy: 'confirm-all'
  })
  assert.ok(next.assistantMessage.isStreaming)
  await nextTurn()
  assert.equal(db.listMessagesByThread(threadId).at(-1).status, 'completed')
})

test('resuming a stored child uses its parent message and never inherits a more permissive application default', async t => {
  const { db, invoke, runtime, subAgents } = await ipcFixture(t)
  runtime.run = async () => ({ parts: [] })
  const { threadId } = invoke('SCHEDULED_TASK_RUN', 'job')
  await nextTurn()
  const parent = db.listMessagesByThread(threadId).at(-1)
  db.saveSettings({ defaultApprovalPolicy: 'full-auto' })
  db.upsertMessage({ ...parent, parts: [{
    id: 'summary', type: 'subagent-summary', runIds: ['child', 'legacy'], totalCount: 2, runningCount: 0, label: 'done'
  }] })
  const run = {
    threadId, title: 'test', hostId: '', hostAlias: '', steps: [], status: 'completed', startedAt: 1, updatedAt: 2
  }
  db.upsertSubAgent({ ...run, id: 'child', parentMessageId: parent.id, approvalPolicy: 'readonly-auto', allowLocalExecution: false })
  db.upsertSubAgent({ ...run, id: 'legacy' })
  const resume = t.mock.method(subAgents, 'sendMessageToSubAgent', async () => ({ ok: true }))
  const read = t.mock.method(db, 'listMessagesByThread')
  for (const [runId, policy] of [['child', 'readonly-auto'], ['legacy', 'confirm-all']]) {
    const result = await invoke('SUBAGENT_SEND_MESSAGE', { runId, message: 'continue' })
    assert.equal(result.ok, true, result.error)
    const [ctx] = resume.mock.calls.at(-1).arguments
    assert.equal(ctx.messageId, parent.id)
    assert.equal(ctx.approvalPolicy, policy)
    assert.equal(ctx.allowLocalExecution, false)
    assert.deepEqual(ctx.localDirs, [])
    if (runId === 'child') assert.equal(read.mock.callCount(), 0)
  }
})

test('IPC validates pinned host IDs before starting a model run and keeps them turn-local', async t => {
  const { db, invoke, runtime, load } = await ipcFixture(t)
  const { createHostRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const { hostMentionToken } = await load('/src/shared/composer-directives.ts')
  const hostIds = ['host-123', 'host-456']
  for (const [i, id] of hostIds.entries()) {
    db.insertHost(createHostRecord(id, {
      alias: i ? '邮箱服务器0' : '邮箱服务器', hostname: '192.0.2.1', port: 22, username: 'ops', authMethod: 'password'
    }))
  }
  db.insertThread(createThreadRecord('t', { title: 'test', hostIds }, db.getSettings()))
  const runs = []
  runtime.run = async options => { runs.push(options); return { parts: [] } }
  const send = content => invoke('THREAD_SEND_MESSAGE', {
    threadId: 't', content, hostIds, localFiles: [], localDirs: [], approvalPolicy: 'full-auto'
  })
  for (const bad of ['@192.0.2.1 查看 CPU', '@{邮箱服务器|deleted} 查看 CPU']) {
    assert.equal(send(bad).assistantMessage.status, 'failed')
    await nextTurn()
    assert.equal(runs.length, 0)
  }
  for (const id of hostIds) {
    const target = db.listHosts().find(h => h.id === id)
    send('@' + hostMentionToken(target) + ' 查看 CPU')
    await nextTurn()
    const run = runs.at(-1)
    assert.deepEqual(run.parsedDirective.mentionedHostIds, [id])
    assert.deepEqual(run.hosts.map(h => h.id).sort(), hostIds)
    assert.equal(run.scheduledHostIds, undefined)
  }
  assert.equal(runs.length, 2)
})

test('a scheduled prompt cannot add a saved host outside its configured IDs', async t => {
  const { db, invoke, runtime, load } = await ipcFixture(t, { prompt: '@host-456 check', hostIds: [] })
  const { createHostRecord } = await load('/src/shared/records.ts')
  db.insertHost(createHostRecord('host-456', {
    alias: 'mail', hostname: '192.0.2.2', port: 22, username: 'ops', authMethod: 'password'
  }))
  runtime.run = t.mock.fn(async () => ({ parts: [] }))
  assert.equal(invoke('SCHEDULED_TASK_RUN', 'job').ok, false)
  await nextTurn()
  assert.equal(runtime.run.mock.callCount(), 0)
  assert.match(db.listMessagesByThread(db.listThreads()[0].id).at(-1).parts.at(-1).text, /计划任务配置范围/)
})
