import { translate } from '@shared/i18n'
import {
  getDefaultHostAccount, getDefaultHostAddress, getHostAccounts, getHostAddresses,
  resolveHostConnectionTarget
} from '@shared/host-utils'
import { randomUUID } from 'node:crypto'
import net, { type Server, type Socket } from 'node:net'
import type { Client, ClientChannel } from 'ssh2'
import { errorMessage } from '@shared/error-message'
import {
  normalizePortForwardInput,
  normalizePortForwardName,
  type NormalizedPortForwardInput
} from '@shared/port-forward'
import type {
  CreatePortForwardInput,
  PortForwardCreateResult,
  PortForwardUpdateEvent
} from '@shared/ipc'
import type { SshFailureDetail, SshSecretOverride } from '@shared/ssh-errors'
import type {
  HostRecord,
  PortForwardDirection,
  PortForwardHop,
  PortForwardPersistedRule,
  PortForwardRecord
} from '@shared/types'

export interface ForwardConnectionOptions {
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
  allHosts?: HostRecord[]
  timeoutMs?: number
  secretOverride?: SshSecretOverride
}

export type OpenDedicatedForwardClient = (
  host: HostRecord,
  options: ForwardConnectionOptions
) => Promise<
  | { ok: true; client: Client; close: () => void }
  | { ok: false; error: string; failure?: SshFailureDetail }
>

export interface PortForwardPersistence {
  save(rule: PortForwardPersistedRule): void
  delete(forwardId: string): void
}

interface ForwardRun {
  cancelled: boolean
  closeResources: () => void
}

interface ManagedPortForward {
  record: PortForwardRecord
  input: NormalizedPortForwardInput
  host: HostRecord
  allHosts: HostRecord[]
  hopTargets?: PortForwardHop[] | null
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
  connectTimeoutMs?: number
  secretOverride?: SshSecretOverride
  run: ForwardRun | null
  generation: number
}

// The SSH manager selects the default account of each jump host. Restrict
// that view to the route actually chosen at creation, also on a later retry.
function bindForwardRoute(rule: ManagedPortForward, mode: 'create' | 'resume'): HostRecord[] | null {
  const { host, hopTargets, secretOverride } = rule
  if (host.id !== rule.record.hostId || hopTargets === null) return null
  const legacy = mode === 'resume' && hopTargets === undefined
  const { account, address, jumpChain } = resolveHostConnectionTarget(host, rule)
  // The interactive host picker allows fallback to a default. A saved
  // forward must never substitute another account or endpoint.
  if (rule.accountId && account.id !== rule.accountId) return null
  if (rule.addressId && address.id !== rule.addressId) return null
  if (rule.jumpChainId && jumpChain?.id !== rule.jumpChainId) return null
  if (legacy && !rule.accountId && getHostAccounts(host).length > 1) return null
  if (hopTargets && (!rule.accountId || !rule.addressId || (!rule.direct && !rule.jumpChainId))) return null
  const ids = jumpChain?.hopHostIds ?? []
  if (hopTargets && hopTargets.length !== ids.length) return null

  const scoped = [host]
  const targets: PortForwardHop[] = []
  for (const [index, id] of ids.entries()) {
    const hop = rule.allHosts.find(candidate => candidate.id === id)
    if (!hop || (legacy && getHostAccounts(hop).length > 1)) return null
    const saved = hopTargets?.[index]
    if (hopTargets && saved?.hostId !== id) return null
    const hopAccount = saved
      ? getHostAccounts(hop).find(item => item.id === saved.accountId)
      : getDefaultHostAccount(hop)
    const hopAddress = saved
      ? getHostAddresses(hop).find(item => item.id === saved.addressId)
      : getDefaultHostAddress(hop)
    if (!hopAccount || !hopAddress) return null
    targets.push({ hostId: id, accountId: hopAccount.id, addressId: hopAddress.id })
    scoped.push({ ...hop, accounts: [hopAccount], addresses: [hopAddress] })
  }
  // A one-time password may authenticate the bound account, but must not
  // silently switch usernames on restart. No credentials are persisted here.
  if (secretOverride?.username?.trim()) {
    const selected = secretOverride.hostId === host.id ? account
      : scoped.find(h => h.id === secretOverride.hostId)?.accounts?.[0]
    if (selected?.username !== secretOverride.username.trim()) return null
  }
  rule.addressId = address.id
  rule.accountId = account.id
  rule.jumpChainId = jumpChain?.id
  rule.direct = !jumpChain
  rule.hopTargets = targets
  return scoped
}

