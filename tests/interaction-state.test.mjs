import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { ipcFixture } from './ipc-fixture.mjs'

async function setup(t) {
  const { db, invoke, runtime } = await ipcFixture(t)
  const create = () => invoke('THREAD_CREATE', {
    title: 'test', projectId: null, localDirs: [], localFiles: [], hostIds: []
  }).id
  const id = create()
  const other = create()
  const old = { threadId: id, messageId: 'old', toolCallId: 'same' }
  const live = { threadId: other, messageId: 'live', toolCallId: 'same' }
  const add = ({ threadId, messageId }, parts) => db.upsertMessage({
    id: messageId, threadId, parts, role: 'assistant', isStreaming: true, createdAt: 100
  })
  const get = () => db.getMessage(id, old.messageId)
  t.after(() => runtime.userChoiceGate.rejectAllPending())
  return { invoke, db, runtime, old, live, add, get }
}

for (const [name, type, action, expired] of [
  ['userChoiceGate', 'user-choice-request', 'USER_CHOICE_RESPOND', 'cancelled'],
  ['secretGate', 'secret-request', 'SECRET_RESPOND', 'expired']
]) {
  test(type + ' expires in its own message even if a different thread is waiting on the same call ID', async t => {
    const { invoke, old, live, runtime, add, get } = await setup(t)
    const part = { id: 'part', status: 'pending', type, toolCallId: 'same' }
    add(old, [part])
    add(live, [part])
    const pending = runtime[name].waitForResponse({ ...live, question: 'test', options: [], allowOther: true })
    assert.equal(invoke(action, { ...old, customText: 'yes', value: 'input' }).accepted, false)
    assert.equal(get().parts[0].status, expired)
    assert.equal(get().isStreaming, false)
    const saved = get().completedAt
    assert.ok(saved)
    assert.equal(invoke(action, old).accepted, false)
    assert.equal(get().completedAt, saved)
    const state = invoke('APP_BOOTSTRAP')
    const message = state.messagesByThread[live.threadId][0]
    assert.ok(message.isStreaming)
    assert.equal(message.parts[0].status, 'pending')
    runtime[name].clearThread(live.threadId)
    assert.equal((await pending).outcome, 'cancelled')
  })
}

test('an expired approval cannot finish a message still awaiting another answer', async t => {
  const { invoke, runtime, old, add, get } = await setup(t)
  const choice = { ...old, toolCallId: 'other-choice' }
  add(old, [
    { type: 'approval-request', id: 'approval', toolCallId: old.toolCallId, status: 'pending' },
    { type: 'execution-badge', id: 'exec', toolCallId: old.toolCallId, status: 'running' },
    { type: 'user-choice-request', id: 'choice', toolCallId: choice.toolCallId, status: 'pending' }
  ])
  const pending = runtime.userChoiceGate.waitForResponse({ ...choice, question: 'test', options: [], allowOther: true })
  assert.equal(invoke('APPROVAL_DECIDE', { ...old, decision: 'approve' }).accepted, false)
  const current = get()
  assert.equal(current.isStreaming, true)
  assert.equal(current.completedAt, undefined)
  assert.deepEqual(current.parts.map(p => p.status), ['rejected', 'failed', 'pending'])
  runtime.userChoiceGate.clearThread(choice.threadId)
  await pending
  invoke('USER_CHOICE_RESPOND', choice)
  assert.equal(get().isStreaming, false)
})

test('bootstrap reconciles old prompts while a newer turn in that thread is running', async t => {
  const { invoke, runtime, old, add } = await setup(t)
  add(old, [{ type: 'secret-request', id: 'key', toolCallId: 'same', status: 'pending' }])
  runtime.run = async () => ({ parts: [] })
  const { assistantMessage } = invoke('THREAD_SEND_MESSAGE', {
    threadId: old.threadId, content: 'retry', hostIds: [], localFiles: [], localDirs: [], approvalPolicy: 'confirm-all'
  })
  const messages = invoke('APP_BOOTSTRAP').messagesByThread[old.threadId]
  const stale = messages.find(message => message.id === old.messageId)
  const current = messages.find(message => message.id === assistantMessage.id)
  await nextTurn()
  assert.equal(stale.parts[0].status, 'expired')
  assert.equal(stale.isStreaming, false)
  assert.equal(current.approvalPolicy, 'confirm-all')
  assert.equal(current.isStreaming, true)
})

