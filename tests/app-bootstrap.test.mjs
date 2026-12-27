// Run the first-call benchmark in isolation with
// node --expose-gc --test --test-name-pattern='first APP_BOOTSTRAP' tests/app-bootstrap.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { ipcFixture } from './ipc-fixture.mjs'

// Count executed queries, including a statement reused with different bindings.
// APP_BOOTSTRAP must be synchronous. Restore the SQLite methods before yielding.
function measureRead(db, read) {
  const prototype = Object.getPrototypeOf(db.db.prepare('SELECT 1'))
  const methods = ['all', 'get', 'iterate', 'run']
  const original = new Map(methods.map(name => [name, prototype[name]]))
  const queries = { reads: 0, writes: 0 }
  try {
    for (const [name, method] of original) {
      prototype[name] = function (...args) {
        if (name === 'run') queries.writes++
        else queries.reads++
        return method.apply(this, args)
      }
    }
    globalThis.gc?.()
    const cpu = process.cpuUsage()
    const start = performance.now()
    const state = read()
    const elapsedMs = performance.now() - start
    const spent = process.cpuUsage(cpu)
    const cpuMs = (spent.user + spent.system) / 1000
    return { state, timing: { elapsedMs: +elapsedMs.toFixed(2), cpuMs, ...queries } }
  } finally {
    for (const [name, method] of original) prototype[name] = method
  }
}

async function seedWorkspace(t, count) {
  const fixture = await ipcFixture(t)
  const { load, db } = fixture
  const { createProjectRecord, createThreadRecord, createHostRecord } = await load('/src/shared/records.ts')
  const settings = db.getSettings()
  for (const id of ['hop', 'target']) {
    db.insertHost(createHostRecord(id, {
      alias: id, hostname: id + '.invalid', username: 'fixture', authMethod: 'password',
      jumpChains: id === 'target' ? [{ id: 'chain', hopHostIds: ['hop'], isDefault: true }] : []
    }))
  }
  const scope = { localDirs: ['/fixture'], localFiles: ['/fixture/file'], hostIds: ['target'] }
  db.insertProject(createProjectRecord('project', {
    name: 'Example', customCommands: [{ id: 'c', command: 'status_test', prompt: 'fixture' }], ...scope
  }))
  for (let i = 0; i < count; i++) {
    const threadId = 't' + i
    const thread = createThreadRecord(threadId, { ...scope, projectId: 'project', title: 'Session ' + i }, settings)
    db.insertThread(thread)
    if (i % 10) db.markThreadTitleAutoRound(threadId, 1)
    for (const role of ['user', 'assistant']) {
      db.upsertMessage({
        threadId, role, id: role + i, createdAt: 100,
        parts: [{ type: 'text', id: 'p', text: role + i + '合成内容'.repeat(20) }]
      })
    }
  }
  return fixture
}

for (const count of [1, 100, 1000]) {
  test('first APP_BOOTSTRAP has bounded query count for ' + count + ' threads', async t => {
    const { db, invoke } = await seedWorkspace(t, count)
    const { state, timing } = measureRead(db, () => invoke('APP_BOOTSTRAP'))
    t.diagnostic(JSON.stringify({ threads: count, messages: 2 * count, bytes: Buffer.byteLength(JSON.stringify(state)), ...timing }))
    if (count === 1000) {
      for (const scope of ['mcp', 'threadMetadata', { kind: 'threadMetadata', threadId: 't99' }]) {
        const result = measureRead(db, () => invoke('WORKSPACE_CHANGES', [scope]))
        t.diagnostic(JSON.stringify({ scope, bytes: Buffer.byteLength(JSON.stringify(result.state)), ...result.timing }))
        assert.ok(result.timing.reads <= (scope === 'mcp' ? 1 : 8))
        assert.equal(result.timing.writes, 0)
        assert.equal('messagesByThread' in result.state, false)
        if (typeof scope === 'object') {
          assert.equal(result.timing.reads, 2)
          assert.equal(result.state.threadPatch.threads.length, 1)
          assert.equal(result.state.threadPatch.resourceAuthorizations.length, 4)
          assert.ok(Buffer.byteLength(JSON.stringify(result.state)) < 1500)
        }
      }
    }
    assert.equal(state.threads.length, count)
    assert.equal(state.projects.length, 1)
    assert.equal(state.resourceAuthorizations.length, count * 4)
    assert.deepEqual(Object.keys(state.messagesByThread), state.threads.map(thread => thread.id))
    for (let i = 0; i < count; i++) {
      const messages = state.messagesByThread['t' + i]
      assert.deepEqual(messages.map(message => message.id), ['user' + i, 'assistant' + i])
    }
    assert.equal(timing.writes, 0)
    assert.ok(timing.reads <= 16, 'startup should not query per thread or project')
  })
}

