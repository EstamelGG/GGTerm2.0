import { randomUUID } from 'node:crypto'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import {
  buildFolderPath,
  describeHostForAgent,
  getHostAccounts,
  getHostAddresses,
  getHostNotesValidationError,
  HOST_NOTES_MAX_LENGTH,
  normalizeAuthMethod,
  normalizeHostDefaultConnectionMode,
  normalizeHostNotes
} from '@shared/host-utils'
import { createHostRecord } from '@shared/records'
import { uniqueStrings } from '@shared/resource-scope'
import type { HostAccount, HostAddress, HostRecord, JumpChain } from '@shared/types'
import type { CreateHostInput } from '@shared/ipc'
import { assetMutation, connectionTargetsChanged, validateHostIds } from './asset-scope'
import { isFailure, resolveRemoteTarget, type RemoteTargetSchema } from './tool-helpers'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

const hostAccountSchema = z.object({
  id: z.string().optional().describe('Optional stable account ID'),
  label: z.string().optional(),
  username: z.string().min(1),
  authMethod: z.enum(['key', 'password']),
  password: z.string().optional().describe('SSH password; stored only in local app database'),
  privateKeyPath: z.string().optional().describe('Local private key path, supports ~/'),
  privateKey: z.string().optional().describe('Inline private key stored in the app database'),
  isDefault: z.boolean().optional()
})

const hostAddressSchema = z.object({
  id: z.string().optional(),
  label: z.string().optional(),
  hostname: z.string().min(1),
  port: z.number().int().min(1).max(65535).optional(),
  isDefault: z.boolean().optional()
})

const jumpChainSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  addressId: z.string().min(1),
  hopHostIds: z.array(z.string().min(1)).default([]),
  isDefault: z.boolean().optional()
})

const connectionSchemaFields = {
  authMethod: z.enum(['key', 'password']).optional(),
  accounts: z.array(hostAccountSchema).optional(),
  addresses: z.array(hostAddressSchema).optional(),
  jumpChains: z.array(jumpChainSchema).optional(),
  defaultConnectionMode: z.enum(['direct', 'jump']).optional()
    .describe('Default connection mode. Use direct to bypass jump chains.')
}

function normalizeAccounts(
  raw: z.infer<typeof hostAccountSchema>[] | undefined,
  fallbackUsername: string,
  fallbackAuthMethod: HostAccount['authMethod'],
  existing: HostAccount[] = []
): HostAccount[] {
  const source = raw?.length
    ? raw
    : [{ username: fallbackUsername || 'root', authMethod: fallbackAuthMethod }]
  const existingById = new Map(existing.map((account) => [account.id, account]))
  const used = new Set<string>()
  const defaultIndex = Math.max(0, source.findIndex((account) => account.isDefault))
  return source.map((account, index) => {
    let id = account.id?.trim() || `acc-${randomUUID().slice(0, 8)}`
    while (used.has(id)) id = `acc-${randomUUID().slice(0, 8)}`
    used.add(id)
    const inherited = existingById.get(id)
    const label =
      account.label !== undefined ? account.label.trim() : inherited?.label
    const password =
      account.password !== undefined ? account.password : inherited?.password
    const privateKeyPath =
      account.privateKeyPath !== undefined
        ? account.privateKeyPath.trim()
        : inherited?.privateKeyPath
    const privateKey =
      account.privateKey !== undefined ? account.privateKey : inherited?.privateKey
    return {
      id,
      ...(label ? { label } : {}),
      username: account.username.trim() || 'root',
      authMethod: normalizeAuthMethod(account.authMethod),
      ...(password !== undefined ? { password } : {}),
      ...(privateKeyPath ? { privateKeyPath } : {}),
      ...(privateKey?.trim() ? { privateKey } : {}),
      isDefault: index === defaultIndex
    }
  })
}

