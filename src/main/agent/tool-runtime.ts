import { randomUUID } from 'node:crypto'
import { generateText, type LanguageModel } from 'ai'
import { getApprovalPolicyLabel } from '@shared/approval-policy'
import { getHostAccounts } from '@shared/host-utils'
import type {
  ApprovalPolicy,
  AuditLogEntry,
  CommandOutputListener,
  HostRecord,
  MessagePart
} from '@shared/types'
import type { DataChangedScope, LocalOpenRequestEvent } from '@shared/ipc'
import type { GGTermDatabase } from '../db/database'
import type { BrowserController } from '../browser/browser-controller'
import type { LocalShellManager } from '../local/local-shell-manager'
import {
  prepareLocalAccessScope,
  resolveScopedLocalPath,
  type PreparedLocalAccessScope,
  type ScopedLocalPathOptions
} from '../local/local-access'
import type { SshManager } from '../ssh/ssh-manager'
import type { ApprovalGate } from './approval-gate'
import type {
  SubAgentManager,
  SubAgentModelDefaults,
  SubAgentParentContext
} from './subagent-manager'

const MAX_SUMMARY_CHARS = 800
const MAX_LIVE_OUTPUT_CHARS = 12_000
const LIVE_OUTPUT_FLUSH_MS = 180
const MAX_AUDIT_PREVIEW_CHARS = 240

export type ActionCategory = 'readonly' | 'mutation'

export interface ToolFailure {
  ok: false
  status?: 'rejected'
  error: string
}

export interface ModelImageAttachment {
  data: string
  mediaType: string
}

export interface AgentToolRuntimeDeps {
  db: GGTermDatabase
  sshManager: SshManager
  localShellManager: LocalShellManager
  browserController: BrowserController | null
  approvalGate: ApprovalGate
  model: LanguageModel
  approvalPolicy: ApprovalPolicy
  threadId: string
  messageId: string
  localDirs: string[]
  localFiles: string[]
  initialHosts: HostRecord[]
  hostAccountScope?: Record<string, string[]>
  userGoal: string
  upsertPart: (part: MessagePart) => void
  onAuditUpdate?: (entry: AuditLogEntry) => void
  onDataChanged?: (scope: DataChangedScope) => void
  onOpenLocalPathRequest?: (request: LocalOpenRequestEvent) => void
  subAgentManager?: SubAgentManager | null
  modelDefaults?: SubAgentModelDefaults
  abortSignal?: AbortSignal
}

export interface GatedActionOptions<T extends { ok: boolean }> {
  toolName: string
  toolCallId: string
  abortSignal?: AbortSignal
  action: string
  reason: string
  category: ActionCategory
  hostId?: string
  hostAlias: string
  audit?: boolean
  execute: (onOutput: CommandOutputListener) => Promise<T>
  summarize?: (result: T) => string
}

type GatedActionMeta = Pick<
  GatedActionOptions<{ ok: boolean }>,
  'toolCallId' | 'action' | 'reason' | 'category' | 'hostId' | 'hostAlias'
>

