import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync, zstdCompressSync } from 'node:zlib'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const ENCRYPTED_STRING_PATTERN = /^enc:v1:/
const ENCRYPTED_BLOB_MAGIC = 'GGTERM2ENC1'

async function encryptionFixture(t) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const root = mkdtempSync(join(tmpdir(), 'ggterm-db-encryption-'))
  const userData = join(root, 'GGTerm2')
  app.getPath = () => userData
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const crypto = await load('/src/main/db/db-crypto.ts')
  const resource = await load('/src/main/local/resource-library.ts')
  const { SCHEMA_SQL } = await load('/src/main/db/schema.ts')
  let activeDb = null
  t.after(() => {
    try {
      activeDb?.close()
    } catch {
      // Ignore close failures while cleaning up the fixture.
    }
    rmSync(root, { recursive: true, force: true })
  })
  return {
    load,
    app,
    root,
    userData,
    GGTermDatabase,
    crypto,
    resource,
    SCHEMA_SQL,
    trackDb: (db) => {
      activeDb = db
      return db
    },
    untrackDb: () => {
      activeDb = null
    }
  }
}

function readDatabaseFiles(dbPath) {
  const parts = []
  for (const suffix of ['', '-wal', '-journal']) {
    const filePath = `${dbPath}${suffix}`
    if (existsSync(filePath)) parts.push(readFileSync(filePath))
  }
  return Buffer.concat(parts)
}

function assertNotStored(buffer, secrets, label) {
  for (const [name, secret] of Object.entries(secrets)) {
    assert.equal(
      buffer.includes(Buffer.from(secret, 'utf8')),
      false,
      `${label} must not contain plaintext ${name}`
    )
  }
}

function assertEncryptedHostRow(dbPath, hostId = 'host-1') {
  const raw = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const version = raw.prepare('PRAGMA user_version').get()
    assert.equal(Number(version.user_version), 1)
    const row = raw
      .prepare(
        'SELECT alias, hostname, username, accounts_json, addresses_json, jump_chains_json, notes_gzip FROM hosts WHERE id = ?'
      )
      .get(hostId)
    assert.ok(row)
    for (const column of [
      'alias',
      'hostname',
      'username',
      'accounts_json',
      'addresses_json',
      'jump_chains_json'
    ]) {
      assert.match(String(row[column]), ENCRYPTED_STRING_PATTERN, column)
    }
    assert.equal(row.notes_gzip instanceof Uint8Array, true)
    assert.equal(
      Buffer.from(row.notes_gzip).subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
      ENCRYPTED_BLOB_MAGIC
    )
  } finally {
    raw.close()
  }
}

