import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { Duplex } from 'node:stream'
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
import type { CommandOutputListener, HostRecord } from '@shared/types'
import { expandHomePath } from '../local/local-files'
import {
  appendCapped,
  archiveExecSessionView,
  buildUnifiedExecResult,
  closeMatchingExecSessions,
  listActiveExecSessions,
  pruneExecSessions,
  readArchivedView,
  toExecSummary,
  toExecSessionView,
  waitForSessionYield,
  type BaseExecSession
} from '../shell/exec-session-helpers'
import { ExecTranscript, isPythonRepl, resolveExecTty } from '../shell/exec-transcript'
import { ShellSessionBuffer } from '../shell/session-buffer'
import type {
  ManagedShellSession,
  UnifiedExecResult,
  UnifiedExecSessionSummary,
  UnifiedExecSessionView
} from '../shell/types'

export interface SshSftpOptions {
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
  /** All hosts available for resolving jump-chain hop records. */
  allHosts?: HostRecord[]
  timeoutMs?: number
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
}

export interface SshSftpReadResult {
  ok: boolean
  path: string
  size?: number
  encoding?: 'utf8' | 'base64'
  content?: string
  binary?: boolean
  error?: string
}

export interface SshSftpWriteResult {
  ok: boolean
  path: string
  bytes?: number
  error?: string
}

export interface SshSftpRenameResult {
  ok: boolean
  fromPath: string
  toPath: string
  error?: string
}

export interface SshSftpTransferResult {
  ok: boolean
  localPath?: string
  remotePath?: string
  bytes?: number
  error?: string
}

export interface SshShellStartOptions extends SshSftpOptions {
  cols?: number
  rows?: number
  term?: string
}

export interface SshUnifiedExecOptions extends SshSftpOptions {
  cwd?: string
  tty?: boolean
  cols?: number
  rows?: number
  term?: string
  yieldMs?: number
  maxChars?: number
  ownerThreadId?: string
  onOutput?: CommandOutputListener
  abortSignal?: AbortSignal
}

export interface SshWriteStdinOptions {
  yieldMs?: number
  maxChars?: number
  onOutput?: CommandOutputListener
}

const MAX_SFTP_LIST_ENTRIES = 500
const MAX_SFTP_READ_BYTES = 4 * 1024 * 1024
const SSH_POOL_IDLE_TTL_MS = 180_000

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

interface PooledChainLease {
  targetClient: Client
  release: () => void
  invalidate: () => void
}

interface RemoteExecSession extends BaseExecSession {
  readonly kind: 'remote'
  readonly stream: ClientChannel
  readonly lease: PooledChainLease
  liveOutputListener: CommandOutputListener | null
}

type OpenChainResult =
  | { ok: true; chain: SshChainHandle }
  | { ok: false; error: string }

type AcquirePoolResult =
  | { ok: true; lease: PooledChainLease }
  | { ok: false; error: string }

/**
 * Manages ssh2 connections in the Electron main process, including multi-hop
 * jump chains, connection pooling, unified exec (auto-yielding live sessions),
 * SFTP file operations, and interactive PTY shells.
 */
export class SshManager {
  private readonly activeClients = new Set<Client>()
  private readonly shellSessions = new Map<string, ManagedShellSession>()
  private readonly execSessions = new Map<string, RemoteExecSession>()
  private readonly archivedExecViews = new Map<string, UnifiedExecSessionView>()
  private execSessionObserver:
    | ((view: UnifiedExecSessionView, threadId?: string) => void)
    | null = null
  private readonly connectionPool = new Map<string, PooledSshChain>()
  private readonly pendingPoolOpens = new Map<string, Promise<OpenChainResult>>()

  setExecSessionObserver(
    observer: ((view: UnifiedExecSessionView, threadId?: string) => void) | null
  ): void {
    this.execSessionObserver = observer
  }

