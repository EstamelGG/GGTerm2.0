import { errorMessage } from '@shared/error-message'
import type { CommandOutputListener } from '@shared/types'
import {
  appendCapped,
  archiveExecSessionView,
  buildUnifiedExecResult,
  listActiveExecSessions,
  pruneExecSessions,
  readArchivedView,
  toExecSummary,
  toExecSessionView,
  waitForSessionYield,
  type BaseExecSession
} from './exec-session-helpers'
import { ExecTranscript } from './exec-transcript'
import { ShellSessionBuffer } from './session-buffer'
import type {
  ManagedShellSession,
  UnifiedExecResult,
  UnifiedExecSessionSummary,
  UnifiedExecSessionView
} from './types'

interface WriteStdinOptions {
  yieldMs?: number
  maxChars?: number
  onOutput?: CommandOutputListener
}

export interface ExecOptions extends WriteStdinOptions {
  cwd?: string
  tty?: boolean
  cols?: number
  rows?: number
  ownerThreadId?: string
  abortSignal?: AbortSignal
}

interface ExecProcess
  extends Pick<BaseExecSession, 'id' | 'hostId' | 'hostAlias' | 'command' | 'cwd' | 'tty' | 'createdAt'> {
  // Return false for signals and skipped writes so the transcript never echoes them.
  writeInput(chars: string): boolean
  terminate(): void
  release?(): void
}

export function execStartFailure(
  error: string,
  started: number,
  tty: boolean,
  host?: { id: string; alias: string }
): UnifiedExecResult {
  return {
    ok: false,
    running: false,
    output: '',
    stderr: error,
    exitCode: null,
    durationMs: Date.now() - started,
    tty,
    ...(host ? { hostId: host.id } : {}),
    hostAlias: host?.alias ?? '本机',
    error
  }
}

export abstract class ShellSessionManager {
  protected abstract readonly kind: 'local' | 'remote'
  protected readonly shellSessions = new Map<string, ManagedShellSession>()
  private readonly execSessions = new Map<string, BaseExecSession>()
  private readonly archivedExecViews = new Map<string, UnifiedExecSessionView>()
  private execSessionObserver:
    | ((view: UnifiedExecSessionView, threadId?: string) => void)
    | null = null

  setExecSessionObserver(
    observer: ((view: UnifiedExecSessionView, threadId?: string) => void) | null
  ): void {
    this.execSessionObserver = observer
  }

  private notifyExecSession(session: BaseExecSession): void {
    this.execSessionObserver?.(toExecSessionView(session), session.ownerThreadId)
  }

  protected createExecSession(process: ExecProcess, options: ExecOptions) {
    const { abortSignal } = options
    const yieldMs = Math.max(200, Math.min(60_000, options.yieldMs ?? 8_000))
    const maxChars = options.maxChars ?? 12_000
    const session: BaseExecSession = {
      id: process.id,
      kind: this.kind,
      hostId: process.hostId,
      hostAlias: process.hostAlias,
      command: process.command,
      cwd: process.cwd,
      tty: process.tty,
      createdAt: process.createdAt,
      lastActivityAt: process.createdAt,
      ownerThreadId: options.ownerThreadId,
      ptyBuffer: process.tty ? new ShellSessionBuffer(0, 400_000) : null,
      stdoutChunk: '',
      stderrChunk: '',
      transcript: new ExecTranscript(process.command, process.tty),
      closed: false,
      exitCode: null,
      liveOutputListener: options.onOutput ?? null,
      closeWaiters: new Set(),
      writeInput: process.writeInput,
      close: () => {
        if (session.closed) return
        process.terminate()
        finish(session.exitCode)
      }
    }

    const finish = (code: number | null, error?: string) => {
      if (session.closed) return
      abortSignal?.removeEventListener('abort', session.close)
      if (error) {
        session.transcript.append(error)
        session.stderrChunk = appendCapped(session.stderrChunk, error)
      }
      session.closed = true
      session.exitCode = typeof code === 'number' ? code : null
      session.lastActivityAt = Date.now()
      session.liveOutputListener = null
      session.ptyBuffer?.markClosed()
      // Commands that finish before the first yield never expose a Shell session ID.
      if (this.execSessions.has(session.id)) {
        const view = archiveExecSessionView(this.archivedExecViews, session)
        this.execSessionObserver?.(view, session.ownerThreadId)
      }
      process.release?.()
      for (const waiter of session.closeWaiters) waiter()
      session.closeWaiters.clear()
    }

    if (abortSignal?.aborted) session.close()
    else abortSignal?.addEventListener('abort', session.close, { once: true })

    const append = (stream: 'stdout' | 'stderr', text: string) => {
      session.lastActivityAt = Date.now()
      session.transcript.append(text, stream)
      if (session.ptyBuffer) session.ptyBuffer.append(text)
      else if (stream === 'stdout') session.stdoutChunk = appendCapped(session.stdoutChunk, text)
      else session.stderrChunk = appendCapped(session.stderrChunk, text)
      session.liveOutputListener?.(stream, text)
    }

    return {
      stdout: (text: string) => append('stdout', text),
      stderr: (text: string) => append('stderr', text),
      finish,
      waitForResult: async (started: number) => {
        await waitForSessionYield(session, yieldMs)
        session.liveOutputListener = null
        if (!session.closed) {
          pruneExecSessions(this.execSessions)
          this.execSessions.set(session.id, session)
          this.notifyExecSession(session)
        }
        return buildUnifiedExecResult(session, started, maxChars)
      }
    }
  }

