import { translate } from '@shared/i18n'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import {
  HOST_NOTES_MAX_LENGTH,
  normalizeHostDefaultConnectionMode,
  normalizeHostNotes
} from '@shared/host-utils'
import {
  normalizeProjectCustomCommands,
  normalizeProjectPrompt
} from '@shared/records'
import type {
  HostAccount,
  HostAddress,
  HostFolder,
  HostRecord,
  JumpChain,
  ProjectRecord
} from '@shared/types'
import {
  decryptHostAssetsFile,
  HOST_ASSETS_EXPORT_FORMAT,
  HOST_ASSETS_EXPORT_VERSION,
  type EncryptedHostAssetsFile,
  type HostAssetsExportPayload
} from './host-assets-export'

export const HOST_ASSETS_IMPORT_MAX_BYTES = 50 * 1024 * 1024
export const HOST_ASSETS_IMPORT_EXTENSION = '.ggterm'

export interface HostAssetsImportFileResult {
  payload: HostAssetsExportPayload
  warnings: string[]
}

export function hostAssetsImportFileKey(filePath: string): string {
  const normalized = resolve(filePath)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) result.push(item)
  }
  return result
}

function readOptionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function readCredentialText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function isValidPort(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535
  )
}

function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 8_640_000_000_000_000
  )
}

function decodeBase64Field(value: unknown, maxLength: number): Buffer {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new Error(translate("加密资产文件内容格式无效"))
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error(translate("加密资产文件内容格式无效"))
  }
  return Buffer.from(value, 'base64')
}

export function parseEncryptedHostAssetsEnvelope(raw: unknown): EncryptedHostAssetsFile {
  if (!isRecord(raw)) throw new Error(translate("加密资产文件内容格式无效"))
  if (raw.format !== HOST_ASSETS_EXPORT_FORMAT) {
    throw new Error(translate("不是 GGTerm2 导出的加密资产文件"))
  }
  if (raw.version !== HOST_ASSETS_EXPORT_VERSION) {
    throw new Error(translate("不支持的加密资产文件版本：{0}", { 0: String(raw.version) }))
  }
  if (raw.algorithm !== 'aes-256-gcm') {
    throw new Error(translate("不支持的加密算法"))
  }
  if (!isRecord(raw.kdf) || raw.kdf.name !== 'scrypt') {
    throw new Error(translate("不支持的加密算法"))
  }
  const { N, r, p, salt } = raw.kdf
  if (
    typeof N !== 'number' ||
    !Number.isInteger(N) ||
    N < 1024 ||
    N > 1 << 16 ||
    (N & (N - 1)) !== 0 ||
    typeof r !== 'number' ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    typeof p !== 'number' ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16
  ) {
    throw new Error(translate("加密资产文件参数无效"))
  }
  const saltBytes = decodeBase64Field(salt, 4096)
  if (saltBytes.length < 8) throw new Error(translate("加密资产文件内容格式无效"))
  const ivBytes = decodeBase64Field(raw.iv, 4096)
  if (ivBytes.length !== 12) throw new Error(translate("加密资产文件内容格式无效"))
  const authTagBytes = decodeBase64Field(raw.authTag, 4096)
  if (authTagBytes.length !== 16) throw new Error(translate("加密资产文件内容格式无效"))
  const ciphertextBytes = decodeBase64Field(
    raw.ciphertext,
    Math.ceil((HOST_ASSETS_IMPORT_MAX_BYTES * 4) / 3) + 16
  )
  if (ciphertextBytes.length === 0) throw new Error(translate("加密资产文件内容格式无效"))
  return raw as unknown as EncryptedHostAssetsFile
}

