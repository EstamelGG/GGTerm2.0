import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import {
  APICallError,
  ToolLoopAgent,
  experimental_createSteering,
  generateText,
  stepCountIs,
  type LanguageModel,
  type ModelMessage,
  type ToolSet
} from 'ai'
import { getApprovalPolicyLabel } from '@shared/approval-policy'
import {
  buildTurnDirectiveLines,
  SLASH_COMMANDS,
  type ParsedComposerInput
} from '@shared/composer-directives'
import {
  AUTO_COMPACTION_TRIGGER_RATIO,
  DEFAULT_CONTEXT_WINDOW
} from '@shared/context-window'
import { getDefaultHostAccount, getDefaultHostAddress } from '@shared/host-utils'
import { computeCanonicalPrefixHash } from '@shared/token-budget'
import type { DataChangedScope, LocalOpenRequestEvent } from '@shared/ipc'
import type {
  ApprovalPolicy,
  AuditLogEntry,
  ChatMessage,
  HostRecord,
  MessagePart,
  ReasoningEffort
} from '@shared/types'
import type { BrowserController } from '../browser/browser-controller'
import type { ContextSummarySnapshot, GGTermDatabase } from '../db/database'
import { getSessionTempDir } from '../local/default-workspace'
import type { LocalShellManager } from '../local/local-shell-manager'
import type { SshManager } from '../ssh/ssh-manager'
import { ApprovalGate, type ApprovalRequestContext } from './approval-gate'
import { ContextCompactor, type CompactableMessage } from './context-compactor'
import type { SubAgentManager } from './subagent-manager'
import { AgentToolExecutor } from './tool-runtime'
import { createAgentTools } from './tools'

const BUILTIN_SLASH_COMMAND_NAMES = SLASH_COMMANDS.map((command) => command.command).join(', ')

// Static prefix stays byte-identical across turns so upstream KV cache stays warm.
export const STATIC_SYSTEM_PROMPT = `You are GGTerm2.0, an infrastructure operations agent working in a conversation-first desktop workspace.
Keep responses concise, structured, and grounded in real tool outputs.
You can manage projects and conversation threads, hosts, folders, accounts, addresses, and jump chains; run one-shot or interactive commands on the local machine and authorized remote hosts; list, read, write, create, rename, remove, upload, and download files over SFTP or the local filesystem; and operate the embedded browser, including taking screenshots and inspecting them visually.
Use list_projects, list_threads, list_hosts, and list_folders before referencing existing IDs. Use fork_thread to branch a conversation when it is useful to continue from an existing context without altering the source thread. Only hosts, directories, and files explicitly authorized in the runtime context are accessible; tool calls targeting anything else are rejected. Respect the active host account scope when selecting accounts.
Session host authorization controls remote connection,
execution, shell, and SFTP access. Workspace organization and host-record management such as
moving, pinning, creating, updating, or deleting host records do not require execution authorization,
but still follow the active approval policy.
When a task affects multiple authorized hosts, issue the corresponding tool calls in the same step so the user can review and approve them together.
For independent, multi-host, or complex subtasks, you can autonomously delegate work to subagents via spawn_subagent, inspect configured models with list_available_models to assign a suitable modelId/reasoningEffort for each subagent, and communicate bidirectionally with subagents via message_subagent, wait_subagents, list_subagents, and stop_subagent.
Host and project configuration tools may manage configured records when required by the user, but remote execution, interactive shells, SFTP, connection tests, and local/browser operations must stay within the active runtime context. Never fabricate command output or claim an operation succeeded without a successful tool result.
Use exec_command for both remote SSH (pass hostId) and local commands (omit hostId). Fast commands return complete output and exitCode directly; slow or interactive commands still running after yieldMs automatically yield a live sessionId so you can continue via write_stdin (send input, "\\x03" for Ctrl+C, or empty chars to poll) and terminate via close_exec_session. Set tty: true for interactive programs, REPLs, or sudo prompts.
When browser_screenshot succeeds, its image is provided in the next user message; inspect that image directly before deciding the next browser action.
When the user attaches images, inspect them directly as part of the request.
Commands and mutations that require approval pause automatically until the user decides; do not ask the user to type "approve" in chat.
If an action is rejected, fails, or is unavailable in the current environment, explain that plainly and suggest a safe next step.
Application settings are out of scope; never attempt to change them.
For local commands, use the local operating system details provided in the runtime context and only run platform-compatible commands.
On a remote host, confirm the operating system, distribution, and package manager before running OS- or package-manager-specific commands; never assume apt, yum, dnf, or apk is available.
When recommending a built-in slash command to the user, never rely on a bare "/name" token. Emit a standard Markdown link with the internal command scheme using only these canonical names: ${BUILTIN_SLASH_COMMAND_NAMES}. For example: [主机运维](ggterm://command/host) or [压缩上下文](ggterm://command/compact). The app renders these links as clickable /command chips. Do not use ggterm:// links for any other purpose and do not emit them inside shell commands or code blocks.
Reply in the user's language.`

