import type { CommandOutputListener, HostLocation } from '@shared/types'
import type { ShellSessionBuffer } from './session-buffer'
import type { ShellInput } from './shell-input'
import type { ExecTranscript } from './exec-transcript'
import {
  capturePipeOutput,
  type ExecErrorKind,
  type ExecState,
  type UnifiedExecResult,
  type UnifiedExecSessionSummary,
  type UnifiedExecSessionView
} from './types'

const MAX_CAPTURE_CHARS = 240_000
const MAX_EXEC_SESSIONS = 32
const MAX_ARCHIVED_EXEC_SESSIONS = 32

export interface BaseExecSession {
  readonly id: string
  readonly kind: 'local' | 'remote'
  readonly hostId: string
  readonly hostAlias: string
  readonly hostLocation?: HostLocation
  readonly command: string
  readonly cwd?: string
  readonly tty: boolean
  readonly createdAt: number
  lastActivityAt: number
  readonly ownerThreadId?: string
  readonly backgroundTask: boolean
  readonly label?: string
  readonly ptyBuffer: ShellSessionBuffer | null
  stdoutChunk: string
  stderrChunk: string
  readonly transcript: ExecTranscript
  closed: boolean
  state: ExecState
  exitCode: number | null
  error?: string
  errorKind?: ExecErrorKind
  readonly closeWaiters: Set<() => void>
  liveOutputListener: CommandOutputListener | null
  readonly redactValues: string[]
  readonly input: ShellInput
  close: () => void
}

/** Appends text while safely capping total length even when a single chunk exceeds maxChars. */
export function appendCapped(target: string, text: string, maxChars = MAX_CAPTURE_CHARS): string {
  if (text.length >= maxChars) return text.slice(-maxChars)
  if (target.length + text.length <= maxChars) return target + text
  return target.slice(-(maxChars - text.length)) + text
}

export function pruneExecSessions(
  sessions: Map<string, BaseExecSession>,
  maxSessions = MAX_EXEC_SESSIONS
): void {
  for (const [id, session] of sessions) {
    if (session.closed) {
      sessions.delete(id)
    }
  }
  if (sessions.size < maxSessions) return
  const oldest = Array.from(sessions.values()).sort(
    (a, b) => a.lastActivityAt - b.lastActivityAt
  )
  while (sessions.size >= maxSessions && oldest.length > 0) {
    const victim = oldest.shift()!
    victim.close()
    sessions.delete(victim.id)
  }
}

export async function waitForSessionYield(
  session: Pick<BaseExecSession, 'closed' | 'closeWaiters'>,
  yieldMs: number
): Promise<void> {
  if (session.closed) return
  await new Promise<void>((resolve) => {
    const onDone = () => {
      clearTimeout(timer)
      session.closeWaiters.delete(onDone)
      resolve()
    }
    const timer = setTimeout(onDone, yieldMs)
    session.closeWaiters.add(onDone)
  })
}

function drainExecOutput(
  session: BaseExecSession,
  maxChars: number
): Pick<UnifiedExecResult, 'output' | 'stderr' | 'truncated'> {
  const { stdoutChunk, stderrChunk, ptyBuffer } = session
  session.stdoutChunk = ''
  session.stderrChunk = ''
  if (ptyBuffer) return ptyBuffer.takeAgentOutput(maxChars)
  const stdout = capturePipeOutput(stdoutChunk, maxChars)
  const stderr = capturePipeOutput(stderrChunk, maxChars)
  return {
    ...stdout,
    ...(stderr.output ? { stderr: stderr.output } : {}),
    ...(stderr.truncated ? { truncated: true } : {})
  }
}

export function buildUnifiedExecResult(
  session: BaseExecSession,
  startedAt: number,
  maxChars: number
): UnifiedExecResult {
  const base = {
    ...drainExecOutput(session, Math.max(400, Math.min(60_000, maxChars))),
    durationMs: Date.now() - startedAt,
    tty: session.tty,
    ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
    hostAlias: session.hostAlias
  }
  if (session.closed) {
    const succeeded = session.state === 'exited' ? session.exitCode === 0 : false
    return {
      ok: session.state === 'exited',
      state: session.state,
      succeeded,
      running: false,
      exitCode: session.exitCode,
      ...(session.error ? { error: session.error } : {}),
      ...(session.errorKind ? { errorKind: session.errorKind } : {}),
      ...base
    }
  }
  return {
    ok: true,
    state: 'running',
    succeeded: null,
    sessionId: session.id,
    running: true,
    exitCode: null,
    ...base
  }
}

export function toExecSummary(session: BaseExecSession): UnifiedExecSessionSummary {
  return {
    sessionId: session.id,
    kind: session.kind,
    hostId: session.hostId,
    hostAlias: session.hostAlias,
    ...(session.hostLocation ? { hostLocation: session.hostLocation } : {}),
    command: session.command,
    cwd: session.cwd,
    tty: session.tty,
    running: !session.closed,
    state: session.closed ? session.state : 'running',
    succeeded:
      !session.closed || session.state === 'running'
        ? null
        : session.state === 'exited'
          ? session.exitCode === 0
          : false,
    createdAt: session.createdAt,
    lastActivityAt: session.lastActivityAt,
    ownerThreadId: session.ownerThreadId,
    ...(session.backgroundTask ? { backgroundTask: true } : {}),
    ...(session.label ? { label: session.label } : {})
  }
}

export function toExecSessionView(session: BaseExecSession, after?: number): UnifiedExecSessionView {
  return {
    ...toExecSummary(session),
    exitCode: session.exitCode,
    ...session.transcript.read(after)
  }
}

export function archiveExecSessionView(
  archive: Map<string, UnifiedExecSessionView>,
  session: BaseExecSession,
  maxSessions = MAX_ARCHIVED_EXEC_SESSIONS
): UnifiedExecSessionView {
  session.transcript.finish()
  const view = toExecSessionView(session)
  archive.delete(session.id)
  archive.set(session.id, view)
  while (archive.size > maxSessions) {
    const oldestId = archive.keys().next().value
    if (oldestId === undefined) break
    archive.delete(oldestId)
  }
  return view
}

export function readArchivedView(
  view: UnifiedExecSessionView | undefined,
  after?: number
): UnifiedExecSessionView | null {
  if (!view) return null
  const start = view.offset - view.transcript.length
  if (after === undefined || !Number.isSafeInteger(after) || after < start || after > view.offset) {
    return view
  }
  return { ...view, transcript: view.transcript.slice(after - start) }
}

export function listActiveExecSessions(
  sessions: Map<string, BaseExecSession>,
  ownerThreadId?: string
): UnifiedExecSessionSummary[] {
  const result: UnifiedExecSessionSummary[] = []
  for (const session of sessions.values()) {
    if (session.closed) continue
    if (ownerThreadId && session.ownerThreadId !== ownerThreadId) continue
    result.push(toExecSummary(session))
  }
  return result
}
