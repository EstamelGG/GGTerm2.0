import { translate } from '@shared/i18n'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify, TextDecoder } from 'node:util'
import ssh2, { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { Duplex } from 'node:stream'
import { errorMessage } from '@shared/error-message'
import {
  applySshSecretToHop,
  classifySshError,
  createSshFailure,
  formatSshFailure,
  SshConnectionError,
  type SshFailureDetail,
  type SshSecretOverride
} from '@shared/ssh-errors'
import {
  buildTestHopFromHost,
  getHostAccounts,
  getHostAddresses,
  getHostJumpChains,
  resolveHostConnectionTarget
} from '@shared/host-utils'
import type {
  TestConnectionHopInput,
  TestConnectionStepResult,
  TestHostConnectionInput,
  TestHostConnectionResult
} from '@shared/ipc'
import type { HostRecord } from '@shared/types'
import { expandHomePath } from '../local/local-files'
import { execStartFailure, ShellSessionManager, type ExecOptions } from '../shell/shell-session-manager'
import { ShellInput } from '../shell/shell-input'
import { isPythonRepl } from '../shell/exec-transcript'
import { ShellSessionBuffer } from '../shell/session-buffer'
import type { ManagedShellSession, UnifiedExecResult } from '../shell/types'

export interface SshSftpOptions {
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
  /** All hosts available for resolving jump-chain hop records. */
  allHosts?: HostRecord[]
  /** Total connection budget across retries for this operation. */
  connectTimeoutMs?: number
  timeoutMs?: number
  operationTimeoutMs?: number
  onConnectRetry?: (attempt: number, totalAttempts: number) => void
  /** Main-process-only one-time password override. Never serialize or return to the model. */
  secretOverride?: SshSecretOverride
}

export interface SshFileEntry {
  name: string
  path: string
  isDirectory: boolean
  isFile: boolean
  isSymlink: boolean
  size: number
  modifiedAt: number
  mode: number
}

export interface SshSftpListResult {
  ok: boolean
  path: string
  entries: SshFileEntry[]
  total: number
  truncated: boolean
  error?: string
  failure?: SshFailureDetail
}

export interface SshSftpReadResult {
  ok: boolean
  path: string
  size?: number
  encoding?: 'utf8' | 'base64'
  content?: string
  binary?: boolean
  errorCode?: 'directory' | 'too-large'
  error?: string
  failure?: SshFailureDetail
}

export interface SshSftpWriteResult {
  ok: boolean
  path: string
  bytes?: number
  error?: string
  failure?: SshFailureDetail
}

class SftpReadError extends Error {
  constructor(
    public readonly code: 'directory' | 'too-large',
    message: string
  ) {
    super(message)
  }
}

export interface SshSftpRenameResult {
  ok: boolean
  fromPath: string
  toPath: string
  error?: string
  failure?: SshFailureDetail
}

export interface SshSftpTransferResult {
  ok: boolean
  localPath?: string
  remotePath?: string
  bytes?: number
  error?: string
  failure?: SshFailureDetail
}

function transferResult(
  localPath: string,
  remotePath: string,
  result:
    | { ok: true; value: number }
    | { ok: false; error: string; failure?: SshFailureDetail }
): SshSftpTransferResult {
  return result.ok
    ? { ok: true, localPath, remotePath, bytes: result.value }
    : {
        ok: false,
        localPath,
        remotePath,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {})
      }
}

export interface SshShellStartOptions extends SshSftpOptions {
  cols?: number
  rows?: number
  term?: string
}

export type SshDedicatedClientResult =
  | { ok: true; client: Client; close: () => void }
  | { ok: false; error: string; failure: SshFailureDetail }

interface SshUnifiedExecOptions extends SshSftpOptions, ExecOptions {
  term?: string
}

const MAX_SFTP_LIST_ENTRIES = 500
const MAX_SFTP_READ_BYTES = 4 * 1024 * 1024
const SSH_POOL_IDLE_TTL_MS = 180_000
const KEYBOARD_PASSWORD_PROMPT_PATTERN = /password|passwd|passphrase|密码|口令/i
export const SSH_CONNECT_ATTEMPT_TIMEOUTS_MS = [5_000, 15_000, 30_000] as const
export const DEFAULT_SSH_CONNECT_TIMEOUT_MS = 50_000
export const MIN_SSH_CONNECT_TIMEOUT_MS = 1_000
export const MAX_SSH_CONNECT_TIMEOUT_MS = 60_000

export function clampSshConnectTimeout(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_SSH_CONNECT_TIMEOUT_MS
  }
  return Math.max(
    MIN_SSH_CONNECT_TIMEOUT_MS,
    Math.min(MAX_SSH_CONNECT_TIMEOUT_MS, Math.round(value))
  )
}

export function buildSshConnectAttemptTimeouts(totalTimeoutMs?: number): number[] {
  let remaining = clampSshConnectTimeout(totalTimeoutMs)
  const attempts: number[] = []
  for (const cap of SSH_CONNECT_ATTEMPT_TIMEOUTS_MS) {
    if (remaining <= 0) break
    const timeout = Math.min(cap, remaining)
    attempts.push(timeout)
    remaining -= timeout
  }
  if (remaining > 0 && attempts.length > 0) {
    attempts[attempts.length - 1] = (attempts[attempts.length - 1] ?? 0) + remaining
  }
  return attempts
}

export function isRetryableSshConnectError(error: unknown): boolean {
  return classifySshError(error).retryable
}

function hopEndpoint(hop: TestConnectionHopInput): string {
  return `${hop.hostname.trim() || translate("未填")}:${hop.port}`
}

function connectFailureForHop(params: {
  role: 'hop' | 'target'
  hop: TestConnectionHopInput
  hopIndex: number
  hopCount: number
  hostAlias: string
  error?: unknown
  timeout?: boolean
}): SshFailureDetail {
  return createSshFailure({
    ...(params.timeout
      ? { code: 'timeout' as const, reason: translate("连接超时"), retryable: true }
      : { error: params.error }),
    stage: params.role === 'hop' ? 'hop_connect' : 'target_connect',
    endpoint: hopEndpoint(params.hop),
    username: params.hop.username,
    ...(params.role === 'hop'
      ? {
          hopIndex: params.hopIndex,
          hopCount: params.hopCount,
          hopAlias: params.hop.alias
        }
      : { hostAlias: params.hostAlias })
  })
}

function forwardFailureForHop(params: {
  role: 'hop' | 'target'
  hop: TestConnectionHopInput
  hopIndex: number
  hopCount: number
  hostAlias: string
  fromAlias?: string
  error?: unknown
  timeout?: boolean
}): SshFailureDetail {
  return createSshFailure({
    ...(params.timeout
      ? { code: 'timeout' as const, reason: translate("连接超时"), retryable: true }
      : { error: params.error }),
    stage: params.role === 'hop' ? 'hop_forward' : 'target_forward',
    hopCount: params.hopCount,
    ...(params.fromAlias ? { fromAlias: params.fromAlias } : {}),
    ...(params.role === 'hop'
      ? { hopIndex: params.hopIndex, hopAlias: params.hop.alias }
      : { hostAlias: params.hostAlias }),
    endpoint: hopEndpoint(params.hop),
    username: params.hop.username
  })
}

