import {
  calibrateTokenEstimator,
  estimateTextTokens,
  type TokenCalibrationState
} from '@shared/token-budget'
import type { ImageAttachmentInput } from '@shared/types'

export interface CompactableMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  images?: ImageAttachmentInput[]
  sourceIds?: string[]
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
      (sum, msg) => sum + estimateTextTokens(msg.content, this.calibration),
      0
    )
  }
}
