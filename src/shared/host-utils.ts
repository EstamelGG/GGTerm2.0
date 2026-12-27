import { translate } from './i18n'
import type {
  HostAccount,
  HostAddress,
  HostDefaultConnectionMode,
  HostFolder,
  HostRecord,
  JumpChain
} from './types'
import type { TestConnectionHopInput } from './ipc'

export const LOCAL_EXECUTION_HOST_ID = '-1'
export const HOST_NOTES_MAX_LENGTH = 1000

export function normalizeHostNotes(value: string | null | undefined): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}

export function getHostNotesValidationError(value: string | null | undefined): string | null {
  return normalizeHostNotes(value).length > HOST_NOTES_MAX_LENGTH
    ? translate("备注最多 {0} 字", { 0: HOST_NOTES_MAX_LENGTH })
    : null
}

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
      label: translate("默认"),
      hostname: host.hostname,
      port: host.port || 22,
      isDefault: true
    }
  ]
}

export function getHostJumpChains(host: HostRecord): JumpChain[] {
  return host.jumpChains ?? []
}

export function normalizeHostDefaultConnectionMode(
  value: unknown
): HostDefaultConnectionMode | undefined {
  return value === 'direct' || value === 'jump' ? value : undefined
}

export function getDefaultHostJumpChain(host: HostRecord): JumpChain | undefined {
  if (normalizeHostDefaultConnectionMode(host.defaultConnectionMode) === 'direct') {
    return undefined
  }
  const usableChains = getHostJumpChains(host).filter((chain) => chain.hopHostIds.length > 0)
  return usableChains.find((chain) => chain.isDefault) ?? usableChains[0]
}

export function getHostIdsWithJumpDependencies(
  hosts: readonly HostRecord[],
  rootHostIds: Iterable<string>
): string[] {
  return createHostDependencyResolver(hosts)(rootHostIds)
}

// Reuse the index when resolving several sessions against the same host list.
export function createHostDependencyResolver(hosts: readonly HostRecord[]) {
  const byId = new Map(hosts.map((host) => [host.id, host]))
  return (rootHostIds: Iterable<string>): string[] => {
    const result: string[] = []
    const pending = new Set(rootHostIds)
    for (const id of pending) {
      const host = byId.get(id)
      if (!host) continue
      result.push(id)
      for (const chain of getHostJumpChains(host)) {
        for (const hopId of chain.hopHostIds) pending.add(hopId)
      }
    }
    return result
  }
}

function defaultOrFirst<T extends { isDefault: boolean }>(items: T[]): T {
  return items.find((item) => item.isDefault) ?? items[0]!
}

export function getDefaultHostAccount(host: HostRecord): HostAccount {
  return defaultOrFirst(getHostAccounts(host))
}

export function getDefaultHostAddress(host: HostRecord): HostAddress {
  return defaultOrFirst(getHostAddresses(host))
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
  notes: string
  defaultConnectionMode: HostDefaultConnectionMode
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
  const defaultAddr = defaultOrFirst(addresses)
  const defaultAcc = defaultOrFirst(accounts)
  const jumpChains = getHostJumpChains(host)
  const defaultJumpChain = getDefaultHostJumpChain(host)

  return {
    id: host.id,
    alias: host.alias,
    notes: normalizeHostNotes(host.notes),
    defaultConnectionMode: defaultJumpChain ? 'jump' : 'direct',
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
    defaultOrFirst(addresses)

  const account =
    (options?.accountId ? accounts.find((a) => a.id === options.accountId) : undefined) ??
    defaultOrFirst(accounts)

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
    privateKey: acc.privateKey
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
  const children = new Map<string, string[]>()
  for (const { id, parentId } of folders) {
    if (!parentId) continue
    const siblings = children.get(parentId)
    if (siblings) siblings.push(id)
    else children.set(parentId, [id])
  }
  const result = new Set([rootId])
  for (const id of result) {
    for (const child of children.get(id) ?? []) result.add(child)
  }
  return result
}

type FolderLookup = readonly HostFolder[] | ReadonlyMap<string, HostFolder>

function folderMap(folders: FolderLookup): ReadonlyMap<string, HostFolder> {
  return 'get' in folders ? folders : new Map(folders.map((folder) => [folder.id, folder]))
}

export function buildFolderIndex(folders: readonly HostFolder[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const checked = new Set<string>()
  for (const folder of byId.values()) {
    if (checked.has(folder.id)) continue
    const path = new Set<string>()
    let current = folder
    while (!checked.has(current.id)) {
      path.add(current.id)
      if (current.parentId === null) break
      const parent = byId.get(current.parentId)
      if (!parent || path.has(parent.id)) {
        // Detach one invalid edge in the view only. Deletion still uses the persisted graph.
        byId.set(current.id, { ...current, parentId: null })
        break
      }
      current = parent
    }
    for (const id of path) checked.add(id)
  }

  const byParent = new Map<string | null, HostFolder[]>()
  for (const folder of byId.values()) {
    const siblings = byParent.get(folder.parentId)
    if (siblings) siblings.push(folder)
    else byParent.set(folder.parentId, [folder])
  }
  return { byId, byParent }
}

export function indexHostIdsByFolder(
  byId: ReadonlyMap<string, HostFolder>,
  hosts: readonly Pick<HostRecord, 'id' | 'folderId'>[]
): Map<string, string[]> {
  const idsByFolder = new Map<string, string[]>()
  for (const host of hosts) {
    for (const id of getAncestorFolderIds(byId, host.folderId)) {
      const ids = idsByFolder.get(id)
      if (ids) ids.push(host.id)
      else idsByFolder.set(id, [host.id])
    }
  }
  return idsByFolder
}

export function isValidFolderParent(
  folders: FolderLookup,
  folderId: string,
  parentId: string | null
): boolean {
  if (parentId === null) return true
  const byId = folderMap(folders)
  const seen = new Set([folderId])
  let current: string | null = parentId
  while (current !== null) {
    if (seen.has(current)) return false
    const folder = byId.get(current)
    if (!folder) return false
    seen.add(current)
    current = folder.parentId
  }
  return true
}

export function assertValidFolderParent(
  folders: FolderLookup,
  folderId: string,
  parentId: string | null
): void {
  if (!isValidFolderParent(folders, folderId, parentId)) {
    throw new Error(translate("父目录不存在或目录结构会形成循环"))
  }
}

function folderChain(folders: FolderLookup, folderId?: string | null): HostFolder[] {
  if (!folderId) return []
  const byId = folderMap(folders)
  const chain: HostFolder[] = []
  const seen = new Set<string>()
  let current = byId.get(folderId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.push(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return chain.reverse()
}

export function getAncestorFolderIds(folders: FolderLookup, folderId?: string | null): string[] {
  return folderChain(folders, folderId).map((folder) => folder.id)
}

export function buildFolderPath(
  folders: FolderLookup,
  folderId: string | null | undefined,
  fallback = translate("未分组")
): string {
  const chain = folderChain(folders, folderId)
  return chain.length ? chain.map((folder) => folder.name).join(' / ') : fallback
}
