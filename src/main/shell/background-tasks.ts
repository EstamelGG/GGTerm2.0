import type { BackgroundTaskSummary } from '@shared/types'
import type { UnifiedExecSessionSummary } from './types'

export interface BackgroundTaskSnapshotLike {
  sessionId: string
  threadId?: string | null
  kind: 'local' | 'remote'
  hostId: string
  hostAlias: string
  command: string
  label?: string
  cwd?: string
  tty: boolean
  backgroundTask?: boolean
  running: boolean
  state?: BackgroundTaskSummary['state']
  exitCode: number | null
  createdAt: number
  lastActivityAt: number
}

export function collectBackgroundTasks(
  sessions: readonly UnifiedExecSessionSummary[],
  snapshots: readonly BackgroundTaskSnapshotLike[] = []
): BackgroundTaskSummary[] {
  const byId = new Map<string, BackgroundTaskSummary>()
  for (const session of sessions) {
    if (!session.backgroundTask || !session.ownerThreadId) continue
    byId.set(session.sessionId, {
      sessionId: session.sessionId,
      threadId: session.ownerThreadId,
      kind: session.kind,
      ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
      hostAlias: session.hostAlias,
      command: session.command,
      ...(session.label ? { label: session.label } : {}),
      ...(session.cwd ? { cwd: session.cwd } : {}),
      tty: session.tty,
      state: session.state,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt
    })
  }
  for (const snapshot of snapshots) {
    if (
      !snapshot.backgroundTask ||
      !snapshot.threadId ||
      byId.has(snapshot.sessionId)
    ) {
      continue
    }
    const state = snapshot.running
      ? 'running'
      : snapshot.state ?? (snapshot.exitCode === 0 ? 'exited' : 'unknown')
    byId.set(snapshot.sessionId, {
      sessionId: snapshot.sessionId,
      threadId: snapshot.threadId,
      kind: snapshot.kind,
      ...(snapshot.kind === 'remote' && snapshot.hostId
        ? { hostId: snapshot.hostId }
        : {}),
      hostAlias: snapshot.hostAlias,
      command: snapshot.command,
      ...(snapshot.label ? { label: snapshot.label } : {}),
      ...(snapshot.cwd ? { cwd: snapshot.cwd } : {}),
      tty: snapshot.tty,
      state,
      ...(snapshot.exitCode !== null ? { exitCode: snapshot.exitCode } : {}),
      createdAt: snapshot.createdAt,
      lastActivityAt: snapshot.lastActivityAt
    })
  }
  return Array.from(byId.values()).sort((left, right) => right.createdAt - left.createdAt)
}