  private notifyExecSession(session: RemoteExecSession): void {
    this.execSessionObserver?.(toExecSessionView(session), session.ownerThreadId)
  }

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
      const hop = buildTestHopFromHost(hopHost)
      hopParts.push(
        `${hop.hostname}:${hop.port}:${hop.username}:${hop.authMethod}:${hop.privateKeyPath ?? ''}:${hashSecret(hop.password)}:${hashSecret(hop.privateKey)}`
      )
    }
    const targetPart = `${host.id}|${address.hostname}:${address.port}|${account.username}|${account.authMethod}|${account.privateKeyPath ?? ''}|${hashSecret(account.password)}|${hashSecret(account.privateKey)}`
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
    timeoutMs = 12_000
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

  async execUnified(
    host: HostRecord,
    command: string,
    options: SshUnifiedExecOptions = {}
  ): Promise<UnifiedExecResult> {
    const started = Date.now()
    const tty = resolveExecTty(command, options.tty)
    const yieldMs = Math.max(200, Math.min(60_000, options.yieldMs ?? 8_000))
    const maxChars = Math.max(400, Math.min(60_000, options.maxChars ?? 12_000))
    const connectTimeout = Math.max(3_000, Math.min(20_000, options.timeoutMs ?? 12_000))
    const finalCommand = options.cwd?.trim()
      ? `cd ${quoteRemoteShellPath(options.cwd)} && ${command}`
      : command

    if (options.abortSignal?.aborted) {
      return {
        ok: false,
        running: false,
        output: '',
        stderr: '命令已中止',
        exitCode: null,
        durationMs: Date.now() - started,
        tty,
        hostId: host.id,
        hostAlias: host.alias,
        error: '命令已中止'
      }
    }

    const acquired = await this.acquirePooledChain(host, options, connectTimeout)
    if (!acquired.ok) {
      return {
        ok: false,
        running: false,
        output: '',
        stderr: acquired.error,
        exitCode: null,
        durationMs: Date.now() - started,
        tty,
        hostId: host.id,
        hostAlias: host.alias,
        error: acquired.error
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

    const streamResult = await new Promise<
      { ok: true; stream: ClientChannel } | { ok: false; error: string }
    >((resolve) => {
      lease.targetClient.exec(finalCommand, execOptions, (error, stream) => {
        if (error) {
          resolve({ ok: false, error: this.formatSshError(error) })
          return
        }
        resolve({ ok: true, stream })
      })
    })

    if (!streamResult.ok) {
      lease.invalidate()
      return {
        ok: false,
        running: false,
        output: '',
        stderr: streamResult.error,
        exitCode: null,
        durationMs: Date.now() - started,
        tty,
        hostId: host.id,
        hostAlias: host.alias,
        error: streamResult.error
      }
    }

    const stream = streamResult.stream
    const id = `remote-exec-${randomUUID().slice(0, 8)}`
    const ptyBuffer = tty ? new ShellSessionBuffer(0, 400_000) : null
    const now = Date.now()
    let detachAbort: (() => void) | null = null

    const session: RemoteExecSession = {
      id,
      kind: 'remote',
      hostId: host.id,
      hostAlias: host.alias,
      command,
      cwd: options.cwd,
      tty,
      createdAt: now,
      lastActivityAt: now,
      ownerThreadId: options.ownerThreadId,
      stream,
      lease,
      ptyBuffer,
      stdoutChunk: '',
      stderrChunk: '',
      transcript: new ExecTranscript(command, tty),
      closed: false,
      exitCode: null,
      liveOutputListener: options.onOutput ?? null,
      closeWaiters: new Set(),
      close: () => {
        if (session.closed) return
        try {
          if (!tty) {
            stream.signal('KILL')
          } else {
            stream.write('\x03')
          }
          stream.end()
          stream.close()
        } catch {
          // Ignore close errors.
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
      if (this.execSessions.has(session.id)) {
        const view = archiveExecSessionView(this.archivedExecViews, session)
        this.execSessionObserver?.(view, session.ownerThreadId)
      }
      lease.release()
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

    stream.setEncoding('utf8').on('data', (text: string) => {
      session.lastActivityAt = Date.now()
      session.transcript.append(text, 'stdout')
      if (ptyBuffer) {
        ptyBuffer.append(text)
      } else {
        session.stdoutChunk = appendCapped(session.stdoutChunk, text)
      }
      session.liveOutputListener?.('stdout', text)
    })

    stream.stderr.setEncoding('utf8').on('data', (text: string) => {
      session.lastActivityAt = Date.now()
      session.transcript.append(text, 'stderr')
      if (ptyBuffer) {
        ptyBuffer.append(text)
      } else {
        session.stderrChunk = appendCapped(session.stderrChunk, text)
      }
      session.liveOutputListener?.('stderr', text)
    })

    stream.on('close', (code: number | null) => {
      finalizeClose(typeof code === 'number' ? code : null)
    })

    stream.on('error', () => {
      finalizeClose(null)
    })

    await waitForSessionYield(session, yieldMs)
    session.liveOutputListener = null

    if (!session.closed) {
      pruneExecSessions(this.execSessions)
      this.execSessions.set(id, session)
      this.notifyExecSession(session)
    }
    return buildUnifiedExecResult(session, started, maxChars)
  }

  async writeExecStdin(
    sessionId: string,
    chars: string,
    options: SshWriteStdinOptions = {}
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
        hostAlias: '远程主机',
        error: `远程执行会话不存在或已结束：${sessionId}`
      }
    }

    const yieldMs = Math.max(100, Math.min(60_000, options.yieldMs ?? 5_000))
    const maxChars = Math.max(400, Math.min(60_000, options.maxChars ?? 12_000))
    session.lastActivityAt = Date.now()
    session.liveOutputListener = options.onOutput ?? null
    const before = session.transcript.offset

    if (!session.closed && chars.length > 0) {
      try {
        if (!session.tty && chars === '\x03') {
          session.stream.signal('INT')
        } else if (!session.tty && chars === '\x04' && isPythonRepl(session.command)) {
          session.stream.end()
        } else {
          session.stream.write(chars)
          session.transcript.noteInput(chars)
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
          hostId: session.hostId,
          hostAlias: session.hostAlias,
          error: error instanceof Error ? error.message : String(error)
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

  private async openChain(
    host: HostRecord,
    opts: SshSftpOptions,
    timeoutMs = 12_000
  ): Promise<OpenChainResult> {
    if (opts.addressId && !getHostAddresses(host).some((item) => item.id === opts.addressId)) {
      return { ok: false, error: `地址不存在：${opts.addressId}` }
    }
    if (opts.accountId && !getHostAccounts(host).some((item) => item.id === opts.accountId)) {
      return { ok: false, error: `账号不存在：${opts.accountId}` }
    }
    if (
      opts.jumpChainId &&
      !getHostJumpChains(host).some((item) => item.id === opts.jumpChainId)
    ) {
      return { ok: false, error: `跳板链不存在：${opts.jumpChainId}` }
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
      return {
        ok: false,
        error: `跳板链所需的跳板主机不存在：${missingHopIds.join('、')}`
      }
    }
    const hopInputs: TestConnectionHopInput[] = hopHostIds.map((id) =>
      buildTestHopFromHost(allHostsMap.get(id)!)
    )
    const targetInput = buildTestHopFromHost(host, { address, account })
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

    const connectTimeout = Math.min(8000, Math.max(1500, timeoutMs))
    let previousClient: Client | null = null
    for (let index = 0; index < chain.length; index += 1) {
      const { hop } = chain[index]!
      let tunnelSock: Duplex | undefined
      if (previousClient) {
        try {
          tunnelSock = await this.forwardHop(previousClient, hop.hostname.trim(), hop.port)
          tunnels.push(tunnelSock)
        } catch (error) {
          cleanup()
          return { ok: false, error: this.formatSshError(error) }
        }
      }

      const built = this.buildConnectConfig(hop, connectTimeout, tunnelSock)
      if (!built.config) {
        cleanup()
        return { ok: false, error: built.error ?? 'Invalid SSH connection config' }
      }
      try {
        const nextClient = await this.connectClient(built.config, connectTimeout)
        openedClients.push(nextClient)
        this.activeClients.add(nextClient)
        previousClient = nextClient
      } catch (error) {
        cleanup()
        return { ok: false, error: this.formatSshError(error) }
      }
    }

    const targetClient = openedClients[openedClients.length - 1]
    if (!targetClient) {
      cleanup()
      return { ok: false, error: 'No target client available' }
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
      return { error: '地址为空' }
    }
    if (!Number.isInteger(hop.port) || hop.port < 1 || hop.port > 65535) {
      return { error: '端口无效' }
    }
    if (!hop.username.trim()) {
      return { error: '用户名为空' }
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
      if (!normalized) return { error: '私钥为空' }
      config.privateKey = Buffer.from(normalized, 'utf8')
    } else if (hop.privateKeyPath?.trim()) {
      try {
        const keyPath = expandHomePath(hop.privateKeyPath.trim())
        config.privateKey = Buffer.from(
          normalizePrivateKeyMaterial(fs.readFileSync(keyPath, 'utf8')),
          'utf8'
        )
      } catch {
        return { error: '私钥读取失败' }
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
      if (!keyPath) return { error: '未指定私钥' }
      try {
        config.privateKey = fs.readFileSync(keyPath)
      } catch {
        return { error: '私钥读取失败' }
      }
    }

    return { config }
  }

  private connectClient(config: ConnectConfig, timeoutMs: number): Promise<Client> {
    return new Promise((resolve, reject) => {
      const client = new Client()
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        client.end()
        reject(new Error('连接超时'))
      }, timeoutMs)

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

  private forwardHop(client: Client, dstHost: string, dstPort: number): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      client.forwardOut('127.0.0.1', 0, dstHost, dstPort, (error, stream) => {
        if (error) {
          reject(error)
          return
        }
        resolve(stream)
      })
    })
  }

  private formatSshError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error)
    const lower = raw.toLowerCase()
    if (lower.includes('all configured authentication methods failed')) return '认证失败'
    if (lower.includes('econnrefused')) return '连接被拒绝'
    if (lower.includes('etimedout') || lower.includes('timed out') || raw === '连接超时') {
      return '连接超时'
    }
    if (lower.includes('enotfound')) return '域名解析失败'
    if (lower.includes('ehostunreach') || lower.includes('enetunreach')) return '网络不可达'
    if (lower.includes('no such file')) return '远程路径不存在'
    if (lower.includes('permission denied')) return '权限不足'
    return raw.length > 160 ? `${raw.slice(0, 160)}...` : raw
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
  ): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    const acquired = await this.acquirePooledChain(host, opts, opts.timeoutMs ?? 15_000)
    if (!acquired.ok) return acquired
    let sftp: SFTPWrapper | null = null
    let failed = false
    try {
      sftp = await this.getSftp(acquired.lease.targetClient)
      const value = await operation(sftp)
      return { ok: true, value }
    } catch (error) {
      failed = true
      return { ok: false, error: this.formatSshError(error) }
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
      return { ok: false, path: targetPath, entries: [], total: 0, truncated: false, error: result.error }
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
    if (!targetPath) return { ok: false, path: targetPath, error: '远程路径不能为空' }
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
        throw new Error('目标是目录，无法作为文件读取')
      }
      if (stats.size > maxBytes) {
        throw new Error(
          `文件大小 ${stats.size} 字节超过读取上限 ${maxBytes} 字节，请使用 exec_command 读取片段或先下载`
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

    if (!result.ok) return { ok: false, path: targetPath, error: result.error }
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
    if (!targetPath) return { ok: false, path: targetPath, error: '远程路径不能为空' }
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
    if (!result.ok) return { ok: false, path: targetPath, error: result.error }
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
      return { ok: false, localPath: resolvedLocal, remotePath: targetRemote, error: '路径不能为空' }
    }
    let size = 0
    try {
      size = (await fsp.stat(resolvedLocal)).size
    } catch (error) {
      return {
        ok: false,
        localPath: resolvedLocal,
        remotePath: targetRemote,
        error: `本地文件不可用：${this.formatSshError(error)}`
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
    if (!result.ok) {
      return {
        ok: false,
        localPath: resolvedLocal,
        remotePath: targetRemote,
        error: result.error
      }
    }
    return { ok: true, localPath: resolvedLocal, remotePath: targetRemote, bytes: result.value }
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
      return { ok: false, localPath: resolvedLocal, remotePath: targetRemote, error: '路径不能为空' }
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
    if (!result.ok) {
      return {
        ok: false,
        localPath: resolvedLocal,
        remotePath: targetRemote,
        error: result.error
      }
    }
    return { ok: true, localPath: resolvedLocal, remotePath: targetRemote, bytes: result.value }
  }

  async mkdir(
    host: HostRecord,
    remotePath: string,
    recursive = true,
    opts: SshSftpOptions = {}
  ): Promise<SshSftpWriteResult> {
    const targetPath = remotePath.trim()
    if (!targetPath) return { ok: false, path: targetPath, error: '远程路径不能为空' }

    const result = await this.withSftp(host, opts, async (sftp) => {
      const create = (pathValue: string) =>
        new Promise<void>((resolve, reject) => {
          sftp.stat(pathValue, (statError) => {
            if (!statError) {
              resolve()
              return
            }
            sftp.mkdir(pathValue, (mkdirError) => {
              if (mkdirError && !/already exists/i.test(mkdirError.message)) {
                reject(mkdirError)
              } else {
                resolve()
              }
            })
          })
        })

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
    if (!result.ok) return { ok: false, path: targetPath, error: result.error }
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
      return { ok: false, path: targetPath, error: '拒绝删除空的根路径' }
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
    if (!result.ok) return { ok: false, path: targetPath, error: result.error }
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
        error: '远程源路径和目标路径不能为空或根路径'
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
      return { ok: false, fromPath: sourcePath, toPath: targetPath, error: result.error }
    }
    return { ok: true, fromPath: sourcePath, toPath: targetPath }
  }

  async startShellSession(
    host: HostRecord,
    options: SshShellStartOptions = {}
  ): Promise<ManagedShellSession> {
    const timeoutMs = options.timeoutMs ?? 15_000
    const acquired = await this.acquirePooledChain(host, options, timeoutMs)
    if (!acquired.ok) {
      throw new Error(acquired.error)
    }
    const { lease } = acquired
    const targetClient = lease.targetClient
    const cols = Math.max(20, Math.min(240, options.cols ?? 120))
    const rows = Math.max(5, Math.min(80, options.rows ?? 30))
    const term = options.term?.trim() || 'xterm-256color'

    let stream: ClientChannel
    try {
      stream = await new Promise<ClientChannel>((resolve, reject) => {
        targetClient.shell({ term, cols, rows, width: 0, height: 0 }, (error, channel) => {
          if (error) reject(error)
          else resolve(channel)
        })
      })
    } catch (error) {
      lease.invalidate()
      throw new Error(this.formatSshError(error))
    }

    const buffer = new ShellSessionBuffer(1_000_000, 0)
    const id = `ssh-shell-${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()
    let cleaned = false
    const cleanup = (invalidate = false) => {
      if (cleaned) return
      cleaned = true
      if (invalidate) lease.invalidate()
      else lease.release()
    }

    const onClientError = (error: Error) => {
      buffer.append(`\n[SSH 会话错误] ${error.message}\n`)
      buffer.markClosed()
      cleanup(true)
    }
    targetClient.on('error', onClientError)

    stream.on('data', (chunk: Buffer) => buffer.append(chunk))
    stream.stderr?.on('data', (chunk: Buffer) => buffer.append(chunk))
    stream.on('close', () => {
      buffer.append('\n[远程 Shell 会话已关闭]\n')
      buffer.markClosed()
      targetClient.removeListener('error', onClientError)
      cleanup()
    })

    const session: ManagedShellSession = {
      id,
      kind: 'remote',
      hostId: host.id,
      hostAlias: host.alias,
      label: `${host.alias} · 交互 Shell`,
      createdAt,
      writeInput(data) {
        if (buffer.isClosed()) return
        try {
          stream.write(data)
        } catch {
          // Ignore input after the channel has closed.
        }
      },
      readRaw: (waitMs, maxChars) => buffer.readRaw(waitMs, maxChars),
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
    const execBefore = this.execSessions.size
    closeMatchingExecSessions(this.execSessions, (session) => session.hostId === hostId)
    closed += execBefore - this.execSessions.size
    for (const entry of Array.from(this.connectionPool.values())) {
      if (entry.hostId === hostId) {
        this.evictPooledEntry(entry)
      }
    }
    return closed
  }

  closeShellSessionsForThread(threadId: string): number {
    const before = this.execSessions.size
    closeMatchingExecSessions(this.execSessions, (session) => session.ownerThreadId === threadId)
    return before - this.execSessions.size
  }

  async testConnection(input: TestHostConnectionInput): Promise<TestHostConnectionResult> {
    const startedAt = Date.now()
    const timeoutMs = input.timeoutMs ?? 6000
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
      msg: string
    ): TestHostConnectionResult => {
      steps.push({
        index,
        role,
        alias: hop.alias,
        endpoint,
        username: hop.username,
        ok: false,
        latencyMs: Date.now() - stepStart,
        error: msg
      })
      return {
        ok: false,
        totalMs: Date.now() - startedAt,
        steps,
        summary: `${hop.alias}: ${msg}`
      }
    }

    try {
      let prevClient: Client | null = null
      for (let i = 0; i < chain.length; i += 1) {
        const { role, hop } = chain[i]!
        const stepStart = Date.now()
        const endpoint = `${hop.hostname.trim() || '未填'}:${hop.port}`

        let tunnelSock: Duplex | undefined
        if (prevClient) {
          try {
            tunnelSock = await this.forwardHop(prevClient, hop.hostname.trim(), hop.port)
          } catch (error) {
            return failStep(i, role, hop, endpoint, stepStart, this.formatSshError(error))
          }
        }

        const built = this.buildConnectConfig(hop, timeoutMs, tunnelSock)
        if (!built.config) {
          return failStep(i, role, hop, endpoint, stepStart, built.error ?? '配置无效')
        }

        try {
          const client = await this.connectClient(built.config, timeoutMs)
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
          return failStep(i, role, hop, endpoint, stepStart, this.formatSshError(error))
        }
      }

      const totalMs = Date.now() - startedAt
      return {
        ok: true,
        totalMs,
        steps,
        summary: `连通 · ${totalMs}ms`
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
    for (const session of this.execSessions.values()) {
      try {
        session.close()
      } catch {
        // Ignore exec session close errors during shutdown.
      }
    }
    this.execSessions.clear()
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