  async writeExecStdin(
    sessionId: string,
    chars: string,
    options: WriteStdinOptions = {}
  ): Promise<UnifiedExecResult> {
    const started = Date.now()
    const session = this.execSessions.get(sessionId)
    if (!session) {
      return {
        ok: false,
        running: false,
        output: '',
        exitCode: null,
        durationMs: 0,
        tty: false,
        hostAlias: this.kind === 'local' ? '本机' : '远程主机',
        error: `${this.kind === 'local' ? '本地' : '远程'}执行会话不存在或已结束：${sessionId}`
      }
    }

    const yieldMs = Math.max(100, Math.min(60_000, options.yieldMs ?? 5_000))
    const maxChars = options.maxChars ?? 12_000
    session.lastActivityAt = Date.now()
    session.liveOutputListener = options.onOutput ?? null
    const before = session.transcript.offset

    if (!session.closed && chars.length > 0) {
      try {
        if (session.writeInput(chars)) session.transcript.noteInput(chars)
      } catch (error) {
        session.liveOutputListener = null
        return {
          ok: false,
          sessionId: session.closed ? undefined : session.id,
          running: !session.closed,
          output: '',
          exitCode: session.exitCode,
          durationMs: Date.now() - started,
          tty: session.tty,
          ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
          hostAlias: session.hostAlias,
          error: errorMessage(error)
        }
      }
    }

    await waitForSessionYield(session, yieldMs)
    session.liveOutputListener = null
    if (session.closed) {
      this.execSessions.delete(session.id)
    } else if (session.transcript.offset !== before) {
      this.notifyExecSession(session)
    }
    return buildUnifiedExecResult(session, started, maxChars)
  }

  getExecSession(sessionId: string): UnifiedExecSessionSummary | null {
    const session = this.execSessions.get(sessionId)
    return session ? toExecSummary(session) : null
  }

  getExecSessionTail(sessionId: string): string {
    return this.execSessions.get(sessionId)?.transcript.recentOutput() ?? ''
  }

  getExecSessionView(sessionId: string, after?: number): UnifiedExecSessionView | null {
    const session = this.execSessions.get(sessionId)
    if (session) return toExecSessionView(session, after)
    return readArchivedView(this.archivedExecViews.get(sessionId), after)
  }

  listExecSessions(ownerThreadId?: string): UnifiedExecSessionSummary[] {
    return listActiveExecSessions(this.execSessions, ownerThreadId)
  }

  closeExecSession(sessionId: string): boolean {
    const session = this.execSessions.get(sessionId)
    if (!session) return false
    session.close()
    this.execSessions.delete(sessionId)
    return true
  }

  getShellSession(sessionId: string): ManagedShellSession | null {
    return this.shellSessions.get(sessionId) ?? null
  }

  closeShellSession(sessionId: string): boolean {
    const session = this.shellSessions.get(sessionId)
    if (!session) return false
    session.close()
    this.shellSessions.delete(sessionId)
    return true
  }

  closeShellSessionsForThread(threadId: string): number {
    return this.closeMatchingExecSessions((session) => session.ownerThreadId === threadId)
  }

  protected closeMatchingExecSessions(predicate: (session: BaseExecSession) => boolean): number {
    const before = this.execSessions.size
    for (const [id, session] of this.execSessions) {
      if (predicate(session)) this.closeExecSession(id)
    }
    return before - this.execSessions.size
  }

  protected disposeExecSessions(): void {
    for (const session of this.execSessions.values()) {
      try {
        session.close()
      } catch {
        // Continue shutting down other sessions if one transport fails.
      }
    }
    this.execSessions.clear()
  }
}