const MAX_TOOL_OUTPUT_CHARS = 12_000
const MAX_AUDIT_PREVIEW_CHARS = 240
const MAX_COMPACTION_SUMMARY_CHARS = 4_000

export interface AgentRuntimeConfig {
  baseURL: string
  apiKey: string
  modelId: string
  modelLabel?: string
  providerName?: string
}

export interface ContextSummaryRecord {
  prefixHash: string
  summaryText: string
  compactedMessageCount: number
  estimatedTokens: number
}

export interface AgentRunParams {
  threadId: string
  messageId: string
  config: AgentRuntimeConfig
  contextWindow: number
  reasoningEffort: ReasoningEffort
  approvalPolicy: ApprovalPolicy
  localDirs: string[]
  localFiles: string[]
  hosts: HostRecord[]
  hostAccountScope?: Record<string, string[]>
  parsedDirective?: ParsedComposerInput
  history: ChatMessage[]
  contextSummary?: ContextSummarySnapshot | null
  abortSignal?: AbortSignal
  onDelta: (kind: 'text-delta' | 'reasoning-delta', partId: string, delta: string) => void
  onPartUpdate: (part: MessagePart, snapshot: readonly MessagePart[]) => void
  onAuditUpdate: (entry: AuditLogEntry) => void
  onContextSummary?: (summary: ContextSummaryRecord) => void
  onDataChanged?: (scope: DataChangedScope) => void
  onOpenLocalPathRequest?: (request: LocalOpenRequestEvent) => void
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

function createLanguageModel(config: AgentRuntimeConfig): LanguageModel {
  const provider = createOpenAICompatible({
    name: config.providerName ?? 'ggterm-openai-compatible',
    baseURL: config.baseURL.trim().replace(/\/+$/, ''),
    apiKey: config.apiKey,
    includeUsage: true
  })
  return provider(config.modelId)
}

function describeLocalSystem(): string {
  const platformLabel =
    process.platform === 'darwin'
      ? 'macOS'
      : process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'linux'
          ? 'Linux'
          : process.platform
  return `${platformLabel}（platform: ${process.platform}，release: ${os.release()}，arch: ${os.arch()}）`
}

function withDefaultLocalDir(threadId: string, localDirs: string[]): string[] {
  if (localDirs.length > 0) return [...localDirs]
  return [getSessionTempDir(threadId)]
}

function buildScopePreamble(
  localDirs: string[],
  localFiles: string[],
  hosts: HostRecord[],
  approvalPolicy: ApprovalPolicy,
  parsedDirective?: ParsedComposerInput
): string {
  const localLine =
    localDirs.length > 0 ? `本地目录：${localDirs.join('；')}` : '本地目录：未挂载'
  const localFilesLine =
    localFiles.length > 0 ? `本地文件：${localFiles.join('；')}` : '本地文件：未添加'
  const hostLines =
    hosts.length > 0
      ? hosts.map((host) => {
          const defaultAddr = getDefaultHostAddress(host)
          const defaultAcc = getDefaultHostAccount(host)
          return `  - ${host.alias}（hostId: ${host.id}，默认地址: ${defaultAddr.hostname}:${defaultAddr.port}，默认账号: ${defaultAcc.username}）`
        })
      : ['  - 无（当前会话未选择远程主机）']

  const hostsById = new Map(hosts.map((host) => [host.id, host]))
  const directiveLines = parsedDirective ? buildTurnDirectiveLines(parsedDirective, hostsById) : []

  return [
    '[本次运行上下文，仅用于指导本轮执行与约束工具范围，不要在回复中逐字复述]',
    `- 本机系统：${describeLocalSystem()}`,
    `- ${localLine}`,
    `- ${localFilesLine}`,
    '- 访问边界：只能访问以上授权本地目录中的内容、明确列出的本地文件以及下方授权远程主机；不要尝试访问其他本地路径或未授权主机，工具层会直接拒绝。',
    '- 本地命令要求：exec_command（未指定 hostId 时在本地执行）只能使用已授权本地目录作为工作目录，并执行与本机系统兼容的命令和语法；macOS/Linux 上不要使用 Windows cmd/PowerShell 命令（如 dir、copy、del、Get-ChildItem），Windows 上不要默认使用 POSIX 命令。',
    '- 授权远程主机：',
    ...hostLines,
    '- 远程命令要求：执行系统或软件包相关命令前，先确认目标主机的操作系统、发行版和可用 shell/包管理器（如 uname -srm、cat /etc/os-release、command -v apt-get yum dnf apk）；不要未确认就假定使用 apt 或 yum。',
    `- 审批策略：${getApprovalPolicyLabel(approvalPolicy)}`,
    ...directiveLines
  ].join('\n')
}

function formatMessagePartsForContext(parts: readonly MessagePart[]): string {
  const sections: string[] = []

  for (const part of parts) {
    switch (part.type) {
      case 'text': {
        const text = part.text.trim()
        if (text) sections.push(text)
        break
      }
      case 'image': {
        sections.push(`[图片附件${part.name ? `: ${part.name}` : ''}]`)
        break
      }
      case 'subagent-summary': {
        const label = part.label.trim()
        if (label) sections.push(`[子任务摘要] ${label}`)
        break
      }
      case 'execution-badge': {
        const statusLabel =
          part.status === 'completed'
            ? '成功'
            : part.status === 'running'
              ? '运行中'
              : '失败'
        const toolLabel = part.toolName ? `/${part.toolName}` : ''
        sections.push(
          [
            `[工具执行${toolLabel}] ${part.hostAlias} · ${part.command} → ${statusLabel}`,
            part.resultSummary?.trim() ? truncateText(part.resultSummary.trim(), 1_200).text : ''
          ]
            .filter(Boolean)
            .join('\n')
        )
        break
      }
      case 'approval-request': {
        if (part.status === 'pending' || part.status === 'approved') {
          if (part.status === 'approved' && part.resultSummary?.trim()) {
            sections.push(
              `[已批准操作] ${part.hostAlias} · ${part.command} → ${part.resultSummary.trim()}`
            )
          }
          break
        }
        sections.push(
          [
            `[操作审批：${part.status}] ${part.hostAlias} · ${part.command}`,
            part.reason?.trim() ? `原因：${part.reason.trim()}` : '',
            part.resultSummary?.trim() ? `结果：${part.resultSummary.trim()}` : ''
          ]
            .filter(Boolean)
            .join('\n')
        )
        break
      }
      case 'context-compaction': {
        // Stored context summaries are applied separately so historical messages
        // are not duplicated in the model context.
        break
      }
      case 'reasoning':
        break
    }
  }

  return sections.join('\n\n').trim()
}

function buildCompactableMessages(history: readonly ChatMessage[]): CompactableMessage[] {
  const compact: CompactableMessage[] = []

  for (const message of history) {
    const content = formatMessagePartsForContext(message.parts)
    if (!content) continue
    const images = message.parts
      .filter(
        (part): part is Extract<MessagePart, { type: 'image' }> => part.type === 'image'
      )
      .map((part) => ({
        data: part.data,
        mediaType: part.mediaType,
        ...(part.name ? { name: part.name } : {})
      }))

    const previous = compact[compact.length - 1]
    if (previous && previous.role === message.role) {
      previous.content = `${previous.content}\n\n${content}`
      if (images.length > 0) {
        previous.images = [...(previous.images ?? []), ...images]
      }
    } else {
      compact.push({
        id: message.id,
        role: message.role,
        content,
        ...(images.length > 0 ? { images } : {})
      })
    }
  }

  return compact
}

function computeCompactablePrefixHash(
  messages: readonly CompactableMessage[],
  count: number
): string {
  return computeCanonicalPrefixHash(
    messages.slice(0, count).map((message) => `${message.role}:${message.content}`)
  )
}

function buildModelMessages(
  compactable: readonly CompactableMessage[],
  localDirs: string[],
  localFiles: string[],
  hosts: HostRecord[],
  approvalPolicy: ApprovalPolicy,
  parsedDirective?: ParsedComposerInput
): ModelMessage[] {
  const compact = compactable.map((message) => ({ ...message }))
  const scope = buildScopePreamble(
    localDirs,
    localFiles,
    hosts,
    approvalPolicy,
    parsedDirective
  )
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
    compact.push({ id: 'scope', role: 'user', content: scope })
  }

