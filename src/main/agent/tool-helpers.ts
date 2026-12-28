import { isDeepStrictEqual } from 'node:util'
import { buildTestHopFromHost, getHostAccounts, getHostAddresses, getHostJumpChains, resolveHostConnectionTarget } from '@shared/host-utils'
import { applySshSecretToHop } from '@shared/ssh-errors'
import { z } from 'zod'
import { errorMessage } from '@shared/error-message'
import type { HostRecord } from '@shared/types'
import type { ScopedLocalPathOptions } from '../local/local-access'
import type { SshSftpOptions } from '../ssh/ssh-manager'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

const remoteTargetFields = {
  addressId: z.string().optional().describe('Optional address ID override'),
  accountId: z.string().optional().describe('Optional account ID override'),
  jumpChainId: z
    .string()
    .optional()
    .describe('Optional jump chain ID override. Omit to use the host default jump chain.'),
  direct: z
    .boolean()
    .optional()
    .describe('Force a direct connection and bypass the default jump chain.'),
  connectTimeoutMs: z
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .optional()
    .describe('Optional total cap in milliseconds across all hops and retries. Omit for separate TCP retries and 60s SSH handshake/authentication per hop.')
}

export const CHILD_SECRET_GUIDANCE =
  'Omit this field. If credentials are needed, use report_to_parent with kind="question" for the main agent to take over.'

export function createRemoteTargetSchema(allowUserChoice: boolean) {
  return {
    ...remoteTargetFields,
    secretId: z.string().optional().describe(
      allowUserChoice
        ? 'Opaque SSH password handle from request_secret. Never pass plaintext passwords.'
        : CHILD_SECRET_GUIDANCE
    )
  }
}

export type RemoteTargetSchema = ReturnType<typeof createRemoteTargetSchema>

export function requireAuthorizedHost(
  executor: AgentToolExecutor,
  hostId: string,
  accountId?: string
): HostRecord | ToolFailure {
  const host = executor.getAuthorizedHost(hostId)
  if (!host) {
    const existing = executor.getHostAny(hostId)
    return {
      ok: false,
      error: existing
        ? `主机「${existing.alias}」尚未在当前会话中授权。请先调用 request_resource_authorization 申请临时授权（默认 15 分钟）或长期授权，获批后再继续。`
        : `未找到主机 ${hostId}。请先调用 list_hosts 查看可用主机。`
    }
  }
  return executor.resolveHostForExecution(host, accountId)
}

export function isFailure(value: unknown): value is ToolFailure {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'ok' in value &&
      (value as { ok: unknown }).ok === false &&
      'error' in value
  )
}

type RemoteTargetInput = z.infer<z.ZodObject<RemoteTargetSchema>>

function remoteRoute(
  executor: AgentToolExecutor, hostId: string, input: RemoteTargetInput,
  current?: ReadonlyMap<string, HostRecord>
) {
  function select(id: string, accountId?: string) {
    if (!current) return requireAuthorizedHost(executor, id, accountId)
    const record = current.get(id)
    if (!record || !executor.isHostAuthorized(id)) {
      return { ok: false, error: '主机或跳板授权已失效，请重新申请授权' } satisfies ToolFailure
    }
    return executor.resolveHostForExecution(record, accountId)
  }
  const host = select(hostId, input.accountId)
  if (isFailure(host)) return host
  if (input.addressId && !getHostAddresses(host).some(a => a.id === input.addressId)) {
    return { ok: false, error: '地址不存在：' + input.addressId } satisfies ToolFailure
  }
  if (input.jumpChainId && !getHostJumpChains(host).some(c => c.id === input.jumpChainId)) {
    return { ok: false, error: '跳板链不存在：' + input.jumpChainId } satisfies ToolFailure
  }
  const target = resolveHostConnectionTarget(host, input)
  const hops: HostRecord[] = []
  for (const id of target.jumpChain?.hopHostIds ?? []) {
    const hop = select(id)
    if (isFailure(hop)) return hop
    hops.push(hop)
  }
  const secret = executor.resolveSecretForUse(input.secretId, host.id)
  if (isFailure(secret)) return secret
  const override = secret.secretOverride
  const endpoint = buildTestHopFromHost(host, target)
  const jump = hops.map(hop => buildTestHopFromHost(hop))
  if (override) {
    const selected = [endpoint, ...jump].find(item => item.hostId === override.hostId)
    if (!selected || (override.username?.trim() && executor.hostAccountScope?.[override.hostId]?.length &&
        override.username.trim() !== selected.username)) {
      return { ok: false, error: '该密码凭据不适用于所选主机或账号' } satisfies ToolFailure
    }
  }
  const options = {
    ...(input.addressId ? { addressId: input.addressId } : {}),
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
    ...(input.direct !== undefined ? { direct: input.direct } : {}),
    ...(input.connectTimeoutMs !== undefined ? { connectTimeoutMs: input.connectTimeoutMs } : {}),
    allHosts: [host, ...hops],
    ...(override ? { secretOverride: override } : {})
  } satisfies SshSftpOptions
  const connection = {
    target: applySshSecretToHop(endpoint, host.id, override),
    hops: jump.map(hop => applySshSecretToHop(hop, hop.hostId, override))
  }
  return { host, options, connection }
}

