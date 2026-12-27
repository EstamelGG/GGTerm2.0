import {
  calibrateTokenEstimator,
  estimateTextTokens,
  type TokenCalibrationState
} from '@shared/token-budget'
import type { ModelMessage } from 'ai'
import { AUTO_COMPACTION_TRIGGER_RATIO, DEFAULT_CONTEXT_WINDOW } from '@shared/context-window'
import type { ImageAttachmentInput } from '@shared/types'

export interface CompactableMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  images?: ImageAttachmentInput[]
  sourceIds?: string[]
  modelMessages?: ModelMessage[]
}

const IMAGE_TOKEN_ESTIMATE = 1024

export function contextBudget(requested: number) {
  const window = Number.isFinite(requested) && requested > 0 ? requested : DEFAULT_CONTEXT_WINDOW
  const outputReserve = Math.max(1, Math.min(
    8192,
    Math.floor(window / 4),
    Math.max(2048, Math.floor(window * 0.12))
  ))
  return {
    window,
    outputReserve,
    threshold: Math.floor((window - outputReserve) * AUTO_COMPACTION_TRIGGER_RATIO)
  }
}

export function compactionCuts(count: number, previous: number, manual: boolean): number[] {
  const remaining = count - previous
  const ratios = manual ? [1, 0.6, 0.45, 0.3] : [0.6, 0.45, 0.3]
  const cuts = ratios.map(ratio =>
    Math.min(count - 1, Math.max(2, previous + Math.max(1, Math.floor(remaining * ratio))))
  )
  return [...new Set(cuts)].filter(cut => cut > previous && cut >= 2).slice(0, 3)
}

export function isContextOverflow(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { message, code, responseBody } = error as Record<string, unknown>
  const detail = [message, code, responseBody].filter(item => typeof item === 'string').join(' ')
  return /context[_ ]length[_ ]exceeded|maximum context (?:length|window)|(?:prompt|input) (?:is )?too long|too many input tokens|上下文(?:长度|窗口)?(?:过长|超出|超过)/i.test(detail)
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

function estimateModelMessageTokens(
  messages: readonly ModelMessage[]
): number {
  let total = 0
  for (const message of messages) {
    if (typeof message.content === 'string') {
      total += estimateTextTokens(message.content)
      continue
    }
    for (const part of message.content) {
      if (part.type === 'text') {
        total += estimateTextTokens(part.text)
      } else if (part.type === 'tool-call') {
        total += estimateTextTokens(
          `${part.toolName}\n${safeJson(part.input)}`
        )
      } else if (part.type === 'tool-result') {
        total += estimateTextTokens(
          `${part.toolName}\n${safeJson(part.output)}`
        )
      } else if (part.type === 'image' || part.type === 'file') {
        total += IMAGE_TOKEN_ESTIMATE
      }
    }
  }
  return total
}

/**
 * Calibrates CJK/ASCII token estimates against live provider usage and builds
 * `user`-role summary messages for broad provider compatibility.
 */
export class ContextCompactor {
  private calibration: TokenCalibrationState = {
    scaleFactor: 1,
    sampleCount: 0
  }

  recordProviderUsage(estimatedPromptTokens: number, actualPromptTokens: number): TokenCalibrationState {
    this.calibration = calibrateTokenEstimator(
      this.calibration,
      estimatedPromptTokens / this.calibration.scaleFactor,
      actualPromptTokens
    )
    return this.calibration
  }

  static buildUserSummaryMessage(summaryBody: string, prefixHash: string): CompactableMessage {
    return {
      id: `summary-${prefixHash}`,
      role: 'user',
      content: `[上下文压缩摘要 · prefix:${prefixHash}]\n${summaryBody.trim()}`
    }
  }

  estimateStep(messages: readonly ModelMessage[], overhead: number): number {
    return Math.ceil((estimateModelMessageTokens(messages) + overhead) * this.calibration.scaleFactor)
  }

  estimate(messages: readonly CompactableMessage[], overhead = 0): number {
    const total = messages.reduce(
      (sum, msg) => {
        const contentTokens = estimateTextTokens(msg.content) +
          (msg.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE
        const modelTokens = msg.modelMessages?.length
          ? estimateModelMessageTokens(msg.modelMessages)
          : 0
        return sum + Math.max(contentTokens, modelTokens)
      },
      overhead
    )
    return Math.ceil(total * this.calibration.scaleFactor)
  }
}
