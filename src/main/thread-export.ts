import type { AuditLogEntry, PendingMessage } from '@shared/types'
import { aiDebugStore } from './agent/ai-debug-store'
import type { GGTermDatabase } from './db/database'

export const THREAD_EXPORT_FORMAT = 'ggterm2-thread-export'
export const THREAD_EXPORT_VERSION = 1

const AUDIT_PAGE_LIMIT = 200

export interface ThreadExportEnvironment {
  appVersion: string
  platform: string
  arch: string
  electronVersion?: string
  nodeVersion?: string
}

export interface ThreadExportRuntimeState {
  pendingMessages?: PendingMessage[]
}

function listThreadAuditLogs(
  db: GGTermDatabase,
  threadId: string
): AuditLogEntry[] {
  const entries: AuditLogEntry[] = []
  let offset = 0
  while (true) {
    const page = db.listAuditLogsPage({
      threadId,
      limit: AUDIT_PAGE_LIMIT,
      offset
    })
    if (page.entries.length === 0) break
    for (const entry of page.entries) {
      const output = db.getAuditLogOutput(entry.id)
      entries.push(output !== null ? { ...entry, output } : { ...entry })
    }
    offset += page.entries.length
    if (offset >= page.total) break
  }
  return entries.reverse()
}

function listThreadAiDebugRounds(threadId: string) {
  return aiDebugStore.listSummaries(threadId).flatMap((summary) => {
    const round = aiDebugStore.getRound(summary.id)
    return round ? [round] : []
  })
}

export function buildThreadExportBundle(
  db: GGTermDatabase,
  threadId: string,
  environment: ThreadExportEnvironment,
  runtimeState: ThreadExportRuntimeState = {}
) {
  const thread = db.listThreads().find((item) => item.id === threadId)
  if (!thread) return null

  const messages = db.listMessagesByThread(threadId)
  const modelTranscripts = db.getModelTranscriptsByThread(threadId)
  const project = thread.projectId
    ? db.listProjects().find((item) => item.id === thread.projectId) ?? null
    : null
  const subAgents = db.listSubAgents().filter((run) => run.threadId === threadId)
  const auditLogs = listThreadAuditLogs(db, threadId)
  const aiDebugRounds = listThreadAiDebugRounds(threadId)
  const pendingMessages = runtimeState.pendingMessages ?? []

  return {
    format: THREAD_EXPORT_FORMAT,
    version: THREAD_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    environment,
    thread,
    project,
    projectScopeState: db.getThreadProjectScopeState(threadId),
    contextSummary: db.getContextSummary(threadId),
    counts: {
      messages: messages.length,
      modelTranscripts: Object.keys(modelTranscripts).length,
      subAgents: subAgents.length,
      auditLogs: auditLogs.length,
      aiDebugRounds: aiDebugRounds.length,
      pendingMessages: pendingMessages.length
    },
    pendingMessages,
    messages,
    modelTranscripts,
    subAgents,
    auditLogs,
    aiDebugRounds
  }
}

export function sanitizeThreadExportFilename(
  title: string,
  fallbackId: string
): string {
  const sanitized = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 48)
  const base =
    sanitized ||
    fallbackId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48) ||
    'thread'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? `_${base}` : base
}

export function buildThreadExportFileName(
  title: string,
  threadId: string,
  now = new Date()
): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `GGTerm2-thread-${sanitizeThreadExportFilename(title, threadId)}-${stamp}.json`
}
