import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('thread metadata from a reopened file is bound in batches and sorted like the full list', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-thread-read-'))
  const file = join(dir, 'workspace.db')
  const options = { encryptionKey: randomBytes(32) }
  const ids = Array.from({ length: 1201 }, (_, i) => 't-' + String(1200 - i).padStart(4, '0'))
  ids[1] = "带引号'和问号?"
  let db = new GGTermDatabase(file, options)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const settings = db.getSettings()
  for (const [i, id] of ids.entries()) {
    const record = createThreadRecord(id, {
      title: '会话 ' + i, projectId: null, localDirs: ['/scope-' + i], hostIds: ['fixture']
    }, settings)
    db.insertThread({ ...record, isPinned: i % 7 === 0, isArchived: i % 11 === 1, updatedAt: 100 + (i % 3) })
  }
  db.close()
  db = new GGTermDatabase(file, options)
  const all = db.listThreads()
  assert.deepEqual(all.slice(0, 3).map(thread => thread.id), [ids[14], ids[35], ids[56]])
  const selected = ids.filter((_, i) => i % 13 !== 0).reverse()
  const wanted = new Set(selected)
  const expected = all.filter(thread => wanted.has(thread.id))
  const input = Object.freeze([...selected, ...selected, 'absent'])
  t.mock.method(db, 'listThreads', () => { throw new Error('unexpected full metadata read') })
  const prepare = t.mock.method(db.db, 'prepare')
  const decode = t.mock.method(db, 'decodeThread')
  assert.deepEqual(db.listThreadsByIds([]), [])
  assert.equal(prepare.mock.callCount(), 0)
  assert.deepEqual(db.listThreadsByIds(input), expected)
  const statements = prepare.mock.calls.map(call => call.arguments[0])
  assert.equal(statements.length, 3)
  assert.equal(statements.join('').split('?').length - 1, wanted.size + 1)
  assert.ok(statements.every(sql => !sql.includes(ids[1])))
  assert.equal(decode.mock.callCount(), expected.length)
  assert.deepEqual(db.listThreadsByIds(['missing']), [])
  assert.deepEqual(db.listThreadsByIds([ids[1], ids[1]]), [all.find(thread => thread.id === ids[1])])
})
