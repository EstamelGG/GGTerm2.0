import type { AuditLogEntry, ChatMessage, SubAgentRun } from '@shared/types'

const ACTIVE_SUB_AGENT_STATUSES: ReadonlySet<SubAgentRun['status']> = new Set([
  'running',
  'waiting-approval'
])

const ACTIVE_AUDIT_STATUSES: ReadonlySet<AuditLogEntry['status']> = new Set([
  'running',
  'pending'
])

export function collectActiveSummaryHostIds(
  messages: readonly ChatMessage[],
  subAgents: readonly SubAgentRun[],
  auditLogs: readonly AuditLogEntry[]
): Set<string> {
  const active = new Set<string>()

  for (const run of subAgents) {
    if (run.hostId && ACTIVE_SUB_AGENT_STATUSES.has(run.status)) {
      active.add(run.hostId)
    }
  }

  for (const entry of auditLogs) {
    if (entry.hostId && ACTIVE_AUDIT_STATUSES.has(entry.status)) {
      active.add(entry.hostId)
    }
  }

  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'execution-badge') {
        if (part.hostId && part.status === 'running') {
          active.add(part.hostId)
        }
      } else if (part.type === 'approval-request') {
        if (part.hostId && (part.status === 'pending' || part.status === 'approved')) {
          active.add(part.hostId)
        }
      }
    }
  }

  return active
}
