import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const marker = 'PRIVATE-EXPORT-CANARY'
const environment = { appVersion: marker, platform: marker, arch: marker }

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-export-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const load = await loadModules(t)
  const { app } = await load('electron')
  app.getPath = () => dir
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const { writeThreadExport, buildThreadExportBundle } = await load('/src/main/thread-export.ts')
  const { aiDebugStore } = await load('/src/main/agent/ai-debug-store.ts')
  const db = new GGTermDatabase(join(dir, 'workspace.db'), { encryptionKey: Buffer.alloc(32, 7) })
  t.after(() => db.close())
  const threadId = 'thread-' + marker
  for (const id of [threadId, 'other']) {
    db.insertThread(createThreadRecord(id, {
      title: marker, projectId: null, hostIds: [marker], localFiles: [marker], localDirs: [marker]
    }, db.getSettings()))
  }
  const file = join(dir, 'export.json')
  const add = (id, createdAt, parts, extra = {}) => db.upsertMessage({
    id, role: 'assistant', createdAt, threadId, parts, ...extra
  })
  const text = value => ({ id: marker, type: 'text', text: value, unknown: marker })
  add('other-msg', 1, [text(marker)], { threadId: 'other' })
  add('user-' + marker, 1, [text('你好'), { id: 'image', type: 'image', data: marker }], { role: 'user' })
  add('reply', 2, [
    { id: 'reason', type: 'reasoning', text: marker }, text('quoted "answer"'),
    { id: 'action', type: 'execution-badge', output: marker, command: marker },
    { id: 'future', type: 'unrecognized', text: marker }, text('第二段')
  ])
  add('failed', 3, [text(marker)], { status: 'failed' })
  add('partial', 4, [text(marker)], { isStreaming: true })
  add('image', 5, [{ id: 'only', type: 'image', data: marker }])
  db.saveContextSummary(threadId, 'hash', marker, 2, 2)
  db.saveMessageModelTranscript('reply', threadId, [{ role: 'assistant', content: marker }])
  db.upsertSubAgent({ id: 'child', threadId, title: marker, hostId: '', hostAlias: marker,
    status: 'completed', steps: [], startedAt: 1, updatedAt: 2 })
  const { id: roundId } = aiDebugStore.startRound({ threadId, kind: 'model', instructions: marker })
  aiDebugStore.updateRound(roundId, { toolCalls: [{ toolCallId: 'call', output: marker }] })
  t.after(() => aiDebugStore.clear(threadId))
  db.insertAuditLog({ id: 'audit', threadId, hostId: '', hostAlias: marker, timestamp: '12:00',
    command: marker, summary: marker, category: 'readonly', status: 'completed', output: marker })
  const pendingMessages = [{ id: 'pending', mode: 'queue', content: marker, imageCount: 0 }]
  const exportFile = (options = {}) => writeThreadExport(db, {
    threadId, mode: 'share', filePath: file, environment, pendingMessages, ...options
  })
  return { db, file, dir, exportFile, threadId, add, text, aiDebugStore, roundId,
    legacy: () => buildThreadExportBundle(db, threadId, environment, { pendingMessages }) }
}

test('share export writes only settled dialogue text, without sensitive metadata or unknown parts', async t => {
  const { exportFile, db, file } = await fixture(t)
  const fail = () => { throw new Error('share export must not read diagnostic sections') }
  for (const method of ['listSubAgents', 'listProjects', 'getContextSummary', 'getModelTranscriptsByThread', 'getAuditLogOutput']) {
    t.mock.method(db, method, fail)
  }
  const result = await exportFile()
  const raw = readFileSync(file, 'utf8')
  assert.ok(!raw.includes(marker))
  assert.deepEqual(JSON.parse(raw), { format: 'ggterm2-thread-share', version: 1, messages: [
    { role: 'user', text: '你好' }, { role: 'assistant', text: 'quoted "answer"\n\n第二段' }
  ] })
  assert.equal(result.bytes, Buffer.byteLength(raw))
  assert.equal(result.messageCount, 2)
})

test('diagnostic export preserves v1 data and a consistent snapshot across batches', async t => {
  const { exportFile, db, file, legacy, add, text, aiDebugStore, roundId } = await fixture(t)
  for (let i = 0; i < 340; i++) add('more-' + i, 100 + i, [text(i + '长'.repeat(1024))])
  const expected = JSON.parse(JSON.stringify(legacy()))
  for (const method of ['listSubAgents', 'listMessagesByThread', 'getModelTranscriptsByThread', 'listAuditLogsPage']) {
    t.mock.method(db, method, () => { throw new Error('unbounded read ' + method) })
  }
  let batches = 0
  const result = await exportFile({ mode: 'diagnostic', onBatch() {
    if (++batches === 1) {
      add('late', 7, [text('later update')])
      aiDebugStore.updateRound(roundId, { status: 'completed', toolResults: [{ toolCallId: 'call', output: 'later update' }] })
    }
  } })
  assert.ok(batches > 1)
  const raw = readFileSync(file, 'utf8')
  const actual = JSON.parse(raw)
  assert.equal(actual.aiDebugRounds[0].toolCalls[0].output, marker)
  assert.equal(actual.auditLogs[0].output, marker)
  assert.equal(result.bytes, Buffer.byteLength(raw))
  assert.equal(result.messageCount, expected.counts.messages)
  const { exportedAt, ...rest } = actual
  assert.ok(Date.parse(exportedAt))
  assert.deepEqual({ ...rest, exportedAt: expected.exportedAt }, expected)
})

