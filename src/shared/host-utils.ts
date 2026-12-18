import type { HostAccount, HostAddress, HostRecord, JumpChain } from './types'
import type { TestConnectionHopInput } from './ipc'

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

export function formatAuthMethodLabel(method: HostAccount['authMethod']): string {
  return method === 'password' ? '密码' : '私钥'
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
      hopAliases: c.hopHostIds.map((id) => aliasById.get(id) ?? id)
    }))
  }
}

export function resolveHostConnectionTarget(
  host: HostRecord,
  options?: { addressId?: string; accountId?: string; jumpChainId?: string }
): { address: HostAddress; account: HostAccount; jumpChain?: JumpChain } {
  const addresses = getHostAddresses(host)
  const accounts = getHostAccounts(host)
  const chains = getHostJumpChains(host)

  const jumpChain = options?.jumpChainId
    ? chains.find((c) => c.id === options.jumpChainId)
    : undefined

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