function normalizeAddresses(
  hostId: string,
  raw: z.infer<typeof hostAddressSchema>[] | undefined,
  fallbackHostname: string,
  fallbackPort: number
): HostAddress[] {
  const source = raw?.length ? raw : [{ hostname: fallbackHostname, port: fallbackPort }]
  const used = new Set<string>()
  const defaultIndex = Math.max(0, source.findIndex((address) => address.isDefault))
  return source.map((address, index) => {
    let id = address.id?.trim() || `${hostId}-addr-${randomUUID().slice(0, 6)}`
    while (used.has(id)) id = `${hostId}-addr-${randomUUID().slice(0, 6)}`
    used.add(id)
    return {
      id,
      ...(address.label ? { label: address.label.trim() } : {}),
      hostname: address.hostname.trim(),
      port: address.port ?? 22,
      isDefault: index === defaultIndex
    }
  })
}

function normalizeJumpChains(
  raw: z.infer<typeof jumpChainSchema>[] | undefined
): JumpChain[] {
  if (!raw) return []
  const used = new Set<string>()
  const normalized = raw.map((chain) => {
    let id = chain.id?.trim() || `jump-${randomUUID().slice(0, 8)}`
    while (used.has(id)) id = `jump-${randomUUID().slice(0, 8)}`
    used.add(id)
    return {
      id,
      name: chain.name.trim(),
      addressId: chain.addressId.trim(),
      hopHostIds: uniqueStrings(chain.hopHostIds),
      isDefault: chain.isDefault === true
    }
  })
  const explicitDefaultIndex = normalized.findIndex(
    (chain) => chain.isDefault && chain.hopHostIds.length > 0
  )
  const defaultIndex =
    explicitDefaultIndex >= 0
      ? explicitDefaultIndex
      : normalized.findIndex((chain) => chain.hopHostIds.length > 0)
  return normalized.map((chain, index) => ({
    ...chain,
    isDefault: index === defaultIndex
  }))
}

export function summarizeHost(host: HostRecord, allHosts: HostRecord[], authorized: boolean) {
  return {
    ...describeHostForAgent(host, allHosts),
    folderId: host.folderId,
    isPinned: host.isPinned,
    authorized
  }
}

function validateJumpChains(
  executor: AgentToolExecutor,
  addresses: readonly HostAddress[],
  chains: readonly JumpChain[],
  selfHostId?: string
): ToolFailure | null {
  const addressIds = new Set(addresses.map(address => address.id))
  const invalidChain = chains.find(chain => !addressIds.has(chain.addressId))
  if (invalidChain) {
    return {
      ok: false,
      error: `跳板链「${invalidChain.name}」引用了不存在的 addressId：${invalidChain.addressId}`
    }
  }
  const hostIds = Array.from(new Set(chains.flatMap((chain) => chain.hopHostIds)))
  const invalid = validateHostIds(executor, hostIds)
  if (invalid) return invalid
  if (selfHostId && hostIds.includes(selfHostId)) {
    return { ok: false, error: '跳板链不能把主机自身作为跳板节点' }
  }
  return null
}

