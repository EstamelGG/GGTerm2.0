import { AUTO_COMPACTION_TRIGGER_RATIO } from '@shared/context-window'
import {
  calibrateTokenEstimator,
  computeCanonicalPrefixHash,
  estimateTextTokens,
  type TokenCalibrationState
} from '@shared/token-budget'
import type { ImageAttachmentInput } from '@shared/types'

export interface CompactableMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  images?: ImageAttachmentInput[]
}

export interface CompactionPlan {
  shouldCompact: boolean
  cutIndex: number
  prefixHash: string
  estimatedTokens: number
  retryOutputBudget: number
}

const PROGRESSIVE_CUT_RATIOS = [0.6, 0.45, 0.3] as const

/**
 * Computes safe context compaction cuts using calibrated CJK/ASCII token estimates,
 * canonical prefix hashing, and `user`-role summary injection for broad provider compatibility.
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

  plan(messages: readonly CompactableMessage[], contextWindow: number): CompactionPlan {
    const totalTokens = this.estimate(messages)
    const threshold = Math.floor(contextWindow * AUTO_COMPACTION_TRIGGER_RATIO)
    const retryOutputBudget = Math.min(8192, Math.max(2048, Math.floor(contextWindow * 0.12)))

    if (totalTokens < threshold || messages.length < 6) {
      return {
        shouldCompact: false,
        cutIndex: 0,
        prefixHash: '',
        estimatedTokens: totalTokens,
        retryOutputBudget
      }
    }

    for (const ratio of PROGRESSIVE_CUT_RATIOS) {
      const cutIndex = Math.max(2, Math.floor(messages.length * ratio))
      const prefix = messages.slice(0, cutIndex)
      if (prefix.length >= 2) {
        return {
          shouldCompact: true,
          cutIndex,
          prefixHash: computeCanonicalPrefixHash(prefix.map((m) => `${m.role}:${m.content}`)),
          estimatedTokens: totalTokens,
          retryOutputBudget
        }
      }
    }

    return {
      shouldCompact: false,
      cutIndex: 0,
      prefixHash: '',
      estimatedTokens: totalTokens,
      retryOutputBudget
    }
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
