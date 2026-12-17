import { randomUUID } from 'node:crypto'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import {
  APICallError,
  ToolLoopAgent,
  experimental_createSteering,
  stepCountIs,
  tool,
  type ModelMessage,
  type ToolSet
} from 'ai'
import { z } from 'zod'
import { getApprovalPolicyLabel } from '@shared/approval-policy'
import { describeHostForAgent } from '@shared/host-utils'
import type {
  ApprovalPolicy,
  AuditLogEntry,
  ChatMessage,
  HostRecord,
  MessagePart,
  ReasoningEffort
} from '@shared/types'
import { ApprovalGate, type ApprovalRequestContext } from './approval-gate'
import { ContextCompactor } from './context-compactor'
import type { SshExecResult, SshManager } from '../ssh/ssh-manager'

// Static prefix stays byte-identical across turns so upstream KV cache stays warm.
export const STATIC_SYSTEM_PROMPT = `You are GGTerm2.0, an infrastructure operations agent working in a conversation-first desktop SSH workspace.
Keep responses concise, structured, and grounded in real tool outputs.
Only operate on hosts granted in the current runtime context. Use list_hosts to inspect host IDs, addresses, accounts and jump chains before targeting a host.
Every remote shell command must be executed through ssh_exec. Never fabricate command output or claim an operation succeeded without a successful tool result.
Commands that require approval automatically pause until the user decides; do not ask the user to type "approve" in chat.
If a command is rejected, fails, or is unavailable in the current environment, explain that plainly and suggest a safe next step.
Reply in the user's language.`

const MAX_TOOL_OUTPUT_CHARS = 12_000
const MAX_AUDIT_PREVIEW_CHARS = 240

export interface AgentRuntimeConfig {
  baseURL: string
  apiKey: string
  modelId: string
  providerName?: string
}

export interface AgentRunParams {
  threadId: string
  messageId: string
  config: AgentRuntimeConfig
  reasoningEffort: ReasoningEffort
  approvalPolicy: ApprovalPolicy
  localDirs: string[]
  hosts: HostRecord[]
  history: ChatMessage[]
  abortSignal?: AbortSignal
  onDelta: (kind: 'text-delta' | 'reasoning-delta', partId: string, delta: string) => void
  onPartUpdate: (part: MessagePart, snapshot: readonly MessagePart[]) => void
  onAuditUpdate: (entry: AuditLogEntry) => void
}

function truncateText(value: string, maxChars: number): { text: string; truncated: boolean } {
  if (value.length <= maxChars) return { text: value, truncated: false }
  return {
    text: `${value.slice(0, maxChars)}\n...[已截断，共 ${value.length} 字符]`,
    truncated: true
  }
}

function extractErrorMessage(body: string | undefined): string | undefined {
  if (!body) return undefined
  const trimmed = body.trim()
  if (!trimmed) return undefined
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      const error = record.error
      if (typeof error === 'string' && error.trim()) return error.trim()
      if (error && typeof error === 'object') {
        const nested = (error as Record<string, unknown>).message
        if (typeof nested === 'string' && nested.trim()) return nested.trim()
      }
      if (typeof record.message === 'string' && record.message.trim()) {
        return record.message.trim()
      }
    }
  } catch {
    return trimmed
  }
  return undefined
}

function sanitizeErrorMessage(message: string, apiKey: string): string {
  let scrubbed = message
  if (apiKey.length >= 6) {
    scrubbed = scrubbed.split(apiKey).join('***')
  }
  return scrubbed.replace(/\s+/g, ' ').trim()
}