export function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n...[已截断，共 ${value.length} 字符]`
}

function appendLiveOutput(current: string, chunk: string): string {
  const next = current + chunk
  if (next.length <= MAX_LIVE_OUTPUT_CHARS) return next
  return `…\n${next.slice(next.length - MAX_LIVE_OUTPUT_CHARS)}`
}

function summarizeValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return String(value ?? '')
  const record = value as Record<string, unknown>
  if (typeof record.error === 'string' && record.error.trim()) return record.error
  if (typeof record.summary === 'string' && record.summary.trim()) return record.summary
  const stdout = typeof record.stdout === 'string' ? record.stdout.trim() : ''
  const stderr = typeof record.stderr === 'string' ? record.stderr.trim() : ''
  if (stdout || stderr) {
    const exitCode = record.exitCode
    const prefix = record.ok === false
      ? `执行失败${exitCode !== undefined && exitCode !== null ? `（exit ${exitCode}）` : ''}`
      : `执行完成${exitCode !== undefined && exitCode !== null ? `（exit ${exitCode}）` : ''}`
    const detail = stdout || stderr
    return detail ? `${prefix}：${detail}` : prefix
  }
  const safe: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    if (key === 'imageBase64' || key === 'entries') continue
    if (typeof item === 'string' && item.length > MAX_SUMMARY_CHARS) {
      safe[key] = `${item.slice(0, MAX_SUMMARY_CHARS)}…`
    } else {
      safe[key] = item
    }
  }
  try {
    return JSON.stringify(safe)
  } catch {
    return '操作已完成'
  }
}

function parseJudgeResponse(
  text: string
): { needsApproval: boolean; reason: string } | null {
  const trimmed = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
      const value =
        parsed.needsApproval ?? parsed.requiresApproval ?? parsed.needApproval ?? parsed.approval
      if (typeof value === 'boolean') {
        return {
          needsApproval: value,
          reason: typeof parsed.reason === 'string' ? parsed.reason.trim() : ''
        }
      }
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase()
        if (['true', 'yes', 'required', 'need', '需要'].includes(normalized)) {
          return {
            needsApproval: true,
            reason: typeof parsed.reason === 'string' ? parsed.reason.trim() : ''
          }
        }
        if (['false', 'no', 'allow', 'allowed', 'not_required', '不需要'].includes(normalized)) {
          return {
            needsApproval: false,
            reason: typeof parsed.reason === 'string' ? parsed.reason.trim() : ''
          }
        }
      }
    } catch {
      // Fall through to text heuristics.
    }
  }
  if (/^\s*(true|yes|需要|必须)/i.test(trimmed)) {
    return { needsApproval: true, reason: trimmed.slice(0, 160) }
  }
  if (/^\s*(false|no|不需要|放行)/i.test(trimmed)) {
    return { needsApproval: false, reason: trimmed.slice(0, 160) }
  }
  return null
}

export class AgentToolExecutor {
  private readonly authorizedHosts = new Map<string, HostRecord>()
  private readonly pendingModelImages: ModelImageAttachment[] = []
  private readonly localAccessScope: PreparedLocalAccessScope

  constructor(readonly deps: AgentToolRuntimeDeps) {
    this.localAccessScope = prepareLocalAccessScope({
      dirs: deps.localDirs,
      files: deps.localFiles
    })
    for (const host of deps.initialHosts) {
      this.authorizedHosts.set(host.id, host)
    }
  }

  get allLocalDirs(): string[] {
    return this.deps.localDirs
  }

  get allLocalFiles(): string[] {
    return this.deps.localFiles
  }

  get hostAccountScope(): Record<string, string[]> | undefined {
    return this.deps.hostAccountScope
  }

  get defaultLocalDir(): string | undefined {
    return this.deps.localDirs[0]
  }

  resolveLocalPath(rawPath: string, options: ScopedLocalPathOptions = {}): string {
    return resolveScopedLocalPath(this.localAccessScope, rawPath, options)
  }

  resolveLocalWorkingDirectory(rawCwd?: string): string {
    return this.resolveLocalPath(rawCwd?.trim() || this.defaultLocalDir || '.', {
      kind: 'directory',
      mustExist: true
    })
  }

  removeAuthorizedHost(hostId: string): void {
    this.authorizedHosts.delete(hostId)
  }

  isHostAuthorized(hostId: string): boolean {
    return this.authorizedHosts.has(hostId)
  }

  listAllHosts(): HostRecord[] {
    return this.deps.db.listHosts()
  }

  resolveHostForExecution(host: HostRecord, requestedAccountId?: string): HostRecord | ToolFailure {
    const accounts = getHostAccounts(host)
    if (
      requestedAccountId &&
      !accounts.some((account) => account.id === requestedAccountId)
    ) {
      return { ok: false, error: `账号不存在：${requestedAccountId}` }
    }

    const allowedIds = this.hostAccountScope?.[host.id]
    if (!allowedIds || allowedIds.length === 0) return host

    const allowed = new Set(allowedIds)
    if (requestedAccountId && !allowed.has(requestedAccountId)) {
      return { ok: false, error: `账号 ${requestedAccountId} 不在当前会话允许的账号范围内` }
    }

    const filtered = accounts.filter((account) => allowed.has(account.id))
    if (filtered.length === 0) {
      return { ok: false, error: '当前会话允许的账号均已不存在，请重新配置账号范围' }
    }

    const defaultAccount = filtered.find((account) => account.isDefault) ?? filtered[0]!
    return {
      ...host,
      accounts: filtered.map((account) => ({
        ...account,
        isDefault: account.id === defaultAccount.id
      }))
    }
  }

  listHostsForExecution(): HostRecord[] {
    return Array.from(this.authorizedHosts.values()).map((host) => {
      const resolved = this.resolveHostForExecution(host)
      return 'error' in resolved ? host : resolved
    })
  }

  getAuthorizedHost(hostId: string): HostRecord | null {
    return this.authorizedHosts.get(hostId) ?? null
  }

  getSubAgentParentContext(): SubAgentParentContext | null {
    if (!this.deps.subAgentManager || !this.deps.modelDefaults) return null
    return {
      threadId: this.deps.threadId,
      messageId: this.deps.messageId,
      approvalGate: this.deps.approvalGate,
      sshManager: this.deps.sshManager,
      localShellManager: this.deps.localShellManager,
      browserController: this.deps.browserController,
      approvalPolicy: this.deps.approvalPolicy,
      localDirs: [...this.deps.localDirs],
      localFiles: [...this.deps.localFiles],
      hosts: Array.from(this.authorizedHosts.values()),
      hostAccountScope: this.deps.hostAccountScope,
      modelDefaults: this.deps.modelDefaults,
      upsertParentPart: this.deps.upsertPart,
      onAuditUpdate: (entry) => this.deps.onAuditUpdate?.(entry),
      onDataChanged: this.deps.onDataChanged,
      onOpenLocalPathRequest: this.deps.onOpenLocalPathRequest,
      abortSignal: this.deps.abortSignal
    }
  }

  getHostAny(hostId: string): HostRecord | null {
    return this.listAllHosts().find((host) => host.id === hostId) ?? null
  }

  notifyDataChanged(scope: DataChangedScope): void {
    this.deps.onDataChanged?.(scope)
  }

  queueModelImage(data: string, mediaType = 'image/png'): void {
    if (!data) return
    this.pendingModelImages.push({ data, mediaType })
  }

  drainModelImages(): ModelImageAttachment[] {
    return this.pendingModelImages.splice(0)
  }

  private async judgeAction(
    options: Pick<
      GatedActionOptions<{ ok: boolean }>,
      'toolName' | 'action' | 'reason' | 'category' | 'hostAlias' | 'abortSignal'
    >
  ): Promise<{ needsApproval: boolean; reason: string }> {
    const prompt = [
      '你是一个基础设施桌面 Agent 的安全审批器。请判断下面的操作是否必须先经过用户人工确认。',
      '放行（needsApproval: false）：只读查询、查看/展开/折叠日志或详情、切换标签页、筛选搜索、点击普通浏览链接、在搜索框输入检索词等无副作用浏览操作。',
      '需要审批（needsApproval: true）：修改主机/账号/跳板配置、执行有副作用的变更命令、写入/覆盖/删除文件、上传下载、安装软件、重启或停止服务、',
      '在网页上点击提交/保存/删除/发布/重跑任务/合并/支付/登出等会改变外部状态的按钮、发送消息、或访问敏感凭据。',
      '仅在确实存在状态变更或安全风险时要求审批，不要拦截无害的页面查看动作。',
      '',
      `用户当前目标：${this.deps.userGoal || '（未提供）'}`,
      `工具：${options.toolName}`,
      `操作摘要：${options.action}`,
      `操作目标：${options.hostAlias}`,
      `默认分类：${options.category === 'readonly' ? '只读' : '变更'}`,
      `Agent 的理由：${options.reason}`,
      '',
      '只返回一个 JSON 对象，不要使用 Markdown 代码块：',
      '{"needsApproval": true 或 false, "reason": "一句简短中文理由"}'
    ].join('\n')

    try {
      const result = await generateText({
        model: this.deps.model,
        instructions:
          'You are a pragmatic security reviewer for an infrastructure operations agent. Allow harmless read/view UI interactions; require approval for state mutations or risky actions. Reply only with compact JSON.',
        prompt,
        temperature: 0,
        maxOutputTokens: 1024,
        abortSignal: options.abortSignal
      })
      const parsed = parseJudgeResponse(result.text)
      if (!parsed) {
        return {
          needsApproval: true,
          reason: '自动审批结果无法解析，已转为人工确认'
        }
      }
      return parsed
    } catch (error) {
      if (options.abortSignal?.aborted) {
        return { needsApproval: true, reason: '操作已中止' }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        needsApproval: true,
        reason: `自动审批不可用（${truncateText(message, 100)}），已转为人工确认`
      }
    }
  }

  private buildAuditEntry(
    options: GatedActionMeta,
    auditId: string,
    status: AuditLogEntry['status'],
    outputPreview?: string,
    durationMs?: number
  ): AuditLogEntry {
    return {
      id: `audit-${auditId}`,
      threadId: this.deps.threadId,
      messageId: this.deps.messageId,
      toolCallId: options.toolCallId,
      hostId: options.hostId ?? '',
      hostAlias: options.hostAlias,
      timestamp: new Date().toTimeString().slice(0, 5),
      command: options.action,
      summary: options.reason.trim() || options.action,
      category: options.category,
      status,
      ...(outputPreview !== undefined
        ? { outputPreview: truncateText(outputPreview, MAX_AUDIT_PREVIEW_CHARS) }
        : {}),
      ...(durationMs !== undefined ? { durationMs } : {})
    }
  }

  async runGated<T extends { ok: boolean }>(
    options: GatedActionOptions<T>
  ): Promise<T | ToolFailure> {
    const cached = this.deps.approvalGate.getCachedDecision(options.toolCallId)
    if (cached === 'rejected') {
      return { ok: false, status: 'rejected', error: '用户已拒绝执行该操作' }
    }
    this.deps.approvalGate.markActive(options.toolCallId)
    try {
      return await this.runGatedActive(options)
    } finally {
      this.deps.approvalGate.markInactive(options.toolCallId)
    }
  }

  private async runGatedActive<T extends { ok: boolean }>(
    options: GatedActionOptions<T>
  ): Promise<T | ToolFailure> {
    const cached = this.deps.approvalGate.getCachedDecision(options.toolCallId)
    const auditId = randomUUID().slice(0, 8)
    const shouldAudit = options.audit ?? true
    const policyLabel = getApprovalPolicyLabel(this.deps.approvalPolicy)
    let needsApproval = false
    let autoReason = ''

    if (!cached) {
      if (this.deps.approvalPolicy === 'full-auto') {
        needsApproval = false
      } else if (this.deps.approvalPolicy === 'confirm-all') {
        needsApproval = true
      } else if (options.category === 'readonly') {
        needsApproval = false
      } else {
        const judged = await this.judgeAction(options)
        needsApproval = judged.needsApproval
        autoReason = judged.reason
      }
    }

    let approvalPart:
      | (MessagePart & { type: 'approval-request' })
      | null = null

    if (needsApproval) {
      const reasonWithJudge = autoReason.trim()
        ? `${options.reason}（${policyLabel}：${autoReason.trim()}）`
        : options.reason
      approvalPart = {
        id: `part-approval-${randomUUID().slice(0, 8)}`,
        type: 'approval-request',
        toolCallId: options.toolCallId,
        toolName: options.toolName,
        hostId: options.hostId ?? '',
        hostAlias: options.hostAlias,
        command: options.action,
        reason: reasonWithJudge,
        status: 'pending'
      }
      this.deps.upsertPart(approvalPart)
      if (shouldAudit) {
        this.deps.onAuditUpdate?.(
          this.buildAuditEntry(options, auditId, 'pending', '等待人工确认后执行')
        )
      }

      const decision = await this.deps.approvalGate.waitForDecision(
        {
          threadId: this.deps.threadId,
          messageId: this.deps.messageId,
          toolCallId: options.toolCallId,
          toolName: options.toolName,
          hostId: options.hostId ?? '',
          hostAlias: options.hostAlias,
          command: options.action,
          reason: reasonWithJudge,
          category: options.category
        },
        options.abortSignal
      )
      if (decision === 'rejected') {
        this.deps.upsertPart({
          ...approvalPart,
          status: 'rejected',
          resultSummary: '用户已拒绝执行此操作'
        })
        if (shouldAudit) {
          this.deps.onAuditUpdate?.(
            this.buildAuditEntry(
              options,
              auditId,
              'rejected',
              '用户已拒绝执行此操作',
              undefined
            )
          )
        }
        return { ok: false, status: 'rejected', error: '用户已拒绝执行该操作' }
      }

    }

    const startedAt = Date.now()
    let executionPart:
      | (MessagePart & { type: 'execution-badge' })
      | null = null
    let activePart:
      | (MessagePart & { type: 'execution-badge' })
      | (MessagePart & { type: 'approval-request' })
      | null = null
    let liveOutput = ''
    let liveDirty = false
    let liveStopped = false
    let liveTimer: ReturnType<typeof setInterval> | null = null
    const flushLiveOutput = (): void => {
      if (!activePart || !liveDirty) return
      liveDirty = false
      activePart = { ...activePart, liveOutput }
      this.deps.upsertPart(activePart)
    }
    const stopLiveOutput = (): void => {
      liveStopped = true
      if (liveTimer !== null) {
        clearInterval(liveTimer)
        liveTimer = null
      }
      flushLiveOutput()
      activePart = null
    }
    const onOutput: CommandOutputListener = (_stream, text) => {
      if (liveStopped || !text) return
      liveOutput = appendLiveOutput(liveOutput, text)
      liveDirty = true
      if (liveTimer === null) {
        liveTimer = setInterval(flushLiveOutput, LIVE_OUTPUT_FLUSH_MS)
      }
    }
    if (approvalPart) {
      approvalPart = {
        ...approvalPart,
        status: 'approved',
        resultSummary: '已批准，正在执行',
        startedAt
      }
      activePart = approvalPart
      this.deps.upsertPart(approvalPart)
      if (shouldAudit) {
        this.deps.onAuditUpdate?.(
          this.buildAuditEntry(options, auditId, 'pending', '已批准，正在执行')
        )
      }
    } else {
      executionPart = {
        id: `part-exec-${randomUUID().slice(0, 8)}`,
        type: 'execution-badge',
        toolCallId: options.toolCallId,
        toolName: options.toolName,
        hostId: options.hostId ?? '',
        hostAlias: options.hostAlias,
        command: options.action,
        status: 'running',
        startedAt
      }
      activePart = executionPart
      this.deps.upsertPart(executionPart)
      if (shouldAudit) {
        this.deps.onAuditUpdate?.(this.buildAuditEntry(options, auditId, 'pending', '正在执行'))
      }
    }

    let result: T | ToolFailure
    try {
      result = await options.execute(onOutput)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      result = { ok: false, error: message }
    }
    stopLiveOutput()
    const durationMs = Date.now() - startedAt
    const success = Boolean(result.ok)
    const summary = options.summarize
      ? success
        ? options.summarize(result as T)
        : summarizeValue(result)
      : summarizeValue(result)
    const summaryForUi = truncateText(summary || (success ? '操作完成' : '执行失败'), MAX_SUMMARY_CHARS)

    if (shouldAudit) {
      this.deps.onAuditUpdate?.(
        this.buildAuditEntry(
          options,
          auditId,
          success ? 'completed' : 'failed',
          summaryForUi,
          durationMs
        )
      )
    }

    if (approvalPart) {
      this.deps.upsertPart({
        ...approvalPart,
        status: success ? 'executed' : 'failed',
        resultSummary: summaryForUi,
        ...(liveOutput ? { liveOutput } : {})
      })
    } else if (executionPart) {
      this.deps.upsertPart({
        ...executionPart,
        status: success ? 'completed' : 'failed',
        resultSummary: summaryForUi,
        ...(liveOutput ? { liveOutput } : {})
      })
    }

    return result
  }
}
