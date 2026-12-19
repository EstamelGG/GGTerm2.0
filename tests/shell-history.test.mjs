import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'

test('Shell history survives reopening, cache pressure, and missing legacy snapshots', async (t) => {
  const server = await createServer({
    configFile: false,
    resolve: { alias: { '@shared': resolve('src/shared') } },
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true }
  })
  t.after(() => server.close())
  const { GGTermDatabase } = await server.ssrLoadModule('/src/main/db/database.ts')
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
  const part = {
    type: 'execution-badge',
    execSessionId: 'legacy',
    toolName: 'exec_command',
    hostAlias: '本机',
    command: 'example',
    status: 'completed'
  }
  db.upsertMessage({
    id: 'msg',
    threadId,
    role: 'assistant',
    createdAt: 1,
    parts: [
      { ...part, id: 'a', liveOutput: 'first\r\n' },
      { ...part, id: 'b', execSessionId: 'other', liveOutput: 'unrelated' },
      { ...part, id: 'c', toolName: 'write_stdin', liveOutput: 'second\r\n' }
    ]
  })
  db.close()
  db = new GGTermDatabase(path)
  assert.equal(db.getExecSessionSnapshot('first').transcript, snapshot.transcript)
  assert.equal(db.getExecSessionHistory('legacy').transcript, 'first\r\nsecond\r\n')
  assert.equal(db.getExecSessionHistory('missing'), null)
  const python = {
    ...snapshot,
    sessionId: 'python',
    command: 'python3 -i',
    tty: false,
    transcript: '>>> >>> 2\n>>> '
  }
  db.saveExecSessionSnapshot(python)
  db.upsertMessage({
    id: 'repl',
    threadId,
    role: 'assistant',
    createdAt: 2,
    parts: [
      { ...part, execSessionId: 'python', id: 'd', command: python.command, liveOutput: '>>> ' },
      {
        ...part,
        execSessionId: 'python',
        id: 'e',
        toolName: 'write_stdin',
        command: '向 本机 会话 python 输入：x=1\\nx+1\\n',
        liveOutput: '>>> 2\n>>> '
      }
    ]
  })
  const replay = db.getExecSessionHistory('python')
  assert.ok(replay.recovered)
  assert.equal(replay.transcript, '>>> x=1\n>>> x+1\n2\n>>> ')
  assert.equal(db.getExecSessionSnapshot('python').transcript, python.transcript)
  db.saveExecSessionSnapshot({ ...python, transcript: replay.transcript })
  assert.equal(db.getExecSessionHistory('python').transcript, replay.transcript)
  db.saveExecSessionSnapshot({ ...python, transcript: python.transcript + 'extra' })
  assert.equal(db.getExecSessionHistory('python').transcript, python.transcript + 'extra')
  db.deleteThread(threadId)
  db.saveExecSessionSnapshot(snapshot)
  assert.equal(db.getExecSessionSnapshot('first'), null)
  assert.equal(db.getExecSessionHistory('legacy'), null)
})
