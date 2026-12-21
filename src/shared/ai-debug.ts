export type AiDebugRoundKind = 'model' | 'judge' | 'compaction'
export type AiDebugRoundStatus = 'running' | 'completed' | 'failed' | 'aborted'

export interface AiDebugUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  reasoningTokens?: number
  cachedInputTokens?: number
}

export interface AiDebugJudgeInfo {
  toolName?: string
  action?: string
  reason?: string
  category?: string
  prompt?: string
  rawOutput?: string
  parsed?: { needsApproval: boolean; reason: string } | null
  parseFailed?: boolean
}

export interface AiDebugToolCall {
  toolCallId?: string
  toolName?: string
  input?: unknown
  output?: unknown
  error?: unknown
}

export interface AiDebugRoundSummary {
  id: string
  threadId: string
  messageId?: string
  runId?: string
  agentLabel?: string
  kind: AiDebugRoundKind
  stepNumber?: number
  status: AiDebugRoundStatus
  startedAt: number
  finishedAt?: number
  durationMs?: number
  provider?: string
  modelId?: string
  modelLabel?: string
  approvalPolicy?: string
  reasoningEffort?: string
  preview?: string
  error?: string
  usage?: AiDebugUsage
  finishReason?: string
  toolNames?: string[]
  judgeAction?: string
  judgeParseFailed?: boolean
  judgeNeedsApproval?: boolean
  messageCount?: number
  toolCallCount?: number
  toolResultCount?: number
}

export interface AiDebugRound extends AiDebugRoundSummary {
  instructions?: string
  messages?: unknown[]
  activeTools?: string[]
  text?: string
  reasoning?: string
  toolCalls?: AiDebugToolCall[]
  warnings?: unknown
  performance?: unknown
  request?: unknown
  response?: unknown
  judge?: AiDebugJudgeInfo
}
