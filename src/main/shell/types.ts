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
  resize(cols: number, rows: number): void
  close(): void
  isClosed(): boolean
}

export interface UnifiedExecResult {
  ok: boolean
  /** Returned when the process is still alive after yieldMs; pass to write_stdin or close_exec_session. */
  sessionId?: string
  running: boolean
  output: string
  stderr?: string
  exitCode: number | null
  durationMs: number
  tty: boolean
  hostId?: string
  hostAlias: string
  error?: string
}

export interface UnifiedExecSessionSummary {
  sessionId: string
  kind: 'local' | 'remote'
  hostId: string
  hostAlias: string
  command: string
  cwd?: string
  tty: boolean
  running: boolean
  createdAt: number
  lastActivityAt: number
  ownerThreadId?: string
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
export function truncateHeadTail(text: string, maxChars = 12_000): string {
  if (text.length <= maxChars) return text
  const limit = Math.max(400, maxChars)
  const headChars = Math.floor(limit * 0.45)
  const tailChars = limit - headChars
  const omitted = text.length - headChars - tailChars
  return `${text.slice(0, headChars)}\n...[已省略中间 ${omitted} 个字符]...\n${text.slice(text.length - tailChars)}`
}