function normalizeFolders(
  rawFolders: unknown[],
  now: number,
  warnings: string[]
): HostFolder[] {
  const byId = new Map<string, HostFolder>()
  let skipped = 0
  let duplicateIds = 0
  let unnamed = 0
  let invalidParent = 0
  let selfParent = 0
  let cycles = 0
  let timestampFallback = 0

  for (const item of rawFolders) {
    if (!isRecord(item)) {
      skipped += 1
      continue
    }
    const id = readId(item.id)
    if (!id) {
      skipped += 1
      continue
    }
    if (byId.has(id)) {
      duplicateIds += 1
      continue
    }
    let name = readTrimmedString(item.name)
    if (!name) {
      name = translate("未命名目录")
      unnamed += 1
    }
    const rawParentId = item.parentId
    const parentId =
      rawParentId === null || rawParentId === undefined || rawParentId === ''
        ? null
        : readId(rawParentId)
    const createdAt = isValidTimestamp(item.createdAt) ? item.createdAt : now
    const updatedAt = isValidTimestamp(item.updatedAt) ? item.updatedAt : createdAt
    if (!isValidTimestamp(item.createdAt) || !isValidTimestamp(item.updatedAt)) {
      timestampFallback += 1
    }
    byId.set(id, { id, name, parentId, createdAt, updatedAt })
  }

  for (const folder of byId.values()) {
    if (!folder.parentId) continue
    if (folder.parentId === folder.id) {
      folder.parentId = null
      selfParent += 1
    } else if (!byId.has(folder.parentId)) {
      folder.parentId = null
      invalidParent += 1
    }
  }

  for (const folder of byId.values()) {
    if (!folder.parentId) continue
    const visited = new Set<string>([folder.id])
    let current: string | null = folder.parentId
    while (current) {
      if (visited.has(current)) {
        folder.parentId = null
        cycles += 1
        break
      }
      visited.add(current)
      const parent = byId.get(current)
      if (!parent) {
        folder.parentId = null
        invalidParent += 1
        break
      }
      current = parent.parentId
    }
  }

  const children = new Map<string | null, HostFolder[]>()
  for (const folder of byId.values()) {
    const siblings = children.get(folder.parentId) ?? []
    siblings.push(folder)
    children.set(folder.parentId, siblings)
  }
  const ordered: HostFolder[] = []
  const queue = [...(children.get(null) ?? [])]
  for (let index = 0; index < queue.length; index += 1) {
    const folder = queue[index]
    if (!folder) continue
    ordered.push(folder)
    const nested = children.get(folder.id)
    if (nested) queue.push(...nested)
  }
  if (ordered.length !== byId.size) {
    const seen = new Set(ordered.map((folder) => folder.id))
    for (const folder of byId.values()) {
      if (seen.has(folder.id)) continue
      folder.parentId = null
      ordered.push(folder)
    }
  }

  if (skipped > 0) warnings.push(translate("有 {0} 个目录条目格式无效或缺少 id，已跳过", { 0: skipped }))
  if (duplicateIds > 0) warnings.push(translate("有 {0} 个目录 id 重复，已跳过后续条目", { 0: duplicateIds }))
  if (unnamed > 0) warnings.push(translate("有 {0} 个目录名称为空，已使用默认名称", { 0: unnamed }))
  if (invalidParent > 0) {
    warnings.push(translate("有 {0} 个目录引用的父目录无效或不存在，已调整为根目录", { 0: invalidParent }))
  }
  if (selfParent > 0) {
    warnings.push(translate("有 {0} 个目录将自身设为父目录，已调整为根目录", { 0: selfParent }))
  }
  if (cycles > 0) warnings.push(translate("检测到 {0} 处目录父级循环，已断环并调整为根目录", { 0: cycles }))
  if (timestampFallback > 0) {
    warnings.push(translate("有 {0} 个目录的创建或更新时间无效，已使用当前时间", { 0: timestampFallback }))
  }
  return ordered
}

function normalizeDefaultFlags<T extends { isDefault: boolean }>(items: T[]): T[] {
  const defaultIndex = items.findIndex((item) => item.isDefault)
  const chosen = defaultIndex >= 0 ? defaultIndex : 0
  return items.map((item, index) => ({ ...item, isDefault: index === chosen }))
}

