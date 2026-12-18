import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ShellSessionBuffer } from '../shell/session-buffer'
import type { ManagedShellSession, ShellSessionOutput } from '../shell/types'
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

const MAX_CAPTURE_CHARS = 2_000_000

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

export class LocalShellManager {
  private readonly sessions = new Map<string, ManagedShellSession>()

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
    const child = spawn(built.file, built.args, {
      cwd,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLUMNS: String(Math.max(20, options.cols ?? 120)),
        LINES: String(Math.max(5, options.rows ?? 30))
      },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    const buffer = new ShellSessionBuffer()
    const id = `local-shell-${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()

    child.stdout.on('data', (chunk: Buffer) => buffer.append(chunk))
    child.stderr.on('data', (chunk: Buffer) => buffer.append(chunk))
    child.on('error', (error) => {
      buffer.append(`\n[本地 Shell 错误] ${error.message}\n`)
      buffer.markClosed()
    })
    child.on('close', (code) => {
      buffer.append(`\n[本地 Shell 已退出${code === null ? '' : `，退出码 ${code}`}]\n`)
      buffer.markClosed()
    })

    const toOutput = (waitMs: number, maxChars?: number): Promise<ShellSessionOutput> => {
      return buffer.waitForOutput(waitMs).then(() => ({
        output: buffer.take(maxChars),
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
        if (buffer.isClosed() || child.stdin.destroyed) {
          return { output: '', closed: true }
        }
        child.stdin.write(data)
        return toOutput(waitMs, maxChars)
      },
      async read(waitMs = 0, maxChars = 12_000) {
        return toOutput(waitMs, maxChars)
      },
      async interrupt(waitMs = 300, maxChars = 12_000) {
        if (buffer.isClosed()) return { output: '', closed: true }
        if (process.platform === 'win32') {
          terminateChildProcess(child)
          buffer.append('\n[已中断本地 Shell 会话]\n')
          buffer.markClosed()
        } else {
          try {
            if (child.pid) process.kill(-child.pid, 'SIGINT')
            else child.kill('SIGINT')
          } catch {
            child.kill('SIGINT')
          }
        }
        return toOutput(waitMs, maxChars)
      },
      resize(cols, rows) {
        if (process.platform !== 'win32' && child.pid) {
          try {
            process.kill(child.pid, 'SIGWINCH')
          } catch {
            // Ignore resize errors for shells without PTY support.
          }
        }
        void cols
        void rows
      },
      close() {
        if (buffer.isClosed()) return
        terminateChildProcess(child, true)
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
    return closed
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) {
      session.close()
    }
    this.sessions.clear()
  }
}
