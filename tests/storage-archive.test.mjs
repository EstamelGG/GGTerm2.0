import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

async function storageFixture(t) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const rootDir = mkdtempSync(join(tmpdir(), 'ggterm-storage-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const userData = join(rootDir, 'GGTerm')
  app.getPath = () => userData
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const resource = await load('/src/main/local/resource-library.ts')
  const { runStorageMaintenance } = await load('/src/main/local/storage-maintenance.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const insertThread = (id) =>
    db.insertThread(
      createThreadRecord(id, { title: id, projectId: null, ...blank }, db.getSettings())
    )
  return { db, resource, runStorageMaintenance, insertThread }
}

test('archives set metadata and compressed messages decode transparently', async t => {
  const { db, insertThread } = await storageFixture(t)
  const thread = insertThread('thread-compress')
  const smallParts = [{ id: 'p-small', type: 'text', text: 'short' }]
  const bigParts = [
    { id: 'p-big', type: 'text', text: 'x'.repeat(5000) },
    { id: 'p-big-2', type: 'reasoning', text: 'y'.repeat(5000), isComplete: true }
  ]
  db.upsertMessage({
    id: 'msg-small',
    threadId: thread.id,
    role: 'assistant',
    parts: smallParts,
    createdAt: 1
  })
  db.upsertMessage({
    id: 'msg-big',
    threadId: thread.id,
    role: 'assistant',
    parts: bigParts,
    createdAt: 2
  })

  const archived = db.updateThread(thread.id, { isArchived: true })
  assert.ok(archived.isArchived)
  assert.equal(archived.archiveReason, 'manual')
  assert.ok(archived.archivedAt > 0)

  const result = db.compressArchivedMessages(64)
  assert.deepEqual(result, { threads: 1, messages: 1 })
  assert.equal(db.getMessageStorageCodec('msg-small'), 'json')
  assert.equal(db.getMessageStorageCodec('msg-big'), 'zstd')

  const messages = db.listMessagesByThread(thread.id)
  assert.deepEqual(messages.find((message) => message.id === 'msg-big').parts, bigParts)

  const restored = db.updateThread(thread.id, { isArchived: false })
  assert.equal(restored.isArchived, false)
  assert.equal(restored.archivedAt, undefined)
  assert.equal(restored.archiveReason, undefined)
  assert.deepEqual(
    db.listMessagesByThread(thread.id).find((message) => message.id === 'msg-big').parts,
    bigParts
  )
})

test('deleting a thread removes audit rows, exec sessions, messages, and externalized output via GC', async t => {
  const { db, resource, runStorageMaintenance, insertThread } = await storageFixture(t)
  const thread = insertThread('thread-delete')
  db.upsertMessage({
    id: 'msg-1',
    threadId: thread.id,
    role: 'user',
    parts: [{ id: 'p1', type: 'text', text: 'hello' }],
    createdAt: 1
  })
  const bigOutput = 'z'.repeat(70_000)
  db.insertAuditLog({
    id: 'audit-big',
    threadId: thread.id,
    hostId: 'host-1',
    hostAlias: 'host-1',
    timestamp: '10:00',
    command: 'echo big',
    summary: 'big output',
    category: 'readonly',
    status: 'completed',
    output: bigOutput
  })
  db.saveExecSessionSnapshot({
    sessionId: 'exec-1',
    threadId: thread.id,
    kind: 'remote',
    hostId: 'host-1',
    hostAlias: 'host-1',
    command: 'echo big',
    tty: false,
    running: false,
    exitCode: 0,
    transcript: 'z'.repeat(5000),
    createdAt: 1,
    lastActivityAt: 2
  })

  const attachmentPath = join(
    resource.getSessionArtifactsDir(thread.id),
    'audit',
    'audit-big.gz'
  )
  const sessionDir = resource.getSessionResourceDir(thread.id)
  assert.equal(existsSync(attachmentPath), true)
  assert.equal(db.getAuditLogOutput('audit-big'), bigOutput)
  assert.equal(db.listAuditLogsPage({ threadId: thread.id }).total, 1)

  assert.equal(db.deleteThread(thread.id), true)
  assert.equal(db.listMessagesByThread(thread.id).length, 0)
  assert.equal(db.listAuditLogsPage({ threadId: thread.id }).total, 0)
  assert.equal(db.getExecSessionSnapshot('exec-1'), null)

  const maintenance = runStorageMaintenance(db, { tmpTtlMs: 60_000 })
  assert.ok(maintenance.orphanSessionDirs >= 1)
  assert.equal(existsSync(sessionDir), false)
})

test('storage maintenance cleans expired temp dirs and tracks session bytes', async t => {
  const { db, resource, runStorageMaintenance, insertThread } = await storageFixture(t)
  const thread = insertThread('thread-bytes')
  const sessionDir = resource.getSessionResourceDir(thread.id)
  const workspaceFile = join(resource.getSessionWorkspaceDir(thread.id), 'note.txt')
  writeFileSync(workspaceFile, 'hello')

  const staleTemp = resource.createRandomResourceTempDir('stale')
  const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000)
  utimesSync(staleTemp, oldDate, oldDate)

  const result = runStorageMaintenance(db, { tmpTtlMs: 60_000 })
  assert.equal(result.expiredTempEntries, 1)
  assert.equal(existsSync(staleTemp), false)
  assert.ok(result.libraryBytes >= 5)
  const refreshed = db.listThreads().find((item) => item.id === thread.id)
  assert.equal(refreshed.storageBytes, result.libraryBytes)
  assert.equal(existsSync(sessionDir), true)
})