function normalizeAccounts(
  rawAccounts: unknown,
  host: HostRecord
): { accounts: HostAccount[]; skipped: number } {
  const accounts: HostAccount[] = []
  const usedIds = new Set<string>()
  let skipped = 0
  if (Array.isArray(rawAccounts)) {
    for (const item of rawAccounts) {
      if (!isRecord(item)) {
        skipped += 1
        continue
      }
      const username = readTrimmedString(item.username) || host.username
      const authMethod =
        item.authMethod === 'key' || item.authMethod === 'password'
          ? item.authMethod
          : host.authMethod
      let id = readId(item.id) ?? randomUUID()
      if (usedIds.has(id)) id = randomUUID()
      usedIds.add(id)
      const label = readOptionalText(item.label)
      const password = readCredentialText(item.password)
      const privateKey = readCredentialText(item.privateKey)
      const privateKeyPath = readOptionalText(item.privateKeyPath)
      accounts.push({
        id,
        ...(label ? { label } : {}),
        username,
        authMethod,
        ...(password !== undefined ? { password } : {}),
        ...(privateKey !== undefined ? { privateKey } : {}),
        ...(privateKeyPath ? { privateKeyPath } : {}),
        isDefault: typeof item.isDefault === 'boolean' ? item.isDefault : accounts.length === 0
      })
    }
  } else if (rawAccounts !== undefined && rawAccounts !== null) {
    skipped += 1
  }
  if (accounts.length === 0) {
    accounts.push({
      id: randomUUID(),
      username: host.username,
      authMethod: host.authMethod,
      isDefault: true
    })
  }
  return { accounts: normalizeDefaultFlags(accounts), skipped }
}

function normalizeAddresses(
  rawAddresses: unknown,
  host: HostRecord
): { addresses: HostAddress[]; skipped: number } {
  const addresses: HostAddress[] = []
  const usedIds = new Set<string>()
  let skipped = 0
  if (Array.isArray(rawAddresses)) {
    for (const item of rawAddresses) {
      if (!isRecord(item)) {
        skipped += 1
        continue
      }
      const hostname = readTrimmedString(item.hostname)
      if (!hostname) {
        skipped += 1
        continue
      }
      let id = readId(item.id) ?? randomUUID()
      if (usedIds.has(id)) id = randomUUID()
      usedIds.add(id)
      const label = readOptionalText(item.label)
      const port = isValidPort(item.port) ? item.port : host.port
      addresses.push({
        id,
        ...(label ? { label } : {}),
        hostname,
        port,
        isDefault: typeof item.isDefault === 'boolean' ? item.isDefault : addresses.length === 0
      })
    }
  } else if (rawAddresses !== undefined && rawAddresses !== null) {
    skipped += 1
  }
  if (addresses.length === 0) {
    addresses.push({
      id: randomUUID(),
      hostname: host.hostname,
      port: host.port,
      isDefault: true
    })
  }
  return { addresses: normalizeDefaultFlags(addresses), skipped }
}

function normalizeJumpChains(
  rawChains: unknown,
  host: HostRecord,
  addressIds: ReadonlySet<string>,
  allHostIds: ReadonlySet<string>
): { jumpChains: JumpChain[]; skipped: number; invalidRefs: number } {
  const jumpChains: JumpChain[] = []
  const usedIds = new Set<string>()
  let skipped = 0
  let invalidRefs = 0
  if (!Array.isArray(rawChains)) {
    if (rawChains !== undefined && rawChains !== null) skipped += 1
    return { jumpChains, skipped, invalidRefs }
  }
  for (const item of rawChains) {
    if (!isRecord(item)) {
      skipped += 1
      continue
    }
    const addressId = readId(item.addressId)
    if (!addressId || !addressIds.has(addressId)) {
      skipped += 1
      continue
    }
    const hopHostIds: string[] = []
    if (Array.isArray(item.hopHostIds)) {
      for (const hop of item.hopHostIds) {
        const oldHostId = readId(hop)
        if (
          !oldHostId ||
          !allHostIds.has(oldHostId) ||
          oldHostId === host.id ||
          hopHostIds.includes(oldHostId)
        ) {
          invalidRefs += 1
          continue
        }
        hopHostIds.push(oldHostId)
      }
    }
    if (hopHostIds.length === 0) {
      skipped += 1
      continue
    }
    let id = readId(item.id) ?? randomUUID()
    if (usedIds.has(id)) id = randomUUID()
    usedIds.add(id)
    const name = readTrimmedString(item.name) || translate("跳板链 {0}", { 0: jumpChains.length + 1 })
    jumpChains.push({
      id,
      name,
      addressId,
      hopHostIds,
      ...(typeof item.isDefault === 'boolean' ? { isDefault: item.isDefault } : {})
    })
  }
  return { jumpChains, skipped, invalidRefs }
}

