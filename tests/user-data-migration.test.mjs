import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const PRIMARY_DB = 'ggterm2.v2.db'
const LEGACY_DB = 'ggterm2.db'

async function createFixture(t, sourceName = 'GGTerm') {
  const load = await loadModules(t)
  const {
    MIGRATION_RECEIPT_FILE,
    migrateCurrentUserData,
    recordEmptyTargetDatabaseBaseline
  } = await load('/src/main/local/user-data-migration.ts')
  const root = mkdtempSync(join(tmpdir(), 'ggterm2-user-data-migration-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const appDataDir = join(root, 'appData')
  const sourceDir = join(appDataDir, sourceName)
  const targetDir = join(appDataDir, 'GGTerm2')
  mkdirSync(sourceDir, { recursive: true })
  return {
    load,
    MIGRATION_RECEIPT_FILE,
    migrateCurrentUserData,
    recordEmptyTargetDatabaseBaseline,
    appDataDir,
    sourceDir,
    targetDir
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function snapshotDirectory(root) {
  const snapshot = {}
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)
      const key = relative(root, absolute).replaceAll('\\', '/')
      if (entry.isDirectory()) {
        snapshot[key] = '<dir>'
        walk(absolute)
      } else if (entry.isFile()) {
        snapshot[key] = `${statSync(absolute).size}:${sha256(absolute)}`
      } else {
        snapshot[key] = '<other>'
      }
    }
  }
  if (existsSync(root)) walk(root)
  return snapshot
}

function writeProbeDatabase(dbPath, values) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)')
    const insert = db.prepare('INSERT INTO probe (value) VALUES (?)')
    for (const value of values) insert.run(value)
  } finally {
    db.close()
  }
}

function openWalProbeDatabase(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA wal_autocheckpoint = 0')
  db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)')
  db.prepare('INSERT INTO probe (value) VALUES (?)').run('checkpointed-row')
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.prepare('INSERT INTO probe (value) VALUES (?)').run('wal-only-row')
  return db
}

function readProbeValues(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    return db
      .prepare('SELECT value FROM probe ORDER BY id')
      .all()
      .map((row) => row.value)
  } finally {
    db.close()
  }
}

function readReceipt(targetDir, receiptFile) {
  return JSON.parse(readFileSync(join(targetDir, receiptFile), 'utf8'))
}

function writeAllowedAssets(sourceDir) {
  mkdirSync(join(sourceDir, 'skills', 'example'), { recursive: true })
  mkdirSync(join(sourceDir, 'builtin-skills'), { recursive: true })
  mkdirSync(join(sourceDir, 'resource-library', 'sessions', 's1'), { recursive: true })
  writeFileSync(join(sourceDir, 'models-dev-catalog.json.gz'), Buffer.from('catalog-cache'))
  writeFileSync(join(sourceDir, 'browser-downloads.json'), '{"items":[1]}')
  writeFileSync(join(sourceDir, 'skills', 'example', 'SKILL.md'), '# Example skill')
  writeFileSync(join(sourceDir, 'builtin-skills', 'seed.md'), '# Builtin seed')
  writeFileSync(
    join(sourceDir, 'resource-library', 'sessions', 's1', 'result.txt'),
    'resource-result'
  )
}

function writeDisallowedLegacyAndChromiumFiles(sourceDir) {
  const files = {
    'connections.json': '{"connections":[]}',
    'secrets.json': '{"secrets":{}}',
    Preferences: '{"legacy":true}',
    'Local State': '{"legacy":true}',
    'ai-settings.json': '{"provider":"old"}',
    'port-forwards.json': '[]',
    'known-hosts.json': '[]',
    Cookies: 'legacy-cookies',
    'Local Storage/leveldb/000001.log': 'local-storage',
    'Cache/Cache_Data/data_0': 'cache',
    'Network/persisted-state.json': '{}',
    'Partitions/p/cache/index': 'partition-cache'
  }
  for (const [name, content] of Object.entries(files)) {
    const target = join(sourceDir, ...name.split('/'))
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, content)
  }
}

