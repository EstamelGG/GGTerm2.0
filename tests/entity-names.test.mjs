import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const hostBase = {
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  authMethod: 'password',
  folderId: null
}

test('entity name helpers normalize names and allocate numbered suffixes', async t => {
  const load = await loadModules(t)
  const { makeUniqueEntityName, normalizeEntityNameKey } = await load(
    '/src/shared/entity-names.ts'
  )
  assert.equal(normalizeEntityNameKey('  Web  '), 'web')
  const used = new Set(['web', 'web(1)', 'web(3)'])
  assert.equal(makeUniqueEntityName(' Web ', key => used.has(key)), 'Web(2)')
  assert.equal(makeUniqueEntityName('Api', key => used.has(key)), 'Api')
})

test('SQLite rejects duplicate host names and duplicate sibling folder names', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createFolderRecord, createHostRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const rootA = db.insertFolder(createFolderRecord('root-a', { name: ' Ops ', parentId: null }))
  const rootB = db.insertFolder(createFolderRecord('root-b', { name: 'Dev', parentId: null }))
  assert.equal(rootA.name, 'Ops')
  assert.throws(
    () => db.insertFolder(createFolderRecord('root-dup', { name: 'ops', parentId: null })),
    /同名目录/
  )

  const childA = db.insertFolder(
    createFolderRecord('child-a', { name: 'Ops', parentId: rootA.id })
  )
  const childB = db.insertFolder(
    createFolderRecord('child-b', { name: 'Ops', parentId: rootB.id })
  )
  assert.equal(childA.name, 'Ops')
  assert.equal(childB.name, 'Ops')
  assert.throws(
    () =>
      db.insertFolder(
        createFolderRecord('child-dup', { name: ' ops ', parentId: rootA.id })
      ),
    /同名目录/
  )
  assert.throws(
    () => db.updateFolder(childB.id, { parentId: rootA.id }),
    /同名目录/
  )
  assert.throws(
    () => db.updateFolder(rootB.id, { name: ' ops ' }),
    /同名目录/
  )

  const first = db.insertHost(
    createHostRecord('host-1', { ...hostBase, alias: ' Web ' })
  )
  assert.equal(first.alias, 'Web')
  assert.throws(
    () => db.insertHost(createHostRecord('host-2', { ...hostBase, alias: 'web' })),
    /同名主机/
  )
  assert.throws(
    () =>
      db.insertHost(
        createHostRecord('host-3', { ...hostBase, alias: 'WEB', folderId: rootA.id })
      ),
    /同名主机/
  )

  const second = db.insertHost(createHostRecord('host-4', { ...hostBase, alias: 'Db' }))
  assert.throws(() => db.updateHost(second.id, { alias: ' wEb ' }), /同名主机/)
  const renamed = db.updateHost(second.id, { alias: 'Api' })
  assert.equal(renamed.alias, 'Api')
  assert.equal(db.updateHost(second.id, { notes: 'keep working' }).notes, 'keep working')
  assert.equal(db.updateHost(second.id, { alias: 'Api' }).alias, 'Api')
  assert.throws(
    () => db.insertHost(createHostRecord('host-empty', { ...hostBase, alias: '   ' })),
    /主机名称不能为空/
  )
  assert.throws(
    () => db.insertFolder(createFolderRecord('folder-empty', { name: ' ', parentId: null })),
    /目录名称不能为空/
  )
})

test('web fallback also enforces unique host and folder names', async t => {
  const load = await loadModules(t)
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  const bridge = getBridge()

  const root = await bridge.createFolder({ name: 'Ops', parentId: null })
  assert.equal(
    (await bridge.createFolder({ name: 'Ops', parentId: root.id })).name,
    'Ops'
  )
  await assert.rejects(
    () => bridge.createFolder({ name: ' ops ', parentId: null }),
    /同名目录/
  )

  const first = await bridge.createHost({ ...hostBase, alias: 'Web' })
  await assert.rejects(
    () => bridge.createHost({ ...hostBase, alias: ' WEB ' }),
    /同名主机/
  )
  assert.equal((await bridge.updateHost(first.id, { alias: 'web' })).alias, 'web')
  const second = await bridge.createHost({ ...hostBase, alias: 'Db' })
  await assert.rejects(() => bridge.updateHost(second.id, { alias: 'WEB' }), /同名主机/)
  assert.equal((await bridge.updateHost(second.id, { alias: 'Api' })).alias, 'Api')
})
