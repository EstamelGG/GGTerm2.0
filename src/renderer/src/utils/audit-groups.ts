import { translate } from '@shared/i18n'
import type { AuditLogEntry, ProjectRecord, ThreadRecord } from '@shared/types'
import { formatHostAlias } from './host-alias'

export type AuditGroupMode = 'none' | 'host' | 'project' | 'thread'

export interface AuditLogGroup {
  key: string
  label: string
  entries: AuditLogEntry[]
}

export function getAuditGroupOptions(): ReadonlyArray<{
  value: AuditGroupMode
  label: string
}> {
  return [
    { value: 'none', label: translate("不分组") },
    { value: 'host', label: translate("主机") },
    { value: 'project', label: translate("项目") },
    { value: 'thread', label: translate("会话") }
  ]
}

export function groupAuditLogs(
  entries: readonly AuditLogEntry[],
  mode: AuditGroupMode,
  threads: readonly ThreadRecord[],
  projects: readonly ProjectRecord[]
): AuditLogGroup[] {
  if (entries.length === 0) return []
  if (mode === 'none') {
    return [{ key: 'all', label: '', entries: [...entries] }]
  }

  const threadsById = new Map(threads.map((thread) => [thread.id, thread]))
  const projectsById = new Map(projects.map((project) => [project.id, project]))
  const groups = new Map<string, AuditLogGroup>()

  for (const entry of entries) {
    let key: string
    let label: string

    if (mode === 'host') {
      key = entry.hostId ? `host:${entry.hostId}` : `host-alias:${entry.hostAlias}`
      label = formatHostAlias(entry.hostAlias, translate("未知主机"))
    } else if (mode === 'project') {
      const thread = entry.threadId ? threadsById.get(entry.threadId) : undefined
      const project = thread?.projectId ? projectsById.get(thread.projectId) : undefined
      if (project) {
        key = `project:${project.id}`
        label = project.name
      } else if (thread) {
        key = 'project:temp'
        label = translate("临时对话")
      } else {
        key = 'project:unassigned'
        label = translate("未关联会话")
      }
    } else {
      const thread = entry.threadId ? threadsById.get(entry.threadId) : undefined
      if (thread) {
        key = `thread:${thread.id}`
        label = thread.title || translate("未命名会话")
      } else {
        key = 'thread:unassigned'
        label = translate("未关联会话")
      }
    }

    const existing = groups.get(key)
    if (existing) {
      existing.entries.push(entry)
    } else {
      groups.set(key, { key, label, entries: [entry] })
    }
  }

  return Array.from(groups.values())
}
