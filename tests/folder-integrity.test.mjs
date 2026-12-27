import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

async function tree(t) {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createFolderRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const add = (id, parentId) => db.insertFolder(createFolderRecord(id, { name: id, parentId }))
  add('a', null)
  add('b', 'a')
  add('c', 'b')
  return { db, add }
}

test('folder writes reject cycles without changing names, parents or timestamps', async t => {
  const { db, add } = await tree(t)
  const before = db.listFolders()
  for (const parentId of ['a', 'b', 'c', 'missing']) {
    assert.throws(() => db.updateFolder('a', { parentId, name: 'renamed' }))
    assert.deepEqual(db.listFolders(), before)
  }
  assert.throws(() => add('self', 'self'))
  assert.deepEqual(db.listFolders(), before)
  assert.equal(db.updateFolder('c', { parentId: 'a' }).parentId, 'a')
})

test('an existing cycle can be repaired at the root without admitting more children', async t => {
  const { db, add } = await tree(t)
  db.db.prepare('UPDATE host_folders SET parent_id = ? WHERE id = ?').run('c', 'a')
  assert.throws(() => add('d', 'b'))
  assert.equal(db.updateFolder('b', { parentId: null }).parentId, null)
  assert.equal(add('d', 'a').parentId, 'a')
})

test('web preview also rejects a missing parent', async t => {
  const load = await loadModules(t)
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  const api = getBridge()
  const before = (await api.bootstrap()).folders
  await assert.rejects(api.createFolder({ name: 'test', parentId: 'missing' }))
  assert.deepEqual((await api.bootstrap()).folders, before)
})
