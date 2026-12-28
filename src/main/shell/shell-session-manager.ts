import { translate } from '@shared/i18n'
import { errorMessage } from '@shared/error-message'
import type { CommandOutputListener, HostLocation } from '@shared/types'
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
import type { ShellInput, ShellInputMode } from './shell-input'
import { ExecTranscript } from './exec-transcript'
import { ShellSessionBuffer } from './session-buffer'
import type {
  ExecErrorKind,
  ExecState,
  ManagedShellSession,
  UnifiedExecResult,
  UnifiedExecSessionSummary,
  UnifiedExecSessionView
} from './types'

interface OutputOptions {
  yieldMs?: number
  maxChars?: number
  onOutput?: CommandOutputListener
  abortSignal?: AbortSignal
}

interface WriteStdinOptions extends OutputOptions {
  mode?: ShellInputMode
  reviewedCode?: string
  sensitiveInput?: boolean
  redactSecret?: string
}

export interface ExecOptions extends OutputOptions {
  hostLocation?: HostLocation
  cwd?: string
  tty?: boolean
  cols?: number
  rows?: number
  execTimeoutMs?: number
  ownerThreadId?: string
  backgroundTask?: boolean
  label?: string
}

interface ExecProcess
  extends Pick<BaseExecSession, 'id' | 'hostId' | 'hostAlias' | 'command' | 'cwd' | 'tty' | 'createdAt'> {
  input: ShellInput
  terminate(): void
  release?(): void
}

