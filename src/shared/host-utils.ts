import type { HostAccount, HostAddress, HostFolder, HostRecord, JumpChain } from './types'
import type { TestConnectionHopInput } from './ipc'

export const LOCAL_EXECUTION_HOST_ID = '-1'

export function normalizeAuthMethod(method: unknown): HostAccount['authMethod'] {
  return method === 'password' ? 'password' : 'key'
}

export function getHostAccounts(host: HostRecord): HostAccount[] {
  if (host.accounts && host.accounts.length > 0) {
    return host.accounts.map((a) => ({ ...a, authMethod: normalizeAuthMethod(a.authMethod) }))
  }
  return [
    {
      id: `${host.id}-acc-default`,
      username: host.username || 'root',
      authMethod: normalizeAuthMethod(host.authMethod),
      isDefault: true
    }
  ]
}

export function getHostAddresses(host: HostRecord): HostAddress[] {
  if (host.addresses && host.addresses.length > 0) return host.addresses
  return [
    {
      id: `${host.id}-addr-default`,
      label: '默认',
      hostname: host.hostname,
      port: host.port || 22,
      isDefault: true
    }
  ]
}

export function getHostJumpChains(host: HostRecord): JumpChain[] {
  return host.jumpChains ?? []
}

export function getDefaultHostJumpChain(host: HostRecord): JumpChain | undefined {
  const usableChains = getHostJumpChains(host).filter((chain) => chain.hopHostIds.length > 0)
  return usableChains.find((chain) => chain.isDefault) ?? usableChains[0]
}

export function getHostIdsWithJumpDependencies(
  hosts: readonly HostRecord[],
  rootHostIds: Iterable<string>
): string[] {
  const byId = new Map(hosts.map((host) => [host.id, host]))
  const result: string[] = []
  const visited = new Set<string>()
  const queue: string[] = []
  for (const id of rootHostIds) {
    if (!visited.has(id)) {
      visited.add(id)
      queue.push(id)
    }
  }
  while (queue.length > 0) {
    const id = queue.shift()!
    const host = byId.get(id)
    if (!host) continue
    result.push(id)
    for (const chain of getHostJumpChains(host)) {
      for (const hopId of chain.hopHostIds) {
        if (!visited.has(hopId)) {
          visited.add(hopId)
          queue.push(hopId)
        }
      }
    }
  }
  return result
}

export function getDefaultHostAccount(host: HostRecord): HostAccount {
  const list = getHostAccounts(host)
  return list.find((a) => a.isDefault) ?? list[0]!
}

export function getDefaultHostAddress(host: HostRecord): HostAddress {
  const list = getHostAddresses(host)
  return list.find((a) => a.isDefault) ?? list[0]!
}

export function getAllowedHostAccounts(
  host: HostRecord,
  scope?: Record<string, string[]>
): HostAccount[] {
  const all = getHostAccounts(host)
  if (!scope || !scope[host.id] || scope[host.id]!.length === 0) return all
  const allowedSet = new Set(scope[host.id])
  const filtered = all.filter((a) => allowedSet.has(a.id))
  return filtered.length > 0 ? filtered : all
}

export interface AgentHostSummary {
  id: string
  alias: string
  defaultAddressId: string
  defaultAccountId: string
  addresses: Array<{
    id: string
    label?: string
    hostname: string
    port: number
    isDefault: boolean
  }>
  accounts: Array<{
    id: string
    label?: string
    username: string
    authMethod: HostAccount['authMethod']
    isDefault: boolean
  }>
  jumpChains: Array<{
    id: string
    name: string
    addressId: string
    hopHostIds: string[]
    hopAliases: string[]
    isDefault: boolean
  }>
}

/**
 * Exposes all configured addresses, accounts (excluding secret passwords), and jump chains
 * so the Agent can inspect every available connection path while defaulting to defaultAddress + defaultAccount.
 */