test('sensitive database fields are encrypted at rest and decrypt through the database API', async t => {
  const {
    userData,
    GGTermDatabase,
    crypto,
    resource,
    trackDb,
    untrackDb
  } = await encryptionFixture(t)
  const dbPath = join(userData, 'ggterm2.v2.db')
  const secrets = {
    folderName: 'secret-folder-name-a1b2',
    hostAlias: 'secret-host-alias-c3d4',
    hostname: 'secret-host.example.internal-e5f6',
    username: 'secret-username-g7h8',
    password: 'secret-password-i9j0',
    privateKey: 'secret-private-key-k1l2',
    addressLabel: 'secret-address-label-m3n4',
    accountLabel: 'secret-account-label-o5p6',
    notes: 'secret-host-notes-q7r8',
    projectName: 'secret-project-name-s9t0',
    projectPrompt: 'secret-project-prompt-u1v2',
    localDir: 'D:/secret-local-dir-w3x4',
    localFile: 'D:/secret-local-file-y5z6',
    threadTitle: 'secret-thread-title-a7b8',
    scopeProjectName: 'secret-scope-project-name-c9d0',
    messageText: 'secret-message-text-e1f2',
    bigMessageText: 'secret-big-message-text-g3h4',
    auditCommand: 'secret-audit-command-i5j6',
    auditSummary: 'secret-audit-summary-k7l8',
    auditPreview: 'secret-audit-preview-m9n0',
    auditOutput: 'secret-audit-output-o1p2',
    auditExternalCommand: 'secret-audit-external-command-q3r4',
    auditExternalPreview: 'secret-audit-external-preview-s5t6',
    auditExternalOutput: 'secret-audit-external-output-u7v8',
    execCommand: 'secret-exec-command-w9x0',
    execCwd: 'secret-exec-cwd-a1b2',
    transcript: 'secret-exec-transcript-c3d4',
    summaryText: 'secret-context-summary-e5f6',
    subagentTitle: 'secret-subagent-title-g7h8',
    subagentRole: 'secret-subagent-role-i9j0',
    subagentModelLabel: 'secret-subagent-model-k1l2',
    subagentStepLabel: 'secret-subagent-step-m3n4',
    subagentResult: 'secret-subagent-result-o5p6',
    subagentMessage: 'secret-subagent-message-q7r8',
    secretSetting: 'secret-provider-api-key-s9t0',
    secretJsonSetting: 'secret-json-setting-u1v2',
    browserCredentialPassword: 'secret-browser-credential-password-z9y8'
  }
  const now = 1_700_000_000_000
  const db = trackDb(new GGTermDatabase(dbPath))

  db.insertFolder({
    id: 'folder-1',
    name: secrets.folderName,
    parentId: null,
    createdAt: now,
    updatedAt: now
  })
  const host = db.insertHost({
    id: 'host-1',
    alias: secrets.hostAlias,
    hostname: secrets.hostname,
    port: 22,
    username: secrets.username,
    folderId: 'folder-1',
    notes: secrets.notes,
    authMethod: 'password',
    accounts: [
      {
        id: 'account-1',
        label: secrets.accountLabel,
        username: secrets.username,
        authMethod: 'password',
        password: secrets.password,
        privateKey: secrets.privateKey,
        isDefault: true
      }
    ],
    addresses: [
      {
        id: 'address-1',
        label: secrets.addressLabel,
        hostname: secrets.hostname,
        port: 22,
        isDefault: true
      }
    ],
    jumpChains: [],
    isPinned: false,
    activeSubAgentCount: 0,
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now
  })
  db.insertProject({
    id: 'project-1',
    name: secrets.projectName,
    prompt: secrets.projectPrompt,
    localDirs: [secrets.localDir],
    localFiles: [secrets.localFile],
    hostIds: [host.id],
    hostAccountScope: { [host.id]: ['account-1'] },
    isPinned: false,
    isArchived: false,
    activeSubAgentCount: 0,
    createdAt: now,
    updatedAt: now
  })
  db.insertThread({
    id: 'thread-1',
    title: secrets.threadTitle,
    projectId: 'project-1',
    localDirs: [secrets.localDir],
    localFiles: [secrets.localFile],
    hostIds: [host.id],
    hostAccountScope: { [host.id]: ['account-1'] },
    modelChanges: [],
    isPinned: false,
    isUnread: false,
    isArchived: false,
    createdAt: now,
    updatedAt: now
  })
  db.saveThreadProjectScopeState('thread-1', {
    projectId: 'project-1',
    projectName: secrets.scopeProjectName,
    promptHash: 'prompt-hash-1'
  })

  const smallParts = [{ id: 'part-small', type: 'text', text: secrets.messageText }]
  db.upsertMessage({
    id: 'msg-small',
    threadId: 'thread-1',
    role: 'user',
    parts: smallParts,
    createdAt: now + 1
  })
  const bigParts = [
    {
      id: 'part-big',
      type: 'text',
      text: `${secrets.bigMessageText} ${'x'.repeat(5000)}`
    }
  ]
  db.upsertMessage({
    id: 'msg-big',
    threadId: 'thread-1',
    role: 'assistant',
    parts: bigParts,
    createdAt: now + 2,
    completedAt: now + 3
  })
  assert.equal(db.compressThreadMessages('thread-1', 256), 1)
  assert.equal(db.getMessageStorageCodec('msg-small'), 'json')
  assert.equal(db.getMessageStorageCodec('msg-big'), 'zstd')

  const inlineOutput = `${secrets.auditOutput} ${'y'.repeat(400)}`
  db.insertAuditLog(
    {
      id: 'audit-inline',
      threadId: 'thread-1',
      messageId: 'msg-small',
      toolCallId: 'call-1',
      hostId: host.id,
      hostAlias: secrets.hostAlias,
      timestamp: '12:00',
      command: secrets.auditCommand,
      summary: secrets.auditSummary,
      category: 'readonly',
      status: 'completed',
      outputPreview: secrets.auditPreview,
      output: inlineOutput
    },
    now + 4
  )
  const externalOutput = `${secrets.auditExternalOutput} ${'z'.repeat(70_000)}`
  db.insertAuditLog(
    {
      id: 'audit-external',
      threadId: 'thread-1',
      hostId: host.id,
      hostAlias: secrets.hostAlias,
      timestamp: '12:01',
      command: secrets.auditExternalCommand,
      summary: secrets.auditSummary,
      category: 'mutation',
      status: 'completed',
      outputPreview: secrets.auditExternalPreview,
      output: externalOutput
    },
    now + 5
  )
  const externalAuditPath = join(
    resource.getSessionResourceDir('thread-1'),
    'artifacts',
    'audit',
    'audit-external.gz'
  )
  assert.equal(existsSync(externalAuditPath), true)

  db.saveExecSessionSnapshot({
    sessionId: 'exec-1',
    threadId: 'thread-1',
    kind: 'remote',
    hostId: host.id,
    hostAlias: secrets.hostAlias,
    command: secrets.execCommand,
    cwd: secrets.execCwd,
    tty: false,
    running: false,
    exitCode: 0,
    transcript: secrets.transcript,
    createdAt: now + 6,
    lastActivityAt: now + 7
  })
  db.saveContextSummary('thread-1', 'prefix-hash-1', secrets.summaryText, 3, 120)
  db.upsertSubAgent({
    id: 'subagent-1',
    threadId: 'thread-1',
    title: secrets.subagentTitle,
    role: secrets.subagentRole,
    hostId: host.id,
    hostAlias: secrets.hostAlias,
    modelId: 'model-1',
    modelLabel: secrets.subagentModelLabel,
    status: 'completed',
    steps: [
      {
        id: 'step-1',
        label: secrets.subagentStepLabel,
        status: 'done',
        trace: {
          kind: 'execution',
          part: {
            id: 'part-exec-1',
            type: 'execution-badge',
            hostAlias: secrets.hostAlias,
            command: secrets.execCommand,
            status: 'completed',
            resultSummary: '命令执行完成',
            liveOutput: secrets.transcript,
            exitCode: 0
          }
        }
      }
    ],
    resultSummary: secrets.subagentResult,
    messages: [
      {
        id: 'subagent-message-1',
        from: 'subagent',
        kind: 'result',
        content: secrets.subagentMessage,
        createdAt: now + 8
      }
    ],
    startedAt: now + 8,
    updatedAt: now + 9
  })
  db.saveSecret('secret_provider_key', secrets.secretSetting)
  db.saveSecret('secret_json_setting', JSON.stringify({ token: secrets.secretJsonSetting }))
  db.saveSecret(
    'browser_credentials_v1',
    JSON.stringify([
      {
        id: 'credential-1',
        origin: 'https://example.internal',
        username: 'alice',
        password: secrets.browserCredentialPassword,
        createdAt: now,
        updatedAt: now
      }
    ])
  )
  db.saveSettings({ fontSize: 'large' })

  assert.equal(db.getAuditLogOutput('audit-inline'), inlineOutput)
  assert.equal(db.getAuditLogOutput('audit-external'), externalOutput)

  db.close()
  untrackDb()

  const rawDatabase = readDatabaseFiles(dbPath)
  assertNotStored(rawDatabase, secrets, 'database file')
  assert.equal(rawDatabase.includes(Buffer.from('enc:v1:', 'utf8')), true)
  assert.equal(rawDatabase.includes(Buffer.from(ENCRYPTED_BLOB_MAGIC, 'ascii')), true)
  assertEncryptedHostRow(dbPath)

  const keyPath = crypto.getDatabaseKeyFilePath(dbPath)
  assert.equal(existsSync(keyPath), true)
  assert.match(readFileSync(keyPath, 'utf8').trim(), /^(plain|safe):/)

  const rawExternalAudit = readFileSync(externalAuditPath)
  assertNotStored(rawExternalAudit, secrets, 'external audit file')
  assert.equal(
    rawExternalAudit.subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
    ENCRYPTED_BLOB_MAGIC
  )

  const reopened = trackDb(new GGTermDatabase(dbPath))
  const folders = reopened.listFolders()
  assert.equal(folders.find((folder) => folder.id === 'folder-1')?.name, secrets.folderName)
  const reopenedHost = reopened.listHosts().find((item) => item.id === 'host-1')
  assert.ok(reopenedHost)
  assert.equal(reopenedHost.alias, secrets.hostAlias)
  assert.equal(reopenedHost.hostname, secrets.hostname)
  assert.equal(reopenedHost.username, secrets.username)
  assert.equal(reopenedHost.accounts[0].label, secrets.accountLabel)
  assert.equal(reopenedHost.accounts[0].password, secrets.password)
  assert.equal(reopenedHost.accounts[0].privateKey, secrets.privateKey)
  assert.equal(reopenedHost.addresses[0].label, secrets.addressLabel)
  assert.equal(reopenedHost.addresses[0].hostname, secrets.hostname)
  assert.equal(reopenedHost.notes, secrets.notes)

  const reopenedProject = reopened.listProjects().find((item) => item.id === 'project-1')
  assert.ok(reopenedProject)
  assert.equal(reopenedProject.name, secrets.projectName)
  assert.equal(reopenedProject.prompt, secrets.projectPrompt)
  assert.deepEqual(reopenedProject.localDirs, [secrets.localDir])
  assert.deepEqual(reopenedProject.localFiles, [secrets.localFile])

  const reopenedThread = reopened.listThreads().find((item) => item.id === 'thread-1')
  assert.ok(reopenedThread)
  assert.equal(reopenedThread.title, secrets.threadTitle)
  assert.deepEqual(reopenedThread.localDirs, [secrets.localDir])
  assert.deepEqual(reopenedThread.localFiles, [secrets.localFile])
  assert.equal(
    reopened.getThreadProjectScopeState('thread-1')?.projectName,
    secrets.scopeProjectName
  )

  const messages = reopened.listMessagesByThread('thread-1')
  assert.deepEqual(messages.find((message) => message.id === 'msg-small')?.parts, smallParts)
  assert.deepEqual(messages.find((message) => message.id === 'msg-big')?.parts, bigParts)

  assert.equal(reopened.getAuditLogOutput('audit-inline'), inlineOutput)
  assert.equal(reopened.getAuditLogOutput('audit-external'), externalOutput)
  const auditPage = reopened.listAuditLogsPage({ query: secrets.auditCommand })
  assert.equal(auditPage.total, 1)
  assert.equal(auditPage.entries[0].command, secrets.auditCommand)
  assert.equal(auditPage.entries[0].summary, secrets.auditSummary)
  assert.equal(auditPage.entries[0].outputPreview, secrets.auditPreview)
  assert.deepEqual(
    reopened.searchAuditLogOutputs(secrets.auditExternalOutput),
    ['audit-external']
  )

  const snapshot = reopened.getExecSessionSnapshot('exec-1')
  assert.ok(snapshot)
  assert.equal(snapshot.hostAlias, secrets.hostAlias)
  assert.equal(snapshot.command, secrets.execCommand)
  assert.equal(snapshot.cwd, secrets.execCwd)
  assert.equal(snapshot.transcript, secrets.transcript)

  assert.equal(reopened.getContextSummary('thread-1')?.summaryText, secrets.summaryText)
  const subagent = reopened.listSubAgents().find((run) => run.id === 'subagent-1')
  assert.ok(subagent)
  assert.equal(subagent.title, secrets.subagentTitle)
  assert.equal(subagent.role, secrets.subagentRole)
  assert.equal(subagent.hostAlias, secrets.hostAlias)
  assert.equal(subagent.modelLabel, secrets.subagentModelLabel)
  assert.equal(subagent.steps[0].label, secrets.subagentStepLabel)
  assert.equal(subagent.steps[0].trace?.part.command, secrets.execCommand)
  assert.equal(subagent.steps[0].trace?.part.liveOutput, secrets.transcript)
  assert.equal(subagent.resultSummary, secrets.subagentResult)
  assert.equal(subagent.messages[0].content, secrets.subagentMessage)

  assert.equal(reopened.getSecret('secret_provider_key'), secrets.secretSetting)
  assert.deepEqual(JSON.parse(reopened.getSecret('secret_json_setting')), {
    token: secrets.secretJsonSetting
  })
  assert.equal(
    JSON.parse(reopened.getSecret('browser_credentials_v1'))[0].password,
    secrets.browserCredentialPassword
  )
  assert.equal(reopened.getSettings().fontSize, 'large')
})

