import { errorMessage } from '@shared/error-message'
import type { AiDebugRoundKind, AiDebugRoundStatus } from '@shared/ai-debug'
import { aiDebugStore } from './ai-debug-store'

export interface ModelDebugContext {
  threadId: string
  messageId?: string
  runId?: string
  agentLabel?: string
  kind?: AiDebugRoundKind
  provider?: string
  modelId?: string
  modelLabel?: string
  approvalPolicy?: string
  reasoningEffort?: string
}

interface StepStartLike {
  callId?: string
  stepNumber?: number
  provider?: string
  modelId?: string
  instructions?: unknown
  messages?: unknown
  activeTools?: readonly string[]
  tools?: Record<string, unknown>
}

interface StepEndLike {
  callId?: string
  stepNumber?: number
  text?: string
  reasoningText?: string
  toolCalls?: unknown
  toolResults?: unknown
  usage?: unknown
  finishReason?: string
  rawFinishReason?: string
  warnings?: unknown
  performance?: unknown
  request?: unknown
  response?: unknown
}

interface StepErrorLike extends StepStartLike {
  error?: unknown
}

export function createModelDebugHooks(ctx: ModelDebugContext) {
  const roundByKey = new Map<string, string>()
  const openRoundIds = new Set<string>()
  let fallbackRoundId: string | null = null
  const keyFor = (event: { callId?: string; stepNumber?: number }) =>
    `${event.callId ?? 'call'}:${event.stepNumber ?? 0}`

  const finishRound = (
    roundId: string,
    status: AiDebugRoundStatus,
    error?: string
  ) => {
    if (!openRoundIds.has(roundId)) return
    openRoundIds.delete(roundId)
    aiDebugStore.updateRound(roundId, {
      status,
      ...(error ? { error } : {})
    })
  }

  const finishOpen = (status: AiDebugRoundStatus, error?: string) => {
    for (const roundId of Array.from(openRoundIds)) {
      finishRound(roundId, status, error)
    }
    roundByKey.clear()
    fallbackRoundId = null
  }

  const hooks = {
    onStepStart: (event: StepStartLike) => {
      const summary = aiDebugStore.startRound({
        threadId: ctx.threadId,
        ...(ctx.messageId ? { messageId: ctx.messageId } : {}),
        ...(ctx.runId ? { runId: ctx.runId } : {}),
        ...(ctx.agentLabel ? { agentLabel: ctx.agentLabel } : {}),
        kind: ctx.kind ?? 'model',
        stepNumber: (event.stepNumber ?? 0) + 1,
        ...(event.provider || ctx.provider ? { provider: event.provider ?? ctx.provider } : {}),
        ...(event.modelId || ctx.modelId ? { modelId: event.modelId ?? ctx.modelId } : {}),
        ...(ctx.modelLabel ? { modelLabel: ctx.modelLabel } : {}),
        ...(ctx.approvalPolicy ? { approvalPolicy: ctx.approvalPolicy } : {}),
        ...(ctx.reasoningEffort ? { reasoningEffort: ctx.reasoningEffort } : {}),
        ...(event.instructions !== undefined ? { instructions: event.instructions } : {}),
        ...(event.messages !== undefined ? { messages: event.messages } : {}),
        activeTools: Array.isArray(event.activeTools)
          ? [...event.activeTools]
          : Object.keys(event.tools ?? {})
      })
      const key = keyFor(event)
      roundByKey.set(key, summary.id)
      openRoundIds.add(summary.id)
      fallbackRoundId = summary.id
    },
    onStepEnd: (event: StepEndLike) => {
      const key = keyFor(event)
      const roundId = roundByKey.get(key) ?? fallbackRoundId
      if (!roundId || !openRoundIds.has(roundId)) return
      openRoundIds.delete(roundId)
      roundByKey.delete(key)
      aiDebugStore.updateRound(roundId, {
        status: event.finishReason === 'error' ? 'failed' : 'completed',
        ...(event.text !== undefined ? { text: event.text } : {}),
        ...(event.reasoningText !== undefined ? { reasoning: event.reasoningText } : {}),
        ...(event.toolCalls !== undefined ? { toolCalls: event.toolCalls } : {}),
        ...(event.toolResults !== undefined ? { toolResults: event.toolResults } : {}),
        ...(event.usage !== undefined ? { usage: event.usage } : {}),
        ...(event.finishReason
          ? {
              finishReason: event.rawFinishReason
                ? `${event.finishReason} (${event.rawFinishReason})`
                : event.finishReason
            }
          : {}),
        ...(event.warnings !== undefined ? { warnings: event.warnings } : {}),
        ...(event.performance !== undefined ? { performance: event.performance } : {}),
        ...(event.request !== undefined ? { request: event.request } : {}),
        ...(event.response !== undefined ? { response: event.response } : {})
      })
    },
    onStepError: (event: StepErrorLike) => {
      const key = keyFor(event)
      const roundId = roundByKey.get(key) ?? fallbackRoundId
      if (!roundId) return
      finishRound(roundId, 'failed', errorMessage(event.error))
    },
    onAbort: () => {
      finishOpen('aborted', '已停止执行')
    }
  }

  return { hooks, finishOpen }
}