test('migrates current v2 database and allowlisted assets from the shared directory', async (t) => {
  const {
    migrateCurrentUserData,
    appDataDir,
    sourceDir,
    targetDir,
    MIGRATION_RECEIPT_FILE
  } = await createFixture(t)
  writeAllowedAssets(sourceDir)
  writeDisallowedLegacyAndChromiumFiles(sourceDir)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  const sourceBefore = snapshotDirectory(sourceDir)

  const result = await migrateCurrentUserData({
    appDataDir,
    now: () => new Date('2026-01-02T03:04:05.000Z')
  })

  assert.equal(result.status, 'migrated')
  assert.equal(result.reason, 'migrated')
  assert.equal(result.sourceDir, sourceDir)
  assert.equal(result.targetDir, targetDir)
  assert.deepEqual(readProbeValues(join(targetDir, PRIMARY_DB)), ['source-row'])
  assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)

  for (const name of [
    'models-dev-catalog.json.gz',
    'browser-downloads.json',
    'skills/example/SKILL.md',
    'builtin-skills/seed.md',
    'resource-library/sessions/s1/result.txt'
  ]) {
    const sourcePath = join(sourceDir, ...name.split('/'))
    const targetPath = join(targetDir, ...name.split('/'))
    assert.equal(existsSync(targetPath), true, name)
    assert.deepEqual(readFileSync(targetPath), readFileSync(sourcePath), name)
  }

  for (const name of [
    'connections.json',
    'secrets.json',
    'Preferences',
    'Local State',
    'ai-settings.json',
    'port-forwards.json',
    'known-hosts.json',
    'Cookies',
    'Local Storage',
    'Cache',
    'Network',
    'Partitions'
  ]) {
    assert.equal(existsSync(join(targetDir, ...name.split('/'))), false, name)
  }
  assert.deepEqual(
    readdirSync(appDataDir).filter((name) => name.startsWith('.ggterm2-user-data-migration-')),
    []
  )
  assert.equal(readReceipt(targetDir, MIGRATION_RECEIPT_FILE).status, 'completed')
  const targetBeforeRepeat = snapshotDirectory(targetDir)
  const repeated = await migrateCurrentUserData({ appDataDir })
  assert.equal(repeated.status, 'skipped')
  assert.equal(repeated.reason, 'already-migrated')
  assert.deepEqual(snapshotDirectory(targetDir), targetBeforeRepeat)
})

test('never overwrites an existing target database', async (t) => {
  const { migrateCurrentUserData, appDataDir, sourceDir, targetDir } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  writeFileSync(join(sourceDir, 'models-dev-catalog.json.gz'), 'source-cache')
  mkdirSync(targetDir, { recursive: true })
  writeProbeDatabase(join(targetDir, PRIMARY_DB), ['target-row'])
  writeFileSync(join(targetDir, 'models-dev-catalog.json.gz'), 'target-cache')
  const targetBefore = snapshotDirectory(targetDir)
  const sourceBefore = snapshotDirectory(sourceDir)

  const result = await migrateCurrentUserData({ appDataDir })

  assert.equal(result.status, 'skipped')
  assert.equal(result.reason, 'target-has-database')
  assert.deepEqual(snapshotDirectory(targetDir), targetBefore)
  assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
  assert.deepEqual(readProbeValues(join(targetDir, PRIMARY_DB)), ['target-row'])
})

test('also treats an existing early ggterm2.db as target data', async (t) => {
  const { migrateCurrentUserData, appDataDir, sourceDir, targetDir } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  mkdirSync(targetDir, { recursive: true })
  writeProbeDatabase(join(targetDir, LEGACY_DB), ['target-legacy-row'])
  const targetBefore = snapshotDirectory(targetDir)

  const result = await migrateCurrentUserData({ appDataDir })

  assert.equal(result.status, 'skipped')
  assert.equal(result.reason, 'target-has-database')
  assert.deepEqual(snapshotDirectory(targetDir), targetBefore)
  assert.equal(existsSync(join(targetDir, PRIMARY_DB)), false)
})

test('skips when the shared directory only contains legacy assets', async (t) => {
  const { migrateCurrentUserData, appDataDir, sourceDir, targetDir } = await createFixture(t)
  writeFileSync(join(sourceDir, 'connections.json'), '{"connections":[]}')
  writeFileSync(join(sourceDir, 'secrets.json'), '{"secrets":{}}')
  const sourceBefore = snapshotDirectory(sourceDir)

  const result = await migrateCurrentUserData({ appDataDir })

  assert.equal(result.status, 'skipped')
  assert.equal(result.reason, 'source-has-no-current-data')
  assert.equal(existsSync(join(targetDir, PRIMARY_DB)), false)
  assert.equal(existsSync(join(targetDir, LEGACY_DB)), false)
  assert.equal(existsSync(join(targetDir, 'connections.json')), false)
  assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
})

