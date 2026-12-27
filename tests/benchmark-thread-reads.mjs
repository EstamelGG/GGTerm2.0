// node --expose-gc tests/benchmark-thread-reads.mjs
// Each read gets a newly opened connection to a real encrypted fixture file.
// The kernel page cache remains warm. Excludes Vite startup, IPC, rendering and keychain work.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModuleLoader } from './load-modules.mjs'

const rounds = 5
const median = values => +values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3)
const root = mkdtempSync(join(tmpdir(), 'ggterm-thread-reads-'))
const { load, close } = await createModuleLoader()
try {
  const { app } = await load('electron')
  app.getPath = () => root
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const options = { encryptionKey: randomBytes(32) }
  for (const [threads, perThread] of [[1, 2], [100, 2], [1000, 2], [1000, 12], [1, 1000]]) {
    const file = join(root, threads + '-' + perThread + '.db')
    const ids = Array.from({ length: threads }, (_, i) => 'thread-' + i)
    const seed = new GGTermDatabase(file, options)
    try {
      const settings = seed.getSettings()
      seed.db.exec('BEGIN')
      for (const id of ids) {
        seed.insertThread(createThreadRecord(id, {
          title: '合成会话 ' + id, projectId: null, hostIds: ['fixture'],
          localFiles: ['/fixture/file'], localDirs: ['/fixture']
        }, settings))
        for (let i = 0; i < perThread; i++) {
          seed.upsertMessage({
            id: id + '-' + i, threadId: id, role: i % 2 ? 'assistant' : 'user', createdAt: i,
            parts: [{ type: 'text', id: 'p', text: id + i + '合成内容'.repeat(20) }]
          })
        }
      }
      seed.db.exec('COMMIT')
      for (const query of ['SELECT title FROM threads', 'SELECT parts_json FROM messages']) {
        assert.match(Object.values(seed.db.prepare(query).get())[0], /^enc:v1:/)
      }
    } finally {
      seed.close()
    }
    const reads = {
      fullHistory(db) {
        const records = db.listThreads()
        return db.listMessagesForBootstrap(records)
      },
      metadata: db => db.listThreads(),
      oneHistory: db => db.listMessagesByThread(ids[0])
    }
    for (const count of [1, 10, 100]) {
      if (threads >= count) {
        const selected = ids.slice(0, count)
        reads['metadataById' + count] = db => db.listThreadsByIds(selected)
      }
    }
    if (perThread > 20) reads.recent20 = db => db.listRecentMessagesByThread(ids[0], 20)
    const timings = {}
    for (const [operation, read] of Object.entries(reads)) {
      const samples = []
      for (let n = 0; n < rounds; n++) {
        globalThis.gc?.()
        const start = performance.now()
        const db = new GGTermDatabase(file, options)
        const openMs = performance.now() - start
        try {
          const cpu = process.cpuUsage()
          const beforeRead = performance.now()
          const result = read(db)
          const readMs = performance.now() - beforeRead
          const cost = process.cpuUsage(cpu)
          samples.push({ openMs, readMs, cpuMs: (cost.user + cost.system) / 1000 })
          if (operation === 'fullHistory') {
            assert.equal(Object.keys(result).length, threads)
            assert.ok(ids.every(id => result[id].length === perThread))
          } else if (operation === 'oneHistory' || operation === 'recent20') {
            assert.equal(result.length, operation === 'recent20' ? 20 : perThread)
            assert.equal(result.at(-1).id, ids[0] + '-' + (perThread - 1))
          } else {
            assert.equal(result.length, Number(operation.match(/\d+$/)?.[0] ?? threads))
          }
        } finally {
          db.close()
        }
      }
      timings[operation] = Object.fromEntries(
        ['openMs', 'readMs', 'cpuMs'].map(key => [key, median(samples.map(sample => sample[key]))])
      )
    }
    console.log(JSON.stringify({ threads, perThread, bytes: statSync(file).size, rounds, timings }))
  }
} finally {
  await close()
  rmSync(root, { recursive: true, force: true })
}