export function execStartFailure(
  error: string,
  started: number,
  tty: boolean,
  host?: { id: string; alias: string },
  state: Extract<ExecState, 'start_failed' | 'terminated' | 'failed'> = 'start_failed',
  errorKind: ExecErrorKind = state === 'terminated' ? 'aborted' : 'start'
): UnifiedExecResult {
  return {
    ok: false,
    state,
    succeeded: false,
    running: false,
    output: '',
    stderr: error,
    exitCode: null,
    durationMs: Date.now() - started,
    tty,
    ...(host ? { hostId: host.id } : {}),
    hostAlias: host?.alias ?? '本机',
    error,
    errorKind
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
    const execTimeoutMs =
      typeof options.execTimeoutMs === 'number' &&
      Number.isFinite(options.execTimeoutMs) &&
      options.execTimeoutMs > 0
        ? Math.max(100, Math.min(300_000, Math.round(options.execTimeoutMs)))
        : undefined
    const session: BaseExecSession = {
      id: process.id,
      kind: this.kind,
      hostId: process.hostId,
      hostAlias: process.hostAlias,
      hostLocation: options.hostLocation,
      command: process.command,
      cwd: process.cwd,
      tty: process.tty,
      createdAt: process.createdAt,
      lastActivityAt: process.createdAt,
      ownerThreadId: options.ownerThreadId,
      backgroundTask: Boolean(options.backgroundTask),
      ...(options.label ? { label: options.label } : {}),
      ptyBuffer: process.tty ? new ShellSessionBuffer(0, 400_000) : null,
      stdoutChunk: '',
      stderrChunk: '',
      transcript: new ExecTranscript(process.command, process.tty),
      closed: false,
      state: 'running',
      exitCode: null,
      liveOutputListener: options.onOutput ?? null,
      closeWaiters: new Set(),
      redactValues: [],
      input: process.input,
      close: () => {
        if (session.closed) return
        process.terminate()
        finish(null, undefined, 'terminated', 'aborted')
      }
    }
    let execTimeoutTimer: ReturnType<typeof setTimeout> | undefined

    const clearExecTimeout = () => {
      if (!execTimeoutTimer) return
      clearTimeout(execTimeoutTimer)
      execTimeoutTimer = undefined
    }

    const finish = (
      code: number | null,
      error?: string,
      state?: ExecState,
      errorKind?: ExecErrorKind
    ) => {
      if (session.closed) return
      clearExecTimeout()
      abortSignal?.removeEventListener('abort', session.close)
      if (error) {
        session.transcript.append(error)
        session.stderrChunk = appendCapped(session.stderrChunk, error)
        session.error = error
        session.errorKind = errorKind ?? 'unknown'
      }
      session.closed = true
      session.input.close()
      session.state =
        state ??
        (typeof code === 'number' ? 'exited' : error ? 'failed' : 'unknown')
      session.exitCode = typeof code === 'number' ? code : null
      session.lastActivityAt = Date.now()
      session.liveOutputListener = null
      session.transcript.finish()
      const completionLabel =
        session.state === 'exited'
          ? translate("任务已结束 · 退出码 {0}", { 0: code ?? 'unknown' })
          : session.state === 'terminated'
            ? translate("任务已终止")
            : session.state === 'start_failed'
              ? translate("任务启动失败")
              : session.state === 'failed'
                ? translate("任务执行失败")
                : translate("任务已结束")
      const completionLine = `${session.tty ? '\r\n' : '\n'}[${completionLabel}]${session.tty ? '\r\n' : '\n'}`
      session.transcript.append(completionLine)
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
    if (execTimeoutMs && !session.closed) {
      execTimeoutTimer = setTimeout(() => {
        if (session.closed) return
        try {
          process.terminate()
        } catch {
          // The process may already have exited while the timeout fires.
        }
        const seconds = execTimeoutMs % 1000 === 0
          ? `${execTimeoutMs / 1000}`
          : (execTimeoutMs / 1000).toFixed(1)
        finish(null, translate("命令执行超时（>{0} 秒）", { 0: seconds }), 'failed', 'timeout')
      }, execTimeoutMs)
      execTimeoutTimer.unref?.()
    }

    const append = (stream: 'stdout' | 'stderr', text: string) => {
      for (const secret of session.redactValues) {
        if (secret && text.includes(secret)) text = text.split(secret).join('••••••')
      }
      session.lastActivityAt = Date.now()
      session.input.observe(stream, text)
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
        state: 'failed',
        succeeded: false,
        running: false,
        output: '',
        exitCode: null,
        durationMs: 0,
        tty: false,
        hostAlias: this.kind === 'local' ? '本机' : translate("远程主机"),
        error: translate("{0}执行会话不存在或已结束：{1}", {
          0: this.kind === 'local' ? translate("本地") : translate("远程"),
          1: sessionId
        }),
        errorKind: 'start'
      }
    }

    const yieldMs = Math.max(100, Math.min(60_000, options.yieldMs ?? 5_000))
    const maxChars = options.maxChars ?? 12_000
    session.lastActivityAt = Date.now()
    session.liveOutputListener = options.onOutput ?? null
    const before = session.transcript.offset
    if (options.redactSecret) {
      const secret = options.redactSecret
      if (!session.redactValues.includes(secret)) session.redactValues.push(secret)
    }

    if (!session.closed && chars.length > 0) {
      const cancelWrite = () => session.close()
      try {
        options.abortSignal?.throwIfAborted()
        // A cancelled partial frame cannot safely be followed by another command.
        options.abortSignal?.addEventListener('abort', cancelWrite, { once: true })
        await session.input.write(chars, options.mode, () => {
          if (options.mode === 'code') {
            if (options.reviewedCode) session.transcript.noteCode(options.reviewedCode)
          } else if (options.mode !== 'paste' && !options.sensitiveInput) {
            session.transcript.noteInput(chars)
          }
        })
      } catch (error) {
        session.liveOutputListener = null
        const closedSucceeded =
          session.closed && session.state === 'exited' ? session.exitCode === 0 : null
        return {
          ok: false,
          state: session.closed ? session.state : 'running',
          succeeded: closedSucceeded,
          sessionId: session.closed ? undefined : session.id,
          running: !session.closed,
          output: '',
          exitCode: session.exitCode,
          durationMs: Date.now() - started,
          tty: session.tty,
          ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
          hostAlias: session.hostAlias,
          error: errorMessage(error),
          errorKind: 'write'
        }
      } finally {
        options.abortSignal?.removeEventListener('abort', cancelWrite)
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

  listInteractiveExecSessions(ownerThreadId?: string): UnifiedExecSessionView[] {
    const views = new Map<string, UnifiedExecSessionView>()
    for (const session of this.execSessions.values()) {
      if (session.closed || !session.tty || session.backgroundTask) continue
      if (ownerThreadId && session.ownerThreadId !== ownerThreadId) continue
      views.set(session.id, toExecSessionView(session, session.transcript.offset))
    }
    for (const [sessionId, view] of this.archivedExecViews) {
      if (!view.tty || view.backgroundTask) continue
      if (ownerThreadId && view.ownerThreadId !== ownerThreadId) continue
      views.set(sessionId, { ...view, transcript: '' })
    }
    return Array.from(views.values()).sort((left, right) => right.createdAt - left.createdAt)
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

  closeShellSessionsForThread(
    threadId: string,
    options: { includeBackgroundTasks?: boolean } = {}
  ): number {
    const includeBackgroundTasks = options.includeBackgroundTasks !== false
    return this.closeMatchingExecSessions(
      (session) =>
        session.ownerThreadId === threadId &&
        (includeBackgroundTasks || !session.backgroundTask)
    )
  }

  clearArchivedSessionsForThread(threadId: string): void {
    for (const [id, view] of this.archivedExecViews) {
      if (view.ownerThreadId === threadId) this.archivedExecViews.delete(id)
    }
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
