// Run each mode in its own process so peak RSS and scheduling gaps are comparable.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { mock } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModuleLoader } from './load-modules.mjs'

const mode = process.argv[2]
assert.ok(['bundle', 'stream', 'slow'].includes(mode), 'Use bundle, stream or slow')
const { load, close } = await createModuleLoader()
const dir = mkdtempSync(join(tmpdir(), 'ggterm-export-bench-'))
let db
try {
  const { app } = await load('electron')
  app.getPath = () => dir
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const { buildThreadExportBundle, writeThreadExport } = await load('/src/main/thread-export.ts')
  db = new GGTermDatabase(join(dir, 'fixture.db'), { encryptionKey: Buffer.alloc(32, 1) })
  const threadId = 'sample'
  const filePath = join(dir, 'result.json')
  const environment = { appVersion: 'test', platform: process.platform, arch: process.arch }
  db.insertThread(createThreadRecord(threadId, {
    title: 'export', projectId: null, hostIds: [], localFiles: [], localDirs: []
  }, db.getSettings()))
  const messages = 1000
  for (let i = 0; i < messages; i++) {
    const text = String(i) + '本地测试'.repeat(1024)
    db.upsertMessage({ threadId, id: String(i), role: 'assistant', createdAt: i + 1,
      parts: [{ id: 'part', type: 'text', text }] })
    db.saveMessageModelTranscript(String(i), threadId, [{ role: 'assistant', content: text }])
  }
  let writes = 0
  let changes = 0
  let largestWrite = 0
  let walPeak = 0
  const delayMs = 5
  if (mode === 'slow') {
    // Simulate a slow sink without changing production export hooks. This
    // benchmark runs alone, and only the exporter writes via FileHandle.
    const probe = await open(join(dir, 'probe'), 'wx')
    const prototype = Object.getPrototypeOf(probe)
    await probe.close()
    const original = prototype.writeFile
    mock.method(prototype, 'writeFile', async function (buffer, options) {
      largestWrite = Math.max(largestWrite, buffer.byteLength)
      if (++writes % 10 === 0) {
        db.upsertMessage({ threadId, id: 'late-' + ++changes, role: 'user',
          createdAt: messages + changes, parts: [{ id: 'part', type: 'text', text: 'late' }] })
        walPeak = Math.max(walPeak, statSync(join(dir, 'fixture.db-wal')).size)
      }
      await delay(delayMs)
      return original.call(this, buffer, options)
    })
  }
  globalThis.gc?.()
  let gap = 0
  const peakBefore = process.resourceUsage().maxRSS
  const cpuBefore = process.cpuUsage()
  const start = performance.now()
  let last = start
  const sample = () => {
    const now = performance.now()
    gap = Math.max(gap, now - last)
    last = now
  }
  const timer = setInterval(sample, 1)
  try {
    if (mode !== 'bundle') {
      const result = await writeThreadExport(db, { threadId, filePath, environment, mode: 'diagnostic' })
      assert.equal(result.messageCount, messages)
      assert.equal(result.bytes, statSync(filePath).size)
      if (mode === 'slow') {
        assert.ok(changes > 0 && largestWrite <= 128 * 1024)
        assert.equal(db.listRecentMessagesByThread(threadId, 1)[0].id, 'late-' + changes)
      }
    } else {
      const bundle = buildThreadExportBundle(db, threadId, environment)
      assert.equal(bundle.counts.messages, messages)
      const file = await open(filePath, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify(bundle))
        await file.sync()
      } finally {
        await file.close()
      }
    }
  } finally {
    clearInterval(timer)
  }
  sample()
  const cpu = process.cpuUsage(cpuBefore)
  console.log(JSON.stringify({
    ...(mode === 'slow' ? { delayMs, writes, largestWrite, changes, walPeak } : {}),
    mode, messages, bytes: statSync(filePath).size, elapsedMs: Math.round(last - start),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000), maxTickGapMs: Math.round(gap),
    peakBeforeMiB: Math.round(peakBefore / 1024), peakMiB: Math.round(process.resourceUsage().maxRSS / 1024)
  }))
} finally {
  mock.restoreAll()
  db?.close()
  await close()
  rmSync(dir, { recursive: true, force: true })
}
