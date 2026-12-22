import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const baseHostInput = {
  alias: 'prod-host',
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  authMethod: 'password'
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function createApi(t, storage) {
  const load = await loadModules(t)
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  if (storage === 'web') return getBridge()

  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createFolderRecord, createHostRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  let folderSequence = 0
  let hostSequence = 0
  return {
    bootstrap: async () => ({ hosts: db.listHosts(), folders: db.listFolders() }),
    createFolder: async (input) =>
      db.insertFolder(createFolderRecord(`folder-${++folderSequence}`, input)),
    createHost: async (input) =>
      db.insertHost(createHostRecord(`host-${++hostSequence}`, input)),
    moveHostsToFolder: async (input) =>
      db.moveHostsToFolder(input.hostIds, input.folderId)
  }
}

for (const storage of ['SQLite', 'web']) {
  test(`${storage} moves multiple hosts, deduplicates IDs and skips assigned hosts`, async t => {
    const api = await createApi(t, storage)
    const source = await api.createFolder({ name: 'source', parentId: null })
    const target = await api.createFolder({ name: 'target', parentId: null })
    const first = await api.createHost({
      ...baseHostInput,
      alias: 'first',
      folderId: source.id
    })
    const second = await api.createHost({
      ...baseHostInput,
      alias: 'second',
      folderId: source.id
    })
    const alreadyAssigned = await api.createHost({
      ...baseHostInput,
      alias: 'already-assigned',
      folderId: target.id
    })
    const assignedUpdatedAt = alreadyAssigned.updatedAt
    await delay(5)

    const result = await api.moveHostsToFolder({
      hostIds: [first.id, second.id, first.id, alreadyAssigned.id, 'missing-host'],
      folderId: target.id
    })

    assert.ok(result)
    assert.deepEqual(result.folders, [])
    assert.equal(result.hosts.length, 3)
    const movedById = new Map(result.hosts.map((host) => [host.id, host]))
    assert.equal(movedById.get(first.id)?.folderId, target.id)
    assert.equal(movedById.get(second.id)?.folderId, target.id)
    assert.equal(movedById.get(alreadyAssigned.id)?.folderId, target.id)
    assert.equal(movedById.get(alreadyAssigned.id)?.updatedAt, assignedUpdatedAt)

    const hosts = new Map((await api.bootstrap()).hosts.map((host) => [host.id, host]))
    assert.equal(hosts.get(first.id)?.folderId, target.id)
    assert.equal(hosts.get(second.id)?.folderId, target.id)
    assert.equal(hosts.get(alreadyAssigned.id)?.folderId, target.id)
  })

  test(`${storage} moves hosts to root, deduplicates and is idempotent`, async t => {
    const api = await createApi(t, storage)
    const folder = await api.createFolder({ name: 'grouped', parentId: null })
    const grouped = await api.createHost({
      ...baseHostInput,
      alias: 'grouped',
      folderId: folder.id
    })
    const root = await api.createHost({ ...baseHostInput, alias: 'root' })
    const rootUpdatedAt = root.updatedAt
    await delay(5)

    const moved = await api.moveHostsToFolder({
      hostIds: [grouped.id, grouped.id, root.id],
      folderId: null
    })
    assert.ok(moved)
    assert.deepEqual(moved.folders, [])
    assert.equal(moved.hosts.length, 2)
    const movedById = new Map(moved.hosts.map((host) => [host.id, host]))
    assert.equal(movedById.get(grouped.id)?.folderId, null)
    assert.equal(movedById.get(root.id)?.folderId, null)
    assert.equal(movedById.get(root.id)?.updatedAt, rootUpdatedAt)

    const snapshot = new Map(moved.hosts.map((host) => [host.id, host.updatedAt]))
    await delay(5)
    const repeated = await api.moveHostsToFolder({
      hostIds: [grouped.id, root.id],
      folderId: null
    })
    assert.ok(repeated)
    assert.deepEqual(repeated.folders, [])
    assert.equal(repeated.hosts.length, 2)
    for (const host of repeated.hosts) {
      assert.equal(host.folderId, null)
      assert.equal(host.updatedAt, snapshot.get(host.id))
    }

    const persisted = new Map((await api.bootstrap()).hosts.map((host) => [host.id, host]))
    assert.equal(persisted.get(grouped.id)?.folderId, null)
    assert.equal(persisted.get(root.id)?.folderId, null)
  })

  test(`${storage} handles empty batches and rejects invalid folders atomically`, async t => {
    const api = await createApi(t, storage)
    const folder = await api.createFolder({ name: 'valid', parentId: null })
    const first = await api.createHost({
      ...baseHostInput,
      alias: 'first',
      folderId: folder.id
    })
    const second = await api.createHost({
      ...baseHostInput,
      alias: 'second',
      folderId: folder.id
    })
    const before = new Map((await api.bootstrap()).hosts.map((host) => [host.id, host.updatedAt]))
    await delay(5)

    assert.deepEqual(
      await api.moveHostsToFolder({ hostIds: [], folderId: folder.id }),
      { hosts: [], folders: [] }
    )
    assert.deepEqual(
      await api.moveHostsToFolder({ hostIds: [], folderId: null }),
      { hosts: [], folders: [] }
    )
    assert.equal(
      await api.moveHostsToFolder({
        hostIds: [first.id, second.id],
        folderId: 'missing-folder'
      }),
      null
    )
    assert.equal(
      await api.moveHostsToFolder({ hostIds: [], folderId: 'missing-folder' }),
      null
    )
    assert.equal(
      await api.moveHostsToFolder({
        hostIds: [first.id, second.id],
        folderId: ''
      }),
      null
    )

    const persisted = new Map((await api.bootstrap()).hosts.map((host) => [host.id, host]))
    assert.equal(persisted.get(first.id)?.folderId, folder.id)
    assert.equal(persisted.get(second.id)?.folderId, folder.id)
    assert.equal(persisted.get(first.id)?.updatedAt, before.get(first.id))
    assert.equal(persisted.get(second.id)?.updatedAt, before.get(second.id))
  })
}

test('SQLite rolls back every host when a batch update fails midway', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createFolderRecord, createHostRecord } = await load('/src/shared/records.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-host-move-'))
  const dbPath = join(dir, 'ggterm.db')
  const db = new GGTermDatabase(dbPath)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const source = db.insertFolder(createFolderRecord('source', { name: 'source', parentId: null }))
  const target = db.insertFolder(createFolderRecord('target', { name: 'target', parentId: null }))
  db.insertHost(
    createHostRecord('host-1', { ...baseHostInput, alias: 'one', folderId: source.id })
  )
  db.insertHost(
    createHostRecord('host-2', { ...baseHostInput, alias: 'two', folderId: source.id })
  )

  const admin = new DatabaseSync(dbPath)
  admin.exec(`
    CREATE TRIGGER fail_second_host_move
    BEFORE UPDATE OF folder_id ON hosts
    WHEN NEW.id = 'host-2'
    BEGIN
      SELECT RAISE(ABORT, 'forced host move failure');
    END;
  `)
  admin.close()

  assert.throws(
    () => db.moveHostsToFolder(['host-1', 'host-2'], target.id),
    /forced host move failure/
  )

  const persisted = new Map(db.listHosts().map((host) => [host.id, host]))
  assert.equal(persisted.get('host-1')?.folderId, source.id)
  assert.equal(persisted.get('host-2')?.folderId, source.id)
})
