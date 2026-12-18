import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import * as pty from 'node-pty'
import type { ShellLaunchKind } from '@shared/ipc'
import type { CommandOutputListener } from '@shared/types'
import {
  appendCapped,
  buildUnifiedExecResult,
  closeMatchingExecSessions,
  listActiveExecSessions,
  pruneExecSessions,
  toExecSummary,
  waitForSessionYield,
  type BaseExecSession
} from '../shell/exec-session-helpers'
import { ShellSessionBuffer } from '../shell/session-buffer'
import type {
  ManagedShellSession,
  UnifiedExecResult,
  UnifiedExecSessionSummary
} from '../shell/types'
import { expandHomePath } from './local-files'

export type LocalShellKind = ShellLaunchKind

export interface LocalShellStartOptions {
  cwd?: string
  shell?: LocalShellKind
  cols?: number
  rows?: number
}

export interface LocalUnifiedExecOptions {
  cwd?: string
  shell?: LocalShellKind
  env?: NodeJS.ProcessEnv
  onOutput?: CommandOutputListener
  abortSignal?: AbortSignal
  tty?: boolean
  cols?: number
  rows?: number
  yieldMs?: number
  maxChars?: number
  ownerThreadId?: string
}

export interface LocalWriteStdinOptions {
  yieldMs?: number
  maxChars?: number
  onOutput?: CommandOutputListener
}

const requireFromMain = createRequire(import.meta.url)
let ptyHelperPermissionsChecked = false

function ensurePtySpawnHelperExecutable(): void {
  if (process.platform === 'win32' || ptyHelperPermissionsChecked) return
  ptyHelperPermissionsChecked = true
  try {
    const pkgDir = path.dirname(requireFromMain.resolve('node-pty/package.json'))
    const candidates = [
      path.join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
      path.join(pkgDir, 'build', 'Release', 'spawn-helper')
    ]
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) continue
      const mode = fs.statSync(candidate).mode
      if ((mode & 0o111) !== 0o111) {
        fs.chmodSync(candidate, mode | 0o755)
      }
    }
  } catch {
    // The spawn call below will surface any remaining native-module error.
  }
}

function resolveWorkingDirectory(rawCwd?: string): string {
  const candidate = rawCwd?.trim()
  if (!candidate) return os.homedir()
  const expanded = expandHomePath(candidate)
  const resolved = path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(expanded)
  if (!fs.existsSync(resolved)) {
    throw new Error(`工作目录不存在：${resolved}`)
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw new Error(`工作目录不是文件夹：${resolved}`)
  }
  return resolved
}

function spawnLocalPty(
  file: string,
  args: string[],
  cwd: string,
  options: { cols?: number; rows?: number; env?: NodeJS.ProcessEnv } = {}
): pty.IPty {
  const cols = Math.max(20, Math.min(240, options.cols ?? 120))
  const rows = Math.max(5, Math.min(80, options.rows ?? 30))
  ensurePtySpawnHelperExecutable()
  return pty.spawn(file, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: {
      ...process.env,
      ...options.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      COLUMNS: String(cols),
      LINES: String(rows)
    }
  })
}

function buildOneShotCommand(
  command: string,
  shell: LocalShellKind
): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    if (shell === 'cmd') {
      return { file: 'cmd.exe', args: ['/d', '/s', '/c', command] }
    }
    if (shell === 'bash') {
      return { file: 'bash.exe', args: ['-lc', command] }
    }
    return {
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command]
    }
  }

  if (shell === 'sh') {
    return { file: '/bin/sh', args: ['-lc', command] }
  }
  const preferred = process.env.SHELL?.trim()
  if (shell === 'bash') {
    return { file: fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', args: ['-lc', command] }
  }
  if (shell === 'auto' && preferred) {
    return { file: preferred, args: ['-lc', command] }
  }
  return { file: fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', args: ['-lc', command] }
}

function buildInteractiveCommand(shell: LocalShellKind): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    if (shell === 'cmd') {
      return { file: 'cmd.exe', args: ['/Q', '/K'] }
    }
    if (shell === 'bash') {
      return { file: 'bash.exe', args: ['-i'] }
    }
    return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-Command', '-'] }
  }

  if (shell === 'sh') {
    return { file: '/bin/sh', args: ['-i'] }
  }
  if (shell === 'bash') {
    return { file: fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', args: ['-i'] }
  }
  return {
    file: process.env.SHELL?.trim() || (fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'),
    args: ['-i']
  }
}

function terminateChildProcess(child: ChildProcess): void {
  if (child.exitCode !== null || child.killed) return
  if (process.platform === 'win32') {
    if (child.pid) {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => {})
    }
    child.kill()
    return
  }
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode !== null) return
    child.kill('SIGKILL')
  }, 800)
  timer.unref?.()
}

