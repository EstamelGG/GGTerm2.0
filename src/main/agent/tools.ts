import { randomUUID } from 'node:crypto'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { isMutatingBrowserEvalExpression } from '@shared/browser-eval-policy'
import { errorMessage } from '@shared/error-message'
import { applySshSecretToHop } from '@shared/ssh-errors'
import {
  buildFolderPath,
  buildTestHopFromHost,
  describeHostForAgent,
  getHostAccounts,
  getHostAddresses,
  getHostIdsWithJumpDependencies,
  getHostJumpChains,
  getHostNotesValidationError,
  getDefaultHostAddress,
  HOST_NOTES_MAX_LENGTH,
  LOCAL_EXECUTION_HOST_ID,
  normalizeAuthMethod,
  normalizeHostDefaultConnectionMode,
  normalizeHostNotes,
  resolveHostConnectionTarget
} from '@shared/host-utils'
import {
  createFolderRecord,
  createHostRecord,
  createProjectRecord,
  createThreadRecord,
  resolveThreadModelSelection
} from '@shared/records'
import { uniqueStrings } from '@shared/resource-scope'
import { getNextScheduledRunAt } from '@shared/scheduled-tasks'
import { normalizeTopologyDraft } from '@shared/topology'
import { isCartesianChartDraft, normalizeChartDraft } from '@shared/chart'
import {
  describePortForward,
  describePortForwardDirection,
  formatPortForwardEndpoint,
  normalizePortForwardInput
} from '@shared/port-forward'
import type {
  HostAccount,
  HostAddress,
  HostRecord,
  JumpChain,
  McpServerConfig,
  McpTransport,
  MessagePart,
  ProjectRecord,
  ResourceScope,
  ScheduledTask,
  ScheduledTaskSchedule,
  ScheduledTaskNotification,
  ThreadRecord
} from '@shared/types'
import type { CreateHostInput, LocalOpenRequestEvent, ShellLaunchKind } from '@shared/ipc'
import {
  createLocalDirectory,
  listLocalDirectory,
  openLocalPathExternal,
  readLocalFileForAgent,
  removeLocalPath,
  renameLocalPath,
  revealLocalPath,
  writeLocalFileContent
} from '../local/local-files'
import { removeSessionTempDir } from '../local/default-workspace'
import { canonicalLocalResourcePath } from '../local/local-access'
import {
  createManagedSkill,
  getEnabledSkills,
  installSkillFromRepository,
  normalizeSkillReferencesForStorage,
  readSkillContent,
  updateManagedSkill
} from '../plugins/skills'
import {
  testMcpServerConnection,
  validateMcpServerConfig
} from '../plugins/mcp-client-manager'
import type { UnifiedExecResult, UnifiedExecSessionSummary } from '../shell/types'
import type { SshSftpOptions } from '../ssh/ssh-manager'
import { SHELL_INPUT_MODES } from '../shell/shell-input'
import { prepareShellReview } from './shell-review'
import {
  truncateText,
  type AgentToolExecutor,
  type ToolFailure
} from './tool-runtime'

const MAX_AGENT_TEXT_CHARS = 12_000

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

const remoteTargetSchema = {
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
  secretId: z
    .string()
    .optional()
    .describe(
      'Opaque secret handle from request_secret. Use this for missing SSH passwords or secure session input; never pass plaintext passwords.'
    ),
  connectTimeoutMs: z
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .optional()
    .describe('Total connection budget in milliseconds, including retries (default 50000).')
}

const accountScopeSchema = z.record(z.string(), z.array(z.string()))

const scheduledTaskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.number().int().positive(), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('interval'), everyMinutes: z.number().positive(), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('daily'), time: z.string().regex(/^\d{1,2}:\d{2}$/), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('weekdays'), time: z.string().regex(/^\d{1,2}:\d{2}$/), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('weekly'), time: z.string().regex(/^\d{1,2}:\d{2}$/), weekdays: z.array(z.number().int().min(1).max(7)).min(1), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('monthly'), time: z.string().regex(/^\d{1,2}:\d{2}$/), dayOfMonth: z.number().int().min(1).max(31), timezone: z.string().min(1) })
])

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

function summarizeHost(host: HostRecord, allHosts: HostRecord[], authorized: boolean) {
  return {
    ...describeHostForAgent(host, allHosts),
    folderId: host.folderId,
    isPinned: host.isPinned,
    authorized
  }
}

function summarizeProject(project: ProjectRecord, threads: readonly ThreadRecord[]) {
  return {
    ...project,
    threadCount: threads.filter((thread) => thread.projectId === project.id).length
  }
}

function summarizeThread(thread: ThreadRecord) {
  return {
    id: thread.id,
    title: thread.title,
    projectId: thread.projectId,
    localDirs: thread.localDirs,
    localFiles: thread.localFiles,
    hostIds: thread.hostIds,
    ...(thread.hostAccountScope ? { hostAccountScope: thread.hostAccountScope } : {}),
    modelId: thread.modelId,
    reasoningEffort: thread.reasoningEffort,
    isPinned: thread.isPinned,
    isUnread: Boolean(thread.isUnread),
    isArchived: Boolean(thread.isArchived),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt
  }
}

function validateHostIds(
  executor: AgentToolExecutor,
  hostIds: readonly string[]
): ToolFailure | null {
  const known = new Set(executor.listAllHosts().map((host) => host.id))
  const missing = hostIds.filter((hostId) => !known.has(hostId))
  return missing.length > 0
    ? { ok: false, error: `主机不存在：${missing.join('、')}` }
    : null
}

function validateJumpChainHops(
  executor: AgentToolExecutor,
  chains: readonly JumpChain[],
  selfHostId?: string
): ToolFailure | null {
  const hostIds = Array.from(new Set(chains.flatMap((chain) => chain.hopHostIds)))
  const invalid = validateHostIds(executor, hostIds)
  if (invalid) return invalid
  if (selfHostId && hostIds.includes(selfHostId)) {
    return { ok: false, error: '跳板链不能把主机自身作为跳板节点' }
  }
  return null
}

function normalizeAccountScope(
  executor: AgentToolExecutor,
  hostIds: readonly string[],
  scope: Record<string, string[]> | undefined
): Record<string, string[]> | ToolFailure {
  if (!scope) return {}
  const hosts = new Map(executor.listAllHosts().map((host) => [host.id, host]))
  const selected = new Set(hostIds)
  const result: Record<string, string[]> = {}

  for (const [hostId, rawAccountIds] of Object.entries(scope)) {
    if (!selected.has(hostId)) continue
    const host = hosts.get(hostId)
    if (!host) continue
    const accountIds = uniqueStrings(rawAccountIds)
    const knownAccounts = new Set(getHostAccounts(host).map((account) => account.id))
    const invalid = accountIds.filter((accountId) => !knownAccounts.has(accountId))
    if (invalid.length > 0) {
      return {
        ok: false,
        error: `主机「${host.alias}」不存在账号：${invalid.join('、')}`
      }
    }
    if (accountIds.length > 0) {
      result[hostId] = accountIds
    }
  }
  return result
}

function summarizeUnifiedExecResult(result: UnifiedExecResult): string {
  const combined = result.output.trim() || result.stderr?.trim() || ''
  if (result.error) return truncateText(result.error, 800)
  if (result.state === 'running' || result.running) {
    const prefix = result.sessionId
      ? `仍在运行（sessionId: ${result.sessionId}，${result.durationMs}ms）`
      : `仍在运行（${result.durationMs}ms）`
    return combined ? truncateText(`${prefix}\n${combined}`, 800) : prefix
  }
  if (result.state === 'terminated') {
    return combined ? truncateText(`命令已终止\n${combined}`, 800) : '命令已终止'
  }
  if (result.state === 'exited' && result.succeeded === true) {
    return combined
      ? truncateText(combined, 800)
      : `执行完成（exit 0，${result.durationMs}ms）`
  }
  if (result.state === 'exited') {
    const prefix = `命令已结束（exit ${result.exitCode ?? 'unknown'}，${result.durationMs}ms）`
    return combined ? truncateText(`${prefix}\n${combined}`, 800) : prefix
  }
  return truncateText(
    result.stderr?.trim() ||
    result.output.trim() ||
    `命令执行失败（exit ${result.exitCode ?? 'unknown'}）`,
    800
  )
}

function redactSecretText(text: string, secret: string): string {
  if (!secret || !text || !text.includes(secret)) return text
  return text.split(secret).join('••••••')
}

function redactSecretFromExecResult(result: UnifiedExecResult, secret: string): UnifiedExecResult {
  return {
    ...result,
    output: redactSecretText(result.output, secret),
    ...(result.stderr !== undefined
      ? { stderr: redactSecretText(result.stderr, secret) }
      : {}),
    ...(result.error !== undefined ? { error: redactSecretText(result.error, secret) } : {})
  }
}

function toToolError(error: unknown): ToolFailure {
  return {
    ok: false,
    error: errorMessage(error)
  }
}

function resolveScopedLocalPath(
  executor: AgentToolExecutor,
  rawPath: string,
  options: {
    baseDir?: string
    kind?: 'any' | 'file' | 'directory'
    mustExist?: boolean
  } = {}
): string | ToolFailure {
  try {
    return executor.resolveLocalPath(rawPath, options)
  } catch (error) {
    return toToolError(error)
  }
}

function resolveLocalCwd(
  executor: AgentToolExecutor,
  raw?: string
): string | ToolFailure {
  try {
    return executor.resolveLocalWorkingDirectory(raw)
  } catch (error) {
    return toToolError(error)
  }
}

function validateAuthorizedHostIds(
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

function validateAuthorizedLocalDirs(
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

function validateAuthorizedLocalFiles(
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

function resolveValidatedScopeResources(
  executor: AgentToolExecutor,
  input: {
    localDirs?: readonly string[]
    localFiles?: readonly string[]
    hostIds?: readonly string[]
    hostAccountScope?: Record<string, string[]> | null
  },
  fallback: ResourceScope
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
  if (input.hostIds !== undefined) {
    const invalidAuthorizedHosts = validateAuthorizedHostIds(executor, hostIds)
    if (invalidAuthorizedHosts) return invalidAuthorizedHosts
  } else {
    const invalidHosts = validateHostIds(executor, hostIds)
    if (invalidHosts) return invalidHosts
  }

  const rawScope =
    input.hostAccountScope === null
      ? undefined
      : input.hostAccountScope !== undefined
        ? input.hostAccountScope
        : fallback.hostAccountScope
  let hostAccountScope: Record<string, string[]> | undefined
  if (rawScope) {
    const normalized = normalizeAccountScope(executor, hostIds, rawScope)
    if (isFailure(normalized)) return normalized
    hostAccountScope = Object.keys(normalized).length > 0 ? normalized : undefined
  }

  return { localDirs, localFiles, hostIds, hostAccountScope }
}

function previewInput(data: string): string {
  if (data === '\x03') return 'Ctrl+C'
  const trimmed = JSON.stringify(data).slice(1, -1)
  return trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed
}

function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

function requireAuthorizedHostRecord(
  executor: AgentToolExecutor,
  hostId: string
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
  return host
}

function requireAuthorizedHost(
  executor: AgentToolExecutor,
  hostId: string,
  accountId?: string
): HostRecord | ToolFailure {
  const host = requireAuthorizedHostRecord(executor, hostId)
  if (isFailure(host)) return host
  return executor.resolveHostForExecution(host, accountId)
}

function isFailure(value: unknown): value is ToolFailure {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'ok' in value &&
      (value as { ok: unknown }).ok === false &&
      'error' in value
  )
}

function requireOwnedExecSession(
  executor: AgentToolExecutor,
  sessionId: string
): UnifiedExecSessionSummary | ToolFailure {
  const remote = executor.deps.sshManager.getExecSession(sessionId)
  if (remote) {
    if (remote.ownerThreadId !== executor.deps.threadId) {
      return { ok: false, error: '该远程命令会话不属于当前会话，无法访问' }
    }
    return remote
  }

  const local = executor.deps.localShellManager.getExecSession(sessionId)
  if (local) {
    if (local.ownerThreadId !== executor.deps.threadId) {
      return { ok: false, error: '该本地命令会话不属于当前会话，无法访问' }
    }
    return local
  }

  return { ok: false, error: `未找到命令会话：${sessionId}` }
}

function remoteOptions(
  executor: AgentToolExecutor,
  host: HostRecord,
  input: {
    addressId?: string
    accountId?: string
    jumpChainId?: string
    direct?: boolean
    connectTimeoutMs?: number
    secretId?: string
  }
): SshSftpOptions | ToolFailure {
  const secret = executor.resolveSecretForUse(input.secretId, host.id)
  if (isFailure(secret)) return secret
  return {
    ...(input.addressId ? { addressId: input.addressId } : {}),
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
    ...(input.direct !== undefined ? { direct: input.direct } : {}),
    ...(input.connectTimeoutMs !== undefined
      ? { connectTimeoutMs: input.connectTimeoutMs }
      : {}),
    allHosts: executor.listHostsForExecution(),
    ...(secret.secretOverride ? { secretOverride: secret.secretOverride } : {})
  }
}

export interface CreateAgentToolsOptions {
  allowSubAgents?: boolean
  allowUserChoice?: boolean
}

function normalizeMcpStringMap(
  input?: Record<string, string>
): Record<string, string> | undefined {
  if (input === undefined) return undefined
  const result: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = rawKey.trim()
    if (!key) continue
    result[key] = String(rawValue ?? '')
  }
  return result
}

function normalizeMcpArgs(input?: string[]): string[] | undefined {
  if (input === undefined) return undefined
  return input.map((item) => item.trim()).filter(Boolean)
}

function redactMcpUrlForAgent(raw?: string): string | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (!url.search) return value
    for (const key of Array.from(url.searchParams.keys())) {
      url.searchParams.set(key, '***')
    }
    return url.toString()
  } catch {
    return value
  }
}

function summarizeMcpServerForAgent(config: McpServerConfig) {
  const headerNames = Object.keys(config.headers ?? {})
  const envNames = Object.keys(config.env ?? {})
  return {
    id: config.id,
    name: config.name,
    enabled: config.enabled,
    transport: config.transport,
    ...(config.transport === 'stdio'
      ? {
          command: config.command ?? '',
          args: [...(config.args ?? [])],
          envNames
        }
      : {
          url: redactMcpUrlForAgent(config.url) ?? '',
          headerNames
        })
  }
}

function describeMcpServerTarget(config: McpServerConfig): string {
  if (config.transport === 'stdio') {
    const commandLine = [config.command ?? '', ...(config.args ?? [])].join(' ').trim()
    return `stdio: ${truncateText(commandLine, 220)}`
  }
  return `${config.transport}: ${redactMcpUrlForAgent(config.url) ?? ''}`
}

const conciseSkillLine = (value: string) => value.replace(/\s+/g, ' ').trim()

function buildConciseSkillContent(input: {
  name: string
  purpose: string
  whenToUse: string[]
  steps: string[]
  guardrails?: string[]
}): string {
  const sections = [
    `# ${conciseSkillLine(input.name)}`,
    '',
    '## 目标',
    conciseSkillLine(input.purpose),
    '',
    '## 适用场景',
    ...input.whenToUse.map((item) => `- ${conciseSkillLine(item)}`),
    '',
    '## 执行步骤',
    ...input.steps.map((item, index) => `${index + 1}. ${conciseSkillLine(item)}`)
  ]
  const guardrails = (input.guardrails ?? [])
    .map(conciseSkillLine)
    .filter(Boolean)
  if (guardrails.length > 0) {
    sections.push('', '## 注意事项', ...guardrails.map((item) => `- ${item}`))
  }
  return sections.join('\n').trim()
}