test('bootstrap preserves empty and archived histories, compression, order and scoped grants', async t => {
  const { db, invoke, runtime } = await seedWorkspace(t, 2)
  const empty = invoke('THREAD_CREATE', {
    title: 'empty', projectId: null, hostIds: [], localFiles: [], localDirs: []
  })
  db.upsertMessage({
    threadId: 't0', id: 'first', createdAt: 1, role: 'user',
    parts: [{ type: 'text', id: 'c', text: '正文'.repeat(2048) }]
  })
  db.updateThread('t0', { isArchived: true })
  db.compressThreadMessages('t0')
  assert.equal(db.getMessageStorageCodec('first'), 'zstd')
  const expiresAt = runtime.approvalGate.grantTemporaryResources('t0', {
    hostIds: ['target', 'hop', 'extra'], localDirs: ['/fixture', '/temporary'], localFiles: ['/fixture/file']
  }, 60_000)
  const expected = Object.fromEntries(db.listThreads().map(({ id }) => [id, db.listMessagesByThread(id)]))
  const state = invoke('APP_BOOTSTRAP')
  assert.deepEqual(state.messagesByThread, expected)
  assert.deepEqual(state.pendingByThread[empty.id], [])
  const forThread = id => state.resourceAuthorizations.filter(item => item.threadId === id)
  assert.deepEqual(forThread(empty.id), [])
  const granted = [
    { kind: 'host', resourceId: 'target', source: 'granted' },
    { kind: 'host', resourceId: 'hop', source: 'jump-dependency' },
    { kind: 'directory', resourceId: '/fixture', source: 'granted' },
    { kind: 'file', resourceId: '/fixture/file', source: 'granted' }
  ]
  assert.deepEqual(forThread('t1'), granted.map(item => ({ ...item, threadId: 't1' })))
  granted.splice(2, 0,
    { kind: 'host', resourceId: 'extra', source: 'temporary', expiresAt },
    { kind: 'directory', resourceId: '/temporary', source: 'temporary', expiresAt })
  assert.deepEqual(forThread('t0'), granted.map(item => ({ ...item, threadId: 't0' })))
})

test('bootstrap schedules the first 20 eligible titles once in thread order', async t => {
  const { db, invoke } = await seedWorkspace(t, 221)
  db.updateThread('t220', { isArchived: true })
  db.updateThread('t10', { isPinned: true })
  const expected = db.listThreads()
    .filter(thread => !thread.isArchived && db.getThreadTitleAutoRound(thread.id) === 0)
    .slice(0, 20).map(thread => thread.id)
  assert.equal(expected.length, 20)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // Stop the delayed refresh at its live-thread recheck. No model is needed.
  const lookup = t.mock.method(db, 'getThread', () => null)
  invoke('APP_BOOTSTRAP')
  invoke('APP_BOOTSTRAP')
  t.mock.timers.tick(899)
  assert.equal(lookup.mock.callCount(), 0)
  t.mock.timers.tick(1)
  await nextTurn()
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments[0]), expected)
})
