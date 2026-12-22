import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  gunzipSync,
  gzipSync,
  zstdCompressSync,
  zstdDecompressSync
} from 'node:zlib'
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
  UpdateThreadPatch
} from '@shared/ipc'
import { DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { resolveModelContextWindow } from '@shared/context-window'
import {
  getHostNotesValidationError,
  normalizeAuthMethod,
  normalizeHostNotes
} from '@shared/host-utils'
import { modelChangesForEdit, recordModelChange } from '@shared/model-selection'
import { normalizeReasoningEffort } from '@shared/reasoning-effort'
import { normalizeProjectPrompt } from '@shared/records'
import {
  getProjectScopeChanges,
  mergeResourceScopes,
  resourceScopesEqual
} from '@shared/resource-scope'
import { SCHEMA_SQL } from './schema'
import { getSessionArtifactsDir, getSessionResourceDir } from '../local/resource-library'

export const MESSAGE_COMPRESSION_THRESHOLD_BYTES = 4096
export const AUDIT_OUTPUT_EXTERNALIZE_THRESHOLD_BYTES = 64 * 1024
const LEGACY_ASSET_MIGRATION_KEY = 'legacy_asset_migration_v1'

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
  running: boolean
  exitCode: number | null
  transcript: string
  createdAt: number
  lastActivityAt: number
}

