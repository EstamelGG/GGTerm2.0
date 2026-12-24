import type { MessagePart } from '@shared/types'

export interface ExecShellSessionItem {
  sessionId: string
  label: string
  hostAlias?: string
  startedAt?: number
}

export function collectExecShellSessions(
  partLists: readonly (readonly MessagePart[])[]
): ExecShellSessionItem[] {
  const sessions = new Map<
    string,
    ExecShellSessionItem & { primary: boolean }
  >()

  for (const parts of partLists) {
    for (const part of parts) {
      if (part.type !== 'execution-badge' && part.type !== 'approval-request') continue
      const sessionId = part.execSessionId
      if (!sessionId) continue
      const toolName = part.toolName ?? ''
      if (toolName === 'run_background_command') continue
      if ('tty' in part && part.tty === false) continue
      const isPrimary =
        toolName !== 'write_stdin' &&
        toolName !== 'close_exec_session' &&
        toolName !== 'list_exec_sessions'
      const label = (part.summary?.trim() || part.command).replace(/\s+/g, ' ')
      const existing = sessions.get(sessionId)
      if (!existing || (isPrimary && !existing.primary)) {
        sessions.set(sessionId, {
          sessionId,
          label,
          hostAlias: part.hostAlias,
          startedAt: part.startedAt ?? existing?.startedAt,
          primary: isPrimary
        })
      } else if (!existing.startedAt && part.startedAt) {
        existing.startedAt = part.startedAt
      }
    }
  }

  return Array.from(sessions.values())
    .map(({ primary: _primary, ...session }) => session)
    .reverse()
}
