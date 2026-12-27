import { isDeepStrictEqual } from 'node:util'
import type { ToolExecutionOptions } from 'ai'
import { z } from 'zod'
import { getHostAccounts } from '@shared/host-utils'
import { uniqueStrings } from '@shared/resource-scope'
import type { HostRecord, ResourceScope } from '@shared/types'
import { isFailure } from './tool-helpers'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

export function assetMutation(
  input: { reason: string },
  { toolCallId, abortSignal }: ToolExecutionOptions<unknown>,
  hostAlias: string
) {
  return {
    toolCallId,
    callIdentity: input,
    abortSignal,
    reason: input.reason,
    category: 'mutation' as const,
    hostAlias
  }
}

export const resourceFields = {
  localDirs: z.array(z.string()).optional(),
  localFiles: z.array(z.string()).optional(),
  hostIds: z.array(z.string()).optional()
}

export const accountScopeSchema = z.record(z.string(), z.array(z.string()))

// Last-use timestamps and folder or pin changes do not change the approved SSH target.
function connectionFields(host: HostRecord) {
  const { alias, hostname, port, username, authMethod, addresses, accounts, jumpChains, defaultConnectionMode } = host
  return { alias, hostname, port, username, authMethod, addresses, accounts, jumpChains, defaultConnectionMode }
}

export function connectionTargetsChanged(
  executor: AgentToolExecutor,
  approved: ReadonlyMap<string, HostRecord>,
  ids: readonly string[]
): boolean {
  const latest = new Map(executor.listAllHosts().map(host => [host.id, host]))
  return ids.some(id => {
    const before = approved.get(id)
    const after = latest.get(id)
    return !before || !after || !isDeepStrictEqual(connectionFields(before), connectionFields(after))
  })
}

export function validateHostIds(
  executor: AgentToolExecutor,
  hostIds: readonly string[]
): ToolFailure | null {
  if (hostIds.length === 0) return null
  const known = new Set(executor.listAllHosts().map((host) => host.id))
  const missing = hostIds.filter((hostId) => !known.has(hostId))
  return missing.length > 0
    ? { ok: false, error: `主机不存在：${missing.join('、')}` }
    : null
}

interface ResourceInput {
  localDirs?: readonly string[]
  localFiles?: readonly string[]
  hostIds?: readonly string[]
  hostAccountScope?: Record<string, string[]> | null
}

function normalizeAccountScope(
  executor: AgentToolExecutor,
  hostIds: readonly string[],
  input: ResourceInput,
  fallback: ResourceScope
): Record<string, string[]> | ToolFailure {
  if (!hostIds.length) return {}
  const hosts = new Map(executor.listAllHosts().map(host => [host.id, host]))
  const missing = hostIds.filter(id => !hosts.has(id))
  if (missing.length) return { ok: false, error: `主机不存在：${missing.join('、')}` }

  const result: Record<string, string[]> = {}
  for (const hostId of hostIds) {
    const host = hosts.get(hostId)!
    const previous = fallback.hostAccountScope?.[hostId] ?? []
    const requested = input.hostAccountScope === undefined
      ? previous
      : input.hostAccountScope?.[hostId] ?? []
    let ids = uniqueStrings(requested)
    // Editing unrelated metadata preserves inherited resources. Explicit grants
    // must stay within the active host and account authorization.
    if (input.hostIds !== undefined || !isDeepStrictEqual(ids, previous)) {
      if (!executor.isHostAuthorized(hostId)) {
        return { ok: false, error: `主机尚未在当前会话中授权：${hostId}` }
      }
      const allowed = executor.hostAccountScope?.[hostId]
      if (allowed?.length) {
        if (!ids.length && input.hostAccountScope === undefined) ids = [...allowed]
        if (!ids.length || ids.some(id => !allowed.includes(id))) {
          return { ok: false, error: `主机「${host.alias}」的账号超出当前会话允许的账号范围` }
        }
      }
    }
    if (!ids.length) continue
    const known = new Set(getHostAccounts(host).map(account => account.id))
    const invalid = ids.filter(id => !known.has(id))
    if (invalid.length) {
      return { ok: false, error: `主机「${host.alias}」不存在账号：${invalid.join('、')}` }
    }
    result[hostId] = ids
  }
  return result
}

export function validateAuthorizedHostIds(
  executor: AgentToolExecutor,
  hostIds: readonly string[]
): ToolFailure | null {
  const existing = validateHostIds(executor, hostIds)
  if (existing) return existing
  const unauthorized = hostIds.filter((hostId) => !executor.isHostAuthorized(hostId))
  return unauthorized.length > 0
    ? {
        ok: false,
        error: `主机尚未在当前会话中授权：${unauthorized.join('、')}`
      }
    : null
}

export function validateAuthorizedLocalDirs(
  executor: AgentToolExecutor,
  localDirs: readonly string[]
): ToolFailure | null {
  const allowed = new Set(executor.allLocalDirs)
  const unauthorized = localDirs.filter((dir) => !allowed.has(dir))
  return unauthorized.length > 0
    ? {
        ok: false,
        error: `本地目录未在当前会话中授权：${unauthorized.join('、')}。请先调用 request_resource_authorization 申请访问权限。`
      }
    : null
}

export function validateAuthorizedLocalFiles(
  executor: AgentToolExecutor,
  localFiles: readonly string[]
): ToolFailure | null {
  const allowed = new Set(executor.allLocalFiles)
  const unauthorized = localFiles.filter((file) => !allowed.has(file))
  return unauthorized.length > 0
    ? {
        ok: false,
        error: `本地文件未在当前会话中授权：${unauthorized.join('、')}。请先调用 request_resource_authorization 申请访问权限。`
      }
    : null
}

export function resolveValidatedScopeResources(
  executor: AgentToolExecutor,
  input: ResourceInput,
  fallback: ResourceScope = { localDirs: [], localFiles: [], hostIds: [] }
): ResourceScope | ToolFailure {
  const localDirs =
    input.localDirs !== undefined
      ? uniqueStrings(input.localDirs)
      : [...fallback.localDirs]
  const localFiles =
    input.localFiles !== undefined
      ? uniqueStrings(input.localFiles)
      : [...fallback.localFiles]
  const hostIds =
    input.hostIds !== undefined
      ? uniqueStrings(input.hostIds)
      : [...fallback.hostIds]

  if (input.localDirs !== undefined) {
    const invalidDirs = validateAuthorizedLocalDirs(executor, localDirs)
    if (invalidDirs) return invalidDirs
  }
  if (input.localFiles !== undefined) {
    const invalidFiles = validateAuthorizedLocalFiles(executor, localFiles)
    if (invalidFiles) return invalidFiles
  }
  const normalized = normalizeAccountScope(executor, hostIds, input, fallback)
  if (isFailure(normalized)) return normalized
  const hostAccountScope = Object.keys(normalized).length ? normalized : undefined
  return { localDirs, localFiles, hostIds, hostAccountScope }
}
