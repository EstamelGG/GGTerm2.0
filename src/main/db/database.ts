import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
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
  SubAgentMessage,
  SubAgentRun,
  SubAgentStep,
  ThreadRecord
} from '@shared/types'
import { DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { resolveModelContextWindow } from '@shared/context-window'
import { buildFolderPath } from '@shared/host-utils'
import { normalizeReasoningEffort } from '@shared/reasoning-effort'
import {
  mergeResourceScopes,
  removeExclusiveResources,
  resourceScopesEqual,
  type ResourceScope
} from '@shared/resource-scope'
import { SCHEMA_SQL } from './schema'
import { ExecTranscript, isPythonRepl } from '../shell/exec-transcript'

const LEGACY_FONT_SIZE_MAP: Record<string, AppSettings['fontSize']> = {
  compact: 'standard',
  default: 'standard',
  xlarge: 'large'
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

function normalizeFontSize(value: string): AppSettings['fontSize'] {
  if (value === 'small' || value === 'standard' || value === 'large') return value
  return LEGACY_FONT_SIZE_MAP[value] ?? 'standard'
}

export class GGTermDatabase {
  private readonly db: DatabaseSync

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.db.exec(SCHEMA_SQL)
    this.migrateColumns()
    this.purgeSampleData()
  }

  private ensureColumns(table: string, columns: readonly [name: string, definition: string][]): void {
    const existing = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    const names = new Set(existing.map((c) => c.name))
    for (const [name, definition] of columns) {
      if (!names.has(name)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
      }
    }
  }

  private migrateColumns(): void {
    this.ensureColumns('hosts', [
      ['folder_id', 'TEXT'],
      ['last_used_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['accounts_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['addresses_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['jump_chains_json', "TEXT NOT NULL DEFAULT '[]'"]
    ])
    this.ensureColumns('projects', [
      ['local_files_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['host_account_scope_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['is_archived', 'INTEGER NOT NULL DEFAULT 0']
    ])
    this.ensureColumns('subagent_runs', [
      ['role', 'TEXT'],
      ['model_id', 'TEXT'],
      ['model_label', 'TEXT'],
      ['result_summary', 'TEXT'],
      ['messages_json', "TEXT NOT NULL DEFAULT '[]'"]
    ])
    this.ensureColumns('threads', [
      ['project_id', 'TEXT'],
      ['local_dirs_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['local_files_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['host_account_scope_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['is_unread', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_archived', 'INTEGER NOT NULL DEFAULT 0'],
      ['model_id', 'TEXT'],
      ['reasoning_effort', 'TEXT'],
      ['title_auto_round', 'INTEGER NOT NULL DEFAULT 0']
    ])
    this.ensureColumns('audit_logs', [
      ['message_id', 'TEXT'],
      ['tool_call_id', 'TEXT'],
      ['output_gzip', 'BLOB'],
      ['output_size', 'INTEGER']
    ])
    this.ensureColumns('messages', [
      ['completed_at', 'INTEGER'],
      ['is_streaming', 'INTEGER NOT NULL DEFAULT 0']
    ])
  }

  private purgeSampleData(): void {
    const sampleFolderIds = [
      'folder-prod',
      'folder-prod-east',
      'folder-prod-gw',
      'folder-prod-db',
      'folder-prod-k8s',
      'folder-staging'
    ]

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare(
          `DELETE FROM audit_logs
           WHERE is_sample = 1
              OR id LIKE 'sample-audit-%'
              OR host_id LIKE 'sample-host-%'
              OR thread_id LIKE 'sample-thread-%'`
        )
        .run()
      this.db
        .prepare(
          `DELETE FROM subagent_runs
           WHERE is_sample = 1
              OR id LIKE 'sample-sa-%'
              OR thread_id LIKE 'sample-thread-%'`
        )
        .run()
      this.db
        .prepare(
          `DELETE FROM messages
           WHERE thread_id LIKE 'sample-thread-%'
              OR id LIKE 'sample-msg-%'
              OR id LIKE 'sample-rl-%'`
        )
        .run()
      this.db
        .prepare("DELETE FROM context_summaries WHERE thread_id LIKE 'sample-thread-%'")
        .run()
      this.db
        .prepare(
          "DELETE FROM threads WHERE is_sample = 1 OR id LIKE 'sample-thread-%'"
        )
        .run()
      this.db
        .prepare(
          "DELETE FROM projects WHERE is_sample = 1 OR id LIKE 'sample-proj-%'"
        )
        .run()
      this.db
        .prepare("DELETE FROM hosts WHERE is_sample = 1 OR id LIKE 'sample-host-%'")
        .run()
      const deleteFolder = this.db.prepare('DELETE FROM host_folders WHERE id = ?')
      for (const folderId of sampleFolderIds) {
        deleteFolder.run(folderId)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, is_pinned, is_archived, is_sample, created_at, updated_at
         FROM projects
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
        name: String(row.name),
        localDirs: JSON.parse(String(row.local_dirs_json)) as string[],
        localFiles: JSON.parse(String(row.local_files_json || '[]')) as string[],
        hostIds: JSON.parse(String(row.host_ids_json)) as string[],
        hostAccountScope: Object.keys(scope).length > 0 ? scope : undefined,
        isPinned: Boolean(row.is_pinned),
        isArchived: Boolean(row.is_archived),
        isSample: Boolean(row.is_sample),
        activeSubAgentCount: 0,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
  }

  insertProject(project: ProjectRecord): ProjectRecord {
    this.db
      .prepare(
        `INSERT INTO projects (id, name, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, is_pinned, is_sample, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        project.name,
        JSON.stringify(project.localDirs),
        JSON.stringify(project.localFiles ?? []),
        JSON.stringify(project.hostIds),
        JSON.stringify(project.hostAccountScope ?? {}),
        project.isPinned ? 1 : 0,
        project.isSample ? 1 : 0,
        project.createdAt,
        project.updatedAt
      )
    return project
  }

  updateProject(
    projectId: string,
    patch: {
      name?: string
      localDirs?: string[]
      localFiles?: string[]
      hostIds?: string[]
      hostAccountScope?: Record<string, string[]>
    }
  ): ProjectRecord | null {
    const existing = this.listProjects().find((p) => p.id === projectId)
    if (!existing) return null
    const rawScope =
      patch.hostAccountScope !== undefined ? patch.hostAccountScope : existing.hostAccountScope
    const normalizedScope = rawScope && Object.keys(rawScope).length > 0 ? rawScope : undefined
    const updated: ProjectRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      localDirs: patch.localDirs !== undefined ? patch.localDirs : existing.localDirs,
      localFiles: patch.localFiles !== undefined ? patch.localFiles : existing.localFiles,
      hostIds: patch.hostIds !== undefined ? patch.hostIds : existing.hostIds,
      hostAccountScope: normalizedScope,
      updatedAt: Date.now()
    }
    this.db
      .prepare(
        `UPDATE projects SET name = ?, local_dirs_json = ?, local_files_json = ?, host_ids_json = ?, host_account_scope_json = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        updated.name,
        JSON.stringify(updated.localDirs),
        JSON.stringify(updated.localFiles),
        JSON.stringify(updated.hostIds),
        JSON.stringify(updated.hostAccountScope ?? {}),
        updated.updatedAt,
        projectId
      )
    return updated
  }

  private projectScope(project: ProjectRecord): ResourceScope {
    return {
      localDirs: project.localDirs,
      localFiles: project.localFiles,
      hostIds: project.hostIds,
      hostAccountScope: project.hostAccountScope
    }
  }

  private threadScope(thread: ThreadRecord): ResourceScope {
    return {
      localDirs: thread.localDirs,
      localFiles: thread.localFiles,
      hostIds: thread.hostIds,
      hostAccountScope: thread.hostAccountScope
    }
  }

  private applyProjectScope(projectId: string, scope: ResourceScope): ProjectRecord | null {
    return this.updateProject(projectId, {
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
    const ids = Array.from(new Set(threadIds))
    const projects = this.listProjects()
    if (targetProjectId && !projects.some((project) => project.id === targetProjectId)) {
      return null
    }
    const allThreads = this.listThreads()
    const selectedThreads = ids
      .map((id) => allThreads.find((thread) => thread.id === id))
      .filter((thread): thread is ThreadRecord => Boolean(thread))
    const moving = selectedThreads.filter((thread) => thread.projectId !== targetProjectId)
    if (moving.length === 0) return { threads: selectedThreads, projects: [] }

    const movingIds = new Set(moving.map((thread) => thread.id))
    const remainingThreads = allThreads.filter((thread) => !movingIds.has(thread.id))
    const changedProjectIds = new Set<string>()
    const sourceProjectIds = new Set(
      moving
        .map((thread) => thread.projectId)
        .filter((projectId): projectId is string => Boolean(projectId))
    )
    const now = Date.now()

    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const sourceProjectId of sourceProjectIds) {
        const sourceProject = this.listProjects().find((project) => project.id === sourceProjectId)
        if (!sourceProject) continue
        const leaving = moving.filter((thread) => thread.projectId === sourceProjectId)
        const remaining = remainingThreads.filter(
          (thread) => thread.projectId === sourceProjectId
        )
        const nextScope = removeExclusiveResources(
          this.projectScope(sourceProject),
          leaving.map((thread) => this.threadScope(thread)),
          remaining.map((thread) => this.threadScope(thread))
        )
        if (!resourceScopesEqual(this.projectScope(sourceProject), nextScope)) {
          this.applyProjectScope(sourceProjectId, nextScope)
          changedProjectIds.add(sourceProjectId)
        }
      }

      if (targetProjectId) {
        const targetProject = this.listProjects().find(
          (project) => project.id === targetProjectId
        )
        if (!targetProject) throw new Error(`项目不存在：${targetProjectId}`)
        const nextScope = mergeResourceScopes(
          this.projectScope(targetProject),
          moving.map((thread) => this.threadScope(thread))
        )
        if (!resourceScopesEqual(this.projectScope(targetProject), nextScope)) {
          this.applyProjectScope(targetProjectId, nextScope)
          changedProjectIds.add(targetProjectId)
        }
      }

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
      threads: this.listThreads().filter((thread) => ids.includes(thread.id)),
      projects: this.listProjects().filter((project) => changedProjectIds.has(project.id))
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
        .prepare('UPDATE threads SET is_archived = 1, is_pinned = 0 WHERE project_id = ?')
        .run(projectId)
    } else {
      this.db
        .prepare('UPDATE projects SET is_archived = 0, updated_at = ? WHERE id = ?')
        .run(now, projectId)
    }
    return {
      project: this.listProjects().find((p) => p.id === projectId) ?? null,
      archivedThreadIds
    }
  }

  archiveInactiveThreads(cutoff: number): string[] {
    const rows = this.db
      .prepare(
        'SELECT id FROM threads WHERE is_archived = 0 AND is_pinned = 0 AND updated_at < ?'
      )
      .all(cutoff) as Array<{ id: string }>
    if (rows.length === 0) return []
    this.db
      .prepare(
        'UPDATE threads SET is_archived = 1, is_pinned = 0 WHERE is_archived = 0 AND is_pinned = 0 AND updated_at < ?'
      )
      .run(cutoff)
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
        `SELECT id, alias, hostname, port, username, group_name, folder_id, auth_method, accounts_json, addresses_json, jump_chains_json, is_pinned, is_sample, last_used_at, created_at, updated_at
         FROM hosts
         ORDER BY last_used_at DESC, updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>

    return rows.map((row) => {
      const rawAccounts = JSON.parse(String(row.accounts_json || '[]')) as HostAccount[]
      const accounts = rawAccounts.map((acc) => ({
        ...acc,
        authMethod: (acc.authMethod === 'password' ? 'password' : 'key') as HostAccount['authMethod']
      }))
      const addresses = JSON.parse(String(row.addresses_json || '[]')) as HostAddress[]
      const jumpChains = JSON.parse(String(row.jump_chains_json || '[]')) as JumpChain[]
      return {
        id: String(row.id),
        alias: String(row.alias),
        hostname: String(row.hostname),
        port: Number(row.port),
        username: String(row.username),
        groupName: String(row.group_name),
        folderId: row.folder_id ? String(row.folder_id) : null,
        authMethod: row.auth_method === 'password' ? 'password' : 'key',
        accounts: accounts.length > 0 ? accounts : undefined,
        addresses: addresses.length > 0 ? addresses : undefined,
        jumpChains: jumpChains.length > 0 ? jumpChains : undefined,
        isPinned: Boolean(row.is_pinned),
        isSample: Boolean(row.is_sample),
        activeSubAgentCount: 0,
        lastUsedAt: Number(row.last_used_at || row.updated_at),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
  }

  insertHost(host: HostRecord): HostRecord {
    const resolvedGroupName = host.folderId
      ? this.resolveFolderGroupName(host.folderId)
      : host.groupName
    const stored: HostRecord = { ...host, groupName: resolvedGroupName }
    this.db
      .prepare(
        `INSERT INTO hosts (id, alias, hostname, port, username, group_name, folder_id, auth_method, accounts_json, addresses_json, jump_chains_json, is_pinned, is_sample, last_used_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        stored.id,
        stored.alias,
        stored.hostname,
        stored.port,
        stored.username,
        stored.groupName,
        stored.folderId,
        stored.authMethod,
        JSON.stringify(stored.accounts ?? []),
        JSON.stringify(stored.addresses ?? []),
        JSON.stringify(stored.jumpChains ?? []),
        stored.isPinned ? 1 : 0,
        stored.isSample ? 1 : 0,
        stored.lastUsedAt,
        stored.createdAt,
        stored.updatedAt
      )
    return stored
  }

  private resolveFolderGroupName(folderId: string | null): string {
    return buildFolderPath(this.listFolders(), folderId, '未分组')
  }

  updateHost(
    hostId: string,
    patch: Partial<{
      alias: string
      hostname: string
      port: number
      username: string
      groupName: string
      folderId: string | null
      authMethod: HostRecord['authMethod']
      accounts: HostAccount[]
      addresses: HostAddress[]
      jumpChains: JumpChain[]
    }>
  ): HostRecord | null {
    const existing = this.listHosts().find((h) => h.id === hostId)
    if (!existing) return null
    const now = Date.now()
    const nextAccounts = patch.accounts !== undefined ? patch.accounts : existing.accounts
    const nextAddresses = patch.addresses !== undefined ? patch.addresses : existing.addresses
    const nextJumpChains = patch.jumpChains !== undefined ? patch.jumpChains : existing.jumpChains
    const nextFolderId = patch.folderId !== undefined ? patch.folderId : existing.folderId
    const nextGroupName =
      patch.folderId !== undefined
        ? this.resolveFolderGroupName(nextFolderId)
        : patch.groupName !== undefined
          ? patch.groupName
          : existing.groupName
    this.db
      .prepare(
        `UPDATE hosts
         SET alias = ?, hostname = ?, port = ?, username = ?, group_name = ?, folder_id = ?, auth_method = ?, accounts_json = ?, addresses_json = ?, jump_chains_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.alias !== undefined ? patch.alias : existing.alias,
        patch.hostname !== undefined ? patch.hostname : existing.hostname,
        patch.port !== undefined ? patch.port : existing.port,
        patch.username !== undefined ? patch.username : existing.username,
        nextGroupName,
        nextFolderId,
        patch.authMethod !== undefined ? patch.authMethod : existing.authMethod,
        JSON.stringify(nextAccounts ?? []),
        JSON.stringify(nextAddresses ?? []),
        JSON.stringify(nextJumpChains ?? []),
        now,
        hostId
      )
    return this.listHosts().find((h) => h.id === hostId) ?? null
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
      .prepare('UPDATE hosts SET folder_id = ?, group_name = ?, updated_at = ? WHERE id = ?')
      .run(folderId, this.resolveFolderGroupName(folderId), now, hostId)
    return this.listHosts().find((h) => h.id === hostId) ?? null
  }

  listThreads(): ThreadRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, project_id, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, model_id, reasoning_effort, is_pinned, is_unread, is_archived, is_sample, created_at, updated_at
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
        ...(row.reasoning_effort
          ? { reasoningEffort: normalizeReasoningEffort(String(row.reasoning_effort)) }
          : {}),
        isPinned: Boolean(row.is_pinned),
        isUnread: Boolean(row.is_unread),
        isArchived: Boolean(row.is_archived),
        isSample: Boolean(row.is_sample),
        activeSubAgentCount: 0,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      }
    })
  }

  insertThread(thread: ThreadRecord): ThreadRecord {
    this.db
      .prepare(
        `INSERT INTO threads (id, title, project_id, local_dirs_json, local_files_json, host_ids_json, host_account_scope_json, model_id, reasoning_effort, is_pinned, is_unread, is_archived, is_sample, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        thread.isPinned ? 1 : 0,
        thread.isUnread ? 1 : 0,
        thread.isArchived ? 1 : 0,
        thread.isSample ? 1 : 0,
        thread.createdAt,
        thread.updatedAt
      )
    if (thread.projectId) {
      const project = this.listProjects().find((item) => item.id === thread.projectId)
      if (project) {
        const nextScope = mergeResourceScopes(this.projectScope(project), [
          this.threadScope(thread)
        ])
        if (!resourceScopesEqual(this.projectScope(project), nextScope)) {
          this.applyProjectScope(project.id, nextScope)
        }
      }
    }
    return thread
  }

  updateThread(
    threadId: string,
    patch: Partial<{
      title: string
      projectId: string | null
      localDirs: string[]
      localFiles: string[]
      hostIds: string[]
      hostAccountScope: Record<string, string[]> | null
      modelId: string
      reasoningEffort: string
      isPinned: boolean
      isUnread: boolean
      isArchived: boolean
    }>
  ): ThreadRecord | null {
    const existing = this.listThreads().find((t) => t.id === threadId)
    if (!existing) return null
    const isMovingProject =
      patch.projectId !== undefined && patch.projectId !== existing.projectId
    if (
      isMovingProject &&
      patch.projectId &&
      !this.listProjects().some((project) => project.id === patch.projectId)
    ) {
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
    const nextPinned = patch.isPinned !== undefined ? patch.isPinned : existing.isPinned
    const nextUnread = patch.isUnread !== undefined ? patch.isUnread : Boolean(existing.isUnread)
    const nextArchived = patch.isArchived !== undefined ? patch.isArchived : Boolean(existing.isArchived)
    const shouldTouchTime = patch.title !== undefined || patch.projectId !== undefined
    const nextUpdatedAt = shouldTouchTime ? Date.now() : existing.updatedAt

    const persistThread = () => {
      this.db
        .prepare(
          `UPDATE threads
           SET title = ?, project_id = ?, local_dirs_json = ?, local_files_json = ?, host_ids_json = ?, host_account_scope_json = ?, model_id = ?, reasoning_effort = ?, is_pinned = ?, is_unread = ?, is_archived = ?, updated_at = ?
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
          nextPinned ? 1 : 0,
          nextUnread ? 1 : 0,
          nextArchived ? 1 : 0,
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
      if (existing.projectId) {
        const sourceProject = this.listProjects().find(
          (project) => project.id === existing.projectId
        )
        if (sourceProject) {
          const remaining = this.listThreads().filter(
            (thread) => thread.projectId === existing.projectId && thread.id !== threadId
          )
          const sourceScope = removeExclusiveResources(
            this.projectScope(sourceProject),
            [this.threadScope(existing)],
            remaining.map((thread) => this.threadScope(thread))
          )
          if (!resourceScopesEqual(this.projectScope(sourceProject), sourceScope)) {
            this.applyProjectScope(sourceProject.id, sourceScope)
          }
        }
      }
      if (nextProjectId) {
        const targetProject = this.listProjects().find(
          (project) => project.id === nextProjectId
        )
        if (!targetProject) throw new Error(`项目不存在：${nextProjectId}`)
        const targetScope = mergeResourceScopes(this.projectScope(targetProject), [nextScope])
        if (!resourceScopesEqual(this.projectScope(targetProject), targetScope)) {
          this.applyProjectScope(targetProject.id, targetScope)
        }
      }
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

  getExecSessionHistory(
    sessionId: string
  ): (ExecSessionSnapshotRecord & { recovered?: boolean }) | null {
    const saved = this.getExecSessionSnapshot(sessionId)
    if (saved?.transcript && (saved.tty || !isPythonRepl(saved.command))) return saved
    const restored = this.recoverExecSession(sessionId, saved?.transcript ? saved : undefined)
    return restored ? { ...restored, recovered: true } : saved
  }

  /** Older conversations may only have output chunks on the individual tool calls. */
  private recoverExecSession(
    sessionId: string,
    saved?: ExecSessionSnapshotRecord
  ): ExecSessionSnapshotRecord | null {
    if (!sessionId) return null
    const messages = this.db.prepare(
      `SELECT id, thread_id, parts_json, created_at FROM messages
       WHERE (? IS NULL OR thread_id = ?) AND instr(parts_json, ?) > 0 ORDER BY created_at, rowid`
    )
    const audit = this.db.prepare(
      `SELECT id FROM audit_logs WHERE message_id = ? AND tool_call_id = ? AND output_gzip IS NOT NULL`
    )
    const log = new ExecTranscript(saved?.command)
    let matched = 0
    let record: ExecSessionSnapshotRecord | undefined
    const threadId = saved?.threadId ?? null
    for (const row of messages.iterate(threadId, threadId, sessionId)) {
      // Forked threads may contain copies of the same sequence.
      if (record && record.threadId !== row.thread_id) continue
      const parts = JSON.parse(String(row.parts_json)) as MessagePart[]
      for (const part of parts) {
        if (part.type !== 'execution-badge' && part.type !== 'approval-request') continue
        if (part.execSessionId !== sessionId) continue
        const time = part.startedAt ?? Number(row.created_at)
        record ??= {
          sessionId,
          threadId: String(row.thread_id),
          kind: part.hostId ? 'remote' : 'local',
          hostId: part.hostId ?? '',
          hostAlias: part.hostAlias,
          command: part.toolName === 'exec_command' ? part.command : '',
          tty: false,
          running: false,
          exitCode: null,
          createdAt: time,
          lastActivityAt: time,
          transcript: ''
        }
        record.lastActivityAt = time
        if (part.type === 'execution-badge' && part.exitCode != null) record.exitCode = part.exitCode
        let output = part.liveOutput
        if (!output) continue
        if (output.startsWith('…\n') && part.toolCallId) {
          const match = audit.get(String(row.id), part.toolCallId)
          if (match) output = this.getAuditLogOutput(String(match.id)) ?? output
        }
        if (saved) {
          // Only augment legacy output-only Python logs when every byte matches.
          // Never replace a newer log that already includes input or extra output.
          if (!saved.transcript.startsWith(output, matched)) return null
          matched += output.length
          const marker = sessionId + ' 输入：'
          const index = part.command.indexOf(marker)
          if (
            part.toolName === 'write_stdin' &&
            index >= 0 &&
            (part.status === 'executed' || part.status === 'completed')
          ) {
            const preview = part.command.slice(index + marker.length).replace(/\\n/g, '\n')
            log.noteInput(preview.endsWith('…') ? preview + '\n' : preview)
          }
        }
        log.append(output)
      }
    }
    if (saved) {
      if (matched !== saved.transcript.length || log.offset === matched) return null
      return { ...saved, transcript: log.read().transcript }
    }
    return record && log.offset ? { ...record, transcript: log.read().transcript } : null
  }

  setThreadAutoTitle(threadId: string, title: string, round: number): ThreadRecord | null {
    const res = this.db
      .prepare('UPDATE threads SET title = ?, title_auto_round = ? WHERE id = ?')
      .run(title, round, threadId)
    if (Number(res.changes) === 0) return null
    return this.listThreads().find((t) => t.id === threadId) ?? null
  }

  deleteThread(threadId: string): boolean {
    const result = this.db.prepare('DELETE FROM threads WHERE id = ?').run(threadId)
    if (result.changes) {
      this.db.prepare('DELETE FROM exec_sessions WHERE thread_id = ?').run(threadId)
    }
    return Number(result.changes) > 0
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
      isSample: false,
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
        .prepare('UPDATE threads SET updated_at = ? WHERE id = ?')
        .run(now, threadId)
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
        `SELECT id, thread_id, role, parts_json, created_at, completed_at, is_streaming
         FROM messages
         WHERE thread_id = ?
         ORDER BY created_at ASC`
      )
      .all(threadId) as Array<Record<string, unknown>>

    return rows.map((row) => ({
      id: String(row.id),
      threadId: String(row.thread_id),
      role: row.role as ChatMessage['role'],
      parts: JSON.parse(String(row.parts_json)) as MessagePart[],
      createdAt: Number(row.created_at),
      ...(row.completed_at !== null && row.completed_at !== undefined
        ? { completedAt: Number(row.completed_at) }
        : {}),
      isStreaming: Number(row.is_streaming ?? 0) === 1
    }))
  }

  upsertMessage(message: ChatMessage): void {
    this.db
      .prepare(
        `INSERT INTO messages (id, thread_id, role, parts_json, created_at, completed_at, is_streaming)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           parts_json = excluded.parts_json,
           completed_at = excluded.completed_at,
           is_streaming = excluded.is_streaming`
      )
      .run(
        message.id,
        message.threadId,
        message.role,
        JSON.stringify(message.parts),
        message.createdAt,
        message.completedAt ?? null,
        message.isStreaming ? 1 : 0
      )
    this.db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(Date.now(), message.threadId)
  }

  listSubAgents(): SubAgentRun[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, title, role, host_id, host_alias, model_id, model_label, status, steps_json, result_summary, messages_json, started_at, updated_at, is_sample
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
      updatedAt: Number(row.updated_at),
      isSample: Boolean(row.is_sample)
    }))
  }

  upsertSubAgent(run: SubAgentRun): void {
    this.db
      .prepare(
        `INSERT INTO subagent_runs (id, thread_id, title, role, host_id, host_alias, model_id, model_label, status, steps_json, result_summary, messages_json, started_at, updated_at, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        run.updatedAt,
        run.isSample ? 1 : 0
      )
  }

  listAuditLogs(limit = 100): AuditLogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label, command, summary, category, status, output_preview, output_size, duration_ms, is_sample
         FROM audit_logs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<Record<string, unknown>>

    return rows.map((row) => ({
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
      outputPreview: row.output_preview ? String(row.output_preview) : undefined,
      outputSize:
        row.output_size !== null && row.output_size !== undefined
          ? Number(row.output_size)
          : undefined,
      durationMs: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : undefined,
      isSample: Boolean(row.is_sample)
    }))
  }

  getAuditLogOutput(entryId: string): string | null {
    const row = this.db
      .prepare('SELECT output_gzip, output_preview FROM audit_logs WHERE id = ?')
      .get(entryId) as Record<string, unknown> | undefined
    if (!row) return null
    if (row.output_gzip instanceof Uint8Array) {
      try {
        return gunzipSync(Buffer.from(row.output_gzip)).toString('utf8')
      } catch {
        // Fall through to the legacy preview if a stored blob is unreadable.
      }
    }
    return row.output_preview ? String(row.output_preview) : null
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

    this.db
      .prepare(
        `INSERT INTO audit_logs (id, thread_id, message_id, tool_call_id, host_id, host_alias, timestamp_label, command, summary, category, status, output_preview, output_gzip, output_size, duration_ms, created_at, is_sample)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
           output_preview = excluded.output_preview,
           output_gzip = COALESCE(excluded.output_gzip, audit_logs.output_gzip),
           output_size = COALESCE(excluded.output_size, audit_logs.output_size),
           duration_ms = excluded.duration_ms,
           is_sample = excluded.is_sample`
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
        entry.outputPreview ?? null,
        compressedOutput,
        outputSize ?? null,
        entry.durationMs ?? null,
        createdAt,
        entry.isSample ? 1 : 0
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
    const storedFontSize = (stored as { fontSize?: string }).fontSize
    if (storedFontSize) {
      merged.fontSize = normalizeFontSize(storedFontSize)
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