export function resolveRemoteTarget(executor: AgentToolExecutor, hostId: string, input: RemoteTargetInput) {
  const binding = executor.hostTargets.binding(hostId)
  if (binding?.addressId && input.addressId && binding.addressId !== input.addressId) {
    return { ok: false, error: '地址与用户选择的主机地址不一致。' } satisfies ToolFailure
  }
  if (binding?.username) {
    const host = executor.getAuthorizedHost(hostId)
    const accounts = host && getHostAccounts(host).filter(a => a.username === binding.username)
    if (!accounts || accounts.length !== 1 || (input.accountId && input.accountId !== accounts[0]!.id)) {
      return { ok: false, error: '所选主机账号不存在、不唯一或与指定账号不一致。' } satisfies ToolFailure
    }
    input = { ...input, accountId: accounts[0]!.id }
  }
  if (binding?.addressId) input = { ...input, addressId: binding.addressId }
  const approved = remoteRoute(executor, hostId, input)
  if (isFailure(approved)) return approved
  return {
    ...approved,
    trace: executor.hostTrace(approved.host, approved.connection.target),
    validateBeforeExecute(): ToolFailure | undefined {
      const hosts = new Map(executor.listAllHosts().map(record => [record.id, record]))
      const current = remoteRoute(executor, hostId, input, hosts)
      if (isFailure(current)) return current
      if (!isDeepStrictEqual(approved.connection, current.connection)) {
        return { ok: false, error: '主机或跳板连接配置已变更，请重新确认' }
      }
    }
  }
}

function toToolError(error: unknown): ToolFailure {
  return {
    ok: false,
    error: errorMessage(error)
  }
}

export function resolveScopedLocalPath(
  executor: AgentToolExecutor,
  rawPath: string,
  options: ScopedLocalPathOptions = {}
): string | ToolFailure {
  try {
    return executor.resolveLocalPath(rawPath, options)
  } catch (error) {
    return toToolError(error)
  }
}

export function resolveLocalCwd(
  executor: AgentToolExecutor,
  raw?: string
): string | ToolFailure {
  try {
    return executor.resolveLocalWorkingDirectory(raw)
  } catch (error) {
    return toToolError(error)
  }
}

const MIN_FILE_CHARS = 500
const MAX_FILE_CHARS = 60_000

export const fileReadFields = {
  encoding: z.enum(['auto', 'utf8', 'base64']).optional(),
  maxBytes: z.number().int().min(1024).max(4 * 1024 * 1024).optional(),
  maxChars: z.number().int().min(MIN_FILE_CHARS).max(MAX_FILE_CHARS).optional()
}

export function fileReadCharLimit(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 12_000
  return Math.max(MIN_FILE_CHARS, Math.min(MAX_FILE_CHARS, value))
}

export const fileWriteEncoding = z.enum(['utf8', 'base64']).optional()

export function fileWriteBytes(input: { content: string; encoding?: 'utf8' | 'base64' }): number {
  return Buffer.byteLength(input.content, input.encoding === 'base64' ? 'base64' : 'utf8')
}
