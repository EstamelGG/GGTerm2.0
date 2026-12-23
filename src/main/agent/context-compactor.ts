import {
  calibrateTokenEstimator,
  estimateTextTokens,
  type TokenCalibrationState
} from '@shared/token-budget'
import type { ModelMessage } from 'ai'
import type { ImageAttachmentInput } from '@shared/types'

export interface CompactableMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  images?: ImageAttachmentInput[]
  sourceIds?: string[]
  modelMessages?: ModelMessage[]
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

function estimateModelMessageTokens(
  messages: readonly ModelMessage[],
  calibration: TokenCalibrationState
): number {
  let total = 0
  for (const message of messages) {
    if (typeof message.content === 'string') {
      total += estimateTextTokens(message.content, calibration)
      continue
    }
    for (const part of message.content) {
      if (part.type === 'text') {
        total += estimateTextTokens(part.text, calibration)
      } else if (part.type === 'tool-call') {
        total += estimateTextTokens(
          `${part.toolName}\n${safeJson(part.input)}`,
          calibration
        )
      } else if (part.type === 'tool-result') {
        total += estimateTextTokens(
          `${part.toolName}\n${safeJson(part.output)}`,
          calibration
        )
      } else if (part.type === 'image' || part.type === 'file') {
        total += 1024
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
      estimatedPromptTokens,
      actualPromptTokens
    )
    return this.calibration
  }

  buildUserSummaryMessage(summaryBody: string, prefixHash: string): CompactableMessage {
    return {
      id: `summary-${prefixHash}`,
      role: 'user',
      content: `[上下文压缩摘要 · prefix:${prefixHash}]\n${summaryBody.trim()}`
    }
  }

  estimate(messages: readonly CompactableMessage[]): number {
    return messages.reduce(
      (sum, msg) => {
        const contentTokens = estimateTextTokens(msg.content, this.calibration)
        const modelTokens = msg.modelMessages?.length
          ? estimateModelMessageTokens(msg.modelMessages, this.calibration)
          : 0
        return sum + Math.max(contentTokens, modelTokens)
      },
      0
    )
  }
}
