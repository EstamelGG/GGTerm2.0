import { translate } from './i18n'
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
    translate("GGTerm2 主机资产"),
    translate("名称：{0}", { 0: host.alias }),
    translate("分组：{0}", { 0: buildFolderPath(options.folders ?? [], host.folderId, translate("未分组")) }),
    translate("备注：{0}", { 0: normalizeHostNotes(host.notes) || translate("（无）") }),
    translate("置顶：{0}", { 0: host.isPinned ? translate("是") : translate("否") }),
    translate("默认连接：{0}", { 0: defaultJumpChain ? translate("跳板（{0}）", { 0: defaultJumpChain.name }) : translate("直连") }),
    '',
    translate("地址（{0}）", { 0: addresses.length })
  ]

  addresses.forEach((address, index) => {
    const tags = [
      address.id === defaultAddress.id ? translate("默认") : '',
      address.label?.trim() ?? ''
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`${index + 1}.${tags ? ` ${tags}` : ''}`)
    lines.push(("   " + translate("主机：{0}", { 0: address.hostname })))
    lines.push(("   " + translate("端口：{0}", { 0: address.port })))
  })

  lines.push('', translate("账号（{0}）", { 0: accounts.length }))
  accounts.forEach((account, index) => {
    const tags = [
      account.id === defaultAccount.id ? translate("默认") : '',
      account.label?.trim() ?? ''
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`${index + 1}.${tags ? ` ${tags}` : ''}`)
    lines.push(("   " + translate("用户名：{0}", { 0: account.username })))
    lines.push(("   " + translate("认证方式：{0}", { 0: translate(account.authMethod === 'password' ? "密码" : "密钥") })))
    if (account.authMethod === 'password') {
      lines.push(
        ("   " + translate("密码：{0}", { 0: account.password ? (includeCredentials ? account.password : translate("（未复制）")) : translate("（未设置）") }))
      )
    } else {
      if (account.privateKeyPath?.trim()) {
        lines.push(("   " + translate("私钥路径：{0}", { 0: account.privateKeyPath.trim() })))
      }
      if (account.privateKey) {
        if (includeCredentials) {
          lines.push(("   " + translate("私钥：")))
          for (const keyLine of account.privateKey.replace(/\r\n?/g, '\n').split('\n')) {
            lines.push(`      ${keyLine}`)
          }
        } else {
          lines.push(("   " + translate("私钥：（未复制）")))
        }
      } else if (!account.privateKeyPath?.trim()) {
        lines.push(("   " + translate("私钥：（未设置）")))
      }
    }
  })

  if (jumpChains.length > 0) {
    lines.push('', translate("跳板链（{0}）", { 0: jumpChains.length }))
    jumpChains.forEach((chain, index) => {
      const tags = [
        chain.id === defaultJumpChain?.id ? translate("默认") : '',
        chain.name?.trim() || translate("跳板链 {0}", { 0: index + 1 })
      ]
        .filter(Boolean)
        .join(' · ')
      const targetAddress = addresses.find((address) => address.id === chain.addressId)
      const targetText = targetAddress
        ? `${targetAddress.label?.trim() ? `${targetAddress.label.trim()} ` : ''}${targetAddress.hostname}:${targetAddress.port}`
        : translate("（未知地址）")
      const hopAliases = chain.hopHostIds.map((id) => aliasById.get(id) ?? id)
      lines.push(`${index + 1}. ${tags}`)
      lines.push(("   " + translate("目标地址：{0}", { 0: targetText })))
      lines.push(("   " + translate("跳板主机：{0}", { 0: hopAliases.length > 0 ? hopAliases.join(' → ') : translate("（无）") })))
    })
  }

  return lines.join('\n')
}