export class GGTermDatabase {
  private readonly db: DatabaseSync

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.db.exec(SCHEMA_SQL)
    const hostColumns = this.db.prepare('PRAGMA table_info(hosts)').all() as Array<{
      name?: string
    }>
    if (!hostColumns.some((column) => column.name === 'notes_gzip')) {
      this.db.exec('ALTER TABLE hosts ADD COLUMN notes_gzip BLOB')
    }
  }

  close(): void {
    this.db.close()
  }

  migrateLegacyAssetsIfNeeded(legacyDbPath: string): LegacyAssetMigrationResult {
    const empty = { skipped: true, folders: 0, hosts: 0, projects: 0 }
    if (this.getSecret(LEGACY_ASSET_MIGRATION_KEY)) {
      return { ...empty, reason: 'already-migrated' }
    }
    if (!legacyDbPath || !existsSync(legacyDbPath)) {
      return { ...empty, reason: 'legacy-db-missing' }
    }

    let legacy: DatabaseSync | null = null
    try {
      legacy = new DatabaseSync(legacyDbPath, { readOnly: true })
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
                   ${col(columns, 'name', "'未分组'")} AS name,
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
             ${col(hostColumns, 'alias', "'未命名主机'")} AS alias,
             ${col(hostColumns, 'hostname', "''")} AS hostname,
             ${col(hostColumns, 'port', '22')} AS port,
             ${col(hostColumns, 'username', "'root'")} AS username,
             ${col(hostColumns, 'folder_id', 'NULL')} AS folder_id,
             ${col(hostColumns, 'auth_method', "'password'")} AS auth_method,
             ${col(hostColumns, 'accounts_json', "'[]'")} AS accounts_json,
             ${col(hostColumns, 'addresses_json', "'[]'")} AS addresses_json,
             ${col(hostColumns, 'jump_chains_json', "'[]'")} AS jump_chains_json,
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
                   ${col(columns, 'name', "'未命名项目'")} AS name,
                   ${col(columns, 'prompt', "''")} AS prompt,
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
            String(row.name ?? '未分组'),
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
             accounts_json, addresses_json, jump_chains_json, is_pinned,
             last_used_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const row of hostRows) {
          const id = row.id ? String(row.id) : ''
          if (!id) continue
          const folderId = row.folder_id ? String(row.folder_id) : null
          const createdAt = numberOr(row.created_at, Date.now())
          const updatedAt = numberOr(row.updated_at, createdAt)
          const result = insertHost.run(
            id,
            String(row.alias ?? '未命名主机'),
            String(row.hostname ?? ''),
            numberOr(row.port, 22),
            String(row.username ?? 'root'),
            folderId && validFolderIds.has(folderId) ? folderId : null,
            normalizeAuthMethod(row.auth_method),
            arrayJson(row.accounts_json),
            arrayJson(row.addresses_json),
            arrayJson(row.jump_chains_json),
            Number(row.is_pinned ?? 0) ? 1 : 0,
            numberOr(row.last_used_at, updatedAt),
            createdAt,
            updatedAt
          )
          if (Number(result.changes) > 0) hosts += 1
        }

        const insertProject = this.db.prepare(
          `INSERT OR IGNORE INTO projects (
             id, name, prompt, local_dirs_json, local_files_json, host_ids_json,
             host_account_scope_json, is_pinned, is_archived, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const row of projectRows) {
          const id = row.id ? String(row.id) : ''
          if (!id) continue
          const createdAt = numberOr(row.created_at, Date.now())
          const result = insertProject.run(
            id,
            String(row.name ?? '未命名项目'),
            String(row.prompt ?? ''),
            arrayJson(row.local_dirs_json),
            arrayJson(row.local_files_json),
            arrayJson(row.host_ids_json),
            objectJson(row.host_account_scope_json),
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
      return { skipped: false, folders, hosts, projects }
    } catch (error) {
      return {
        ...empty,
        reason: error instanceof Error ? error.message : '资产迁移失败'
      }
    } finally {
      try {
        legacy?.close()
      } catch {
        // Ignore close errors.
      }
    }
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, prompt, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, is_pinned, is_archived, created_at, updated_at
         FROM projects
         ORDER BY is_pinned DESC, updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map((row) => {
      const scope = JSON.parse(String(row.host_account_scope_json || '{}')) as Record<
        string,
        string[]
      >
      const prompt = normalizeProjectPrompt(
        typeof row.prompt === 'string' ? row.prompt : undefined
      )
      return {
        id: String(row.id),
        name: String(row.name),
        ...(prompt !== undefined ? { prompt } : {}),
        localDirs: JSON.parse(String(row.local_dirs_json)) as string[],
        localFiles: JSON.parse(String(row.local_files_json || '[]')) as string[],
        hostIds: JSON.parse(String(row.host_ids_json)) as string[],
        hostAccountScope: Object.keys(scope).length > 0 ? scope : undefined,
        isPinned: Boolean(row.is_pinned),
        isArchived: Boolean(row.is_archived),
        activeSubAgentCount: 0,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
  }

  insertProject(project: ProjectRecord): ProjectRecord {
    const prompt = normalizeProjectPrompt(project.prompt)
    this.db
      .prepare(
        `INSERT INTO projects (id, name, prompt, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, is_pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        project.name,
        prompt ?? '',
        JSON.stringify(project.localDirs),
        JSON.stringify(project.localFiles ?? []),
        JSON.stringify(project.hostIds),
        JSON.stringify(project.hostAccountScope ?? {}),
        project.isPinned ? 1 : 0,
        project.createdAt,
        project.updatedAt
      )
    return prompt !== undefined ? { ...project, prompt } : { ...project, prompt: undefined }
  }

  private writeProject(
    projectId: string,
    patch: Partial<CreateProjectInput>
  ): ProjectRecord | null {
    const existing = this.listProjects().find((p) => p.id === projectId)
    if (!existing) return null
    const rawScope =
      patch.hostAccountScope !== undefined ? patch.hostAccountScope : existing.hostAccountScope
    const normalizedScope = rawScope && Object.keys(rawScope).length > 0 ? rawScope : undefined
    const nextPrompt =
      patch.prompt !== undefined ? normalizeProjectPrompt(patch.prompt) : existing.prompt
    const updated: ProjectRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      prompt: nextPrompt,
      localDirs: patch.localDirs !== undefined ? patch.localDirs : existing.localDirs,
      localFiles: patch.localFiles !== undefined ? patch.localFiles : existing.localFiles,
      hostIds: patch.hostIds !== undefined ? patch.hostIds : existing.hostIds,
      hostAccountScope: normalizedScope,
      updatedAt: Date.now()
    }
    if (updated.prompt === undefined) delete updated.prompt
    this.db
      .prepare(
        `UPDATE projects SET name = ?, prompt = ?, local_dirs_json = ?, local_files_json = ?, host_ids_json = ?, host_account_scope_json = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        updated.name,
        updated.prompt ?? '',
        JSON.stringify(updated.localDirs),
        JSON.stringify(updated.localFiles),
        JSON.stringify(updated.hostIds),
        JSON.stringify(updated.hostAccountScope ?? {}),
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
          JSON.stringify(updated.localDirs),
          JSON.stringify(updated.localFiles),
          JSON.stringify(updated.hostIds),
          JSON.stringify(updated.hostAccountScope ?? {}),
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
    if (this.listThreads().some((thread) => thread.projectId === projectId)) {
      return { deleted: false, reason: 'not-empty' }
    }
    const res = this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
    return Number(res.changes) > 0
      ? { deleted: true }
      : { deleted: false, reason: 'not-found' }
  }

  toggleProjectPin(projectId: string): ProjectRecord | null {
    const now = Date.now()
    this.db
      .prepare(
        'UPDATE projects SET is_pinned = CASE WHEN is_pinned = 1 THEN 0 ELSE 1 END, updated_at = ? WHERE id = ?'
      )
      .run(now, projectId)
    return this.listProjects().find((p) => p.id === projectId) ?? null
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
      project: this.listProjects().find((p) => p.id === projectId) ?? null,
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
         FROM host_folders
         ORDER BY name ASC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      parentId: row.parent_id ? String(row.parent_id) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }))
  }

  insertFolder(folder: HostFolder): HostFolder {
    this.db
      .prepare(
        `INSERT INTO host_folders (id, name, parent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(folder.id, folder.name, folder.parentId, folder.createdAt, folder.updatedAt)
    return folder
  }

  updateFolder(
    folderId: string,
    patch: { name?: string; parentId?: string | null }
  ): HostFolder | null {
    const existing = this.listFolders().find((folder) => folder.id === folderId)
    if (!existing) return null
    const nextName = patch.name !== undefined ? patch.name.trim() || existing.name : existing.name
    const nextParentId = patch.parentId !== undefined ? patch.parentId : existing.parentId
    const updatedAt = Date.now()
    this.db
      .prepare('UPDATE host_folders SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextParentId, updatedAt, folderId)
    return this.listFolders().find((folder) => folder.id === folderId) ?? null
  }

  deleteFolder(folderId: string): boolean {
    const res = this.db.prepare('DELETE FROM host_folders WHERE id = ?').run(folderId)
    return Number(res.changes) > 0
  }

  listHosts(): HostRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, alias, hostname, port, username, folder_id, auth_method, accounts_json, addresses_json, jump_chains_json, notes_gzip, is_pinned, last_used_at, created_at, updated_at
         FROM hosts
         ORDER BY last_used_at DESC, updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map((row) => {
      const rawAccounts = JSON.parse(String(row.accounts_json || '[]')) as HostAccount[]
      const accounts = rawAccounts.map((acc) => ({
        ...acc,
        authMethod: normalizeAuthMethod(acc.authMethod)
      }))
      const addresses = JSON.parse(String(row.addresses_json || '[]')) as HostAddress[]
      const jumpChains = JSON.parse(String(row.jump_chains_json || '[]')) as JumpChain[]
      const notes = this.decodeHostNotes(row.notes_gzip)
      return {
        id: String(row.id),
        alias: String(row.alias),
        hostname: String(row.hostname),
        port: Number(row.port),
        username: String(row.username),
        folderId: row.folder_id ? String(row.folder_id) : null,
        ...(notes ? { notes } : {}),
        authMethod: normalizeAuthMethod(row.auth_method),
        accounts: accounts.length > 0 ? accounts : undefined,
        addresses: addresses.length > 0 ? addresses : undefined,
        jumpChains: jumpChains.length > 0 ? jumpChains : undefined,
        isPinned: Boolean(row.is_pinned),
        activeSubAgentCount: 0,
        lastUsedAt: Number(row.last_used_at || row.updated_at),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
  }

  insertHost(host: HostRecord): HostRecord {
    const notes = normalizeHostNotes(host.notes)
    const notesError = getHostNotesValidationError(notes)
    if (notesError) throw new Error(notesError)
    this.db
      .prepare(
        `INSERT INTO hosts (id, alias, hostname, port, username, folder_id, auth_method, accounts_json, addresses_json, jump_chains_json, notes_gzip, is_pinned, last_used_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        host.id,
        host.alias,
        host.hostname,
        host.port,
        host.username,
        host.folderId,
        host.authMethod,
        JSON.stringify(host.accounts ?? []),
        JSON.stringify(host.addresses ?? []),
        JSON.stringify(host.jumpChains ?? []),
        notes ? gzipSync(Buffer.from(notes, 'utf8')) : null,
        host.isPinned ? 1 : 0,
        host.lastUsedAt,
        host.createdAt,
        host.updatedAt
      )
    return host
  }

  updateHost(hostId: string, patch: Partial<CreateHostInput>): HostRecord | null {
    const existing = this.listHosts().find((h) => h.id === hostId)
    if (!existing) return null
    const now = Date.now()
    const nextAccounts = patch.accounts !== undefined ? patch.accounts : existing.accounts
    const nextAddresses = patch.addresses !== undefined ? patch.addresses : existing.addresses
    const nextJumpChains = patch.jumpChains !== undefined ? patch.jumpChains : existing.jumpChains
    const nextFolderId = patch.folderId !== undefined ? patch.folderId : existing.folderId
    const nextNotes =
      patch.notes !== undefined ? normalizeHostNotes(patch.notes) : existing.notes ?? ''
    this.db
      .prepare(
        `UPDATE hosts
         SET alias = ?, hostname = ?, port = ?, username = ?, folder_id = ?, auth_method = ?, accounts_json = ?, addresses_json = ?, jump_chains_json = ?, notes_gzip = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.alias !== undefined ? patch.alias : existing.alias,
        patch.hostname !== undefined ? patch.hostname : existing.hostname,
        patch.port !== undefined ? patch.port : existing.port,
        patch.username !== undefined ? patch.username : existing.username,
        nextFolderId,
        patch.authMethod !== undefined ? patch.authMethod : existing.authMethod,
        JSON.stringify(nextAccounts ?? []),
        JSON.stringify(nextAddresses ?? []),
        JSON.stringify(nextJumpChains ?? []),
        this.encodeHostNotes(nextNotes),
        now,
        hostId
      )
    return this.listHosts().find((h) => h.id === hostId) ?? null
  }

  private decodeHostNotes(value: unknown): string {
    if (!(value instanceof Uint8Array) || value.byteLength === 0) return ''
    try {
      return normalizeHostNotes(gunzipSync(Buffer.from(value)).toString('utf8'))
    } catch {
      return ''
    }
  }

  private encodeHostNotes(value: string | null | undefined): Buffer | null {
    const notes = normalizeHostNotes(value)
    const notesError = getHostNotesValidationError(notes)
    if (notesError) throw new Error(notesError)
    return notes ? gzipSync(Buffer.from(notes, 'utf8')) : null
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

  listThreads(): ThreadRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, project_id, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, model_id, reasoning_effort, model_changes_json, is_pinned, is_unread, is_archived, archived_at, archive_reason, deleted_at, storage_bytes, last_accessed_at, created_at, updated_at
         FROM threads
         ORDER BY is_pinned DESC, updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map((row) => {
      const scope = JSON.parse(String(row.host_account_scope_json || '{}')) as Record<
        string,
        string[]
      >
      return {
        id: String(row.id),
        title: String(row.title),
        projectId: row.project_id ? String(row.project_id) : null,
        localDirs: JSON.parse(String(row.local_dirs_json || '[]')) as string[],
        localFiles: JSON.parse(String(row.local_files_json || '[]')) as string[],
        hostIds: JSON.parse(String(row.host_ids_json)) as string[],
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
    })
  }

  insertThread(thread: ThreadRecord): ThreadRecord {
    this.db
      .prepare(
        `INSERT INTO threads (id, title, project_id, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, model_id, reasoning_effort, model_changes_json, is_pinned, is_unread, is_archived, archived_at, archive_reason, deleted_at, storage_bytes, last_accessed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        thread.id,
        thread.title,
        thread.projectId,
        JSON.stringify(thread.localDirs),
        JSON.stringify(thread.localFiles ?? []),
        JSON.stringify(thread.hostIds),
        JSON.stringify(thread.hostAccountScope ?? {}),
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
      const project = this.listProjects().find((item) => item.id === thread.projectId)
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
    const threads = this.listThreads()
    const existing = threads.find((t) => t.id === threadId)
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
          nextTitle,
          nextProjectId,
          JSON.stringify(nextLocalDirs),
          JSON.stringify(nextLocalFiles),
          JSON.stringify(nextHostIds),
          JSON.stringify(nextHostAccountScope ?? {}),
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
      return this.listThreads().find((t) => t.id === threadId) ?? null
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
        projects, threads, [existing], nextProjectId, new Map([[threadId, nextScope]])
      )
      for (const [id, scope] of changes) this.applyProjectScope(id, scope)
      persistThread()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.listThreads().find((t) => t.id === threadId) ?? null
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
           session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
           running, exit_code, transcript, created_at, last_activity_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           thread_id = excluded.thread_id,
           kind = excluded.kind,
           host_id = excluded.host_id,
           host_alias = excluded.host_alias,
           command = excluded.command,
           cwd = excluded.cwd,
           tty = excluded.tty,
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
        snapshot.hostAlias,
        snapshot.command,
        snapshot.cwd ?? null,
        snapshot.tty ? 1 : 0,
        snapshot.running ? 1 : 0,
        snapshot.exitCode,
        snapshot.transcript,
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
        `SELECT session_id, thread_id, kind, host_id, host_alias, command, cwd, tty,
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
      hostAlias: String(row.host_alias || ''),
      command: String(row.command || ''),
      cwd: row.cwd ? String(row.cwd) : undefined,
      tty: Boolean(row.tty),
      running: Boolean(row.running),
      exitCode:
        row.exit_code === null || row.exit_code === undefined
          ? null
          : Number(row.exit_code),
      transcript: Buffer.from(row.transcript as Uint8Array).toString('utf8'),
      createdAt: Number(row.created_at),
      lastActivityAt: Number(row.last_activity_at)
    }
  }

  setThreadAutoTitle(threadId: string, title: string, round: number): ThreadRecord | null {
    const res = this.db
      .prepare('UPDATE threads SET title = ?, title_auto_round = ? WHERE id = ?')
      .run(title, round, threadId)
    if (Number(res.changes) === 0) return null
    return this.listThreads().find((t) => t.id === threadId) ?? null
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
      ...(row.project_name ? { projectName: row.project_name } : {}),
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
        scope.projectName ?? null,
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

  reclaimSpace(): void {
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
    const source = this.listThreads().find((thread) => thread.id === threadId)
    if (!source) return null

    const now = Date.now()
    const forkedThread: ThreadRecord = {
      ...source,
      id: `thread-${randomUUID().slice(0, 8)}`,
      title: `${source.title} (分支)`,
      isPinned: false,
      isUnread: false,
      isArchived: false,
      activeSubAgentCount: 0,
      createdAt: now,
      updatedAt: now
    }
    const forkedMessages: ChatMessage[] = this.listMessagesByThread(threadId).map(
      (message, index) => ({
        ...message,
        id: `msg-${randomUUID().slice(0, 8)}`,
        threadId: forkedThread.id,
        createdAt: now + index + 1
      })
    )
    const sourceSummary = this.getContextSummary(threadId)

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.insertThread(forkedThread)
      for (const message of forkedMessages) {
        this.upsertMessage(message)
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
      this.db.exec('ROLLBACK')
      throw error
    }

    const persisted = this.listThreads().find((thread) => thread.id === forkedThread.id) ?? forkedThread
    return { thread: persisted, messages: forkedMessages }
  }

  replaceLastUserMessageForEdit(
    threadId: string,
    targetMessageId: string,
    replacementMessages: ChatMessage[]
  ): { thread: ThreadRecord; messages: ChatMessage[] } | null {
    const source = this.listThreads().find((thread) => thread.id === threadId)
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

    const persisted = this.listThreads().find((thread) => thread.id === threadId) ?? source
    return { thread: persisted, messages: updatedMessages }
  }

  listMessagesByThread(threadId: string): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, role, parts_json, parts_codec, parts_blob, created_at, completed_at, is_streaming, status
         FROM messages
         WHERE thread_id = ?
         ORDER BY created_at ASC`
      )
      .all(threadId) as Array<Record<string, unknown>>

    return rows.map((row) => ({
      id: String(row.id),
      threadId: String(row.thread_id),
      role: row.role as ChatMessage['role'],
      parts: this.decodeMessageParts(row),
      createdAt: Number(row.created_at),
      ...(row.completed_at !== null && row.completed_at !== undefined
        ? { completedAt: Number(row.completed_at) }
        : {}),
      isStreaming: Number(row.is_streaming ?? 0) === 1
      ,...(row.status === 'completed' || row.status === 'failed'
        ? { status: row.status as ChatMessage['status'] }
        : {})
    }))
  }

  private decodeMessageParts(row: Record<string, unknown>): MessagePart[] {
    const codec = String(row.parts_codec ?? 'json')
    if (codec === 'zstd') {
      if (!(row.parts_blob instanceof Uint8Array)) return []
      return JSON.parse(
        zstdDecompressSync(Buffer.from(row.parts_blob)).toString('utf8')
      ) as MessagePart[]
    }
    const json = String(row.parts_json ?? '')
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
        JSON.stringify(message.parts),
        message.createdAt,
        message.completedAt ?? null,
        message.isStreaming ? 1 : 0,
        message.status ?? null
      )
    this.db
      .prepare('UPDATE threads SET updated_at = ?, last_accessed_at = ? WHERE id = ?')
      .run(now, now, message.threadId)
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
      const json = String(row.parts_json ?? '')
      if (Buffer.byteLength(json, 'utf8') < minBytes) continue
      const blob = zstdCompressSync(Buffer.from(json, 'utf8'))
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

  listSubAgents(): SubAgentRun[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, title, role, host_id, host_alias, model_id, model_label, status, steps_json, result_summary, messages_json, started_at, updated_at
         FROM subagent_runs
         ORDER BY updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map((row) => ({
      id: String(row.id),
      threadId: String(row.thread_id),
      title: String(row.title),
      ...(row.role ? { role: String(row.role) } : {}),
      hostId: String(row.host_id),
      hostAlias: String(row.host_alias),
      ...(row.model_id ? { modelId: String(row.model_id) } : {}),
      ...(row.model_label ? { modelLabel: String(row.model_label) } : {}),
      status: row.status as SubAgentRun['status'],
      steps: JSON.parse(String(row.steps_json)) as SubAgentStep[],
      ...(row.result_summary ? { resultSummary: String(row.result_summary) } : {}),
      messages: row.messages_json
        ? (JSON.parse(String(row.messages_json)) as SubAgentMessage[])
        : [],
      startedAt: Number(row.started_at),
      updatedAt: Number(row.updated_at)
    }))
  }

  upsertSubAgent(run: SubAgentRun): void {
    this.db
      .prepare(
        `INSERT INTO subagent_runs (id, thread_id, title, role, host_id, host_alias, model_id, model_label, status, steps_json, result_summary, messages_json, started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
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
        run.title,
        run.role ?? null,
        run.hostId,
        run.hostAlias,
        run.modelId ?? null,
        run.modelLabel ?? null,
        run.status,
        JSON.stringify(run.steps),
        run.resultSummary ?? null,
        JSON.stringify(run.messages ?? []),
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
      hostAlias: String(row.host_alias),
      timestamp: String(row.timestamp_label),
      command: String(row.command),
      summary: String(row.summary),
      category: row.category as AuditLogEntry['category'],
      status: row.status as AuditLogEntry['status'],
      sessionId: row.session_id ? String(row.session_id) : undefined,
      outputPreview: row.output_preview ? String(row.output_preview) : undefined,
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
        return gunzipSync(readFileSync(filePath)).toString('utf8')
      } catch {
        // Fall through to inline output/preview when an externalized file is missing.
      }
    }
    if (row.output_gzip instanceof Uint8Array) {
      try {
        return gunzipSync(Buffer.from(row.output_gzip)).toString('utf8')
      } catch {
        // Fall through to the preview when no inline output is stored.
      }
    }
    return row.output_preview ? String(row.output_preview) : null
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
      const metadata = [row.host_alias, row.command, row.summary]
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
    if (
      entry.threadId &&
      compressedOutput &&
      (outputSize ?? 0) >= AUDIT_OUTPUT_EXTERNALIZE_THRESHOLD_BYTES
    ) {
      try {
        const auditArtifactsDir = join(getSessionArtifactsDir(entry.threadId), 'audit')
        mkdirSync(auditArtifactsDir, { recursive: true, mode: 0o700 })
        outputPath = `artifacts/audit/${entry.id}.gz`
        writeFileSync(join(getSessionResourceDir(entry.threadId), outputPath), compressedOutput)
        storedOutput = null
      } catch {
        outputPath = null
        storedOutput = compressedOutput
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
        entry.hostAlias,
        entry.timestamp,
        entry.command,
        entry.summary,
        entry.category,
        entry.status,
        entry.sessionId ?? null,
        entry.outputPreview ?? null,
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
      .run(key, valueJson, Date.now())
  }

  getSettings(): AppSettings {
    const row = this.db
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get('app_settings') as { value_json?: string } | undefined

    if (!row?.value_json) {
      return { ...DEFAULT_APP_SETTINGS }
    }
    const stored = JSON.parse(row.value_json) as Partial<AppSettings>
    const merged: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...stored
    }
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
    return row?.value_json ?? null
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
      summaryText: String(row.summary_text),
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
      .run(threadId, prefixHash, summaryText, compactedMessageCount, estimatedTokens, Date.now())
  }
}
