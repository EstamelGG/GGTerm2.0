import { translate } from '@shared/i18n'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  gunzipSync,
  gzipSync,
  zstdCompressSync,
  zstdDecompressSync
} from 'node:zlib'
import type { ModelMessage } from 'ai'
import { detachInteractions } from '../agent/interaction-state'
import { forkToolResults, rebaseForkedResults } from '../local/tool-results'
import type {
  AppSettings,
  AuditLogEntry,
  ChatMessage,
  HostAccount,
  HostAddress,
  HostFolder,
  HostRecord,
  JumpChain,
  MessagePart,
  PortForwardPersistedRule,
  ProjectRecord,
  ResourceScope,
  SubAgentMessage,
  SubAgentRun,
  SubAgentStep,
  ThreadProjectScopeState,
  ThreadRecord
} from '@shared/types'
import type {
  AuditLogListQuery,
  CreateHostInput,
  CreateProjectInput,
  HostAssetsEncryptedImportResult,
  UpdateThreadPatch
} from '@shared/ipc'
import type { ExecState } from '../shell/types'
import { DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { normalizeLanguage } from '@shared/i18n'
import { resolveModelContextWindow } from '@shared/context-window'
import { makeUniqueEntityName, normalizeEntityNameKey } from '@shared/entity-names'
import {
  assertValidFolderParent,
  getHostNotesValidationError,
  normalizeAuthMethod,
  normalizeHostDefaultConnectionMode,
  normalizeHostNotes
} from '@shared/host-utils'
import { compareHostAliases } from '@shared/host-sort'
import { modelChangesForEdit, recordModelChange } from '@shared/model-selection'
import { normalizeReasoningEffort } from '@shared/reasoning-effort'
import {
  normalizeProjectCustomCommands,
  normalizeProjectPrompt
} from '@shared/records'
import {
  getProjectScopeChanges,
  mergeResourceScopes,
  resourceScopesEqual
} from '@shared/resource-scope'
import { SCHEMA_SQL } from './schema'
import { DbFieldCipher, resolveDatabaseEncryptionKey } from './db-crypto'
import type { HostAssetsExportPayload } from '../local/host-assets-export'
import {
  getResourceSessionsRoot,
  getSessionArtifactsDir,
  getSessionResourceDir
} from '../local/resource-library'

export const MESSAGE_COMPRESSION_THRESHOLD_BYTES = 4096
export const AUDIT_OUTPUT_EXTERNALIZE_THRESHOLD_BYTES = 64 * 1024
const LEGACY_ASSET_MIGRATION_KEY = 'legacy_asset_migration_v1'
const DATA_ENCRYPTION_VERSION = 1
const ENCRYPTED_STRING_COLUMNS: ReadonlyArray<{
  table: string
  idColumn: string
  columns: readonly string[]
}> = [
  { table: 'host_folders', idColumn: 'id', columns: ['name'] },
  {
    table: 'hosts',
    idColumn: 'id',
    columns: [
      'alias',
      'hostname',
      'username',
      'accounts_json',
      'addresses_json',
      'jump_chains_json'
    ]
  },
  {
    table: 'projects',
    idColumn: 'id',
    columns: [
      'name',
      'prompt',
      'custom_commands_json',
      'local_dirs_json',
      'local_files_json',
      'host_ids_json',
      'host_account_scope_json'
    ]
  },
  {
    table: 'threads',
    idColumn: 'id',
    columns: [
      'title',
      'local_dirs_json',
      'local_files_json',
      'host_ids_json',
      'host_account_scope_json'
    ]
  },
  { table: 'thread_project_scopes', idColumn: 'thread_id', columns: ['project_name'] },
  {
    table: 'subagent_runs',
    idColumn: 'id',
    columns: [
      'title',
      'role',
      'host_alias',
      'model_label',
      'steps_json',
      'result_summary',
      'messages_json'
    ]
  },
  {
    table: 'audit_logs',
    idColumn: 'id',
    columns: ['host_alias', 'command', 'summary', 'output_preview']
  },
  {
    table: 'exec_sessions',
    idColumn: 'session_id',
    columns: ['host_alias', 'command', 'cwd', 'transcript']
  },
  {
    table: 'port_forwards',
    idColumn: 'id',
    columns: ['name', 'host_alias', 'bind_address', 'target_host']
  },
  { table: 'messages', idColumn: 'id', columns: ['parts_json'] },
  {
    table: 'message_model_history',
    idColumn: 'message_id',
    columns: ['messages_json']
  },
  { table: 'context_summaries', idColumn: 'thread_id', columns: ['summary_text'] },
  { table: 'app_settings', idColumn: 'key', columns: ['value_json'] }
]
const ENCRYPTED_BLOB_COLUMNS: ReadonlyArray<{
  table: string
  idColumn: string
  columns: readonly string[]
}> = [
  { table: 'hosts', idColumn: 'id', columns: ['notes_gzip'] },
  { table: 'messages', idColumn: 'id', columns: ['parts_blob'] },
  {
    table: 'message_model_history',
    idColumn: 'message_id',
    columns: ['messages_blob']
  },
  { table: 'audit_logs', idColumn: 'id', columns: ['output_gzip'] }
]
function encryptExistingLegacyColumns(db: DatabaseSync, cipher: DbFieldCipher): void {
  const tableColumns = new Map<string, Set<string>>()
  const tables = new Set<string>([
    ...ENCRYPTED_STRING_COLUMNS.map((spec) => spec.table),
    ...ENCRYPTED_BLOB_COLUMNS.map((spec) => spec.table)
  ])
  for (const table of tables) {
    const exists = db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(table)
    if (!exists) continue
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>
    tableColumns.set(table, new Set(columns.map((column) => String(column.name ?? ''))))
  }

  const encryptTable = (
    table: string,
    idColumn: string,
    wantedColumns: readonly string[],
    kind: 'string' | 'blob'
  ): void => {
    const existing = tableColumns.get(table)
    if (!existing || !existing.has(idColumn)) return
    const columns = wantedColumns.filter((column) => existing.has(column))
    if (columns.length === 0) return
    const rows = db
      .prepare(`SELECT ${idColumn} AS row_id, ${columns.join(', ')} FROM ${table}`)
      .all() as Array<Record<string, unknown>>
    if (rows.length === 0) return
    const updates = columns.map((column) =>
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${idColumn} = ?`)
    )
    for (const row of rows) {
      const rowId = row.row_id as string
      columns.forEach((column, index) => {
        const value = row[column]
        const context = `${table}.${column}`
        if (kind === 'string') {
          if (typeof value !== 'string' || value.length === 0) return
          if (cipher.isEncryptedString(value)) return
          updates[index]!.run(cipher.encryptString(value, context), rowId)
          return
        }
        if (!(value instanceof Uint8Array) || value.byteLength === 0) return
        if (cipher.isEncryptedBuffer(value)) return
        updates[index]!.run(cipher.encryptBuffer(value, context), rowId)
      })
    }
  }

  for (const spec of ENCRYPTED_STRING_COLUMNS) {
    encryptTable(spec.table, spec.idColumn, spec.columns, 'string')
  }
  for (const spec of ENCRYPTED_BLOB_COLUMNS) {
    encryptTable(spec.table, spec.idColumn, spec.columns, 'blob')
  }
}

function encryptLegacyPlaintextDatabase(dbPath: string): void {
  if (!dbPath || !existsSync(dbPath)) return
  const db = new DatabaseSync(dbPath)
  try {
    const versionRow = db.prepare('PRAGMA user_version').get() as
      | { user_version?: number | bigint }
      | undefined
    if (Number(versionRow?.user_version ?? 0) >= DATA_ENCRYPTION_VERSION) return
    const cipher = new DbFieldCipher(resolveDatabaseEncryptionKey(dbPath))
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA secure_delete = ON')
    db.exec('BEGIN IMMEDIATE')
    try {
      encryptExistingLegacyColumns(db, cipher)
      db.exec(`PRAGMA user_version = ${DATA_ENCRYPTION_VERSION}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    try {
      db.exec('VACUUM')
    } catch {
      // VACUUM is best-effort; every sensitive field is already rewritten.
    }
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // WAL checkpoint is best-effort.
    }
  } finally {
    db.close()
  }
}

export interface GGTermDatabaseOptions {
  encryptionKey?: Uint8Array
}

export interface LegacyAssetMigrationResult {
  skipped: boolean
  reason?: string
  folders: number
  hosts: number
  projects: number
}

export interface ContextSummarySnapshot {
  prefixHash: string
  summaryText: string
  compactedMessageCount: number
  estimatedTokens: number
  updatedAt: number
}

export interface ExecSessionSnapshotRecord {
  sessionId: string
  threadId?: string | null
  kind: 'local' | 'remote'
  hostId: string
  hostAlias: string
  command: string
  cwd?: string
  tty: boolean
  backgroundTask?: boolean
  state?: ExecState
  label?: string
  running: boolean
  exitCode: number | null
  transcript: string
  createdAt: number
  lastActivityAt: number
}

const THREAD_SELECT = `SELECT rowid, id, title, project_id, local_dirs_json, local_files_json, host_ids_json,
  host_account_scope_json, model_id, reasoning_effort, model_changes_json, is_pinned, is_unread, is_archived,
  archived_at, archive_reason, deleted_at, storage_bytes, last_accessed_at, created_at, updated_at FROM threads`
const THREAD_ID_BATCH_SIZE = 500
const MESSAGE_SELECT = 'SELECT id, thread_id, role, parts_json, parts_codec, parts_blob, created_at, completed_at, is_streaming, status'

export class GGTermDatabase {
  private readonly db: DatabaseSync
  private readonly cipher: DbFieldCipher

  constructor(private readonly dbPath: string, options?: GGTermDatabaseOptions) {
    this.cipher = new DbFieldCipher(
      resolveDatabaseEncryptionKey(dbPath, options?.encryptionKey)
    )
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.db.exec(SCHEMA_SQL)
    const forwardColumns = this.db.prepare('PRAGMA table_info(port_forwards)').all()
    if (!forwardColumns.some(column => column.name === 'hop_targets_json')) {
      this.db.exec('ALTER TABLE port_forwards ADD COLUMN hop_targets_json TEXT')
    }
    const hostColumns = this.db.prepare('PRAGMA table_info(hosts)').all() as Array<{
      name?: string
    }>
    if (!hostColumns.some((column) => column.name === 'notes_gzip')) {
      this.db.exec('ALTER TABLE hosts ADD COLUMN notes_gzip BLOB')
    }
    if (!hostColumns.some((column) => column.name === 'default_connection_mode')) {
      this.db.exec('ALTER TABLE hosts ADD COLUMN default_connection_mode TEXT')
    }
    const projectColumns = this.db.prepare('PRAGMA table_info(projects)').all() as Array<{
      name?: string
    }>
    if (!projectColumns.some((column) => column.name === 'custom_commands_json')) {
      this.db.exec(
        "ALTER TABLE projects ADD COLUMN custom_commands_json TEXT NOT NULL DEFAULT '[]'"
      )
    }
    const execSessionColumns = this.db
      .prepare('PRAGMA table_info(exec_sessions)')
      .all() as Array<{ name?: string }>
    if (!execSessionColumns.some((column) => column.name === 'background_task')) {
      this.db.exec(
        'ALTER TABLE exec_sessions ADD COLUMN background_task INTEGER NOT NULL DEFAULT 0'
      )
    }
    if (!execSessionColumns.some((column) => column.name === 'state')) {
      this.db.exec(
        "ALTER TABLE exec_sessions ADD COLUMN state TEXT NOT NULL DEFAULT 'unknown'"
      )
    }
    if (!execSessionColumns.some((column) => column.name === 'label')) {
      this.db.exec('ALTER TABLE exec_sessions ADD COLUMN label TEXT')
    }
    const runColumns = this.db.prepare('PRAGMA table_info(subagent_runs)').all()
    for (const [column, type] of Object.entries({
      parent_message_id: 'TEXT', approval_policy: 'TEXT', allow_local_execution: 'INTEGER'
    })) {
      if (!runColumns.some(row => row.name === column)) {
        this.db.exec(`ALTER TABLE subagent_runs ADD COLUMN ${column} ${type}`)
      }
    }
    this.encryptStoredDataIfNeeded()
  }

  close(): void {
    this.db.close()
  }

  private encString(table: string, column: string, value: string): string {
    return this.cipher.encryptString(value, `${table}.${column}`)
  }

  private decString(table: string, column: string, value: string): string {
    return this.cipher.decryptString(value, `${table}.${column}`)
  }

  private encBlob(table: string, column: string, value: Uint8Array): Buffer {
    return this.cipher.encryptBuffer(value, `${table}.${column}`)
  }

  private decBlob(table: string, column: string, value: Uint8Array): Buffer {
    return this.cipher.decryptBuffer(value, `${table}.${column}`)
  }

  private encryptStoredDataIfNeeded(): void {
    const versionRow = this.db.prepare('PRAGMA user_version').get() as
      | { user_version?: number | bigint }
      | undefined
    if (Number(versionRow?.user_version ?? 0) >= DATA_ENCRYPTION_VERSION) return

    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const spec of ENCRYPTED_STRING_COLUMNS) {
        this.encryptTableStrings(spec.table, spec.idColumn, spec.columns)
      }
      for (const spec of ENCRYPTED_BLOB_COLUMNS) {
        this.encryptTableBlobs(spec.table, spec.idColumn, spec.columns)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    this.encryptExternalAuditFiles()
    try {
      this.db.exec('VACUUM')
    } catch {
      // VACUUM is best-effort; every sensitive field is already rewritten.
    }
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // WAL checkpoint is best-effort.
    }
    this.db.exec(`PRAGMA user_version = ${DATA_ENCRYPTION_VERSION}`)
  }

  private encryptTableStrings(
    table: string,
    idColumn: string,
    columns: readonly string[]
  ): boolean {
    const rows = this.db
      .prepare(`SELECT ${idColumn} AS row_id, ${columns.join(', ')} FROM ${table}`)
      .all() as Array<Record<string, unknown>>
    if (rows.length === 0) return false
    const updates = columns.map((column) =>
      this.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${idColumn} = ?`)
    )
    let changed = false
    for (const row of rows) {
      const rowId = row.row_id as string
      columns.forEach((column, index) => {
        const value = row[column]
        if (typeof value !== 'string' || value.length === 0) return
        if (this.cipher.isEncryptedString(value)) return
        updates[index]!.run(this.encString(table, column, value), rowId)
        changed = true
      })
    }
    return changed
  }

  private encryptTableBlobs(
    table: string,
    idColumn: string,
    columns: readonly string[]
  ): boolean {
    const rows = this.db
      .prepare(`SELECT ${idColumn} AS row_id, ${columns.join(', ')} FROM ${table}`)
      .all() as Array<Record<string, unknown>>
    if (rows.length === 0) return false
    const updates = columns.map((column) =>
      this.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${idColumn} = ?`)
    )
    let changed = false
    for (const row of rows) {
      const rowId = row.row_id as string
      columns.forEach((column, index) => {
        const value = row[column]
        if (!(value instanceof Uint8Array) || value.byteLength === 0) return
        if (this.cipher.isEncryptedBuffer(value)) return
        updates[index]!.run(this.encBlob(table, column, value), rowId)
        changed = true
      })
    }
    return changed
  }

  private encryptExternalAuditFiles(): void {
    const candidates = new Set<string>()
    const rows = this.db
      .prepare(
        `SELECT thread_id, output_path FROM audit_logs
         WHERE output_path IS NOT NULL AND output_path <> '' AND thread_id IS NOT NULL`
      )
      .all() as Array<{ thread_id?: string; output_path?: string }>
    for (const row of rows) {
      if (!row.thread_id || !row.output_path) continue
      try {
        candidates.add(join(getSessionResourceDir(row.thread_id), row.output_path))
      } catch {
        // Ignore unreachable session directories while scanning legacy artifacts.
      }
    }
    try {
      const sessionsRoot = getResourceSessionsRoot()
      for (const sessionEntry of readdirSync(sessionsRoot, { withFileTypes: true })) {
        if (!sessionEntry.isDirectory()) continue
        const auditDir = join(sessionsRoot, sessionEntry.name, 'artifacts', 'audit')
        if (!existsSync(auditDir)) continue
        for (const fileEntry of readdirSync(auditDir, { withFileTypes: true })) {
          if (fileEntry.isFile() && fileEntry.name.endsWith('.gz')) {
            candidates.add(join(auditDir, fileEntry.name))
          }
        }
      }
    } catch {
      // Orphan scan is best-effort; DB-referenced audit files are still handled.
    }
    for (const filePath of candidates) {
      try {
        if (!existsSync(filePath)) continue
        const raw = readFileSync(filePath)
        if (this.cipher.isEncryptedBuffer(raw)) continue
        writeFileSync(
          filePath,
          this.cipher.encryptBuffer(raw, 'audit_logs.output_file')
        )
      } catch {
        // Leave unreadable legacy artifacts untouched; they are still gated by DB metadata.
      }
    }
  }

  migrateLegacyAssetsIfNeeded(legacyDbPath: string): LegacyAssetMigrationResult {
    const empty = { skipped: true, folders: 0, hosts: 0, projects: 0 }
    if (this.getSecret(LEGACY_ASSET_MIGRATION_KEY)) {
      try {
        encryptLegacyPlaintextDatabase(legacyDbPath)
      } catch {
        // Legacy cleanup is best-effort; assets are already stored in the current database.
      }
      return { ...empty, reason: 'already-migrated' }
    }
    if (!legacyDbPath || !existsSync(legacyDbPath)) {
      return { ...empty, reason: 'legacy-db-missing' }
    }

    let legacy: DatabaseSync | null = null
    try {
      legacy = new DatabaseSync(legacyDbPath, { readOnly: true })
      const legacyVersion = legacy.prepare('PRAGMA user_version').get() as
        | { user_version?: number | bigint }
        | undefined
      const legacyCipher =
        Number(legacyVersion?.user_version ?? 0) >= DATA_ENCRYPTION_VERSION
          ? new DbFieldCipher(resolveDatabaseEncryptionKey(legacyDbPath))
          : null
      const legacyText = (table: string, column: string, value: unknown): string => {
        const text = String(value ?? '')
        return legacyCipher ? legacyCipher.decryptString(text, `${table}.${column}`) : text
      }
      const hasTable = (name: string): boolean =>
        Boolean(
          legacy!
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1"
            )
            .get(name)
        )
      if (!hasTable('hosts')) {
        return { ...empty, reason: 'legacy-hosts-missing' }
      }
      const columnsOf = (table: string): Set<string> => {
        const rows = legacy!
          .prepare(`PRAGMA table_info(${table})`)
          .all() as Array<{ name?: string }>
        return new Set(rows.map((row) => String(row.name ?? '')))
      }
      const col = (columns: Set<string>, name: string, fallback: string): string =>
        columns.has(name) ? name : fallback
      const arrayJson = (value: unknown): string => {
        try {
          const parsed = JSON.parse(String(value ?? ''))
          return Array.isArray(parsed) ? JSON.stringify(parsed) : '[]'
        } catch {
          return '[]'
        }
      }
      const objectJson = (value: unknown): string => {
        try {
          const parsed = JSON.parse(String(value ?? ''))
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? JSON.stringify(parsed)
            : '{}'
        } catch {
          return '{}'
        }
      }
      const numberOr = (value: unknown, fallback: number): number => {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? parsed : fallback
      }

      const folderRows = hasTable('host_folders')
        ? (() => {
            const columns = columnsOf('host_folders')
            return legacy!
              .prepare(
                `SELECT
                   ${col(columns, 'id', 'NULL')} AS id,
                   ${col(columns, 'name', translate("'未分组'"))} AS name,
                   ${col(columns, 'parent_id', 'NULL')} AS parent_id,
                   ${col(columns, 'created_at', '0')} AS created_at,
                   ${col(columns, 'updated_at', '0')} AS updated_at
                 FROM host_folders`
              )
              .all() as Array<Record<string, unknown>>
          })()
        : []

      const hostColumns = columnsOf('hosts')
      const hostRows = legacy
        .prepare(
          `SELECT
             ${col(hostColumns, 'id', 'NULL')} AS id,
             ${col(hostColumns, 'alias', translate("'未命名主机'"))} AS alias,
             ${col(hostColumns, 'hostname', "''")} AS hostname,
             ${col(hostColumns, 'port', '22')} AS port,
             ${col(hostColumns, 'username', "'root'")} AS username,
             ${col(hostColumns, 'folder_id', 'NULL')} AS folder_id,
             ${col(hostColumns, 'auth_method', "'password'")} AS auth_method,
             ${col(hostColumns, 'accounts_json', "'[]'")} AS accounts_json,
             ${col(hostColumns, 'addresses_json', "'[]'")} AS addresses_json,
             ${col(hostColumns, 'jump_chains_json', "'[]'")} AS jump_chains_json,
             ${col(hostColumns, 'default_connection_mode', 'NULL')} AS default_connection_mode,
             ${col(hostColumns, 'is_pinned', '0')} AS is_pinned,
             ${col(hostColumns, 'last_used_at', '0')} AS last_used_at,
             ${col(hostColumns, 'created_at', '0')} AS created_at,
             ${col(hostColumns, 'updated_at', '0')} AS updated_at
           FROM hosts`
        )
        .all() as Array<Record<string, unknown>>

      const projectRows = hasTable('projects')
        ? (() => {
            const columns = columnsOf('projects')
            return legacy!
              .prepare(
                `SELECT
                   ${col(columns, 'id', 'NULL')} AS id,
                   ${col(columns, 'name', translate("'未命名项目'"))} AS name,
                   ${col(columns, 'prompt', "''")} AS prompt,
                   ${col(columns, 'custom_commands_json', "'[]'")} AS custom_commands_json,
                   ${col(columns, 'local_dirs_json', "'[]'")} AS local_dirs_json,
                   ${col(columns, 'local_files_json', "'[]'")} AS local_files_json,
                   ${col(columns, 'host_ids_json', "'[]'")} AS host_ids_json,
                   ${col(columns, 'host_account_scope_json', "'{}'")} AS host_account_scope_json,
                   ${col(columns, 'is_pinned', '0')} AS is_pinned,
                   ${col(columns, 'is_archived', '0')} AS is_archived,
                   ${col(columns, 'created_at', '0')} AS created_at,
                   ${col(columns, 'updated_at', '0')} AS updated_at
                 FROM projects`
              )
              .all() as Array<Record<string, unknown>>
          })()
        : []

      let folders = 0
      let hosts = 0
      let projects = 0
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec('PRAGMA defer_foreign_keys = ON')
        const insertFolder = this.db.prepare(
          `INSERT OR IGNORE INTO host_folders (id, name, parent_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        for (const row of folderRows) {
          const id = row.id ? String(row.id) : ''
          if (!id) continue
          const result = insertFolder.run(
            id,
            this.encString(
              'host_folders',
              'name',
              legacyText('host_folders', 'name', row.name ?? translate("未分组"))
            ),
            row.parent_id ? String(row.parent_id) : null,
            numberOr(row.created_at, Date.now()),
            numberOr(row.updated_at, numberOr(row.created_at, Date.now()))
          )
          if (Number(result.changes) > 0) folders += 1
        }

        const validFolderIds = new Set(this.listFolders().map((folder) => folder.id))
        const insertHost = this.db.prepare(
          `INSERT OR IGNORE INTO hosts (
             id, alias, hostname, port, username, folder_id, auth_method,
             accounts_json, addresses_json, jump_chains_json, default_connection_mode, is_pinned,
             last_used_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const row of hostRows) {
          const id = row.id ? String(row.id) : ''
          if (!id) continue
          const folderId = row.folder_id ? String(row.folder_id) : null
          const createdAt = numberOr(row.created_at, Date.now())
          const updatedAt = numberOr(row.updated_at, createdAt)
          const result = insertHost.run(
            id,
            this.encString(
              'hosts',
              'alias',
              legacyText('hosts', 'alias', row.alias ?? translate("未命名主机"))
            ),
            this.encString(
              'hosts',
              'hostname',
              legacyText('hosts', 'hostname', row.hostname ?? '')
            ),
            numberOr(row.port, 22),
            this.encString(
              'hosts',
              'username',
              legacyText('hosts', 'username', row.username ?? 'root')
            ),
            folderId && validFolderIds.has(folderId) ? folderId : null,
            normalizeAuthMethod(row.auth_method),
            this.encString(
              'hosts',
              'accounts_json',
              arrayJson(legacyText('hosts', 'accounts_json', row.accounts_json))
            ),
            this.encString(
              'hosts',
              'addresses_json',
              arrayJson(legacyText('hosts', 'addresses_json', row.addresses_json))
            ),
            this.encString(
              'hosts',
              'jump_chains_json',
              arrayJson(legacyText('hosts', 'jump_chains_json', row.jump_chains_json))
            ),
            normalizeHostDefaultConnectionMode(row.default_connection_mode) ?? null,
            Number(row.is_pinned ?? 0) ? 1 : 0,
            numberOr(row.last_used_at, updatedAt),
            createdAt,
            updatedAt
          )
          if (Number(result.changes) > 0) hosts += 1
        }

        const insertProject = this.db.prepare(
          `INSERT OR IGNORE INTO projects (
             id, name, prompt, custom_commands_json, local_dirs_json, local_files_json, host_ids_json,
             host_account_scope_json, is_pinned, is_archived, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const row of projectRows) {
          const id = row.id ? String(row.id) : ''
          if (!id) continue
          const createdAt = numberOr(row.created_at, Date.now())
          const result = insertProject.run(
            id,
            this.encString(
              'projects',
              'name',
              legacyText('projects', 'name', row.name ?? translate("未命名项目"))
            ),
            this.encString(
              'projects',
              'prompt',
              legacyText('projects', 'prompt', row.prompt ?? '')
            ),
            this.encString(
              'projects',
              'custom_commands_json',
              arrayJson(
                legacyText(
                  'projects',
                  'custom_commands_json',
                  row.custom_commands_json ?? '[]'
                )
              )
            ),
            this.encString(
              'projects',
              'local_dirs_json',
              arrayJson(legacyText('projects', 'local_dirs_json', row.local_dirs_json))
            ),
            this.encString(
              'projects',
              'local_files_json',
              arrayJson(legacyText('projects', 'local_files_json', row.local_files_json))
            ),
            this.encString(
              'projects',
              'host_ids_json',
              arrayJson(legacyText('projects', 'host_ids_json', row.host_ids_json))
            ),
            this.encString(
              'projects',
              'host_account_scope_json',
              objectJson(
                legacyText(
                  'projects',
                  'host_account_scope_json',
                  row.host_account_scope_json
                )
              )
            ),
            Number(row.is_pinned ?? 0) ? 1 : 0,
            Number(row.is_archived ?? 0) ? 1 : 0,
            createdAt,
            numberOr(row.updated_at, createdAt)
          )
          if (Number(result.changes) > 0) projects += 1
        }
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }

      this.saveSecret(
        LEGACY_ASSET_MIGRATION_KEY,
        JSON.stringify({
          migratedAt: Date.now(),
          sourcePath: legacyDbPath,
          folders,
          hosts,
          projects
        })
      )
      try {
        legacy.close()
      } catch {
        // Ignore close errors; protection below can retry.
      }
      legacy = null
      try {
        encryptLegacyPlaintextDatabase(legacyDbPath)
      } catch {
        // Retry on the next startup; assets are already stored in the current database.
      }
      return { skipped: false, folders, hosts, projects }
    } catch (error) {
      return {
        ...empty,
        reason: error instanceof Error ? error.message : translate("资产迁移失败")
      }
    } finally {
      try {
        legacy?.close()
      } catch {
        // Ignore close errors.
      }
    }
  }

  importEncryptedHostAssets(
    payload: HostAssetsExportPayload
  ): Extract<HostAssetsEncryptedImportResult, { ok: true }> {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = Date.now()
      const existingFolders = this.listFolders()
      const existingHosts = this.listHosts()
      const folderIdMap = new Map<string, string>()
      const usedFolderNamesByParent = new Map<string | null, Set<string>>()
      for (const existing of existingFolders) {
        const siblings = usedFolderNamesByParent.get(existing.parentId) ?? new Set<string>()
        siblings.add(normalizeEntityNameKey(existing.name))
        usedFolderNamesByParent.set(existing.parentId, siblings)
      }
      const insertFolder = this.db.prepare(
        `INSERT INTO host_folders (id, name, parent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      let importedFolders = 0
      let renamedFolders = 0
      for (const folder of payload.folders) {
        if (!folder || typeof folder.id !== 'string' || !folder.id.trim()) continue
        const oldFolderId = folder.id
        if (folderIdMap.has(oldFolderId)) continue
        const newFolderId = randomUUID()
        const parentNewId =
          typeof folder.parentId === 'string' && folder.parentId
            ? folderIdMap.get(folder.parentId) ?? null
            : null
        const siblings = usedFolderNamesByParent.get(parentNewId) ?? new Set<string>()
        const baseName =
          typeof folder.name === 'string' && folder.name.trim()
            ? folder.name.trim()
            : translate("未命名目录")
        const folderName = makeUniqueEntityName(baseName, (key) => siblings.has(key))
        if (folderName !== baseName) renamedFolders += 1
        const createdAt =
          Number.isFinite(folder.createdAt) && folder.createdAt > 0 ? folder.createdAt : now
        const updatedAt =
          Number.isFinite(folder.updatedAt) && folder.updatedAt > 0
            ? folder.updatedAt
            : createdAt
        insertFolder.run(
          newFolderId,
          this.encString('host_folders', 'name', folderName),
          parentNewId,
          createdAt,
          updatedAt
        )
        siblings.add(normalizeEntityNameKey(folderName))
        usedFolderNamesByParent.set(parentNewId, siblings)
        folderIdMap.set(oldFolderId, newFolderId)
        importedFolders += 1
      }

      const hostIdMap = new Map<string, string>()
      for (const host of payload.hosts) {
        if (!host || typeof host.id !== 'string' || !host.id.trim()) continue
        if (typeof host.hostname !== 'string' || !host.hostname.trim()) continue
        if (hostIdMap.has(host.id)) continue
        hostIdMap.set(host.id, randomUUID())
      }

      const usedHostNameKeys = new Set(
        existingHosts.map((existing) => normalizeEntityNameKey(existing.alias))
      )
      const accountIdMapsByHost = new Map<string, Map<string, string>>()
      let importedHosts = 0
      let importedCredentialHosts = 0
      let renamedHosts = 0

      for (const host of payload.hosts) {
        if (!host || typeof host.id !== 'string') continue
        const newHostId = hostIdMap.get(host.id)
        if (!newHostId) continue
        const hostname = typeof host.hostname === 'string' ? host.hostname.trim() : ''
        if (!hostname) continue
        const folderId =
          typeof host.folderId === 'string' && host.folderId
            ? folderIdMap.get(host.folderId) ?? null
            : null
        const username =
          typeof host.username === 'string' && host.username.trim()
            ? host.username.trim()
            : 'root'
        const authMethod = normalizeAuthMethod(host.authMethod)
        const port =
          typeof host.port === 'number' &&
          Number.isInteger(host.port) &&
          host.port >= 1 &&
          host.port <= 65535
            ? host.port
            : 22

        const sourceAccounts: HostAccount[] =
          Array.isArray(host.accounts) && host.accounts.length > 0
            ? host.accounts
            : [
                {
                  id: `${host.id}:default-account`,
                  username,
                  authMethod,
                  isDefault: true
                }
              ]
        const defaultAccountIndex = Math.max(
          0,
          sourceAccounts.findIndex((account) => account.isDefault)
        )
        const accountIdMap = new Map<string, string>()
        const accounts: HostAccount[] = sourceAccounts.map((account, index) => {
          const newAccountId = randomUUID()
          if (account && typeof account.id === 'string' && account.id) {
            accountIdMap.set(account.id, newAccountId)
          }
          const accountUsername =
            account && typeof account.username === 'string' && account.username.trim()
              ? account.username.trim()
              : username
          const accountAuthMethod = normalizeAuthMethod(account?.authMethod ?? authMethod)
          const label =
            account && typeof account.label === 'string' && account.label.trim()
              ? account.label.trim()
              : undefined
          const password =
            account && typeof account.password === 'string' && account.password.length > 0
              ? account.password
              : undefined
          const privateKey =
            account && typeof account.privateKey === 'string' && account.privateKey.length > 0
              ? account.privateKey
              : undefined
          const privateKeyPath =
            account &&
            typeof account.privateKeyPath === 'string' &&
            account.privateKeyPath.trim()
              ? account.privateKeyPath
              : undefined
          return {
            id: newAccountId,
            ...(label ? { label } : {}),
            username: accountUsername,
            authMethod: accountAuthMethod,
            ...(password !== undefined ? { password } : {}),
            ...(privateKey !== undefined ? { privateKey } : {}),
            ...(privateKeyPath ? { privateKeyPath } : {}),
            isDefault: index === defaultAccountIndex
          }
        })
        accountIdMapsByHost.set(host.id, accountIdMap)
        if (
          accounts.some(
            (account) => Boolean(account.password || account.privateKey || account.privateKeyPath)
          )
        ) {
          importedCredentialHosts += 1
        }

        const sourceAddresses: HostAddress[] =
          Array.isArray(host.addresses) && host.addresses.length > 0
            ? host.addresses
            : [{ id: `${host.id}:default-address`, hostname, port, isDefault: true }]
        const defaultAddressIndex = Math.max(
          0,
          sourceAddresses.findIndex((address) => address.isDefault)
        )
        const addressIdMap = new Map<string, string>()
        const addresses: HostAddress[] = sourceAddresses.map((address, index) => {
          const newAddressId = randomUUID()
          if (address && typeof address.id === 'string' && address.id) {
            addressIdMap.set(address.id, newAddressId)
          }
          const addressHostname =
            address && typeof address.hostname === 'string' && address.hostname.trim()
              ? address.hostname.trim()
              : hostname
          const addressPort =
            address &&
            typeof address.port === 'number' &&
            Number.isInteger(address.port) &&
            address.port >= 1 &&
            address.port <= 65535
              ? address.port
              : port
          const label =
            address && typeof address.label === 'string' && address.label.trim()
              ? address.label.trim()
              : undefined
          return {
            id: newAddressId,
            ...(label ? { label } : {}),
            hostname: addressHostname,
            port: addressPort,
            isDefault: index === defaultAddressIndex
          }
        })

        const jumpChains: JumpChain[] = []
        for (const chain of Array.isArray(host.jumpChains) ? host.jumpChains : []) {
          if (!chain || typeof chain !== 'object') continue
          const addressId =
            typeof chain.addressId === 'string' ? addressIdMap.get(chain.addressId) : undefined
          if (!addressId) continue
          const hopHostIds: string[] = []
          for (const oldHopHostId of Array.isArray(chain.hopHostIds) ? chain.hopHostIds : []) {
            const mapped =
              typeof oldHopHostId === 'string' ? hostIdMap.get(oldHopHostId) : undefined
            if (!mapped || mapped === newHostId || hopHostIds.includes(mapped)) continue
            hopHostIds.push(mapped)
          }
          if (hopHostIds.length === 0) continue
          const chainName =
            typeof chain.name === 'string' && chain.name.trim()
              ? chain.name.trim()
              : translate("跳板链 {0}", { 0: jumpChains.length + 1 })
          jumpChains.push({
            id: randomUUID(),
            name: chainName,
            addressId,
            hopHostIds,
            ...(typeof chain.isDefault === 'boolean' ? { isDefault: chain.isDefault } : {})
          })
        }

        const baseAlias =
          typeof host.alias === 'string' && host.alias.trim() ? host.alias.trim() : hostname
        const alias = makeUniqueEntityName(baseAlias, (key) => usedHostNameKeys.has(key))
        if (alias !== baseAlias) renamedHosts += 1
        usedHostNameKeys.add(normalizeEntityNameKey(alias))

        const createdAt =
          Number.isFinite(host.createdAt) && host.createdAt > 0 ? host.createdAt : now
        const updatedAt =
          Number.isFinite(host.updatedAt) && host.updatedAt > 0 ? host.updatedAt : createdAt
        const lastUsedAt =
          Number.isFinite(host.lastUsedAt) && host.lastUsedAt > 0
            ? host.lastUsedAt
            : updatedAt
        const notes = normalizeHostNotes(host.notes ?? '')
        const defaultConnectionMode = normalizeHostDefaultConnectionMode(
          host.defaultConnectionMode
        )
        const record: HostRecord = {
          id: newHostId,
          alias,
          hostname,
          port,
          username,
          folderId,
          ...(notes ? { notes } : {}),
          authMethod,
          accounts,
          addresses,
          ...(jumpChains.length > 0 ? { jumpChains } : {}),
          ...(defaultConnectionMode ? { defaultConnectionMode } : {}),
          isPinned: Boolean(host.isPinned),
          activeSubAgentCount: 0,
          lastUsedAt,
          createdAt,
          updatedAt
        }
        this.insertHost(record)
        importedHosts += 1
      }

      let importedProjects = 0
      for (const project of payload.projects) {
        if (!project || typeof project.id !== 'string' || !project.id.trim()) continue
        const hostIds: string[] = []
        for (const oldHostId of Array.isArray(project.hostIds) ? project.hostIds : []) {
          const mapped = typeof oldHostId === 'string' ? hostIdMap.get(oldHostId) : undefined
          if (!mapped || hostIds.includes(mapped)) continue
          hostIds.push(mapped)
        }
        let hostAccountScope: Record<string, string[]> | undefined
        if (
          project.hostAccountScope &&
          typeof project.hostAccountScope === 'object' &&
          !Array.isArray(project.hostAccountScope)
        ) {
          const scope: Record<string, string[]> = {}
          for (const [oldHostId, oldAccountIds] of Object.entries(project.hostAccountScope)) {
            const mappedHostId = hostIdMap.get(oldHostId)
            const accountMap = accountIdMapsByHost.get(oldHostId)
            if (!mappedHostId || !accountMap || !Array.isArray(oldAccountIds)) continue
            const accountIds: string[] = []
            for (const oldAccountId of oldAccountIds) {
              if (typeof oldAccountId !== 'string') continue
              const mapped = accountMap.get(oldAccountId)
              if (!mapped || accountIds.includes(mapped)) continue
              accountIds.push(mapped)
            }
            if (accountIds.length > 0) scope[mappedHostId] = accountIds
          }
          if (Object.keys(scope).length > 0) hostAccountScope = scope
        }
        const prompt = normalizeProjectPrompt(project.prompt)
        const customCommands = normalizeProjectCustomCommands(project.customCommands)
        const createdAt =
          Number.isFinite(project.createdAt) && project.createdAt > 0 ? project.createdAt : now
        const updatedAt =
          Number.isFinite(project.updatedAt) && project.updatedAt > 0
            ? project.updatedAt
            : createdAt
        const record: ProjectRecord = {
          id: randomUUID(),
          name:
            typeof project.name === 'string' && project.name.trim()
              ? project.name.trim()
              : translate("未命名项目"),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(customCommands ? { customCommands } : {}),
          localDirs: Array.isArray(project.localDirs)
            ? project.localDirs.filter((item): item is string => typeof item === 'string' && item.length > 0)
            : [],
          localFiles: Array.isArray(project.localFiles)
            ? project.localFiles.filter((item): item is string => typeof item === 'string' && item.length > 0)
            : [],
          hostIds,
          ...(hostAccountScope ? { hostAccountScope } : {}),
          isPinned: Boolean(project.isPinned),
          isArchived: Boolean(project.isArchived),
          activeSubAgentCount: 0,
          createdAt,
          updatedAt
        }
        this.insertProject(record)
        importedProjects += 1
      }

      this.db.exec('COMMIT')

      const warnings: string[] = []
      const renamedParts: string[] = []
      if (renamedHosts > 0) renamedParts.push(translate("{0} 台主机", { 0: renamedHosts }))
      if (renamedFolders > 0) renamedParts.push(translate("{0} 个目录", { 0: renamedFolders }))
      if (renamedParts.length > 0) {
        warnings.push(
          translate("导入时发现重名，已自动为 {0}追加编号（如 (1)、(2)）", { 0: renamedParts.join(translate("、")) })
        )
      }
      return {
        ok: true,
        importedHosts,
        importedFolders,
        importedProjects,
        importedCredentialHosts,
        warnings
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, prompt, custom_commands_json, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, is_pinned, is_archived, created_at, updated_at
         FROM projects
         ORDER BY is_pinned DESC, updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map(row => this.decodeProject(row))
  }

  getProject(id: string): ProjectRecord | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
    return row ? this.decodeProject(row) : null
  }

  private decodeProject(row: Record<string, unknown>): ProjectRecord {
    const scope = JSON.parse(
      this.decString('projects', 'host_account_scope_json', String(row.host_account_scope_json || '{}'))
    ) as Record<string, string[]>
    const prompt = normalizeProjectPrompt(
      typeof row.prompt === 'string'
        ? this.decString('projects', 'prompt', row.prompt)
        : undefined
    )
    let customCommands
    try {
      customCommands = normalizeProjectCustomCommands(
        JSON.parse(
          this.decString(
            'projects',
            'custom_commands_json',
            String(row.custom_commands_json || '[]')
          )
        )
      )
    } catch {
      customCommands = undefined
    }
    return {
      id: String(row.id),
      name: this.decString('projects', 'name', String(row.name)),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(customCommands ? { customCommands } : {}),
      localDirs: JSON.parse(
        this.decString('projects', 'local_dirs_json', String(row.local_dirs_json))
      ) as string[],
      localFiles: JSON.parse(
        this.decString('projects', 'local_files_json', String(row.local_files_json || '[]'))
      ) as string[],
      hostIds: JSON.parse(
        this.decString('projects', 'host_ids_json', String(row.host_ids_json))
      ) as string[],
      hostAccountScope: Object.keys(scope).length > 0 ? scope : undefined,
      isPinned: Boolean(row.is_pinned),
      isArchived: Boolean(row.is_archived),
      activeSubAgentCount: 0,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  insertProject(project: ProjectRecord): ProjectRecord {
    const prompt = normalizeProjectPrompt(project.prompt)
    const customCommands = normalizeProjectCustomCommands(project.customCommands)
    this.db
      .prepare(
        `INSERT INTO projects (id, name, prompt, custom_commands_json, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, is_pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        this.encString('projects', 'name', project.name),
        this.encString('projects', 'prompt', prompt ?? ''),
        this.encString(
          'projects',
          'custom_commands_json',
          JSON.stringify(customCommands ?? [])
        ),
        this.encString('projects', 'local_dirs_json', JSON.stringify(project.localDirs)),
        this.encString(
          'projects',
          'local_files_json',
          JSON.stringify(project.localFiles ?? [])
        ),
        this.encString('projects', 'host_ids_json', JSON.stringify(project.hostIds)),
        this.encString(
          'projects',
          'host_account_scope_json',
          JSON.stringify(project.hostAccountScope ?? {})
        ),
        project.isPinned ? 1 : 0,
        project.createdAt,
        project.updatedAt
      )
    const normalized: ProjectRecord = {
      ...project,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(customCommands ? { customCommands } : {})
    }
    if (prompt === undefined) delete normalized.prompt
    if (!customCommands) delete normalized.customCommands
    return normalized
  }

  private writeProject(
    projectId: string,
    patch: Partial<CreateProjectInput>
  ): ProjectRecord | null {
    const existing = this.getProject(projectId)
    if (!existing) return null
    const rawScope =
      patch.hostAccountScope !== undefined ? patch.hostAccountScope : existing.hostAccountScope
    const normalizedScope = rawScope && Object.keys(rawScope).length > 0 ? rawScope : undefined
    const nextPrompt =
      patch.prompt !== undefined ? normalizeProjectPrompt(patch.prompt) : existing.prompt
    const nextCustomCommands =
      patch.customCommands !== undefined
        ? normalizeProjectCustomCommands(patch.customCommands)
        : existing.customCommands
    const updated: ProjectRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      prompt: nextPrompt,
      customCommands: nextCustomCommands,
      localDirs: patch.localDirs !== undefined ? patch.localDirs : existing.localDirs,
      localFiles: patch.localFiles !== undefined ? patch.localFiles : existing.localFiles,
      hostIds: patch.hostIds !== undefined ? patch.hostIds : existing.hostIds,
      hostAccountScope: normalizedScope,
      updatedAt: Date.now()
    }
    if (updated.prompt === undefined) delete updated.prompt
    if (updated.customCommands === undefined) delete updated.customCommands
    this.db
      .prepare(
        `UPDATE projects SET name = ?, prompt = ?, custom_commands_json = ?, local_dirs_json = ?, local_files_json = ?, host_ids_json = ?, host_account_scope_json = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        this.encString('projects', 'name', updated.name),
        this.encString('projects', 'prompt', updated.prompt ?? ''),
        this.encString(
          'projects',
          'custom_commands_json',
          JSON.stringify(updated.customCommands ?? [])
        ),
        this.encString('projects', 'local_dirs_json', JSON.stringify(updated.localDirs)),
        this.encString('projects', 'local_files_json', JSON.stringify(updated.localFiles)),
        this.encString('projects', 'host_ids_json', JSON.stringify(updated.hostIds)),
        this.encString(
          'projects',
          'host_account_scope_json',
          JSON.stringify(updated.hostAccountScope ?? {})
        ),
        updated.updatedAt,
        projectId
      )
    return updated
  }

  updateProject(projectId: string, patch: Partial<CreateProjectInput>): ProjectRecord | null {
    const updated = this.writeProject(projectId, patch)
    if (!updated) return null
    const touchesScope =
      patch.localDirs !== undefined ||
      patch.localFiles !== undefined ||
      patch.hostIds !== undefined ||
      patch.hostAccountScope !== undefined
    if (touchesScope) {
      this.db
        .prepare(
          `UPDATE threads
           SET local_dirs_json = ?, local_files_json = ?, host_ids_json = ?, host_account_scope_json = ?
           WHERE project_id = ?`
        )
        .run(
          this.encString(
            'threads',
            'local_dirs_json',
            JSON.stringify(updated.localDirs)
          ),
          this.encString(
            'threads',
            'local_files_json',
            JSON.stringify(updated.localFiles)
          ),
          this.encString('threads', 'host_ids_json', JSON.stringify(updated.hostIds)),
          this.encString(
            'threads',
            'host_account_scope_json',
            JSON.stringify(updated.hostAccountScope ?? {})
          ),
          projectId
        )
    }
    return updated
  }

  private applyProjectScope(projectId: string, scope: ResourceScope): ProjectRecord | null {
    return this.writeProject(projectId, {
      localDirs: scope.localDirs,
      localFiles: scope.localFiles,
      hostIds: scope.hostIds,
      hostAccountScope: scope.hostAccountScope ?? {}
    })
  }

  moveThreadsToProject(
    threadIds: readonly string[],
    targetProjectId: string | null
  ): { threads: ThreadRecord[]; projects: ProjectRecord[] } | null {
    const ids = new Set(threadIds)
    const projects = this.listProjects()
    if (targetProjectId && !projects.some((project) => project.id === targetProjectId)) {
      return null
    }
    const allThreads = this.listThreads()
    const byId = new Map(allThreads.map((thread) => [thread.id, thread]))
    const selectedThreads = Array.from(ids, (id) => byId.get(id))
      .filter((thread): thread is ThreadRecord => Boolean(thread))
    const moving = selectedThreads.filter((thread) => thread.projectId !== targetProjectId)
    if (moving.length === 0) return { threads: selectedThreads, projects: [] }

    const now = Date.now()
    const changes = getProjectScopeChanges(projects, allThreads, moving, targetProjectId)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const [id, scope] of changes) this.applyProjectScope(id, scope)

      const updateProjectId = this.db.prepare(
        'UPDATE threads SET project_id = ?, updated_at = ? WHERE id = ?'
      )
      for (const thread of moving) {
        updateProjectId.run(targetProjectId, now, thread.id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    return {
      threads: this.listThreads().filter((thread) => ids.has(thread.id)),
      projects: this.listProjects().filter((project) => changes.has(project.id))
    }
  }

  deleteProject(projectId: string): { deleted: boolean; reason?: 'not-found' | 'not-empty' } {
    if (!this.listProjects().some((project) => project.id === projectId)) {
      return { deleted: false, reason: 'not-found' }
    }
    if (this.db.prepare('SELECT 1 FROM threads WHERE project_id = ? LIMIT 1').get(projectId)) {
      return { deleted: false, reason: 'not-empty' }
    }
    const res = this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
    return Number(res.changes) > 0
      ? { deleted: true }
      : { deleted: false, reason: 'not-found' }
  }

  // Agent retries may have a new call ID. Set the requested value atomically
  // and leave the timestamp alone when an earlier attempt already applied it.
  setAssetPinned(kind: 'host' | 'project', id: string, pinned: boolean): void {
    const table = kind === 'host' ? 'hosts' : 'projects'
    const value = pinned ? 1 : 0
    this.db.prepare(
      `UPDATE ${table} SET is_pinned = ?, updated_at = ? WHERE id = ? AND is_pinned <> ?`
    ).run(value, Date.now(), id, value)
  }

  toggleProjectPin(projectId: string): ProjectRecord | null {
    const now = Date.now()
    this.db
      .prepare(
        'UPDATE projects SET is_pinned = CASE WHEN is_pinned = 1 THEN 0 ELSE 1 END, updated_at = ? WHERE id = ?'
      )
      .run(now, projectId)
    return this.getProject(projectId)
  }

  setProjectArchived(
    projectId: string,
    archived: boolean
  ): { project: ProjectRecord | null; archivedThreadIds: string[] } {
    const now = Date.now()
    const archivedThreadIds: string[] = []
    if (archived) {
      const matching = this.listThreads().filter((t) => t.projectId === projectId && !t.isArchived)
      for (const t of matching) archivedThreadIds.push(t.id)
      this.db
        .prepare('UPDATE projects SET is_archived = 1, is_pinned = 0, updated_at = ? WHERE id = ?')
        .run(now, projectId)
      this.db
        .prepare(
          `UPDATE threads
           SET is_archived = 1,
               is_pinned = 0,
               archived_at = COALESCE(archived_at, ?),
               archive_reason = CASE
                 WHEN archive_reason IS NULL OR archive_reason = '' THEN 'project'
                 ELSE archive_reason
               END
           WHERE project_id = ?`
        )
        .run(now, projectId)
    } else {
      this.db
        .prepare('UPDATE projects SET is_archived = 0, updated_at = ? WHERE id = ?')
        .run(now, projectId)
      this.db
        .prepare(
          `UPDATE threads
           SET is_archived = 0, archived_at = NULL, archive_reason = NULL
           WHERE project_id = ? AND is_archived = 1 AND archive_reason = 'project'`
        )
        .run(projectId)
    }
    return {
      project: this.getProject(projectId),
      archivedThreadIds
    }
  }

  archiveInactiveThreads(cutoff: number): string[] {
    const now = Date.now()
    const rows = this.db
      .prepare(
        'SELECT id FROM threads WHERE is_archived = 0 AND is_pinned = 0 AND updated_at < ?'
      )
      .all(cutoff) as Array<{ id: string }>
    if (rows.length === 0) return []
    this.db
      .prepare(
        `UPDATE threads
         SET is_archived = 1, is_pinned = 0, archived_at = ?, archive_reason = 'auto'
         WHERE is_archived = 0 AND is_pinned = 0 AND updated_at < ?`
      )
      .run(now, cutoff)
    return rows.map((row) => row.id)
  }

  listFolders(): HostFolder[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, parent_id, created_at, updated_at
         FROM host_folders`
      )
      .all() as Array<Record<string, unknown>>

    return rows
      .map((row) => ({
        id: String(row.id),
        name: this.decString('host_folders', 'name', String(row.name)),
        parentId: row.parent_id ? String(row.parent_id) : null,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  insertFolder(folder: HostFolder): HostFolder {
    const name = folder.name.trim()
    if (!name) throw new Error(translate("目录名称不能为空"))
    const nameKey = normalizeEntityNameKey(name)
    const folders = this.listFolders()
    assertValidFolderParent(folders, folder.id, folder.parentId)
    const duplicate = folders.some(
      (existing) =>
        existing.parentId === folder.parentId && normalizeEntityNameKey(existing.name) === nameKey
    )
    if (duplicate) throw new Error(translate("同一父目录下已存在同名目录「{0}」", { 0: name }))
    const normalized = { ...folder, name }
    this.db
      .prepare(
        `INSERT INTO host_folders (id, name, parent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        normalized.id,
        this.encString('host_folders', 'name', normalized.name),
        normalized.parentId,
        normalized.createdAt,
        normalized.updatedAt
      )
    return normalized
  }

  updateFolder(
    folderId: string,
    patch: { name?: string; parentId?: string | null }
  ): HostFolder | null {
    const allFolders = this.listFolders()
    const existing = allFolders.find((folder) => folder.id === folderId)
    if (!existing) return null
    const nextName = patch.name !== undefined ? patch.name.trim() || existing.name : existing.name
    const nextParentId = patch.parentId !== undefined ? patch.parentId : existing.parentId
    if (patch.parentId !== undefined) {
      assertValidFolderParent(allFolders, folderId, nextParentId)
    }
    const nameChanged = normalizeEntityNameKey(nextName) !== normalizeEntityNameKey(existing.name)
    if (nameChanged || nextParentId !== existing.parentId) {
      const nextNameKey = normalizeEntityNameKey(nextName)
      const duplicate = allFolders.some(
        (folder) =>
          folder.id !== folderId &&
          folder.parentId === nextParentId &&
          normalizeEntityNameKey(folder.name) === nextNameKey
      )
      if (duplicate) throw new Error(translate("同一父目录下已存在同名目录「{0}」", { 0: nextName }))
    }
    const updatedAt = Date.now()
    this.db
      .prepare('UPDATE host_folders SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?')
      .run(
        this.encString('host_folders', 'name', nextName),
        nextParentId,
        updatedAt,
        folderId
      )
    return this.listFolders().find((folder) => folder.id === folderId) ?? null
  }

  deleteFolder(folderId: string): boolean {
    const res = this.db.prepare('DELETE FROM host_folders WHERE id = ?').run(folderId)
    return Number(res.changes) > 0
  }

  listHosts(): HostRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, alias, hostname, port, username, folder_id, auth_method, accounts_json, addresses_json, jump_chains_json, default_connection_mode, notes_gzip, is_pinned, last_used_at, created_at, updated_at
         FROM hosts
         ORDER BY last_used_at DESC, updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    const hosts = rows.map((row) => {
      const rawAccounts = JSON.parse(
        this.decString('hosts', 'accounts_json', String(row.accounts_json || '[]'))
      ) as HostAccount[]
      const accounts = rawAccounts.map((acc) => ({
        ...acc,
        authMethod: normalizeAuthMethod(acc.authMethod)
      }))
      const addresses = JSON.parse(
        this.decString('hosts', 'addresses_json', String(row.addresses_json || '[]'))
      ) as HostAddress[]
      const jumpChains = JSON.parse(
        this.decString('hosts', 'jump_chains_json', String(row.jump_chains_json || '[]'))
      ) as JumpChain[]
      const defaultConnectionMode = normalizeHostDefaultConnectionMode(row.default_connection_mode)
      const notes = this.decodeHostNotes(row.notes_gzip)
      return {
        id: String(row.id),
        alias: this.decString('hosts', 'alias', String(row.alias)),
        hostname: this.decString('hosts', 'hostname', String(row.hostname)),
        port: Number(row.port),
        username: this.decString('hosts', 'username', String(row.username)),
        folderId: row.folder_id ? String(row.folder_id) : null,
        ...(notes ? { notes } : {}),
        authMethod: normalizeAuthMethod(row.auth_method),
        accounts: accounts.length > 0 ? accounts : undefined,
        addresses: addresses.length > 0 ? addresses : undefined,
        jumpChains: jumpChains.length > 0 ? jumpChains : undefined,
        ...(defaultConnectionMode ? { defaultConnectionMode } : {}),
        isPinned: Boolean(row.is_pinned),
        activeSubAgentCount: 0,
        lastUsedAt: Number(row.last_used_at || row.updated_at),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
    return hosts.sort(compareHostAliases)
  }

  insertHost(host: HostRecord): HostRecord {
    const notes = normalizeHostNotes(host.notes)
    const notesError = getHostNotesValidationError(notes)
    if (notesError) throw new Error(notesError)
    const alias = host.alias.trim()
    if (!alias) throw new Error(translate("主机名称不能为空"))
    const aliasKey = normalizeEntityNameKey(alias)
    const duplicate = this.listHosts().some(
      (existing) => normalizeEntityNameKey(existing.alias) === aliasKey
    )
    if (duplicate) throw new Error(translate("已存在同名主机「{0}」", { 0: alias }))
    const defaultConnectionMode = normalizeHostDefaultConnectionMode(host.defaultConnectionMode)
    const normalized = { ...host, alias }
    if (defaultConnectionMode) normalized.defaultConnectionMode = defaultConnectionMode
    else delete normalized.defaultConnectionMode
    this.db
      .prepare(
        `INSERT INTO hosts (id, alias, hostname, port, username, folder_id, auth_method, accounts_json, addresses_json, jump_chains_json, default_connection_mode, notes_gzip, is_pinned, last_used_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        normalized.id,
        this.encString('hosts', 'alias', normalized.alias),
        this.encString('hosts', 'hostname', normalized.hostname),
        normalized.port,
        this.encString('hosts', 'username', normalized.username),
        normalized.folderId,
        normalized.authMethod,
        this.encString('hosts', 'accounts_json', JSON.stringify(normalized.accounts ?? [])),
        this.encString('hosts', 'addresses_json', JSON.stringify(normalized.addresses ?? [])),
        this.encString(
          'hosts',
          'jump_chains_json',
          JSON.stringify(normalized.jumpChains ?? [])
        ),
        defaultConnectionMode ?? null,
        this.encodeHostNotes(notes),
        normalized.isPinned ? 1 : 0,
        normalized.lastUsedAt,
        normalized.createdAt,
        normalized.updatedAt
      )
    return normalized
  }

  updateHost(hostId: string, patch: Partial<CreateHostInput>): HostRecord | null {
    const allHosts = this.listHosts()
    const existing = allHosts.find((h) => h.id === hostId)
    if (!existing) return null
    const now = Date.now()
    const nextAlias = patch.alias !== undefined ? patch.alias.trim() : existing.alias
    if (!nextAlias) throw new Error(translate("主机名称不能为空"))
    if (
      patch.alias !== undefined &&
      normalizeEntityNameKey(nextAlias) !== normalizeEntityNameKey(existing.alias)
    ) {
      const nextAliasKey = normalizeEntityNameKey(nextAlias)
      const duplicate = allHosts.some(
        (host) => host.id !== hostId && normalizeEntityNameKey(host.alias) === nextAliasKey
      )
      if (duplicate) throw new Error(translate("已存在同名主机「{0}」", { 0: nextAlias }))
    }
    const nextAccounts = patch.accounts !== undefined ? patch.accounts : existing.accounts
    const nextAddresses = patch.addresses !== undefined ? patch.addresses : existing.addresses
    const nextJumpChains = patch.jumpChains !== undefined ? patch.jumpChains : existing.jumpChains
    const nextDefaultConnectionMode =
      patch.defaultConnectionMode !== undefined
        ? normalizeHostDefaultConnectionMode(patch.defaultConnectionMode)
        : normalizeHostDefaultConnectionMode(existing.defaultConnectionMode)
    const nextFolderId = patch.folderId !== undefined ? patch.folderId : existing.folderId
    const nextNotes =
      patch.notes !== undefined ? normalizeHostNotes(patch.notes) : existing.notes ?? ''
    this.db
      .prepare(
        `UPDATE hosts
         SET alias = ?, hostname = ?, port = ?, username = ?, folder_id = ?, auth_method = ?, accounts_json = ?, addresses_json = ?, jump_chains_json = ?, default_connection_mode = ?, notes_gzip = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        this.encString('hosts', 'alias', nextAlias),
        this.encString(
          'hosts',
          'hostname',
          patch.hostname !== undefined ? patch.hostname : existing.hostname
        ),
        patch.port !== undefined ? patch.port : existing.port,
        this.encString(
          'hosts',
          'username',
          patch.username !== undefined ? patch.username : existing.username
        ),
        nextFolderId,
        patch.authMethod !== undefined ? patch.authMethod : existing.authMethod,
        this.encString('hosts', 'accounts_json', JSON.stringify(nextAccounts ?? [])),
        this.encString('hosts', 'addresses_json', JSON.stringify(nextAddresses ?? [])),
        this.encString(
          'hosts',
          'jump_chains_json',
          JSON.stringify(nextJumpChains ?? [])
        ),
        nextDefaultConnectionMode ?? null,
        this.encodeHostNotes(nextNotes),
        now,
        hostId
      )
    return this.listHosts().find((h) => h.id === hostId) ?? null
  }

  private decodeHostNotes(value: unknown): string {
    if (!(value instanceof Uint8Array) || value.byteLength === 0) return ''
    try {
      const decrypted = this.decBlob('hosts', 'notes_gzip', value)
      return normalizeHostNotes(gunzipSync(decrypted).toString('utf8'))
    } catch {
      return ''
    }
  }

  private encodeHostNotes(value: string | null | undefined): Buffer | null {
    const notes = normalizeHostNotes(value)
    const notesError = getHostNotesValidationError(notes)
    if (notesError) throw new Error(notesError)
    return notes
      ? this.encBlob('hosts', 'notes_gzip', gzipSync(Buffer.from(notes, 'utf8')))
      : null
  }

  deleteHost(hostId: string): boolean {
    const res = this.db.prepare('DELETE FROM hosts WHERE id = ?').run(hostId)
    return Number(res.changes) > 0
  }

  toggleHostPin(hostId: string): HostRecord | null {
    const now = Date.now()
    this.db
      .prepare('UPDATE hosts SET is_pinned = CASE WHEN is_pinned = 1 THEN 0 ELSE 1 END, updated_at = ? WHERE id = ?')
      .run(now, hostId)
    return this.listHosts().find((h) => h.id === hostId) ?? null
  }

  touchHost(hostId: string): HostRecord | null {
    const now = Date.now()
    this.db.prepare('UPDATE hosts SET last_used_at = ?, updated_at = ? WHERE id = ?').run(now, now, hostId)
    return this.listHosts().find((h) => h.id === hostId) ?? null
  }

  moveHostFolder(hostId: string, folderId: string | null): HostRecord | null {
    const now = Date.now()
    this.db
      .prepare('UPDATE hosts SET folder_id = ?, updated_at = ? WHERE id = ?')
      .run(folderId, now, hostId)
    return this.listHosts().find((h) => h.id === hostId) ?? null
  }

  moveHostsToFolder(
    hostIds: readonly string[],
    targetFolderId: string | null
  ): { hosts: HostRecord[]; folders: HostFolder[] } | null {
    const ids = new Set(hostIds)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (
        targetFolderId !== null &&
        !this.listFolders().some((folder) => folder.id === targetFolderId)
      ) {
        this.db.exec('ROLLBACK')
        return null
      }

      const allHosts = this.listHosts()
      const byId = new Map(allHosts.map((host) => [host.id, host]))
      const selectedHosts = Array.from(ids, (id) => byId.get(id))
        .filter((host): host is HostRecord => Boolean(host))
      const moving = selectedHosts.filter((host) => host.folderId !== targetFolderId)
      if (moving.length > 0) {
        const now = Date.now()
        const updateFolderId = this.db.prepare(
          'UPDATE hosts SET folder_id = ?, updated_at = ? WHERE id = ?'
        )
        for (const host of moving) {
          updateFolderId.run(targetFolderId, now, host.id)
        }
      }
      this.db.exec('COMMIT')

      return {
        hosts: this.listHosts().filter((host) => ids.has(host.id)),
        folders: []
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listThreads(): ThreadRecord[] {
    const rows = this.db.prepare(`${THREAD_SELECT} ORDER BY is_pinned DESC, updated_at DESC, rowid`).all()
    return rows.map(row => this.decodeThread(row))
  }

  listThreadsByIds(ids: readonly string[]): ThreadRecord[] {
    const unique = [...new Set(ids)]
    const rows: Record<string, unknown>[] = []
    for (let start = 0; start < unique.length; start += THREAD_ID_BATCH_SIZE) {
      const batch = unique.slice(start, start + THREAD_ID_BATCH_SIZE)
      const placeholders = batch.map(() => '?').join(',')
      rows.push(...this.db.prepare(`${THREAD_SELECT} WHERE id IN (${placeholders})`).all(...batch))
    }
    // Reproduce listThreads' insertion-order tie break across parameter batches.
    rows.sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) ||
      Number(b.updated_at) - Number(a.updated_at) || Number(a.rowid) - Number(b.rowid))
    return rows.map(row => this.decodeThread(row))
  }

  hasThread(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM threads WHERE id = ?').get(id))
  }

  getThread(id: string): ThreadRecord | null {
    const row = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id)
    return row ? this.decodeThread(row) : null
  }

  private decodeThread(row: Record<string, unknown>): ThreadRecord {
    const scope = JSON.parse(
      this.decString(
        'threads',
        'host_account_scope_json',
        String(row.host_account_scope_json || '{}')
      )
    ) as Record<string, string[]>
    return {
      id: String(row.id),
      title: this.decString('threads', 'title', String(row.title)),
      projectId: row.project_id ? String(row.project_id) : null,
      localDirs: JSON.parse(
        this.decString('threads', 'local_dirs_json', String(row.local_dirs_json || '[]'))
      ) as string[],
      localFiles: JSON.parse(
        this.decString('threads', 'local_files_json', String(row.local_files_json || '[]'))
      ) as string[],
      hostIds: JSON.parse(
        this.decString('threads', 'host_ids_json', String(row.host_ids_json))
      ) as string[],
      hostAccountScope: Object.keys(scope).length > 0 ? scope : undefined,
      ...(row.model_id ? { modelId: String(row.model_id) } : {}),
      modelChanges: JSON.parse(String(row.model_changes_json)),
      ...(row.reasoning_effort
        ? { reasoningEffort: normalizeReasoningEffort(String(row.reasoning_effort)) }
        : {}),
      isPinned: Boolean(row.is_pinned),
      isUnread: Boolean(row.is_unread),
      isArchived: Boolean(row.is_archived),
      ...(row.archived_at !== null && row.archived_at !== undefined
        ? { archivedAt: Number(row.archived_at) }
        : {}),
      ...(row.archive_reason ? { archiveReason: String(row.archive_reason) } : {}),
      ...(row.deleted_at !== null && row.deleted_at !== undefined
        ? { deletedAt: Number(row.deleted_at) }
        : {}),
      ...(Number(row.storage_bytes ?? 0) > 0
        ? { storageBytes: Number(row.storage_bytes) }
        : {}),
      ...(Number(row.last_accessed_at ?? 0) > 0
        ? { lastAccessedAt: Number(row.last_accessed_at) }
        : {}),
      activeSubAgentCount: 0,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  }

  insertThread(thread: ThreadRecord): ThreadRecord {
    this.db
      .prepare(
        `INSERT INTO threads (id, title, project_id, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, model_id, reasoning_effort, model_changes_json, is_pinned, is_unread, is_archived, archived_at, archive_reason, deleted_at, storage_bytes, last_accessed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        thread.id,
        this.encString('threads', 'title', thread.title),
        thread.projectId,
        this.encString('threads', 'local_dirs_json', JSON.stringify(thread.localDirs)),
        this.encString(
          'threads',
          'local_files_json',
          JSON.stringify(thread.localFiles ?? [])
        ),
        this.encString('threads', 'host_ids_json', JSON.stringify(thread.hostIds)),
        this.encString(
          'threads',
          'host_account_scope_json',
          JSON.stringify(thread.hostAccountScope ?? {})
        ),
        thread.modelId ?? null,
        thread.reasoningEffort ? normalizeReasoningEffort(thread.reasoningEffort) : null,
        JSON.stringify(thread.modelChanges ?? []),
        thread.isPinned ? 1 : 0,
        thread.isUnread ? 1 : 0,
        thread.isArchived ? 1 : 0,
        thread.archivedAt ?? null,
        thread.archiveReason ?? null,
        thread.deletedAt ?? null,
        thread.storageBytes ?? 0,
        thread.lastAccessedAt ?? 0,
        thread.createdAt,
        thread.updatedAt
      )
    if (thread.projectId) {
      const project = this.getProject(thread.projectId)
      if (project) {
        const nextScope = mergeResourceScopes(project, [thread])
        if (!resourceScopesEqual(project, nextScope)) {
          this.applyProjectScope(project.id, nextScope)
        }
      }
    }
    return thread
  }

  updateThread(threadId: string, patch: UpdateThreadPatch): ThreadRecord | null {
    const existing = this.getThread(threadId)
    if (!existing) return null
    const isMovingProject =
      patch.projectId !== undefined && patch.projectId !== existing.projectId
    const projects = isMovingProject ? this.listProjects() : []
    if (patch.projectId && isMovingProject && !projects.some((p) => p.id === patch.projectId)) {
      return null
    }
    const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title
    const nextProjectId = patch.projectId !== undefined ? patch.projectId : existing.projectId
    const nextLocalDirs = patch.localDirs !== undefined ? patch.localDirs : existing.localDirs
    const nextLocalFiles = patch.localFiles !== undefined ? patch.localFiles : existing.localFiles
    const nextHostIds = patch.hostIds !== undefined ? patch.hostIds : existing.hostIds
    const nextHostAccountScope =
      patch.hostAccountScope !== undefined
        ? patch.hostAccountScope
        : existing.hostAccountScope
    const nextModelId =
      patch.modelId !== undefined ? patch.modelId.trim() || existing.modelId : existing.modelId
    const nextReasoningEffort =
      patch.reasoningEffort !== undefined
        ? normalizeReasoningEffort(patch.reasoningEffort)
        : existing.reasoningEffort
    let modelChanges = existing.modelChanges ?? []
    if (nextModelId !== existing.modelId || nextReasoningEffort !== existing.reasoningEffort) {
      const { count } = this.db
        .prepare('SELECT COUNT(*) AS count FROM messages WHERE thread_id = ?')
        .get(threadId) as { count: number }
      modelChanges = recordModelChange(
        existing,
        { modelId: nextModelId, reasoningEffort: nextReasoningEffort },
        this.getSettings(),
        count
      )
    }
    const nextPinned = patch.isPinned !== undefined ? patch.isPinned : existing.isPinned
    const nextUnread = patch.isUnread !== undefined ? patch.isUnread : Boolean(existing.isUnread)
    const nextArchived = patch.isArchived !== undefined ? patch.isArchived : Boolean(existing.isArchived)
    const archiveChanged = nextArchived !== Boolean(existing.isArchived)
    const nextArchivedAt = nextArchived
      ? archiveChanged
        ? Date.now()
        : existing.archivedAt ?? null
      : null
    const nextArchiveReason = nextArchived
      ? archiveChanged
        ? 'manual'
        : existing.archiveReason ?? 'manual'
      : null
    const shouldTouchTime = patch.title !== undefined || patch.projectId !== undefined
    const nextUpdatedAt = shouldTouchTime ? Date.now() : existing.updatedAt

    const persistThread = () => {
      this.db
        .prepare(
          `UPDATE threads
           SET title = ?, project_id = ?, local_dirs_json = ?, local_files_json = ?, host_ids_json = ?, host_account_scope_json = ?, model_id = ?, reasoning_effort = ?, model_changes_json = ?, is_pinned = ?, is_unread = ?, is_archived = ?, archived_at = ?, archive_reason = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          this.encString('threads', 'title', nextTitle),
          nextProjectId,
          this.encString('threads', 'local_dirs_json', JSON.stringify(nextLocalDirs)),
          this.encString('threads', 'local_files_json', JSON.stringify(nextLocalFiles)),
          this.encString('threads', 'host_ids_json', JSON.stringify(nextHostIds)),
          this.encString(
            'threads',
            'host_account_scope_json',
            JSON.stringify(nextHostAccountScope ?? {})
          ),
          nextModelId ?? null,
          nextReasoningEffort ?? null,
          JSON.stringify(modelChanges),
          nextPinned ? 1 : 0,
          nextUnread ? 1 : 0,
          nextArchived ? 1 : 0,
          nextArchivedAt,
          nextArchiveReason,
          nextUpdatedAt,
          threadId
        )
    }

    if (!isMovingProject) {
      persistThread()
      return this.getThread(threadId)
    }

    const nextScope: ResourceScope = {
      localDirs: nextLocalDirs,
      localFiles: nextLocalFiles,
      hostIds: nextHostIds,
      hostAccountScope: nextHostAccountScope ?? undefined
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const changes = getProjectScopeChanges(
        projects, this.listThreads(), [existing], nextProjectId, new Map([[threadId, nextScope]])
      )
      for (const [id, scope] of changes) this.applyProjectScope(id, scope)
      persistThread()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.getThread(threadId)
  }

  getThreadIdsWithoutAutoTitle(): Set<string> {
    const rows = this.db
      .prepare('SELECT id FROM threads WHERE is_archived = 0 AND title_auto_round = 0')
      .all()
    return new Set(rows.map(row => String(row.id)))
  }

  getThreadTitleAutoRound(threadId: string): number {
    const row = this.db
      .prepare('SELECT title_auto_round FROM threads WHERE id = ?')
      .get(threadId) as { title_auto_round?: number | bigint } | undefined
    return Number(row?.title_auto_round ?? 0)
  }

  markThreadTitleAutoRound(threadId: string, round: number): void {
    this.db
      .prepare('UPDATE threads SET title_auto_round = ? WHERE id = ?')
      .run(round, threadId)
  }

  saveExecSessionSnapshot(snapshot: ExecSessionSnapshotRecord): void {
    // Thread deletion can precede the close event of a still-running process.
    if (snapshot.threadId && !this.db.prepare('SELECT 1 FROM threads WHERE id = ?').get(snapshot.threadId)) {
      return
    }
    this.db
      .prepare(
        `INSERT INTO exec_sessions (
           session_id, thread_id, kind, host_id, host_alias, command, cwd, tty, background_task,
           state, label, running, exit_code, transcript, created_at, last_activity_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           thread_id = excluded.thread_id,
           kind = excluded.kind,
           host_id = excluded.host_id,
           host_alias = excluded.host_alias,
           command = excluded.command,
           cwd = excluded.cwd,
           tty = excluded.tty,
           background_task = excluded.background_task,
           state = excluded.state,
           label = excluded.label,
           running = excluded.running,
           exit_code = excluded.exit_code,
           transcript = excluded.transcript,
           last_activity_at = excluded.last_activity_at`
      )
      .run(
        snapshot.sessionId,
        snapshot.threadId ?? null,
        snapshot.kind,
        snapshot.hostId,
        this.encString('exec_sessions', 'host_alias', snapshot.hostAlias),
        this.encString('exec_sessions', 'command', snapshot.command),
        snapshot.cwd !== undefined && snapshot.cwd !== null
          ? this.encString('exec_sessions', 'cwd', snapshot.cwd)
          : null,
        snapshot.tty ? 1 : 0,
        snapshot.backgroundTask ? 1 : 0,
        snapshot.state ?? 'unknown',
        snapshot.label ? this.encString('exec_sessions', 'label', snapshot.label) : null,
        snapshot.running ? 1 : 0,
        snapshot.exitCode,
        this.encString('exec_sessions', 'transcript', snapshot.transcript),
        snapshot.createdAt,
        snapshot.lastActivityAt
      )
    // Only unowned snapshots are a cache. Attached sessions live with their conversation.
    if (!snapshot.threadId) {
      this.db
        .prepare(
          `DELETE FROM exec_sessions WHERE session_id IN (
             SELECT session_id FROM exec_sessions WHERE thread_id IS NULL
             ORDER BY created_at DESC LIMIT -1 OFFSET 128
           )`
        )
        .run()
    }
  }

  getExecSessionSnapshot(sessionId: string): ExecSessionSnapshotRecord | null {
    const row = this.db
      .prepare(
        `SELECT session_id, thread_id, kind, host_id, host_alias, command, cwd, tty, background_task,
                state, label,
                running, exit_code, CAST(transcript AS BLOB) AS transcript, created_at, last_activity_at
         FROM exec_sessions WHERE session_id = ?`
      )
      .get(sessionId) as Record<string, unknown> | undefined
    if (!row) return null
    return {
      sessionId: String(row.session_id),
      threadId: row.thread_id ? String(row.thread_id) : null,
      kind: row.kind === 'local' ? 'local' : 'remote',
      hostId: String(row.host_id || ''),
      hostAlias: this.decString('exec_sessions', 'host_alias', String(row.host_alias || '')),
      command: this.decString('exec_sessions', 'command', String(row.command || '')),
      cwd: row.cwd
        ? this.decString('exec_sessions', 'cwd', String(row.cwd))
        : undefined,
      tty: Boolean(row.tty),
      backgroundTask: Boolean(row.background_task),
      state: String(row.state || 'unknown') as ExecState,
      ...(row.label
        ? { label: this.decString('exec_sessions', 'label', String(row.label)) }
        : {}),
      running: Boolean(row.running),
      exitCode:
        row.exit_code === null || row.exit_code === undefined
          ? null
          : Number(row.exit_code),
      transcript: this.decString(
        'exec_sessions',
        'transcript',
        Buffer.from(row.transcript as Uint8Array).toString('utf8')
      ),
      createdAt: Number(row.created_at),
      lastActivityAt: Number(row.last_activity_at)
    }
  }

  listInteractiveExecSessionSnapshots(
    threadId?: string,
    limit = 64
  ): ExecSessionSnapshotRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.round(limit)))
    const rows = (
      threadId
        ? this.db
            .prepare(
              `SELECT session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
                      background_task, running, exit_code, created_at, last_activity_at
               FROM exec_sessions
               WHERE tty = 1 AND background_task = 0 AND thread_id = ?
               ORDER BY created_at DESC LIMIT ?`
            )
            .all(threadId, safeLimit)
        : this.db
            .prepare(
              `SELECT session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
                      background_task, running, exit_code, created_at, last_activity_at
               FROM exec_sessions
               WHERE tty = 1 AND background_task = 0
               ORDER BY created_at DESC LIMIT ?`
            )
            .all(safeLimit)
    ) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      threadId: row.thread_id ? String(row.thread_id) : null,
      kind: row.kind === 'local' ? 'local' : 'remote',
      hostId: String(row.host_id || ''),
      hostAlias: this.decString('exec_sessions', 'host_alias', String(row.host_alias || '')),
      command: this.decString('exec_sessions', 'command', String(row.command || '')),
      cwd: row.cwd ? this.decString('exec_sessions', 'cwd', String(row.cwd)) : undefined,
      tty: Boolean(row.tty),
      backgroundTask: Boolean(row.background_task),
      running: Boolean(row.running),
      exitCode:
        row.exit_code === null || row.exit_code === undefined
          ? null
          : Number(row.exit_code),
      transcript: '',
      createdAt: Number(row.created_at),
      lastActivityAt: Number(row.last_activity_at)
    }))
  }

  listBackgroundTaskSnapshots(
    threadId?: string,
    limit = 200
  ): ExecSessionSnapshotRecord[] {
    const safeLimit = Math.max(1, Math.min(500, Math.round(limit)))
    const rows = (
      threadId
        ? this.db
            .prepare(
              `SELECT session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
                      background_task, state, label, running, exit_code, created_at, last_activity_at
               FROM exec_sessions
               WHERE background_task = 1 AND thread_id = ?
               ORDER BY created_at DESC LIMIT ?`
            )
            .all(threadId, safeLimit)
        : this.db
            .prepare(
              `SELECT session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
                      background_task, state, label, running, exit_code, created_at, last_activity_at
               FROM exec_sessions
               WHERE background_task = 1
               ORDER BY created_at DESC LIMIT ?`
            )
            .all(safeLimit)
    ) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      threadId: row.thread_id ? String(row.thread_id) : null,
      kind: row.kind === 'local' ? 'local' : 'remote',
      hostId: String(row.host_id || ''),
      hostAlias: this.decString('exec_sessions', 'host_alias', String(row.host_alias || '')),
      command: this.decString('exec_sessions', 'command', String(row.command || '')),
      cwd: row.cwd ? this.decString('exec_sessions', 'cwd', String(row.cwd)) : undefined,
      tty: Boolean(row.tty),
      backgroundTask: true,
      state: String(row.state || 'unknown') as ExecState,
      ...(row.label
        ? { label: this.decString('exec_sessions', 'label', String(row.label)) }
        : {}),
      running: Boolean(row.running),
      exitCode:
        row.exit_code === null || row.exit_code === undefined
          ? null
          : Number(row.exit_code),
      transcript: '',
      createdAt: Number(row.created_at),
      lastActivityAt: Number(row.last_activity_at)
    }))
  }

  setThreadAutoTitle(threadId: string, title: string, round: number): ThreadRecord | null {
    const res = this.db
      .prepare('UPDATE threads SET title = ?, title_auto_round = ? WHERE id = ?')
      .run(this.encString('threads', 'title', title), round, threadId)
    if (Number(res.changes) === 0) return null
    return this.getThread(threadId)
  }

  deleteThread(threadId: string): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.db.prepare('DELETE FROM threads WHERE id = ?').run(threadId)
      if (!Number(result.changes)) {
        this.db.exec('ROLLBACK')
        return false
      }
      this.db.prepare('DELETE FROM exec_sessions WHERE thread_id = ?').run(threadId)
      this.db.prepare('DELETE FROM audit_logs WHERE thread_id = ?').run(threadId)
      this.db.exec('COMMIT')
      return true
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getThreadProjectScopeState(threadId: string): ThreadProjectScopeState | null {
    const row = this.db
      .prepare(
        'SELECT project_id, project_name, prompt_hash FROM thread_project_scopes WHERE thread_id = ?'
      )
      .get(threadId) as
      | { project_id?: string | null; project_name?: string | null; prompt_hash?: string | null }
      | undefined
    if (!row) return null
    return {
      projectId: row.project_id ?? null,
      ...(row.project_name
        ? {
            projectName: this.decString(
              'thread_project_scopes',
              'project_name',
              row.project_name
            )
          }
        : {}),
      ...(row.prompt_hash ? { promptHash: row.prompt_hash } : {})
    }
  }

  saveThreadProjectScopeState(threadId: string, scope: ThreadProjectScopeState): void {
    this.db
      .prepare(
        `INSERT INTO thread_project_scopes (thread_id, project_id, project_name, prompt_hash, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           project_id = excluded.project_id,
           project_name = excluded.project_name,
           prompt_hash = excluded.prompt_hash,
           updated_at = excluded.updated_at`
      )
      .run(
        threadId,
        scope.projectId,
        scope.projectName !== undefined
          ? this.encString('thread_project_scopes', 'project_name', scope.projectName)
          : null,
        scope.promptHash ?? null,
        Date.now()
      )
  }

  updateThreadStorageBytes(threadId: string, bytes: number): void {
    const safeBytes = Math.max(0, Math.trunc(bytes))
    this.db
      .prepare('UPDATE threads SET storage_bytes = ? WHERE id = ?')
      .run(safeBytes, threadId)
  }

  private activeExportReaders = 0
  private reclaimAfterExport = false

  reclaimSpace(): void {
    // A synchronous TRUNCATE would wait for a reader which needs this same
    // event loop to finish. Coalesce maintenance until the last snapshot closes.
    if (this.activeExportReaders > 0) {
      this.reclaimAfterExport = true
      return
    }
    try {
      this.db.exec('PRAGMA incremental_vacuum')
    } catch {
      // Ignore maintenance errors when the database is busy.
    }
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // WAL checkpoint is best-effort.
    }
  }

  forkThread(threadId: string): { thread: ThreadRecord; messages: ChatMessage[] } | null {
    const source = this.getThread(threadId)
    if (!source) return null

    const now = Date.now()
    const forkedThread: ThreadRecord = {
      ...source,
      id: `thread-${randomUUID().slice(0, 8)}`,
      title: translate("{0} (分支)", { 0: source.title }),
      isPinned: false,
      isUnread: false,
      isArchived: false,
      activeSubAgentCount: 0,
      createdAt: now,
      updatedAt: now
    }
    const transcriptCopies: Array<{ sourceMessageId: string; targetMessageId: string }> = []
    const forkedMessages: ChatMessage[] = this.listMessagesByThread(threadId).map(
      (message, index) => {
        const targetMessageId = `msg-${randomUUID().slice(0, 8)}`
        transcriptCopies.push({
          sourceMessageId: message.id,
          targetMessageId
        })
        const createdAt = now + index + 1
        return detachInteractions({
          ...message,
          id: targetMessageId,
          threadId: forkedThread.id,
          createdAt,
          ...(message.completedAt !== undefined ? { completedAt: createdAt } : {})
        })
      }
    )
    const sourceSummary = this.getContextSummary(threadId)
    const results = forkToolResults(threadId, forkedThread.id)
    try {
      this.db.exec('BEGIN IMMEDIATE')
      const transcripts = this.getModelTranscriptsByThread(threadId)
      this.insertThread(forkedThread)
      for (const message of forkedMessages) {
        this.upsertMessage(message)
      }
      const copyTranscript = this.db.prepare(
        `INSERT OR REPLACE INTO message_model_history
           (message_id, thread_id, messages_json, messages_codec, messages_blob, updated_at)
         SELECT ?, ?, messages_json, messages_codec, messages_blob, updated_at
         FROM message_model_history
         WHERE message_id = ?`
      )
      for (const pair of transcriptCopies) {
        const transcript = transcripts[pair.sourceMessageId]
        if (transcript && rebaseForkedResults(transcript, results?.paths)) {
          this.saveMessageModelTranscript(pair.targetMessageId, forkedThread.id, transcript)
          continue
        }
        copyTranscript.run(
          pair.targetMessageId,
          forkedThread.id,
          pair.sourceMessageId
        )
      }
      if (sourceSummary) {
        this.saveContextSummary(
          forkedThread.id,
          sourceSummary.prefixHash,
          sourceSummary.summaryText,
          sourceSummary.compactedMessageCount,
          sourceSummary.estimatedTokens
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      results?.rollback()
      throw error
    }

    const persisted = this.getThread(forkedThread.id) ?? forkedThread
    return { thread: persisted, messages: forkedMessages }
  }

  replaceLastUserMessageForEdit(
    threadId: string,
    targetMessageId: string,
    replacementMessages: ChatMessage[]
  ): { thread: ThreadRecord; messages: ChatMessage[] } | null {
    const source = this.getThread(threadId)
    if (!source) return null

    const sourceMessages = this.listMessagesByThread(threadId)
    const targetIndex = sourceMessages.findIndex((message) => message.id === targetMessageId)
    if (targetIndex === -1 || sourceMessages[targetIndex]?.role !== 'user') return null

    const hasLaterUserMessage = sourceMessages
      .slice(targetIndex + 1)
      .some((message) => message.role === 'user')
    if (hasLaterUserMessage) return null

    const now = Date.now()
    const retainedMessages = sourceMessages.slice(0, targetIndex)
    const removedMessages = sourceMessages.slice(targetIndex)
    const latestRetainedTimestamp = retainedMessages.reduce(
      (latest, message) => Math.max(latest, message.createdAt),
      0
    )
    const replacementBaseTime = Math.max(now, latestRetainedTimestamp + 1)
    const nextMessages: ChatMessage[] = replacementMessages.map((message, index) => ({
      ...message,
      threadId,
      createdAt: replacementBaseTime + index,
      ...(message.completedAt !== undefined
        ? { completedAt: replacementBaseTime + index }
        : {})
    }))
    const updatedMessages = [...retainedMessages, ...nextMessages]

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const deleteMessage = this.db.prepare('DELETE FROM messages WHERE id = ?')
      for (const message of removedMessages) {
        deleteMessage.run(message.id)
      }
      this.db.prepare('DELETE FROM context_summaries WHERE thread_id = ?').run(threadId)
      for (const message of nextMessages) {
        this.upsertMessage(message)
      }
      this.db
        .prepare('UPDATE threads SET updated_at = ?, model_changes_json = ? WHERE id = ?')
        .run(now, JSON.stringify(modelChangesForEdit(source, targetIndex)), threadId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    const persisted = this.getThread(threadId) ?? source
    return { thread: persisted, messages: updatedMessages }
  }

  // Keep the application writer free while a slow destination is receiving JSON.
  // On disk each cursor sees the same WAL snapshot, pinned by the initial SELECT.
  openThreadExport(threadId: string) {
    const reader = this.dbPath === ':memory:' ? this.db : new DatabaseSync(this.dbPath, { readOnly: true })
    if (reader !== this.db) this.activeExportReaders++
    const close = () => {
      if (reader === this.db || !reader.isOpen) return
      reader.close()
      this.activeExportReaders--
      if (this.activeExportReaders === 0 && this.reclaimAfterExport) {
        this.reclaimAfterExport = false
        if (this.db.isOpen) this.reclaimSpace()
      }
    }
    try {
      if (reader !== this.db) reader.exec('BEGIN')
      if (!reader.prepare('SELECT 1 FROM threads WHERE id = ?').get(threadId)) {
        close()
        return null
      }
      return {
        messages: this.readMessages(reader, threadId),
        transcripts: this.readTranscripts(reader, threadId),
        subAgents: this.readSubAgents(reader, threadId),
        auditLogs: this.readThreadAuditLogs(reader, threadId),
        close
      }
    } catch (error) {
      close()
      throw error
    }
  }

  private *readThreadAuditLogs(connection: DatabaseSync, threadId: string): Generator<AuditLogEntry> {
    const rows = connection.prepare(
      'SELECT * FROM audit_logs WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC'
    ).iterate(threadId)
    for (const row of rows) {
      const entry = this.mapAuditLogRow(row)
      const output = this.decodeAuditOutput(row)
      yield output === null ? entry : { ...entry, output }
    }
  }

  listMessagesByThread(threadId: string): ChatMessage[] {
    return Array.from(this.readMessages(this.db, threadId))
  }

  listMessagesForBootstrap(threads: readonly ThreadRecord[]): Record<string, ChatMessage[]> {
    const groups: Record<string, ChatMessage[]> = Object.fromEntries(threads.map(({ id }) => [id, []]))
    if (!threads.length) return groups
    // Walk idx_messages_thread_created once. Finish reading before bootstrap
    // reconciles interrupted interactions and writes back to this same table.
    const rows = this.db.prepare(
      `${MESSAGE_SELECT} FROM messages ORDER BY thread_id, created_at, rowid`
    ).iterate()
    for (const row of rows) {
      const threadId = String(row.thread_id)
      if (Object.hasOwn(groups, threadId)) groups[threadId]!.push(this.decodeMessage(row))
    }
    return groups
  }

  listRecentMessagesByThread(threadId: string, limit: number): ChatMessage[] {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid message limit')
    const rows = this.db.prepare(
      `${MESSAGE_SELECT} FROM messages WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`
    ).all(threadId, limit)
    return rows.reverse().map(row => this.decodeMessage(row))
  }

  private *readMessages(connection: DatabaseSync, threadId: string): Generator<ChatMessage> {
    const rows = connection
      .prepare(
        `${MESSAGE_SELECT}
         FROM messages
         WHERE thread_id = ?
         ORDER BY created_at ASC, rowid ASC`
      )
      .iterate(threadId)
    for (const row of rows) yield this.decodeMessage(row)
  }

  getMessage(threadId: string, messageId: string): ChatMessage | null {
    const row = this.db
      .prepare(
        `${MESSAGE_SELECT}
         FROM messages WHERE thread_id = ? AND id = ?`
      )
      .get(threadId, messageId)
    return row ? this.decodeMessage(row) : null
  }

  private decodeMessage(row: Record<string, unknown>): ChatMessage {
    return {
      id: String(row.id),
      threadId: String(row.thread_id),
      role: row.role as ChatMessage['role'],
      parts: this.decodeMessageParts(row),
      createdAt: Number(row.created_at),
      ...(row.completed_at !== null && row.completed_at !== undefined
        ? { completedAt: Number(row.completed_at) }
        : {}),
      isStreaming: Number(row.is_streaming ?? 0) === 1,
      ...(row.status === 'completed' || row.status === 'failed'
        ? { status: row.status as ChatMessage['status'] }
        : {})
    }
  }

  private decodeMessageParts(row: Record<string, unknown>): MessagePart[] {
    const codec = String(row.parts_codec ?? 'json')
    if (codec === 'zstd') {
      if (!(row.parts_blob instanceof Uint8Array)) return []
      const compressed = this.decBlob('messages', 'parts_blob', row.parts_blob)
      return JSON.parse(
        zstdDecompressSync(compressed).toString('utf8')
      ) as MessagePart[]
    }
    const json = this.decString('messages', 'parts_json', String(row.parts_json ?? ''))
    return json ? (JSON.parse(json) as MessagePart[]) : []
  }

  upsertMessage(message: ChatMessage): void {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO messages (id, thread_id, role, parts_json, parts_codec, parts_blob, created_at, completed_at, is_streaming, status)
         VALUES (?, ?, ?, ?, 'json', NULL, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           parts_json = excluded.parts_json,
           parts_codec = 'json',
           parts_blob = NULL,
           completed_at = excluded.completed_at,
           is_streaming = excluded.is_streaming,
           status = excluded.status`
      )
      .run(
        message.id,
        message.threadId,
        message.role,
        this.encString('messages', 'parts_json', JSON.stringify(message.parts)),
        message.createdAt,
        message.completedAt ?? null,
        message.isStreaming ? 1 : 0,
        message.status ?? null
      )
    this.db
      .prepare('UPDATE threads SET updated_at = ?, last_accessed_at = ? WHERE id = ?')
      .run(now, now, message.threadId)
  }

  saveMessageModelTranscript(
    messageId: string,
    threadId: string,
    messages: readonly ModelMessage[]
  ): void {
    let json: string
    try {
      json = JSON.stringify(messages)
    } catch {
      return
    }
    const now = Date.now()
    if (Buffer.byteLength(json, 'utf8') >= MESSAGE_COMPRESSION_THRESHOLD_BYTES) {
      const blob = this.encBlob(
        'message_model_history',
        'messages_blob',
        zstdCompressSync(Buffer.from(json, 'utf8'))
      )
      this.db
        .prepare(
          `INSERT INTO message_model_history
             (message_id, thread_id, messages_json, messages_codec, messages_blob, updated_at)
           VALUES (?, ?, '', 'zstd', ?, ?)
           ON CONFLICT(message_id) DO UPDATE SET
             thread_id = excluded.thread_id,
             messages_json = '',
             messages_codec = 'zstd',
             messages_blob = excluded.messages_blob,
             updated_at = excluded.updated_at`
        )
        .run(messageId, threadId, blob, now)
      return
    }

    const encrypted = this.encString('message_model_history', 'messages_json', json)
    this.db
      .prepare(
        `INSERT INTO message_model_history
           (message_id, thread_id, messages_json, messages_codec, messages_blob, updated_at)
         VALUES (?, ?, ?, 'json', NULL, ?)
         ON CONFLICT(message_id) DO UPDATE SET
           thread_id = excluded.thread_id,
           messages_json = excluded.messages_json,
           messages_codec = 'json',
           messages_blob = NULL,
           updated_at = excluded.updated_at`
      )
      .run(messageId, threadId, encrypted, now)
  }

  getModelTranscriptsByThread(threadId: string): Record<string, ModelMessage[]> {
    return Object.fromEntries(this.readTranscripts(this.db, threadId))
  }

  private *readTranscripts(connection: DatabaseSync, threadId: string): Generator<[string, ModelMessage[]]> {
    const rows = connection
      .prepare(
        `SELECT message_id, messages_json, messages_codec, messages_blob
         FROM message_model_history
         WHERE thread_id = ?`
      )
      .iterate(threadId)
    for (const row of rows) {
      const messageId = String(row.message_id ?? '')
      if (!messageId) continue
      let json = ''
      try {
        if (
          String(row.messages_codec ?? 'json') === 'zstd' &&
          row.messages_blob instanceof Uint8Array
        ) {
          const compressed = this.decBlob(
            'message_model_history',
            'messages_blob',
            row.messages_blob
          )
          json = zstdDecompressSync(compressed).toString('utf8')
        } else {
          json = this.decString(
            'message_model_history',
            'messages_json',
            String(row.messages_json ?? '')
          )
        }
        if (!json) continue
        const parsed = JSON.parse(json)
        if (Array.isArray(parsed)) {
          yield [messageId, parsed as ModelMessage[]]
        }
      } catch {
        // An unreadable transcript falls back to assistant text-only history.
      }
    }
  }

  compressThreadMessages(
    threadId: string,
    minBytes = MESSAGE_COMPRESSION_THRESHOLD_BYTES
  ): number {
    const rows = this.db
      .prepare(
        `SELECT id, parts_json, parts_codec, parts_blob, is_streaming
         FROM messages
         WHERE thread_id = ?`
      )
      .all(threadId) as Array<Record<string, unknown>>
    let compressed = 0
    const update = this.db.prepare(
      `UPDATE messages
       SET parts_json = '', parts_codec = 'zstd', parts_blob = ?
       WHERE id = ?`
    )
    for (const row of rows) {
      if (String(row.parts_codec ?? 'json') === 'zstd') continue
      if (Number(row.is_streaming ?? 0) === 1) continue
      const json = this.decString('messages', 'parts_json', String(row.parts_json ?? ''))
      if (Buffer.byteLength(json, 'utf8') < minBytes) continue
      const blob = this.encBlob(
        'messages',
        'parts_blob',
        zstdCompressSync(Buffer.from(json, 'utf8'))
      )
      update.run(blob, String(row.id))
      compressed += 1
    }
    return compressed
  }

  compressArchivedMessages(
    minBytes = MESSAGE_COMPRESSION_THRESHOLD_BYTES
  ): { threads: number; messages: number } {
    const threadRows = this.db
      .prepare('SELECT id FROM threads WHERE is_archived = 1')
      .all() as Array<{ id?: string }>
    let threads = 0
    let messages = 0
    for (const row of threadRows) {
      const threadId = String(row.id ?? '')
      if (!threadId) continue
      const compressed = this.compressThreadMessages(threadId, minBytes)
      if (compressed > 0) {
        threads += 1
        messages += compressed
      }
    }
    return { threads, messages }
  }

  getMessageStorageCodec(messageId: string): string | null {
    const row = this.db
      .prepare('SELECT parts_codec FROM messages WHERE id = ?')
      .get(messageId) as { parts_codec?: string } | undefined
    return row?.parts_codec ? String(row.parts_codec) : null
  }

  hasSubAgents(threadId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM subagent_runs WHERE thread_id = ? LIMIT 1').get(threadId)
  }

  listSubAgents(threadId?: string): SubAgentRun[] {
    return Array.from(this.readSubAgents(this.db, threadId))
  }

  private *readSubAgents(connection: DatabaseSync, threadId?: string): Generator<SubAgentRun> {
    const query = connection.prepare(
      `SELECT id, thread_id, parent_message_id, approval_policy, allow_local_execution, title, role, host_id, host_alias, model_id, model_label, status, steps_json, result_summary, messages_json, started_at, updated_at
       FROM subagent_runs ${threadId === undefined ? '' : 'WHERE thread_id = ?'}
       ORDER BY updated_at DESC`
    )
    const rows = threadId === undefined ? query.iterate() : query.iterate(threadId)
    for (const row of rows) yield {
      id: String(row.id),
      threadId: String(row.thread_id),
      ...(row.parent_message_id ? { parentMessageId: String(row.parent_message_id) } : {}),
      ...(row.approval_policy === 'confirm-all' || row.approval_policy === 'readonly-auto' || row.approval_policy === 'full-auto'
        ? { approvalPolicy: row.approval_policy } : {}),
      ...(row.allow_local_execution != null ? { allowLocalExecution: row.allow_local_execution === 1 } : {}),
      title: this.decString('subagent_runs', 'title', String(row.title)),
      ...(row.role
        ? { role: this.decString('subagent_runs', 'role', String(row.role)) }
        : {}),
      hostId: String(row.host_id),
      hostAlias: this.decString('subagent_runs', 'host_alias', String(row.host_alias)),
      ...(row.model_id ? { modelId: String(row.model_id) } : {}),
      ...(row.model_label
        ? {
            modelLabel: this.decString(
              'subagent_runs',
              'model_label',
              String(row.model_label)
            )
          }
        : {}),
      status: row.status as SubAgentRun['status'],
      steps: JSON.parse(
        this.decString('subagent_runs', 'steps_json', String(row.steps_json))
      ) as SubAgentStep[],
      ...(row.result_summary
        ? {
            resultSummary: this.decString(
              'subagent_runs',
              'result_summary',
              String(row.result_summary)
            )
          }
        : {}),
      messages: row.messages_json
        ? (JSON.parse(
            this.decString('subagent_runs', 'messages_json', String(row.messages_json))
          ) as SubAgentMessage[])
        : [],
      startedAt: Number(row.started_at),
      updatedAt: Number(row.updated_at)
    }
  }

  upsertSubAgent(run: SubAgentRun): void {
    this.db
      .prepare(
        `INSERT INTO subagent_runs (id, thread_id, parent_message_id, approval_policy, allow_local_execution, title, role, host_id, host_alias, model_id, model_label, status, steps_json, result_summary, messages_json, started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           parent_message_id = COALESCE(excluded.parent_message_id, subagent_runs.parent_message_id),
           approval_policy = COALESCE(excluded.approval_policy, subagent_runs.approval_policy),
           allow_local_execution = COALESCE(excluded.allow_local_execution, subagent_runs.allow_local_execution),
           title = excluded.title,
           role = excluded.role,
           model_id = excluded.model_id,
           model_label = excluded.model_label,
           status = excluded.status,
           steps_json = excluded.steps_json,
           result_summary = excluded.result_summary,
           messages_json = excluded.messages_json,
           updated_at = excluded.updated_at`
      )
      .run(
        run.id,
        run.threadId,
        run.parentMessageId ?? null,
        run.approvalPolicy ?? null,
        run.allowLocalExecution == null ? null : Number(run.allowLocalExecution),
        this.encString('subagent_runs', 'title', run.title),
        run.role !== undefined
          ? this.encString('subagent_runs', 'role', run.role)
          : null,
        run.hostId,
        this.encString('subagent_runs', 'host_alias', run.hostAlias),
        run.modelId ?? null,
        run.modelLabel !== undefined
          ? this.encString('subagent_runs', 'model_label', run.modelLabel)
          : null,
        run.status,
        this.encString('subagent_runs', 'steps_json', JSON.stringify(run.steps)),
        run.resultSummary !== undefined
          ? this.encString('subagent_runs', 'result_summary', run.resultSummary)
          : null,
        this.encString(
          'subagent_runs',
          'messages_json',
          JSON.stringify(run.messages ?? [])
        ),
        run.startedAt,
        run.updatedAt
      )
  }

  private mapAuditLogRow(row: Record<string, unknown>): AuditLogEntry {
    return {
      id: String(row.id),
      threadId: row.thread_id ? String(row.thread_id) : null,
      messageId: row.message_id ? String(row.message_id) : undefined,
      toolCallId: row.tool_call_id ? String(row.tool_call_id) : undefined,
      hostId: String(row.host_id),
      hostAlias: this.decString('audit_logs', 'host_alias', String(row.host_alias)),
      timestamp: String(row.timestamp_label),
      command: this.decString('audit_logs', 'command', String(row.command)),
      summary: this.decString('audit_logs', 'summary', String(row.summary)),
      category: row.category as AuditLogEntry['category'],
      status: row.status as AuditLogEntry['status'],
      sessionId: row.session_id ? String(row.session_id) : undefined,
      outputPreview: row.output_preview
        ? this.decString('audit_logs', 'output_preview', String(row.output_preview))
        : undefined,
      outputSize:
        row.output_size !== null && row.output_size !== undefined
          ? Number(row.output_size)
          : undefined,
      durationMs:
        row.duration_ms !== null && row.duration_ms !== undefined
          ? Number(row.duration_ms)
          : undefined,
      ...(row.exit_code !== null && row.exit_code !== undefined
        ? { exitCode: Number(row.exit_code) }
        : {})
    }
  }

  private decodeAuditOutput(row: Record<string, unknown>): string | null {
    const outputPath = typeof row.output_path === 'string' ? row.output_path : ''
    const threadId = typeof row.thread_id === 'string' ? row.thread_id : ''
    if (outputPath && threadId) {
      try {
        const filePath = join(getSessionResourceDir(threadId), outputPath)
        const decrypted = this.cipher.decryptBuffer(
          readFileSync(filePath),
          'audit_logs.output_file'
        )
        return gunzipSync(decrypted).toString('utf8')
      } catch {
        // Fall through to inline output/preview when an externalized file is missing.
      }
    }
    if (row.output_gzip instanceof Uint8Array) {
      try {
        const decrypted = this.decBlob('audit_logs', 'output_gzip', row.output_gzip)
        return gunzipSync(decrypted).toString('utf8')
      } catch {
        // Fall through to the preview when no inline output is stored.
      }
    }
    return row.output_preview
      ? this.decString('audit_logs', 'output_preview', String(row.output_preview))
      : null
  }

  private buildAuditLogWhere(
    options: Pick<AuditLogListQuery, 'hostId' | 'threadId' | 'category'>
  ): { sql: string; params: string[] } {
    const conditions: string[] = []
    const params: string[] = []
    if (options.hostId) {
      conditions.push('host_id = ?')
      params.push(options.hostId)
    }
    if (options.threadId) {
      conditions.push('thread_id = ?')
      params.push(options.threadId)
    }
    if (options.category) {
      conditions.push('category = ?')
      params.push(options.category)
    }
    return {
      sql: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
      params
    }
  }

  listAuditLogs(limit = 100): AuditLogEntry[] {
    return this.listAuditLogsPage({ limit }).entries
  }

  listAuditLogsPage(options: AuditLogListQuery = {}): { entries: AuditLogEntry[]; total: number } {
    const rawLimit = options.limit
    const rawOffset = options.offset
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(200, Math.max(1, Math.trunc(rawLimit)))
        : 50
    const offset =
      typeof rawOffset === 'number' && Number.isFinite(rawOffset)
        ? Math.max(0, Math.trunc(rawOffset))
        : 0
    const { sql: whereSql, params: whereParams } = this.buildAuditLogWhere(options)
    const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''

    if (!query) {
      const countRow = this.db
        .prepare(`SELECT COUNT(*) AS count FROM audit_logs ${whereSql}`)
        .get(...whereParams) as { count?: number | bigint } | undefined
      const total = Number(countRow?.count ?? 0)
      const rows = this.db
        .prepare(
          `SELECT id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label, command, summary, category, status, session_id, output_preview, output_size, duration_ms, exit_code
           FROM audit_logs
           ${whereSql}
           ORDER BY created_at DESC, rowid DESC
           LIMIT ? OFFSET ?`
        )
        .all(...whereParams, limit, offset) as Array<Record<string, unknown>>
      return {
        entries: rows.map((row) => this.mapAuditLogRow(row)),
        total
      }
    }

    const rows = this.db
      .prepare(
        `SELECT id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label, command, summary, category, status, session_id, output_preview, output_gzip, output_path, output_size, duration_ms, exit_code
         FROM audit_logs
         ${whereSql}
         ORDER BY created_at DESC, rowid DESC`
      )
      .all(...whereParams) as Array<Record<string, unknown>>
    const matchedRows = rows.filter((row) => {
      const metadata = [
        this.decString('audit_logs', 'host_alias', String(row.host_alias ?? '')),
        this.decString('audit_logs', 'command', String(row.command ?? '')),
        this.decString('audit_logs', 'summary', String(row.summary ?? ''))
      ]
        .map((value) => (value === null || value === undefined ? '' : String(value).toLowerCase()))
        .join('\n')
      if (metadata.includes(query)) return true
      const output = this.decodeAuditOutput(row)
      return output ? output.toLowerCase().includes(query) : false
    })
    return {
      entries: matchedRows.slice(offset, offset + limit).map((row) => this.mapAuditLogRow(row)),
      total: matchedRows.length
    }
  }

  searchAuditLogOutputs(
    query: string,
    options: Pick<AuditLogListQuery, 'hostId' | 'threadId' | 'category'> = {}
  ): string[] {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    const { sql: whereSql, params: whereParams } = this.buildAuditLogWhere(options)
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, output_preview, output_gzip, output_path
         FROM audit_logs
         ${whereSql}
         ORDER BY created_at DESC, rowid DESC`
      )
      .all(...whereParams) as Array<Record<string, unknown>>
    const ids: string[] = []
    for (const row of rows) {
      const output = this.decodeAuditOutput(row)
      if (output && output.toLowerCase().includes(needle)) {
        ids.push(String(row.id))
      }
    }
    return ids
  }

  getAuditLogOutput(entryId: string): string | null {
    const row = this.db
      .prepare(
        'SELECT thread_id, output_gzip, output_path, output_preview FROM audit_logs WHERE id = ?'
      )
      .get(entryId) as Record<string, unknown> | undefined
    if (!row) return null
    return this.decodeAuditOutput(row)
  }

  getPendingAudit(scope: { threadId: string; messageId: string; toolCallId: string }): AuditLogEntry | null {
    const row = this.db.prepare(
      `SELECT id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label,
              command, summary, category, status, session_id, output_preview, output_size, duration_ms, exit_code
       FROM audit_logs WHERE thread_id = ? AND message_id = ? AND tool_call_id = ? AND status = 'pending'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`
    ).get(scope.threadId, scope.messageId, scope.toolCallId)
    return row ? this.mapAuditLogRow(row) : null
  }

  getAuditLogBySessionId(sessionId: string): AuditLogEntry | null {
    if (!sessionId) return null
    const row = this.db
      .prepare(
        `SELECT id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label, command, summary, category, status, session_id, output_preview, output_size, duration_ms, exit_code
         FROM audit_logs
         WHERE session_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`
      )
      .get(sessionId) as Record<string, unknown> | undefined
    return row ? this.mapAuditLogRow(row) : null
  }

  completeAuditLogForExecSession(
    sessionId: string,
    outcome: {
      status: AuditLogEntry['status']
      exitCode?: number | null
      outputPreview?: string
    }
  ): AuditLogEntry | null {
    const existing = this.getAuditLogBySessionId(sessionId)
    if (!existing || existing.status !== 'running') return null
    const updated: AuditLogEntry = {
      ...existing,
      timestamp: new Date().toTimeString().slice(0, 5),
      status: outcome.status,
      ...(outcome.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}),
      ...(outcome.outputPreview !== undefined
        ? { outputPreview: outcome.outputPreview }
        : {})
    }
    this.insertAuditLog(updated)
    return updated
  }

  insertAuditLog(entry: AuditLogEntry, createdAt = Date.now()): void {
    const compressedOutput =
      entry.outputCompressed !== undefined
        ? Buffer.from(entry.outputCompressed)
        : entry.output !== undefined
          ? gzipSync(Buffer.from(entry.output, 'utf8'))
          : null
    const outputSize =
      entry.outputSize ??
      (entry.output !== undefined ? entry.output.length : undefined)
    let outputPath: string | null = null
    let storedOutput = compressedOutput
      ? this.encBlob('audit_logs', 'output_gzip', compressedOutput)
      : null
    if (
      entry.threadId &&
      compressedOutput &&
      (outputSize ?? 0) >= AUDIT_OUTPUT_EXTERNALIZE_THRESHOLD_BYTES
    ) {
      try {
        const auditArtifactsDir = join(getSessionArtifactsDir(entry.threadId), 'audit')
        mkdirSync(auditArtifactsDir, { recursive: true, mode: 0o700 })
        outputPath = `artifacts/audit/${entry.id}.gz`
        writeFileSync(
          join(getSessionResourceDir(entry.threadId), outputPath),
          this.cipher.encryptBuffer(compressedOutput, 'audit_logs.output_file')
        )
        storedOutput = null
      } catch {
        outputPath = null
        storedOutput = this.encBlob('audit_logs', 'output_gzip', compressedOutput)
      }
    }

    this.db
      .prepare(
        `INSERT INTO audit_logs (id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label, command, summary, category, status, session_id, output_preview, output_gzip, output_path, output_size, duration_ms, exit_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           thread_id = excluded.thread_id,
           message_id = excluded.message_id,
           tool_call_id = excluded.tool_call_id,
           host_id = excluded.host_id,
           host_alias = excluded.host_alias,
           timestamp_label = excluded.timestamp_label,
           command = excluded.command,
           summary = excluded.summary,
           category = excluded.category,
           status = excluded.status,
           session_id = excluded.session_id,
           output_preview = excluded.output_preview,
           output_gzip = CASE
             WHEN excluded.output_path IS NOT NULL THEN NULL
             ELSE COALESCE(excluded.output_gzip, audit_logs.output_gzip)
           END,
           output_path = COALESCE(excluded.output_path, audit_logs.output_path),
           output_size = COALESCE(excluded.output_size, audit_logs.output_size),
           duration_ms = excluded.duration_ms,
           exit_code = COALESCE(excluded.exit_code, audit_logs.exit_code)`
      )
      .run(
        entry.id,
        entry.threadId,
        entry.messageId ?? null,
        entry.toolCallId ?? null,
        entry.hostId,
        this.encString('audit_logs', 'host_alias', entry.hostAlias),
        entry.timestamp,
        this.encString('audit_logs', 'command', entry.command),
        this.encString('audit_logs', 'summary', entry.summary),
        entry.category,
        entry.status,
        entry.sessionId ?? null,
        entry.outputPreview !== undefined
          ? this.encString('audit_logs', 'output_preview', entry.outputPreview)
          : null,
        storedOutput,
        outputPath,
        outputSize ?? null,
        entry.durationMs ?? null,
        entry.exitCode ?? null,
        createdAt
      )
  }

  private syncContextWindow(settings: AppSettings): AppSettings {
    const selectedDiscovered = settings.discoveredModels?.find(
      (model) => model.id === settings.selectedModelId
    )
    const resolvedContext = resolveModelContextWindow(selectedDiscovered)
    settings.contextWindow = resolvedContext.contextWindow
    settings.contextWindowSource = resolvedContext.contextWindowSource
    return settings
  }

  private upsertAppSetting(key: string, valueJson: string): void {
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, this.encString('app_settings', 'value_json', valueJson), Date.now())
  }

  getSettings(): AppSettings {
    const row = this.db
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get('app_settings') as { value_json?: string } | undefined

    if (!row?.value_json) {
      return { ...DEFAULT_APP_SETTINGS }
    }
    const stored = JSON.parse(
      this.decString('app_settings', 'value_json', row.value_json)
    ) as Partial<AppSettings>
    const merged: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...stored
    }
    merged.language = normalizeLanguage(merged.language)
    const mergedRecord = merged as unknown as Record<string, unknown>
    delete mergedRecord.customBackground
    delete mergedRecord.customForeground
    delete mergedRecord.windowOpacity
    const storedFontSize = (stored as { fontSize?: string }).fontSize
    if (storedFontSize) {
      merged.fontSize =
        storedFontSize === 'small' || storedFontSize === 'standard' || storedFontSize === 'large'
          ? storedFontSize
          : 'standard'
    }
    return this.syncContextWindow(merged)
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const merged = this.syncContextWindow({
      ...this.getSettings(),
      ...patch
    })
    this.upsertAppSetting('app_settings', JSON.stringify(merged))
    return merged
  }

  getSecret(key: string): string | null {
    const row = this.db
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get(key) as { value_json?: string } | undefined
    return row?.value_json
      ? this.decString('app_settings', 'value_json', row.value_json)
      : null
  }

  saveSecret(key: string, value: string | null): void {
    if (value === null) {
      this.db.prepare('DELETE FROM app_settings WHERE key = ?').run(key)
      return
    }
    this.upsertAppSetting(key, value)
  }

  getContextSummary(threadId: string): ContextSummarySnapshot | null {
    const row = this.db
      .prepare(
        `SELECT prefix_hash, summary_text, compacted_message_count, estimated_tokens, updated_at
         FROM context_summaries
         WHERE thread_id = ?`
      )
      .get(threadId) as
      | {
          prefix_hash?: string
          summary_text?: string
          compacted_message_count?: number
          estimated_tokens?: number
          updated_at?: number
        }
      | undefined
    if (!row?.prefix_hash || !row.summary_text) return null
    return {
      prefixHash: String(row.prefix_hash),
      summaryText: this.decString(
        'context_summaries',
        'summary_text',
        String(row.summary_text)
      ),
      compactedMessageCount: Number(row.compacted_message_count ?? 0),
      estimatedTokens: Number(row.estimated_tokens ?? 0),
      updatedAt: Number(row.updated_at ?? 0)
    }
  }

  saveContextSummary(
    threadId: string,
    prefixHash: string,
    summaryText: string,
    compactedMessageCount: number,
    estimatedTokens: number
  ): void {
    this.db
      .prepare(
        `INSERT INTO context_summaries (thread_id, prefix_hash, summary_text, compacted_message_count, estimated_tokens, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           prefix_hash = excluded.prefix_hash,
           summary_text = excluded.summary_text,
           compacted_message_count = excluded.compacted_message_count,
           estimated_tokens = excluded.estimated_tokens,
           updated_at = excluded.updated_at`
      )
      .run(
        threadId,
        prefixHash,
        this.encString('context_summaries', 'summary_text', summaryText),
        compactedMessageCount,
        estimatedTokens,
        Date.now()
      )
  }

  listPortForwards(): PortForwardPersistedRule[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, direction, host_id, host_alias, bind_address, bind_port,
                target_host, target_port, address_id, account_id, jump_chain_id, hop_targets_json,
                direct, enabled, created_at, updated_at
         FROM port_forwards
         ORDER BY created_at ASC`
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((row) => {
      const name =
        typeof row.name === 'string' && row.name
          ? this.decString('port_forwards', 'name', row.name)
          : undefined
      let hopTargets: PortForwardPersistedRule['hopTargets']
      if (row.hop_targets_json !== null) {
        try {
          const decoded: unknown = JSON.parse(String(row.hop_targets_json))
          hopTargets = Array.isArray(decoded) ? decoded : null
        } catch {
          // Do not treat a damaged binding as a legacy rule using defaults.
          hopTargets = null
        }
      }
      return {
        id: String(row.id),
        ...(hopTargets !== undefined ? { hopTargets } : {}),
        ...(name ? { name } : {}),
        direction: row.direction === 'remote' ? 'remote' : 'local',
        hostId: String(row.host_id),
        hostAlias: this.decString(
          'port_forwards',
          'host_alias',
          String(row.host_alias ?? '')
        ),
        bindAddress: this.decString(
          'port_forwards',
          'bind_address',
          String(row.bind_address ?? '')
        ),
        bindPort: Number(row.bind_port),
        targetHost: this.decString(
          'port_forwards',
          'target_host',
          String(row.target_host ?? '')
        ),
        targetPort: Number(row.target_port),
        ...(typeof row.address_id === 'string' && row.address_id
          ? { addressId: row.address_id }
          : {}),
        ...(typeof row.account_id === 'string' && row.account_id
          ? { accountId: row.account_id }
          : {}),
        ...(typeof row.jump_chain_id === 'string' && row.jump_chain_id
          ? { jumpChainId: row.jump_chain_id }
          : {}),
        ...(row.direct === null || row.direct === undefined
          ? {}
          : { direct: Boolean(Number(row.direct)) }),
        enabled: Boolean(Number(row.enabled)),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
  }

  savePortForward(rule: PortForwardPersistedRule): void {
    this.db
      .prepare(
        `INSERT INTO port_forwards (
           id, name, direction, host_id, host_alias, bind_address, bind_port,
           target_host, target_port, address_id, account_id, jump_chain_id, hop_targets_json,
           direct, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           direction = excluded.direction,
           host_id = excluded.host_id,
           host_alias = excluded.host_alias,
           bind_address = excluded.bind_address,
           bind_port = excluded.bind_port,
           target_host = excluded.target_host,
           target_port = excluded.target_port,
           address_id = excluded.address_id,
           account_id = excluded.account_id,
           jump_chain_id = excluded.jump_chain_id,
           hop_targets_json = excluded.hop_targets_json,
           direct = excluded.direct,
           enabled = excluded.enabled,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at`
      )
      .run(
        rule.id,
        rule.name ? this.encString('port_forwards', 'name', rule.name) : null,
        rule.direction,
        rule.hostId,
        this.encString('port_forwards', 'host_alias', rule.hostAlias),
        this.encString('port_forwards', 'bind_address', rule.bindAddress),
        rule.bindPort,
        this.encString('port_forwards', 'target_host', rule.targetHost),
        rule.targetPort,
        rule.addressId ?? null,
        rule.accountId ?? null,
        rule.jumpChainId ?? null,
        rule.hopTargets === undefined ? null : JSON.stringify(rule.hopTargets),
        rule.direct === undefined ? null : rule.direct ? 1 : 0,
        rule.enabled ? 1 : 0,
        rule.createdAt,
        rule.updatedAt
      )
  }

  deletePortForward(forwardId: string): void {
    this.db.prepare('DELETE FROM port_forwards WHERE id = ?').run(forwardId)
  }

  deletePortForwardsForHost(hostId: string): void {
    this.db.prepare('DELETE FROM port_forwards WHERE host_id = ?').run(hostId)
  }
}
