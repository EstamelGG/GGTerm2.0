import type { HostLocation } from '@shared/types'
import { translate } from '@shared/i18n'
import type { SshFailureDetail } from '@shared/ssh-errors'

export interface ShellSessionOutput {
  output: string
  closed: boolean
}

export interface ManagedShellSession {
  readonly id: string
  readonly kind: 'local' | 'remote'
  readonly hostId: string
  readonly hostAlias: string
  readonly label: string
  readonly cwd?: string
  readonly createdAt: number
  writeInput(data: string): Promise<void>
  readRaw(waitMs?: number, maxChars?: number): Promise<ShellSessionOutput>
  measureLatency?(): Promise<number>
  resize(cols: number, rows: number): void
  close(): void
  isClosed(): boolean
}

export type ExecState =
  | 'running'
  | 'exited'
  | 'start_failed'
  | 'terminated'
  | 'failed'
  | 'unknown'

export type ExecErrorKind = 'start' | 'transport' | 'write' | 'aborted' | 'timeout' | 'unknown'

export interface CapturedOutput {
  output: string
  /** This read lost data to a capture or display limit. Omitted for complete output. */
  truncated?: boolean
}

export interface UnifiedExecResult extends CapturedOutput {
  /** Whether the exec API returned a usable result. True for running or normally exited processes, including non-zero exit codes. */
  ok: boolean
  /** Lifecycle state of the underlying process. */
  state: ExecState
  /** Deterministic process outcome: true only when exited with code 0; false for non-zero exit or execution failures; null while running/unknown. */
  succeeded: boolean | null
  /** Returned when the process is still alive after yieldMs; pass to write_stdin or close_exec_session. */
  sessionId?: string
  running: boolean
  stderr?: string
  exitCode: number | null
  durationMs: number
  tty: boolean
  hostId?: string
  hostAlias: string
  error?: string
  errorKind?: ExecErrorKind
  failure?: SshFailureDetail
}

export interface UnifiedExecSessionSummary {
  sessionId: string
  kind: 'local' | 'remote'
  hostId: string
  hostAlias: string
  hostLocation?: HostLocation
  command: string
  cwd?: string
  tty: boolean
  running: boolean
  state: ExecState
  succeeded: boolean | null
  createdAt: number
  lastActivityAt: number
  ownerThreadId?: string
  backgroundTask?: boolean
  label?: string
}

export interface UnifiedExecSessionView extends UnifiedExecSessionSummary {
  exitCode: number | null
  transcript: string
  offset: number
}

/**
 * Truncates long terminal output keeping both the head (headers/context) and tail (latest status/prompt),
 * matching Codex's unified_exec output budgeting.
 */
export function capturePipeOutput(text: string, maxChars = 12_000): CapturedOutput {
  const limit = Math.max(400, maxChars)
  if (text.length <= limit) return { output: text }
  const headChars = Math.floor(limit * 0.45)
  const tailChars = limit - headChars
  const omitted = text.length - headChars - tailChars
  return {
    output: translate("{0}\n...[已省略中间 {1} 个字符]...\n{2}", {
      0: text.slice(0, headChars), 1: omitted, 2: text.slice(text.length - tailChars)
    }),
    truncated: true
  }
}

export function truncateHeadTail(text: string, maxChars = 12_000): string {
  return capturePipeOutput(text, maxChars).output
}