function normalizeHosts(
  rawHosts: unknown[],
  folderIds: ReadonlySet<string>,
  now: number,
  warnings: string[]
): HostRecord[] {
  const pending: Array<{ raw: Record<string, unknown>; host: HostRecord }> = []
  const seenIds = new Set<string>()
  let skipped = 0
  let duplicateIds = 0
  let missingHostname = 0
  let aliasFallback = 0
  let portFallback = 0
  let usernameFallback = 0
  let invalidFolderRef = 0
  let invalidAuth = 0
  let timestampFallback = 0
  let truncatedNotes = 0

  for (const item of rawHosts) {
    if (!isRecord(item)) {
      skipped += 1
      continue
    }
    const id = readId(item.id)
    if (!id) {
      skipped += 1
      continue
    }
    if (seenIds.has(id)) {
      duplicateIds += 1
      continue
    }
    const hostname = readTrimmedString(item.hostname)
    if (!hostname) {
      missingHostname += 1
      continue
    }
    seenIds.add(id)

    let alias = readTrimmedString(item.alias)
    if (!alias) {
      alias = hostname
      aliasFallback += 1
    }
    let port = 22
    if (isValidPort(item.port)) port = item.port
    else portFallback += 1
    let username = readTrimmedString(item.username)
    if (!username) {
      username = 'root'
      usernameFallback += 1
    }
    let folderId: string | null = null
    const rawFolderId = item.folderId
    if (rawFolderId !== null && rawFolderId !== undefined && rawFolderId !== '') {
      const mapped = readId(rawFolderId)
      if (mapped && folderIds.has(mapped)) folderId = mapped
      else invalidFolderRef += 1
    }
    let authMethod: HostRecord['authMethod'] = 'password'
    if (item.authMethod === 'key' || item.authMethod === 'password') {
      authMethod = item.authMethod
    } else if (item.authMethod !== undefined) {
      invalidAuth += 1
    }
    let notes = normalizeHostNotes(typeof item.notes === 'string' ? item.notes : '')
    if (notes.length > HOST_NOTES_MAX_LENGTH) {
      notes = notes.slice(0, HOST_NOTES_MAX_LENGTH)
      truncatedNotes += 1
    }
    const createdAt = isValidTimestamp(item.createdAt) ? item.createdAt : now
    const updatedAt = isValidTimestamp(item.updatedAt) ? item.updatedAt : createdAt
    if (!isValidTimestamp(item.createdAt) || !isValidTimestamp(item.updatedAt)) {
      timestampFallback += 1
    }
    const lastUsedAt = isValidTimestamp(item.lastUsedAt) ? item.lastUsedAt : updatedAt
    const defaultConnectionMode = normalizeHostDefaultConnectionMode(item.defaultConnectionMode)

    pending.push({
      raw: item,
      host: {
        id,
        alias,
        hostname,
        port,
        username,
        folderId,
        ...(notes ? { notes } : {}),
        authMethod,
        accounts: [],
        addresses: [],
        jumpChains: [],
        ...(defaultConnectionMode ? { defaultConnectionMode } : {}),
        isPinned: Boolean(item.isPinned),
        activeSubAgentCount: 0,
        lastUsedAt,
        createdAt,
        updatedAt
      }
    })
  }

  const allHostIds = new Set(pending.map((entry) => entry.host.id))
  let skippedAccounts = 0
  let skippedAddresses = 0
  let skippedChains = 0
  let invalidHopRefs = 0
  const hosts: HostRecord[] = []

  for (const { raw, host } of pending) {
    const accountsResult = normalizeAccounts(raw.accounts, host)
    const addressesResult = normalizeAddresses(raw.addresses, host)
    skippedAccounts += accountsResult.skipped
    skippedAddresses += addressesResult.skipped
    const addressIds = new Set(addressesResult.addresses.map((address) => address.id))
    const chainsResult = normalizeJumpChains(raw.jumpChains, host, addressIds, allHostIds)
    skippedChains += chainsResult.skipped
    invalidHopRefs += chainsResult.invalidRefs
    hosts.push({
      ...host,
      accounts: accountsResult.accounts,
      addresses: addressesResult.addresses,
      jumpChains: chainsResult.jumpChains
    })
  }

  if (skipped > 0) warnings.push(translate("有 {0} 台主机条目格式无效或缺少 id，已跳过", { 0: skipped }))
  if (duplicateIds > 0) warnings.push(translate("有 {0} 台主机 id 重复，已跳过后续条目", { 0: duplicateIds }))
  if (missingHostname > 0) {
    warnings.push(translate("有 {0} 台主机缺少有效地址，已跳过", { 0: missingHostname }))
  }
  if (aliasFallback > 0) {
    warnings.push(translate("有 {0} 台主机名称为空，已使用主机地址作为名称", { 0: aliasFallback }))
  }
  if (portFallback > 0) warnings.push(translate("有 {0} 台主机的端口无效，已回退为 22", { 0: portFallback }))
  if (usernameFallback > 0) {
    warnings.push(translate("有 {0} 台主机的用户名为空，已回退为 root", { 0: usernameFallback }))
  }
  if (invalidFolderRef > 0) {
    warnings.push(translate("有 {0} 台主机引用的目录不存在，已归入未分组", { 0: invalidFolderRef }))
  }
  if (invalidAuth > 0) {
    warnings.push(translate("有 {0} 台主机的认证方式无效，已回退为 password", { 0: invalidAuth }))
  }
  if (timestampFallback > 0) {
    warnings.push(translate("有 {0} 台主机的创建或更新时间无效，已使用当前时间", { 0: timestampFallback }))
  }
  if (truncatedNotes > 0) {
    warnings.push(
      translate("有 {0} 台主机的备注超过 {1} 字，已截断", { 0: truncatedNotes, 1: HOST_NOTES_MAX_LENGTH })
    )
  }
  if (skippedAccounts > 0) {
    warnings.push(translate("有 {0} 个账号条目格式无效，已忽略", { 0: skippedAccounts }))
  }
  if (skippedAddresses > 0) {
    warnings.push(translate("有 {0} 个地址条目格式无效，已忽略", { 0: skippedAddresses }))
  }
  if (skippedChains > 0) {
    warnings.push(translate("有 {0} 条跳板链无效或缺少可用跳板主机，已忽略", { 0: skippedChains }))
  }
  if (invalidHopRefs > 0) {
    warnings.push(translate("有 {0} 个跳板引用无效、重复或指向主机自身，已忽略", { 0: invalidHopRefs }))
  }
  return hosts
}