test('legacy plaintext database is upgraded in place and old records are scrubbed', async t => {
  const {
    userData,
    GGTermDatabase,
    resource,
    SCHEMA_SQL,
    trackDb,
    untrackDb
  } = await encryptionFixture(t)
  const dbPath = join(userData, 'legacy-plain.db')
  const secrets = {
    folderName: 'legacy-folder-name-a1b2',
    hostAlias: 'legacy-host-alias-c3d4',
    hostname: 'legacy-host.example.internal-e5f6',
    username: 'legacy-username-g7h8',
    password: 'legacy-password-i9j0',
    privateKey: 'legacy-private-key-k1l2',
    notes: 'legacy-host-notes-m3n4',
    projectName: 'legacy-project-name-o5p6',
    projectPrompt: 'legacy-project-prompt-q7r8',
    threadTitle: 'legacy-thread-title-s9t0',
    scopeProjectName: 'legacy-scope-project-name-u1v2',
    messageText: 'legacy-message-text-w3x4',
    zstdMessageText: 'legacy-zstd-message-y5z6',
    auditCommand: 'legacy-audit-command-a7b8',
    auditSummary: 'legacy-audit-summary-c9d0',
    auditPreview: 'legacy-audit-preview-e1f2',
    auditOutput: 'legacy-audit-output-g3h4',
    auditExternalCommand: 'legacy-audit-external-command-i5j6',
    auditExternalOutput: 'legacy-audit-external-output-k7l8',
    execCommand: 'legacy-exec-command-m9n0',
    transcript: 'legacy-exec-transcript-o1p2',
    summaryText: 'legacy-context-summary-q3r4',
    subagentTitle: 'legacy-subagent-title-s5t6',
    subagentResult: 'legacy-subagent-result-u7v8',
    subagentMessage: 'legacy-subagent-message-w9x0',
    settingValue: 'legacy-secret-setting-a1b2',
    orphanAuditOutput: 'legacy-orphan-audit-output-c3d4'
  }
  const now = 1_700_000_100_000
  const sessionDir = resource.getSessionResourceDir('thread-legacy')
  mkdirSync(join(sessionDir, 'artifacts', 'audit'), { recursive: true })
  const externalAuditPath = join(sessionDir, 'artifacts', 'audit', 'legacy-external.gz')
  const externalOutput = `${secrets.auditExternalOutput} ${'z'.repeat(70_000)}`
  writeFileSync(externalAuditPath, gzipSync(Buffer.from(externalOutput, 'utf8')))
  const orphanAuditDir = join(
    resource.getSessionResourceDir('thread-orphan'),
    'artifacts',
    'audit'
  )
  mkdirSync(orphanAuditDir, { recursive: true })
  const orphanAuditPath = join(orphanAuditDir, 'legacy-orphan.gz')
  writeFileSync(
    orphanAuditPath,
    gzipSync(Buffer.from(`${secrets.orphanAuditOutput} ${'q'.repeat(1000)}`, 'utf8'))
  )

  const raw = new DatabaseSync(dbPath)
  raw.exec(SCHEMA_SQL)
  // The old schema predates persisted subagent scope.
  raw.exec(`ALTER TABLE subagent_runs DROP COLUMN parent_message_id;
    ALTER TABLE subagent_runs DROP COLUMN approval_policy;
    ALTER TABLE subagent_runs DROP COLUMN allow_local_execution;`)
  raw
    .prepare('INSERT INTO host_folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('folder-legacy', secrets.folderName, null, now, now)
  raw
    .prepare(
      `INSERT INTO hosts (
        id, alias, hostname, port, username, folder_id, auth_method,
        accounts_json, addresses_json, jump_chains_json, notes_gzip, is_pinned,
        last_used_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'host-legacy',
      secrets.hostAlias,
      secrets.hostname,
      22,
      secrets.username,
      'folder-legacy',
      'password',
      JSON.stringify([
        {
          id: 'account-legacy',
          username: secrets.username,
          authMethod: 'password',
          password: secrets.password,
          privateKey: secrets.privateKey,
          isDefault: true
        }
      ]),
      JSON.stringify([
        { id: 'address-legacy', hostname: secrets.hostname, port: 22, isDefault: true }
      ]),
      '[]',
      gzipSync(Buffer.from(secrets.notes, 'utf8')),
      0,
      now,
      now,
      now
    )
  raw
    .prepare(
      `INSERT INTO projects (
        id, name, prompt, local_dirs_json, local_files_json, host_ids_json,
        host_account_scope_json, is_pinned, is_archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'project-legacy',
      secrets.projectName,
      secrets.projectPrompt,
      '[]',
      '[]',
      '["host-legacy"]',
      '{}',
      0,
      0,
      now,
      now
    )
  raw
    .prepare(
      `INSERT INTO threads (
        id, title, project_id, local_dirs_json, local_files_json, host_ids_json,
        host_account_scope_json, model_changes_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'thread-legacy',
      secrets.threadTitle,
      'project-legacy',
      '[]',
      '[]',
      '["host-legacy"]',
      '{}',
      '[]',
      now,
      now
    )
  raw
    .prepare(
      'INSERT INTO thread_project_scopes (thread_id, project_id, project_name, prompt_hash, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run('thread-legacy', 'project-legacy', secrets.scopeProjectName, 'hash', now)
  raw
    .prepare(
      `INSERT INTO messages (id, thread_id, role, parts_json, parts_codec, parts_blob, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'msg-legacy-json',
      'thread-legacy',
      'user',
      JSON.stringify([{ id: 'part-1', type: 'text', text: secrets.messageText }]),
      'json',
      null,
      now + 1
    )
  raw
    .prepare(
      `INSERT INTO messages (id, thread_id, role, parts_json, parts_codec, parts_blob, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'msg-legacy-zstd',
      'thread-legacy',
      'assistant',
      '',
      'zstd',
      zstdCompressSync(
        Buffer.from(
          JSON.stringify([{ id: 'part-2', type: 'text', text: secrets.zstdMessageText }]),
          'utf8'
        )
      ),
      now + 2
    )
  raw
    .prepare(
      `INSERT INTO audit_logs (
        id, thread_id, host_id, host_alias, timestamp_label, command, summary,
        category, status, output_preview, output_gzip, output_path, output_size, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'audit-legacy-inline',
      'thread-legacy',
      'host-legacy',
      secrets.hostAlias,
      '10:00',
      secrets.auditCommand,
      secrets.auditSummary,
      'readonly',
      'completed',
      secrets.auditPreview,
      gzipSync(Buffer.from(secrets.auditOutput, 'utf8')),
      null,
      secrets.auditOutput.length,
      now + 3
    )
  raw
    .prepare(
      `INSERT INTO audit_logs (
        id, thread_id, host_id, host_alias, timestamp_label, command, summary,
        category, status, output_preview, output_gzip, output_path, output_size, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'audit-legacy-external',
      'thread-legacy',
      'host-legacy',
      secrets.hostAlias,
      '10:01',
      secrets.auditExternalCommand,
      secrets.auditSummary,
      'mutation',
      'completed',
      secrets.auditPreview,
      null,
      'artifacts/audit/legacy-external.gz',
      externalOutput.length,
      now + 4
    )
  raw
    .prepare(
      `INSERT INTO exec_sessions (
        session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
        running, exit_code, transcript, created_at, last_activity_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'exec-legacy',
      'thread-legacy',
      'remote',
      'host-legacy',
      secrets.hostAlias,
      secrets.execCommand,
      null,
      0,
      0,
      0,
      secrets.transcript,
      now + 5,
      now + 6
    )
  raw
    .prepare(
      `INSERT INTO context_summaries (
        thread_id, prefix_hash, summary_text, compacted_message_count, estimated_tokens, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('thread-legacy', 'prefix-legacy', secrets.summaryText, 2, 80, now + 7)
  raw
    .prepare(
      `INSERT INTO subagent_runs (
        id, thread_id, title, role, host_id, host_alias, model_id, model_label,
        status, steps_json, result_summary, messages_json, started_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'subagent-legacy',
      'thread-legacy',
      secrets.subagentTitle,
      'worker',
      'host-legacy',
      secrets.hostAlias,
      'model-legacy',
      'Legacy Model',
      'completed',
      '[]',
      secrets.subagentResult,
      JSON.stringify([
        {
          id: 'legacy-sub-message',
          from: 'subagent',
          kind: 'result',
          content: secrets.subagentMessage,
          createdAt: now + 8
        }
      ]),
      now + 8,
      now + 9
    )
  raw
    .prepare('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
    .run('app_settings', JSON.stringify({ fontSize: 'large' }), now)
  raw
    .prepare('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
    .run('legacy_secret', secrets.settingValue, now)
  raw.close()

  const beforeMigration = readDatabaseFiles(dbPath)
  assert.equal(beforeMigration.includes(Buffer.from(secrets.hostAlias, 'utf8')), true)
  assert.equal(
    gunzipSync(readFileSync(externalAuditPath)).toString('utf8'),
    externalOutput
  )

  const db = trackDb(new GGTermDatabase(dbPath))
  const host = db.listHosts().find((item) => item.id === 'host-legacy')
  assert.ok(host)
  assert.equal(host.alias, secrets.hostAlias)
  assert.equal(host.hostname, secrets.hostname)
  assert.equal(host.username, secrets.username)
  assert.equal(host.accounts[0].password, secrets.password)
  assert.equal(host.accounts[0].privateKey, secrets.privateKey)
  assert.equal(host.notes, secrets.notes)
  assert.equal(db.listFolders().find((folder) => folder.id === 'folder-legacy')?.name, secrets.folderName)
  const project = db.listProjects().find((item) => item.id === 'project-legacy')
  assert.equal(project?.name, secrets.projectName)
  assert.equal(project?.prompt, secrets.projectPrompt)
  assert.equal(db.listThreads().find((item) => item.id === 'thread-legacy')?.title, secrets.threadTitle)
  assert.equal(db.getThreadProjectScopeState('thread-legacy')?.projectName, secrets.scopeProjectName)
  const messages = db.listMessagesByThread('thread-legacy')
  assert.equal(
    messages.find((message) => message.id === 'msg-legacy-json')?.parts[0].text,
    secrets.messageText
  )
  assert.equal(
    messages.find((message) => message.id === 'msg-legacy-zstd')?.parts[0].text,
    secrets.zstdMessageText
  )
  assert.equal(db.getAuditLogOutput('audit-legacy-inline'), secrets.auditOutput)
  assert.equal(db.getAuditLogOutput('audit-legacy-external'), externalOutput)
  const auditEntry = db.listAuditLogs().find((item) => item.id === 'audit-legacy-inline')
  assert.equal(auditEntry?.command, secrets.auditCommand)
  assert.equal(auditEntry?.summary, secrets.auditSummary)
  assert.equal(auditEntry?.outputPreview, secrets.auditPreview)
  const snapshot = db.getExecSessionSnapshot('exec-legacy')
  assert.equal(snapshot?.command, secrets.execCommand)
  assert.equal(snapshot?.transcript, secrets.transcript)
  assert.equal(db.getContextSummary('thread-legacy')?.summaryText, secrets.summaryText)
  const subagent = db.listSubAgents().find((run) => run.id === 'subagent-legacy')
  assert.equal(subagent.approvalPolicy, undefined)
  assert.equal(subagent.allowLocalExecution, undefined)
  assert.equal(subagent?.title, secrets.subagentTitle)
  assert.equal(subagent?.resultSummary, secrets.subagentResult)
  assert.equal(subagent?.messages[0].content, secrets.subagentMessage)
  assert.equal(db.getSecret('legacy_secret'), secrets.settingValue)
  assert.equal(db.getSettings().fontSize, 'large')

  db.close()
  untrackDb()

  const afterMigration = readDatabaseFiles(dbPath)
  assertNotStored(afterMigration, secrets, 'migrated database file')
  assert.equal(afterMigration.includes(Buffer.from('enc:v1:', 'utf8')), true)
  assert.equal(afterMigration.includes(Buffer.from(ENCRYPTED_BLOB_MAGIC, 'ascii')), true)
  const migratedExternalAudit = readFileSync(externalAuditPath)
  assertNotStored(migratedExternalAudit, secrets, 'migrated external audit file')
  assert.equal(
    migratedExternalAudit.subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
    ENCRYPTED_BLOB_MAGIC
  )
  const migratedOrphanAudit = readFileSync(orphanAuditPath)
  assertNotStored(migratedOrphanAudit, secrets, 'migrated orphan audit file')
  assert.equal(
    migratedOrphanAudit.subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
    ENCRYPTED_BLOB_MAGIC
  )
  assertEncryptedHostRow(dbPath, 'host-legacy')

  const rawAfter = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const version = rawAfter.prepare('PRAGMA user_version').get()
    assert.equal(Number(version.user_version), 1)
    const jsonMessage = rawAfter
      .prepare('SELECT parts_json FROM messages WHERE id = ?')
      .get('msg-legacy-json')
    assert.match(String(jsonMessage.parts_json), ENCRYPTED_STRING_PATTERN)
    const zstdMessage = rawAfter
      .prepare('SELECT parts_blob FROM messages WHERE id = ?')
      .get('msg-legacy-zstd')
    assert.equal(
      Buffer.from(zstdMessage.parts_blob).subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
      ENCRYPTED_BLOB_MAGIC
    )
    const auditRow = rawAfter
      .prepare('SELECT command, output_gzip FROM audit_logs WHERE id = ?')
      .get('audit-legacy-inline')
    assert.match(String(auditRow.command), ENCRYPTED_STRING_PATTERN)
    assert.equal(
      Buffer.from(auditRow.output_gzip).subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
      ENCRYPTED_BLOB_MAGIC
    )
  } finally {
    rawAfter.close()
  }

  const reopened = trackDb(new GGTermDatabase(dbPath))
  assert.equal(reopened.listHosts().find((item) => item.id === 'host-legacy')?.alias, secrets.hostAlias)
  assert.equal(reopened.getSecret('legacy_secret'), secrets.settingValue)
  assert.equal(reopened.getAuditLogOutput('audit-legacy-external'), externalOutput)
  reopened.close()
  untrackDb()
})

test('database key is persisted per database and detects wrong keys and tampering', async t => {
  const { userData, GGTermDatabase, crypto, trackDb, untrackDb } = await encryptionFixture(t)
  const {
    resolveDatabaseEncryptionKey,
    getDatabaseKeyFilePath,
    DbFieldCipher
  } = crypto
  const dbPath = join(userData, 'key-test.db')
  const key = resolveDatabaseEncryptionKey(dbPath)
  const sameKey = resolveDatabaseEncryptionKey(dbPath)
  assert.equal(key.length, 32)
  assert.deepEqual(sameKey, key)
  assert.equal(existsSync(getDatabaseKeyFilePath(dbPath)), true)

  const explicitKey = Buffer.alloc(32, 9)
  const explicitPath = join(userData, 'explicit.db')
  assert.deepEqual(resolveDatabaseEncryptionKey(explicitPath, explicitKey), explicitKey)
  assert.equal(existsSync(getDatabaseKeyFilePath(explicitPath)), false)

  const cipher = new DbFieldCipher(key)
  const otherCipher = new DbFieldCipher(Buffer.alloc(32, 3))
  const sealedString = cipher.encryptString('top-secret-value', 'hosts.alias')
  assert.match(sealedString, ENCRYPTED_STRING_PATTERN)
  assert.equal(sealedString.includes('top-secret-value'), false)
  assert.equal(cipher.decryptString(sealedString, 'hosts.alias'), 'top-secret-value')
  assert.throws(() => otherCipher.decryptString(sealedString, 'hosts.alias'), /解密失败/)
  assert.throws(() => cipher.decryptString(sealedString, 'hosts.hostname'), /解密失败/)
  const tamperedBytes = Buffer.from(sealedString.slice('enc:v1:'.length), 'base64')
  tamperedBytes[tamperedBytes.length - 1] ^= 0x01
  assert.throws(
    () => cipher.decryptString(`enc:v1:${tamperedBytes.toString('base64')}`, 'hosts.alias'),
    /解密失败/
  )
  const sealedBlob = cipher.encryptBuffer(Buffer.from([1, 2, 3, 4]), 'messages.parts_blob')
  assert.equal(
    sealedBlob.subarray(0, ENCRYPTED_BLOB_MAGIC.length).toString('ascii'),
    ENCRYPTED_BLOB_MAGIC
  )
  assert.deepEqual([...cipher.decryptBuffer(sealedBlob, 'messages.parts_blob')], [1, 2, 3, 4])
  assert.throws(() => otherCipher.decryptBuffer(sealedBlob, 'messages.parts_blob'), /解密失败/)

  const now = 1_700_000_200_000
  const db = trackDb(new GGTermDatabase(dbPath))
  db.insertHost({
    id: 'host-1',
    alias: 'key-test-host',
    hostname: '10.0.0.1',
    port: 22,
    username: 'root',
    folderId: null,
    authMethod: 'password',
    accounts: [],
    addresses: [],
    jumpChains: [],
    isPinned: false,
    activeSubAgentCount: 0,
    lastUsedAt: now,
    createdAt: now,
    updatedAt: now
  })
  db.close()
  untrackDb()

  const wrongKeyDb = trackDb(new GGTermDatabase(dbPath, { encryptionKey: Buffer.alloc(32, 5) }))
  assert.throws(() => wrongKeyDb.listHosts(), /解密失败/)
  wrongKeyDb.close()
  untrackDb()

  const reopened = trackDb(new GGTermDatabase(dbPath))
  assert.equal(reopened.listHosts().find((host) => host.id === 'host-1')?.alias, 'key-test-host')
  reopened.close()
  untrackDb()
})

test('early ggterm2.db session records are encrypted after legacy assets are migrated', async t => {
  const { userData, GGTermDatabase, trackDb, untrackDb } = await encryptionFixture(t)
  const legacyPath = join(userData, 'ggterm2.db')
  const secrets = {
    folderName: 'early-folder-name-a1b2',
    hostAlias: 'early-host-alias-c3d4',
    hostname: 'early-host.example.internal-e5f6',
    username: 'early-username-g7h8',
    password: 'early-password-i9j0',
    projectName: 'early-project-name-k1l2',
    threadTitle: 'early-thread-title-m3n4',
    messageText: 'early-message-text-o5p6',
    subagentTitle: 'early-subagent-title-q7r8',
    auditCommand: 'early-audit-command-s9t0',
    auditSummary: 'early-audit-summary-u1v2',
    auditPreview: 'early-audit-preview-w3x4',
    summaryText: 'early-context-summary-y5z6',
    settingValue: 'early-setting-value-a7b8'
  }
  const now = 1_700_000_300_000
  mkdirSync(userData, { recursive: true })
  const raw = new DatabaseSync(legacyPath)
  raw.exec(`
    CREATE TABLE host_folders (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE hosts (
      id TEXT PRIMARY KEY, alias TEXT NOT NULL, hostname TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22, username TEXT NOT NULL DEFAULT 'root',
      group_name TEXT, folder_id TEXT, auth_method TEXT NOT NULL DEFAULT 'password',
      accounts_json TEXT NOT NULL DEFAULT '[]', addresses_json TEXT NOT NULL DEFAULT '[]',
      jump_chains_json TEXT NOT NULL DEFAULT '[]', is_pinned INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 0, last_used_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      local_dirs_json TEXT NOT NULL DEFAULT '[]', host_ids_json TEXT NOT NULL DEFAULT '[]',
      host_account_scope_json TEXT NOT NULL DEFAULT '{}',
      is_pinned INTEGER NOT NULL DEFAULT 0, is_archived INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE threads (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT,
      local_dirs_json TEXT NOT NULL DEFAULT '[]', host_ids_json TEXT NOT NULL DEFAULT '[]',
      host_account_scope_json TEXT NOT NULL DEFAULT '{}',
      is_pinned INTEGER NOT NULL DEFAULT 0, is_unread INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0, is_sample INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      model_id TEXT, reasoning_effort TEXT
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL,
      parts_json TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
    );
    CREATE TABLE subagent_runs (
      id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, title TEXT NOT NULL,
      host_id TEXT NOT NULL, host_alias TEXT NOT NULL, status TEXT NOT NULL,
      steps_json TEXT NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      is_sample INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY, thread_id TEXT, host_id TEXT NOT NULL, host_alias TEXT NOT NULL,
      timestamp_label TEXT NOT NULL, command TEXT NOT NULL, summary TEXT NOT NULL,
      category TEXT NOT NULL, status TEXT NOT NULL, output_preview TEXT,
      duration_ms INTEGER, created_at INTEGER NOT NULL, is_sample INTEGER NOT NULL DEFAULT 0,
      message_id TEXT, tool_call_id TEXT
    );
    CREATE TABLE context_summaries (
      thread_id TEXT PRIMARY KEY, prefix_hash TEXT NOT NULL, summary_text TEXT NOT NULL,
      compacted_message_count INTEGER NOT NULL, estimated_tokens INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
  `)
  raw
    .prepare('INSERT INTO host_folders VALUES (?, ?, ?, ?, ?)')
    .run('early-folder', secrets.folderName, null, now, now)
  raw
    .prepare(
      `INSERT INTO hosts (
        id, alias, hostname, port, username, group_name, folder_id, auth_method,
        accounts_json, addresses_json, jump_chains_json, is_pinned, is_sample,
        last_used_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'early-host',
      secrets.hostAlias,
      secrets.hostname,
      22,
      secrets.username,
      null,
      'early-folder',
      'password',
      JSON.stringify([
        {
          id: 'early-account',
          username: secrets.username,
          authMethod: 'password',
          password: secrets.password,
          isDefault: true
        }
      ]),
      '[]',
      '[]',
      0,
      0,
      now,
      now,
      now
    )
  raw
    .prepare(
      `INSERT INTO projects (
        id, name, local_dirs_json, host_ids_json, host_account_scope_json,
        is_pinned, is_archived, is_sample, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run('early-project', secrets.projectName, '[]', '["early-host"]', '{}', 0, 0, 0, now, now)
  raw
    .prepare(
      `INSERT INTO threads (
        id, title, project_id, local_dirs_json, host_ids_json, host_account_scope_json,
        is_pinned, is_unread, is_archived, is_sample, created_at, updated_at,
        model_id, reasoning_effort
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'early-thread',
      secrets.threadTitle,
      'early-project',
      '[]',
      '[]',
      '{}',
      0,
      0,
      0,
      0,
      now,
      now,
      null,
      null
    )
  raw
    .prepare('INSERT INTO messages (id, thread_id, role, parts_json, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(
      'early-message',
      'early-thread',
      'user',
      JSON.stringify([{ id: 'early-part', type: 'text', text: secrets.messageText }]),
      now + 1
    )
  raw
    .prepare(
      `INSERT INTO subagent_runs (
        id, thread_id, title, host_id, host_alias, status, steps_json,
        started_at, updated_at, is_sample
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'early-subagent',
      'early-thread',
      secrets.subagentTitle,
      'early-host',
      secrets.hostAlias,
      'completed',
      '[]',
      now + 2,
      now + 3,
      0
    )
  raw
    .prepare(
      `INSERT INTO audit_logs (
        id, thread_id, host_id, host_alias, timestamp_label, command, summary,
        category, status, output_preview, duration_ms, created_at, is_sample,
        message_id, tool_call_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'early-audit',
      'early-thread',
      'early-host',
      secrets.hostAlias,
      '09:00',
      secrets.auditCommand,
      secrets.auditSummary,
      'readonly',
      'completed',
      secrets.auditPreview,
      5,
      now + 4,
      0,
      null,
      null
    )
  raw
    .prepare(
      `INSERT INTO context_summaries (
        thread_id, prefix_hash, summary_text, compacted_message_count, estimated_tokens, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('early-thread', 'early-prefix', secrets.summaryText, 1, 20, now + 5)
  raw
    .prepare('INSERT INTO app_settings VALUES (?, ?, ?)')
    .run(
      'app_settings',
      JSON.stringify({ fontSize: 'large', token: secrets.settingValue }),
      now
    )
  raw.close()

  const dbPath = join(userData, 'ggterm2.v2.db')
  const db = trackDb(new GGTermDatabase(dbPath))
  const migration = db.migrateLegacyAssetsIfNeeded(legacyPath)
  assert.deepEqual(migration, { skipped: false, folders: 1, hosts: 1, projects: 1 })
  const importedHost = db.listHosts().find((host) => host.id === 'early-host')
  assert.equal(importedHost?.alias, secrets.hostAlias)
  assert.equal(importedHost?.accounts[0].password, secrets.password)
  assert.equal(db.listProjects().find((project) => project.id === 'early-project')?.name, secrets.projectName)

  const legacyBytes = readDatabaseFiles(legacyPath)
  assertNotStored(legacyBytes, secrets, 'early ggterm2.db')
  assert.equal(legacyBytes.includes(Buffer.from('enc:v1:', 'utf8')), true)
  assert.equal(existsSync(`${legacyPath}.key`), true)
  const rawLegacy = new DatabaseSync(legacyPath, { readOnly: true })
  try {
    assert.equal(Number(rawLegacy.prepare('PRAGMA user_version').get().user_version), 1)
    const hostRow = rawLegacy
      .prepare('SELECT alias, hostname, username, accounts_json FROM hosts WHERE id = ?')
      .get('early-host')
    for (const column of ['alias', 'hostname', 'username', 'accounts_json']) {
      assert.match(String(hostRow[column]), ENCRYPTED_STRING_PATTERN)
    }
    const messageRow = rawLegacy
      .prepare('SELECT parts_json FROM messages WHERE id = ?')
      .get('early-message')
    assert.match(String(messageRow.parts_json), ENCRYPTED_STRING_PATTERN)
    const auditRow = rawLegacy
      .prepare('SELECT host_alias, command, summary, output_preview FROM audit_logs WHERE id = ?')
      .get('early-audit')
    for (const column of ['host_alias', 'command', 'summary', 'output_preview']) {
      assert.match(String(auditRow[column]), ENCRYPTED_STRING_PATTERN)
    }
  } finally {
    rawLegacy.close()
  }

  const repeated = db.migrateLegacyAssetsIfNeeded(legacyPath)
  assert.equal(repeated.skipped, true)
  assert.equal(repeated.reason, 'already-migrated')

  db.saveSecret('legacy_asset_migration_v1', null)
  const secondImportDb = new GGTermDatabase(':memory:')
  try {
    const second = secondImportDb.migrateLegacyAssetsIfNeeded(legacyPath)
    assert.deepEqual(second, { skipped: false, folders: 1, hosts: 1, projects: 1 })
    assert.equal(
      secondImportDb.listHosts().find((host) => host.id === 'early-host')?.alias,
      secrets.hostAlias
    )
    assert.equal(secondImportDb.listProjects().find((project) => project.id === 'early-project')?.name, secrets.projectName)
  } finally {
    secondImportDb.close()
  }
})
