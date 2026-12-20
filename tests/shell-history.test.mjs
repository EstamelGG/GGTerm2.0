import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('Shell snapshots survive reopening and cache pressure', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const directory = mkdtempSync(join(tmpdir(), 'ggterm-history-'))
  const path = join(directory, 'test.db')
  let db = new GGTermDatabase(path)
  t.after(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const threadId = 'test-thread'
  db.db
    .prepare('INSERT INTO threads(id, title, created_at, updated_at) VALUES (?, ?, 0, 0)')
    .run(threadId, 'test')
  const snapshot = {
    sessionId: 'first',
    threadId,
    kind: 'local',
    hostId: '',
    hostAlias: '本机',
    command: 'example',
    tty: true,
    running: false,
    exitCode: 0,
    transcript: 'before\x00after\r\n你好',
    createdAt: 0,
    lastActivityAt: 1
  }
  db.saveExecSessionSnapshot(snapshot)
  for (let i = 1; i <= 130; i++) {
    db.saveExecSessionSnapshot({ ...snapshot, sessionId: String(i), createdAt: i })
  }
  db.close()
  db = new GGTermDatabase(path)
  assert.equal(db.getExecSessionSnapshot('first').transcript, snapshot.transcript)
  assert.equal(db.getExecSessionSnapshot('missing'), null)
  db.deleteThread(threadId)
  db.saveExecSessionSnapshot(snapshot)
  assert.equal(db.getExecSessionSnapshot('first'), null)
})
