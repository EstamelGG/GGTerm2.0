import { translate } from '@shared/i18n'
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import * as pty from 'node-pty'
import { expandHomePath } from './local-files'
import { resolveLocalShellCandidates } from './local-shell-command'
import { errorMessage } from '@shared/error-message'
import type { ShellLaunchKind } from '@shared/ipc'
import { execStartFailure, ShellSessionManager, type ExecOptions } from '../shell/shell-session-manager'
import { ShellInput } from '../shell/shell-input'
import { isPythonRepl } from '../shell/exec-transcript'
import { ShellSessionBuffer } from '../shell/session-buffer'
import type { ManagedShellSession, UnifiedExecResult } from '../shell/types'

export interface LocalShellStartOptions {
  cwd?: string
  shell?: ShellLaunchKind
  cols?: number
  rows?: number
}

interface LocalUnifiedExecOptions extends ExecOptions {
  shell?: ShellLaunchKind
  env?: NodeJS.ProcessEnv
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
    throw new Error(translate("工作目录不存在：{0}", { 0: resolved }))
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw new Error(translate("工作目录不是文件夹：{0}", { 0: resolved }))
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

export class LocalShellManager extends ShellSessionManager {
  protected readonly kind = 'local'

  async execUnified(
    command: string,
    options: LocalUnifiedExecOptions = {}
  ): Promise<UnifiedExecResult> {
    const started = Date.now()
    const tty = options.tty ?? false

    let cwd: string
    try {
      cwd = resolveWorkingDirectory(options.cwd)
    } catch (error) {
      return execStartFailure(errorMessage(error), started, tty)
    }
    if (options.abortSignal?.aborted) {
      return execStartFailure(translate("命令已中止"), started, tty, undefined, 'terminated')
    }

    const candidates = resolveLocalShellCandidates(
      options.shell ?? 'auto',
      'one-shot',
      command
    )
    if (candidates.length === 0) {
      return execStartFailure(translate("未找到可用的本地 Shell"), started, tty)
    }
    const id = `local-exec-${randomUUID().slice(0, 8)}`
    const now = Date.now()
    let ptyProcess: pty.IPty | null = null
    let childProcess: ChildProcess | null = null

    let startError: unknown = null
    for (const candidate of candidates) {
      try {
        if (tty) {
          ptyProcess = spawnLocalPty(candidate.file, candidate.args, cwd, options)
        } else {
          childProcess = spawn(candidate.file, candidate.args, {
            cwd,
            env: { ...process.env, ...options.env },
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe']
          })
        }
        startError = null
        break
      } catch (error) {
        startError = error
        try {
          ptyProcess?.kill()
        } catch {
          // Try the next shell candidate.
        }
        ptyProcess = null
        childProcess = null
      }
    }
    if (startError || (!ptyProcess && !childProcess)) {
      return execStartFailure(
        errorMessage(startError ?? new Error(translate("未找到可用的本地 Shell"))),
        started,
        tty
      )
    }

    const session = this.createExecSession({
      id,
      hostId: '',
      hostAlias: '本机',
      command,
      cwd,
      tty,
      createdAt: now,
      input: new ShellInput(ptyProcess ? (text) => ptyProcess.write(text) : childProcess!.stdin!, {
        tty,
        python: isPythonRepl(command),
        interrupt: () => childProcess?.kill('SIGINT')
      }),
      terminate() {
        try {
          ptyProcess?.kill()
          childProcess?.stdin?.end()
        } catch {
          // The process may have already exited.
        }
        if (childProcess) terminateChildProcess(childProcess)
      }
    }, options)

    if (ptyProcess) {
      ptyProcess.onData(session.stdout)
      ptyProcess.onExit(({ exitCode }) => session.finish(exitCode))
    } else if (childProcess) {
      childProcess.stdin?.on('error', (error) =>
        session.finish(null, error.message, 'failed', 'write')
      )
      childProcess.stdout?.setEncoding('utf8').on('data', session.stdout)
      childProcess.stderr?.setEncoding('utf8').on('data', session.stderr)
      childProcess.on('error', (error) =>
        session.finish(null, error.message, 'start_failed', 'start')
      )
      childProcess.on('close', (code, signal) => {
        if (typeof code === 'number') {
          session.finish(code)
        } else {
          session.finish(
            null,
            undefined,
            signal ? 'terminated' : 'unknown',
            signal ? 'aborted' : 'unknown'
          )
        }
      })
    }
    return session.waitForResult(started)
  }

  startShellSession(options: LocalShellStartOptions = {}): ManagedShellSession {
    const cwd = resolveWorkingDirectory(options.cwd)
    const candidates = resolveLocalShellCandidates(
      options.shell ?? 'auto',
      'interactive'
    )
    if (candidates.length === 0) {
      throw new Error(translate("未找到可用的本地 Shell"))
    }
    let ptyProcess: pty.IPty | null = null
    let startError: unknown = null
    for (const candidate of candidates) {
      try {
        ptyProcess = spawnLocalPty(candidate.file, candidate.args, cwd, options)
        startError = null
        break
      } catch (error) {
        startError = error
      }
    }
    if (!ptyProcess) {
      throw startError instanceof Error ? startError : new Error(translate("无法启动本地 Shell"))
    }

    const buffer = new ShellSessionBuffer(1_000_000, 0)
    const id = `local-shell-${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()

    const input = new ShellInput((text) => ptyProcess.write(text), { tty: true })
    ptyProcess.onData((data) => {
      input.observe('stdout', data)
      buffer.append(data)
    })
    ptyProcess.onExit(({ exitCode }) => {
      buffer.append(translate("\r\n[本地 Shell 已退出，退出码 {0}]\r\n", { 0: exitCode }))
      input.close()
      buffer.markClosed()
    })

    const session: ManagedShellSession = {
      id,
      kind: 'local',
      hostId: '',
      hostAlias: '本机',
      label: translate("本地 · {0}", { 0: cwd }),
      cwd,
      createdAt,
      writeInput: (data) => input.write(data),
      readRaw: (waitMs, maxChars) => buffer.readRaw(waitMs, maxChars),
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
        input.close()
        buffer.markClosed()
      },
      isClosed() {
        return buffer.isClosed()
      }
    }

    this.shellSessions.set(id, session)
    return session
  }

  disposeAll(): void {
    this.disposeExecSessions()
    for (const session of this.shellSessions.values()) {
      session.close()
    }
    this.shellSessions.clear()
  }
}