function describeAgentError(error: unknown, apiKey: string): string {
  if (error instanceof APICallError) {
    const status = error.statusCode
    const detail = sanitizeErrorMessage(
      extractErrorMessage(error.responseBody) ?? error.message ?? '接口请求失败',
      apiKey
    )
    if (status === 401 || status === 403) {
      return `模型接口认证失败（HTTP ${status}），请检查 API Key 与权限`
    }
    if (status === 404) {
      return `模型接口或模型不存在（HTTP 404）：${truncateText(detail, 220).text}`
    }
    if (status === 429) {
      return '模型接口触发限流（HTTP 429），请稍后重试'
    }
    if (status && status >= 500) {
      return `模型服务暂时不可用（HTTP ${status}）：${truncateText(detail, 220).text}`
    }
    return `模型接口请求失败${status ? `（HTTP ${status}）` : ''}：${truncateText(detail, 220).text}`
  }

  const raw = error instanceof Error ? error.message : String(error)
  const scrubbed = sanitizeErrorMessage(raw, apiKey)
  if (/failed to fetch|fetch failed|econnrefused|enotfound/i.test(scrubbed)) {
    return `无法连接模型接口：${truncateText(scrubbed, 220).text}`
  }
  if (/abort/i.test(scrubbed)) {
    return 'Agent 执行已中止'
  }
  return truncateText(scrubbed || 'Agent 执行失败', 260).text
}

function buildScopePreamble(
  localDirs: string[],
  hosts: HostRecord[],
  approvalPolicy: ApprovalPolicy
): string {
  const localLine =
    localDirs.length > 0 ? `本地目录：${localDirs.join('；')}` : '本地目录：未挂载'
  const hostLines =
    hosts.length > 0
      ? hosts.map((host) => `  - ${host.alias}（hostId: ${host.id}）`)
      : ['  - 无（当前会话未选择远程主机）']

  return [
    '[本次运行授权上下文，仅用于约束工具范围，不要在回复中逐字复述]',
    `- ${localLine}`,
    '- 授权远程主机：',
    ...hostLines,
    `- 审批策略：${getApprovalPolicyLabel(approvalPolicy)}`
  ].join('\n')
}

function buildModelMessages(
  history: readonly ChatMessage[],
  localDirs: string[],
  hosts: HostRecord[],
  approvalPolicy: ApprovalPolicy
): ModelMessage[] {
  const compact: Array<{ role: 'user' | 'assistant'; content: string }> = []

  for (const message of history) {
    const text = message.parts
      .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
      .trim()
    if (!text) continue

    const previous = compact[compact.length - 1]
    if (previous && previous.role === message.role) {
      previous.content = `${previous.content}\n\n${text}`
    } else {
      compact.push({ role: message.role, content: text })
    }
  }

  const scope = buildScopePreamble(localDirs, hosts, approvalPolicy)
  let lastUserIndex = -1
  for (let index = compact.length - 1; index >= 0; index -= 1) {
    if (compact[index]?.role === 'user') {
      lastUserIndex = index
      break
    }
  }

  if (lastUserIndex >= 0) {
    const current = compact[lastUserIndex]!
    current.content = `${scope}\n\n用户消息：\n${current.content}`
  } else {
    compact.push({ role: 'user', content: scope })
  }

  return compact as ModelMessage[]
}

function createAuditEntry(
  threadId: string,
  messageId: string,
  toolCallId: string,
  host: HostRecord,
  command: string,
  reason: string,
  category: 'readonly' | 'mutation',
  status: AuditLogEntry['status'],
  outputPreview?: string
): AuditLogEntry {
  return {
    id: `audit-${randomUUID().slice(0, 8)}`,
    threadId,
    messageId,
    toolCallId,
    hostId: host.id,
    hostAlias: host.alias,
    timestamp: new Date().toTimeString().slice(0, 5),
    command,
    summary: reason.trim() || command,
    category,
    status,
    ...(outputPreview !== undefined
      ? { outputPreview: truncateText(outputPreview, MAX_AUDIT_PREVIEW_CHARS).text }
      : {})
  }
}

function summarizeExecResult(result: SshExecResult): string {
  if (result.ok) {
    const output = result.stdout.trim() || result.stderr.trim()
    if (!output) return `执行完成（exit ${result.exitCode ?? 0}，${result.durationMs}ms）`
    return truncateText(output, MAX_AUDIT_PREVIEW_CHARS).text
  }
  return truncateText(
    result.error || result.stderr.trim() || `命令执行失败（exit ${result.exitCode ?? 'unknown'}）`,
    MAX_AUDIT_PREVIEW_CHARS
  ).text
}