test('migrates the early ggterm2.db into an empty target', async (t) => {
  const { migrateCurrentUserData, appDataDir, sourceDir, targetDir } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, LEGACY_DB), ['early-row'])
  const sourceBefore = snapshotDirectory(sourceDir)

  const result = await migrateCurrentUserData({ appDataDir })

  assert.equal(result.status, 'migrated')
  assert.equal(existsSync(join(targetDir, PRIMARY_DB)), false)
  assert.deepEqual(readProbeValues(join(targetDir, LEGACY_DB)), ['early-row'])
  assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
})

test('preserves existing target assets while migrating a missing database', async (t) => {
  const { migrateCurrentUserData, appDataDir, sourceDir, targetDir } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  writeFileSync(join(sourceDir, 'models-dev-catalog.json.gz'), 'source-cache')
  mkdirSync(join(sourceDir, 'skills'), { recursive: true })
  writeFileSync(join(sourceDir, 'skills', 'a.md'), 'source-skill')
  mkdirSync(targetDir, { recursive: true })
  writeFileSync(join(targetDir, 'models-dev-catalog.json.gz'), 'target-cache')

  const result = await migrateCurrentUserData({ appDataDir })

  assert.equal(result.status, 'migrated')
  assert.equal(readFileSync(join(targetDir, 'models-dev-catalog.json.gz'), 'utf8'), 'target-cache')
  assert.equal(readFileSync(join(targetDir, 'skills', 'a.md'), 'utf8'), 'source-skill')
  assert.deepEqual(readProbeValues(join(targetDir, PRIMARY_DB)), ['source-row'])
  assert.deepEqual(result.skipped, ['models-dev-catalog.json.gz'])
})

for (const backupMode of ['sqlite-backup', 'checkpoint-fallback']) {
  test(`migrates uncheckpointed WAL rows via ${backupMode} without touching the source`, async (t) => {
    const { migrateCurrentUserData, appDataDir, sourceDir, targetDir } = await createFixture(t)
    const dbPath = join(sourceDir, PRIMARY_DB)
    const writer = openWalProbeDatabase(dbPath)
    try {
      assert.ok(statSync(`${dbPath}-wal`).size > 0)
      const sourceBefore = snapshotDirectory(sourceDir)
      const result = await migrateCurrentUserData({
        appDataDir,
        ...(backupMode === 'checkpoint-fallback' ? { backup: null } : {})
      })

      assert.equal(result.status, 'migrated')
      assert.deepEqual(readProbeValues(join(targetDir, PRIMARY_DB)), [
        'checkpointed-row',
        'wal-only-row'
      ])
      assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
    } finally {
      writer.close()
    }
  })
}