export function createAgentTools(
  executor: AgentToolExecutor,
  options: CreateAgentToolsOptions = {}
): ToolSet {
  const { sshManager, localShellManager, browserController, subAgentManager } = executor.deps
  const allowUserChoice = options.allowUserChoice !== false

  const userChoiceTools: ToolSet = allowUserChoice
    ? {
        request_secret: tool({
          description:
            'Ask the user to enter a password in a secure password dialog. The value is submitted directly to the main process and is never returned to you, stored in conversation messages, database records, AI debug logs, or audit logs. The tool returns an opaque secretId handle; pass it as secretId to authorized remote tools (exec_command, test_host_connection, SFTP tools, create_port_forward), or to write_stdin to securely answer an interactive password prompt such as sudo in an existing command session. Never ask the user to type a password in chat and never put plaintext passwords in tool arguments.',
          inputSchema: z.object({
            title: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .optional()
              .describe('Short heading shown in the password dialog'),
            question: z
              .string()
              .trim()
              .min(1)
              .max(400)
              .describe('Explain why the password is needed and which account it is for'),
            hostId: z
              .string()
              .min(1)
              .optional()
              .describe(
                'Target or jump host ID this password is for. Required for remote SSH auth or remote command-session prompts; omit for local-machine prompts such as local sudo.'
              ),
            username: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .optional()
              .describe('SSH username this password belongs to'),
            purpose: z
              .enum(['ssh_password', 'generic'])
              .optional()
              .describe('Why the secret is needed; shown to the user only')
          }),
          execute: async (input, { toolCallId, abortSignal }) => {
            const gate = executor.deps.secretGate
            if (!gate) {
              return {
                ok: false,
                error: '当前执行环境不支持安全密码输入。'
              } satisfies ToolFailure
            }
            const host = input.hostId ? executor.getAuthorizedHost(input.hostId) : null
            if (input.hostId && !host) {
              return {
                ok: false,
                error: `主机不存在或未授权，无法请求其密码：${input.hostId}`
              } satisfies ToolFailure
            }
            const purpose = input.purpose ?? 'ssh_password'
            const title = input.title?.trim()
            const username = input.username?.trim()
            const question = input.question.trim()
            const part: MessagePart = {
              id: `part-secret-${randomUUID().slice(0, 8)}`,
              type: 'secret-request',
              toolCallId,
              ...(title ? { title } : {}),
              question,
              purpose,
              ...(host ? { hostId: host.id, hostAlias: host.alias } : {}),
              ...(username ? { username } : {}),
              status: 'pending',
              requestedAt: Date.now()
            }
            executor.deps.upsertPart(part)
            const outcome = await gate.waitForResponse(
              {
                threadId: executor.deps.threadId,
                messageId: executor.deps.messageId,
                toolCallId,
                ...(title ? { title } : {}),
                question,
                purpose,
                ...(host ? { hostId: host.id, hostAlias: host.alias } : {}),
                ...(username ? { username } : {})
              },
              abortSignal
            )
            if (outcome.outcome === 'provided') {
              executor.deps.upsertPart({
                ...part,
                status: 'provided',
                settledAt: Date.now()
              })
              return {
                ok: true,
                provided: true,
                secretId: outcome.secretId,
                expiresAt: outcome.expiresAt
              }
            }
            executor.deps.upsertPart({
              ...part,
              status: 'cancelled',
              settledAt: Date.now()
            })
            return {
              ok: false,
              error: '用户未提供密码，操作已取消。'
            } satisfies ToolFailure
          }
        }),
        ask_user_choice: tool({
          description:
            'Ask the user to choose from 2-8 concrete options and pause until they click one or enter a custom answer. Renders an interactive choice card in the conversation, with an optional free-input "Other" option enabled by default. Use this when a user decision is needed to continue, such as choosing a target host or scope; do not use it in place of approval cards for risky operations. The selected label or custom text is returned as the tool result.',
          inputSchema: z.object({
            title: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .optional()
              .describe('Short heading shown above the question'),
            question: z
              .string()
              .trim()
              .min(1)
              .max(400)
              .describe('Clear, concise question for the user'),
            options: z
              .array(
                z.object({
                  label: z.string().trim().min(1).max(80),
                  description: z.string().trim().min(1).max(240).optional(),
                  recommended: z.boolean().optional()
                })
              )
              .min(2)
              .max(8)
              .describe('Distinct choices presented as clickable options'),
            allowOther: z
              .boolean()
              .optional()
              .describe('Show a free-text "Other" option (defaults to true)'),
            otherLabel: z
              .string()
              .trim()
              .min(1)
              .max(40)
              .optional()
              .describe('Label for the free-text option, defaults to 其他')
          }),
          execute: async (input, { toolCallId, abortSignal }) => {
            const gate = executor.deps.userChoiceGate
            if (!gate) {
              return {
                ok: false,
                error: '当前执行环境不支持交互式选择。'
              } satisfies ToolFailure
            }
            const options = input.options.map((option, index) => ({
              id: `option-${index + 1}`,
              label: option.label.trim(),
              ...(option.description?.trim()
                ? { description: option.description.trim() }
                : {}),
              ...(option.recommended ? { recommended: true } : {})
            }))
            const allowOther = input.allowOther !== false
            const otherLabel =
              allowOther && input.otherLabel?.trim()
                ? input.otherLabel.trim()
                : undefined
            const part = {
              id: `part-choice-${randomUUID().slice(0, 8)}`,
              type: 'user-choice-request' as const,
              toolCallId,
              ...(input.title?.trim() ? { title: input.title.trim() } : {}),
              question: input.question.trim(),
              options,
              allowOther,
              ...(otherLabel ? { otherLabel } : {}),
              status: 'pending' as const
            }
            executor.deps.upsertPart(part)
            const outcome = await gate.waitForResponse(
              {
                threadId: executor.deps.threadId,
                messageId: executor.deps.messageId,
                toolCallId,
                question: part.question,
                options,
                allowOther
              },
              abortSignal
            )
            if (outcome.outcome === 'answered') {
              executor.deps.upsertPart({
                ...part,
                status: 'answered',
                answer: outcome.answer,
                isCustom: outcome.isCustom,
                answeredAt: Date.now(),
                ...(outcome.selectedOptionId
                  ? { selectedOptionId: outcome.selectedOptionId }
                  : {})
              })
              return {
                ok: true,
                answer: outcome.answer,
                isCustom: outcome.isCustom,
                ...(outcome.selectedOptionId
                  ? { selectedOptionId: outcome.selectedOptionId }
                  : {})
              }
            }
            executor.deps.upsertPart({
              ...part,
              status: 'cancelled'
            })
            return {
              ok: false,
              error: '用户未作选择，当前操作已取消。'
            } satisfies ToolFailure
          }
        })
      }
    : {}

  const hostTools: ToolSet = {
    list_hosts: tool({
      description:
        'List all configured hosts with lightweight identity and group info only: id, alias, folder, pin state, and whether each host is currently authorized for remote execution in this conversation. This tool intentionally omits addresses, accounts, jump chains, and notes to keep output small; call get_host_details with a hostId when you need that connection configuration for a specific host. Host aliases and group names are user-defined labels only, not evidence of host role or installed software. If a required host is not authorized, call request_resource_authorization before using it.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        const result = await executor.runGated({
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
            return {
              ok: true,
              hosts: allHosts.map((host) => {
                const allowedAccountIds = scope?.[host.id]
                return {
                  id: host.id,
                  alias: host.alias,
                  folderId: host.folderId,
                  folderPath: buildFolderPath(folderLookup, host.folderId, '未分组'),
                  isPinned: host.isPinned,
                  authorized: executor.isHostAuthorized(host.id),
                  ...(allowedAccountIds ? { allowedAccountIds } : {})
                }
              }),
              folders: folders.map((folder) => ({
                id: folder.id,
                name: folder.name,
                parentId: folder.parentId
              })),
              authorizedHostIds: allHosts
                .filter((host) => executor.isHostAuthorized(host.id))
                .map((host) => host.id)
            }
          },
          summarize: (value) => `共 ${value.hosts.length} 台主机`
        })
        return result
      }
    }),
    get_host_details: tool({
      description:
        'Get full connection configuration for a single host: addresses, accounts (without passwords or private keys), jump chains, notes, default connection mode, folder, pin state, and authorization status. Call list_hosts first to find the hostId, then fetch details only for the hosts you actually need to inspect so tool output stays small and avoids truncation.',
      inputSchema: z.object({
        hostId: z.string().min(1).describe('Host ID returned by list_hosts.')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const result = await executor.runGated({
          toolName: 'get_host_details',
          toolCallId,
          abortSignal,
          action: '读取主机连接与账号详情',
          reason: '按需查看指定主机的地址、账号、跳板与备注配置',
          category: 'readonly',
          hostAlias: '主机资产',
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
        return result
      }
    }),
    request_resource_authorization: tool({
      description:
        'Request user approval to access hosts, local directories, or local files that are not currently authorized. Opens an approval card. Temporary access lasts 15 minutes by default; set longTerm=true to request access for the lifetime of the conversation. Jump-chain prerequisite hosts are included automatically. Call this before using an unauthorized host or local path.',
      inputSchema: z.object({
        hostIds: z.array(z.string().min(1)).max(50).optional(),
        localDirs: z.array(z.string().min(1)).max(50).optional(),
        localFiles: z.array(z.string().min(1)).max(50).optional(),
        durationMinutes: z
          .number()
          .int()
          .min(1)
          .max(120)
          .optional()
          .describe('Temporary authorization duration in minutes (default 15).'),
        longTerm: z
          .boolean()
          .optional()
          .describe('Request long-term authorization until the conversation is deleted.'),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const allHosts = executor.listAllHosts()
        const hostsById = new Map(allHosts.map((host) => [host.id, host]))
        const targetHostIds = Array.from(
          new Set((input.hostIds ?? []).map((id) => id.trim()).filter(Boolean))
        )
        const missing = targetHostIds.filter((id) => !hostsById.has(id))
        if (missing.length > 0) {
          return { ok: false, error: `未找到主机：${missing.join('、')}` } satisfies ToolFailure
        }
        const targetHosts = targetHostIds.map((id) => hostsById.get(id)!)
        const effectiveHostIds = getHostIdsWithJumpDependencies(allHosts, targetHostIds)
        const jumpHostIds = effectiveHostIds.filter((id) => !targetHostIds.includes(id))

        const baseDir = executor.defaultLocalDir
        const localDirs: string[] = []
        const localFiles: string[] = []
        const invalidDirs: string[] = []
        const invalidFiles: string[] = []
        for (const raw of input.localDirs ?? []) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          const canonical = canonicalLocalResourcePath(trimmed, 'directory', baseDir)
          if (!canonical) invalidDirs.push(trimmed)
          else if (!localDirs.includes(canonical)) localDirs.push(canonical)
        }
        for (const raw of input.localFiles ?? []) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          const canonical = canonicalLocalResourcePath(trimmed, 'file', baseDir)
          if (!canonical) invalidFiles.push(trimmed)
          else if (!localFiles.includes(canonical)) localFiles.push(canonical)
        }
        if (invalidDirs.length > 0) {
          return {
            ok: false,
            error: `目录不存在或不是目录：${invalidDirs.join('、')}`
          } satisfies ToolFailure
        }
        if (invalidFiles.length > 0) {
          return {
            ok: false,
            error: `文件不存在或不是文件：${invalidFiles.join('、')}`
          } satisfies ToolFailure
        }
        if (targetHostIds.length === 0 && localDirs.length === 0 && localFiles.length === 0) {
          return {
            ok: false,
            error: '请至少指定一项主机、目录或文件'
          } satisfies ToolFailure
        }

        const longTerm = input.longTerm === true
        const pendingHostIds = effectiveHostIds.filter((id) =>
          longTerm ? !executor.isHostLongTermAuthorized(id) : !executor.isHostAuthorized(id)
        )
        const pendingLocalDirs = localDirs.filter((dir) =>
          longTerm
            ? !executor.isLocalPathLongTermAuthorized(dir, 'directory')
            : !executor.isLocalPathAuthorized(dir, 'directory')
        )
        const pendingLocalFiles = localFiles.filter((file) =>
          longTerm
            ? !executor.isLocalPathLongTermAuthorized(file, 'file')
            : !executor.isLocalPathAuthorized(file, 'file')
        )
        if (
          pendingHostIds.length === 0 &&
          pendingLocalDirs.length === 0 &&
          pendingLocalFiles.length === 0
        ) {
          return {
            ok: true,
            alreadyAuthorized: true,
            hostIds: effectiveHostIds,
            targetHostIds,
            jumpHostIds,
            localDirs,
            localFiles,
            longTerm
          }
        }
        const durationMinutes = input.durationMinutes ?? 15
        const requestedParts: string[] = []
        if (targetHosts.length > 0) {
          requestedParts.push(
            `主机 ${targetHosts
              .map((host) => {
                const addr = getDefaultHostAddress(host)
                return `${host.alias} (${addr.hostname}:${addr.port})`
              })
              .join('、')}`
          )
        }
        if (localDirs.length > 0) requestedParts.push(`目录 ${localDirs.join('、')}`)
        if (localFiles.length > 0) requestedParts.push(`文件 ${localFiles.join('、')}`)
        const jumpLabel = jumpHostIds.map((id) => hostsById.get(id)?.alias ?? id).join(' → ')
        const modeLabel = longTerm ? '长期授权' : `临时授权（${durationMinutes} 分钟）`
        const action = `申请${modeLabel}：${requestedParts.join('；')}${
          jumpLabel ? `（自动包含跳板：${jumpLabel}）` : ''
        }`
        const hasLocalResources = localDirs.length > 0 || localFiles.length > 0
        const hostAlias =
          targetHosts.length > 0
            ? targetHosts.length === 1 && !hasLocalResources
              ? targetHosts[0]!.alias
              : `${targetHosts[0]!.alias} 等资源`
            : '本机资源'
        return executor.runGated({
          toolName: 'request_resource_authorization',
          toolCallId,
          abortSignal,
          action,
          reason: input.reason,
          category: 'mutation',
          forceApproval: true,
          hostId: targetHosts[0]?.id ?? '',
          hostAlias,
          execute: async () => {
            let expiresAt: number | undefined
            if (longTerm) {
              executor.grantLongTermResources({
                hostIds: pendingHostIds,
                localDirs: pendingLocalDirs,
                localFiles: pendingLocalFiles
              })
            } else {
              expiresAt = executor.grantTemporaryResources(
                {
                  hostIds: pendingHostIds,
                  localDirs: pendingLocalDirs,
                  localFiles: pendingLocalFiles
                },
                durationMinutes * 60_000
              )
            }
            executor.notifyDataChanged('threads')
            return {
              ok: true,
              hostIds: effectiveHostIds,
              targetHostIds,
              jumpHostIds,
              localDirs,
              localFiles,
              longTerm,
              ...(longTerm ? {} : { durationMinutes, expiresAt })
            }
          },
          summarize: (value) => {
            if (!value.ok) return '资源授权失败'
            const parts: string[] = []
            if ('hostIds' in value && value.hostIds.length > 0) {
              parts.push(`${value.hostIds.length} 台主机`)
            }
            if ('localDirs' in value && value.localDirs.length > 0) {
              parts.push(`${value.localDirs.length} 个目录`)
            }
            if ('localFiles' in value && value.localFiles.length > 0) {
              parts.push(`${value.localFiles.length} 个文件`)
            }
            return `已授权 ${parts.join('、')}，${longTerm ? '长期有效' : `有效期 ${durationMinutes} 分钟`}`
          }
        })
      }
    }),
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
        authMethod: z.enum(['key', 'password']).optional(),
        accounts: z.array(hostAccountSchema).optional(),
        addresses: z.array(hostAddressSchema).optional(),
        jumpChains: z.array(jumpChainSchema).optional(),
        defaultConnectionMode: z
          .enum(['direct', 'jump'])
          .optional()
          .describe('Default connection mode. Use direct to bypass jump chains.'),
        reason: z.string().min(1).describe('Why this host is being created')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const port = input.port ?? 22
        const username = input.username?.trim() || 'root'
        const authMethod = input.authMethod ?? 'password'
        const folderId = input.folderId ?? null
        const notes = normalizeHostNotes(input.notes)
        const notesError = getHostNotesValidationError(notes)
        if (notesError) return { ok: false, error: notesError } satisfies ToolFailure
        const action = `创建主机「${input.alias.trim()}」(${input.hostname.trim()}:${port})`
        return executor.runGated({
          toolName: 'create_host',
          toolCallId,
          abortSignal,
          action,
          reason: input.reason,
          category: 'mutation',
          hostAlias: input.alias.trim() || '主机资产',
          execute: async () => {
            if (folderId && !executor.deps.db.listFolders().some((folder) => folder.id === folderId)) {
              return { ok: false, error: `目录不存在：${folderId}` }
            }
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
            const invalidChain = jumpChains.find(
              (chain) => !addresses.some((address) => address.id === chain.addressId)
            )
            if (invalidChain) {
              return {
                ok: false,
                error: `跳板链「${invalidChain.name}」引用了不存在的 addressId：${invalidChain.addressId}`
              }
            }
            const invalidHops = validateJumpChainHops(executor, jumpChains)
            if (invalidHops) return invalidHops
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
            const created = executor.deps.db.insertHost(host)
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
        authMethod: z.enum(['key', 'password']).optional(),
        accounts: z.array(hostAccountSchema).optional(),
        addresses: z.array(hostAddressSchema).optional(),
        jumpChains: z.array(jumpChainSchema).optional(),
        defaultConnectionMode: z
          .enum(['direct', 'jump'])
          .optional()
          .describe('Default connection mode. Use direct to bypass jump chains.'),
        reason: z.string().min(1).describe('Why this host is being updated')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.getHostAny(input.hostId)
        if (!existing) {
          return { ok: false, error: `未找到主机 ${input.hostId}` } satisfies ToolFailure
        }
        if (input.notes !== undefined) {
          const notesError = getHostNotesValidationError(input.notes)
          if (notesError) return { ok: false, error: notesError } satisfies ToolFailure
        }
        const nextAlias = input.alias?.trim() || existing.alias
        const action = `编辑主机「${nextAlias}」配置`
        return executor.runGated({
          toolName: 'update_host',
          toolCallId,
          abortSignal,
          action,
          reason: input.reason,
          category: 'mutation',
          hostId: existing.id,
          hostAlias: existing.alias,
          execute: async () => {
            if (
              input.folderId &&
              !executor.deps.db.listFolders().some((folder) => folder.id === input.folderId)
            ) {
              return { ok: false, error: `目录不存在：${input.folderId}` }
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
              const invalidChain = nextChains.find(
                (chain) => !nextAddresses.some((address) => address.id === chain.addressId)
              )
              if (invalidChain) {
                return {
                  ok: false,
                  error: `跳板链「${invalidChain.name}」引用了不存在的 addressId：${invalidChain.addressId}`
                }
              }
              const invalidHops = validateJumpChainHops(executor, nextChains, existing.id)
              if (invalidHops) return invalidHops
            }
            const updated = executor.deps.db.updateHost(existing.id, patch)
            if (!updated) return { ok: false, error: `更新主机失败：${existing.id}` }
            executor.notifyDataChanged('hosts')
            return {
              ok: true,
              host: summarizeHost(
                updated,
                executor.listAllHosts(),
                executor.isHostAuthorized(updated.id)
              )
            }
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
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.getHostAny(input.hostId)
        if (!existing) {
          return { ok: false, error: `未找到主机 ${input.hostId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_host',
          toolCallId,
          abortSignal,
          action: `删除主机「${existing.alias}」`,
          reason: input.reason,
          category: 'mutation',
          hostId: existing.id,
          hostAlias: existing.alias,
          execute: async () => {
            const deleted = executor.deps.db.deleteHost(existing.id)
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
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.getHostAny(input.hostId)
        if (!existing) {
          return { ok: false, error: `未找到主机 ${input.hostId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'move_host_folder',
          toolCallId,
          abortSignal,
          action: `移动主机「${existing.alias}」到目录 ${input.folderId ?? '根目录'}`,
          reason: input.reason,
          category: 'mutation',
          hostId: existing.id,
          hostAlias: existing.alias,
          execute: async () => {
            if (
              input.folderId &&
              !executor.deps.db.listFolders().some((folder) => folder.id === input.folderId)
            ) {
              return { ok: false, error: `目录不存在：${input.folderId}` }
            }
            const updated = executor.deps.db.moveHostFolder(existing.id, input.folderId)
            if (!updated) return { ok: false, error: `移动主机失败：${existing.id}` }
            executor.notifyDataChanged('hosts')
            return {
              ok: true,
              host: summarizeHost(updated, executor.listAllHosts(), executor.isHostAuthorized(updated.id))
            }
          },
          summarize: (value) => (value.ok ? '主机已移动' : '移动主机失败')
        })
      }
    }),
    toggle_host_pin: tool({
      description: 'Pin or unpin a host in the local workspace. This only organizes workspace assets and does not require the host to be authorized for execution.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.getHostAny(input.hostId)
        if (!existing) {
          return { ok: false, error: `未找到主机 ${input.hostId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'toggle_host_pin',
          toolCallId,
          abortSignal,
          action: `${existing.isPinned ? '取消置顶' : '置顶'}主机「${existing.alias}」`,
          reason: input.reason,
          category: 'mutation',
          hostId: existing.id,
          hostAlias: existing.alias,
          execute: async () => {
            const updated = executor.deps.db.toggleHostPin(existing.id)
            if (!updated) return { ok: false, error: `更新主机置顶状态失败：${existing.id}` }
            executor.notifyDataChanged('hosts')
            return {
              ok: true,
              host: summarizeHost(
                updated,
                executor.listAllHosts(),
                executor.isHostAuthorized(updated.id)
              )
            }
          },
          summarize: (value) =>
            value.ok && 'host' in value
              ? `${value.host.isPinned ? '已置顶' : '已取消置顶'} ${value.host.alias}`
              : '更新主机置顶状态失败'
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
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const secret = executor.resolveSecretForUse(input.secretId, host.id)
        if (isFailure(secret)) return secret
        return executor.runGated({
          toolName: 'test_host_connection',
          toolCallId,
          abortSignal,
          action: `测试主机「${host.alias}」连接`,
          reason: input.reason,
          category: 'readonly',
          hostId: host.id,
          hostAlias: host.alias,
          audit: false,
          execute: async () => {
            if (
              input.addressId &&
              !getHostAddresses(host).some((address) => address.id === input.addressId)
            ) {
              return { ok: false, error: `地址不存在：${input.addressId}` }
            }
            if (
              input.accountId &&
              !getHostAccounts(host).some((account) => account.id === input.accountId)
            ) {
              return { ok: false, error: `账号不存在：${input.accountId}` }
            }
            if (
              input.jumpChainId &&
              !getHostJumpChains(host).some((chain) => chain.id === input.jumpChainId)
            ) {
              return { ok: false, error: `跳板链不存在：${input.jumpChainId}` }
            }
            const target = resolveHostConnectionTarget(host, {
              addressId: input.addressId,
              accountId: input.accountId,
              jumpChainId: input.jumpChainId,
              direct: input.direct
            })
            const allHosts = executor.listHostsForExecution()
            const hostById = new Map(allHosts.map((item) => [item.id, item]))
            const hopHostIds = target.jumpChain?.hopHostIds ?? []
            const missingHopIds = hopHostIds.filter((hostId) => !hostById.has(hostId))
            if (missingHopIds.length > 0) {
              return {
                ok: false,
                error: `跳板链所需的跳板主机不存在：${missingHopIds.join('、')}`
              }
            }
            const hops = hopHostIds.map((hostId) =>
              applySshSecretToHop(
                buildTestHopFromHost(hostById.get(hostId)!),
                hostId,
                secret.secretOverride
              )
            )
            return sshManager.testConnection({
              target: applySshSecretToHop(
                buildTestHopFromHost(host, {
                  address: target.address,
                  account: target.account
                }),
                host.id,
                secret.secretOverride
              ),
              hops,
              timeoutMs: input.connectTimeoutMs ?? input.timeoutMs
            })
          },
          summarize: (value) =>
            'summary' in value
              ? value.summary
              : 'error' in value
                ? value.error
                : '主机连接测试失败'
        })
      }
    }),
    list_folders: tool({
      description: 'List all host folders.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_folders',
          toolCallId,
          abortSignal,
          action: '读取主机目录列表',
          reason: '检查目录结构',
          category: 'readonly',
          hostAlias: '主机资产',
          audit: false,
          execute: async () => ({
            ok: true,
            folders: executor.deps.db.listFolders()
          }),
          summarize: (value) => `共 ${value.folders.length} 个目录`
        })
      }
    }),
    create_folder: tool({
      description: 'Create a host folder, optionally nested under another folder.',
      inputSchema: z.object({
        name: z.string().min(1),
        parentId: z.string().nullable().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'create_folder',
          toolCallId,
          abortSignal,
          action: `创建目录「${input.name.trim()}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '主机资产',
          execute: async () => {
            const parentId = input.parentId ?? null
            if (
              parentId &&
              !executor.deps.db.listFolders().some((folder) => folder.id === parentId)
            ) {
              return { ok: false, error: `父目录不存在：${parentId}` }
            }
            const folder = executor.deps.db.insertFolder(
              createFolderRecord(`folder-${randomUUID().slice(0, 8)}`, { name: input.name, parentId })
            )
            executor.notifyDataChanged('folders')
            return { ok: true, folder }
          },
          summarize: (value) =>
            value.ok && 'folder' in value ? `已创建目录 ${value.folder.name}` : '创建目录失败'
        })
      }
    }),
    update_folder: tool({
      description: 'Rename a host folder or change its parent folder.',
      inputSchema: z.object({
        folderId: z.string().min(1),
        name: z.string().min(1).optional(),
        parentId: z.string().nullable().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listFolders()
          .find((folder) => folder.id === input.folderId)
        if (!existing) {
          return { ok: false, error: `目录不存在：${input.folderId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'update_folder',
          toolCallId,
          abortSignal,
          action: `编辑目录「${existing.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '主机资产',
          execute: async () => {
            if (input.parentId === input.folderId) {
              return { ok: false, error: '目录不能作为自己的父目录' }
            }
            if (
              input.parentId &&
              !executor.deps.db.listFolders().some((folder) => folder.id === input.parentId)
            ) {
              return { ok: false, error: `父目录不存在：${input.parentId}` }
            }
            const updated = executor.deps.db.updateFolder(existing.id, {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.parentId !== undefined ? { parentId: input.parentId } : {})
            })
            if (!updated) return { ok: false, error: `更新目录失败：${existing.id}` }
            executor.notifyDataChanged('folders')
            return { ok: true, folder: updated }
          },
          summarize: (value) => (value.ok ? '目录已更新' : '更新目录失败')
        })
      }
    }),
    delete_folder: tool({
      description: 'Delete a host folder. Hosts inside are moved to the root; child folders are deleted.',
      inputSchema: z.object({
        folderId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listFolders()
          .find((folder) => folder.id === input.folderId)
        if (!existing) {
          return { ok: false, error: `目录不存在：${input.folderId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_folder',
          toolCallId,
          abortSignal,
          action: `删除目录「${existing.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '主机资产',
          execute: async () => {
            const deleted = executor.deps.db.deleteFolder(existing.id)
            if (deleted) executor.notifyDataChanged('folders')
            return deleted
              ? { ok: true, folderId: existing.id }
              : { ok: false, error: `删除目录失败：${existing.id}` }
          },
          summarize: (value) => (value.ok ? '目录已删除' : '删除目录失败')
        })
      }
    })
  }

  const scheduledTaskTools: ToolSet = {
    list_scheduled_tasks: tool({
      description: 'List the user\'s scheduled Agent tasks, including their recurrence, enabled state, next run, scope, model, and latest run status.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'list_scheduled_tasks',
        toolCallId,
        abortSignal,
        action: '读取计划任务列表',
        reason: '查看已配置的定时 Agent 任务',
        category: 'readonly',
        hostAlias: '计划任务',
        audit: false,
        execute: async () => ({
          ok: true,
          tasks: executor.deps.db.getSettings().scheduledTasks.map((task) => ({
            id: task.id,
            name: task.name,
            prompt: task.prompt,
            enabled: task.enabled,
            schedule: task.schedule,
            projectId: task.projectId,
            hostIds: task.hostIds,
            modelId: task.modelId,
            reasoningEffort: task.reasoningEffort,
            nextRunAt: task.nextRunAt,
            lastRunAt: task.lastRunAt,
            lastRunStatus: task.lastRunStatus,
            lastRunError: task.lastRunError
          }))
        }),
        summarize: (value) => `共 ${value.tasks.length} 个计划任务`
      })
    }),
    create_scheduled_task: tool({
      description: 'Create a recurring or one-time Agent task. Use this after the user clearly asks to schedule repeated work. The task is saved locally and will create a conversation when it runs. Always explain the exact schedule and scope in the user-facing response.',
      inputSchema: z.object({
        name: z.string().trim().min(1),
        prompt: z.string().trim().min(1),
        schedule: scheduledTaskScheduleSchema,
        projectId: z.string().nullable().optional(),
        hostIds: z.array(z.string()).optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        approvalPolicy: z.enum(['readonly-auto', 'confirm-all', 'full-auto']).optional(),
        runOnThisComputer: z.boolean().optional(),
        newThreadEachRun: z.boolean().optional(),
        notification: z.enum(['important', 'always', 'never']).optional(),
        reason: z.string().trim().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'create_scheduled_task',
        toolCallId,
        abortSignal,
        action: `创建计划任务「${input.name}」`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '计划任务',
        execute: async () => {
          const settings = executor.deps.db.getSettings()
          const projectId = input.projectId ?? null
          if (projectId && !executor.deps.db.listProjects().some((project) => project.id === projectId)) {
            return { ok: false, error: `项目不存在：${projectId}` }
          }
          const hostIds = uniqueStrings(input.hostIds ?? [])
          const invalidHosts = validateAuthorizedHostIds(executor, hostIds)
          if (invalidHosts) return invalidHosts
          const localDirs = uniqueStrings(input.localDirs ?? [])
          const localFiles = uniqueStrings(input.localFiles ?? [])
          const invalidDirs = validateAuthorizedLocalDirs(executor, localDirs)
          if (invalidDirs) return invalidDirs
          const invalidFiles = validateAuthorizedLocalFiles(executor, localFiles)
          if (invalidFiles) return invalidFiles
          const now = Date.now()
          const schedule = input.schedule as ScheduledTaskSchedule
          const task: ScheduledTask = {
            id: `scheduled-${randomUUID().slice(0, 8)}`,
            name: input.name.trim(),
            prompt: input.prompt.trim(),
            enabled: true,
            schedule,
            projectId,
            hostIds,
            localDirs,
            localFiles,
            approvalPolicy: input.approvalPolicy ?? settings.defaultApprovalPolicy,
            modelId: input.modelId?.trim() || settings.selectedModelId,
            reasoningEffort: input.reasoningEffort?.trim() || settings.reasoningEffort,
            runOnThisComputer: input.runOnThisComputer ?? true,
            newThreadEachRun: input.newThreadEachRun ?? true,
            notification: (input.notification ?? 'important') as ScheduledTaskNotification,
            createdAt: now,
            updatedAt: now,
            nextRunAt: getNextScheduledRunAt(schedule, now),
            lastRunAt: null,
            lastRunThreadId: null,
            lastRunStatus: 'idle'
          }
          executor.deps.db.saveSettings({ scheduledTasks: [task, ...settings.scheduledTasks] })
          executor.notifyDataChanged('all')
          return { ok: true, task }
        },
        summarize: (value) => value.ok && 'task' in value ? `已创建计划任务 ${value.task.name}` : '创建计划任务失败'
      })
    }),
    update_scheduled_task: tool({
      description: 'Update, pause, or resume an existing scheduled Agent task. Omitted fields keep their current values.',
      inputSchema: z.object({
        taskId: z.string().min(1),
        name: z.string().trim().min(1).optional(),
        prompt: z.string().trim().min(1).optional(),
        enabled: z.boolean().optional(),
        schedule: scheduledTaskScheduleSchema.optional(),
        projectId: z.string().nullable().optional(),
        hostIds: z.array(z.string()).optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        runOnThisComputer: z.boolean().optional(),
        newThreadEachRun: z.boolean().optional(),
        notification: z.enum(['important', 'always', 'never']).optional(),
        reason: z.string().trim().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'update_scheduled_task',
        toolCallId,
        abortSignal,
        action: `更新计划任务 ${input.taskId}`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '计划任务',
        execute: async () => {
          const settings = executor.deps.db.getSettings()
          const current = settings.scheduledTasks.find((task) => task.id === input.taskId)
          if (!current) return { ok: false, error: `计划任务不存在：${input.taskId}` }
          const schedule = input.schedule ?? current.schedule
          const enabled = input.enabled ?? current.enabled
          const projectId = input.projectId !== undefined ? input.projectId : current.projectId
          if (projectId && !executor.deps.db.listProjects().some((project) => project.id === projectId)) {
            return { ok: false, error: `项目不存在：${projectId}` }
          }
          const hostIds = input.hostIds !== undefined ? uniqueStrings(input.hostIds) : current.hostIds
          const invalidHosts = validateAuthorizedHostIds(executor, hostIds)
          if (invalidHosts) return invalidHosts
          const localDirs = input.localDirs !== undefined ? uniqueStrings(input.localDirs) : current.localDirs
          const localFiles = input.localFiles !== undefined ? uniqueStrings(input.localFiles) : current.localFiles
          const invalidDirs = validateAuthorizedLocalDirs(executor, localDirs)
          if (invalidDirs) return invalidDirs
          const invalidFiles = validateAuthorizedLocalFiles(executor, localFiles)
          if (invalidFiles) return invalidFiles
          const updated: ScheduledTask = {
            ...current,
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt.trim() } : {}),
            projectId,
            hostIds,
            localDirs,
            localFiles,
            ...(input.modelId !== undefined ? { modelId: input.modelId.trim() } : {}),
            ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort.trim() } : {}),
            ...(input.runOnThisComputer !== undefined ? { runOnThisComputer: input.runOnThisComputer } : {}),
            ...(input.newThreadEachRun !== undefined ? { newThreadEachRun: input.newThreadEachRun } : {}),
            ...(input.notification !== undefined ? { notification: input.notification as ScheduledTaskNotification } : {}),
            schedule,
            enabled,
            nextRunAt: enabled ? getNextScheduledRunAt(schedule) : null,
            updatedAt: Date.now()
          }
          executor.deps.db.saveSettings({ scheduledTasks: settings.scheduledTasks.map((task) => task.id === current.id ? updated : task) })
          executor.notifyDataChanged('all')
          return { ok: true, task: updated }
        },
        summarize: (value) => value.ok && 'task' in value ? `已更新计划任务 ${value.task.name}` : '更新计划任务失败'
      })
    }),
    delete_scheduled_task: tool({
      description: 'Delete an existing scheduled Agent task after the user asks to remove it.',
      inputSchema: z.object({ taskId: z.string().min(1), reason: z.string().trim().min(1) }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'delete_scheduled_task',
        toolCallId,
        abortSignal,
        action: `删除计划任务 ${input.taskId}`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '计划任务',
        execute: async () => {
          const settings = executor.deps.db.getSettings()
          const exists = settings.scheduledTasks.some((task) => task.id === input.taskId)
          if (!exists) return { ok: false, error: `计划任务不存在：${input.taskId}` }
          executor.deps.db.saveSettings({ scheduledTasks: settings.scheduledTasks.filter((task) => task.id !== input.taskId) })
          executor.notifyDataChanged('all')
          return { ok: true, taskId: input.taskId }
        },
        summarize: (value) => value.ok ? '计划任务已删除' : '删除计划任务失败'
      })
    })
  }

  const projectTools: ToolSet = {
    list_projects: tool({
      description:
        'List workspace projects with their local directories, selected hosts, host account scope, pin/archive state, and thread counts.',
      inputSchema: z.object({
        includeArchived: z.boolean().optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_projects',
          toolCallId,
          abortSignal,
          action: '读取项目列表',
          reason: '检查工作区项目及其上下文配置',
          category: 'readonly',
          hostAlias: '工作区',
          audit: false,
          execute: async () => {
            const threads = executor.deps.db.listThreads()
            const projects = executor.deps.db
              .listProjects()
              .filter((project) => input.includeArchived || !project.isArchived)
              .map((project) => summarizeProject(project, threads))
            return { ok: true, projects }
          },
          summarize: (value) => `共 ${value.projects.length} 个项目`
        })
      }
    }),
    create_project: tool({
      description:
        'Create a workspace project with optional local directories/files, authorized hosts, and a per-host account scope. Only resources already authorized in this session may be attached.',
      inputSchema: z.object({
        name: z.string().min(1),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        hostIds: z.array(z.string()).optional(),
        hostAccountScope: accountScopeSchema.optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const name = input.name.trim()
        if (!name) {
          return { ok: false, error: '项目名称不能为空' } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'create_project',
          toolCallId,
          abortSignal,
          action: `创建项目「${name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const localDirs = uniqueStrings(input.localDirs ?? [])
            const localFiles = uniqueStrings(input.localFiles ?? [])
            const hostIds = uniqueStrings(input.hostIds ?? [])
            const invalidDirs = validateAuthorizedLocalDirs(executor, localDirs)
            if (invalidDirs) return invalidDirs
            const invalidFiles = validateAuthorizedLocalFiles(executor, localFiles)
            if (invalidFiles) return invalidFiles
            const invalidHosts = validateAuthorizedHostIds(executor, hostIds)
            if (invalidHosts) return invalidHosts
            const normalizedScope = normalizeAccountScope(
              executor,
              hostIds,
              input.hostAccountScope
            )
            if (isFailure(normalizedScope)) return normalizedScope
            const scope = Object.keys(normalizedScope).length > 0 ? normalizedScope : undefined
            const project = createProjectRecord(`proj-${randomUUID().slice(0, 8)}`, {
              name, localDirs, localFiles, hostIds, hostAccountScope: scope
            })
            project.isArchived = false
            const created = executor.deps.db.insertProject(project)
            executor.notifyDataChanged('projects')
            return {
              ok: true,
              project: summarizeProject(created, executor.deps.db.listThreads())
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `已创建项目 ${value.project.name}`
              : '创建项目失败'
        })
      }
    }),
    update_project: tool({
      description:
        'Update a workspace project. Only provided fields change; set hostAccountScope to null or {} to clear the account restriction.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        name: z.string().min(1).optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        hostIds: z.array(z.string()).optional(),
        hostAccountScope: accountScopeSchema.nullable().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listProjects()
          .find((project) => project.id === input.projectId)
        if (!existing) {
          return { ok: false, error: `项目不存在：${input.projectId}` } satisfies ToolFailure
        }
        const nextName = input.name?.trim() || existing.name
        return executor.runGated({
          toolName: 'update_project',
          toolCallId,
          abortSignal,
          action: `编辑项目「${nextName}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const name = input.name !== undefined ? input.name.trim() : existing.name
            if (!name) return { ok: false, error: '项目名称不能为空' }
            const resources = resolveValidatedScopeResources(executor, input, existing)
            if (isFailure(resources)) return resources

            const updated = executor.deps.db.updateProject(existing.id, {
              name,
              localDirs: resources.localDirs,
              localFiles: resources.localFiles,
              hostIds: resources.hostIds,
              hostAccountScope: resources.hostAccountScope ?? {}
            })
            if (!updated) return { ok: false, error: `更新项目失败：${existing.id}` }
            executor.notifyDataChanged('projects')
            return {
              ok: true,
              project: summarizeProject(updated, executor.deps.db.listThreads())
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `已更新项目 ${value.project.name}`
              : '更新项目失败'
        })
      }
    }),
    delete_project: tool({
      description:
        'Delete an empty workspace project. Projects that still contain threads cannot be deleted; move or delete those threads first.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listProjects()
          .find((project) => project.id === input.projectId)
        if (!existing) {
          return { ok: false, error: `项目不存在：${input.projectId}` } satisfies ToolFailure
        }
        const threadCount = executor.deps.db
          .listThreads()
          .filter((thread) => thread.projectId === existing.id).length
        if (threadCount > 0) {
          return {
            ok: false,
            error: `项目「${existing.name}」仍有 ${threadCount} 个会话，无法删除；请先移动或删除这些会话`
          } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_project',
          toolCallId,
          abortSignal,
          action: `删除项目「${existing.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const result = executor.deps.db.deleteProject(existing.id)
            if (result.deleted) {
              executor.notifyDataChanged('all')
              return { ok: true, projectId: existing.id, name: existing.name }
            }
            return {
              ok: false,
              error:
                result.reason === 'not-empty'
                  ? `项目「${existing.name}」仍有会话，无法删除`
                  : `删除项目失败：${existing.id}`
            }
          },
          summarize: (value) =>
            value.ok && 'name' in value ? `已删除项目 ${value.name}` : '删除项目失败'
        })
      }
    }),
    toggle_project_pin: tool({
      description: 'Pin or unpin a workspace project.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listProjects()
          .find((project) => project.id === input.projectId)
        if (!existing) {
          return { ok: false, error: `项目不存在：${input.projectId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'toggle_project_pin',
          toolCallId,
          abortSignal,
          action: `${existing.isPinned ? '取消置顶' : '置顶'}项目「${existing.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const updated = executor.deps.db.toggleProjectPin(existing.id)
            if (!updated) return { ok: false, error: `更新项目置顶状态失败：${existing.id}` }
            executor.notifyDataChanged('projects')
            return {
              ok: true,
              project: summarizeProject(updated, executor.deps.db.listThreads())
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `${value.project.isPinned ? '已置顶' : '已取消置顶'} ${value.project.name}`
              : '更新项目置顶状态失败'
        })
      }
    }),
    set_project_archived: tool({
      description:
        'Archive or unarchive a workspace project. Archiving also archives its threads; unarchiving restores only the project.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        archived: z.boolean(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listProjects()
          .find((project) => project.id === input.projectId)
        if (!existing) {
          return { ok: false, error: `项目不存在：${input.projectId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'set_project_archived',
          toolCallId,
          abortSignal,
          action: `${input.archived ? '归档' : '取消归档'}项目「${existing.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const result = executor.deps.db.setProjectArchived(existing.id, input.archived)
            if (!result.project) return { ok: false, error: `更新项目归档状态失败：${existing.id}` }
            executor.notifyDataChanged('all')
            return {
              ok: true,
              project: summarizeProject(result.project, executor.deps.db.listThreads()),
              archivedThreadIds: result.archivedThreadIds
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `${value.project.isArchived ? '已归档' : '已取消归档'} ${value.project.name}`
              : '更新项目归档状态失败'
        })
      }
    })
  }

  const threadTools: ToolSet = {
    list_threads: tool({
      description:
        'List conversation threads with their context (local dirs, hosts, account scope), model selection, project binding, pin/archive state, and timestamps.',
      inputSchema: z.object({
        projectId: z.string().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_threads',
          toolCallId,
          abortSignal,
          action: '读取会话列表',
          reason: '检查会话及其上下文绑定',
          category: 'readonly',
          hostAlias: '工作区',
          audit: false,
          execute: async () => {
            const projectId = input.projectId?.trim()
            if (
              projectId &&
              !executor.deps.db.listProjects().some((project) => project.id === projectId)
            ) {
              return { ok: false, error: `项目不存在：${projectId}` }
            }
            const filtered = executor.deps.db
              .listThreads()
              .filter((thread) => !projectId || thread.projectId === projectId)
              .filter((thread) => input.includeArchived || !thread.isArchived)
            const limit = input.limit ?? 100
            return {
              ok: true,
              currentThreadId: executor.deps.threadId,
              total: filtered.length,
              threads: filtered.slice(0, limit).map(summarizeThread)
            }
          },
          summarize: (value) =>
            value.ok && 'threads' in value ? `共 ${value.total} 个会话` : '读取会话列表失败'
        })
      }
    }),
    create_thread: tool({
      description:
        'Create a conversation thread. If a project is specified, omitted localDirs, localFiles, hostIds, and hostAccountScope are inherited from the project. Explicitly attached resources must already be authorized in this session.',
      inputSchema: z.object({
        title: z.string().optional(),
        projectId: z.string().nullable().optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        hostIds: z.array(z.string()).optional(),
        hostAccountScope: accountScopeSchema.nullable().optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const projectId = input.projectId ?? null
        const project = projectId
          ? executor.deps.db.listProjects().find((item) => item.id === projectId)
          : undefined
        if (projectId && !project) {
          return { ok: false, error: `项目不存在：${projectId}` } satisfies ToolFailure
        }
        const title = input.title?.trim() || '临时对话'
        return executor.runGated({
          toolName: 'create_thread',
          toolCallId,
          abortSignal,
          action: `创建会话「${title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const resources = resolveValidatedScopeResources(
              executor,
              input,
              project ?? { localDirs: [], localFiles: [], hostIds: [] }
            )
            if (isFailure(resources)) return resources
            const thread = createThreadRecord(
              `thread-${randomUUID().slice(0, 8)}`,
              {
                ...resources,
                title,
                projectId,
                modelId: input.modelId,
                reasoningEffort: input.reasoningEffort
              },
              executor.deps.db.getSettings()
            )
            thread.isArchived = false
            thread.isUnread = false
            const created = executor.deps.db.insertThread(thread)
            executor.notifyDataChanged(created.projectId ? 'all' : 'threads')
            return { ok: true, thread: summarizeThread(created) }
          },
          summarize: (value) =>
            value.ok && 'thread' in value
              ? `已创建会话 ${value.thread.title}`
              : '创建会话失败'
        })
      }
    }),
    update_thread: tool({
      description:
        'Update a thread: rename, move to/unassign from a project, change local dirs/files, hosts, account scope, model, reasoning effort, pin, unread, or archive state. Explicitly attached resources must already be authorized in this session.',
      inputSchema: z.object({
        threadId: z.string().min(1),
        title: z.string().min(1).optional(),
        projectId: z.string().nullable().optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        hostIds: z.array(z.string()).optional(),
        hostAccountScope: accountScopeSchema.nullable().optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        isPinned: z.boolean().optional(),
        isUnread: z.boolean().optional(),
        isArchived: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listThreads()
          .find((thread) => thread.id === input.threadId)
        if (!existing) {
          return { ok: false, error: `会话不存在：${input.threadId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'update_thread',
          toolCallId,
          abortSignal,
          action: `编辑会话「${existing.title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const projectId =
              input.projectId !== undefined ? input.projectId : existing.projectId
            if (
              projectId &&
              !executor.deps.db.listProjects().some((project) => project.id === projectId)
            ) {
              return { ok: false, error: `项目不存在：${projectId}` }
            }

            let nextTitle: string | undefined
            if (input.title !== undefined) {
              nextTitle = input.title.trim()
              if (!nextTitle) return { ok: false, error: '会话标题不能为空' }
            }

            const resources = resolveValidatedScopeResources(executor, input, existing)
            if (isFailure(resources)) return resources
            const { localDirs, localFiles, hostIds, hostAccountScope: nextScope } = resources

            const selection =
              input.modelId !== undefined || input.reasoningEffort !== undefined
                ? resolveThreadModelSelection(executor.deps.db.getSettings(), input, existing)
                : null

            const updated = executor.deps.db.updateThread(existing.id, {
              ...(nextTitle !== undefined ? { title: nextTitle } : {}),
              projectId,
              localDirs,
              localFiles,
              hostIds,
              hostAccountScope: nextScope ?? {},
              ...selection,
              ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
              ...(input.isUnread !== undefined ? { isUnread: input.isUnread } : {}),
              ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {})
            })
            if (!updated) return { ok: false, error: `更新会话失败：${existing.id}` }
            executor.notifyDataChanged(
              projectId !== existing.projectId ? 'all' : 'threads'
            )
            return { ok: true, thread: summarizeThread(updated) }
          },
          summarize: (value) =>
            value.ok && 'thread' in value
              ? `已更新会话 ${value.thread.title}`
              : '更新会话失败'
        })
      }
    }),
    fork_thread: tool({
      description:
        'Fork a conversation thread into a new branch, copying its messages, context (local dirs, hosts, account scope), model selection, and context summary.',
      inputSchema: z.object({
        threadId: z.string().min(1),
        title: z.string().min(1).optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listThreads()
          .find((thread) => thread.id === input.threadId)
        if (!existing) {
          return { ok: false, error: `会话不存在：${input.threadId}` } satisfies ToolFailure
        }
        const customTitle = input.title?.trim()
        return executor.runGated({
          toolName: 'fork_thread',
          toolCallId,
          abortSignal,
          action: `分支会话「${existing.title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const forked = executor.deps.db.forkThread(existing.id)
            if (!forked) return { ok: false, error: `分支会话失败：${existing.id}` }
            let thread = forked.thread
            if (customTitle) {
              const renamed = executor.deps.db.updateThread(forked.thread.id, {
                title: customTitle
              })
              if (renamed) thread = renamed
            }
            executor.notifyDataChanged('threads')
            return {
              ok: true,
              thread: summarizeThread(thread),
              messageCount: forked.messages.length
            }
          },
          summarize: (value) =>
            value.ok && 'thread' in value
              ? `已创建分支会话 ${value.thread.title}（${value.messageCount} 条消息）`
              : '分支会话失败'
        })
      }
    }),
    delete_thread: tool({
      description:
        'Delete a conversation thread and its messages. The currently running thread cannot delete itself.',
      inputSchema: z.object({
        threadId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db
          .listThreads()
          .find((thread) => thread.id === input.threadId)
        if (!existing) {
          return { ok: false, error: `会话不存在：${input.threadId}` } satisfies ToolFailure
        }
        if (existing.id === executor.deps.threadId) {
          return {
            ok: false,
            error: '不能删除当前正在对话的会话；请切换到其他会话后再删除'
          } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_thread',
          toolCallId,
          abortSignal,
          action: `删除会话「${existing.title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const deleted = executor.deps.db.deleteThread(existing.id)
            if (deleted) {
              sshManager.closeShellSessionsForThread(existing.id)
              localShellManager.closeShellSessionsForThread(existing.id)
              removeSessionTempDir(existing.id)
              executor.deps.db.reclaimSpace()
              executor.notifyDataChanged('threads')
              return { ok: true, threadId: existing.id, title: existing.title }
            }
            return { ok: false, error: `删除会话失败：${existing.id}` }
          },
          summarize: (value) =>
            value.ok && 'title' in value ? `已删除会话 ${value.title}` : '删除会话失败'
        })
      }
    })
  }

  const execTools: ToolSet = {
    exec_command: tool({
      description: `Execute a command on an authorized remote SSH host or on the local machine inside an authorized local directory. hostId is REQUIRED: pass "${LOCAL_EXECUTION_HOST_ID}" for local execution, or an authorized remote host ID for SSH; never omit hostId. Do not default to local execution when no target host was specified: ask the user to confirm the target host or local execution first. Local and remote execution follow the same active approval policy. Always provide a short one-line summary of the command purpose. Fast commands finishing within yieldMs return full output and exitCode directly. Slow or interactive commands still running after yieldMs automatically yield a live sessionId and partial output; continue them with write_stdin or stop them with close_exec_session. Result semantics: ok only means the exec API returned a usable result; state is the process lifecycle, succeeded is true only for a normal exit with code 0 (false for non-zero exits or execution failures, null while running/unknown), and exitCode is the process status. Non-zero exit codes can be expected probe results; do not rewrite commands with "|| true" just to force exitCode 0—interpret output, exitCode and succeeded. Use tty: true for terminal UIs and sudo. For persistent Python use python3 -i with tty: false and write_stdin mode="code". Use local Python/jq/yq/rg/awk or equivalent commands to inspect and query large structured files or outputFile payloads directly instead of catting or loading the whole payload into the model. Before running OS- or package-manager-specific commands on a remote host, confirm its OS and package manager; for local commands, only use syntax compatible with the local OS.`,
      inputSchema: z.object({
        command: z.string().min(1),
        summary: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('One-line concise purpose of this command, at most 100 characters.'),
        hostId: z
          .string()
          .trim()
          .min(1)
          .describe(`Required target host ID. Use "${LOCAL_EXECUTION_HOST_ID}" only after the user explicitly confirms local execution, or pass an authorized remote host ID. Never omit or default to local.`),
        cwd: z
          .string()
          .optional()
          .describe('Optional working directory. Local commands require an authorized directory.'),
        tty: z
          .boolean()
          .optional()
          .describe('Allocate a PTY only for programs that require one. Defaults to false, including python3 -i.'),
        yieldMs: z
          .number()
          .int()
          .min(200)
          .max(60_000)
          .optional()
          .describe('Max wait time in ms before yielding a running sessionId (default 8000).'),
        execTimeoutMs: z
          .number()
          .int()
          .min(1_000)
          .max(300_000)
          .optional()
          .describe(
            'Optional hard timeout in ms for command execution. Omit for no execution timeout; yieldMs only yields a running session.'
          ),
        maxChars: z
          .number()
          .int()
          .min(400)
          .max(60_000)
          .optional()
          .describe('Max output characters returned (head+tail truncated, default 12000).'),
        shell: z
          .enum(['auto', 'powershell', 'cmd', 'bash', 'sh'])
          .optional()
          .describe('Local shell override (ignored for remote SSH commands).'),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const category = executor.deps.approvalGate.classifyCommand(input.command)
        const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
        if (!hostId) {
          return {
            ok: false,
            error: `exec_command 必须传 hostId：本机请传 "${LOCAL_EXECUTION_HOST_ID}"，远端请传真实主机 ID`
          }
        }
        const commandReview = (hostAlias: string) => {
          const shellReview = prepareShellReview({
            command: input.command,
            hostAlias,
            goal: executor.deps.userGoal,
            reason: input.reason,
            summary: input.summary
          })
          return {
            shellReview,
            action: shellReview.command,
            summary: shellReview.summary,
            reason: shellReview.reason
          }
        }
        if (hostId !== LOCAL_EXECUTION_HOST_ID) {
          const host = requireAuthorizedHost(executor, hostId, input.accountId)
          if (isFailure(host)) return host
          const options = remoteOptions(executor, host, input)
          if (isFailure(options)) return options
          return executor.runGated({
            toolName: 'exec_command',
            toolCallId,
            abortSignal,
            ...commandReview(host.alias),
            commandText: input.command,
            category,
            hostId: host.id,
            hostAlias: host.alias,
            execute: async (onOutput) =>
              sshManager.execUnified(host, input.command, {
                ...options,
                cwd: input.cwd,
                tty: input.tty,
                yieldMs: input.yieldMs,
                execTimeoutMs: input.execTimeoutMs,
                maxChars: input.maxChars,
                ownerThreadId: executor.deps.threadId,
                onOutput,
                abortSignal
              }),
            summarize: summarizeUnifiedExecResult
          })
        }

        const cwd = resolveLocalCwd(executor, input.cwd)
        if (isFailure(cwd)) return cwd
        return executor.runGated({
          toolName: 'exec_command',
          toolCallId,
          abortSignal,
          ...commandReview('本机'),
          commandText: input.command,
          category,
          hostAlias: '本机',
          execute: async (onOutput) =>
            localShellManager.execUnified(input.command, {
              cwd,
              tty: input.tty,
              yieldMs: input.yieldMs,
              execTimeoutMs: input.execTimeoutMs,
              maxChars: input.maxChars,
              shell: input.shell as ShellLaunchKind | undefined,
              ownerThreadId: executor.deps.threadId,
              onOutput,
              abortSignal
            }),
          summarize: summarizeUnifiedExecResult
        })
      }
    }),
    run_background_command: tool({
      description: `Start a long-running command in the background for the current conversation. Use this for temporary web servers, watchers, tunnels, daemons, and other services that should keep running after the turn completes. hostId is REQUIRED: pass "${LOCAL_EXECUTION_HOST_ID}" only after the user confirms local execution, or pass an authorized remote host ID. Always provide a concise summary describing the service. The process has no execution timeout and is attached to the current conversation: switching conversations keeps it alive, while deleting/closing the conversation terminates it. Returns a live sessionId when still running; use write_stdin to inspect/poll or send input, close_exec_session to stop it, and list_exec_sessions to inspect active sessions. If the command exits during the short startup check, its exit status and output are returned directly and no background task is created.`,
      inputSchema: z.object({
        command: z.string().min(1),
        summary: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('Short one-line description of the background service or task.'),
        hostId: z
          .string()
          .trim()
          .min(1)
          .describe(`Required target host ID. Use "${LOCAL_EXECUTION_HOST_ID}" only after the user confirms local execution, or pass an authorized remote host ID.`),
        cwd: z
          .string()
          .optional()
          .describe('Optional working directory. Local commands require an authorized directory.'),
        tty: z
          .boolean()
          .optional()
          .describe('Allocate a PTY only for programs that require one. Defaults to false.'),
        maxChars: z
          .number()
          .int()
          .min(400)
          .max(12_000)
          .optional()
          .describe('Maximum startup output characters returned (default 4000).'),
        shell: z
          .enum(['auto', 'powershell', 'cmd', 'bash', 'sh'])
          .optional()
          .describe('Local shell override (ignored for remote SSH commands).'),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const category = executor.deps.approvalGate.classifyCommand(input.command)
        const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
        if (!hostId) {
          return {
            ok: false,
            error: `run_background_command 必须传 hostId：本机请传 "${LOCAL_EXECUTION_HOST_ID}"，远端请传真实主机 ID`
          }
        }
        const commandReview = (hostAlias: string) => {
          const shellReview = prepareShellReview({
            command: input.command,
            hostAlias,
            goal: executor.deps.userGoal,
            reason: input.reason,
            summary: input.summary
          })
          return {
            shellReview,
            action: shellReview.command,
            summary: shellReview.summary,
            reason: shellReview.reason
          }
        }
        const summarizeBackgroundResult = (result: UnifiedExecResult): string => {
          if (result.running && result.sessionId) {
            return `已转入后台（sessionId: ${result.sessionId}）`
          }
          return summarizeUnifiedExecResult(result)
        }
        if (hostId !== LOCAL_EXECUTION_HOST_ID) {
          const host = requireAuthorizedHost(executor, hostId, input.accountId)
          if (isFailure(host)) return host
          const options = remoteOptions(executor, host, input)
          if (isFailure(options)) return options
          return executor.runGated({
            toolName: 'run_background_command',
            toolCallId,
            abortSignal,
            ...commandReview(host.alias),
            commandText: input.command,
            category,
            hostId: host.id,
            hostAlias: host.alias,
            execute: async (onOutput) =>
              sshManager.execUnified(host, input.command, {
                ...options,
                cwd: input.cwd,
                tty: input.tty,
                yieldMs: 500,
                maxChars: input.maxChars ?? 4_000,
                ownerThreadId: executor.deps.threadId,
                backgroundTask: true,
                label: input.summary,
                onOutput,
                abortSignal: undefined
              }),
            summarize: summarizeBackgroundResult
          })
        }

        const cwd = resolveLocalCwd(executor, input.cwd)
        if (isFailure(cwd)) return cwd
        return executor.runGated({
          toolName: 'run_background_command',
          toolCallId,
          abortSignal,
          ...commandReview('本机'),
          commandText: input.command,
          category,
          hostAlias: '本机',
          execute: async (onOutput) =>
            localShellManager.execUnified(input.command, {
              cwd,
              tty: input.tty,
              yieldMs: 500,
              maxChars: input.maxChars ?? 4_000,
              shell: input.shell as ShellLaunchKind | undefined,
              ownerThreadId: executor.deps.threadId,
              backgroundTask: true,
              label: input.summary,
              onOutput,
              abortSignal: undefined
            }),
          summarize: summarizeBackgroundResult
        })
      }
    }),
    write_stdin: tool({
      description:
        'Write characters to a running exec_command session (local or remote), or poll for newly produced output when chars is empty. Include "\\n" to submit a line or pass "\\x03" to send Ctrl+C. To answer an interactive password prompt such as sudo without exposing the password, pass secretId from request_secret with chars empty and mode raw: the main process writes the stored password followed by Enter directly to the session stdin, never returning it to you or storing it in messages, audit, or logs. Local and remote input follow the same approval policy.',
      inputSchema: z.object({
        sessionId: z.string().min(1),
        mode: z.enum(SHELL_INPUT_MODES).optional().describe(
          'raw (default) for keystrokes, input() replies and signals. paste inserts text in a bracketed-paste PTY without Enter. code executes complete original Python source in a non-PTY python3 -i session, preserving variables. Use print for results.'
        ),
        chars: z
          .string()
          .default('')
          .describe('Input characters to send (e.g. "yes\\n" or "\\x03"). Leave empty to poll output.'),
        secretId: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            'Opaque secretId from request_secret. When set, writes the stored password followed by Enter directly to the session stdin; chars must be empty and mode must be raw. Use this for interactive sudo/password prompts.'
          ),
        yieldMs: z
          .number()
          .int()
          .min(100)
          .max(60_000)
          .optional()
          .describe('Max wait time in ms for output or exit (default 5000).'),
        maxChars: z
          .number()
          .int()
          .min(400)
          .max(60_000)
          .optional()
          .describe('Max output characters returned (default 12000).'),
        reason: z.string().optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const session = requireOwnedExecSession(executor, input.sessionId)
        if (isFailure(session)) return session
        const rawChars = input.chars ?? ''
        const mode = input.mode ?? 'raw'
        const hasSecret = Boolean(input.secretId?.trim())
        if (hasSecret && rawChars.length > 0) {
          return {
            ok: false,
            error: 'secretId 与 chars 不能同时使用；安全提交密码时请将 chars 留空。'
          } satisfies ToolFailure
        }
        if (hasSecret && mode !== 'raw') {
          return {
            ok: false,
            error: '安全提交密码仅支持 raw 模式。'
          } satisfies ToolFailure
        }
        const secret = executor.resolveSecretForStdin(
          input.secretId,
          session.kind === 'remote' ? session.hostId : undefined
        )
        if (isFailure(secret)) return secret
        const secretPassword = secret.password
        const chars = secretPassword !== undefined ? `${secretPassword}\n` : rawChars
        const isPollOnly = chars.length === 0
        const target = '（' + session.hostAlias + ' · ' + session.sessionId + '）'
        const interrupt = mode === 'raw' && chars === '\x03'
        const operation = { code: '执行 Python 源码', paste: '粘贴文本', raw: '发送交互输入' }[mode]
        const reason = input.reason?.trim() ||
          (secretPassword !== undefined
            ? '向交互式密码提示安全提交已保存的密码'
            : isPollOnly
              ? '轮询运行中的命令输出'
              : interrupt
                ? '向运行中的命令发送 Ctrl+C'
                : operation)
        const manager = session.kind === 'remote' ? sshManager : localShellManager
        const shellReview = isPollOnly ? undefined : prepareShellReview({
          command: session.command,
          recentOutput: manager.getExecSessionTail(session.sessionId),
          input: secretPassword !== undefined ? '[安全密码]' : chars,
          hostAlias: session.hostAlias,
          goal: executor.deps.userGoal,
          reason
        })
        const reviewed = shellReview?.input ?? ''
        let action = operation + target + '\n' + reviewed
        if (isPollOnly) action = '读取命令会话输出' + target
        else if (interrupt) action = '中断命令会话' + target
        else if (secretPassword !== undefined) {
          action = '向 ' + session.hostAlias + ' 会话 ' + session.sessionId + ' 安全输入密码'
        } else if (mode === 'raw') {
          action = '向 ' + session.hostAlias + ' 会话 ' + session.sessionId + ' 输入：' + previewInput(reviewed)
        }

        return executor.runGated({
          toolName: 'write_stdin',
          toolCallId,
          abortSignal,
          action,
          ...(!isPollOnly && mode !== 'code' && secretPassword === undefined
            ? { commandText: chars }
            : {}),
          shellReview,
          reason: shellReview?.reason ?? reason,
          category: isPollOnly ? 'readonly' : 'mutation',
          execSessionId: input.sessionId,
          auditSessionId: input.sessionId,
          ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
          hostAlias: session.hostAlias,
          audit: !isPollOnly,
          execute: async (onOutput) => {
            const safeOutput =
              secretPassword !== undefined
                ? (stream: 'stdout' | 'stderr', text: string) =>
                    onOutput(stream, redactSecretText(text, secretPassword))
                : onOutput
            const result = await manager.writeExecStdin(session.sessionId, chars, {
              mode,
              abortSignal,
              reviewedCode: mode === 'code' ? shellReview?.input : undefined,
              sensitiveInput: secretPassword !== undefined,
              ...(secretPassword !== undefined ? { redactSecret: secretPassword } : {}),
              yieldMs: input.yieldMs,
              maxChars: input.maxChars,
              onOutput: safeOutput
            })
            return secretPassword !== undefined
              ? redactSecretFromExecResult(result, secretPassword)
              : result
          },
          summarize: summarizeUnifiedExecResult
        })
      }
    }),
    list_exec_sessions: tool({
      description: 'List active background and interactive command sessions started by exec_command or run_background_command in this thread.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_exec_sessions',
          toolCallId,
          abortSignal,
          action: '读取运行中的命令会话列表',
          reason: '检查当前仍在运行的远程与本地命令会话',
          category: 'readonly',
          hostAlias: '命令会话',
          audit: false,
          execute: async () => {
            const remoteSessions = sshManager
              .listExecSessions(executor.deps.threadId)
              .filter((session) => executor.isHostAuthorized(session.hostId))
            const localSessions = localShellManager
              .listExecSessions(executor.deps.threadId)
              .filter((session) => {
                if (!session.cwd) return true
                try {
                  executor.resolveLocalPath(session.cwd, {
                    kind: 'directory',
                    mustExist: true
                  })
                  return true
                } catch {
                  return false
                }
              })
            const sessions = [...remoteSessions, ...localSessions].map((session) => ({
              sessionId: session.sessionId,
              kind: session.kind,
              ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
              hostAlias: session.hostAlias,
              command: session.command,
              cwd: session.cwd,
              tty: session.tty,
              ...(session.backgroundTask ? { backgroundTask: true } : {}),
              ...(session.label ? { label: session.label } : {}),
              running: session.running,
              createdAt: session.createdAt,
              lastActivityAt: session.lastActivityAt
            }))
            return { ok: true, sessions }
          },
          summarize: (value) => `共 ${value.sessions.length} 个运行中的命令会话`
        })
      }
    }),
    close_exec_session: tool({
      description: 'Terminate and clean up a running exec_command session (local or remote).',
      inputSchema: z.object({
        sessionId: z.string().min(1),
        reason: z.string().optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const session = requireOwnedExecSession(executor, input.sessionId)
        if (isFailure(session)) return session
        return executor.runGated({
          toolName: 'close_exec_session',
          toolCallId,
          abortSignal,
          action: `结束命令会话（${session.hostAlias} · ${session.sessionId}）`,
          reason: input.reason?.trim() || '关闭并清理运行中的命令会话',
          category: 'mutation',
          execSessionId: input.sessionId,
          ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
          hostAlias: session.hostAlias,
          execute: async () => {
            const closed =
              session.kind === 'remote'
                ? sshManager.closeExecSession(session.sessionId)
                : localShellManager.closeExecSession(session.sessionId)
            return { ok: closed, sessionId: session.sessionId }
          },
          summarize: (value) => (value.ok ? '命令会话已关闭' : '关闭命令会话失败')
        })
      }
    })
  }

  const sftpTools: ToolSet = {
    sftp_list: tool({
      description:
        'List a remote directory over SFTP on an authorized host. Supports relative paths (resolved by the SFTP server) and absolute POSIX paths.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1).default('.'),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        return executor.runGated({
          toolName: 'sftp_list',
          toolCallId,
          abortSignal,
          action: `列出远程目录 ${host.alias}:${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostId: host.id,
          hostAlias: host.alias,
          audit: false,
          execute: async () =>
            sshManager.listDirectory(host, input.path, options),
          summarize: (value) =>
            value.ok && 'entries' in value
              ? `目录 ${value.path} 共 ${value.total} 项`
              : '列出远端目录失败'
        })
      }
    }),
    sftp_read: tool({
      description: 'Read a remote file over SFTP. Text files return UTF-8 content; binary files return base64 when encoding is auto. For large structured remote files (JSON, YAML, CSV, logs, etc.), prefer sftp_download to an authorized local path and query it locally with Python/jq/yq/rg instead of loading the whole file into context.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        encoding: z.enum(['auto', 'utf8', 'base64']).optional(),
        maxBytes: z.number().int().min(1024).max(4 * 1024 * 1024).optional(),
        maxChars: z.number().int().min(500).max(60_000).optional(),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        return executor.runGated({
          toolName: 'sftp_read',
          toolCallId,
          abortSignal,
          action: `读取远程文件 ${host.alias}:${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostId: host.id,
          hostAlias: host.alias,
          audit: false,
          execute: async () => {
            const result = await sshManager.readFile(
              host,
              input.path,
              input.encoding ?? 'auto',
              {
                ...options,
                maxBytes: input.maxBytes
              }
            )
            if (!result.ok || result.content === undefined) return result
            const maxChars = clampNumber(input.maxChars, 500, 60_000, MAX_AGENT_TEXT_CHARS)
            const truncated = result.content.length > maxChars
            return {
              ...result,
              content: truncated ? result.content.slice(0, maxChars) : result.content,
              ...(truncated ? { truncated: true } : {})
            }
          },
          summarize: (value) =>
            value.ok && 'path' in value ? `已读取 ${value.path}` : '读取远程文件失败'
        })
      }
    }),
    sftp_write: tool({
      description: 'Write text or base64-decoded content to a remote file over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        content: z.string(),
        encoding: z.enum(['utf8', 'base64']).optional(),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        const bytes = Buffer.byteLength(
          input.content,
          input.encoding === 'base64' ? 'base64' : 'utf8'
        )
        return executor.runGated({
          toolName: 'sftp_write',
          toolCallId,
          abortSignal,
          action: `写入远程文件 ${host.alias}:${input.path}（${bytes} 字节）`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.writeFile(
              host,
              input.path,
              input.content,
              input.encoding ?? 'utf8',
              options
            ),
          summarize: (value) =>
            value.ok && 'path' in value ? `已写入 ${value.path}` : '写入远程文件失败'
        })
      }
    }),
    sftp_upload: tool({
      description: 'Upload an authorized local file to an authorized remote host over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        localPath: z.string().min(1),
        remotePath: z.string().min(1),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        const localPath = resolveScopedLocalPath(executor, input.localPath, {
          kind: 'file',
          mustExist: true
        })
        if (isFailure(localPath)) return localPath
        return executor.runGated({
          toolName: 'sftp_upload',
          toolCallId,
          abortSignal,
          action: `上传 ${localPath} → ${host.alias}:${input.remotePath}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.uploadFile(host, localPath, input.remotePath, options),
          summarize: (value) =>
            value.ok ? `已上传到 ${input.remotePath}` : '上传文件失败'
        })
      }
    }),
    sftp_download: tool({
      description: 'Download a remote file from an authorized host to an authorized local path over SFTP. Missing local parent directories are created. Use this for large structured remote files that should be inspected or queried locally with Python, jq, yq, rg, or similar tools.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        remotePath: z.string().min(1),
        localPath: z.string().min(1),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        const localPath = resolveScopedLocalPath(executor, input.localPath, {
          kind: 'any'
        })
        if (isFailure(localPath)) return localPath
        return executor.runGated({
          toolName: 'sftp_download',
          toolCallId,
          abortSignal,
          action: `下载 ${host.alias}:${input.remotePath} → ${localPath}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.downloadFile(host, input.remotePath, localPath, options),
          summarize: (value) =>
            value.ok ? `已下载到 ${localPath}` : '下载文件失败'
        })
      }
    }),
    sftp_mkdir: tool({
      description: 'Create a directory on a remote host over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        recursive: z.boolean().optional(),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        return executor.runGated({
          toolName: 'sftp_mkdir',
          toolCallId,
          abortSignal,
          action: `创建远程目录 ${host.alias}:${input.path}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.mkdir(
              host,
              input.path,
              input.recursive ?? true,
              options
            ),
          summarize: (value) =>
            value.ok ? `已创建目录 ${input.path}` : '创建远程目录失败'
        })
      }
    }),
    sftp_remove: tool({
      description: 'Remove a remote file or directory over SFTP. Set recursive=true to remove a non-empty directory.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        recursive: z.boolean().optional(),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        return executor.runGated({
          toolName: 'sftp_remove',
          toolCallId,
          abortSignal,
          action: `删除远程路径 ${host.alias}:${input.path}${input.recursive ? '（递归）' : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.removePath(
              host,
              input.path,
              input.recursive ?? false,
              options
            ),
          summarize: (value) =>
            value.ok ? `已删除 ${input.path}` : '删除远程路径失败'
        })
      }
    }),
    sftp_rename: tool({
      description: 'Rename or move a remote file or directory over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        fromPath: z.string().min(1),
        toPath: z.string().min(1),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const options = remoteOptions(executor, host, input)
        if (isFailure(options)) return options
        return executor.runGated({
          toolName: 'sftp_rename',
          toolCallId,
          abortSignal,
          action: `重命名远程路径 ${host.alias}:${input.fromPath} → ${input.toPath}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.renamePath(host, input.fromPath, input.toPath, options),
          summarize: (value) =>
            value.ok ? `已重命名为 ${value.toPath}` : '重命名远程路径失败'
        })
      }
    })
  }

  const localFileTools: ToolSet = {
    local_list_directory: tool({
      description:
        'List a local directory inside the directories authorized for this conversation. Relative paths resolve against an authorized baseDir or the first authorized local directory.',
      inputSchema: z.object({
        path: z.string().min(1).default('.'),
        baseDir: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'directory'
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_list_directory',
          toolCallId,
          abortSignal,
          action: `列出本地目录 ${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          audit: false,
          execute: async () => listLocalDirectory(resolvedPath),
          summarize: (value) =>
            value.ok && 'entries' in value
              ? `目录 ${value.path ?? input.path} 共 ${value.total ?? value.entries?.length ?? 0} 项`
              : '列出本地目录失败'
        })
      }
    }),
    local_read_file: tool({
      description: 'Read an authorized local file. Text files return content; binary files return base64 when encoding is auto. Paths outside authorized directories/files are rejected. For large structured files (JSON, YAML, CSV, logs, configuration, etc.), prefer local exec_command with jq, yq, Python, or rg to inspect the schema or query only needed fields rather than reading the entire file into context.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        encoding: z.enum(['auto', 'utf8', 'base64']).optional(),
        maxBytes: z.number().int().min(1024).max(4 * 1024 * 1024).optional(),
        maxChars: z.number().int().min(500).max(60_000).optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'file',
          mustExist: true
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_read_file',
          toolCallId,
          abortSignal,
          action: `读取本地文件 ${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          audit: false,
          execute: async () =>
            readLocalFileForAgent(resolvedPath, {
              encoding: input.encoding,
              maxBytes: input.maxBytes,
              maxChars: input.maxChars
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已读取 ${value.path}` : '读取本地文件失败'
        })
      }
    }),
    local_write_file: tool({
      description: 'Write text or base64-decoded content to a local file inside an authorized directory or to an explicitly authorized local file.',
      inputSchema: z.object({
        path: z.string().min(1),
        content: z.string(),
        baseDir: z.string().optional(),
        encoding: z.enum(['utf8', 'base64']).optional(),
        createParents: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'file'
        })
        if (isFailure(resolvedPath)) return resolvedPath
        const bytes = Buffer.byteLength(
          input.content,
          input.encoding === 'base64' ? 'base64' : 'utf8'
        )
        return executor.runGated({
          toolName: 'local_write_file',
          toolCallId,
          abortSignal,
          action: `写入本地文件 ${input.path}（${bytes} 字节）`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () =>
            writeLocalFileContent(resolvedPath, input.content, {
              encoding: input.encoding,
              createParents: input.createParents
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已写入 ${value.path}` : '写入本地文件失败'
        })
      }
    }),
    local_mkdir: tool({
      description: 'Create a local directory inside an authorized local directory, recursively by default.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        recursive: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'directory'
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_mkdir',
          toolCallId,
          abortSignal,
          action: `创建本地目录 ${input.path}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () =>
            createLocalDirectory(resolvedPath, {
              recursive: input.recursive ?? true
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已创建目录 ${value.path}` : '创建本地目录失败'
        })
      }
    }),
    local_remove: tool({
      description:
        'Delete an authorized local file or directory. Set recursive=true to remove a non-empty directory.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        recursive: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_remove',
          toolCallId,
          abortSignal,
          action: `删除本地路径 ${input.path}${input.recursive ? '（递归）' : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () =>
            removeLocalPath(resolvedPath, {
              recursive: input.recursive ?? false
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已删除 ${value.path}` : '删除本地路径失败'
        })
      }
    }),
    local_rename: tool({
      description: 'Rename or move an authorized local file or directory. Both source and destination must stay inside the authorized scope.',
      inputSchema: z.object({
        path: z.string().min(1),
        newPath: z.string().min(1),
        baseDir: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedFrom = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolvedFrom)) return resolvedFrom
        const resolvedTo = resolveScopedLocalPath(executor, input.newPath, {
          baseDir: input.baseDir,
          kind: 'any'
        })
        if (isFailure(resolvedTo)) return resolvedTo
        return executor.runGated({
          toolName: 'local_rename',
          toolCallId,
          abortSignal,
          action: `重命名本地路径 ${input.path} → ${input.newPath}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () => renameLocalPath(resolvedFrom, resolvedTo),
          summarize: (value) =>
            value.ok && 'toPath' in value ? `已重命名为 ${value.toPath}` : '重命名本地路径失败'
        })
      }
    }),
    local_open_path: tool({
      description:
        'Open an authorized local file or directory in the built-in editor (for text files) or with the system application. You can request mode external to always use the OS.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        mode: z.enum(['auto', 'editor', 'external']).optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolved = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolved)) return resolved
        const mode = input.mode ?? 'auto'
        return executor.runGated({
          toolName: 'local_open_path',
          toolCallId,
          abortSignal,
          action: `打开本地路径 ${resolved}（${mode}）`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          execute: async () => {
            if (mode === 'external' || !executor.deps.onOpenLocalPathRequest) {
              const opened = await openLocalPathExternal(resolved)
              return { ...opened, mode: 'external' }
            }
            const request: LocalOpenRequestEvent = { path: resolved, mode }
            executor.deps.onOpenLocalPathRequest(request)
            return { ok: true, path: resolved, mode }
          },
          summarize: (value) =>
            value.ok && 'path' in value ? `已请求打开 ${value.path}` : '打开本地路径失败'
        })
      }
    }),
    local_reveal_path: tool({
      description: 'Reveal an authorized local file or directory in the system file manager.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_reveal_path',
          toolCallId,
          abortSignal,
          action: `在文件管理器中显示 ${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          execute: async () => revealLocalPath(resolvedPath),
          summarize: (value) =>
            value.ok && 'path' in value ? `已定位 ${value.path}` : '定位本地路径失败'
        })
      }
    })
  }

  const browserOwnerKey = executor.deps.browserOwnerKey
  const browserRevealFields = {
    reveal: z
      .boolean()
      .optional()
      .describe(
        'Set true only when the user must see or interact with this page right away. Defaults to false (keeps right panel untouched).'
      ),
    highlightSelector: z
      .string()
      .optional()
      .describe('Optional CSS selector to highlight with a flashing border to draw user attention.'),
    highlightLabel: z
      .string()
      .optional()
      .describe('Optional short label shown above the highlighted element (e.g. "请在此处登录").')
  }

  const browserTools: ToolSet = {
    browser_list_tabs: tool({
      description:
        'List all open embedded browser tabs in the current session with their tabId, URL, title, whether it is your current target tab, and whether it is the user foreground tab. Use tabIds from this list to operate specific pages.',
      inputSchema: z.object({
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_list_tabs',
          toolCallId,
          abortSignal,
          action: '列出已打开的网页标签页',
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const tabs = browserController.listOpenPages(browserOwnerKey, { includeBlank: true })
            return {
              ok: true,
              tabs,
              summary: `共 ${tabs.length} 个已打开标签页`
            }
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '已列出网页标签页'
        })
      }
    }),
    browser_open: tool({
      description:
        'Open a URL in a new embedded browser tab and make it your target tab. By default (reveal=false), the tab opens quietly in the background without expanding the right panel (the UI shows a subtle ripple dot). Only pass reveal=true when the user explicitly needs to see or interact with the page (e.g., login, CAPTCHA, or key visual UI), optionally with highlightSelector and highlightLabel to flash a border around the target DOM element. After opening, call browser_inspect to read the CDP accessibility tree and element refs (never screenshot immediately).',
      inputSchema: z.object({
        url: z.string().min(1),
        reason: z.string().min(1),
        ...browserRevealFields
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_open',
          toolCallId,
          abortSignal,
          action: `打开网页 ${input.url}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          deferBrowserLock: true,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.open(browserOwnerKey, input.url, {
              reveal: input.reveal,
              highlightSelector: input.highlightSelector,
              highlightLabel: input.highlightLabel
            })
          },
          summarize: (value) =>
            value.ok && 'title' in value && value.title
              ? `已打开 ${value.title}`
              : '打开网页完成'
        })
      }
    }),
    browser_navigate: tool({
      description:
        'Navigate your target embedded browser tab (or the tab specified by tabId) to a different URL. Keeps the right panel untouched unless reveal=true is explicitly passed for user attention. After navigation, call browser_inspect to read the CDP accessibility tree and element refs.',
      inputSchema: z.object({
        url: z.string().min(1),
        tabId: z.string().optional(),
        reason: z.string().min(1),
        ...browserRevealFields
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_navigate',
          toolCallId,
          abortSignal,
          action: `浏览器导航到 ${input.url}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.navigate(browserOwnerKey, input.url, input.tabId, {
              reveal: input.reveal,
              highlightSelector: input.highlightSelector,
              highlightLabel: input.highlightLabel
            })
          },
          summarize: (value) => (value.ok ? '页面导航完成' : '页面导航失败')
        })
      }
    }),
    browser_history: tool({
      description:
        'Perform browser history action (back, forward, or reload) on your target tab or the tab specified by tabId. Avoid reload unless the page is broken or the user explicitly asks; prefer continuing from the current page state.',
      inputSchema: z.object({
        action: z.enum(['back', 'forward', 'reload']),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_history',
          toolCallId,
          abortSignal,
          action: `浏览器历史操作：${input.action}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.history(browserOwnerKey, input.action, input.tabId)
          },
          summarize: (value) => (value.ok ? '浏览器历史操作完成' : '浏览器历史操作失败')
        })
      }
    }),
    browser_inspect: tool({
      description:
        'Primary structured page inspection tool powered by CDP Accessibility tree + DOM (pierces open Shadow DOM). Call this first on any page instead of taking screenshots. Returns `snapshot` (hierarchical ARIA tree with roles, names, states, values, and stable `ref=eN` handles for browser_click/browser_type/browser_paste), viewport/scroll metrics (`canScrollDown`, `scrollHeight`), and element counts. On large pages, pass `selector` to scope inspection to a specific container (e.g. "main", "[role=dialog]", "table") or `filter` to narrow by keyword instead of taking a screenshot. Set `includeText=true` only when raw body text is needed in addition to `snapshot`, and `includeHidden=true` only for collapsed menus or hidden inputs.',
      inputSchema: z.object({
        selector: z
          .string()
          .optional()
          .describe('Optional CSS selector to scope DOM inspection to a specific region (pierces open Shadow DOM).'),
        filter: z
          .string()
          .optional()
          .describe('Optional case-insensitive keyword to filter the accessibility snapshot and interactive elements.'),
        includeText: z.boolean().optional(),
        includeHidden: z.boolean().optional(),
        maxElements: z.number().int().min(1).max(160).optional(),
        maxChars: z.number().int().min(1000).max(20000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_inspect',
          toolCallId,
          abortSignal,
          action: input.selector
            ? `检查网页局部区域（${input.selector}）`
            : input.filter
              ? `检查网页内容（筛选：${input.filter}）`
              : '检查当前网页结构树与可交互元素',
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async (onOutput) => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const result = await browserController.inspect(browserOwnerKey, {
              selector: input.selector,
              filter: input.filter,
              includeText: input.includeText,
              includeHidden: input.includeHidden,
              maxElements: input.maxElements,
              maxChars: input.maxChars,
              tabId: input.tabId
            })
            if (result.ok) {
              const headerParts: string[] = []
              if (result.title) headerParts.push(result.title)
              if (result.url) headerParts.push(result.url)
              const metaParts: string[] = []
              if (result.viewport) {
                metaParts.push(
                  `视口 ${result.viewport.width}x${result.viewport.height} · scrollY=${result.viewport.scrollY}/${Math.max(0, result.viewport.scrollHeight - result.viewport.height)}`
                )
              }
              if (result.totalElements !== undefined) {
                metaParts.push(
                  `交互元素 ${result.elements?.length ?? 0}/${result.totalElements}`
                )
              }
              if (result.scopedSelector) metaParts.push(`范围 ${result.scopedSelector}`)
              if (result.filter) metaParts.push(`筛选 "${result.filter}"`)
              const lines: string[] = []
              if (headerParts.length > 0) lines.push(headerParts.join(' · '))
              if (metaParts.length > 0) lines.push(metaParts.join(' | '))
              if (result.snapshot) {
                lines.push('', result.snapshot)
              } else if (result.elements && result.elements.length > 0) {
                lines.push(
                  '',
                  ...result.elements.map(
                    (el) =>
                      `- ${el.role || el.tag}${el.name || el.text ? ` "${el.name || el.text}"` : ''} [ref=${el.ref}]`
                  )
                )
              }
              if (lines.length > 0) onOutput('stdout', lines.join('\n'))
            }
            return result
          },
          summarize: (value) =>
            value.ok
              ? 'title' in value && value.title
                ? `已检查页面：${value.title}`
                : 'url' in value && value.url
                  ? `已检查页面：${value.url}`
                  : '页面检查完成'
              : '检查网页失败'
        })
      },
      toModelOutput: ({ output }) => {
        if (!output.ok) {
          return {
            type: 'text',
            value: JSON.stringify({
              ok: false,
              error: 'error' in output ? output.error : '检查网页失败'
            })
          }
        }
        const inspect = output as {
          ok: true
          tabId?: string
          url?: string
          title?: string
          viewport?: {
            width: number
            height: number
            scrollX: number
            scrollY: number
            scrollWidth: number
            scrollHeight: number
            canScrollUp: boolean
            canScrollDown: boolean
          }
          snapshot?: string
          text?: string
          elements?: Array<{
            ref: string
            tag: string
            role?: string
            type?: string
            name?: string
            text: string
            placeholder?: string
            value?: string
            href?: string
            disabled?: boolean
            checked?: boolean
            selected?: boolean
          }>
          totalElements?: number
          truncatedElements?: boolean
          scopedSelector?: string
          filter?: string
        }
        const snapshot = inspect.snapshot ?? ''
        const elements = inspect.elements ?? []
        // Omit elements already represented by [ref=eN] in snapshot to avoid redundant token bloat.
        const extraElements = snapshot
          ? elements.filter((el) => !snapshot.includes(`ref=${el.ref}`))
          : elements
        const compactPayload: Record<string, unknown> = {
          ok: true,
          tabId: inspect.tabId,
          url: inspect.url,
          title: inspect.title,
          viewport: inspect.viewport,
          ...(inspect.scopedSelector ? { scopedSelector: inspect.scopedSelector } : {}),
          ...(inspect.filter ? { filter: inspect.filter } : {}),
          ...(inspect.totalElements !== undefined
            ? {
                interactiveCount: elements.length,
                totalInteractiveElements: inspect.totalElements,
                ...(inspect.truncatedElements
                  ? {
                      truncatedElements: true,
                      hint: '页面交互元素较多，可传入 selector 聚焦局部区域或 filter 关键词精确筛选，无需截图。'
                    }
                  : {})
              }
            : {}),
          ...(snapshot ? { snapshot } : {}),
          ...(inspect.text ? { text: inspect.text } : {}),
          ...(extraElements.length > 0 ? { elements: extraElements } : {})
        }
        return {
          type: 'text',
          value: JSON.stringify(compactPayload)
        }
      }
    }),
    browser_query: tool({
      description:
        'Structured DOM query tool (pierces open Shadow DOM) for targeted inspection without taking screenshots. Use this to count elements, extract table rows or list items, inspect HTML attributes, check element bounding boxes (`includeRect=true`), or verify computed CSS styles (`styles: ["display", "color", "background-color", "font-size", "overflow"]`). Always prefer browser_query over browser_screenshot for DOM/attribute/CSS/geometry checks.',
      inputSchema: z.object({
        selector: z.string().min(1).describe('CSS selector to query (pierces open Shadow DOM).'),
        attributes: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('Optional HTML attribute names to read from each matched element.'),
        styles: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('Optional computed CSS property names (e.g. "display", "color", "font-size", "position").'),
        includeRect: z
          .boolean()
          .optional()
          .describe('Set true to include bounding box {x, y, width, height} for layout/alignment verification.'),
        includeHidden: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        maxTextChars: z
          .number()
          .int()
          .min(50)
          .max(4000)
          .optional()
          .describe('Max characters of text per matched element (default 500, up to 4000).'),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_query',
          toolCallId,
          abortSignal,
          action: `查询网页元素 ${input.selector}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async (onOutput) => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const result = await browserController.query(browserOwnerKey, {
              selector: input.selector,
              attributes: input.attributes,
              styles: input.styles,
              includeRect: input.includeRect,
              includeHidden: input.includeHidden,
              limit: input.limit,
              maxTextChars: input.maxTextChars,
              tabId: input.tabId
            })
            if (result.ok && result.elements && result.elements.length > 0) {
              const lines = [
                `${result.selector} → 匹配 ${result.totalMatched ?? result.elements.length} 个元素`,
                ...result.elements.map((el) => {
                  const tags = [el.tag]
                  if (el.id) tags.push(`#${el.id}`)
                  if (el.ref) tags.push(`[ref=${el.ref}]`)
                  if (el.rect) tags.push(`rect(${el.rect.x},${el.rect.y},${el.rect.width}x${el.rect.height})`)
                  const textPart = el.text ? `: ${el.text.slice(0, 120)}` : ''
                  const stylePart = el.styles
                    ? ` { ${Object.entries(el.styles)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join('; ')} }`
                    : ''
                  return `- ${tags.join(' ')}${textPart}${stylePart}`
                })
              ]
              onOutput('stdout', lines.join('\n'))
            }
            return result
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '查询网页元素完成'
        })
      }
    }),
    browser_eval: tool({
      description:
        'Evaluate a JavaScript expression in your target embedded browser page (or the tab specified by tabId) to extract structured data (tables, lists, API docs, Shadow DOM text, or page state) in a single step instead of guessing many CSS selectors. A `helpers` argument with `querySelectorDeep(sel)` and `querySelectorAllDeep(sel)` is available. Read-only data extraction runs automatically; expressions that mutate the DOM, trigger network requests, or access storage require approval. Do not use it to force-click or mutate covered/hidden elements to bypass modals, loading masks, or other UI overlays.',
      inputSchema: z.object({
        expression: z
          .string()
          .min(1)
          .describe(
            'JavaScript expression or function body returning JSON-serializable data (e.g. "Array.from(document.querySelectorAll(\'a\')).map(a => ({ text: a.innerText.trim(), href: a.href }))").'
          ),
        maxResultChars: z.number().int().min(200).max(16000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const category = isMutatingBrowserEvalExpression(input.expression)
          ? 'mutation'
          : 'readonly'
        return executor.runGated({
          toolName: 'browser_eval',
          toolCallId,
          abortSignal,
          action: `执行页面脚本（${category === 'readonly' ? '只读提取' : '页面变更'}）`,
          reason: input.reason,
          category,
          hostAlias: '内嵌浏览器',
          audit: category === 'mutation',
          browserTargetTabId: input.tabId,
          execute: async (onOutput) => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const result = await browserController.evaluate(browserOwnerKey, {
              expression: input.expression,
              maxResultChars: input.maxResultChars,
              tabId: input.tabId
            })
            if (result.ok && result.formatted) {
              onOutput('stdout', result.formatted)
            }
            return result
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '页面脚本执行完成'
        })
      },
      toModelOutput: ({ output }) => {
        if (!output.ok) {
          return {
            type: 'text',
            value: JSON.stringify({
              ok: false,
              error: 'error' in output ? output.error : '页面脚本执行失败'
            })
          }
        }
        const evalResult = output as {
          ok: true
          tabId?: string
          url?: string
          title?: string
          formatted?: string
          truncated?: boolean
        }
        return {
          type: 'text',
          value: JSON.stringify({
            ok: true,
            tabId: evalResult.tabId,
            url: evalResult.url,
            title: evalResult.title,
            ...(evalResult.truncated ? { truncated: true } : {}),
            result: evalResult.formatted ?? ''
          })
        }
      }
    }),
    browser_click: tool({
      description:
        'Click an element in your target embedded browser page (or the tab specified by tabId). Prefer ref from browser_inspect; selector or visible text are also accepted. Check the topmost visible UI layer first: do not click elements covered by a modal, backdrop, loading mask, dropdown, or sticky overlay even if they exist in the DOM; resolve the visible overlay first.',
      inputSchema: z.object({
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string().optional(),
        button: z.enum(['left', 'right', 'middle']).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const targetMeta = browserController
          ? await browserController.describeTarget(browserOwnerKey, {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              tabId: input.tabId
            })
          : null
        const targetDisplay = targetMeta?.label
          ? `「${targetMeta.label.slice(0, 48)}」${targetMeta.ariaExpanded !== undefined ? '（展开/折叠）' : targetMeta.tag === 'a' ? '（链接）' : ''}`
          : input.ref || input.selector || input.text || ''
        return executor.runGated({
          toolName: 'browser_click',
          toolCallId,
          abortSignal,
          action: `点击网页元素 ${targetDisplay}`.trim(),
          reason: input.reason,
          category: targetMeta?.isBenignNavigation ? 'readonly' : 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.click(browserOwnerKey, {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              button: input.button,
              clickCount: input.clickCount,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '点击网页元素完成'
        })
      }
    }),
    browser_type: tool({
      description:
        'Fill an input, textarea, or contenteditable element in your target tab (or the tab specified by tabId) through the structured page model. Set clear=true to replace existing content, pressEnter=true to submit. This does not activate the desktop window.',
      inputSchema: z.object({
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string(),
        clear: z.boolean().optional(),
        pressEnter: z.boolean().optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_type',
          toolCallId,
          abortSignal,
          action: `向网页输入 ${input.text.length} 个字符`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.typeText(browserOwnerKey, {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              clear: input.clear,
              pressEnter: input.pressEnter,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '网页输入完成'
        })
      }
    }),
    browser_press_key: tool({
      description:
        'Send a keyboard key (including arrow keys, Enter, Escape, Tab, Backspace, Delete, Home, End) with optional modifiers to your target tab or the tab specified by tabId.',
      inputSchema: z.object({
        key: z.string().min(1),
        modifiers: z.array(z.string()).optional(),
        repeat: z.number().int().min(1).max(50).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_press_key',
          toolCallId,
          abortSignal,
          action: `浏览器按键 ${input.key}${
            input.modifiers?.length ? ` + ${input.modifiers.join('+')}` : ''
          }`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.pressKey(browserOwnerKey, {
              key: input.key,
              modifiers: input.modifiers,
              repeat: input.repeat,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '浏览器按键完成'
        })
      }
    }),
    browser_copy: tool({
      description:
        'Copy the current selection (or focused page selection) from your target embedded browser page (or the tab specified by tabId) and return the copied text.',
      inputSchema: z.object({
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_copy',
          toolCallId,
          abortSignal,
          action: '复制网页选中文本',
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.copy(browserOwnerKey, input.tabId)
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '复制网页内容完成'
        })
      }
    }),
    browser_paste: tool({
      description:
        'Paste clipboard content (or provided text) into the focused element of your target tab (or the tab specified by tabId). Optionally press Enter afterwards.',
      inputSchema: z.object({
        text: z.string().optional(),
        ref: z.string().optional(),
        selector: z.string().optional(),
        pressEnter: z.boolean().optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_paste',
          toolCallId,
          abortSignal,
          action: `粘贴到网页${input.text !== undefined ? `（${input.text.length} 字符）` : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.paste(browserOwnerKey, {
              text: input.text,
              ref: input.ref,
              selector: input.selector,
              pressEnter: input.pressEnter,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '粘贴到网页完成'
        })
      }
    }),
    browser_scroll: tool({
      description:
        'Scroll your target embedded browser page (or the tab specified by tabId) up, down, left, or right. Returns updated viewport scroll metrics (`scrollY`, `scrollHeight`, `canScrollDown`). Call browser_inspect afterwards to read newly revealed content; never take a screenshot just to see scroll results.',
      inputSchema: z.object({
        direction: z.enum(['up', 'down', 'left', 'right']),
        amount: z.number().int().min(20).max(5000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_scroll',
          toolCallId,
          abortSignal,
          action: `网页向${input.direction}滚动${input.amount ? ` ${input.amount}px` : ''}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.scroll(browserOwnerKey, {
              direction: input.direction,
              amount: input.amount,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '网页滚动完成'
        })
      }
    }),
    browser_wait_for: tool({
      description:
        'Wait for page text or a CSS selector in your target tab (or the tab specified by tabId). For selectors, state controls the condition: attached, visible, enabled, or stable. If neither text nor selector is provided, wait briefly without inspecting a screenshot.',
      inputSchema: z.object({
        text: z.string().optional(),
        selector: z.string().optional(),
        state: z.enum(['attached', 'visible', 'enabled', 'stable']).optional(),
        timeoutMs: z.number().int().min(100).max(30_000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_wait_for',
          toolCallId,
          abortSignal,
          action: `等待网页条件${input.selector ? `（${input.selector}）` : input.text ? `（${input.text}）` : ''}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.waitFor(browserOwnerKey, {
              text: input.text,
              selector: input.selector,
              state: input.state,
              timeoutMs: input.timeoutMs,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '等待网页完成'
        })
      }
    }),
    browser_screenshot: tool({
      description:
        'LAST-RESORT visual tool (high latency and token cost). Requires calling browser_inspect on the current page first (direct calls without prior browser_inspect are rejected). Use ONLY when pixel-level visual inspection is strictly unavoidable (canvas rendering, raster charts/graphs, image content, or complex visual regressions that cannot be verified with browser_inspect or browser_query). NEVER use for reading text, discovering buttons/links/forms, checking tables/lists, verifying scroll results, or reading basic CSS/bounding-box values (use browser_inspect and browser_query instead).',
      inputSchema: z.object({
        purpose: z.enum(['layout', 'canvas', 'chart', 'image', 'css']),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const result = await executor.runGated({
          toolName: 'browser_screenshot',
          toolCallId,
          abortSignal,
          action: `截取当前网页画面（${input.purpose}）`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.screenshot(browserOwnerKey, input.tabId, input.purpose)
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '网页截图完成'
        })
        if (result.ok && 'imageBase64' in result && typeof result.imageBase64 === 'string') {
          executor.queueModelImage(result.imageBase64, 'image/png')
        }
        return result
      },
      toModelOutput: ({ output }) => {
        if (!output.ok) {
          return {
            type: 'text',
            value: JSON.stringify({
              ok: false,
              error: 'error' in output ? output.error : '截图失败'
            })
          }
        }
        const base: Record<string, unknown> = {
          ok: true,
          tabId: 'tabId' in output ? output.tabId : undefined,
          path: 'path' in output ? output.path : undefined,
          url: 'url' in output ? output.url : undefined,
          title: 'title' in output ? output.title : undefined,
          width: 'width' in output ? output.width : undefined,
          height: 'height' in output ? output.height : undefined,
          bytes: 'bytes' in output ? output.bytes : undefined,
          summary: 'summary' in output ? output.summary : undefined,
          imageWillBeAttached:
            'imageBase64' in output && typeof output.imageBase64 === 'string'
        }
        const imageBase64 =
          'imageBase64' in output && typeof output.imageBase64 === 'string'
            ? output.imageBase64
            : undefined
        if (!imageBase64) {
          return { type: 'text', value: JSON.stringify(base) }
        }
        return {
          type: 'text',
          value: JSON.stringify({
            ...base,
            note: '截图已保存，并会在下一条用户消息中作为图像提供，请直接查看图像。'
          })
        }
      }
    }),
    browser_release_control: tool({
      description:
        'Release the manual browser control lock so the user can interact with the embedded webpage again. Call this when you finish operating the page or need the user to take over (for example login, CAPTCHA, or manual confirmation). Pass reveal=true (and optional highlightRef/highlightSelector + highlightLabel) when you want to expand the right panel and flash-highlight a specific DOM element for the user.',
      inputSchema: z.object({
        reason: z.string().optional(),
        tabId: z.string().optional(),
        ...browserRevealFields,
        highlightRef: z
          .string()
          .optional()
          .describe('Optional element ref from browser_inspect to highlight with a flashing border.')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_release_control',
          toolCallId,
          abortSignal,
          action: '释放网页控制权',
          reason: input.reason?.trim() || 'Agent 已完成或暂停网页操作，恢复用户交互',
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            browserController.releaseAgentControlForThread(executor.deps.threadId)
            if (input.reveal || input.highlightRef || input.highlightSelector) {
              const revealed = await browserController.revealTab(browserOwnerKey, {
                tabId: input.tabId,
                highlightRef: input.highlightRef,
                highlightSelector: input.highlightSelector,
                highlightLabel: input.highlightLabel
              })
              return {
                ok: true,
                summary: revealed.highlighted
                  ? '已释放网页控制权并展开高亮目标元素'
                  : '已释放网页控制权并展开右侧面板'
              }
            }
            return { ok: true, summary: '已释放网页控制权' }
          },
          summarize: (value) =>
            value.ok ? value.summary || '已释放网页控制权' : '释放网页控制权失败'
        })
      }
    })
  }

  const subAgentTools: ToolSet =
    options.allowSubAgents !== false && subAgentManager
      ? {
          list_available_models: tool({
            description:
              'List available LLM models configured in GGTerm2 so you can choose an appropriate modelId and reasoningEffort when spawning or messaging a subagent.',
            inputSchema: z.object({}),
            execute: async () => {
              const parentCtx = executor.getSubAgentParentContext()
              if (!parentCtx) {
                return { ok: false, error: '当前运行环境未启用子代理模型配置' }
              }
              return {
                ok: true,
                currentMainModelId: parentCtx.modelDefaults.modelId,
                currentReasoningEffort: parentCtx.modelDefaults.reasoningEffort,
                models: subAgentManager.listAvailableModels(parentCtx.modelDefaults)
              }
            }
          }),
          spawn_subagent: tool({
            description:
              'Delegate an independent, parallelizable, or host-scoped task to a real subagent with its own tool loop and optional model override. Use mode="wait" (default) to await its result (multiple wait calls in the same step execute in parallel) or mode="background" to run asynchronously and check/message it later.',
            inputSchema: z.object({
              title: z.string().min(1).describe('Short Chinese title describing the subagent task.'),
              role: z
                .string()
                .optional()
                .describe('Optional job-title role, e.g. "日志排查专家" or "节点巡检代理".'),
              task: z
                .string()
                .min(1)
                .describe('Clear, self-contained task brief and expected deliverable.'),
              hostIds: z
                .array(z.string().min(1))
                .optional()
                .describe(
                  'Optional subset of authorized session hostIds for this subagent. Defaults to all authorized session hosts.'
                ),
              modelId: z
                .string()
                .optional()
                .describe(
                  'Optional model ID or label (from list_available_models) to assign to this subagent. Defaults to the main agent model.'
                ),
              reasoningEffort: z
                .string()
                .optional()
                .describe('Optional reasoning effort level for this subagent.'),
              mode: z
                .enum(['wait', 'background'])
                .optional()
                .describe(
                  'wait (default): run until finished or asking a question; background: launch asynchronously and return runId immediately.'
                )
            }),
            execute: async (input) => {
              const parentCtx = executor.getSubAgentParentContext()
              if (!parentCtx) {
                return { ok: false, error: '当前运行环境未启用子代理能力' }
              }
              return subAgentManager.spawn(parentCtx, {
                title: input.title,
                role: input.role,
                task: input.task,
                hostIds: input.hostIds,
                modelId: input.modelId,
                reasoningEffort: input.reasoningEffort,
                mode: input.mode ?? 'wait'
              })
            }
          }),
          message_subagent: tool({
            description:
              'Send a follow-up instruction, steering update, or answer to an existing subagent (running, waiting for reply, or completed). Continues the subagent conversation in place and optionally switches its model.',
            inputSchema: z.object({
              runId: z.string().min(1).describe('Target subagent runId returned by spawn_subagent.'),
              message: z.string().min(1).describe('Instruction, context, or answer to send.'),
              waitForReply: z
                .boolean()
                .optional()
                .describe('Default true: wait for the subagent to finish its reply; false: send asynchronously.'),
              modelId: z
                .string()
                .optional()
                .describe('Optional new model ID or label to switch this subagent to.'),
              reasoningEffort: z.string().optional()
            }),
            execute: async (input) => {
              const parentCtx = executor.getSubAgentParentContext()
              if (!parentCtx) {
                return { ok: false, error: '当前运行环境未启用子代理能力' }
              }
              return subAgentManager.sendMessageToSubAgent(parentCtx, {
                runId: input.runId,
                message: input.message,
                waitForReply: input.waitForReply,
                modelId: input.modelId,
                reasoningEffort: input.reasoningEffort
              })
            }
          }),
          list_subagents: tool({
            description:
              'List all subagents in the current thread along with their assigned model, status, progress steps, recent messages, and result summary.',
            inputSchema: z.object({}),
            execute: async () => {
              const runs = subAgentManager.listRuns(executor.deps.threadId)
              return {
                ok: true,
                count: runs.length,
                runs: runs.map((run) => ({
                  runId: run.id,
                  title: run.title,
                  role: run.role,
                  hostAlias: run.hostAlias,
                  modelId: run.modelId,
                  modelLabel: run.modelLabel,
                  status: run.status,
                  resultSummary: run.resultSummary,
                  steps: run.steps.slice(-8),
                  messages: (run.messages ?? []).slice(-8)
                }))
              }
            }
          }),
          wait_subagents: tool({
            description:
              'Wait for specified (or all running) background subagents in the current thread to complete or ask a question, then return their results and messages.',
            inputSchema: z.object({
              runIds: z.array(z.string().min(1)).optional(),
              timeoutMs: z.number().int().min(1000).max(300000).optional()
            }),
            execute: async (input) => {
              return subAgentManager.waitForSubAgents(
                executor.deps.threadId,
                input.runIds,
                input.timeoutMs
              )
            }
          }),
          stop_subagent: tool({
            description: 'Abort and stop a running or paused subagent cleanly.',
            inputSchema: z.object({
              runId: z.string().min(1),
              reason: z.string().optional()
            }),
            execute: async (input) => {
              return subAgentManager.stopSubAgent(
                executor.deps.threadId,
                input.runId,
                input.reason
              )
            }
          })
        }
      : {}

  const registerSkill = async (path: string): Promise<boolean> => {
    const settings = executor.deps.db.getSettings()
    const skills = await normalizeSkillReferencesForStorage({
      ...settings,
      skills: [...(settings.skills ?? []), { path, enabled: true }]
    })
    executor.deps.db.saveSettings({ skills })
    executor.notifyDataChanged('all')
    return true
  }

  const skillTools: ToolSet = {
    skill_list: tool({
      description:
        'List metadata for skills enabled in the current workspace (skillId, name, description, source). Match by name/description, then call skill_read with the exact skillId to load the full SKILL.md before following its instructions. Path is included only for managed-skill editing.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'skill_list',
          toolCallId,
          abortSignal,
          action: '读取已启用技能列表',
          reason: '检查当前会话可用的技能',
          category: 'readonly',
          hostAlias: '技能',
          audit: false,
          execute: async () => {
            const skills = await getEnabledSkills(executor.deps.db.getSettings())
            return {
              ok: true,
              skills: skills.map((skill) => ({
                skillId: skill.id,
                name: skill.name,
                description: skill.description,
                path: skill.path,
                managed: skill.managed,
                imported: skill.imported
              }))
            }
          },
          summarize: (value) =>
            value.ok && 'skills' in value
              ? `共 ${Array.isArray(value.skills) ? value.skills.length : 0} 个已启用技能`
              : '读取技能列表失败'
        })
      }
    }),
    skill_read: tool({
      description:
        'Load the full SKILL.md for an enabled skill using the exact skillId from the runtime context or skill_list. Use progressive disclosure: load the main SKILL.md first, then pass a relative file path inside the skill directory only when its references, scripts, or assets are needed.',
      inputSchema: z.object({
        skillId: z
          .string()
          .trim()
          .min(1)
          .describe('Exact skillId shown in runtime context or returned by skill_list'),
        file: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Optional relative path inside the skill directory for bundled resources')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'skill_read',
          toolCallId,
          abortSignal,
          action: `读取技能 ${input.skillId}${input.file ? ` / ${input.file}` : ''}`,
          reason: '按需加载技能说明或技能目录内的参考文件',
          category: 'readonly',
          hostAlias: '技能',
          audit: false,
          execute: async () =>
            readSkillContent(executor.deps.db.getSettings(), input.skillId, input.file),
          summarize: (value) =>
            value.ok && 'name' in value
              ? `已读取技能 ${String(value.name ?? '')}`
              : '读取技能失败'
        })
      }
    }),
    skill_write: tool({
      description:
        'Create or update a concise local GGTerm2 skill. Use when the user asks to create, edit, or turn a repeatable workflow into a skill. Keep it short and operational: provide a clear one-line description, brief purpose, concrete trigger conditions, 3-8 short steps, and only essential guardrails. The tool writes a concise SKILL.md in the app-managed skills directory, generates frontmatter automatically, and enables newly created skills. For edits, call skill_list or skill_read first and pass the existing managed skill directory as path.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(80).describe('Concise skill name'),
        description: z
          .string()
          .trim()
          .min(1)
          .max(400)
          .describe('One-sentence description of what the skill does and when to trigger it'),
        purpose: z
          .string()
          .trim()
          .min(1)
          .max(400)
          .describe('Brief goal of the skill in one or two sentences'),
        whenToUse: z
          .array(z.string().trim().min(1).max(240))
          .min(1)
          .max(6)
          .describe('Concrete trigger conditions; keep each item short'),
        steps: z
          .array(z.string().trim().min(1).max(240))
          .min(1)
          .max(8)
          .describe('Ordered workflow steps, each a short actionable sentence'),
        guardrails: z
          .array(z.string().trim().min(1).max(240))
          .max(5)
          .optional()
          .describe('Only essential must/never constraints'),
        path: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Existing managed skill directory to update; omit to create a new skill'),
        reason: z.string().trim().min(1).max(200)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const content = buildConciseSkillContent(input)
        if (content.length > 4000) {
          return {
            ok: false,
            error: '技能内容过长，请压缩目标、步骤和注意事项'
          } satisfies ToolFailure
        }
        const updating = Boolean(input.path)
        return executor.runGated({
          toolName: 'skill_write',
          toolCallId,
          abortSignal,
          action: `${updating ? '编辑' : '创建'}技能「${input.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '技能',
          audit: false,
          execute: async () => {
            const result = updating
              ? await updateManagedSkill({
                  path: input.path!,
                  name: input.name,
                  description: input.description,
                  content
                })
              : await createManagedSkill({
                  name: input.name,
                  description: input.description,
                  content
                })
            if (!result.ok || !result.path) {
              return {
                ok: false,
                error: result.error ?? (updating ? '更新技能失败' : '创建技能失败')
              }
            }
            const enabled = await registerSkill(result.path)
            return {
              ok: true,
              path: result.path,
              name: input.name,
              description: input.description,
              content,
              created: !updating,
              enabled
            }
          },
          summarize: (value) =>
            value.ok && 'name' in value
              ? `${value.created ? '已创建' : '已更新'}技能 ${String(value.name ?? '')}`
              : `${updating ? '更新' : '创建'}技能失败`
        })
      }
    }),
    skill_install: tool({
      description:
        'Import and enable a skill from an HTTPS Git repository such as GitHub or GitLab. Use when the user provides a repository URL and asks to install/import a skill. The repository can contain a root SKILL.md, a single nested skill, or multiple skills. If multiple skills are found, omit path first to receive available skill paths, then call again with the chosen relative path. Supports optional branch/tag via ref.',
      inputSchema: z.object({
        repoUrl: z
          .string()
          .trim()
          .min(1)
          .describe('HTTPS Git repository URL, e.g. https://github.com/owner/repo'),
        path: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Relative skill directory inside the repository containing SKILL.md'),
        ref: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Optional branch or tag to clone'),
        reason: z.string().trim().min(1).max(200)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'skill_install',
          toolCallId,
          abortSignal,
          action: `从仓库导入技能 ${input.repoUrl}${input.path ? ` / ${input.path}` : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '技能',
          audit: false,
          execute: async () => {
            const result = await installSkillFromRepository({
              repoUrl: input.repoUrl,
              path: input.path,
              ref: input.ref,
              abortSignal
            })
            if (!result.ok || !result.installed || !result.path) {
              return result
            }
            const enabled = await registerSkill(result.path)
            return {
              ...result,
              enabled
            }
          },
          summarize: (value) => {
            if (value.ok && value.installed && 'name' in value) {
              return `已导入技能 ${String(value.name ?? '')}`
            }
            if (value.ok && 'available' in value && Array.isArray(value.available)) {
              return `仓库包含 ${value.available.length} 个技能，请指定 path`
            }
            return '导入技能失败'
          }
        })
      }
    })
  }

  const mcpManagementTools: ToolSet = {
    list_mcp_servers: tool({
      description:
        'List external MCP servers configured in GGTerm2. Returns transport, endpoint/command, enabled state, and header/env field names without exposing saved secret values.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_mcp_servers',
          toolCallId,
          abortSignal,
          action: '读取外部 MCP 服务配置',
          reason: '查看当前已配置的 MCP 服务，以便添加、修改或排查',
          category: 'readonly',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const servers = executor.deps.db
              .getSettings()
              .mcpClients.map(summarizeMcpServerForAgent)
            return { ok: true, total: servers.length, servers }
          },
          summarize: (value) =>
            `共 ${Array.isArray(value.servers) ? value.servers.length : 0} 个 MCP 服务`
        })
      }
    }),
    create_mcp_server: tool({
      description:
        'Create and enable an external MCP server configuration. Supports Streamable HTTP (`http`), `sse`, and local `stdio`. If transport is omitted, infer http when url is provided or stdio when only command is provided. Omit headers/env only when not needed; saved header/env values are never returned. By default the connection is tested after saving. Newly added MCP tools become callable on the next conversation turn, not in the current turn.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe('Display name for the MCP server'),
        enabled: z.boolean().optional().describe('Whether the server is enabled; defaults to true'),
        transport: z.enum(['http', 'sse', 'stdio']).optional(),
        url: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('HTTP or HTTPS endpoint for http/sse transport'),
        headers: z
          .record(z.string(), z.string())
          .optional()
          .describe('HTTP headers, such as Authorization. Values are stored but never echoed back.'),
        command: z.string().trim().min(1).optional().describe('Executable for stdio transport'),
        args: z.array(z.string()).optional().describe('Arguments for the stdio command'),
        env: z
          .record(z.string(), z.string())
          .optional()
          .describe('Environment variables for stdio. Values are stored but never echoed back.'),
        verify: z
          .boolean()
          .optional()
          .describe('Test the connection after saving; defaults to true'),
        reason: z.string().trim().min(1).max(300)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const transport: McpTransport =
          input.transport ??
          (input.command?.trim() && !input.url?.trim() ? 'stdio' : 'http')
        const id = `mcp-${randomUUID().slice(0, 8)}`
        const common = {
          id,
          name: input.name.trim(),
          enabled: input.enabled ?? true,
          transport
        }
        const config: McpServerConfig =
          transport === 'stdio'
            ? {
                ...common,
                command: input.command?.trim() ?? '',
                args: normalizeMcpArgs(input.args) ?? [],
                env: normalizeMcpStringMap(input.env) ?? {}
              }
            : {
                ...common,
                url: input.url?.trim() ?? '',
                headers: normalizeMcpStringMap(input.headers) ?? {}
              }
        const validationError = validateMcpServerConfig(config)
        if (validationError) return { ok: false, error: validationError } satisfies ToolFailure
        const existing = executor.deps.db.getSettings().mcpClients
        if (
          existing.some(
            (server) => server.name.trim().toLowerCase() === config.name.toLowerCase()
          )
        ) {
          return {
            ok: false,
            error: `已存在同名 MCP 服务「${config.name}」，请改用 update_mcp_server`
          } satisfies ToolFailure
        }
        const shouldVerify = input.verify ?? true
        return executor.runGated({
          toolName: 'create_mcp_server',
          toolCallId,
          abortSignal,
          action: `添加 MCP 服务「${config.name}」(${describeMcpServerTarget(config)})`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const latest = executor.deps.db.getSettings()
            if (
              latest.mcpClients.some(
                (server) => server.name.trim().toLowerCase() === config.name.toLowerCase()
              )
            ) {
              return {
                ok: false,
                error: `已存在同名 MCP 服务「${config.name}」`
              }
            }
            const saved = executor.deps.db.saveSettings({
              mcpClients: [...latest.mcpClients, config]
            })
            executor.deps.mcpClientManager?.syncConfigs(saved.mcpClients)
            executor.notifyDataChanged('all')
            const connectionTest = shouldVerify
              ? await testMcpServerConnection(config)
              : undefined
            return {
              ok: true,
              server: summarizeMcpServerForAgent(config),
              ...(connectionTest ? { connectionTest } : {}),
              message:
                connectionTest && !connectionTest.ok
                  ? `配置已保存并启用，但连接测试失败：${connectionTest.error ?? '未知错误'}。新增工具将在下一轮对话中加载。`
                  : 'MCP 服务配置已保存并启用；新增工具将在下一轮对话中加载。'
            }
          },
          summarize: (value) =>
            value.ok && 'server' in value
              ? value.connectionTest && !value.connectionTest.ok
                ? `已保存 MCP 服务 ${value.server.name}，连接测试失败`
                : `已添加 MCP 服务 ${value.server.name}`
              : '添加 MCP 服务失败'
        })
      }
    }),
    update_mcp_server: tool({
      description:
        'Update an existing external MCP server by serverId or enable/disable it. Omitted fields preserve current values. When headers or env are provided they replace that entire map; omit them to keep saved secret values. Set verify=true to test the connection after saving.',
      inputSchema: z.object({
        serverId: z.string().trim().min(1),
        name: z.string().trim().min(1).max(100).optional(),
        enabled: z.boolean().optional(),
        transport: z.enum(['http', 'sse', 'stdio']).optional(),
        url: z.string().trim().min(1).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        command: z.string().trim().min(1).optional(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
        verify: z.boolean().optional(),
        reason: z.string().trim().min(1).max(300)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const settings = executor.deps.db.getSettings()
        const current = settings.mcpClients.find((server) => server.id === input.serverId)
        if (!current) {
          return {
            ok: false,
            error: `MCP 服务不存在：${input.serverId}`
          } satisfies ToolFailure
        }
        const name = input.name?.trim() ?? current.name
        if (
          settings.mcpClients.some(
            (server) =>
              server.id !== current.id &&
              server.name.trim().toLowerCase() === name.toLowerCase()
          )
        ) {
          return {
            ok: false,
            error: `已存在同名 MCP 服务「${name}」`
          } satisfies ToolFailure
        }
        const transport = input.transport ?? current.transport
        const common = {
          id: current.id,
          name,
          enabled: input.enabled ?? current.enabled,
          transport
        }
        const next: McpServerConfig =
          transport === 'stdio'
            ? {
                ...common,
                command:
                  input.command !== undefined
                    ? input.command.trim()
                    : current.transport === 'stdio'
                      ? current.command ?? ''
                      : '',
                args:
                  input.args !== undefined
                    ? normalizeMcpArgs(input.args) ?? []
                    : current.transport === 'stdio'
                      ? [...(current.args ?? [])]
                      : [],
                env:
                  input.env !== undefined
                    ? normalizeMcpStringMap(input.env) ?? {}
                    : current.transport === 'stdio'
                      ? { ...(current.env ?? {}) }
                      : {}
              }
            : {
                ...common,
                url:
                  input.url !== undefined
                    ? input.url.trim()
                    : current.transport !== 'stdio'
                      ? current.url ?? ''
                      : '',
                headers:
                  input.headers !== undefined
                    ? normalizeMcpStringMap(input.headers) ?? {}
                    : current.transport !== 'stdio'
                      ? { ...(current.headers ?? {}) }
                      : {}
              }
        const validationError = validateMcpServerConfig(next)
        if (validationError) return { ok: false, error: validationError } satisfies ToolFailure
        const shouldVerify = input.verify === true
        return executor.runGated({
          toolName: 'update_mcp_server',
          toolCallId,
          abortSignal,
          action: `${next.enabled ? '更新' : '停用'} MCP 服务「${next.name}」(${describeMcpServerTarget(next)})`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const latest = executor.deps.db.getSettings()
            if (!latest.mcpClients.some((server) => server.id === current.id)) {
              return { ok: false, error: `MCP 服务不存在：${current.id}` }
            }
            const saved = executor.deps.db.saveSettings({
              mcpClients: latest.mcpClients.map((server) =>
                server.id === current.id ? next : server
              )
            })
            executor.deps.mcpClientManager?.syncConfigs(saved.mcpClients)
            executor.notifyDataChanged('all')
            const connectionTest = shouldVerify
              ? await testMcpServerConnection(next)
              : undefined
            return {
              ok: true,
              server: summarizeMcpServerForAgent(next),
              ...(connectionTest ? { connectionTest } : {}),
              message:
                connectionTest && !connectionTest.ok
                  ? `配置已保存，但连接测试失败：${connectionTest.error ?? '未知错误'}`
                  : 'MCP 服务配置已更新并生效'
            }
          },
          summarize: (value) =>
            value.ok && 'server' in value
              ? value.connectionTest && !value.connectionTest.ok
                ? `已更新 MCP 服务 ${value.server.name}，连接测试失败`
                : `已更新 MCP 服务 ${value.server.name}`
              : '更新 MCP 服务失败'
        })
      }
    }),
    delete_mcp_server: tool({
      description:
        'Delete an external MCP server configuration by serverId. Its MCP tools stop being available on the next conversation turn.',
      inputSchema: z.object({
        serverId: z.string().trim().min(1),
        reason: z.string().trim().min(1).max(300)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const current = executor.deps.db
          .getSettings()
          .mcpClients.find((server) => server.id === input.serverId)
        if (!current) {
          return {
            ok: false,
            error: `MCP 服务不存在：${input.serverId}`
          } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_mcp_server',
          toolCallId,
          abortSignal,
          action: `删除 MCP 服务「${current.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const latest = executor.deps.db.getSettings()
            if (!latest.mcpClients.some((server) => server.id === current.id)) {
              return { ok: false, error: `MCP 服务不存在：${current.id}` }
            }
            const saved = executor.deps.db.saveSettings({
              mcpClients: latest.mcpClients.filter((server) => server.id !== current.id)
            })
            executor.deps.mcpClientManager?.syncConfigs(saved.mcpClients)
            executor.notifyDataChanged('all')
            return {
              ok: true,
              deleted: summarizeMcpServerForAgent(current),
              message: 'MCP 服务已删除；其工具将在下一轮对话中不再可用'
            }
          },
          summarize: (value) =>
            value.ok && 'deleted' in value
              ? `已删除 MCP 服务 ${value.deleted.name}`
              : '删除 MCP 服务失败'
        })
      }
    }),
    test_mcp_server: tool({
      description:
        'Test a saved external MCP server connection by serverId and return discovered tool names and server info.',
      inputSchema: z.object({
        serverId: z.string().trim().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const current = executor.deps.db
          .getSettings()
          .mcpClients.find((server) => server.id === input.serverId)
        if (!current) {
          return {
            ok: false,
            error: `MCP 服务不存在：${input.serverId}`
          } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'test_mcp_server',
          toolCallId,
          abortSignal,
          action: `测试 MCP 服务「${current.name}」`,
          reason: '验证 MCP 服务地址和认证配置是否可用',
          category: 'readonly',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const result = await testMcpServerConnection(current)
            return {
              ...result,
              server: summarizeMcpServerForAgent(current)
            }
          },
          summarize: (value) =>
            value.ok ? `MCP 服务 ${current.name} 连接正常` : `MCP 服务 ${current.name} 连接失败`
        })
      }
    })
  }

  const portForwardTools: ToolSet = {
    list_port_forwards: tool({
      description:
        'List active or failed TCP port forwarding mappings in GGTerm2. Only mappings belonging to hosts authorized in the current session are returned. Pass hostId to filter a specific authorized host.',
      inputSchema: z.object({
        hostId: z.string().trim().min(1).optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const manager = executor.deps.portForwardManager
        if (!manager) {
          return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
        }
        if (input.hostId) {
          const host = requireAuthorizedHost(executor, input.hostId)
          if (isFailure(host)) return host
        }
        return executor.runGated({
          toolName: 'list_port_forwards',
          toolCallId,
          abortSignal,
          action: '读取端口转发映射',
          reason: '检查当前运行中的端口映射',
          category: 'readonly',
          hostAlias: '端口转发',
          audit: false,
          execute: async () => {
            const forwards = manager
              .list()
              .filter((item) => item.status !== 'stopped')
              .filter((item) => executor.isHostAuthorized(item.hostId))
              .filter((item) => !input.hostId || item.hostId === input.hostId)
            return { ok: true, total: forwards.length, forwards }
          },
          summarize: (value) =>
            value.ok && 'total' in value ? `共 ${value.total} 个端口映射` : '读取端口映射失败'
        })
      }
    }),
    create_port_forward: tool({
      description:
        'Create a TCP port forwarding mapping on an authorized SSH host. direction="local" listens on this computer and forwards connections through the SSH host to targetHost:targetPort as seen from that host (ssh -L). direction="remote" makes the SSH host listen on bindAddress:bindPort and forward incoming connections to targetHost:targetPort reachable from this computer (ssh -R). Use 127.0.0.1 for bindAddress unless the user explicitly wants LAN exposure. Optionally set a short name describing what the mapping is used for. The mapping stays active until closed or the app exits.',
      inputSchema: z.object({
        hostId: z
          .string()
          .trim()
          .min(1)
          .describe('Authorized SSH host ID that carries the tunnel.'),
        name: z
          .string()
          .trim()
          .max(100)
          .optional()
          .describe('Optional short rule name describing what this forwarding is used for.'),
        direction: z
          .enum(['local', 'remote'])
          .describe('local = local listener to remote target; remote = remote listener to local target.'),
        bindAddress: z
          .string()
          .trim()
          .min(1)
          .max(255)
          .optional()
          .describe('Listener address (default 127.0.0.1). Use 0.0.0.0 only when explicitly requested.'),
        bindPort: z.number().int().min(1).max(65535).describe('Listener port.'),
        targetHost: z
          .string()
          .trim()
          .min(1)
          .max(255)
          .describe('Target host resolved from the side that receives the forwarded connection.'),
        targetPort: z.number().int().min(1).max(65535).describe('Target port.'),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const manager = executor.deps.portForwardManager
        if (!manager) {
          return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
        }
        const host = requireAuthorizedHost(executor, input.hostId, input.accountId)
        if (isFailure(host)) return host
        const secret = executor.resolveSecretForUse(input.secretId, host.id)
        if (isFailure(secret)) return secret
        const normalized = normalizePortForwardInput(input)
        if (!normalized.ok) return normalized satisfies ToolFailure
        const value = normalized.value
        const preview = {
          ...value,
          hostAlias: host.alias
        }
        const endpoint = formatPortForwardEndpoint(value.bindAddress, value.bindPort)
        const target = formatPortForwardEndpoint(value.targetHost, value.targetPort)
        const commandText = `ssh ${
          value.direction === 'local' ? '-L' : '-R'
        } ${endpoint}:${target} ${host.alias}`
        return executor.runGated({
          toolName: 'create_port_forward',
          toolCallId,
          abortSignal,
          action: `创建端口映射（${describePortForwardDirection(value.direction)}）`,
          summary: describePortForward(preview),
          commandText,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            manager.create(
              host,
              {
                ...value,
                ...(input.name?.trim() ? { name: input.name.trim() } : {}),
                ...(input.addressId ? { addressId: input.addressId } : {}),
                ...(input.accountId ? { accountId: input.accountId } : {}),
                ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
                ...(input.direct !== undefined ? { direct: input.direct } : {})
              },
              executor.listAllHosts(),
              input.connectTimeoutMs,
              secret.secretOverride
            ),
          summarize: (result) =>
            result.ok && 'forward' in result && result.forward
              ? `已创建端口映射 ${describePortForward(result.forward)}`
              : '创建端口映射失败'
        })
      }
    }),
    update_port_forward: tool({
      description:
        'Update the display name/description of an existing TCP port forwarding mapping. Pass an empty name to clear it. This does not restart or interrupt the tunnel.',
      inputSchema: z.object({
        forwardId: z.string().min(1),
        name: z
          .string()
          .trim()
          .max(100)
          .describe('New rule name describing what the mapping is used for. Pass an empty string to clear the name.'),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const manager = executor.deps.portForwardManager
        if (!manager) {
          return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
        }
        const forward = manager.get(input.forwardId)
        if (!forward) {
          return { ok: false, error: `端口映射不存在或已停止：${input.forwardId}` } satisfies ToolFailure
        }
        const host = requireAuthorizedHost(executor, forward.hostId)
        if (isFailure(host)) return host
        const nextName = input.name.trim()
        return executor.runGated({
          toolName: 'update_port_forward',
          toolCallId,
          abortSignal,
          action: nextName
            ? `编辑端口映射名称：${describePortForward(forward)}`
            : `清除端口映射名称：${describePortForward(forward)}`,
          summary: describePortForward(forward),
          reason: input.reason,
          category: 'mutation',
          hostId: forward.hostId,
          hostAlias: forward.hostAlias,
          execute: async () => manager.rename(forward.id, nextName),
          summarize: (result) =>
            result.ok
              ? nextName
                ? `已更新端口映射名称：${nextName}`
                : '已清除端口映射名称'
              : '更新端口映射名称失败'
        })
      }
    }),
    close_port_forward: tool({
      description:
        'Stop and remove a TCP port forwarding mapping created in GGTerm2. Requires the mapping ID returned by list_port_forwards or create_port_forward.',
      inputSchema: z.object({
        forwardId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const manager = executor.deps.portForwardManager
        if (!manager) {
          return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
        }
        const forward = manager.get(input.forwardId)
        if (!forward) {
          return { ok: false, error: `端口映射不存在或已停止：${input.forwardId}` } satisfies ToolFailure
        }
        const host = requireAuthorizedHost(executor, forward.hostId)
        if (isFailure(host)) return host
        return executor.runGated({
          toolName: 'close_port_forward',
          toolCallId,
          abortSignal,
          action: `停止端口映射（${describePortForwardDirection(forward.direction)}）`,
          summary: describePortForward(forward),
          reason: input.reason,
          category: 'mutation',
          hostId: forward.hostId,
          hostAlias: forward.hostAlias,
          execute: async () => {
            if (!manager.close(forward.id)) {
              return { ok: false, error: `端口映射已停止：${forward.id}` }
            }
            return { ok: true, forwardId: forward.id }
          },
          summarize: (result) =>
            result.ok && 'forwardId' in result
              ? `已停止端口映射 ${String(result.forwardId)}`
              : '停止端口映射失败'
        })
      }
    })
  }

  const topologyTools: ToolSet = {
    render_topology: tool({
      description:
        'Render a structured infrastructure topology diagram inline in the conversation. Use this when the user asks to draw/visualize a network, system architecture, deployment flow, dependency graph, or connection map. Provide logical nodes and edges; the UI automatically computes a layered left-to-right layout, draws arrows/groups/status colors, and keeps the diagram visible in chat history. Node order determines vertical order within a column. Use kind to convey node role and status for health/alert state. Use diagramId with the same value if you need to replace an existing diagram in the same assistant response. Keep content grounded in user-provided facts or verified tool output; do not invent connections.',
      inputSchema: z.object({
        diagramId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe('Optional stable ID for replacing the same diagram in this response.'),
        title: z.string().trim().min(1).max(100).optional(),
        caption: z.string().trim().min(1).max(300).optional(),
        nodes: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64),
              label: z.string().trim().min(1).max(80),
              kind: z
                .enum([
                  'internet',
                  'cloud',
                  'network',
                  'gateway',
                  'router',
                  'firewall',
                  'switch',
                  'load-balancer',
                  'server',
                  'host',
                  'database',
                  'storage',
                  'service',
                  'client',
                  'container',
                  'custom'
                ])
                .optional(),
              detail: z
                .string()
                .trim()
                .max(160)
                .optional()
                .describe('Optional secondary line such as IP, role, or version.'),
              status: z
                .enum(['neutral', 'active', 'success', 'warning', 'error'])
                .optional(),
              group: z
                .string()
                .trim()
                .min(1)
                .max(64)
                .optional()
                .describe('Optional group ID for drawing a dashed boundary.'),
              layer: z
                .number()
                .int()
                .min(0)
                .max(20)
                .optional()
                .describe('Optional explicit left-to-right column override.')
            })
          )
          .min(1)
          .max(40),
        edges: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64).optional(),
              from: z.string().trim().min(1),
              to: z.string().trim().min(1),
              label: z.string().trim().max(80).optional(),
              direction: z.enum(['forward', 'both', 'none']).optional(),
              style: z.enum(['solid', 'dashed', 'dotted']).optional(),
              status: z
                .enum(['neutral', 'active', 'success', 'warning', 'error'])
                .optional()
            })
          )
          .max(80)
          .optional(),
        groups: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64),
              label: z.string().trim().min(1).max(60),
              tone: z
                .enum(['neutral', 'blue', 'green', 'amber', 'red', 'purple'])
                .optional()
            })
          )
          .max(12)
          .optional()
      }),
      execute: async (input, { toolCallId }) => {
        const normalized = normalizeTopologyDraft(input)
        if (!normalized.ok) return { ok: false, error: normalized.error } satisfies ToolFailure
        const value = normalized.value
        const diagramKey =
          value.diagramId?.replace(/[^a-zA-Z0-9_-]/g, '-') || toolCallId
        const partId = `part-topology-${diagramKey}`
        executor.deps.upsertPart({
          id: partId,
          type: 'topology',
          toolCallId,
          ...(value.diagramId ? { diagramId: value.diagramId } : {}),
          ...(value.title ? { title: value.title } : {}),
          ...(value.caption ? { caption: value.caption } : {}),
          nodes: value.nodes,
          edges: value.edges,
          ...(value.groups.length > 0 ? { groups: value.groups } : {}),
          updatedAt: Date.now()
        })
        return {
          ok: true,
          diagramId: value.diagramId ?? toolCallId,
          nodeCount: value.nodes.length,
          edgeCount: value.edges.length,
          summary: `已渲染${value.title ? `「${value.title}」` : ''}拓扑图（${value.nodes.length} 个节点，${value.edges.length} 条连接）`
        }
      }
    })
  }

  const chartTools: ToolSet = {
    render_chart: tool({
      description:
        'Render a structured data chart inline in the conversation. Use this when the user asks to visualize quantitative data such as disk usage, capacity breakdown, network throughput over time, CPU/memory/GPU trends, or comparisons across hosts/directories. Supported kinds: line, area, bar (with optional stacked), pie, doughnut. For line/area/bar provide categories (x-axis labels, max 80; bar max 30) and series (1-8 series, each values length must equal categories length). For pie/doughnut provide slices with label and value. Use unit for suffixes such as %, MB/s, GB. Use chartId with the same value to replace an existing chart in the same assistant response. Only chart real data from the user or verified tool output; never invent numbers. For topology/architecture diagrams use render_topology instead.',
      inputSchema: z.object({
        chartId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe('Optional stable ID for replacing the same chart in this response.'),
        title: z.string().trim().min(1).max(100).optional(),
        caption: z.string().trim().min(1).max(300).optional(),
        kind: z
          .enum(['line', 'area', 'bar', 'pie', 'doughnut'])
          .describe('Chart type.'),
        unit: z
          .string()
          .trim()
          .min(1)
          .max(16)
          .optional()
          .describe('Optional value suffix shown in tooltips/axes, e.g. %, MB/s, GB.'),
        categories: z
          .array(z.string().trim().min(1).max(40))
          .min(1)
          .max(80)
          .optional()
          .describe('X-axis labels. Required for line/area/bar.'),
        series: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(40).optional(),
              values: z.array(z.number()).min(1).max(80),
              tone: z
                .enum(['blue', 'green', 'amber', 'red', 'purple', 'cyan', 'pink', 'slate'])
                .optional()
                .describe('Optional semantic color; defaults to palette order.')
            })
          )
          .min(1)
          .max(8)
          .optional()
          .describe('Data series. Required for line/area/bar. Each values length must match categories.'),
        slices: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(40),
              value: z.number(),
              tone: z
                .enum(['blue', 'green', 'amber', 'red', 'purple', 'cyan', 'pink', 'slate'])
                .optional()
            })
          )
          .min(1)
          .max(16)
          .optional()
          .describe('Slice data. Required for pie/doughnut; values must be non-negative.'),
        stacked: z
          .boolean()
          .optional()
          .describe('Stack bar series on top of each other. Only valid for kind=bar.')
      }),
      execute: async (input, { toolCallId }) => {
        const normalized = normalizeChartDraft(input)
        if (!normalized.ok) return { ok: false, error: normalized.error } satisfies ToolFailure
        const value = normalized.value
        const chartKey = value.chartId?.replace(/[^a-zA-Z0-9_-]/g, '-') || toolCallId
        const partId = `part-chart-${chartKey}`
        if (isCartesianChartDraft(value)) {
          executor.deps.upsertPart({
            id: partId,
            type: 'chart',
            toolCallId,
            ...(value.chartId ? { chartId: value.chartId } : {}),
            ...(value.title ? { title: value.title } : {}),
            ...(value.caption ? { caption: value.caption } : {}),
            kind: value.kind,
            ...(value.unit ? { unit: value.unit } : {}),
            categories: value.categories,
            series: value.series,
            ...(value.stacked ? { stacked: true } : {}),
            updatedAt: Date.now()
          })
          return {
            ok: true,
            chartId: value.chartId ?? toolCallId,
            kind: value.kind,
            summary: `已渲染${value.title ? `「${value.title}」` : ''}${value.kind === 'line' ? '折线图' : value.kind === 'area' ? '面积图' : '柱状图'}（${value.series.length} 个系列，${value.categories.length} 个数据点）`
          }
        }
        executor.deps.upsertPart({
          id: partId,
          type: 'chart',
          toolCallId,
          ...(value.chartId ? { chartId: value.chartId } : {}),
          ...(value.title ? { title: value.title } : {}),
          ...(value.caption ? { caption: value.caption } : {}),
          kind: value.kind,
          ...(value.unit ? { unit: value.unit } : {}),
          slices: value.slices,
          updatedAt: Date.now()
        })
        return {
          ok: true,
          chartId: value.chartId ?? toolCallId,
          kind: value.kind,
          summary: `已渲染${value.title ? `「${value.title}」` : ''}${value.kind === 'doughnut' ? '环形图' : '饼图'}（${value.slices.length} 个分片）`
        }
      }
    })
  }

  return {
    ...userChoiceTools,
    ...hostTools,
    ...scheduledTaskTools,
    ...projectTools,
    ...threadTools,
    ...execTools,
    ...sftpTools,
    ...localFileTools,
    ...browserTools,
    ...skillTools,
    ...mcpManagementTools,
    ...subAgentTools,
    ...portForwardTools,
    ...topologyTools,
    ...chartTools
  }
}