export function createHostLookupTools(executor: AgentToolExecutor): ToolSet {
  return {
    list_hosts: tool({
      description:
        'List all configured hosts with lightweight identity and group info only: id, alias, folder, pin state, and whether each host is currently authorized for remote execution in this conversation. This tool intentionally omits addresses, accounts, jump chains, and notes to keep output small; call get_host_details with a hostId when you need that connection configuration for a specific host. Host aliases and group names are user-defined labels only, not evidence of host role or installed software. If a required host is not authorized, call request_resource_authorization before using it.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_hosts',
          toolCallId,
          abortSignal,
          action: '读取主机名称与分组列表',
          reason: '检查当前可管理主机与授权范围',
          category: 'readonly',
          hostAlias: '主机资产',
          audit: false,
          execute: async () => {
            const allHosts = executor.listAllHosts()
            const folders = executor.deps.db.listFolders()
            const folderLookup = new Map(folders.map((folder) => [folder.id, folder]))
            const scope = executor.hostAccountScope
            const authorizedHostIds: string[] = []
            return {
              ok: true,
              hosts: allHosts.map((host) => {
                const allowedAccountIds = scope?.[host.id]
                const authorized = executor.isHostAuthorized(host.id)
                if (authorized) authorizedHostIds.push(host.id)
                return {
                  id: host.id,
                  alias: host.alias,
                  folderId: host.folderId,
                  folderPath: buildFolderPath(folderLookup, host.folderId, '未分组'),
                  isPinned: host.isPinned,
                  authorized,
                  ...(allowedAccountIds ? { allowedAccountIds } : {})
                }
              }),
              folders: folders.map((folder) => ({
                id: folder.id,
                name: folder.name,
                parentId: folder.parentId
              })),
              authorizedHostIds
            }
          },
          summarize: (value) => `共 ${value.hosts.length} 台主机`
        })
      }
    }),
    get_host_details: tool({
      description:
        'Get full connection configuration for a single host: addresses, accounts (without passwords or private keys), jump chains, notes, default connection mode, folder, pin state, and authorization status. Call list_hosts first to find the hostId, then fetch details only for the hosts you actually need to inspect so tool output stays small and avoids truncation.',
      inputSchema: z.object({
        hostId: z.string().min(1).describe('Host ID returned by list_hosts.')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const selected = executor.getHostAny(input.hostId)
        return executor.runGated({
          toolName: 'get_host_details',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: '读取主机连接与账号详情',
          reason: '按需查看指定主机的地址、账号、跳板与备注配置',
          category: 'readonly',
          ...(selected ? executor.hostTrace(selected) : { hostAlias: '主机资产' }),
          audit: false,
          execute: async () => {
            const allHosts = executor.listAllHosts()
            const host = allHosts.find((item) => item.id === input.hostId)
            if (!host) {
              return {
                ok: false,
                error: `主机不存在：${input.hostId}。请先调用 list_hosts 查看可用主机。`
              } satisfies ToolFailure
            }
            const folders = executor.deps.db.listFolders()
            const folderLookup = new Map(folders.map((folder) => [folder.id, folder]))
            const allowedAccountIds = executor.hostAccountScope?.[host.id]
            return {
              ok: true,
              host: {
                ...summarizeHost(host, allHosts, executor.isHostAuthorized(host.id)),
                folderPath: buildFolderPath(folderLookup, host.folderId, '未分组'),
                ...(allowedAccountIds ? { allowedAccountIds } : {})
              }
            }
          },
          summarize: (value) =>
            value.ok && 'host' in value
              ? `读取主机「${value.host.alias}」详情`
              : '读取主机详情失败'
        })
      }
    })
  }
}