test('rolls back staged target entries when a later commit step fails', async (t) => {
  const {
    migrateCurrentUserData,
    appDataDir,
    sourceDir,
    targetDir,
    MIGRATION_RECEIPT_FILE
  } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  writeFileSync(join(sourceDir, 'models-dev-catalog.json.gz'), 'source-cache')
  mkdirSync(join(sourceDir, 'skills'), { recursive: true })
  writeFileSync(join(sourceDir, 'skills', 'a.md'), 'source-skill')
  const sourceBefore = snapshotDirectory(sourceDir)

  const result = await migrateCurrentUserData({
    appDataDir,
    backup: async (sourceDb, destinationPath) => {
      mkdirSync(targetDir, { recursive: true })
      writeFileSync(join(targetDir, 'skills'), 'conflicting-target-entry')
      return sqliteBackup(sourceDb, destinationPath)
    }
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'migration-failed')
  assert.match(result.error ?? '', /Target path already exists/)
  assert.equal(existsSync(join(targetDir, PRIMARY_DB)), false)
  assert.equal(existsSync(join(targetDir, 'models-dev-catalog.json.gz')), false)
  assert.equal(readFileSync(join(targetDir, 'skills'), 'utf8'), 'conflicting-target-entry')
  assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
  assert.deepEqual(
    readdirSync(appDataDir).filter((name) => name.startsWith('.ggterm2-user-data-migration-')),
    []
  )
  const receipt = readReceipt(targetDir, MIGRATION_RECEIPT_FILE)
  assert.equal(receipt.status, 'failed')
  assert.equal(receipt.reason, 'migration-failed')
  assert.match(receipt.error ?? '', /Target path already exists/)
})

test('retries after a failed migration when the newly created target DB is still empty', async (t) => {
  const {
    load,
    migrateCurrentUserData,
    recordEmptyTargetDatabaseBaseline,
    appDataDir,
    sourceDir,
    targetDir,
    MIGRATION_RECEIPT_FILE
  } = await createFixture(t)
  writeAllowedAssets(sourceDir)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  const first = await migrateCurrentUserData({
    appDataDir,
    backup: async () => {
      throw new Error('simulated backup failure')
    }
  })
  assert.equal(first.status, 'failed')
  assert.equal(readReceipt(targetDir, MIGRATION_RECEIPT_FILE).status, 'failed')

  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const targetDb = new GGTermDatabase(join(targetDir, PRIMARY_DB))
  targetDb.saveSettings({ skills: [], builtinSkillsVersion: 1 })
  assert.equal(
    recordEmptyTargetDatabaseBaseline({
      targetDir,
      now: () => new Date('2026-02-03T04:05:06.000Z')
    }),
    true
  )
  targetDb.close()
  const receiptWithBaseline = readReceipt(targetDir, MIGRATION_RECEIPT_FILE)
  assert.equal(receiptWithBaseline.status, 'failed')
  assert.match(receiptWithBaseline.emptyDbAppSettingsHash ?? '', /^[a-f0-9]{64}$/)

  const second = await migrateCurrentUserData({ appDataDir })
  assert.equal(second.status, 'migrated')
  assert.deepEqual(readProbeValues(join(targetDir, PRIMARY_DB)), ['source-row'])
  assert.equal(readReceipt(targetDir, MIGRATION_RECEIPT_FILE).status, 'completed')

  const backupDirs = readdirSync(targetDir).filter((name) =>
    name.startsWith('.ggterm2-user-data-retry-backup-')
  )
  assert.equal(backupDirs.length, 1)
  const backupDbPath = join(targetDir, backupDirs[0], PRIMARY_DB)
  assert.equal(existsSync(backupDbPath), true)
  const backupDb = new DatabaseSync(backupDbPath, { readOnly: true })
  try {
    const row = backupDb.prepare('SELECT COUNT(*) AS count FROM app_settings').get()
    assert.equal(Number(row.count), 1)
  } finally {
    backupDb.close()
  }
})

test('retries an empty failed-target database without a seeded settings baseline', async (t) => {
  const {
    load,
    migrateCurrentUserData,
    appDataDir,
    sourceDir,
    targetDir,
    MIGRATION_RECEIPT_FILE
  } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  const first = await migrateCurrentUserData({
    appDataDir,
    backup: async () => {
      throw new Error('simulated backup failure')
    }
  })
  assert.equal(first.status, 'failed')

  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const targetDb = new GGTermDatabase(join(targetDir, PRIMARY_DB))
  targetDb.close()

  const second = await migrateCurrentUserData({ appDataDir })
  assert.equal(second.status, 'migrated')
  assert.deepEqual(readProbeValues(join(targetDir, PRIMARY_DB)), ['source-row'])
  assert.equal(readReceipt(targetDir, MIGRATION_RECEIPT_FILE).status, 'completed')
})

test('keeps a target database with user data and disables automatic retry', async (t) => {
  const {
    load,
    migrateCurrentUserData,
    appDataDir,
    sourceDir,
    targetDir,
    MIGRATION_RECEIPT_FILE
  } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  const first = await migrateCurrentUserData({
    appDataDir,
    backup: async () => {
      throw new Error('simulated backup failure')
    }
  })
  assert.equal(first.status, 'failed')

  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const targetDb = new GGTermDatabase(join(targetDir, PRIMARY_DB))
  targetDb.close()
  const writer = new DatabaseSync(join(targetDir, PRIMARY_DB))
  writer
    .prepare(
      'INSERT INTO hosts (id, alias, hostname, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run('target-host', 'Existing Host', '127.0.0.1', 1, 1)
  writer.close()
  const targetDbHash = sha256(join(targetDir, PRIMARY_DB))
  const sourceBefore = snapshotDirectory(sourceDir)

  const second = await migrateCurrentUserData({ appDataDir })
  assert.equal(second.status, 'skipped')
  assert.equal(second.reason, 'target-has-user-data')
  assert.equal(sha256(join(targetDir, PRIMARY_DB)), targetDbHash)
  assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
  assert.deepEqual(
    readdirSync(targetDir).filter((name) => name.startsWith('.ggterm2-user-data-retry-backup-')),
    []
  )
  assert.equal(readReceipt(targetDir, MIGRATION_RECEIPT_FILE).status, 'abandoned')

  const third = await migrateCurrentUserData({ appDataDir })
  assert.equal(third.status, 'skipped')
  assert.equal(third.reason, 'target-has-database')
  assert.equal(sha256(join(targetDir, PRIMARY_DB)), targetDbHash)
})

test('does not retry when target settings changed after the baseline was recorded', async (t) => {
  const {
    load,
    migrateCurrentUserData,
    recordEmptyTargetDatabaseBaseline,
    appDataDir,
    sourceDir,
    targetDir,
    MIGRATION_RECEIPT_FILE
  } = await createFixture(t)
  writeProbeDatabase(join(sourceDir, PRIMARY_DB), ['source-row'])
  const first = await migrateCurrentUserData({
    appDataDir,
    backup: async () => {
      throw new Error('simulated backup failure')
    }
  })
  assert.equal(first.status, 'failed')

  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const targetDb = new GGTermDatabase(join(targetDir, PRIMARY_DB))
  targetDb.saveSettings({ skills: [], builtinSkillsVersion: 1 })
  assert.equal(recordEmptyTargetDatabaseBaseline({ targetDir }), true)
  targetDb.saveSettings({ theme: 'dark' })
  targetDb.close()
  const targetDbHash = sha256(join(targetDir, PRIMARY_DB))

  const second = await migrateCurrentUserData({ appDataDir })
  assert.equal(second.status, 'skipped')
  assert.equal(second.reason, 'target-has-user-data')
  assert.equal(sha256(join(targetDir, PRIMARY_DB)), targetDbHash)
  assert.equal(readReceipt(targetDir, MIGRATION_RECEIPT_FILE).status, 'abandoned')
  assert.deepEqual(
    readdirSync(targetDir).filter((name) => name.startsWith('.ggterm2-user-data-retry-backup-')),
    []
  )
})

test('migrates the encryption key alongside an encrypted v2 database', async (t) => {
  const { load, migrateCurrentUserData, appDataDir, sourceDir, targetDir } =
    await createFixture(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  let sourceDb = null
  let targetDb = null
  try {
    const sourceDbPath = join(sourceDir, PRIMARY_DB)
    sourceDb = new GGTermDatabase(sourceDbPath)
    const now = 1_700_000_000_000
    sourceDb.insertHost({
      id: 'encrypted-host',
      alias: 'encrypted-source-host',
      hostname: '10.9.8.7',
      port: 22,
      username: 'root',
      folderId: null,
      authMethod: 'password',
      accounts: [
        {
          id: 'account-1',
          username: 'root',
          authMethod: 'password',
          password: 'source-secret-password',
          isDefault: true
        }
      ],
      addresses: [],
      jumpChains: [],
      isPinned: false,
      activeSubAgentCount: 0,
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now
    })
    sourceDb.close()
    sourceDb = null
    const sourceKeyPath = join(sourceDir, `${PRIMARY_DB}.key`)
    assert.equal(existsSync(sourceKeyPath), true)
    const sourceBefore = snapshotDirectory(sourceDir)

    const result = await migrateCurrentUserData({ appDataDir })

    assert.equal(result.status, 'migrated')
    assert.equal(result.copied.includes(`${PRIMARY_DB}.key`), true)
    assert.deepEqual(snapshotDirectory(sourceDir), sourceBefore)
    assert.equal(existsSync(join(targetDir, `${PRIMARY_DB}.key`)), true)
    targetDb = new GGTermDatabase(join(targetDir, PRIMARY_DB))
    const host = targetDb.listHosts().find((item) => item.id === 'encrypted-host')
    assert.ok(host)
    assert.equal(host.alias, 'encrypted-source-host')
    assert.equal(host.accounts[0].password, 'source-secret-password')
  } finally {
    try {
      sourceDb?.close()
    } catch {
      // Ignore cleanup failures.
    }
    try {
      targetDb?.close()
    } catch {
      // Ignore cleanup failures.
    }
  }
})