function configFailureForHop(params: {
  role: 'hop' | 'target'
  hop: TestConnectionHopInput
  hopIndex: number
  hopCount: number
  hostAlias: string
  reason: string
}): SshFailureDetail {
  return createSshFailure({
    code: 'config_invalid',
    reason: params.reason,
    stage: 'config',
    retryable: false,
    ...(params.role === 'hop'
      ? {
          hopIndex: params.hopIndex,
          hopCount: params.hopCount,
          hopAlias: params.hop.alias
        }
      : { hostAlias: params.hostAlias }),
    endpoint: hopEndpoint(params.hop),
    username: params.hop.username
  })
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(message))
    }, timeoutMs)
    timer.unref?.()
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function hashSecret(value?: string): string {
  if (!value) return ''
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}

function quoteRemoteShellPath(dirPath: string): string {
  const trimmed = dirPath.trim()
  if (trimmed === '~') return '~'
  if (trimmed.startsWith('~/')) {
    const rest = trimmed.slice(2).replace(/'/g, `'\\''`)
    return `~/'${rest}'`
  }
  return `'${trimmed.replace(/'/g, `'\\''`)}'`
}

function normalizePrivateKeyMaterial(raw: string): string {
  let value = raw.replace(/\r\n?/g, '\n').trim()
  if (!value.includes('\n') && value.includes('\\n')) {
    value = value.replace(/\\n/g, '\n')
  }
  return value ? `${value}\n` : ''
}

function decodeSftpBuffer(
  buffer: Buffer,
  encoding: 'auto' | 'utf8' | 'base64'
): { encoding: 'utf8' | 'base64'; content: string; binary: boolean } {
  if (encoding === 'base64') {
    return { encoding: 'base64', content: buffer.toString('base64'), binary: true }
  }
  if (encoding === 'utf8') {
    return { encoding: 'utf8', content: buffer.toString('utf8'), binary: false }
  }

  const sniffLength = Math.min(buffer.length, 8192)
  for (let index = 0; index < sniffLength; index += 1) {
    if (buffer[index] === 0) {
      return { encoding: 'base64', content: buffer.toString('base64'), binary: true }
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    return { encoding: 'utf8', content: decoder.decode(buffer), binary: false }
  } catch {
    return { encoding: 'base64', content: buffer.toString('base64'), binary: true }
  }
}

interface SshChainHandle {
  targetClient: Client
  cleanup: () => void
}

interface PooledSshChain {
  key: string
  hostId: string
  chain: SshChainHandle
  activeRefs: number
  closed: boolean
  idleTimer: NodeJS.Timeout | null
}

// Stop waiting for this operation without cancelling a shared connection attempt.
// Ownership of a late resource stays here instead of passing to the caller.
function waitForExecResource<T>(
  pending: Promise<T>,
  signal: AbortSignal | undefined,
  discard: (value: T) => void
): Promise<T | null> {
  if (!signal) return pending
  return new Promise((resolve, reject) => {
    const abort = () => resolve(null)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    pending.then(
      value => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) discard(value)
        else resolve(value)
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      }
    )
  })
}

function requestExecStop(stream: ClientChannel, tty: boolean): void {
  try {
    if (tty) stream.write('\x03')
    else stream.signal('KILL')
  } catch {
    // A peer may reject signals or close the input before the channel itself.
  }
  try {
    stream.end()
    stream.close()
  } catch {
    // The channel may already be closed.
  }
}

function unknownExecOutcome(): string {
  return translate("执行结果：{0}", { 0: translate("未知") })
}

interface PooledChainLease {
  targetClient: Client
  release: () => void
  invalidate: () => void
}

type OpenChainResult =
  | { ok: true; chain: SshChainHandle }
  | { ok: false; error: string; failure: SshFailureDetail }

type AcquirePoolResult =
  | { ok: true; lease: PooledChainLease }
  | { ok: false; error: string; failure: SshFailureDetail }

/**
 * Manages ssh2 connections in the Electron main process, including multi-hop
 * jump chains, connection pooling, unified exec (auto-yielding live sessions),
 * SFTP file operations, and interactive PTY shells.
 */
export class SshManager extends ShellSessionManager {
  protected readonly kind = 'remote'
  private readonly activeClients = new Set<Client>()
  private readonly connectionPool = new Map<string, PooledSshChain>()
  private readonly pendingPoolOpens = new Map<string, Promise<OpenChainResult>>()

  private buildPoolKey(host: HostRecord, opts: SshSftpOptions): string | null {
    const { address, account, jumpChain } = resolveHostConnectionTarget(host, {
      addressId: opts.addressId,
      accountId: opts.accountId,
      jumpChainId: opts.jumpChainId,
      direct: opts.direct
    })
    const allHostsMap = new Map((opts.allHosts ?? []).map((item) => [item.id, item]))
    const hopParts: string[] = []
    for (const hopId of jumpChain?.hopHostIds ?? []) {
      const hopHost = allHostsMap.get(hopId)
      if (!hopHost) return null
      const hop = applySshSecretToHop(
        buildTestHopFromHost(hopHost),
        hopHost.id,
        opts.secretOverride
      )
      hopParts.push(
        `${hop.hostname}:${hop.port}:${hop.username}:${hop.authMethod}:${hop.privateKeyPath ?? ''}:${hashSecret(hop.password)}:${hashSecret(hop.privateKey)}`
      )
    }
    const targetHop = applySshSecretToHop(
      buildTestHopFromHost(host, { address, account }),
      host.id,
      opts.secretOverride
    )
    const targetPart = `${host.id}|${address.hostname}:${address.port}|${targetHop.username}|${targetHop.authMethod}|${targetHop.privateKeyPath ?? ''}|${hashSecret(targetHop.password)}|${hashSecret(targetHop.privateKey)}`
    return `${hopParts.join('->')}==>${targetPart}`
  }