interface LocalExecSession extends BaseExecSession {
  readonly kind: 'local'
  readonly cwd: string
  readonly ptyProcess: pty.IPty | null
  readonly childProcess: ChildProcess | null
  liveOutputListener: CommandOutputListener | null
}

export class LocalShellManager {
  private readonly sessions = new Map<string, ManagedShellSession>()
  private readonly execSessions = new Map<string, LocalExecSession>()

  async execUnified(
    command: string,
    options: LocalUnifiedExecOptions = {}
  ): Promise<UnifiedExecResult> {
    const started = Date.now()
    const tty = Boolean(options.tty)
    const yieldMs = Math.max(200, Math.min(60_000, options.yieldMs ?? 8_000))
    const maxChars = Math.max(400, Math.min(60_000, options.maxChars ?? 12_000))

    let cwd: string
    try {
      cwd = resolveWorkingDirectory(options.cwd)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        running: false,
        output: '',
        stderr: message,
        exitCode: null,
        durationMs: Date.now() - started,
        tty,
        hostAlias: '本机',
        error: message
      }
    }
    if (options.abortSignal?.aborted) {
      return {
        ok: false,
        running: false,
        output: '',
        stderr: '命令已中止',
        exitCode: null,
        durationMs: Date.now() - started,
        tty,
        hostAlias: '本机',
        error: '命令已中止'
      }
    }

    const built = buildOneShotCommand(command, options.shell ?? 'auto')
    const id = `local-exec-${randomUUID().slice(0, 8)}`
    const now = Date.now()
    let ptyProcess: pty.IPty | null = null
    let childProcess: ChildProcess | null = null
    const ptyBuffer = tty ? new ShellSessionBuffer(0, 400_000) : null
    let detachAbort: (() => void) | null = null

    try {
      if (tty) {
        ptyProcess = spawnLocalPty(built.file, built.args, cwd, options)
      } else {
        childProcess = spawn(built.file, built.args, {
          cwd,
          env: { ...process.env, ...options.env },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        running: false,
        output: '',
        stderr: message,
        exitCode: null,
        durationMs: Date.now() - started,
        tty,
        hostAlias: '本机',
        error: message
      }
    }

    const session: LocalExecSession = {
      id,
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      command,
      cwd,
      tty,
      createdAt: now,
      lastActivityAt: now,
      ownerThreadId: options.ownerThreadId,
      ptyProcess,
      childProcess,
      ptyBuffer,
      stdoutChunk: '',
      stderrChunk: '',
      closed: false,
      exitCode: null,
      liveOutputListener: options.onOutput ?? null,
      closeWaiters: new Set(),
      close: () => {
        if (session.closed) return
        if (ptyProcess) {
          try {
            ptyProcess.kill()
          } catch {
            // Ignore PTY kill errors.
          }
        }
        if (childProcess) {
          try {
            childProcess.stdin?.end()
          } catch {
            // Ignore stdin end errors.
          }
          terminateChildProcess(childProcess)
        }
        finalizeClose(session.exitCode)
      }
    }

    const finalizeClose = (code: number | null) => {
      if (session.closed) return
      detachAbort?.()
      detachAbort = null
      session.closed = true
      session.exitCode = code
      session.lastActivityAt = Date.now()
      session.liveOutputListener = null
      ptyBuffer?.markClosed()
      for (const waiter of Array.from(session.closeWaiters)) {
        waiter()
      }
      session.closeWaiters.clear()
    }

    if (options.abortSignal) {
      const abortSignal = options.abortSignal
      const onAbort = () => session.close()
      if (abortSignal.aborted) {
        session.close()
      } else {
        abortSignal.addEventListener('abort', onAbort, { once: true })
        detachAbort = () => abortSignal.removeEventListener('abort', onAbort)
      }
    }

    if (ptyProcess && ptyBuffer) {
      ptyProcess.onData((data) => {
        session.lastActivityAt = Date.now()
        ptyBuffer.append(data)
        session.liveOutputListener?.('stdout', data)
      })
      ptyProcess.onExit(({ exitCode }) => {
        finalizeClose(typeof exitCode === 'number' ? exitCode : null)
      })
    } else if (childProcess) {
      childProcess.stdout?.on('data', (chunk: Buffer) => {
        session.lastActivityAt = Date.now()
        const text = chunk.toString('utf8')
        session.stdoutChunk = appendCapped(session.stdoutChunk, text)
        session.liveOutputListener?.('stdout', text)
      })
      childProcess.stderr?.on('data', (chunk: Buffer) => {
        session.lastActivityAt = Date.now()
        const text = chunk.toString('utf8')
        session.stderrChunk = appendCapped(session.stderrChunk, text)
        session.liveOutputListener?.('stderr', text)
      })
      childProcess.on('error', (error) => {
        session.stderrChunk = appendCapped(session.stderrChunk, error.message)
        finalizeClose(null)
      })
      childProcess.on('close', (code) => {
        finalizeClose(typeof code === 'number' ? code : null)
      })
    }

    await waitForSessionYield(session, yieldMs)
    session.liveOutputListener = null

    if (!session.closed) {
      pruneExecSessions(this.execSessions)
      this.execSessions.set(id, session)
    }
    return buildUnifiedExecResult(session, started, maxChars)
  }

  async writeExecStdin(
    sessionId: string,
    chars: string,
    options: LocalWriteStdinOptions = {}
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
        hostAlias: '本机',
        error: `本地执行会话不存在或已结束：${sessionId}`
      }
    }