  return compact.map((message) => {
    if (message.role === 'user' && message.images && message.images.length > 0) {
      return {
        role: 'user',
        content: [
          { type: 'text', text: message.content },
          ...message.images.map((image) => ({
            type: 'file' as const,
            data: { type: 'data' as const, data: image.data },
            mediaType: image.mediaType
          }))
        ]
      }
    }
    return {
      role: message.role,
      content: message.content
    }
  }) as ModelMessage[]
}

function buildCompactionPrompt(
  messages: readonly CompactableMessage[],
  existingSummary?: string
): string {
  const transcript = messages
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：\n${message.content}`)
    .join('\n\n---\n\n')

  const instructions = [
    '请压缩下面这段较早的会话历史，供后续继续执行任务。',
    '要求：',
    '- 保留所有仍然有效的用户目标、约束、偏好和已确认的决定。',
    '- 保留关键主机 ID/别名、账号、连接路径、路径、命令、文件位置、审批结果、错误和未完成步骤。',
    '- 不要编造不存在的事实；不要保留无关寒暄和重复输出。',
    '- 输出中文，简洁分段，不要使用 Markdown 标题，不要添加“以下是摘要”。',
  ]
  if (existingSummary?.trim()) {
    instructions.push(
      '',
      '已有较早上下文摘要（请合并保留其中仍然有效的信息）：',
      existingSummary.trim()
    )
  }
  instructions.push('', '需要合并压缩的较早历史：', transcript)
  return instructions.join('\n')
}

export class AgentRuntime {
  readonly approvalGate = new ApprovalGate()
  readonly compactor = new ContextCompactor()
  readonly steering = experimental_createSteering()

  constructor(
    private readonly db: GGTermDatabase,
    private readonly sshManager: SshManager,
    private readonly localShellManager: LocalShellManager,
    private readonly browserController: BrowserController | null = null,
    private readonly subAgentManager: SubAgentManager | null = null
  ) {}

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

  private createAgent(params: {
    model: LanguageModel
    config: AgentRuntimeConfig
    reasoningEffort: ReasoningEffort
    approvalPolicy: ApprovalPolicy
    threadId: string
    messageId: string
    localDirs: string[]
    localFiles: string[]
    hosts: HostRecord[]
    hostAccountScope?: Record<string, string[]>
    userGoal: string
    abortSignal?: AbortSignal
    upsertPart: (part: MessagePart) => void
    onAuditUpdate: (entry: AuditLogEntry) => void
    onDataChanged?: (scope: DataChangedScope) => void
    onOpenLocalPathRequest?: (request: LocalOpenRequestEvent) => void
  }): ToolLoopAgent<never, ToolSet> {
    const executor = new AgentToolExecutor({
      db: this.db,
      sshManager: this.sshManager,
      localShellManager: this.localShellManager,
      browserController: this.browserController,
      approvalGate: this.approvalGate,
      model: params.model,
      approvalPolicy: params.approvalPolicy,
      threadId: params.threadId,
      messageId: params.messageId,
      localDirs: params.localDirs,
      localFiles: params.localFiles,
      initialHosts: params.hosts,
      hostAccountScope: params.hostAccountScope,
      userGoal: params.userGoal,
      upsertPart: params.upsertPart,
      onAuditUpdate: params.onAuditUpdate,
      onDataChanged: params.onDataChanged,
      onOpenLocalPathRequest: params.onOpenLocalPathRequest,
      subAgentManager: this.subAgentManager,
      modelDefaults: {
        baseURL: params.config.baseURL,
        apiKey: params.config.apiKey,
        modelId: params.config.modelId,
        label: params.config.modelLabel,
        providerName: params.config.providerName,
        reasoningEffort: params.reasoningEffort
      },
      abortSignal: params.abortSignal
    })

    const tools = createAgentTools(executor)
    return new ToolLoopAgent({
      model: params.model,
      instructions: STATIC_SYSTEM_PROMPT,
      stopWhen: stepCountIs(48),
      toolCallConcurrency: 8,
      onError: () => {},
      tools,
      prepareStep: ({ messages }) => {
        const injected: ModelMessage[] = []

        const subAgentUpdates = this.subAgentManager?.drainParentInbox(params.threadId) ?? []
        if (subAgentUpdates.length > 0) {
          const summaryLines = subAgentUpdates.map((item) => {
            const kindLabel =
              item.kind === 'question'
                ? '提问（需回复）'
                : item.kind === 'progress'
                  ? '进度'
                  : item.kind === 'failed'
                    ? '失败'
                    : item.kind === 'user_interjection'
                      ? '用户人工插话'
                      : '结果'
            const modelSuffix = item.modelLabel ? ` · 模型: ${item.modelLabel}` : ''
            return `- [${kindLabel}] ${item.title}（runId: ${item.runId}${modelSuffix}）：${item.content}`
          })
          injected.push({
            role: 'user',
            content: `[子代理发来新消息]\n${summaryLines.join('\n')}\n（如需回复提问或继续指挥，请调用 message_subagent。）`
          })
        }

        const images = executor.drainModelImages()
        if (images.length > 0) {
          injected.push({
            role: 'user',
            content: [
              {
                type: 'text',
                text:
                  images.length === 1
                    ? '以下是 browser_screenshot 返回的网页截图，请直接查看图像并继续任务。'
                    : `以下是 browser_screenshot 返回的 ${images.length} 张网页截图，请直接查看图像并继续任务。`
              },
              ...images.map((image) => ({
                type: 'file' as const,
                data: { type: 'data' as const, data: image.data },
                mediaType: image.mediaType
              }))
            ]
          })
        }

        if (injected.length === 0) return undefined
        return {
          messages: [...messages, ...injected]
        }
      }
    })
  }

  private async prepareModelMessages(
    params: AgentRunParams,
    model: LanguageModel,
    upsertPart: (part: MessagePart) => void
  ): Promise<{ messages: ModelMessage[]; estimatedTokens: number }> {
    const compactable = buildCompactableMessages(params.history)
    const contextWindow =
      Number.isFinite(params.contextWindow) && params.contextWindow > 0
        ? params.contextWindow
        : DEFAULT_CONTEXT_WINDOW
    const threshold = Math.floor(contextWindow * AUTO_COMPACTION_TRIGGER_RATIO)
    const retryOutputBudget = Math.min(
      8192,
      Math.max(2048, Math.floor(contextWindow * 0.12))
    )

    let activeSummary: ContextSummaryRecord | null = null
    const storedSummary = params.contextSummary
    if (
      storedSummary &&
      storedSummary.compactedMessageCount >= 2 &&
      storedSummary.compactedMessageCount <= compactable.length &&
      computeCompactablePrefixHash(compactable, storedSummary.compactedMessageCount) ===
        storedSummary.prefixHash
    ) {
      activeSummary = {
        prefixHash: storedSummary.prefixHash,
        summaryText: storedSummary.summaryText,
        compactedMessageCount: storedSummary.compactedMessageCount,
        estimatedTokens: storedSummary.estimatedTokens
      }
    }

    const buildPrepared = (
      cutIndex: number,
      summary: ContextSummaryRecord | null
    ): CompactableMessage[] => {
      const tail = compactable.slice(cutIndex)
      if (!summary) return tail
      const summaryMessage = this.compactor.buildUserSummaryMessage(
        summary.summaryText,
        summary.prefixHash
      )
      if (tail[0]?.role === 'user') {
        return [
          {
            ...summaryMessage,
            content: `${summaryMessage.content}\n\n${tail[0].content}`
          },
          ...tail.slice(1)
        ]
      }
      return [summaryMessage, ...tail]
    }

    let compactedCount = activeSummary?.compactedMessageCount ?? 0
    let prepared = buildPrepared(compactedCount, activeSummary)
    let estimatedTokens = this.compactor.estimate(prepared)
    const remainingCount = compactable.length - compactedCount

    const forceCompaction = Boolean(params.parsedDirective?.slashCommand?.forceCompaction)
    const shouldCompact =
      (estimatedTokens >= threshold && compactable.length >= 6 && remainingCount >= 3) ||
      (forceCompaction && compactable.length >= 3 && remainingCount >= 2)

    if (shouldCompact) {
      const partId = `part-compaction-${randomUUID().slice(0, 8)}`
      const cutAdditional = forceCompaction
        ? Math.max(1, remainingCount - 1)
        : Math.max(1, Math.floor(remainingCount * 0.6))
      const cutIndex = Math.min(compactable.length - 1, compactedCount + cutAdditional)
      const newChunk = compactable.slice(compactedCount, cutIndex)

      if (newChunk.length > 0) {
        const prefixHash = computeCompactablePrefixHash(compactable, cutIndex)
        const beforeTokens = estimatedTokens
        upsertPart({
          id: partId,
          type: 'context-compaction',
          status: 'running',
          beforeTokens,
          compactedMessageCount: cutIndex
        })

        try {
          const generated = await generateText({
            model,
            instructions:
              'You compact earlier conversation history for an infrastructure operations agent. Preserve concrete facts and constraints; never invent details.',
            prompt: buildCompactionPrompt(newChunk, activeSummary?.summaryText),
            maxOutputTokens: retryOutputBudget,
            abortSignal: params.abortSignal
          })
          const summaryText = generated.text.trim()
          if (!summaryText) {
            throw new Error('模型未返回上下文摘要')
          }

          const nextSummary: ContextSummaryRecord = {
            prefixHash,
            summaryText,
            compactedMessageCount: cutIndex,
            estimatedTokens: 0
          }
          const nextPrepared = buildPrepared(cutIndex, nextSummary)
          const nextEstimatedTokens = this.compactor.estimate(nextPrepared)
          nextSummary.estimatedTokens = nextEstimatedTokens

          prepared = nextPrepared
          estimatedTokens = nextEstimatedTokens

          upsertPart({
            id: partId,
            type: 'context-compaction',
            status: 'completed',
            summary: truncateText(summaryText, MAX_COMPACTION_SUMMARY_CHARS).text,
            beforeTokens,
            afterTokens: nextEstimatedTokens,
            compactedMessageCount: cutIndex
          })
          params.onContextSummary?.(nextSummary)
        } catch (error) {
          if (params.abortSignal?.aborted) {
            throw error
          }
          upsertPart({
            id: partId,
            type: 'context-compaction',
            status: 'failed',
            beforeTokens,
            compactedMessageCount: cutIndex,
            error: describeAgentError(error, params.config.apiKey)
          })
        }
      }
    }

    return {
      messages: buildModelMessages(
        prepared,
        params.localDirs,
        params.localFiles,
        params.hosts,
        params.approvalPolicy,
        params.parsedDirective
      ),
      estimatedTokens
    }
  }

  async run(params: AgentRunParams): Promise<MessagePart[]> {
    params = {
      ...params,
      localDirs: withDefaultLocalDir(params.threadId, params.localDirs)
    }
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

    const lastUserMessage = [...params.history].reverse().find((message) => message.role === 'user')
    const userGoal =
      params.parsedDirective?.cleanPrompt ||
      (lastUserMessage ? formatMessagePartsForContext(lastUserMessage.parts) : '')

    try {
      const model = createLanguageModel(params.config)
      const prepared = await this.prepareModelMessages(params, model, upsertPart)
      let calibrationRecorded = false

      const agent = this.createAgent({
        model,
        config: params.config,
        reasoningEffort: params.reasoningEffort,
        approvalPolicy: params.approvalPolicy,
        threadId: params.threadId,
        messageId: params.messageId,
        localDirs: params.localDirs,
        localFiles: params.localFiles,
        hosts: params.hosts,
        hostAccountScope: params.hostAccountScope,
        userGoal,
        abortSignal: params.abortSignal,
        upsertPart,
        onAuditUpdate: params.onAuditUpdate,
        onDataChanged: params.onDataChanged,
        onOpenLocalPathRequest: params.onOpenLocalPathRequest
      })

      const stream = await agent.stream({
        messages: prepared.messages,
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
          case 'finish-step': {
            if (
              !calibrationRecorded &&
              typeof chunk.usage.inputTokens === 'number' &&
              chunk.usage.inputTokens > 0 &&
              prepared.estimatedTokens > 0
            ) {
              this.compactor.recordProviderUsage(
                prepared.estimatedTokens,
                chunk.usage.inputTokens
              )
              calibrationRecorded = true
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
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index]!
        if (part.type === 'reasoning' && !part.isComplete) {
          const completed = { ...part, isComplete: true }
          parts[index] = completed
          params.onPartUpdate(completed, parts.slice())
        } else if (
          part.type === 'approval-request' &&
          (part.status === 'pending' || part.status === 'approved')
        ) {
          const settled = {
            ...part,
            status: 'rejected' as const,
            resultSummary: '会话已中断，该审批已失效'
          }
          parts[index] = settled
          params.onPartUpdate(settled, parts.slice())
        } else if (part.type === 'execution-badge' && part.status === 'running') {
          const settled = {
            ...part,
            status: 'failed' as const,
            resultSummary: '会话已中断，命令可能未完成'
          }
          parts[index] = settled
          params.onPartUpdate(settled, parts.slice())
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