test('space reclamation waits for the last snapshot without blocking the main thread', async t => {
  const { db, dir, threadId, add, text } = await fixture(t)
  const walBytes = () => statSync(join(dir, 'workspace.db-wal')).size
  const reclaim = () => {
    const start = performance.now()
    db.reclaimSpace()
    const elapsed = performance.now() - start
    t.diagnostic(JSON.stringify({ reclaimMs: Math.round(elapsed), walBytes: walBytes() }))
    assert.ok(elapsed < 1000, 'must not block on SQLite busy_timeout')
  }
  assert.equal(db.openThreadExport('missing'), null)
  const first = db.openThreadExport(threadId)
  const second = db.openThreadExport('other')
  try {
    db.updateThread('other', { isArchived: true })
    reclaim()
    first.close()
    add('newer', 7, [text('later')], { threadId: 'other' })
    reclaim()
    assert.ok(walBytes() > 0)
    assert.deepEqual([...second.messages].map(message => message.id), ['other-msg'])
  } finally {
    first.close()
    second.close()
  }
  assert.equal(walBytes(), 0, 'finish deferred truncation on the last close')
  db.updateThread('other', { isArchived: false })
  assert.ok(walBytes() > 0)
  reclaim()
  assert.equal(walBytes(), 0, 'truncate immediately when no export is active')
})

test('a single large diagnostic message stays intact across writes and concurrent archiving', async t => {
  const { db, add, text, threadId, file, exportFile, legacy } = await fixture(t)
  const content = '中🌍\n"'.repeat(200_000)
  const image = Buffer.alloc(2 * 1024 * 1024, 7).toString('base64')
  add('large', 6, [text(content), { id: 'png', type: 'image', data: image }])
  const expected = JSON.parse(JSON.stringify(legacy()))
  const pendingMessages = expected.pendingMessages.map(item => ({ ...item }))
  const runtime = { ...environment }
  const batches = []
  const writing = exportFile({ mode: 'diagnostic', pendingMessages, environment: runtime, onBatch(bytes) {
    batches.push(bytes)
    if (batches.length === 1) {
      db.updateThread(threadId, { isArchived: true })
      db.compressThreadMessages(threadId)
      db.saveMessageModelTranscript('reply', threadId, [{ role: 'assistant', content: 'changed' }])
    }
  }, beforePublish() {
    const { busy } = db.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    assert.equal(busy, 0, 'release the snapshot as soon as the last row is encoded')
  } })
  pendingMessages[0].content = runtime.appVersion = 'changed'
  const saved = await writing
  const largest = Math.max(...batches.map((total, i) => total - (batches[i - 1] ?? 0)))
  t.diagnostic(JSON.stringify({ bytes: saved.bytes, batches: batches.length, largest }))
  assert.equal(db.getMessageStorageCodec('large'), 'zstd')
  assert.ok(db.getThread(threadId).isArchived)
  const raw = readFileSync(file)
  assert.equal(saved.bytes, raw.length)
  const actual = JSON.parse(raw.toString('utf8'))
  assert.ok(actual.messages.at(-1).parts[0].text === content)
  assert.ok(actual.messages.at(-1).parts[1].data === image)
  assert.equal(actual.pendingMessages[0].content, marker)
  assert.equal(actual.environment.appVersion, marker)
  assert.deepEqual({ ...actual, exportedAt: expected.exportedAt }, expected)
  assert.ok(largest <= 128 * 1024)
})

test('cancelling or failing a write preserves the destination and removes staging files', async t => {
  const { exportFile, db, dir, file, threadId, add, text } = await fixture(t)
  writeFileSync(file, 'original')
  add('large', 6, [text('大🌍'.repeat(100_000))])
  const controller = new AbortController()
  let written = 0
  await assert.rejects(exportFile({ signal: controller.signal, onBatch(bytes) {
    written = bytes
    db.updateThread('other', { isArchived: true })
    db.reclaimSpace()
    controller.abort()
  } }), { name: 'AbortError' })
  assert.ok(written > 0 && written <= 128 * 1024, 'cancel before writing the whole message')
  assert.equal(statSync(join(dir, 'workspace.db-wal')).size, 0, 'cancel also releases deferred maintenance')
  assert.equal(readFileSync(file, 'utf8'), 'original')
  const occupied = join(dir, 'occupied')
  mkdirSync(occupied)
  await assert.rejects(exportFile({ filePath: occupied }))
  await assert.rejects(exportFile({ mode: 'bad' }))
  db.deleteThread(threadId)
  await assert.rejects(exportFile())
  assert.equal(readFileSync(file, 'utf8'), 'original')
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.part')), [])
})
