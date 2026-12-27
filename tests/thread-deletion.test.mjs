import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs, { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { ipcFixture } from './ipc-fixture.mjs'

async function fixture(t) {
  const cleanup = []
  const pendingOperations = []
  // Release paused work before the IPC fixture tears down its database and timer.
  t.after(async () => {
    for (const finish of cleanup) finish()
    let timer
    try {
      await Promise.race([
        Promise.allSettled(pendingOperations),
        new Promise(resolve => { timer = setTimeout(resolve, 1000) })
      ])
    } finally {
      clearTimeout(timer)
    }
    await nextTurn()
  })
  const pause = () => {
    const deferred = Promise.withResolvers()
    cleanup.push(deferred.resolve)
    return deferred
  }
  const ctx = await ipcFixture(t)
  const { db, load, runtime, shell, localShell } = ctx
  const invoke = (...args) => {
    const result = ctx.invoke(...args)
    if (result instanceof Promise) pendingOperations.push(result.catch(() => {}))
    return result
  }
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const create = () => invoke('THREAD_CREATE', {
    title: 'test', projectId: null, localDirs: [], localFiles: [], hostIds: []
  }).id
  const executor = threadId => new AgentToolExecutor({
    db, threadId, messageId: 'delete', initialHosts: [], approvalPolicy: 'full-auto',
    approvalGate: runtime.approvalGate, localDirs: [], localFiles: [], upsertPart() {},
    sshManager: shell, localShellManager: localShell
  })
  const send = threadId => invoke('THREAD_SEND_MESSAGE', {
    threadId, content: 'test', approvalPolicy: 'confirm-all', mode: 'queue',
    localDirs: [], localFiles: [], hostIds: []
  })
  const remove = (source, threadId) => createAgentTools(executor(source)).delete_thread.execute(
    { threadId, reason: 'remove' }, { toolCallId: 'call' }
  )
  return { ...ctx, create, send, remove, executor, pause, cleanup, invoke }
}

test('IPC joins duplicate deletes and waits for a cancelled writer before removing its queue and data', { timeout: 15000 }, async t => {
  const { db, runtime, invoke, send, pause } = await fixture(t)
  const release = pause()
  let input
  runtime.run = t.mock.fn(async options => {
    input = options
    await release.promise
    return { parts: [] }
  })
  const { threadId } = invoke('SCHEDULED_TASK_RUN', 'job')
  await nextTurn()
  assert.equal(send(threadId).pending, true)
  const deleting = invoke('THREAD_DELETE', threadId)
  const duplicate = invoke('THREAD_DELETE', threadId)
  await nextTurn()
  assert.equal(input.abortSignal.aborted, true)
  assert.equal(db.listMessagesByThread(threadId).length, 2)
  assert.throws(() => send(threadId))
  release.resolve()
  assert.deepEqual(await deleting, { deleted: true })
  assert.deepEqual(await duplicate, { deleted: true })
  assert.equal(runtime.run.mock.callCount(), 1)
  assert.equal(db.getSettings().scheduledTasks[0].lastRunStatus, 'cancelled')
  assert.equal(db.listThreads().length, 0)
  assert.throws(() => send(threadId), /会话不存在/)
  assert.doesNotThrow(() => input.onPartUpdate({ id: 'late', type: 'text', text: 'late' }, []))
  assert.doesNotThrow(() => input.onContextSummary({ summary: 'late' }))
  assert.doesNotThrow(() => input.onAuditUpdate({ threadId, id: 'late' }))
  assert.equal(db.listAuditLogsPage({ threadId }).total, 0)
})

test('Agent delete refuses its own thread and settles all interactions solely for the target', { timeout: 15000 }, async t => {
  const { runtime, create, remove, invoke, db, cleanup, load } = await fixture(t)
  const source = create()
  const target = create()
  const { aiDebugStore } = await load('/src/main/agent/ai-debug-store.ts')
  aiDebugStore.startRound({ threadId: source, kind: 'model' })
  aiDebugStore.startRound({ threadId: target, kind: 'model' })
  const folder = invoke('FILE_SESSION_TEMP_DIR', target)
  const request = { threadId: target, toolCallId: 'same', messageId: 'm' }
  cleanup.push(() => {
    runtime.approvalGate.clearThread(target)
    runtime.approvalGate.clearThread(source)
    runtime.userChoiceGate.clearThread(target)
    runtime.secretGate.clearThread(target)
  })
  const approval = runtime.approvalGate.waitForDecision(request)
  const choice = runtime.userChoiceGate.waitForResponse(request)
  const secret = runtime.secretGate.waitForResponse(request)
  const other = { ...request, threadId: source }
  const otherApproval = runtime.approvalGate.waitForDecision(other)
  assert.equal((await remove(source, source)).ok, false)
  assert.equal((await remove(source, target)).ok, true)
  assert.equal(runtime.approvalGate.isActive('same', request), false)
  assert.equal(runtime.userChoiceGate.isActive('same'), false)
  assert.equal(runtime.secretGate.isActive('same'), false)
  assert.deepEqual(await approval, { decision: 'rejected' })
  assert.deepEqual(await choice, { outcome: 'cancelled' })
  assert.deepEqual(await secret, { outcome: 'cancelled' })
  assert.equal(runtime.approvalGate.isActive('same', other), true)
  runtime.approvalGate.clearThread(source)
  await otherApproval
  assert.equal(existsSync(folder), false)
  assert.deepEqual(aiDebugStore.listSummaries().map(item => item.threadId), [source])
  assert.deepEqual(db.listThreads().map(t => t.id), [source])
})

test('delete drains paused child sessions and late tool writes only for this thread', { timeout: 15000 }, async t => {
  const { db, create, invoke, subAgents, executor, pause } = await fixture(t)
  const target = create()
  const other = create()
  const pending = pause()
  const paused = {
    run: { threadId: target, id: 'child', status: 'paused' }, abortController: new AbortController(),
    activePromise: pending.promise, pauseResolvers: [t.mock.fn()], pendingParentMessages: [{ content: 'unread' }]
  }
  const keep = {
    run: { threadId: other, id: 'keep' }, abortController: new AbortController(),
    pauseResolvers: [], pendingParentMessages: []
  }
  subAgents.sessions.set('child', paused)
  subAgents.sessions.set('keep', keep)
  subAgents.parentInboxByThread.set(target, ['pending'])
  subAgents.runIdsByParentMessage.set(target + ':message', ['child'])
  const directory = invoke('FILE_SESSION_TEMP_DIR', target)
  const release = pause()
  const writer = executor(target)
  const job = writer.runGated({
    toolName: 'write', toolCallId: 'write', action: 'save', category: 'mutation', reason: 'test',
    execute: async () => {
      await release.promise
      await writeFile(join(directory, 'test'), 'saved')
      return { ok: true }
    }
  })
  const deleting = invoke('THREAD_DELETE', target)
  await nextTurn()
  assert.equal(paused.abortController.signal.aborted, true)
  assert.equal(paused.pendingParentMessages.length, 0)
  assert.equal(keep.abortController.signal.aborted, false)
  assert.equal((await invoke('SUBAGENT_SEND_MESSAGE', { runId: 'child', message: 'late' })).ok, false)
  pending.resolve()
  await nextTurn()
  assert.equal(existsSync(directory), true)
  assert.equal(db.listThreads().length, 2)
  release.resolve()
  assert.equal((await job).ok, true)
  assert.deepEqual(await deleting, { deleted: true })
  assert.equal(existsSync(directory), false)
  assert.equal(subAgents.sessions.has('child'), false)
  const upsert = t.mock.method(db, 'upsertSubAgent', () => {})
  subAgents.emitRun(paused.run, { threadId: target, messageId: 'late', upsertParentPart() {} })
  assert.equal(upsert.mock.callCount(), 0)
  assert.equal(subAgents.sessions.has('keep'), true)
  assert.equal(subAgents.parentInboxByThread.has(target), false)
  assert.equal(subAgents.runIdsByParentMessage.has(target + ':message'), false)
})

test('database delete failure preserves files and allows a later retry', { timeout: 15000 }, async t => {
  const { invoke, create, db, shell, localShell } = await fixture(t)
  const id = create()
  const path = invoke('FILE_SESSION_TEMP_DIR', id)
  const other = create()
  for (const [i, manager] of [shell, localShell].entries()) {
    for (const owner of [id, other]) {
      const sessionId = owner + i
      manager.archivedExecViews.set(sessionId, { tty: true, sessionId, ownerThreadId: owner })
    }
  }
  const remove = t.mock.method(db, 'deleteThread', () => { throw new Error('busy') })
  await assert.rejects(async () => invoke('THREAD_DELETE', id), /busy/)
  assert.equal(existsSync(path), true)
  assert.equal(invoke('INTERACTIVE_SESSIONS_LIST', id).length, 2)
  remove.mock.restore()
  assert.deepEqual(await invoke('THREAD_DELETE', id), { deleted: true })
  assert.equal(invoke('INTERACTIVE_SESSIONS_LIST', id).length, 0)
  assert.equal(invoke('INTERACTIVE_SESSIONS_LIST', other).length, 2)
  assert.equal(existsSync(path), false)
})

test('IPC waits for a pending editor save and blocks late writes and directory recreation', { timeout: 15000 }, async t => {
  const { invoke, create, pause } = await fixture(t)
  const id = create()
  const dir = invoke('FILE_SESSION_TEMP_DIR', id)
  const file = join(dir, 'busy.txt')
  await writeFile(file, 'a')
  const saving = pause()
  const release = pause()
  t.mock.method(fs.promises, 'writeFile', async (path, data, ...rest) => {
    if (path === file) {
      saving.resolve()
      await release.promise
    }
    return writeFile(path, data, ...rest)
  })
  const saved = invoke('FILE_WRITE', 'busy.txt', 'b', dir)
  await saving.promise
  const deleting = invoke('THREAD_DELETE', id)
  await nextTurn()
  assert.equal(existsSync(file), true)
  assert.equal((await invoke('FILE_WRITE', file, 'c')).ok, false)
  release.resolve()
  assert.equal((await saved).ok, true)
  assert.deepEqual(await deleting, { deleted: true })
  assert.throws(() => invoke('FILE_SESSION_TEMP_DIR', id))
  assert.equal(existsSync(dir), false)
})

test('deleting a thread during SSH acquisition never dispatches the cancelled command', { timeout: 15000 }, async t => {
  const { invoke, create, send, runtime, load, pause, shell } = await fixture(t)
  const { createHostRecord } = await load('/src/shared/records.ts')
  const host = createHostRecord('host', {
    alias: 'fixture', hostname: 'localhost', port: 22, username: 'fixture', authMethod: 'password'
  })
  const client = new EventEmitter()
  client.exec = t.mock.fn()
  const connecting = pause()
  shell.openChain = t.mock.fn(() => connecting.promise)
  const stopped = t.mock.method(shell, 'closeShellSessionsForThread')
  const id = create()
  let result
  runtime.run = async ({ abortSignal }) => {
    result = await shell.execUnified(host, 'test', { abortSignal })
    return { parts: [] }
  }
  send(id)
  await nextTurn()
  assert.equal(shell.openChain.mock.callCount(), 1)
  const deleting = invoke('THREAD_DELETE', id)
  await nextTurn()
  connecting.resolve({ ok: true, chain: { targetClient: client, cleanup() {} } })
  assert.deepEqual(await deleting, { deleted: true })
  assert.equal(result.state, 'terminated')
  assert.equal(client.exec.mock.callCount(), 0)
  assert.ok(stopped.mock.callCount() > 0)
  assert.ok(stopped.mock.calls.every(call => call.arguments[0] === id))
})

test('failed cleanup leaves an orphan that the next storage maintenance pass can remove', { timeout: 15000 }, async t => {
  const { load, create, invoke, db } = await fixture(t)
  const { runStorageMaintenance } = await load('/src/main/local/storage-maintenance.ts')
  const id = create()
  const path = invoke('FILE_SESSION_TEMP_DIR', id)
  const remove = t.mock.method(fs, 'rmSync', () => { throw new Error('busy') }, { times: 1 })
  assert.deepEqual(await invoke('THREAD_DELETE', id), { deleted: true })
  assert.equal(existsSync(path), true)
  remove.mock.restore()
  runStorageMaintenance(db)
  assert.equal(existsSync(path), false)
})

test('callbacks from an older run cannot overwrite the next context summary', { timeout: 15000 }, async t => {
  const { send, create, db, runtime } = await fixture(t)
  const attempts = []
  const save = t.mock.method(db, 'saveContextSummary', () => {})
  runtime.run = async options => {
    attempts.push(options)
    options.onContextSummary({ summaryText: 'current' })
    return { parts: [] }
  }
  const id = create()
  send(id)
  await nextTurn()
  send(id)
  await nextTurn()
  attempts[0].onContextSummary({ summaryText: 'late' })
  assert.equal(save.mock.callCount(), 2)
})

test('a completion queued in the same tick as delete cannot start a queued turn', { timeout: 15000 }, async t => {
  const { send, db, runtime, invoke, pause } = await fixture(t)
  const response = pause()
  runtime.run = t.mock.fn(() => response.promise)
  const { threadId } = invoke('SCHEDULED_TASK_RUN', 'job')
  await nextTurn()
  send(threadId)
  response.resolve({ parts: [] })
  const deleting = invoke('THREAD_DELETE', threadId)
  assert.deepEqual(await deleting, { deleted: true })
  assert.equal(db.getSettings().scheduledTasks[0].lastRunStatus, 'cancelled')
  assert.equal(runtime.run.mock.callCount(), 1)
})