function buildToolResultPayload(result: SshExecResult): Record<string, unknown> {
  const stdout = truncateText(result.stdout, MAX_TOOL_OUTPUT_CHARS / 2)
  const stderr = truncateText(result.stderr, MAX_TOOL_OUTPUT_CHARS / 2)
  return {
    ok: result.ok,
    exitCode: result.exitCode,
    stdout: stdout.text,
    stderr: stderr.text,
    durationMs: result.durationMs,
    ...(result.error ? { error: result.error } : {}),
    ...(stdout.truncated || stderr.truncated ? { truncated: true } : {})
  }
}

export class AgentRuntime {
  readonly approvalGate = new ApprovalGate()
  readonly compactor = new ContextCompactor()
  readonly steering = experimental_createSteering()

  constructor(private readonly sshManager: SshManager) {}

  decideApproval(
    toolCallId: string,
    decision: 'approved' | 'rejected',
    scope?: { threadId?: string; messageId?: string }
  ): ApprovalRequestContext | null {
    return this.approvalGate.decide(toolCallId, decision, scope)
  }

  dispose(): void {
    this.approvalGate.rejectAllPending()
  }

  createAgent(
    config: AgentRuntimeConfig,
    hosts: HostRecord[],
    policy: ApprovalPolicy,
    options?: {
      threadId?: string
      messageId?: string
      onPartUpdate?: (part: MessagePart, snapshot: readonly MessagePart[]) => void
      onAuditUpdate?: (entry: AuditLogEntry) => void
    }
  ): ToolLoopAgent<never, ToolSet> {
    const provider = createOpenAICompatible({
      name: config.providerName ?? 'ggterm-openai-compatible',
      baseURL: config.baseURL.trim().replace(/\/+$/, ''),
      apiKey: config.apiKey,
      includeUsage: true
    })

    const hostIndex = new Map(hosts.map((host) => [host.id, host]))
    const hostInventory = hosts.map((host) => describeHostForAgent(host, hosts))
    const threadId = options?.threadId ?? ''
    const messageId = options?.messageId ?? ''
    const parts: MessagePart[] = []

    const upsertPart = (part: MessagePart) => {
      const index = parts.findIndex((item) => item.id === part.id)
      if (index === -1) parts.push(part)
      else parts[index] = part
      options?.onPartUpdate?.(part, parts.slice())
    }

    const tools: ToolSet = {
      list_hosts: tool({
        description:
          'List all authorized hosts in the current scope together with every configured address, login account (username/authMethod), default selection, and jump chain.',
        inputSchema: z.object({}),
        execute: async () => ({
          hosts: hostInventory
        })
      }),
      ssh_exec: tool({
        description:
          'Execute a single shell command on an authorized SSH host. Defaults to the host default address and default account; optional addressId, accountId, or jumpChainId can override when needed.',
        inputSchema: z.object({
          hostId: z.string().describe('Target host ID from list_hosts in the active scope'),
          command: z.string().min(1).describe('Shell command to run'),
          reason: z.string().min(1).describe('Short operational reason for running this command'),
          addressId: z
            .string()
            .optional()
            .describe('Optional address ID override; defaults to host default address'),
          accountId: z
            .string()
            .optional()
            .describe('Optional account ID override; defaults to host default account'),
          jumpChainId: z.string().optional().describe('Optional jump chain ID override')
        }),
        execute: async (
          { hostId, command, reason, addressId, accountId, jumpChainId },
          { toolCallId, abortSignal }
        ) => {
          const host = hostIndex.get(hostId)
          if (!host) {
            return {
              ok: false,
              error: `Unknown or unauthorized host: ${hostId}. Call list_hosts to inspect the allowed hosts.`
            }
          }

          const category = this.approvalGate.classifyCommand(command)
          const gateDecision = this.approvalGate.evaluate(toolCallId, command, policy)
          if (gateDecision === 'deny') {
            return { ok: false, status: 'rejected', error: '用户已拒绝执行该命令' }
          }

          let approvalPart: (MessagePart & { type: 'approval-request' }) | null = null
          const auditId = randomUUID().slice(0, 8)
          const buildAudit = (
            status: AuditLogEntry['status'],
            outputPreview?: string,
            summary?: string
          ): AuditLogEntry => ({
            ...createAuditEntry(
              threadId,
              messageId,
              toolCallId,
              host,
              command,
              summary ?? reason,
              category,
              status,
              outputPreview
            ),
            id: `audit-${auditId}`
          })

          if (gateDecision === 'require-confirmation') {
            const partId = `part-${randomUUID().slice(0, 8)}`
            approvalPart = {
              id: partId,
              type: 'approval-request',
              toolCallId,
              hostId: host.id,
              hostAlias: host.alias,
              command,
              reason,
              status: 'pending'
            }
            upsertPart(approvalPart)
            options?.onAuditUpdate?.(buildAudit('pending', '等待人工确认后执行'))

            const approvalContext: ApprovalRequestContext = {
              threadId,
              messageId,
              toolCallId,
              hostId: host.id,
              hostAlias: host.alias,
              command,
              reason,
              category
            }
            const decision = await this.approvalGate.waitForDecision(approvalContext, abortSignal)
            if (decision === 'rejected') {
              upsertPart({
                ...approvalPart,
                status: 'rejected',
                resultSummary: '用户已拒绝执行此命令'
              })
              options?.onAuditUpdate?.(
                buildAudit('rejected', '用户已拒绝执行此命令', `${reason}（已拒绝）`)
              )
              return { ok: false, status: 'rejected', error: '用户已拒绝执行该命令' }
            }

            upsertPart({
              ...approvalPart,
              status: 'approved',
              resultSummary: '已批准，正在执行'
            })
            options?.onAuditUpdate?.(buildAudit('pending', '已批准，正在执行'))
          } else {
            options?.onAuditUpdate?.(buildAudit('pending', '正在执行'))
          }

          const startedAt = Date.now()
          let result: SshExecResult
          try {
            result = await this.sshManager.execCommand(host, command, {
              addressId,
              accountId,
              jumpChainId,
              allHosts: hosts
            })
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error)
            result = {
              ok: false,
              stdout: '',
              stderr: errorMessage,
              exitCode: null,
              durationMs: Date.now() - startedAt,
              error: errorMessage
            }
          }
          const resultSummary = summarizeExecResult(result)
          const finalStatus: AuditLogEntry['status'] = result.ok ? 'completed' : 'failed'
          options?.onAuditUpdate?.({
            ...buildAudit(finalStatus, resultSummary, result.ok ? reason : `${reason}（执行失败）`),
            durationMs: result.durationMs
          })

          if (approvalPart) {
            upsertPart({
              ...approvalPart,
              status: result.ok ? 'executed' : 'failed',
              resultSummary
            })
          } else {
            upsertPart({
              id: `part-exec-${randomUUID().slice(0, 8)}`,
              type: 'execution-badge',
              hostAlias: host.alias,
              command,
              status: result.ok ? 'completed' : 'failed'
            })
          }

          return buildToolResultPayload(result)
        }
      })
    }