function formatPortForwardError(
  error: unknown,
  direction: PortForwardDirection
): string {
  const raw = errorMessage(error)
  const lower = raw.toLowerCase()
  if (lower.includes('eaddrinuse') || lower.includes('address already in use')) {
    return translate("监听端口已被占用")
  }
  if (lower.includes('eacces') || lower.includes('permission denied')) {
    return translate("无权限监听该端口")
  }
  if (lower.includes('administratively prohibited')) {
    return translate("主机拒绝端口转发，请检查 sshd 的 AllowTcpForwarding 配置")
  }
  if (lower.includes('cannot listen to port')) {
    return translate("远端主机无法监听该端口")
  }
  if (lower.includes('enotfound')) {
    return translate("地址解析失败")
  }
  return raw || (direction === 'local' ? translate("创建本地端口转发失败") : translate("创建远程端口转发失败"))
}

export class PortForwardManager {
  private readonly forwards = new Map<string, ManagedPortForward>()
  private readonly listeners = new Set<(event: PortForwardUpdateEvent) => void>()

  constructor(
    private readonly openClient: OpenDedicatedForwardClient,
    private readonly persistence?: PortForwardPersistence
  ) {}

  subscribe(listener: (event: PortForwardUpdateEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: PortForwardUpdateEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // A disconnected renderer must not break forward lifecycle management.
      }
    }
  }

  list(): PortForwardRecord[] {
    return Array.from(this.forwards.values()).map((item) => ({ ...item.record }))
  }

  get(forwardId: string): PortForwardRecord | null {
    const item = this.forwards.get(forwardId)
    return item ? { ...item.record } : null
  }

  private persistRecord(managed: ManagedPortForward): void {
    if (!this.persistence) return
    const record = managed.record
    this.persistence.save({
      id: record.id,
      ...(record.name ? { name: record.name } : {}),
      direction: record.direction,
      hostId: record.hostId,
      hostAlias: record.hostAlias,
      bindAddress: record.bindAddress,
      bindPort: record.bindPort,
      targetHost: record.targetHost,
      targetPort: record.targetPort,
      ...(managed.addressId ? { addressId: managed.addressId } : {}),
      ...(managed.accountId ? { accountId: managed.accountId } : {}),
      ...(managed.jumpChainId ? { jumpChainId: managed.jumpChainId } : {}),
      ...(managed.hopTargets !== undefined ? { hopTargets: managed.hopTargets } : {}),
      ...(managed.direct !== undefined ? { direct: managed.direct } : {}),
      enabled: record.status !== 'stopped',
      createdAt: record.createdAt,
      updatedAt: Date.now()
    })
  }

  restore(rules: PortForwardPersistedRule[], hosts: HostRecord[]): void {
    const hostById = new Map(hosts.map((host) => [host.id, host]))
    for (const rule of rules) {
      if (this.forwards.has(rule.id)) continue
      const host = hostById.get(rule.hostId)
      const normalized = normalizePortForwardInput({
        hostId: rule.hostId,
        direction: rule.direction,
        bindAddress: rule.bindAddress,
        bindPort: rule.bindPort,
        targetHost: rule.targetHost,
        targetPort: rule.targetPort
      })
      if (!host || !normalized.ok) {
        this.persistence?.delete(rule.id)
        continue
      }
      const managed: ManagedPortForward = {
        record: {
          id: rule.id,
          ...(rule.name ? { name: rule.name } : {}),
          direction: normalized.value.direction,
          hostId: rule.hostId,
          hostAlias: host.alias,
          bindAddress: normalized.value.bindAddress,
          bindPort: normalized.value.bindPort,
          targetHost: normalized.value.targetHost,
          targetPort: normalized.value.targetPort,
          status: rule.enabled ? 'starting' : 'stopped',
          createdAt: rule.createdAt
        },
        input: normalized.value,
        host,
        allHosts: hosts,
        hopTargets: rule.hopTargets,
        ...(rule.addressId ? { addressId: rule.addressId } : {}),
        ...(rule.accountId ? { accountId: rule.accountId } : {}),
        ...(rule.jumpChainId ? { jumpChainId: rule.jumpChainId } : {}),
        ...(rule.direct !== undefined ? { direct: rule.direct } : {}),
        run: null,
        generation: 0
      }
      this.forwards.set(rule.id, managed)
      this.emit({ type: 'upsert', forward: { ...managed.record } })
      if (rule.enabled) {
        void this.startRule(managed, 'resume')
      }
    }
  }

  private findDuplicate(
    hostId: string,
    input: NormalizedPortForwardInput,
    excludeId?: string
  ): PortForwardRecord | null {
    for (const item of this.forwards.values()) {
      const current = item.record
      if (excludeId && current.id === excludeId) continue
      if (current.status !== 'active' && current.status !== 'starting') continue
      if (input.direction === 'local') {
        if (
          current.direction === 'local' &&
          current.bindAddress === input.bindAddress &&
          current.bindPort === input.bindPort
        ) {
          return current
        }
      } else if (
        current.direction === 'remote' &&
        current.hostId === hostId &&
        current.bindAddress === input.bindAddress &&
        current.bindPort === input.bindPort
      ) {
        return current
      }
    }
    return null
  }

  async create(
    host: HostRecord,
    input: CreatePortForwardInput,
    allHosts: HostRecord[] = [],
    connectTimeoutMs?: number,
    secretOverride?: SshSecretOverride
  ): Promise<PortForwardCreateResult> {
    const normalized = normalizePortForwardInput(input)
    if (!normalized.ok) return { ok: false, error: normalized.error }
    const value = normalized.value

    const duplicate = this.findDuplicate(host.id, value)
    if (duplicate) {
      return {
        ok: false,
        error: translate("监听端点 {0}:{1} 已有活动映射", { 0: duplicate.bindAddress, 1: duplicate.bindPort })
      }
    }

    const id = `pf-${randomUUID().slice(0, 8)}`
    const name = normalizePortForwardName(input.name)
    const managed: ManagedPortForward = {
      record: {
        id,
        ...(name ? { name } : {}),
        direction: value.direction,
        hostId: host.id,
        hostAlias: host.alias,
        bindAddress: value.bindAddress,
        bindPort: value.bindPort,
        targetHost: value.targetHost,
        targetPort: value.targetPort,
        status: 'starting',
        createdAt: Date.now()
      },
      input: value,
      host,
      allHosts,
      ...(input.addressId ? { addressId: input.addressId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
      ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
      ...(input.direct !== undefined ? { direct: input.direct } : {}),
      ...(typeof connectTimeoutMs === 'number' ? { connectTimeoutMs } : {}),
      ...(secretOverride ? { secretOverride } : {}),
      run: null,
      generation: 0
    }
    this.forwards.set(id, managed)
    this.emit({ type: 'upsert', forward: { ...managed.record } })
    return this.startRule(managed, 'create')
  }

  rename(forwardId: string, name: string): PortForwardCreateResult {
    const managed = this.forwards.get(forwardId)
    if (!managed) return { ok: false, error: translate("端口映射不存在") }
    const normalized = normalizePortForwardName(name)
    if (normalized) {
      managed.record = { ...managed.record, name: normalized }
    } else {
      const { name: _removed, ...rest } = managed.record
      managed.record = rest
    }
    this.persistRecord(managed)
    this.emit({ type: 'upsert', forward: { ...managed.record } })
    return { ok: true, forward: { ...managed.record } }
  }

  async setEnabled(
    forwardId: string,
    enabled: boolean,
    host?: HostRecord,
    allHosts?: HostRecord[]
  ): Promise<PortForwardCreateResult> {
    const managed = this.forwards.get(forwardId)
    if (!managed) return { ok: false, error: translate("端口映射不存在") }

    if (!enabled) {
      this.stopRule(managed)
      return { ok: true, forward: { ...managed.record } }
    }

    if (managed.record.status === 'active' || managed.record.status === 'starting') {
      return { ok: true, forward: { ...managed.record } }
    }

    if (host) managed.host = host
    if (allHosts) managed.allHosts = allHosts
    const duplicate = this.findDuplicate(managed.host.id, managed.input, managed.record.id)
    if (duplicate) {
      return {
        ok: false,
        error: translate("监听端点 {0}:{1} 已有活动映射", { 0: duplicate.bindAddress, 1: duplicate.bindPort })
      }
    }

    managed.record = {
      ...managed.record,
      hostAlias: managed.host.alias,
      status: 'starting',
      error: undefined
    }
    this.emit({ type: 'upsert', forward: { ...managed.record } })
    return this.startRule(managed, 'resume')
  }

  private stopRule(managed: ManagedPortForward): void {
    managed.generation += 1
    const run = managed.run
    managed.run = null
    if (run) {
      run.cancelled = true
      run.closeResources()
    }
    if (managed.record.status !== 'stopped' || managed.record.error !== undefined) {
      managed.record = { ...managed.record, status: 'stopped', error: undefined }
      this.persistRecord(managed)
      this.emit({ type: 'upsert', forward: { ...managed.record } })
    }
  }

  private async startRule(
    managed: ManagedPortForward,
    mode: 'create' | 'resume'
  ): Promise<PortForwardCreateResult> {
    const value = managed.input
    const attempt = managed.generation + 1
    managed.generation = attempt
    const isCurrent = () =>
      this.forwards.get(managed.record.id) === managed && managed.generation === attempt

    const route = bindForwardRoute(managed, mode)
    // A later account deletion cannot disambiguate a legacy rule.
    if (!route && managed.hopTargets === undefined) managed.hopTargets = null
    if (route) this.persistRecord(managed)
    const opened = route ? await this.openClient(managed.host, {
      ...(managed.addressId ? { addressId: managed.addressId } : {}),
      ...(managed.accountId ? { accountId: managed.accountId } : {}),
      ...(managed.jumpChainId ? { jumpChainId: managed.jumpChainId } : {}),
      ...(managed.direct !== undefined ? { direct: managed.direct } : {}),
      ...(managed.secretOverride ? { secretOverride: managed.secretOverride } : {}),
      allHosts: route,
      timeoutMs:
        typeof managed.connectTimeoutMs === 'number' &&
        Number.isFinite(managed.connectTimeoutMs)
          ? Math.max(1_000, Math.min(60_000, Math.round(managed.connectTimeoutMs)))
          : 30_000
    }) : {
      ok: false as const,
      error: translate("无法确认原映射的主机或跳板账号及地址，请检查配置后重新创建映射")
    }

    if (!isCurrent()) {
      if (opened.ok) opened.close()
      return { ok: false, error: translate("映射已取消") }
    }
    if (!opened.ok) {
      const message = opened.failure
        ? opened.error
        : translate("无法连接 SSH 主机 {0}：{1}", { 0: managed.host.alias, 1: opened.error })
      if (mode === 'create') {
        this.forwards.delete(managed.record.id)
        this.persistence?.delete(managed.record.id)
        this.emit({ type: 'remove', id: managed.record.id })
      } else {
        managed.record = { ...managed.record, status: 'error', error: message }
        this.persistRecord(managed)
        this.emit({ type: 'upsert', forward: { ...managed.record } })
      }
      return {
        ok: false,
        error: message,
        ...(opened.failure ? { failure: opened.failure } : {})
      }
    }

    const client = opened.client
    const sockets = new Set<Socket>()
    const channels = new Set<ClientChannel>()
    const run: ForwardRun = { cancelled: false, closeResources: () => {} }
    let server: Server | null = null
    let remoteConnectionHandler:
      | ((
          details: {
            srcIP: string
            srcPort: number
            destIP: string
            destPort: number
          },
          accept: () => ClientChannel,
          reject: () => void
        ) => void)
      | null = null
    let boundPort = value.bindPort
    let remoteForwarded = false
    let cleaned = false
    managed.run = run

    const cleanupResources = () => {
      if (cleaned) return
      cleaned = true
      if (value.direction === 'remote' && remoteForwarded) {
        try {
          client.unforwardIn(value.bindAddress, boundPort, () => {})
        } catch {
          // The dedicated SSH connection is about to close anyway.
        }
      }
      if (remoteConnectionHandler) {
        client.removeListener('tcp connection', remoteConnectionHandler)
        remoteConnectionHandler = null
      }
      for (const channel of channels) {
        try {
          channel.close()
        } catch {
          // Ignore cleanup errors from already-closed channels.
        }
        try {
          channel.destroy()
        } catch {
          // Ignore cleanup errors from already-closed channels.
        }
      }
      channels.clear()
      for (const socket of sockets) {
        try {
          socket.destroy()
        } catch {
          // Ignore cleanup errors from already-closed sockets.
        }
      }
      sockets.clear()
      if (server) {
        try {
          server.close()
        } catch {
          // Ignore cleanup errors from an already-closed server.
        }
        server = null
      }
      opened.close()
    }
    run.closeResources = cleanupResources

    const isRunActive = () =>
      !run.cancelled && isCurrent() && managed.run === run

    const failStart = (message: string): PortForwardCreateResult => {
      if (run.cancelled || !isCurrent() || managed.run !== run) {
        run.cancelled = true
        cleanupResources()
        return { ok: false, error: translate("映射已取消") }
      }
      run.cancelled = true
      managed.run = null
      cleanupResources()
      if (mode === 'create') {
        this.forwards.delete(managed.record.id)
        this.persistence?.delete(managed.record.id)
        this.emit({ type: 'remove', id: managed.record.id })
      } else {
        managed.record = { ...managed.record, status: 'error', error: message }
        this.persistRecord(managed)
        this.emit({ type: 'upsert', forward: { ...managed.record } })
      }
      return { ok: false, error: message }
    }

    const failRuntime = (message: string) => {
      if (run.cancelled || !isCurrent() || managed.run !== run) return
      run.cancelled = true
      managed.run = null
      cleanupResources()
      managed.record = { ...managed.record, status: 'error', error: message }
      this.persistRecord(managed)
      this.emit({ type: 'upsert', forward: { ...managed.record } })
    }

    client.on('error', (error: Error) => {
      failRuntime(formatPortForwardError(error, value.direction))
    })
    client.on('close', () => {
      if (!run.cancelled) failRuntime(translate("SSH 连接已断开"))
    })

    if (value.direction === 'local') {
      try {
        server = net.createServer((socket) => {
          if (!isRunActive()) {
            socket.destroy()
            return
          }
          sockets.add(socket)
          socket.setNoDelay(true)
          const srcAddress = socket.remoteAddress?.startsWith('::ffff:')
            ? socket.remoteAddress.slice(7)
            : socket.remoteAddress || '127.0.0.1'
          const srcPort = socket.remotePort ?? 0
          try {
            client.forwardOut(
              srcAddress,
              srcPort,
              value.targetHost,
              value.targetPort,
              (error, stream) => {
                if (error) {
                  sockets.delete(socket)
                  socket.destroy()
                  return
                }
                if (!isRunActive()) {
                  try {
                    stream.close()
                  } catch {
                    // Ignore close errors.
                  }
                  try {
                    stream.destroy()
                  } catch {
                    // Ignore close errors.
                  }
                  sockets.delete(socket)
                  socket.destroy()
                  return
                }
                channels.add(stream)
                let finished = false
                const closeBoth = () => {
                  if (finished) return
                  finished = true
                  channels.delete(stream)
                  sockets.delete(socket)
                  try {
                    stream.close()
                  } catch {
                    // Ignore close errors.
                  }
                  try {
                    stream.destroy()
                  } catch {
                    // Ignore close errors.
                  }
                  socket.destroy()
                }
                stream.on('error', closeBoth)
                stream.on('close', closeBoth)
                socket.on('error', closeBoth)
                socket.on('close', closeBoth)
                stream.pipe(socket)
                socket.pipe(stream)
              }
            )
          } catch {
            sockets.delete(socket)
            socket.destroy()
          }
        })
        await new Promise<void>((resolve, reject) => {
          const listenError = (error: Error) => {
            server?.removeListener('listening', listenSuccess)
            reject(error)
          }
          const listenSuccess = () => {
            server?.removeListener('error', listenError)
            resolve()
          }
          server!.once('error', listenError)
          server!.once('listening', listenSuccess)
          server!.listen(value.bindPort, value.bindAddress)
        })
      } catch (error) {
        return failStart(formatPortForwardError(error, 'local'))
      }
      if (!isRunActive()) {
        cleanupResources()
        return { ok: false, error: translate("映射已取消") }
      }
      const address = server.address()
      if (address && typeof address === 'object') boundPort = address.port
    } else {
      const onTcpConnection = (
        _details: {
          srcIP: string
          srcPort: number
          destIP: string
          destPort: number
        },
        accept: () => ClientChannel,
        reject: () => void
      ) => {
        if (!isRunActive()) {
          reject()
          return
        }
        let channel: ClientChannel
        try {
          channel = accept()
        } catch {
          return
        }
        channels.add(channel)
        const socket = net.connect({
          host: value.targetHost,
          port: value.targetPort
        })
        sockets.add(socket)
        socket.setNoDelay(true)
        let finished = false
        const closeBoth = () => {
          if (finished) return
          finished = true
          channels.delete(channel)
          sockets.delete(socket)
          try {
            channel.close()
          } catch {
            // Ignore close errors.
          }
          try {
            channel.destroy()
          } catch {
            // Ignore close errors.
          }
          socket.destroy()
        }
        channel.on('error', closeBoth)
        channel.on('close', closeBoth)
        socket.on('error', closeBoth)
        socket.on('close', closeBoth)
        socket.once('connect', () => {
          if (!isRunActive()) {
            closeBoth()
            return
          }
          channel.pipe(socket)
          socket.pipe(channel)
        })
      }
      remoteConnectionHandler = onTcpConnection
      client.on('tcp connection', onTcpConnection)
      try {
        const forwardedPort = await new Promise<number>((resolve, reject) => {
          client.forwardIn(value.bindAddress, value.bindPort, (error, port) => {
            if (error) reject(error)
            else resolve(port || value.bindPort)
          })
        })
        remoteForwarded = true
        boundPort = forwardedPort
      } catch (error) {
        return failStart(formatPortForwardError(error, 'remote'))
      }
    }

    if (!isRunActive()) {
      cleanupResources()
      return { ok: false, error: translate("映射已取消") }
    }

    managed.record = {
      ...managed.record,
      bindPort: boundPort,
      status: 'active',
      error: undefined,
      startedAt: Date.now()
    }
    this.persistRecord(managed)
    this.emit({ type: 'upsert', forward: { ...managed.record } })
    return { ok: true, forward: { ...managed.record } }
  }

  close(forwardId: string): boolean {
    const managed = this.forwards.get(forwardId)
    if (!managed) return false
    managed.generation += 1
    const run = managed.run
    managed.run = null
    if (run) {
      run.cancelled = true
      run.closeResources()
    }
    this.forwards.delete(forwardId)
    this.persistence?.delete(forwardId)
    this.emit({ type: 'remove', id: forwardId })
    return true
  }

  closeForHost(hostId: string): number {
    const ids = Array.from(this.forwards.values())
      .filter((item) => item.record.hostId === hostId)
      .map((item) => item.record.id)
    let closed = 0
    for (const id of ids) {
      if (this.close(id)) closed += 1
    }
    return closed
  }

  disposeAll(): void {
    for (const managed of this.forwards.values()) {
      managed.generation += 1
      const run = managed.run
      managed.run = null
      if (run) {
        run.cancelled = true
        run.closeResources()
      }
    }
    this.forwards.clear()
  }
}
