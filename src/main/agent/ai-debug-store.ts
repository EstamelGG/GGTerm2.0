import { randomUUID } from 'node:crypto'
import type {
  AiDebugJudgeInfo,
  AiDebugRound,
  AiDebugRoundKind,
  AiDebugRoundStatus,
  AiDebugRoundSummary,
  AiDebugToolCall,
  AiDebugUsage
} from '@shared/ai-debug'

const MAX_DEBUG_ROUNDS = 80
const MAX_DEBUG_STRING = 16_000
const MAX_DEBUG_ARRAY = 120
const MAX_DEBUG_OBJECT_KEYS = 120
const MAX_DEBUG_DEPTH = 10

function truncateDebugString(value: string): string {
  if (value.startsWith('data:')) {
    return `[data URL: ${value.slice(0, 48)}… (${value.length} chars)]`
  }
  if (value.length <= MAX_DEBUG_STRING) return value
  return `${value.slice(0, MAX_DEBUG_STRING)}\n…（已截断，原始长度 ${value.length} 字符）`
}

function sanitizeDebugValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return truncateDebugString(value)
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'boolean') return value
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`
  if (typeof value === 'symbol') return String(value)
  if (depth >= MAX_DEBUG_DEPTH) return '[Max depth]'
  if (ArrayBuffer.isView(value)) return `[binary ${value.byteLength} bytes]`
  if (value instanceof ArrayBuffer) return `[binary ${value.byteLength} bytes]`
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    if (Array.isArray(value)) {
      const items = value
        .slice(0, MAX_DEBUG_ARRAY)
        .map((item) => sanitizeDebugValue(item, depth + 1, seen))
      if (value.length > MAX_DEBUG_ARRAY) {
        items.push(`…（还有 ${value.length - MAX_DEBUG_ARRAY} 项）`)
      }
      return items
    }
    const record = value as Record<string, unknown>
    const imageLike =
      typeof record.image === 'string' &&
      typeof record.mediaType === 'string' &&
      typeof record.type === 'string' &&
      record.type === 'image'
    const out: Record<string, unknown> = {}
    const entries = Object.entries(record)
    for (const [key, item] of entries.slice(0, MAX_DEBUG_OBJECT_KEYS)) {
      if (imageLike && key === 'image' && typeof item === 'string') {
        out[key] = `[image ${String(record.mediaType)} · ${item.length} chars]`
      } else {
        out[key] = sanitizeDebugValue(item, depth + 1, seen)
      }
    }
    if (entries.length > MAX_DEBUG_OBJECT_KEYS) {
      out.__truncatedKeys = entries.length - MAX_DEBUG_OBJECT_KEYS
    }
    return out
  }
  return String(value)
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function normalizeAiDebugUsage(value: unknown): AiDebugUsage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const inputDetails =
    record.inputTokenDetails && typeof record.inputTokenDetails === 'object'
      ? (record.inputTokenDetails as Record<string, unknown>)
      : null
  const outputDetails =
    record.outputTokenDetails && typeof record.outputTokenDetails === 'object'
      ? (record.outputTokenDetails as Record<string, unknown>)
      : null
  const inputTokens = asFiniteNumber(record.inputTokens)
  const outputTokens = asFiniteNumber(record.outputTokens)
  const totalTokens = asFiniteNumber(record.totalTokens)
  const reasoningTokens = asFiniteNumber(outputDetails?.reasoningTokens)
  const cachedInputTokens = asFiniteNumber(inputDetails?.cacheReadTokens)
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    reasoningTokens === undefined &&
    cachedInputTokens === undefined
  ) {
    return undefined
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {})
  }
}

export interface AiDebugRoundStartInput {
  threadId: string
  messageId?: string
  runId?: string
  agentLabel?: string
  kind: AiDebugRoundKind
  stepNumber?: number
  provider?: string
  modelId?: string
  modelLabel?: string
  approvalPolicy?: string
  reasoningEffort?: string
  instructions?: unknown
  messages?: unknown
  activeTools?: readonly string[]
  judge?: AiDebugJudgeInfo
}

export interface AiDebugRoundPatch {
  status?: AiDebugRoundStatus
  provider?: string
  modelId?: string
  modelLabel?: string
  instructions?: unknown
  messages?: unknown
  text?: string
  reasoning?: string
  toolCalls?: unknown
  toolResults?: unknown
  usage?: unknown
  finishReason?: string
  warnings?: unknown
  performance?: unknown
  request?: unknown
  response?: unknown
  error?: string
  judge?: Partial<AiDebugJudgeInfo>
}

function previewForRound(round: AiDebugRound): string {
  if (round.error) return round.error
  if (round.kind === 'judge') {
    const action = round.judge?.action || round.judge?.reason || round.judge?.toolName || '审批判断'
    if (round.judge?.parseFailed) {
      const raw = round.judge.rawOutput?.replace(/\s+/g, ' ').trim()
      return raw ? `解析失败 · ${action} · 原始输出：${raw.slice(0, 90)}` : `解析失败 · ${action}（空输出）`
    }
    return action
  }
  if (round.kind === 'compaction') {
    const text = round.text?.replace(/\s+/g, ' ').trim()
    return text ? `上下文摘要 · ${text.slice(0, 110)}` : '上下文压缩'
  }
  const text = round.text?.replace(/\s+/g, ' ').trim()
  if (text) return text.slice(0, 120)
  const toolNames = round.toolCalls?.map((call) => call.toolName).filter(Boolean) ?? []
  const uniqueTools = Array.from(new Set(toolNames))
  if (uniqueTools.length > 0) return `调用工具：${uniqueTools.join('、')}`
  const reasoning = round.reasoning?.replace(/\s+/g, ' ').trim()
  if (reasoning) return reasoning.slice(0, 120)
  if (round.status === 'running') return '等待模型响应…'
  if (round.status === 'aborted') return '已中止'
  return '无文本输出'
}

function toSummary(round: AiDebugRound): AiDebugRoundSummary {
  const toolCalls = (round.toolCalls ?? []) as AiDebugToolCall[]
  const toolNames = Array.from(
    new Set(
      [
        ...toolCalls
          .map((call) => call.toolName)
          .filter((name): name is string => typeof name === 'string' && name.length > 0),
        ...(round.activeTools ?? [])
      ]
    )
  )
  return {
    id: round.id,
    threadId: round.threadId,
    ...(round.messageId ? { messageId: round.messageId } : {}),
    ...(round.runId ? { runId: round.runId } : {}),
    ...(round.agentLabel ? { agentLabel: round.agentLabel } : {}),
    kind: round.kind,
    ...(round.stepNumber !== undefined ? { stepNumber: round.stepNumber } : {}),
    status: round.status,
    startedAt: round.startedAt,
    ...(round.finishedAt !== undefined ? { finishedAt: round.finishedAt } : {}),
    ...(round.durationMs !== undefined ? { durationMs: round.durationMs } : {}),
    ...(round.provider ? { provider: round.provider } : {}),
    ...(round.modelId ? { modelId: round.modelId } : {}),
    ...(round.modelLabel ? { modelLabel: round.modelLabel } : {}),
    ...(round.approvalPolicy ? { approvalPolicy: round.approvalPolicy } : {}),
    ...(round.reasoningEffort ? { reasoningEffort: round.reasoningEffort } : {}),
    preview: previewForRound(round),
    ...(round.error ? { error: round.error } : {}),
    ...(round.usage ? { usage: round.usage } : {}),
    ...(round.finishReason ? { finishReason: round.finishReason } : {}),
    toolNames,
    ...(round.judge?.action ? { judgeAction: round.judge.action } : {}),
    ...(round.judge?.parseFailed !== undefined
      ? { judgeParseFailed: round.judge.parseFailed }
      : {}),
    ...(round.judge?.parsed !== undefined
      ? { judgeNeedsApproval: round.judge.parsed?.needsApproval }
      : {}),
    ...(round.messages ? { messageCount: round.messages.length } : {}),
    toolCallCount: toolCalls.length,
    toolResultCount: toolCalls.filter((call) => call.output !== undefined).length
  }
}

export class AiDebugStore {
  private readonly rounds: AiDebugRound[] = []

  startRound(input: AiDebugRoundStartInput): AiDebugRoundSummary {
    const round: AiDebugRound = {
      id: `ai-debug-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      ...(input.messageId ? { messageId: input.messageId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.agentLabel ? { agentLabel: input.agentLabel } : {}),
      kind: input.kind,
      ...(input.stepNumber !== undefined ? { stepNumber: input.stepNumber } : {}),
      status: 'running',
      startedAt: Date.now(),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.modelLabel ? { modelLabel: input.modelLabel } : {}),
      ...(input.approvalPolicy ? { approvalPolicy: input.approvalPolicy } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.instructions !== undefined
        ? {
            instructions:
              typeof input.instructions === 'string'
                ? truncateDebugString(input.instructions)
                : JSON.stringify(sanitizeDebugValue(input.instructions), null, 2)
          }
        : {}),
      ...(input.messages !== undefined
        ? { messages: sanitizeDebugValue(input.messages) as unknown[] }
        : {}),
      ...(input.activeTools ? { activeTools: [...input.activeTools] } : {}),
      ...(input.judge
        ? {
            judge: sanitizeDebugValue(input.judge) as AiDebugJudgeInfo
          }
        : {})
    }
    this.rounds.push(round)
    if (this.rounds.length > MAX_DEBUG_ROUNDS) {
      this.rounds.splice(0, this.rounds.length - MAX_DEBUG_ROUNDS)
    }
    return toSummary(round)
  }

  updateRound(roundId: string, patch: AiDebugRoundPatch): AiDebugRoundSummary | null {
    const round = this.rounds.find((item) => item.id === roundId)
    if (!round) return null
    if (patch.status) round.status = patch.status
    if (patch.provider) round.provider = patch.provider
    if (patch.modelId) round.modelId = patch.modelId
    if (patch.modelLabel) round.modelLabel = patch.modelLabel
    if (patch.instructions !== undefined) {
      round.instructions =
        typeof patch.instructions === 'string'
          ? truncateDebugString(patch.instructions)
          : JSON.stringify(sanitizeDebugValue(patch.instructions), null, 2)
    }
    if (patch.messages !== undefined) {
      round.messages = sanitizeDebugValue(patch.messages) as unknown[]
    }
    if (patch.text !== undefined) round.text = truncateDebugString(patch.text)
    if (patch.reasoning !== undefined) round.reasoning = truncateDebugString(patch.reasoning)
    if (patch.toolCalls !== undefined) {
      round.toolCalls = sanitizeDebugValue(patch.toolCalls) as AiDebugToolCall[]
    }
    if (patch.toolResults !== undefined) {
      const results = sanitizeDebugValue(patch.toolResults)
      if (Array.isArray(results)) {
        const existing = new Map(
          (round.toolCalls ?? []).map((call) => [call.toolCallId || '', call])
        )
        for (const item of results) {
          if (!item || typeof item !== 'object') continue
          const record = item as Record<string, unknown>
          const toolCallId = typeof record.toolCallId === 'string' ? record.toolCallId : ''
          const current = toolCallId ? existing.get(toolCallId) : undefined
          if (current) {
            current.output = record.output ?? record.error ?? record
          } else {
            round.toolCalls = [
              ...(round.toolCalls ?? []),
              {
                ...(toolCallId ? { toolCallId } : {}),
                ...(typeof record.toolName === 'string' ? { toolName: record.toolName } : {}),
                output: record.output ?? record.error ?? record
              }
            ]
          }
        }
      }
    }
    if (patch.usage !== undefined) {
      const usage = normalizeAiDebugUsage(patch.usage)
      if (usage) round.usage = usage
    }
    if (patch.finishReason !== undefined) round.finishReason = patch.finishReason
    if (patch.warnings !== undefined) round.warnings = sanitizeDebugValue(patch.warnings)
    if (patch.performance !== undefined) round.performance = sanitizeDebugValue(patch.performance)
    if (patch.request !== undefined) round.request = sanitizeDebugValue(patch.request)
    if (patch.response !== undefined) round.response = sanitizeDebugValue(patch.response)
    if (patch.error !== undefined) round.error = truncateDebugString(patch.error)
    if (patch.judge) {
      round.judge = {
        ...(round.judge ?? {}),
        ...(sanitizeDebugValue(patch.judge) as Partial<AiDebugJudgeInfo>)
      }
    }
    if (patch.status && patch.status !== 'running') {
      round.finishedAt = Date.now()
      round.durationMs = Math.max(0, round.finishedAt - round.startedAt)
    }
    return toSummary(round)
  }

  finishOpenRounds(
    filter: { threadId?: string; messageId?: string; runId?: string; kind?: AiDebugRoundKind },
    status: AiDebugRoundStatus,
    error?: string
  ): void {
    for (const round of this.rounds) {
      if (round.status !== 'running') continue
      if (filter.threadId && round.threadId !== filter.threadId) continue
      if (filter.messageId && round.messageId !== filter.messageId) continue
      if (filter.runId && round.runId !== filter.runId) continue
      if (filter.kind && round.kind !== filter.kind) continue
      this.updateRound(round.id, { status, ...(error ? { error } : {}) })
    }
  }

  listSummaries(threadId?: string | null): AiDebugRoundSummary[] {
    return this.rounds
      .filter((round) => !threadId || round.threadId === threadId)
      .map(toSummary)
  }

  snapshotThreadRounds(threadId: string): Iterable<AiDebugRound> {
    // updateRound replaces large fields, but patches individual tool outputs
    // in place. Pin just those mutable records before the first async write.
    const rounds = this.rounds.filter(round => round.threadId === threadId).map(round => ({
      ...round,
      ...(Array.isArray(round.toolCalls) ? { toolCalls: round.toolCalls.map(call => ({ ...call })) } : {})
    }))
    return {
      *[Symbol.iterator]() {
        for (const round of rounds) yield sanitizeDebugValue(round) as AiDebugRound
      }
    }
  }

  getRound(roundId: string): AiDebugRound | null {
    const round = this.rounds.find((item) => item.id === roundId)
    if (!round) return null
    return sanitizeDebugValue(round) as AiDebugRound
  }

  clear(threadId?: string | null): void {
    if (!threadId) {
      this.rounds.length = 0
      return
    }
    for (let index = this.rounds.length - 1; index >= 0; index -= 1) {
      if (this.rounds[index]!.threadId === threadId) this.rounds.splice(index, 1)
    }
  }
}

export const aiDebugStore = new AiDebugStore()