export function createHostManagementTools(
  executor: AgentToolExecutor,
  remoteTargetSchema: RemoteTargetSchema
): ToolSet {
  const { sshManager, db } = executor.deps

  function workspaceHost(id: string): HostRecord | ToolFailure {
    return executor.getHostAny(id) ?? { ok: false, error: `未找到主机 ${id}` }
  }

  function validateFolder(id?: string | null): ToolFailure | null {
    return id && !db.listFolders().some(folder => folder.id === id)
      ? { ok: false, error: `目录不存在：${id}` }
      : null
  }

  function hostUpdated(host: HostRecord) {
    executor.notifyDataChanged('hosts')
    return {
      ok: true,
      host: summarizeHost(host, executor.listAllHosts(), executor.isHostAuthorized(host.id))
    }
  }

  return {
    create_host: tool({
      description:
        'Create a new SSH host record, including addresses, login accounts, optional jump chains, and notes. The new host must be authorized in the session or via request_resource_authorization before execution.',
      inputSchema: z.object({
        alias: z.string().min(1),
        hostname: z.string().min(1),
        port: z.number().int().min(1).max(65535).optional(),
        username: z.string().optional(),
        folderId: z.string().nullable().optional(),
        notes: z
          .string()
          .max(HOST_NOTES_MAX_LENGTH)
          .optional()
          .describe('Optional host notes, at most 1000 characters.'),
        ...connectionSchemaFields,
        reason: z.string().min(1).describe('Why this host is being created')
      }),
      execute: async (input, context) => {
        const port = input.port ?? 22
        const username = input.username?.trim() || 'root'
        const authMethod = input.authMethod ?? 'password'
        const folderId = input.folderId ?? null
        const notes = normalizeHostNotes(input.notes)
        const notesError = getHostNotesValidationError(notes)
        if (notesError) return { ok: false, error: notesError } satisfies ToolFailure
        const primary = input.addresses?.find(addr => addr.isDefault) ?? input.addresses?.[0]
        const action = `创建主机「${input.alias.trim()}」(${input.hostname.trim()}:${port})`
        return executor.runGated({
          toolName: 'create_host',
          ...assetMutation(input, context, input.alias.trim() || '主机资产'),
          hostLocation: executor.hostLocation({ folderId }, primary
            ? { hostname: primary.hostname.trim(), port: primary.port ?? 22 }
            : { hostname: input.hostname.trim(), port }),
          action,
          execute: async () => {
            const invalidFolder = validateFolder(folderId)
            if (invalidFolder) return invalidFolder
            const hostId = `host-${randomUUID().slice(0, 8)}`
            const accounts = normalizeAccounts(input.accounts, username, authMethod)
            const addresses = normalizeAddresses(
              hostId,
              input.addresses,
              input.hostname.trim(),
              port
            )
            const jumpChains = normalizeJumpChains(input.jumpChains)
            const defaultConnectionMode = normalizeHostDefaultConnectionMode(
              input.defaultConnectionMode
            )
            const invalid = validateJumpChains(executor, addresses, jumpChains)
            if (invalid) return invalid
            const host = createHostRecord(hostId, {
              alias: input.alias,
              hostname: input.hostname,
              port,
              username,
              folderId,
              notes,
              authMethod,
              accounts,
              addresses,
              jumpChains,
              defaultConnectionMode
            })
            const created = db.insertHost(host)
            executor.notifyDataChanged('hosts')
            const allHosts = executor.listAllHosts()
            return {
              ok: true,
              host: summarizeHost(created, allHosts, false),
              message: `主机已创建，但尚未加入当前会话授权范围；需要用户选择或通过 request_resource_authorization 审批后才能访问。注意：若该主机的跳板链依赖具体主机账号，请确认 hopHostIds 对应主机配置完整。`
            }
          },
          summarize: (value) =>
            value.ok && 'host' in value ? `已创建主机 ${value.host.alias}` : '创建主机失败'
        })
      }
    }),
    update_host: tool({
      description:
        'Update an existing host record, including its alias, address, login accounts, addresses, jump chains, and notes. Only fields provided are changed. Pass notes as an empty string to clear them. This is local workspace management and does not require the host to be authorized for execution.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        alias: z.string().min(1).optional(),
        hostname: z.string().min(1).optional(),
        port: z.number().int().min(1).max(65535).optional(),
        username: z.string().min(1).optional(),
        folderId: z.string().nullable().optional(),
        notes: z
          .string()
          .max(HOST_NOTES_MAX_LENGTH)
          .optional()
          .describe('Host notes, at most 1000 characters. Pass an empty string to clear.'),
        ...connectionSchemaFields,
        reason: z.string().min(1).describe('Why this host is being updated')
      }),
      execute: async (input, context) => {
        const existing = workspaceHost(input.hostId)
        if (isFailure(existing)) return existing
        if (input.notes !== undefined) {
          const notesError = getHostNotesValidationError(input.notes)
          if (notesError) return { ok: false, error: notesError } satisfies ToolFailure
        }
        const nextAlias = input.alias?.trim() || existing.alias
        const action = `编辑主机「${nextAlias}」配置`
        return executor.runGated({
          toolName: 'update_host',
          ...assetMutation(input, context, existing.alias),
          action,
          ...executor.hostTrace(existing),
          execute: async () => {
            const invalidFolder = validateFolder(input.folderId)
            if (invalidFolder) return invalidFolder
            if (connectionTargetsChanged(executor, new Map([[existing.id, existing]]), [existing.id])) {
              return { ok: false, error: '主机连接配置已变更，请重新检查后再编辑' }
            }
            const patch: Partial<CreateHostInput> = {}
            if (input.alias !== undefined) patch.alias = input.alias.trim()
            if (input.hostname !== undefined) patch.hostname = input.hostname.trim()
            if (input.port !== undefined) patch.port = input.port
            if (input.username !== undefined) patch.username = input.username.trim()
            if (input.folderId !== undefined) patch.folderId = input.folderId
            if (input.notes !== undefined) patch.notes = normalizeHostNotes(input.notes)
            if (input.authMethod !== undefined) patch.authMethod = input.authMethod

            if (input.accounts !== undefined) {
              patch.accounts = normalizeAccounts(
                input.accounts,
                input.username ?? existing.username,
                input.authMethod ?? existing.authMethod,
                getHostAccounts(existing)
              )
            }
            if (input.addresses !== undefined) {
              patch.addresses = normalizeAddresses(
                existing.id,
                input.addresses,
                input.hostname ?? existing.hostname,
                input.port ?? existing.port
              )
            }
            if (input.jumpChains !== undefined) {
              patch.jumpChains = normalizeJumpChains(input.jumpChains)
            }
            if (input.defaultConnectionMode !== undefined) {
              patch.defaultConnectionMode = normalizeHostDefaultConnectionMode(
                input.defaultConnectionMode
              )
            }
            if (input.addresses !== undefined || input.jumpChains !== undefined) {
              const nextAddresses = patch.addresses ?? getHostAddresses(existing)
              const nextChains = patch.jumpChains ?? existing.jumpChains ?? []
              const invalid = validateJumpChains(executor, nextAddresses, nextChains, existing.id)
              if (invalid) return invalid
            }
            const updated = db.updateHost(existing.id, patch)
            if (!updated) return { ok: false, error: `更新主机失败：${existing.id}` }
            return hostUpdated(updated)
          },
          summarize: (value) =>
            value.ok && 'host' in value ? `已更新主机 ${value.host.alias}` : '更新主机失败'
        })
      }
    }),
    delete_host: tool({
      description: 'Delete a host from the local workspace. This is local workspace management and does not require the host to be authorized for execution. This cannot be undone.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = workspaceHost(input.hostId)
        if (isFailure(existing)) return existing
        return executor.runGated({
          toolName: 'delete_host',
          ...assetMutation(input, context, existing.alias),
          action: `删除主机「${existing.alias}」`,
          ...executor.hostTrace(existing),
          execute: async () => {
            const deleted = db.deleteHost(existing.id)
            if (deleted) {
              executor.removeAuthorizedHost(existing.id)
              executor.deps.portForwardManager?.closeForHost(existing.id)
              sshManager.closeShellSessionsForHost(existing.id)
              executor.notifyDataChanged('hosts')
            }
            return deleted
              ? { ok: true, hostId: existing.id, alias: existing.alias }
              : { ok: false, error: `删除主机失败：${existing.id}` }
          },
          summarize: (value) =>
            value.ok && 'alias' in value ? `已删除主机 ${value.alias}` : '删除主机失败'
        })
      }
    }),
    move_host_folder: tool({
      description: 'Move a host into a folder, or pass folderId=null to move it to the root. This only organizes workspace assets and does not require the host to be authorized for execution.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        folderId: z.string().nullable(),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = workspaceHost(input.hostId)
        if (isFailure(existing)) return existing
        return executor.runGated({
          toolName: 'move_host_folder',
          ...assetMutation(input, context, existing.alias),
          action: `移动主机「${existing.alias}」到目录 ${input.folderId ?? '根目录'}`,
          ...executor.hostTrace(existing),
          execute: async () => {
            const invalidFolder = validateFolder(input.folderId)
            if (invalidFolder) return invalidFolder
            const updated = db.moveHostFolder(existing.id, input.folderId)
            if (!updated) return { ok: false, error: `移动主机失败：${existing.id}` }
            return hostUpdated(updated)
          },
          summarize: (value) => (value.ok ? '主机已移动' : '移动主机失败')
        })
      }
    }),
    test_host_connection: tool({
      description:
        'Test SSH connectivity and authentication for a configured host, optionally using a specific address, account, or jump chain. Connection attempts use safe retries (5s/15s/30s) within timeoutMs/connectTimeoutMs.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        timeoutMs: z
          .number()
          .int()
          .min(1000)
          .max(60_000)
          .optional()
          .describe(
            'Connection budget in milliseconds, including safe retries (default 50000). connectTimeoutMs is preferred when both are provided.'
          ),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        return executor.runGated({
          toolName: 'test_host_connection',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `测试主机「${target.host.alias}」连接`,
          reason: input.reason,
          category: 'readonly',
          ...target.trace,
          audit: false,
          validateBeforeExecute: target.validateBeforeExecute,
          execute: async () => sshManager.testConnection({
            ...target.connection, timeoutMs: input.connectTimeoutMs ?? input.timeoutMs
          }),
          summarize: value => value.summary
        })
      }
    })
  }
}