function normalizeProjects(
  rawProjects: unknown[],
  hostIds: ReadonlySet<string>,
  now: number,
  warnings: string[]
): ProjectRecord[] {
  const projects: ProjectRecord[] = []
  const seenIds = new Set<string>()
  let skipped = 0
  let duplicateIds = 0
  let unnamed = 0
  let missingHostRefs = 0
  let timestampFallback = 0

  for (const item of rawProjects) {
    if (!isRecord(item)) {
      skipped += 1
      continue
    }
    const id = readId(item.id)
    if (!id) {
      skipped += 1
      continue
    }
    if (seenIds.has(id)) {
      duplicateIds += 1
      continue
    }
    seenIds.add(id)
    let name = readTrimmedString(item.name)
    if (!name) {
      name = translate("未命名项目")
      unnamed += 1
    }
    const projectHostIds: string[] = []
    for (const rawHostId of readStringList(item.hostIds)) {
      const hostId = rawHostId.trim()
      if (!hostId || !hostIds.has(hostId)) {
        missingHostRefs += 1
        continue
      }
      if (!projectHostIds.includes(hostId)) projectHostIds.push(hostId)
    }
    let hostAccountScope: Record<string, string[]> | undefined
    if (isRecord(item.hostAccountScope)) {
      const scope: Record<string, string[]> = {}
      for (const [rawHostId, rawAccountIds] of Object.entries(item.hostAccountScope)) {
        const hostId = rawHostId.trim()
        if (!hostIds.has(hostId) || !Array.isArray(rawAccountIds)) continue
        const accountIds: string[] = []
        for (const rawAccountId of rawAccountIds) {
          const accountId = readId(rawAccountId)
          if (!accountId || accountIds.includes(accountId)) continue
          accountIds.push(accountId)
        }
        if (accountIds.length > 0) scope[hostId] = accountIds
      }
      if (Object.keys(scope).length > 0) hostAccountScope = scope
    }
    const prompt = normalizeProjectPrompt(
      typeof item.prompt === 'string' ? item.prompt : undefined
    )
    const customCommands = normalizeProjectCustomCommands(item.customCommands)
    const createdAt = isValidTimestamp(item.createdAt) ? item.createdAt : now
    const updatedAt = isValidTimestamp(item.updatedAt) ? item.updatedAt : createdAt
    if (!isValidTimestamp(item.createdAt) || !isValidTimestamp(item.updatedAt)) {
      timestampFallback += 1
    }
    projects.push({
      id,
      name,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(customCommands ? { customCommands } : {}),
      localDirs: readStringList(item.localDirs),
      localFiles: readStringList(item.localFiles),
      hostIds: projectHostIds,
      ...(hostAccountScope ? { hostAccountScope } : {}),
      isPinned: Boolean(item.isPinned),
      isArchived: Boolean(item.isArchived),
      activeSubAgentCount: 0,
      createdAt,
      updatedAt
    })
  }

  if (skipped > 0) warnings.push(translate("有 {0} 个项目条目格式无效或缺少 id，已跳过", { 0: skipped }))
  if (duplicateIds > 0) warnings.push(translate("有 {0} 个项目 id 重复，已跳过后续条目", { 0: duplicateIds }))
  if (unnamed > 0) warnings.push(translate("有 {0} 个项目名称为空，已使用默认名称", { 0: unnamed }))
  if (missingHostRefs > 0) {
    warnings.push(translate("有 {0} 个项目的关联主机不存在或重复，已忽略", { 0: missingHostRefs }))
  }
  if (timestampFallback > 0) {
    warnings.push(translate("有 {0} 个项目的创建或更新时间无效，已使用当前时间", { 0: timestampFallback }))
  }
  return projects
}