    const yieldMs = Math.max(100, Math.min(60_000, options.yieldMs ?? 5_000))
    const maxChars = Math.max(400, Math.min(60_000, options.maxChars ?? 12_000))
    session.lastActivityAt = Date.now()
    session.liveOutputListener = options.onOutput ?? null

    if (!session.closed && chars.length > 0) {
      try {
        if (session.ptyProcess) {
          session.ptyProcess.write(chars)
        } else if (session.childProcess) {
          if (chars === '\x03') {
            session.childProcess.kill('SIGINT')
          } else if (session.childProcess.stdin && !session.childProcess.stdin.destroyed) {
            session.childProcess.stdin.write(chars)
          }
        }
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
          hostAlias: '本机',
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }

    await waitForSessionYield(session, yieldMs)
    session.liveOutputListener = null
    if (session.closed) {
      this.execSessions.delete(session.id)
    }
    return buildUnifiedExecResult(session, started, maxChars)
  }

  getExecSession(sessionId: string): UnifiedExecSessionSummary | null {
    const session = this.execSessions.get(sessionId)
    return session ? toExecSummary(session) : null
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

  startShellSession(options: LocalShellStartOptions = {}): ManagedShellSession {
    const cwd = resolveWorkingDirectory(options.cwd)
    const built = buildInteractiveCommand(options.shell ?? 'auto')
    const ptyProcess = spawnLocalPty(built.file, built.args, cwd, options)

    const buffer = new ShellSessionBuffer(1_000_000, 0)
    const id = `local-shell-${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()

    ptyProcess.onData((data) => buffer.append(data))
    ptyProcess.onExit(({ exitCode }) => {
      buffer.append(`\r\n[本地 Shell 已退出，退出码 ${exitCode}]\r\n`)
      buffer.markClosed()
    })

    const session: ManagedShellSession = {
      id,
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      label: `本地 · ${cwd}`,
      cwd,
      createdAt,
      writeInput(data) {
        if (buffer.isClosed()) return
        try {
          ptyProcess.write(data)
        } catch {
          // Ignore input after the PTY has exited.
        }
      },
      async readRaw(waitMs = 0, maxChars = 200_000) {
        await buffer.waitForOutput(waitMs, 'terminal')
        return {
          output: buffer.takeRaw(maxChars),
          closed: buffer.isClosed()
        }
      },
      resize(nextCols, nextRows) {
        try {
          ptyProcess.resize(
            Math.max(20, Math.min(240, nextCols)),
            Math.max(5, Math.min(80, nextRows))
          )
        } catch {
          // Ignore resize errors after the PTY has exited.
        }
      },
      close() {
        if (buffer.isClosed()) return
        try {
          ptyProcess.kill()
        } catch {
          // Ignore kill errors after the PTY has exited.
        }
        buffer.markClosed()
      },
      isClosed() {
        return buffer.isClosed()
      }
    }

    this.sessions.set(id, session)
    return session
  }

  getShellSession(sessionId: string): ManagedShellSession | null {
    return this.sessions.get(sessionId) ?? null
  }

  closeShellSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId)
    if (!session) return false
    session.close()
    this.sessions.delete(sessionId)
    return true
  }

  closeShellSessionsForThread(threadId: string): number {
    const before = this.execSessions.size
    closeMatchingExecSessions(this.execSessions, (session) => session.ownerThreadId === threadId)
    return before - this.execSessions.size
  }

  disposeAll(): void {
    for (const session of this.execSessions.values()) {
      session.close()
    }
    this.execSessions.clear()
    for (const session of this.sessions.values()) {
      session.close()
    }
    this.sessions.clear()
  }
}
