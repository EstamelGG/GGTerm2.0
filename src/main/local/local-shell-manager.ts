import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import * as pty from 'node-pty'
import { ShellSessionBuffer } from '../shell/session-buffer'
import {
  truncateHeadTail,
  type ManagedShellSession,
  type ShellSessionOutput,
  type UnifiedExecResult,
  type UnifiedExecSessionSummary
} from '../shell/types'
import type { CommandOutputListener } from '@shared/types'

export type LocalShellKind = 'auto' | 'powershell' | 'cmd' | 'bash' | 'sh'

export interface LocalExecOptions {
  cwd?: string
  timeoutMs?: number
  shell?: LocalShellKind
  env?: NodeJS.ProcessEnv
  onOutput?: CommandOutputListener
}

export interface LocalExecResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  durationMs: number
  error?: string
}

export interface LocalShellStartOptions {
  cwd?: string
  shell?: LocalShellKind
  cols?: number
  rows?: number
  ownerThreadId?: string
}

export interface LocalUnifiedExecOptions extends LocalExecOptions {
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

const MAX_CAPTURE_CHARS = 2_000_000
const MAX_LOCAL_EXEC_SESSIONS = 32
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

function expandHomePath(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2))
  }
  return input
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

function appendCapped(target: string, chunk: Buffer | string): string {
  const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
  if (target.length + text.length <= MAX_CAPTURE_CHARS) return target + text
  return target.slice(-(MAX_CAPTURE_CHARS - text.length)) + text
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

function terminateChildProcess(child: ChildProcess, processGroup = false): void {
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
  if (processGroup && child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  } else {
    child.kill('SIGTERM')
  }
  const timer = setTimeout(() => {
    if (child.exitCode !== null) return
    if (processGroup && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL')
        return
      } catch {
        // Fall back to signaling the direct child when the process group is gone.
      }
    }
    child.kill('SIGKILL')
  }, 800)
  timer.unref?.()
}

interface LocalExecSession {
  readonly id: string
  readonly command: string
  readonly cwd: string
  readonly tty: boolean
  readonly createdAt: number
  lastActivityAt: number
  readonly ownerThreadId?: string
  readonly ptyProcess: pty.IPty | null
  readonly childProcess: ChildProcess | null
  readonly ptyBuffer: ShellSessionBuffer | null
  stdoutChunk: string
  stderrChunk: string
  closed: boolean
  exitCode: number | null
  liveOutputListener: CommandOutputListener | null
  readonly closeWaiters: Set<() => void>
  close: () => void
}

export class LocalShellManager {
  private readonly sessions = new Map<string, ManagedShellSession>()
  private readonly execSessions = new Map<string, LocalExecSession>()

  private pruneExecSessionsIfNeeded(): void {
    for (const [id, session] of this.execSessions) {
      if (session.closed) {
        this.execSessions.delete(id)
      }
    }
    if (this.execSessions.size < MAX_LOCAL_EXEC_SESSIONS) return
    const oldest = Array.from(this.execSessions.values()).sort(
      (a, b) => a.lastActivityAt - b.lastActivityAt
    )
    while (this.execSessions.size >= MAX_LOCAL_EXEC_SESSIONS && oldest.length > 0) {
      const victim = oldest.shift()!
      victim.close()
      this.execSessions.delete(victim.id)
    }
  }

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

    const built = buildOneShotCommand(command, options.shell ?? 'auto')
    const id = `local-exec-${randomUUID().slice(0, 8)}`
    const now = Date.now()
    let ptyProcess: pty.IPty | null = null
    let childProcess: ChildProcess | null = null
    const ptyBuffer = tty ? new ShellSessionBuffer() : null