export function parseHostAssetsExportPayload(raw: unknown): HostAssetsImportFileResult {
  if (!isRecord(raw)) throw new Error(translate("加密资产数据内容格式无效"))
  if (typeof raw.formatVersion !== 'number' || !Number.isInteger(raw.formatVersion)) {
    throw new Error(translate("加密资产数据版本无效"))
  }
  if (raw.formatVersion !== HOST_ASSETS_EXPORT_VERSION) {
    throw new Error(translate("不支持的资产数据版本：{0}", { 0: String(raw.formatVersion) }))
  }
  if (
    !Array.isArray(raw.folders) ||
    !Array.isArray(raw.hosts) ||
    !Array.isArray(raw.projects)
  ) {
    throw new Error(translate("加密资产数据结构无效"))
  }
  const warnings: string[] = []
  const now = Date.now()
  const folders = normalizeFolders(raw.folders, now, warnings)
  const folderIds = new Set(folders.map((folder) => folder.id))
  const hosts = normalizeHosts(raw.hosts, folderIds, now, warnings)
  const hostIds = new Set(hosts.map((host) => host.id))
  const projects = normalizeProjects(raw.projects, hostIds, now, warnings)
  return {
    payload: {
      formatVersion: raw.formatVersion,
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
      folders,
      hosts,
      projects
    },
    warnings
  }
}

export function readEncryptedHostAssetsFile(
  filePath: string,
  password: string,
  options: { maxBytes?: number } = {}
): HostAssetsImportFileResult {
  if (!password) throw new Error(translate("请输入文件密码"))
  if (extname(filePath).toLowerCase() !== HOST_ASSETS_IMPORT_EXTENSION) {
    throw new Error(translate("仅支持导入 .ggterm 加密资产文件"))
  }
  const maxBytes = options.maxBytes ?? HOST_ASSETS_IMPORT_MAX_BYTES
  let stats: ReturnType<typeof statSync>
  try {
    stats = statSync(filePath)
  } catch {
    throw new Error(translate("无法读取加密资产文件"))
  }
  if (!stats.isFile()) throw new Error(translate("加密资产文件路径不是文件"))
  if (stats.size > maxBytes) throw new Error(translate("加密资产文件超过大小限制"))

  let text: string
  try {
    text = readFileSync(filePath, 'utf8')
  } catch {
    throw new Error(translate("无法读取加密资产文件"))
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error(translate("加密资产文件不是有效的 JSON"))
  }
  const envelope = parseEncryptedHostAssetsEnvelope(raw)
  let decrypted: unknown
  try {
    decrypted = decryptHostAssetsFile(envelope, password)
  } catch {
    throw new Error(translate("密码错误或加密文件已损坏"))
  }
  return parseHostAssetsExportPayload(decrypted)
}