export function describeHostForAgent(
  host: HostRecord,
  allHosts: HostRecord[] = []
): AgentHostSummary {
  const aliasById = new Map(allHosts.map((h) => [h.id, h.alias]))
  const addresses = getHostAddresses(host)
  const accounts = getHostAccounts(host)
  const defaultAddr = getDefaultHostAddress(host)
  const defaultAcc = getDefaultHostAccount(host)
  const jumpChains = getHostJumpChains(host)
  const defaultJumpChain = getDefaultHostJumpChain(host)

  return {
    id: host.id,
    alias: host.alias,
    defaultAddressId: defaultAddr.id,
    defaultAccountId: defaultAcc.id,
    addresses: addresses.map((a) => ({
      id: a.id,
      label: a.label,
      hostname: a.hostname,
      port: a.port,
      isDefault: a.id === defaultAddr.id
    })),
    accounts: accounts.map((a) => ({
      id: a.id,
      label: a.label,
      username: a.username,
      authMethod: a.authMethod,
      isDefault: a.id === defaultAcc.id
    })),
    jumpChains: jumpChains.map((c) => ({
      id: c.id,
      name: c.name,
      addressId: c.addressId,
      hopHostIds: [...c.hopHostIds],
      hopAliases: c.hopHostIds.map((id) => aliasById.get(id) ?? id),
      isDefault: c.id === defaultJumpChain?.id
    }))
  }
}

export function resolveHostConnectionTarget(
  host: HostRecord,
  options?: { addressId?: string; accountId?: string; jumpChainId?: string; direct?: boolean }
): { address: HostAddress; account: HostAccount; jumpChain?: JumpChain } {
  const addresses = getHostAddresses(host)
  const accounts = getHostAccounts(host)
  const chains = getHostJumpChains(host)

  const jumpChain = options?.jumpChainId
    ? chains.find((c) => c.id === options.jumpChainId)
    : options?.direct
      ? undefined
      : getDefaultHostJumpChain(host)

  const address =
    (options?.addressId ? addresses.find((a) => a.id === options.addressId) : undefined) ??
    (jumpChain ? addresses.find((a) => a.id === jumpChain.addressId) : undefined) ??
    getDefaultHostAddress(host)

  const account =
    (options?.accountId ? accounts.find((a) => a.id === options.accountId) : undefined) ??
    getDefaultHostAccount(host)

  return { address, account, jumpChain }
}

export function buildTestHopFromHost(
  host: HostRecord,
  options?: { address?: HostAddress; account?: HostAccount }
): TestConnectionHopInput {
  const addr = options?.address ?? getDefaultHostAddress(host)
  const acc = options?.account ?? getDefaultHostAccount(host)
  return {
    hostId: host.id,
    alias: host.alias,
    hostname: addr.hostname,
    port: addr.port,
    username: acc.username,
    authMethod: acc.authMethod,
    password: acc.password,
    privateKeyPath: acc.privateKeyPath,
    privateKey: acc.privateKey,
    isSample: host.isSample
  }
}

export function buildTestHopsFromIds(
  hopHostIds: readonly string[],
  hostsById: ReadonlyMap<string, HostRecord>
): TestConnectionHopInput[] {
  return hopHostIds
    .map((id) => hostsById.get(id))
    .filter((host): host is HostRecord => Boolean(host))
    .map((host) => buildTestHopFromHost(host))
}

export function getDescendantFolderIds(
  folders: readonly HostFolder[],
  rootId: string
): Set<string> {
  const result = new Set<string>([rootId])
  const queue = [rootId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const folder of folders) {
      if (folder.parentId === current && !result.has(folder.id)) {
        result.add(folder.id)
        queue.push(folder.id)
      }
    }
  }
  return result
}

export function getAncestorFolderIds(
  folders: readonly HostFolder[],
  folderId: string | null | undefined
): string[] {
  if (!folderId) return []
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const ids: string[] = []
  const seen = new Set<string>()
  let current = byId.get(folderId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    ids.unshift(current.id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return ids
}

export function buildFolderPath(
  folders: readonly HostFolder[] | ReadonlyMap<string, HostFolder>,
  folderId: string | null | undefined,
  fallback = '未分组'
): string {
  if (!folderId) return fallback
  const byId: ReadonlyMap<string, HostFolder> =
    folders instanceof Map
      ? folders
      : new Map((folders as readonly HostFolder[]).map((folder) => [folder.id, folder]))
  const parts: string[] = []
  const seen = new Set<string>()
  let current = byId.get(folderId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    parts.unshift(current.name)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return parts.length > 0 ? parts.join(' / ') : fallback
}

const SYNTHETIC_HOST_ALIASES = new Set(['本机', '内嵌浏览器', '工作区', '主机资产', '远程主机', '命令会话'])

export function isRealHostAlias(alias?: string | null): boolean {
  const trimmed = alias?.trim()
  return Boolean(trimmed && !SYNTHETIC_HOST_ALIASES.has(trimmed))
}
