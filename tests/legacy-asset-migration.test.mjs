import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

function createLegacyAssetDb(dbPath) {
  const legacy = new DatabaseSync(dbPath)
  legacy.exec(`
    CREATE TABLE host_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE hosts (
      id TEXT PRIMARY KEY,
      alias TEXT NOT NULL,
      hostname TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22,
      username TEXT NOT NULL DEFAULT 'root',
      group_name TEXT,
      folder_id TEXT,
      auth_method TEXT NOT NULL DEFAULT 'password',
      accounts_json TEXT NOT NULL DEFAULT '[]',
      addresses_json TEXT NOT NULL DEFAULT '[]',
      jump_chains_json TEXT NOT NULL DEFAULT '[]',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 0,
      last_used_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      local_dirs_json TEXT NOT NULL DEFAULT '[]',
      host_ids_json TEXT NOT NULL DEFAULT '[]',
      host_account_scope_json TEXT NOT NULL DEFAULT '{}',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      local_files_json TEXT NOT NULL DEFAULT '[]',
      prompt TEXT NOT NULL DEFAULT ''
    );
  `)
  legacy
    .prepare('INSERT INTO host_folders VALUES (?, ?, ?, ?, ?)')
    .run('folder-prod', '生产环境', null, 100, 100)
  legacy
    .prepare('INSERT INTO host_folders VALUES (?, ?, ?, ?, ?)')
    .run('folder-east', '华东', 'folder-prod', 110, 110)
  const insertHost = legacy.prepare(
    `INSERT INTO hosts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  insertHost.run(
    'host-1',
    'prod-01',
    '10.0.0.1',
    2222,
    'ops',
    '生产环境',
    'folder-east',
    'key',
    JSON.stringify([{ id: 'acc-1', label: 'ops', username: 'ops', authMethod: 'key' }]),
    JSON.stringify([{ id: 'addr-1', hostname: '10.0.0.1', port: 2222, isDefault: true }]),
    '[]',
    1,
    0,
    500,
    200,
    250
  )
  insertHost.run(
    'host-2',
    'prod-02',
    '10.0.0.2',
    22,
    'root',
    null,
    'folder-missing',
    'password',
    '[]',
    '[]',
    '[]',
    0,
    1,
    0,
    300,
    300
  )
  legacy
    .prepare(
      `INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'proj-1',
      '核心业务',
      '["/srv/app"]',
      '["host-1","host-2"]',
      '{"host-1":["acc-1"]}',
      1,
      0,
      0,
      400,
      450,
      '[]',
      '## 规范\n- 变更需确认'
    )
  legacy.close()
}

test('one-time migration imports legacy hosts, folders, and projects into the new database', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-legacy-assets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacyPath = join(dir, 'ggterm2.db')
  createLegacyAssetDb(legacyPath)

  const db = new GGTermDatabase(join(dir, 'ggterm2.v2.db'))
  t.after(() => db.close())

  const result = db.migrateLegacyAssetsIfNeeded(legacyPath)
  assert.deepEqual(result, { skipped: false, folders: 2, hosts: 2, projects: 1 })

  const folders = db.listFolders()
  assert.equal(folders.length, 2)
  assert.equal(folders.find((folder) => folder.id === 'folder-east').parentId, 'folder-prod')

  const hosts = db.listHosts()
  assert.equal(hosts.length, 2)
  const host1 = hosts.find((host) => host.id === 'host-1')
  assert.equal(host1.alias, 'prod-01')
  assert.equal(host1.port, 2222)
  assert.equal(host1.folderId, 'folder-east')
  assert.equal(host1.isPinned, true)
  assert.equal(host1.accounts[0].id, 'acc-1')
  assert.equal(host1.addresses[0].hostname, '10.0.0.1')
  const host2 = hosts.find((host) => host.id === 'host-2')
  assert.equal(host2.folderId, null)

  const projects = db.listProjects()
  assert.equal(projects.length, 1)
  assert.equal(projects[0].name, '核心业务')
  assert.deepEqual(projects[0].hostIds, ['host-1', 'host-2'])
  assert.equal(projects[0].prompt, '## 规范\n- 变更需确认')

  const second = db.migrateLegacyAssetsIfNeeded(legacyPath)
  assert.equal(second.skipped, true)
  assert.equal(second.reason, 'already-migrated')
  assert.equal(db.listHosts().length, 2)
})

test('migration leaves the new database untouched when no legacy database exists', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-legacy-assets-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new GGTermDatabase(join(dir, 'ggterm2.v2.db'))
  t.after(() => db.close())
  const result = db.migrateLegacyAssetsIfNeeded(join(dir, 'missing.db'))
  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'legacy-db-missing')
  assert.equal(db.listHosts().length, 0)
})