test('fork settles only the copied prompts and streaming state before returning or persisting them', async t => {
  const { db, invoke, runtime, old, add } = await setup(t)
  const { threadId } = old
  const approval = runtime.approvalGate.waitForDecision(old)
  t.after(() => runtime.approvalGate.clearThread(threadId))
  db.upsertMessage({ id: 'answered', threadId, role: 'assistant', createdAt: 1, completedAt: 10,
    parts: [{ id: 'previous', type: 'user-choice-request', toolCallId: 'previous',
      status: 'answered', answer: 'keep' }] })
  add(old, [
    { type: 'approval-request', id: 'a', toolCallId: old.toolCallId, status: 'pending' },
    { type: 'approval-request', id: 'b', toolCallId: 'approved', status: 'approved' },
    { type: 'execution-badge', id: 'e', toolCallId: old.toolCallId, status: 'running' },
    { type: 'secret-request', id: 's', toolCallId: 'secret', status: 'pending' },
    { type: 'user-choice-request', id: 'c', toolCallId: 'choice', status: 'pending' },
    { type: 'context-compaction', id: 'k', status: 'running' }
  ])
  add({ ...old, messageId: 'stream' }, [{ type: 'text', id: 'text', text: 'unfinished' }])
  const before = db.listMessagesByThread(threadId)
  const fork = invoke('THREAD_FORK', threadId)
  assert.deepEqual(db.listMessagesByThread(threadId), before)
  assert.ok(runtime.approvalGate.isActive(old.toolCallId, old))
  assert.deepEqual(db.listMessagesByThread(fork.thread.id), fork.messages)
  const [answered, waiting, partial] = fork.messages
  assert.deepEqual(answered.parts, before[0].parts)
  assert.deepEqual(waiting.parts.map(part => part.status),
    ['rejected', 'rejected', 'failed', 'expired', 'cancelled', 'stopped'])
  assert.ok(waiting.parts[3].settledAt >= waiting.createdAt)
  assert.equal(partial.parts[0].text, 'unfinished')
  for (const copy of fork.messages) {
    assert.equal(copy.isStreaming, false)
    assert.ok(copy.completedAt >= copy.createdAt)
  }
  runtime.approvalGate.clearThread(threadId)
  await approval
})

test('late approvals settle only their own pending audit even beyond the first page', async t => {
  const { invoke, db, old, live, add } = await setup(t)
  add(old, [{ type: 'approval-request', id: 'part', toolCallId: 'same', status: 'pending' }])
  const audit = { ...old, id: 'old-entry', hostId: '', hostAlias: 'local', timestamp: '12:00',
    command: 'action', summary: 'test', category: 'readonly', status: 'pending' }
  db.insertAuditLog(audit)
  for (let i = 0; i < 110; i++) {
    db.insertAuditLog({ ...audit, id: 'filler-' + i, toolCallId: String(i), status: 'completed' })
  }
  db.insertAuditLog({ ...audit, ...live, id: 'other-entry' })
  assert.ok(!db.listAuditLogs().some(entry => entry.id === audit.id))
  assert.equal(db.getPendingAudit(old).id, audit.id)
  assert.equal(invoke('APPROVAL_DECIDE', { ...old, decision: 'approve' }).accepted, false)
  assert.equal(db.getPendingAudit(old), null)
  assert.equal(db.getPendingAudit(live).id, 'other-entry')
  assert.equal(db.listAuditLogs(200).find(entry => entry.id === audit.id).status, 'rejected')
})