  private evictPooledEntry(entry: PooledSshChain): void {
    if (entry.closed) return
    entry.closed = true
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = null
    }
    if (this.connectionPool.get(entry.key) === entry) {
      this.connectionPool.delete(entry.key)
    }
    entry.chain.cleanup()
  }

  private createLease(entry: PooledSshChain): PooledChainLease {
    entry.activeRefs += 1
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = null
    }
    let released = false
    return {
      targetClient: entry.chain.targetClient,
      release: () => {
        if (released) return
        released = true
        entry.activeRefs = Math.max(0, entry.activeRefs - 1)
        if (!entry.closed && entry.activeRefs === 0) {
          entry.idleTimer = setTimeout(() => {
            if (entry.activeRefs === 0) {
              this.evictPooledEntry(entry)
            }
          }, SSH_POOL_IDLE_TTL_MS)
          entry.idleTimer.unref?.()
        }
      },
      invalidate: () => {
        if (!released) {
          released = true
          entry.activeRefs = Math.max(0, entry.activeRefs - 1)
        }
        this.evictPooledEntry(entry)
      }
    }
  }

  private async acquirePooledChain(
    host: HostRecord,
    opts: SshSftpOptions,
    timeoutMs = DEFAULT_SSH_CONNECT_TIMEOUT_MS
  ): Promise<AcquirePoolResult> {
    const key = this.buildPoolKey(host, opts)
    if (!key) {
      const opened = await this.openChain(host, opts, timeoutMs)
      if (!opened.ok) return opened
      return {
        ok: true,
        lease: {
          targetClient: opened.chain.targetClient,
          release: () => opened.chain.cleanup(),
          invalidate: () => opened.chain.cleanup()
        }
      }
    }

    const existing = this.connectionPool.get(key)
    if (existing && !existing.closed) {
      return { ok: true, lease: this.createLease(existing) }
    }

    let pending = this.pendingPoolOpens.get(key)
    if (!pending) {
      pending = this.openChain(host, opts, timeoutMs)
      this.pendingPoolOpens.set(key, pending)
      void pending.finally(() => {
        if (this.pendingPoolOpens.get(key) === pending) {
          this.pendingPoolOpens.delete(key)
        }
      })
    }

    const opened = await pending
    if (!opened.ok) return opened

    const alreadyRegistered = this.connectionPool.get(key)
    if (alreadyRegistered && !alreadyRegistered.closed) {
      return { ok: true, lease: this.createLease(alreadyRegistered) }
    }

    const entry: PooledSshChain = {
      key,
      hostId: host.id,
      chain: opened.chain,
      activeRefs: 0,
      closed: false,
      idleTimer: null
    }
    const onDisconnect = () => this.evictPooledEntry(entry)
    opened.chain.targetClient.once('close', onDisconnect)
    opened.chain.targetClient.once('end', onDisconnect)
    opened.chain.targetClient.on('error', onDisconnect)

    this.connectionPool.set(key, entry)
    return { ok: true, lease: this.createLease(entry) }
  }

  async execProbe(
    host: HostRecord,
    command: string,
    options: SshSftpOptions & { timeoutMs?: number } = {}
  ): Promise<
    | { ok: true; stdout: string; stderr: string; exitCode: number }
    | { ok: false; error: string; failure?: SshFailureDetail }
  > {
    const timeoutMs = Math.max(2_000, Math.min(15_000, options.timeoutMs ?? 8_000))
    const connectTimeoutMs = clampSshConnectTimeout(options.connectTimeoutMs)
    const acquired = await this.acquirePooledChain(host, options, connectTimeoutMs)
    if (!acquired.ok) {
      return { ok: false, error: acquired.error, failure: acquired.failure }
    }
    const { lease } = acquired

    return new Promise((resolve) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      let activeStream: ClientChannel | null = null

      const finish = (
        result:
          | { ok: true; stdout: string; stderr: string; exitCode: number }
          | { ok: false; error: string },
        invalidate = false
      ) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (invalidate) lease.invalidate()
        else lease.release()
        resolve(result)
      }

      const timer = setTimeout(() => {
        try {
          activeStream?.close()
        } catch {
          // Ignore stream cleanup errors on timeout.
        }
        finish({ ok: false, error: translate("指标采样超时（>{0}s）", { 0: Math.round(timeoutMs / 1000) }) }, true)
      }, timeoutMs)

      lease.targetClient.exec(command, {}, (error, stream) => {
        if (error) {
          finish({ ok: false, error: this.formatSshError(error) }, true)
          return
        }
        activeStream = stream
        stream.on('data', (chunk: Buffer) => {
          if (stdout.length < 131_072) stdout += chunk.toString('utf8')
        })
        stream.stderr?.on('data', (chunk: Buffer) => {
          if (stderr.length < 32_768) stderr += chunk.toString('utf8')
        })
        stream.on('error', (streamErr: Error) => {
          finish({ ok: false, error: this.formatSshError(streamErr) }, true)
        })
        stream.on('close', (code: number | null) => {
          finish({ ok: true, stdout, stderr, exitCode: typeof code === 'number' ? code : 0 })
        })
      })
    })
  }

  async execUnified(
    host: HostRecord,
    command: string,
    options: SshUnifiedExecOptions = {}
  ): Promise<UnifiedExecResult> {
    const started = Date.now()
    const tty = options.tty ?? false
    const connectTimeout = clampSshConnectTimeout(options.connectTimeoutMs ?? options.timeoutMs)
    const finalCommand = options.cwd?.trim()
      ? `cd ${quoteRemoteShellPath(options.cwd)} && ${command}`
      : command

    const { abortSignal, ...sessionOptions } = options
    const cancelledBeforeDispatch = () =>
      execStartFailure(translate("命令已中止"), started, tty, host, 'terminated')
    if (abortSignal?.aborted) return cancelledBeforeDispatch()

    const acquired = await waitForExecResource(
      this.acquirePooledChain(host, options, connectTimeout),
      abortSignal,
      result => {
        if (result.ok) result.lease.release()
      }
    )
    if (!acquired || abortSignal?.aborted) {
      if (acquired?.ok) acquired.lease.release()
      return cancelledBeforeDispatch()
    }
    if (!acquired.ok) {
      return {
        ...execStartFailure(acquired.error, started, tty, host, 'start_failed'),
        failure: acquired.failure
      }
    }

    const { lease } = acquired
    const execOptions = tty
      ? {
          pty: {
            term: options.term ?? 'xterm-256color',
            cols: Math.max(20, Math.min(240, options.cols ?? 120)),
            rows: Math.max(5, Math.min(80, options.rows ?? 30))
          }
        }
      : {}

    let stream: ClientChannel | null
    try {
      const channel = new Promise<ClientChannel>((resolve, reject) => {
        lease.targetClient.exec(finalCommand, execOptions, (error, value) => {
          if (error) reject(error)
          else resolve(value)
        })
      })
      stream = await waitForExecResource(channel, abortSignal, late => {
        late.on('error', () => {})
        requestExecStop(late, tty)
      })
    } catch (error) {
      lease.invalidate()
      const failure = createSshFailure({ error, stage: 'operation' })
      return {
        ...execStartFailure(formatSshFailure(failure), started, tty, host, 'failed', 'transport'),
        failure
      }
    }
    if (!stream) {
      lease.release()
      return {
        ...execStartFailure(unknownExecOutcome(), started, tty, host, 'failed', 'aborted'),
        state: 'unknown',
        succeeded: null
      }
    }

    const id = `remote-exec-${randomUUID().slice(0, 8)}`
    const now = Date.now()

    const requestStop = () => requestExecStop(stream, tty)
    const session = this.createExecSession({
      id,
      hostId: host.id,
      hostAlias: host.alias,
      command,
      cwd: options.cwd,
      tty,
      createdAt: now,
      input: new ShellInput(stream, {
        tty,
        remote: true,
        python: isPythonRepl(command),
        interrupt: () => stream.signal('INT')
      }),
      terminate: requestStop,
      release() {
        abortSignal?.removeEventListener('abort', onAbort)
        lease.release()
      }
    }, sessionOptions)

    function onAbort() {
      requestStop()
      session.finish(null, unknownExecOutcome(), 'unknown', 'aborted')
    }

    stream.setEncoding('utf8').on('data', session.stdout)
    stream.stderr.setEncoding('utf8').on('data', session.stderr)
    stream.on('close', (code: number | null, signal?: string) => {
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
    stream.on('error', (error: Error) =>
      session.finish(null, errorMessage(error), 'failed', 'transport')
    )
    if (abortSignal?.aborted) onAbort()
    else abortSignal?.addEventListener('abort', onAbort, { once: true })
    const result = await session.waitForResult(started)
    return result.state === 'unknown' ? { ...result, succeeded: null } : result
  }

  private async openChain(
    host: HostRecord,
    opts: SshSftpOptions,
    totalTimeoutMs = DEFAULT_SSH_CONNECT_TIMEOUT_MS
  ): Promise<OpenChainResult> {
    const attempts = buildSshConnectAttemptTimeouts(totalTimeoutMs)
    let lastFailure = createSshFailure({
      code: 'timeout',
      reason: translate("连接超时"),
      retryable: true,
      stage: 'target_connect',
      hostAlias: host.alias
    })
    for (let index = 0; index < attempts.length; index += 1) {
      if (index > 0) {
        try {
          opts.onConnectRetry?.(index + 1, attempts.length)
        } catch {}
      }
      const result = await this.openChainAttempt(host, opts, attempts[index]!)
      if (result.ok) return result
      lastFailure = result.failure
      if (index === attempts.length - 1 || !result.failure.retryable) {
        const message = formatSshFailure(result.failure)
        return {
          ok: false,
          error: index > 0 ? translate("{0}（已重试 {1} 次）", { 0: message, 1: index }) : message,
          failure: result.failure
        }
      }
    }
    return {
      ok: false,
      error: formatSshFailure(lastFailure),
      failure: lastFailure
    }
  }

  private async openChainAttempt(
    host: HostRecord,
    opts: SshSftpOptions,
    timeoutMs: number
  ): Promise<OpenChainResult> {
    if (opts.addressId && !getHostAddresses(host).some((item) => item.id === opts.addressId)) {
      const failure = createSshFailure({
        code: 'config_invalid',
        reason: translate("地址不存在：{0}", { 0: opts.addressId }),
        stage: 'config',
        retryable: false,
        hostAlias: host.alias
      })
      return { ok: false, error: formatSshFailure(failure), failure }
    }
    if (opts.accountId && !getHostAccounts(host).some((item) => item.id === opts.accountId)) {
      const failure = createSshFailure({
        code: 'config_invalid',
        reason: translate("账号不存在：{0}", { 0: opts.accountId }),
        stage: 'config',
        retryable: false,
        hostAlias: host.alias
      })
      return { ok: false, error: formatSshFailure(failure), failure }
    }
    if (
      opts.jumpChainId &&
      !getHostJumpChains(host).some((item) => item.id === opts.jumpChainId)
    ) {
      const failure = createSshFailure({
        code: 'config_invalid',
        reason: translate("跳板链不存在：{0}", { 0: opts.jumpChainId }),
        stage: 'config',
        retryable: false,
        hostAlias: host.alias
      })
      return { ok: false, error: formatSshFailure(failure), failure }
    }

    const { address, account, jumpChain } = resolveHostConnectionTarget(host, {
      addressId: opts.addressId,
      accountId: opts.accountId,
      jumpChainId: opts.jumpChainId,
      direct: opts.direct
    })

    const allHosts = opts.allHosts ?? []
    const allHostsMap = new Map(allHosts.map((item) => [item.id, item]))
    const hopHostIds = jumpChain?.hopHostIds ?? []
    const missingHopIds = hopHostIds.filter((id) => !allHostsMap.has(id))
    if (missingHopIds.length > 0) {
      const failure = createSshFailure({
        code: 'hop_missing',
        reason: translate("跳板链所需的跳板主机不存在：{0}", { 0: missingHopIds.join(translate("、")) }),
        stage: 'config',
        retryable: false
      })
      return { ok: false, error: formatSshFailure(failure), failure }
    }
    const hopInputs: TestConnectionHopInput[] = hopHostIds.map((id) =>
      applySshSecretToHop(
        buildTestHopFromHost(allHostsMap.get(id)!),
        id,
        opts.secretOverride
      )
    )
    const targetInput = applySshSecretToHop(
      buildTestHopFromHost(host, { address, account }),
      host.id,
      opts.secretOverride
    )
    const chain: Array<{ role: 'hop' | 'target'; hop: TestConnectionHopInput }> = [
      ...hopInputs.map((hop) => ({ role: 'hop' as const, hop })),
      { role: 'target' as const, hop: targetInput }
    ]

    const openedClients: Client[] = []
    const tunnels: Duplex[] = []
    const cleanup = () => {
      for (let index = tunnels.length - 1; index >= 0; index -= 1) {
        try {
          tunnels[index]!.destroy()
        } catch {
          // Ignore teardown errors for already-closed tunnels.
        }
      }
      tunnels.length = 0
      for (let index = openedClients.length - 1; index >= 0; index -= 1) {
        const client = openedClients[index]!
        this.activeClients.delete(client)
        try {
          client.end()
        } catch {
          // Ignore teardown errors for already-closed clients.
        }
      }
      openedClients.length = 0
    }

    const deadline = Date.now() + timeoutMs
    let previousClient: Client | null = null
    for (let index = 0; index < chain.length; index += 1) {
      const { role, hop } = chain[index]!
      const hopCount = hopInputs.length
      const fromAlias = index > 0 ? chain[index - 1]?.hop.alias : undefined
      let tunnelSock: Duplex | undefined
      if (previousClient) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          cleanup()
          const failure = forwardFailureForHop({
            role,
            hop,
            hopIndex: index,
            hopCount,
            hostAlias: host.alias,
            fromAlias,
            timeout: true
          })
          return { ok: false, error: formatSshFailure(failure), failure }
        }
        try {
          tunnelSock = await this.forwardHop(
            previousClient,
            hop.hostname.trim(),
            hop.port,
            remaining
          )
          tunnels.push(tunnelSock)
        } catch (error) {
          cleanup()
          const failure = forwardFailureForHop({
            role,
            hop,
            hopIndex: index,
            hopCount,
            hostAlias: host.alias,
            fromAlias,
            error
          })
          return { ok: false, error: formatSshFailure(failure), failure }
        }
      }

      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        cleanup()
        const failure = connectFailureForHop({
          role,
          hop,
          hopIndex: index,
          hopCount,
          hostAlias: host.alias,
          timeout: true
        })
        return { ok: false, error: formatSshFailure(failure), failure }
      }
      const built = this.buildConnectConfig(hop, remaining, tunnelSock)
      if (!built.config) {
        cleanup()
        const failure = configFailureForHop({
          role,
          hop,
          hopIndex: index,
          hopCount,
          hostAlias: host.alias,
          reason: built.error ?? translate("配置无效")
        })
        return { ok: false, error: formatSshFailure(failure), failure }
      }
      try {
        const nextClient = await this.connectClient(built.config, remaining)
        openedClients.push(nextClient)
        this.activeClients.add(nextClient)
        previousClient = nextClient
      } catch (error) {
        cleanup()
        const failure = connectFailureForHop({
          role,
          hop,
          hopIndex: index,
          hopCount,
          hostAlias: host.alias,
          error
        })
        return { ok: false, error: formatSshFailure(failure), failure }
      }
    }

    const targetClient = openedClients[openedClients.length - 1]
    if (!targetClient) {
      cleanup()
      const failure = createSshFailure({
        code: 'unknown',
        reason: translate("未能建立目标主机连接"),
        stage: 'target_connect',
        retryable: false,
        hostAlias: host.alias
      })
      return { ok: false, error: formatSshFailure(failure), failure }
    }
    return {
      ok: true,
      chain: {
        targetClient,
        cleanup
      }
    }
  }

  private buildConnectConfig(
    hop: TestConnectionHopInput,
    timeoutMs: number,
    sock?: Duplex
  ): { config?: ConnectConfig; error?: string } {
    if (!hop.hostname.trim()) {
      return { error: translate("地址为空") }
    }
    if (!Number.isInteger(hop.port) || hop.port < 1 || hop.port > 65535) {
      return { error: translate("端口无效") }
    }
    if (!hop.username.trim()) {
      return { error: translate("用户名为空") }
    }

    const config: ConnectConfig = {
      host: hop.hostname.trim(),
      port: hop.port,
      username: hop.username.trim(),
      readyTimeout: timeoutMs,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 4,
      ...(sock ? { sock } : {})
    }

    if (hop.authMethod === 'password') {
      config.password = hop.password ?? ''
    } else if (hop.privateKey?.trim()) {
      const normalized = normalizePrivateKeyMaterial(hop.privateKey)
      if (!normalized) return { error: translate("私钥为空") }
      config.privateKey = Buffer.from(normalized, 'utf8')
    } else if (hop.privateKeyPath?.trim()) {
      try {
        const keyPath = expandHomePath(hop.privateKeyPath.trim())
        config.privateKey = Buffer.from(
          normalizePrivateKeyMaterial(fs.readFileSync(keyPath, 'utf8')),
          'utf8'
        )
      } catch {
        return { error: translate("私钥读取失败") }
      }
    } else if (hop.password) {
      config.password = hop.password
    } else {
      const defaultKey = path.join(os.homedir(), '.ssh', 'id_ed25519')
      const fallbackKey = path.join(os.homedir(), '.ssh', 'id_rsa')
      const keyPath = fs.existsSync(defaultKey)
        ? defaultKey
        : fs.existsSync(fallbackKey)
          ? fallbackKey
          : ''
      if (!keyPath) return { error: translate("未指定私钥") }
      try {
        config.privateKey = fs.readFileSync(keyPath)
      } catch {
        return { error: translate("私钥读取失败") }
      }
    }

    if (config.password) {
      config.tryKeyboard = true
    }

    return { config }
  }

  private connectClient(config: ConnectConfig, timeoutMs: number): Promise<Client> {
    return new Promise((resolve, reject) => {
      const client = new Client()
      const keyboardPassword = config.password
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        client.end()
        reject(new Error(translate("连接超时")))
      }, timeoutMs)

      if (config.tryKeyboard && keyboardPassword) {
        let promptRounds = 0
        client.on(
          'keyboard-interactive',
          (_name, _instructions, _lang, prompts, finish) => {
            promptRounds += 1
            const prompt = prompts.length === 1 ? prompts[0] : undefined
            if (
              promptRounds === 1 &&
              prompt &&
              !prompt.echo &&
              KEYBOARD_PASSWORD_PROMPT_PATTERN.test(prompt.prompt)
            ) {
              finish([keyboardPassword])
              return
            }
            finish([])
          }
        )
      }

      client
        .on('ready', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(client)
        })
        .on('error', (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          client.end()
          reject(error)
        })
        .connect(config)
    })
  }

  private forwardHop(
    client: Client,
    dstHost: string,
    dstPort: number,
    timeoutMs = DEFAULT_SSH_CONNECT_TIMEOUT_MS
  ): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(translate("连接超时")))
      }, Math.max(1, timeoutMs))
      timer.unref?.()
      client.forwardOut('127.0.0.1', 0, dstHost, dstPort, (error, stream) => {
        if (settled) {
          try {
            stream?.destroy()
          } catch {
            // Ignore teardown errors for late streams.
          }
          return
        }
        settled = true
        clearTimeout(timer)
        if (error) {
          reject(error)
          return
        }
        resolve(stream)
      })
    })
  }

  private formatSshError(error: unknown): string {
    return formatSshFailure(createSshFailure({ error, stage: 'operation' }))
  }

  private getSftp(client: Client): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) => {
      client.sftp((error, sftp) => {
        if (error) reject(error)
        else resolve(sftp)
      })
    })
  }

  private async withSftp<T>(
    host: HostRecord,
    opts: SshSftpOptions,
    operation: (sftp: SFTPWrapper) => Promise<T>
  ): Promise<
    | { ok: true; value: T }
    | { ok: false; error: string; code?: string; failure?: SshFailureDetail }
  > {
    const connectTimeoutMs = clampSshConnectTimeout(opts.connectTimeoutMs ?? opts.timeoutMs)
    const acquired = await this.acquirePooledChain(host, opts, connectTimeoutMs)
    if (!acquired.ok) return acquired
    let sftp: SFTPWrapper | null = null
    let failed = false
    try {
      sftp = await withTimeout(
        this.getSftp(acquired.lease.targetClient),
        15_000,
        translate("打开 SFTP 会话超时")
      )
      const operationTimeoutMs = Math.max(
        1_000,
        Math.min(600_000, Math.round(opts.operationTimeoutMs ?? 300_000))
      )
      const value = await withTimeout(operation(sftp), operationTimeoutMs, translate("SFTP 操作超时"))
      return { ok: true, value }
    } catch (error) {
      failed = true
      const failure = createSshFailure({ error, stage: 'operation' })
      return {
        ok: false,
        error: formatSshFailure(failure),
        failure,
        ...(error instanceof SftpReadError ? { code: error.code } : {})
      }
    } finally {
      try {
        sftp?.end()
      } catch {
        // Ignore SFTP teardown errors.
      }
      if (failed && !sftp) acquired.lease.invalidate()
      else acquired.lease.release()
    }
  }

  async listDirectory(
    host: HostRecord,
    remotePath: string,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpListResult> {
    const targetPath = remotePath.trim() || '.'
    const result = await this.withSftp(host, opts, async (sftp) => {
      const entries = await new Promise<
        Array<{
          filename: string
          attrs: {
            isDirectory(): boolean
            isFile(): boolean
            isSymbolicLink(): boolean
            size: number
            mtime: number
            mode: number
          }
        }>
      >((resolve, reject) => {
        sftp.readdir(targetPath, (error, list) => {
          if (error) reject(error)
          else resolve(list as never)
        })
      })
      return entries
    })

    if (!result.ok) {
      return {
        ok: false,
        path: targetPath,
        entries: [],
        total: 0,
        truncated: false,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {})
      }
    }

    const normalized = result.value
      .filter((entry) => entry.filename !== '.' && entry.filename !== '..')
      .map<SshFileEntry>((entry) => ({
        name: entry.filename,
        path:
          targetPath === '.'
            ? entry.filename
            : targetPath.endsWith('/')
              ? `${targetPath}${entry.filename}`
              : `${targetPath}/${entry.filename}`,
        isDirectory: entry.attrs.isDirectory(),
        isFile: entry.attrs.isFile(),
        isSymlink: entry.attrs.isSymbolicLink(),
        size: entry.attrs.size,
        modifiedAt: entry.attrs.mtime * 1000,
        mode: entry.attrs.mode
      }))
      .sort((left, right) => {
        if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
        return left.name.localeCompare(right.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
      })

    const visible = normalized.slice(0, MAX_SFTP_LIST_ENTRIES)
    return {
      ok: true,
      path: targetPath,
      entries: visible,
      total: normalized.length,
      truncated: normalized.length > visible.length
    }
  }

  async readFile(
    host: HostRecord,
    remotePath: string,
    encoding: 'auto' | 'utf8' | 'base64' = 'auto',
    opts: SshSftpOptions & { maxBytes?: number } = {}
  ): Promise<SshSftpReadResult> {
    const targetPath = remotePath.trim()
    if (!targetPath) return { ok: false, path: targetPath, error: translate("远程路径不能为空") }
    const maxBytes = Math.max(
      1024,
      Math.min(MAX_SFTP_READ_BYTES, opts.maxBytes ?? 2 * 1024 * 1024)
    )

    const result = await this.withSftp(host, opts, async (sftp) => {
      const stats = await new Promise<{ size: number; isDirectory(): boolean }>(
        (resolve, reject) => {
          sftp.stat(targetPath, (error, value) => {
            if (error) reject(error)
            else resolve(value as never)
          })
        }
      )
      if (stats.isDirectory()) {
        throw new SftpReadError('directory', translate("目标是目录，无法作为文件读取"))
      }
      if (stats.size > maxBytes) {
        throw new SftpReadError(
          'too-large',
          translate("文件大小 {0} 字节超过读取上限 {1} 字节，请使用 exec_command 读取片段或先下载", { 0: stats.size, 1: maxBytes })
        )
      }
      const buffer = await new Promise<Buffer>((resolve, reject) => {
        sftp.readFile(targetPath, (error, value) => {
          if (error) reject(error)
          else resolve(value as Buffer)
        })
      })
      return { buffer, size: buffer.length }
    })

    if (!result.ok) {
      return {
        ok: false,
        path: targetPath,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {}),
        ...(result.code === 'directory' || result.code === 'too-large'
          ? { errorCode: result.code }
          : {})
      }
    }
    const decoded = decodeSftpBuffer(result.value.buffer, encoding)
    return {
      ok: true,
      path: targetPath,
      size: result.value.size,
      encoding: decoded.encoding,
      content: decoded.content,
      binary: decoded.binary
    }
  }

  async writeFile(
    host: HostRecord,
    remotePath: string,
    content: string,
    encoding: 'utf8' | 'base64' = 'utf8',
    opts: SshSftpOptions = {}
  ): Promise<SshSftpWriteResult> {
    const targetPath = remotePath.trim()
    if (!targetPath) return { ok: false, path: targetPath, error: translate("远程路径不能为空") }
    const data = Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8')
    const result = await this.withSftp(host, opts, async (sftp) => {
      await new Promise<void>((resolve, reject) => {
        sftp.writeFile(targetPath, data, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
      return data.length
    })
    if (!result.ok) {
      return {
        ok: false,
        path: targetPath,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {})
      }
    }
    return { ok: true, path: targetPath, bytes: result.value }
  }

  async uploadFile(
    host: HostRecord,
    localPath: string,
    remotePath: string,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpTransferResult> {
    const resolvedLocal = expandHomePath(localPath.trim())
    const targetRemote = remotePath.trim()
    if (!resolvedLocal || !targetRemote) {
      return { ok: false, localPath: resolvedLocal, remotePath: targetRemote, error: translate("路径不能为空") }
    }
    let size = 0
    try {
      size = (await fsp.stat(resolvedLocal)).size
    } catch (error) {
      return {
        ok: false,
        localPath: resolvedLocal,
        remotePath: targetRemote,
        error: translate("本地文件不可用：{0}", { 0: this.formatSshError(error) })
      }
    }

    const result = await this.withSftp(host, opts, async (sftp) => {
      await new Promise<void>((resolve, reject) => {
        sftp.fastPut(resolvedLocal, targetRemote, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
      return size
    })
    return transferResult(resolvedLocal, targetRemote, result)
  }

  async downloadFile(
    host: HostRecord,
    remotePath: string,
    localPath: string,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpTransferResult> {
    const targetRemote = remotePath.trim()
    const resolvedLocal = path.resolve(expandHomePath(localPath.trim()))
    if (!targetRemote || !localPath.trim()) {
      return { ok: false, localPath: resolvedLocal, remotePath: targetRemote, error: translate("路径不能为空") }
    }

    const result = await this.withSftp(host, opts, async (sftp) => {
      await fsp.mkdir(path.dirname(resolvedLocal), { recursive: true })
      await new Promise<void>((resolve, reject) => {
        sftp.fastGet(targetRemote, resolvedLocal, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
      return (await fsp.stat(resolvedLocal)).size
    })
    return transferResult(resolvedLocal, targetRemote, result)
  }

  async mkdir(
    host: HostRecord,
    remotePath: string,
    recursive = true,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpWriteResult> {
    const targetPath = remotePath.trim()
    if (!targetPath) return { ok: false, path: targetPath, error: translate("远程路径不能为空") }

    const result = await this.withSftp(host, opts, async (sftp) => {
      const stat = promisify(sftp.stat).bind(sftp)
      const { NO_SUCH_FILE, FAILURE } = ssh2.utils.sftp.STATUS_CODE
      const isDirectory = async (pathValue: string): Promise<boolean> => {
        const entry = await stat(pathValue).catch((error: { code?: number | string }) => {
          if (error.code === NO_SUCH_FILE || error.code === 'ENOENT') return null
          throw error
        })
        if (!entry) return false
        if (!entry.isDirectory()) {
          throw new Error(translate("目标不是目录：{0}", { 0: pathValue }))
        }
        return true
      }

      const create = async (pathValue: string) => {
        if (await isDirectory(pathValue)) return
        try {
          await promisify(sftp.mkdir).call(sftp, pathValue)
        } catch (error) {
          // SFTP v3 can report a concurrent mkdir as a generic FAILURE.
          const { code, message } = error as { code?: number | string; message: string }
          const mayExist = code === FAILURE || code === 'EEXIST' || /already exists/i.test(message)
          if (!mayExist || !(await isDirectory(pathValue))) throw error
        }
      }

      if (!recursive) {
        await create(targetPath)
        return
      }
      const parts = targetPath.split('/').filter(Boolean)
      const prefix = targetPath.startsWith('/') ? '/' : ''
      let current = prefix
      for (const part of parts) {
        current = current === '/' ? `/${part}` : current ? `${current}/${part}` : part
        await create(current)
      }
    })
    if (!result.ok) {
      return {
        ok: false,
        path: targetPath,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {})
      }
    }
    return { ok: true, path: targetPath }
  }

  async removePath(
    host: HostRecord,
    remotePath: string,
    recursive = false,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpWriteResult> {
    const targetPath = remotePath.trim()
    if (!targetPath || targetPath === '/' || targetPath === '.') {
      return { ok: false, path: targetPath, error: translate("拒绝删除空的根路径") }
    }
    const result = await this.withSftp(host, opts, async (sftp) => {
      const removeOne = async (value: string): Promise<void> => {
        const stats = await new Promise<{
          isDirectory(): boolean
          isSymbolicLink(): boolean
        }>((resolve, reject) => {
          sftp.lstat(value, (error, stat) => {
            if (error) reject(error)
            else resolve(stat as never)
          })
        })
        if (!stats.isSymbolicLink() && stats.isDirectory()) {
          if (recursive) {
            const children = await new Promise<Array<{ filename: string }>>((resolve, reject) => {
              sftp.readdir(value, (error, list) => {
                if (error) reject(error)
                else resolve(list as never)
              })
            })
            for (const child of children) {
              if (child.filename === '.' || child.filename === '..') continue
              await removeOne(
                value.endsWith('/') ? `${value}${child.filename}` : `${value}/${child.filename}`
              )
            }
          }
          await new Promise<void>((resolve, reject) => {
            sftp.rmdir(value, (error) => {
              if (error) reject(error)
              else resolve()
            })
          })
          return
        }
        await new Promise<void>((resolve, reject) => {
          sftp.unlink(value, (error) => {
            if (error) reject(error)
            else resolve()
          })
        })
      }
      await removeOne(targetPath)
    })
    if (!result.ok) {
      return {
        ok: false,
        path: targetPath,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {})
      }
    }
    return { ok: true, path: targetPath }
  }

  async renamePath(
    host: HostRecord,
    fromPath: string,
    toPath: string,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpRenameResult> {
    const sourcePath = fromPath.trim()
    const targetPath = toPath.trim()
    if (
      !sourcePath ||
      !targetPath ||
      sourcePath === '/' ||
      targetPath === '/' ||
      sourcePath === '.' ||
      targetPath === '.'
    ) {
      return {
        ok: false,
        fromPath: sourcePath,
        toPath: targetPath,
        error: translate("远程源路径和目标路径不能为空或根路径")
      }
    }
    if (sourcePath === targetPath) {
      return { ok: true, fromPath: sourcePath, toPath: targetPath }
    }

    const result = await this.withSftp(host, opts, async (sftp) => {
      await new Promise<void>((resolve, reject) => {
        sftp.rename(sourcePath, targetPath, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    })
    if (!result.ok) {
      return {
        ok: false,
        fromPath: sourcePath,
        toPath: targetPath,
        error: result.error,
        ...(result.failure ? { failure: result.failure } : {})
      }
    }
    return { ok: true, fromPath: sourcePath, toPath: targetPath }
  }

  async startShellSession(
    host: HostRecord,
    options: SshShellStartOptions = {}
  ): Promise<ManagedShellSession> {
    const timeoutMs = clampSshConnectTimeout(options.connectTimeoutMs ?? options.timeoutMs)
    const acquired = await this.acquirePooledChain(host, options, timeoutMs)
    if (!acquired.ok) {
      throw new SshConnectionError(acquired.failure)
    }
    const { lease } = acquired
    const targetClient = lease.targetClient
    const cols = Math.max(20, Math.min(240, options.cols ?? 120))
    const rows = Math.max(5, Math.min(80, options.rows ?? 30))
    const term = options.term?.trim() || 'xterm-256color'

    let stream: ClientChannel
    try {
      stream = await withTimeout(
        new Promise<ClientChannel>((resolve, reject) => {
          targetClient.shell({ term, cols, rows, width: 0, height: 0 }, (error, channel) => {
            if (error) reject(error)
            else resolve(channel)
          })
        }),
        Math.max(1_000, Math.min(15_000, timeoutMs)),
        translate("打开远程 Shell 超时")
      )
    } catch (error) {
      lease.invalidate()
      throw new Error(this.formatSshError(error))
    }

    const buffer = new ShellSessionBuffer(1_000_000, 0)
    const id = `ssh-shell-${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()
    const input = new ShellInput(stream, { tty: true, remote: true })
    let cleaned = false
    let latencyProbe: Promise<number> | null = null
    const cleanup = (invalidate = false) => {
      if (cleaned) return
      cleaned = true
      if (invalidate) lease.invalidate()
      else lease.release()
    }

    const onClientError = (error: Error) => {
      buffer.append(translate("\n[SSH 会话错误] {0}\n", { 0: error.message }))
      input.close()
      buffer.markClosed()
      cleanup(true)
    }
    targetClient.on('error', onClientError)

    stream.on('error', onClientError)
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      input.observe('stdout', chunk)
      buffer.append(chunk)
    })
    stream.stderr?.setEncoding('utf8').on('data', (chunk: string) => buffer.append(chunk))
    stream.on('close', () => {
      buffer.append(translate("\n[远程 Shell 会话已关闭]\n"))
      input.close()
      buffer.markClosed()
      targetClient.removeListener('error', onClientError)
      cleanup()
    })

    const measureLatency = (): Promise<number> => {
      if (cleaned || buffer.isClosed()) {
        return Promise.reject(new Error(translate("Shell 会话已断开")))
      }
      if (latencyProbe) return latencyProbe
      latencyProbe = new Promise<number>((resolve, reject) => {
        const startedAt = performance.now()
        let settled = false
        let probeChannel: ClientChannel | null = null
        let timeout: ReturnType<typeof setTimeout> | null = null
        const settle = (error?: Error) => {
          if (settled) return
          settled = true
          if (timeout) clearTimeout(timeout)
          if (error) {
            try {
              probeChannel?.destroy()
            } catch {
              // Ignore teardown errors for an already-closed probe channel.
            }
            reject(error)
            return
          }
          resolve(Math.max(0, Math.round(performance.now() - startedAt)))
        }
        timeout = setTimeout(() => settle(new Error(translate("延时探测超时"))), 4_000)
        try {
          targetClient.exec('true', (error, channel) => {
            if (settled) {
              if (!error) channel?.destroy()
              return
            }
            if (error) {
              settle(error)
              return
            }
            probeChannel = channel
            channel.once('error', (streamError: Error) => settle(streamError))
            channel.once('exit', () => settle())
            channel.once('close', () => settle())
            channel.resume()
          })
        } catch (error) {
          settle(error instanceof Error ? error : new Error(String(error)))
        }
      }).finally(() => {
        latencyProbe = null
      })
      return latencyProbe
    }

    const session: ManagedShellSession = {
      id,
      kind: 'remote',
      hostId: host.id,
      hostAlias: host.alias,
      label: translate("{0} · 交互 Shell", { 0: host.alias }),
      createdAt,
      writeInput: (data) => input.write(data),
      readRaw: (waitMs, maxChars) => buffer.readRaw(waitMs, maxChars),
      measureLatency,
      resize(nextCols, nextRows) {
        try {
          stream.setWindow(
            Math.max(5, Math.min(80, nextRows)),
            Math.max(20, Math.min(240, nextCols)),
            0,
            0
          )
        } catch {
          // PTY resize is best-effort.
        }
      },
      close() {
        if (!buffer.isClosed()) {
          try {
            stream.end()
            stream.close()
          } catch {
            // Ignore close errors.
          }
          input.close()
          buffer.markClosed()
        }
        targetClient.removeListener('error', onClientError)
        cleanup()
      },
      isClosed() {
        return buffer.isClosed()
      }
    }

    this.shellSessions.set(id, session)
    return session
  }

  closeShellSessionsForHost(hostId: string): number {
    let closed = 0
    for (const [sessionId, session] of this.shellSessions) {
      if (session.hostId !== hostId) continue
      try {
        session.close()
      } catch {
        // Ignore session close errors while removing host sessions.
      }
      this.shellSessions.delete(sessionId)
      closed += 1
    }
    closed += this.closeMatchingExecSessions((session) => session.hostId === hostId)
    for (const entry of Array.from(this.connectionPool.values())) {
      if (entry.hostId === hostId) {
        this.evictPooledEntry(entry)
      }
    }
    return closed
  }

  async openDedicatedClient(
    host: HostRecord,
    options: SshSftpOptions = {},
    timeoutMs?: number
  ): Promise<SshDedicatedClientResult> {
    const connectTimeoutMs = clampSshConnectTimeout(
      timeoutMs ?? options.connectTimeoutMs ?? options.timeoutMs
    )
    const opened = await this.openChain(host, options, connectTimeoutMs)
    if (!opened.ok) return opened
    let closed = false
    return {
      ok: true,
      client: opened.chain.targetClient,
      close: () => {
        if (closed) return
        closed = true
        opened.chain.cleanup()
      }
    }
  }

  async testConnection(input: TestHostConnectionInput): Promise<TestHostConnectionResult> {
    const startedAt = Date.now()
    const attempts = buildSshConnectAttemptTimeouts(input.timeoutMs)
    let lastResult: TestHostConnectionResult | null = null
    for (let index = 0; index < attempts.length; index += 1) {
      const result = await this.testConnectionAttempt(input, attempts[index]!)
      lastResult = result
      const totalMs = Date.now() - startedAt
      if (result.ok) {
        return {
          ...result,
          totalMs,
          summary:
            index > 0
              ? translate("连通 · {0}ms（第 {1} 次尝试）", { 0: totalMs, 1: index + 1 })
              : translate("连通 · {0}ms", { 0: totalMs })
        }
      }
      const lastStep = result.steps.at(-1)
      const retryable =
        lastStep?.failure?.retryable ??
        isRetryableSshConnectError(lastStep?.error ?? result.summary)
      if (index === attempts.length - 1 || !retryable) {
        return {
          ...result,
          totalMs,
          summary: index > 0 ? translate("{0}（已重试 {1} 次）", { 0: result.summary, 1: index }) : result.summary
        }
      }
    }
    return lastResult ?? {
      ok: false,
      totalMs: Date.now() - startedAt,
      steps: [],
      summary: translate("连接失败")
    }
  }

  private async testConnectionAttempt(
    input: TestHostConnectionInput,
    timeoutMs: number
  ): Promise<TestHostConnectionResult> {
    const startedAt = Date.now()
    const hops = input.hops ?? []
    const chain: Array<{ role: 'hop' | 'target'; hop: TestConnectionHopInput }> = [
      ...hops.map((hop) => ({ role: 'hop' as const, hop })),
      { role: 'target' as const, hop: input.target }
    ]

    const openedClients: Client[] = []
    const steps: TestConnectionStepResult[] = []
    const failStep = (
      index: number,
      role: 'hop' | 'target',
      hop: TestConnectionHopInput,
      endpoint: string,
      stepStart: number,
      failure: SshFailureDetail
    ): TestHostConnectionResult => {
      steps.push({
        index,
        role,
        alias: hop.alias,
        endpoint,
        username: hop.username,
        ok: false,
        latencyMs: Date.now() - stepStart,
        error: failure.reason,
        failure
      })
      return {
        ok: false,
        totalMs: Date.now() - startedAt,
        steps,
        summary: formatSshFailure(failure),
        failure
      }
    }

    try {
      const deadline = Date.now() + timeoutMs
      let prevClient: Client | null = null
      for (let i = 0; i < chain.length; i += 1) {
        const { role, hop } = chain[i]!
        const hopCount = hops.length
        const fromAlias = i > 0 ? chain[i - 1]?.hop.alias : undefined
        const stepStart = Date.now()
        const endpoint = hopEndpoint(hop)

        let tunnelSock: Duplex | undefined
        if (prevClient) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) {
            return failStep(
              i,
              role,
              hop,
              endpoint,
              stepStart,
              forwardFailureForHop({
                role,
                hop,
                hopIndex: i,
                hopCount,
                hostAlias: input.target.alias,
                fromAlias,
                timeout: true
              })
            )
          }
          try {
            tunnelSock = await this.forwardHop(
              prevClient,
              hop.hostname.trim(),
              hop.port,
              remaining
            )
          } catch (error) {
            return failStep(
              i,
              role,
              hop,
              endpoint,
              stepStart,
              forwardFailureForHop({
                role,
                hop,
                hopIndex: i,
                hopCount,
                hostAlias: input.target.alias,
                fromAlias,
                error
              })
            )
          }
        }

        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          return failStep(
            i,
            role,
            hop,
            endpoint,
            stepStart,
            connectFailureForHop({
              role,
              hop,
              hopIndex: i,
              hopCount,
              hostAlias: input.target.alias,
              timeout: true
            })
          )
        }
        const built = this.buildConnectConfig(hop, remaining, tunnelSock)
        if (!built.config) {
          return failStep(
            i,
            role,
            hop,
            endpoint,
            stepStart,
            configFailureForHop({
              role,
              hop,
              hopIndex: i,
              hopCount,
              hostAlias: input.target.alias,
              reason: built.error ?? translate("配置无效")
            })
          )
        }

        try {
          const client = await this.connectClient(built.config, remaining)
          openedClients.push(client)
          this.activeClients.add(client)
          prevClient = client
          steps.push({
            index: i,
            role,
            alias: hop.alias,
            endpoint,
            username: hop.username,
            ok: true,
            latencyMs: Date.now() - stepStart
          })
        } catch (error) {
          return failStep(
            i,
            role,
            hop,
            endpoint,
            stepStart,
            connectFailureForHop({
              role,
              hop,
              hopIndex: i,
              hopCount,
              hostAlias: input.target.alias,
              error
            })
          )
        }
      }

      const totalMs = Date.now() - startedAt
      return {
        ok: true,
        totalMs,
        steps,
        summary: translate("连通 · {0}ms", { 0: totalMs })
      }
    } finally {
      for (let i = openedClients.length - 1; i >= 0; i -= 1) {
        const client = openedClients[i]!
        this.activeClients.delete(client)
        client.end()
      }
    }
  }

  disposeAll(): void {
    this.disposeExecSessions()
    for (const entry of Array.from(this.connectionPool.values())) {
      this.evictPooledEntry(entry)
    }
    this.connectionPool.clear()
    for (const session of this.shellSessions.values()) {
      try {
        session.close()
      } catch {
        // Ignore session close errors during shutdown.
      }
    }
    this.shellSessions.clear()
    for (const client of this.activeClients) {
      try {
        client.end()
      } catch {
        // Ignore client close errors during shutdown.
      }
    }
    this.activeClients.clear()
  }
}