    try {
      if (tty) {
        const cols = Math.max(20, Math.min(240, options.cols ?? 120))
        const rows = Math.max(5, Math.min(80, options.rows ?? 30))
        ensurePtySpawnHelperExecutable()
        ptyProcess = pty.spawn(built.file, built.args, {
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

    await new Promise<void>((resolve) => {
      if (session.closed) {
        resolve()
        return
      }
      const onDone = () => {
        clearTimeout(timer)
        session.closeWaiters.delete(onDone)
        resolve()
      }
      const timer = setTimeout(onDone, yieldMs)
      session.closeWaiters.add(onDone)
    })

    session.liveOutputListener = null
    const output = ptyBuffer
      ? ptyBuffer.take(maxChars)
      : truncateHeadTail(session.stdoutChunk, maxChars)
    const stderr = ptyBuffer
      ? ''
      : truncateHeadTail(session.stderrChunk, maxChars)
    session.stdoutChunk = ''
    session.stderrChunk = ''

    if (session.closed) {
      return {
        ok: session.exitCode === 0,
        running: false,
        output,
        ...(stderr ? { stderr } : {}),
        exitCode: session.exitCode,
        durationMs: Date.now() - started,
        tty,
        hostAlias: '本机'
      }
    }

    this.pruneExecSessionsIfNeeded()
    this.execSessions.set(id, session)
    return {
      ok: true,
      sessionId: id,
      running: true,
      output,
      ...(stderr ? { stderr } : {}),
      exitCode: null,
      durationMs: Date.now() - started,
      tty,
      hostAlias: '本机'
    }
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

    if (!session.closed) {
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

    session.liveOutputListener = null
    const output = session.ptyBuffer
      ? session.ptyBuffer.take(maxChars)
      : truncateHeadTail(session.stdoutChunk, maxChars)
    const stderr = session.ptyBuffer
      ? ''
      : truncateHeadTail(session.stderrChunk, maxChars)
    session.stdoutChunk = ''
    session.stderrChunk = ''

    if (session.closed) {
      this.execSessions.delete(session.id)
      return {
        ok: session.exitCode === 0,
        running: false,
        output,
        ...(stderr ? { stderr } : {}),
        exitCode: session.exitCode,
        durationMs: Date.now() - started,
        tty: session.tty,
        hostAlias: '本机'
      }
    }

    return {
      ok: true,
      sessionId: session.id,
      running: true,
      output,
      ...(stderr ? { stderr } : {}),
      exitCode: null,
      durationMs: Date.now() - started,
      tty: session.tty,
      hostAlias: '本机'
    }
  }

  getExecSession(sessionId: string): UnifiedExecSessionSummary | null {
    const s = this.execSessions.get(sessionId)
    if (!s) return null
    return {
      sessionId: s.id,
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      command: s.command,
      cwd: s.cwd,
      tty: s.tty,
      running: !s.closed,
      createdAt: s.createdAt,
      lastActivityAt: s.lastActivityAt,
      ownerThreadId: s.ownerThreadId
    }
  }

  listExecSessions(ownerThreadId?: string): UnifiedExecSessionSummary[] {
    const result: UnifiedExecSessionSummary[] = []
    for (const s of this.execSessions.values()) {
      if (s.closed) continue
      if (ownerThreadId && s.ownerThreadId !== ownerThreadId) continue
      result.push({
        sessionId: s.id,
        kind: 'local',
        hostId: '',
        hostAlias: '本机',
        command: s.command,
        cwd: s.cwd,
        tty: s.tty,
        running: !s.closed,
        createdAt: s.createdAt,
        lastActivityAt: s.lastActivityAt,
        ownerThreadId: s.ownerThreadId
      })
    }
    return result
  }

  closeExecSession(sessionId: string): boolean {
    const s = this.execSessions.get(sessionId)
    if (!s) return false
    s.close()
    this.execSessions.delete(sessionId)
    return true
  }

  async execCommand(command: string, options: LocalExecOptions = {}): Promise<LocalExecResult> {
    const started = Date.now()
    const timeoutMs = Math.max(500, Math.min(30 * 60_000, options.timeoutMs ?? 30_000))
    let cwd: string
    try {
      cwd = resolveWorkingDirectory(options.cwd)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        stdout: '',
        stderr: message,
        exitCode: null,
        durationMs: Date.now() - started,
        error: message
      }
    }

    const built = buildOneShotCommand(command, options.shell ?? 'auto')
    return new Promise<LocalExecResult>((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false

      const child = spawn(built.file, built.args, {
        cwd,
        env: { ...process.env, ...options.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      const finish = (result: LocalExecResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }

      const timer = setTimeout(() => {
        timedOut = true
        terminateChildProcess(child)
      }, timeoutMs)

      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        stdout = appendCapped(stdout, text)
        options.onOutput?.('stdout', text)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        stderr = appendCapped(stderr, text)
        options.onOutput?.('stderr', text)
      })
      child.on('error', (error) => {
        finish({
          ok: false,
          stdout,
          stderr: stderr || error.message,
          exitCode: null,
          durationMs: Date.now() - started,
          error: error.message
        })
      })
      child.on('close', (code) => {
        if (timedOut) {
          finish({
            ok: false,
            stdout,
            stderr,
            exitCode: code,
            durationMs: Date.now() - started,
            error: `本地命令超时（${timeoutMs}ms）`
          })
          return
        }
        finish({
          ok: code === 0,
          stdout,
          stderr,
          exitCode: code,
          durationMs: Date.now() - started
        })
      })
    })
  }

  startShellSession(options: LocalShellStartOptions = {}): ManagedShellSession {
    const cwd = resolveWorkingDirectory(options.cwd)
    const built = buildInteractiveCommand(options.shell ?? 'auto')
    const cols = Math.max(20, Math.min(240, options.cols ?? 120))
    const rows = Math.max(5, Math.min(80, options.rows ?? 30))
    ensurePtySpawnHelperExecutable()
    const ptyProcess = pty.spawn(built.file, built.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        COLUMNS: String(cols),
        LINES: String(rows)
      }
    })

    const buffer = new ShellSessionBuffer()
    const id = `local-shell-${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()

    ptyProcess.onData((data) => buffer.append(data))
    ptyProcess.onExit(({ exitCode }) => {
      buffer.append(`\r\n[本地 Shell 已退出，退出码 ${exitCode}]\r\n`)
      buffer.markClosed()
    })

    const toOutput = (waitMs: number, maxChars?: number): Promise<ShellSessionOutput> => {
      return buffer.waitForOutput(waitMs, 'agent').then(() => ({
        output: buffer.take(maxChars),
        closed: buffer.isClosed()
      }))
    }
    const toRawOutput = (waitMs: number, maxChars?: number): Promise<ShellSessionOutput> => {
      return buffer.waitForOutput(waitMs, 'terminal').then(() => ({
        output: buffer.takeRaw(maxChars),
        closed: buffer.isClosed()
      }))
    }

    const session: ManagedShellSession = {
      id,
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      label: `本地 · ${cwd}`,
      cwd,
      createdAt,
      ...(options.ownerThreadId ? { ownerThreadId: options.ownerThreadId } : {}),
      async write(data, waitMs = 300, maxChars = 12_000) {
        if (buffer.isClosed()) {
          return { output: '', closed: true }
        }
        try {
          ptyProcess.write(data)
        } catch {
          return { output: '', closed: true }
        }
        return toOutput(waitMs, maxChars)
      },
      writeInput(data) {
        if (buffer.isClosed()) return
        try {
          ptyProcess.write(data)
        } catch {
          // Ignore input after the PTY has exited.
        }
      },
      async read(waitMs = 0, maxChars = 12_000) {
        return toOutput(waitMs, maxChars)
      },
      async readRaw(waitMs = 0, maxChars = 200_000) {
        return toRawOutput(waitMs, maxChars)
      },
      async interrupt(waitMs = 300, maxChars = 12_000) {
        if (buffer.isClosed()) return { output: '', closed: true }
        try {
          ptyProcess.write('\x03')
        } catch {
          return { output: '', closed: true }
        }
        return toOutput(waitMs, maxChars)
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

  listShellSessions(): ManagedShellSession[] {
    return Array.from(this.sessions.values()).filter((session) => !session.isClosed())
  }

  closeShellSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId)
    if (!session) return false
    session.close()
    this.sessions.delete(sessionId)
    return true
  }

  closeShellSessionsForThread(threadId: string): number {
    let closed = 0
    for (const [sessionId, session] of this.sessions) {
      if (session.ownerThreadId !== threadId) continue
      try {
        session.close()
      } catch {
        // Ignore session close errors while removing thread sessions.
      }
      this.sessions.delete(sessionId)
      closed += 1
    }
    for (const [sessionId, session] of this.execSessions) {
      if (session.ownerThreadId !== threadId) continue
      try {
        session.close()
      } catch {
        // Ignore exec session close errors while removing thread sessions.
      }
      this.execSessions.delete(sessionId)
      closed += 1
    }
    return closed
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