    return new ToolLoopAgent({
      model: provider(config.modelId),
      instructions: STATIC_SYSTEM_PROMPT,
      stopWhen: stepCountIs(12),
      toolCallConcurrency: 1,
      onError: () => {},
      tools
    })
  }

  async run(params: AgentRunParams): Promise<MessagePart[]> {
    const parts: MessagePart[] = []
    const streamPartIds = new Map<string, string>()
    let errorText: string | null = null

    const findPart = (partId: string) => parts.find((part) => part.id === partId)
    const upsertPart = (part: MessagePart) => {
      const index = parts.findIndex((item) => item.id === part.id)
      if (index === -1) parts.push(part)
      else parts[index] = part
      params.onPartUpdate(part, parts.slice())
    }

    const ensureStreamPart = (kind: 'text' | 'reasoning', sdkId: string): string => {
      const key = `${kind}:${sdkId}`
      const existing = streamPartIds.get(key)
      if (existing) return existing
      const partId = `part-${randomUUID().slice(0, 8)}`
      streamPartIds.set(key, partId)
      const part: MessagePart =
        kind === 'reasoning'
          ? { id: partId, type: 'reasoning', text: '', isComplete: false }
          : { id: partId, type: 'text', text: '' }
      parts.push(part)
      return partId
    }

    const appendDelta = (
      kind: 'text-delta' | 'reasoning-delta',
      sdkId: string,
      delta: string
    ) => {
      if (!delta) return
      const partKind = kind === 'reasoning-delta' ? 'reasoning' : 'text'
      const partId = ensureStreamPart(partKind, sdkId)
      const part = findPart(partId)
      if (part && part.type === 'text' && kind === 'text-delta') {
        part.text += delta
      } else if (part && part.type === 'reasoning' && kind === 'reasoning-delta') {
        part.text += delta
      } else {
        return
      }
      params.onDelta(kind, partId, delta)
    }

    const appendErrorOnce = (message: string) => {
      if (errorText !== null) return
      errorText = message
      const errorPart: MessagePart = {
        id: `part-error-${randomUUID().slice(0, 8)}`,
        type: 'text',
        text: `> Agent 执行失败：${message}`
      }
      upsertPart(errorPart)
    }

    const agent = this.createAgent(
      params.config,
      params.hosts,
      params.approvalPolicy,
      {
        threadId: params.threadId,
        messageId: params.messageId,
        onPartUpdate: (part) => {
          const index = parts.findIndex((item) => item.id === part.id)
          if (index === -1) parts.push(part)
          else parts[index] = part
          params.onPartUpdate(part, parts.slice())
        },
        onAuditUpdate: params.onAuditUpdate
      }
    )

    try {
      const stream = await agent.stream({
        messages: buildModelMessages(
          params.history,
          params.localDirs,
          params.hosts,
          params.approvalPolicy
        ),
        ...(params.reasoningEffort === 'default'
          ? {}
          : {
              providerOptions: {
                openaiCompatible: { reasoningEffort: params.reasoningEffort }
              }
            }),
        abortSignal: params.abortSignal
      })

      for await (const chunk of stream.fullStream) {
        switch (chunk.type) {
          case 'text-delta':
            appendDelta('text-delta', chunk.id, chunk.text)
            break
          case 'reasoning-delta':
            appendDelta('reasoning-delta', chunk.id, chunk.text)
            break
          case 'reasoning-end': {
            const partId = streamPartIds.get(`reasoning:${chunk.id}`)
            if (partId) {
              const part = findPart(partId)
              if (part?.type === 'reasoning') {
                upsertPart({ ...part, isComplete: true })
              }
            }
            break
          }
          case 'error':
            appendErrorOnce(describeAgentError(chunk.error, params.config.apiKey))
            break
          case 'abort':
            break
          default:
            break
        }
      }
    } catch (error) {
      appendErrorOnce(describeAgentError(error, params.config.apiKey))
    } finally {
      for (const part of parts) {
        if (part.type === 'reasoning' && !part.isComplete) {
          part.isComplete = true
          params.onPartUpdate({ ...part, isComplete: true }, parts.slice())
        }
      }
    }

    const hasText = parts.some((part) => part.type === 'text' && part.text.trim().length > 0)
    if (!hasText && errorText === null) {
      const emptyPart: MessagePart = {
        id: `part-${randomUUID().slice(0, 8)}`,
        type: 'text',
        text: '模型未返回文本内容。'
      }
      upsertPart(emptyPart)
    }

    return parts
  }
}
