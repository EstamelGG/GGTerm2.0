import { makeUniqueEntityName, normalizeEntityNameKey } from './entity-names'
import {
  buildFolderPath,
  getDefaultHostAccount,
  getDefaultHostAddress,
  getDefaultHostJumpChain,
  getHostAccounts,
  getHostAddresses,
  getHostJumpChains,
  normalizeHostNotes
} from './host-utils'
import type { CreateHostInput } from './ipc'
import type { HostFolder, HostRecord } from './types'

interface HostClipboardTextOptions {
  includeCredentials?: boolean
  folders?: readonly HostFolder[]
  allHosts?: readonly HostRecord[]
}

function defaultIdFactory(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

export function createHostDuplicateInput(
  host: HostRecord,
  allHosts: readonly HostRecord[],
  makeId: (prefix: string) => string = defaultIdFactory
): CreateHostInput {
  const usedAliasKeys = new Set(allHosts.map((item) => normalizeEntityNameKey(item.alias)))
  const alias = makeUniqueEntityName(host.alias, (key) => usedAliasKeys.has(key))

  const sourceAddresses = getHostAddresses(host)
  const defaultAddress = getDefaultHostAddress(host)
  const addressIdMap = new Map<string, string>()
  const addresses = sourceAddresses.map((address) => {
    const id = makeId('addr')
    addressIdMap.set(address.id, id)
    return {
      ...address,
      id,
      isDefault: address.id === defaultAddress.id
    }
  })

  const sourceAccounts = getHostAccounts(host)
  const defaultAccount = getDefaultHostAccount(host)
  const accounts = sourceAccounts.map((account) => ({
    ...account,
    id: makeId('acc'),
    isDefault: account.id === defaultAccount.id
  }))

  const jumpChains = getHostJumpChains(host).map((chain) => ({
    ...chain,
    id: makeId('chain'),
    addressId: addressIdMap.get(chain.addressId) ?? addresses[0]!.id,
    hopHostIds: [...chain.hopHostIds]
  }))

  return {
    alias,
    hostname: host.hostname,
    port: host.port,
    username: host.username,
    folderId: host.folderId,
    notes: host.notes ?? '',
    authMethod: host.authMethod,
    accounts,
    addresses,
    ...(jumpChains.length > 0 ? { jumpChains } : {}),
    ...(host.defaultConnectionMode
      ? { defaultConnectionMode: host.defaultConnectionMode }
      : {})
  }
}

export function buildHostClipboardText(
  host: HostRecord,
  options: HostClipboardTextOptions = {}
): string {
  const includeCredentials = options.includeCredentials === true
  const allHosts = options.allHosts ?? []
  const aliasById = new Map(allHosts.map((item) => [item.id, item.alias]))
  const addresses = getHostAddresses(host)
  const accounts = getHostAccounts(host)
  const jumpChains = getHostJumpChains(host)
  const defaultAddress = getDefaultHostAddress(host)
  const defaultAccount = getDefaultHostAccount(host)
  const defaultJumpChain = getDefaultHostJumpChain(host)

  const lines: string[] = [
    'GGTerm2 主机资产',
    `名称：${host.alias}`,
    `分组：${buildFolderPath(options.folders ?? [], host.folderId, '未分组')}`,
    `备注：${normalizeHostNotes(host.notes) || '（无）'}`,
    `置顶：${host.isPinned ? '是' : '否'}`,
    `默认连接：${defaultJumpChain ? `跳板（${defaultJumpChain.name}）` : '直连'}`,
    '',
    `地址（${addresses.length}）`
  ]

  addresses.forEach((address, index) => {
    const tags = [
      address.id === defaultAddress.id ? '默认' : '',
      address.label?.trim() ?? ''
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`${index + 1}.${tags ? ` ${tags}` : ''}`)
    lines.push(`   主机：${address.hostname}`)
    lines.push(`   端口：${address.port}`)
  })

  lines.push('', `账号（${accounts.length}）`)
  accounts.forEach((account, index) => {
    const tags = [
      account.id === defaultAccount.id ? '默认' : '',
      account.label?.trim() ?? ''
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`${index + 1}.${tags ? ` ${tags}` : ''}`)
    lines.push(`   用户名：${account.username}`)
    lines.push(`   认证方式：${account.authMethod === 'password' ? '密码' : '密钥'}`)
    if (account.authMethod === 'password') {
      lines.push(
        `   密码：${
          account.password ? (includeCredentials ? account.password : '（未复制）') : '（未设置）'
        }`
      )
    } else {
      if (account.privateKeyPath?.trim()) {
        lines.push(`   私钥路径：${account.privateKeyPath.trim()}`)
      }
      if (account.privateKey) {
        if (includeCredentials) {
          lines.push('   私钥：')
          for (const keyLine of account.privateKey.replace(/\r\n?/g, '\n').split('\n')) {
            lines.push(`      ${keyLine}`)
          }
        } else {
          lines.push('   私钥：（未复制）')
        }
      } else if (!account.privateKeyPath?.trim()) {
        lines.push('   私钥：（未设置）')
      }
    }
  })

  if (jumpChains.length > 0) {
    lines.push('', `跳板链（${jumpChains.length}）`)
    jumpChains.forEach((chain, index) => {
      const tags = [
        chain.id === defaultJumpChain?.id ? '默认' : '',
        chain.name?.trim() || `跳板链 ${index + 1}`
      ]
        .filter(Boolean)
        .join(' · ')
      const targetAddress = addresses.find((address) => address.id === chain.addressId)
      const targetText = targetAddress
        ? `${targetAddress.label?.trim() ? `${targetAddress.label.trim()} ` : ''}${targetAddress.hostname}:${targetAddress.port}`
        : '（未知地址）'
      const hopAliases = chain.hopHostIds.map((id) => aliasById.get(id) ?? id)
      lines.push(`${index + 1}. ${tags}`)
      lines.push(`   目标地址：${targetText}`)
      lines.push(`   跳板主机：${hopAliases.length > 0 ? hopAliases.join(' → ') : '（无）'}`)
    })
  }

  return lines.join('\n')
}
