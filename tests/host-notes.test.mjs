import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const baseHostInput = {
  alias: 'prod-01',
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  authMethod: 'password'
}

test('host notes are compressed and encrypted in SQLite, normalized, and can be cleared', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const { normalizeHostNotes } = await load('/src/shared/host-utils.ts')
  const { resolveDatabaseEncryptionKey, DbFieldCipher } = await load('/src/main/db/db-crypto.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-host-notes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'ggterm.db')
  const db = new GGTermDatabase(dbPath)
  t.after(() => db.close())

  const notes = normalizeHostNotes('生产数据库主机，仅允许在维护窗口执行变更。\n'.repeat(20))
  const host = db.insertHost(createHostRecord('host-notes', { ...baseHostInput, notes }))
  assert.equal(host.notes, notes)

  const raw = new DatabaseSync(dbPath, { readOnly: true })
  const row = raw
    .prepare('SELECT notes_gzip, typeof(notes_gzip) AS storage_type FROM hosts WHERE id = ?')
    .get('host-notes')
  raw.close()
  assert.equal(row.storage_type, 'blob')
  assert.ok(row.notes_gzip instanceof Uint8Array)
  assert.ok(row.notes_gzip.byteLength < Buffer.byteLength(notes, 'utf8'))
  assert.equal(Buffer.from(row.notes_gzip).subarray(0, 11).toString('ascii'), 'GGTERM2ENC1')
  const cipher = new DbFieldCipher(resolveDatabaseEncryptionKey(dbPath))
  const decrypted = cipher.decryptBuffer(row.notes_gzip, 'hosts.notes_gzip')
  assert.equal(gunzipSync(decrypted).toString('utf8'), notes)

  assert.equal(db.updateHost('host-notes', { notes: '  新备注\n第二行  ' }).notes, '新备注\n第二行')
  assert.equal(db.listHosts().find(host => host.id === 'host-notes').notes, '新备注\n第二行')
  assert.equal(db.updateHost('host-notes', { notes: '   ' }).notes, undefined)
  assert.equal(db.listHosts().find(host => host.id === 'host-notes').notes, undefined)
})

test('host notes enforce the 1000-character limit', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const { HOST_NOTES_MAX_LENGTH } = await load('/src/shared/host-utils.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const maxNotes = '字'.repeat(HOST_NOTES_MAX_LENGTH)
  const host = db.insertHost(createHostRecord('host-max', { ...baseHostInput, notes: maxNotes }))
  assert.equal(host.notes.length, HOST_NOTES_MAX_LENGTH)
  assert.throws(
    () => createHostRecord('host-too-long', {
      ...baseHostInput,
      notes: '字'.repeat(HOST_NOTES_MAX_LENGTH + 1)
    }),
    /1000/
  )
  assert.throws(
    () => db.updateHost('host-max', { notes: '字'.repeat(HOST_NOTES_MAX_LENGTH + 1) }),
    /1000/
  )
})

test('existing host databases gain the compressed notes column on startup', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-host-notes-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'old.db')
  const old = new DatabaseSync(dbPath)
  old.exec(`
    CREATE TABLE hosts (
      id TEXT PRIMARY KEY,
      alias TEXT NOT NULL,
      hostname TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22,
      username TEXT NOT NULL DEFAULT 'root',
      folder_id TEXT,
      auth_method TEXT NOT NULL DEFAULT 'password',
      accounts_json TEXT NOT NULL DEFAULT '[]',
      addresses_json TEXT NOT NULL DEFAULT '[]',
      jump_chains_json TEXT NOT NULL DEFAULT '[]',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      last_used_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO hosts (
      id, alias, hostname, port, username, folder_id, auth_method,
      accounts_json, addresses_json, jump_chains_json, is_pinned,
      last_used_at, created_at, updated_at
    ) VALUES (
      'host-old', 'old-host', '10.0.0.2', 22, 'root', NULL, 'password',
      '[]', '[]', '[]', 0, 1, 1, 1
    );
  `)
  old.close()

  const db = new GGTermDatabase(dbPath)
  t.after(() => db.close())
  const raw = new DatabaseSync(dbPath, { readOnly: true })
  const columns = raw.prepare('PRAGMA table_info(hosts)').all()
  raw.close()
  assert.ok(columns.some(column => column.name === 'notes_gzip'))
  assert.equal(db.listHosts().find(host => host.id === 'host-old').notes, undefined)
  assert.equal(db.updateHost('host-old', { notes: '迁移后的备注' }).notes, '迁移后的备注')
})

test('agent can read and update host notes', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed([]),
    db,
    initialHosts: [],
    localDirs: [],
    localFiles: [],
    threadId: 'test',
    approvalPolicy: 'full-auto',
    approvalGate: new ApprovalGate(),
    upsertPart: () => {}
  })
  const tools = createAgentTools(executor)

  const created = await tools.create_host.execute(
    { ...baseHostInput, notes: '初始备注', reason: '测试' },
    { toolCallId: 'create' }
  )
  assert.equal(created.ok, true)
  assert.equal(created.host.notes, '初始备注')

  const editTools = createAgentTools(new AgentToolExecutor({
    ...executor.deps, hostTargets: HostTargetGate.fixed([created.host.id])
  }))
  const updated = await editTools.update_host.execute(
    { hostId: created.host.id, notes: 'Agent 更新备注', reason: '测试' },
    { toolCallId: 'update' }
  )
  assert.equal(updated.ok, true)
  assert.equal(updated.host.notes, 'Agent 更新备注')

  const listed = await tools.list_hosts.execute({}, { toolCallId: 'list' })
  assert.equal(listed.ok, true)
  const listItem = listed.hosts.find(host => host.id === created.host.id)
  assert.equal(listItem.alias, 'prod-01')
  assert.equal(listItem.folderId, null)
  assert.equal(listItem.folderPath, '未分组')
  assert.equal(listItem.authorized, false)
  assert.equal('notes' in listItem, false)
  assert.equal('addresses' in listItem, false)
  assert.equal('accounts' in listItem, false)
  assert.equal('jumpChains' in listItem, false)
  assert.doesNotMatch(JSON.stringify(listed), /10\.0\.0\.1/)

  const details = await tools.get_host_details.execute(
    { hostId: created.host.id },
    { toolCallId: 'details' }
  )
  assert.equal(details.ok, true)
  assert.equal(details.host.alias, 'prod-01')
  assert.equal(details.host.notes, 'Agent 更新备注')
  assert.equal(details.host.folderId, null)
  assert.equal(details.host.folderPath, '未分组')
  assert.equal(details.host.authorized, false)
  assert.equal(details.host.addresses[0].hostname, '10.0.0.1')
  assert.equal(details.host.accounts[0].username, 'root')

  const missingDetails = await tools.get_host_details.execute(
    { hostId: 'host-missing' },
    { toolCallId: 'details-missing' }
  )
  assert.equal(missingDetails.ok, false)
  assert.match(missingDetails.error, /list_hosts/)

  const tooLong = await editTools.update_host.execute(
    { hostId: created.host.id, notes: '字'.repeat(1001), reason: '测试' },
    { toolCallId: 'too-long' }
  )
  assert.equal(tooLong.ok, false)
  assert.match(tooLong.error, /1000/)

  const cleared = await editTools.update_host.execute(
    { hostId: created.host.id, notes: '', reason: '测试' },
    { toolCallId: 'clear' }
  )
  assert.equal(cleared.ok, true)
  assert.equal(cleared.host.notes, '')
})
