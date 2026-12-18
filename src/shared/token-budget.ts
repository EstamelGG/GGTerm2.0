export interface TokenCalibrationState {
  scaleFactor: number
  sampleCount: number
}

const CJK_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g

/**
 * Estimates tokens with separate CJK and ASCII densities (~1.5 chars/token for CJK,
 * ~3.8 chars/token for ASCII/code), then scales by live provider usage calibration.
 */
export function estimateTextTokens(text: string, calibration?: TokenCalibrationState): number {
  if (!text) return 0
  const cjkMatches = text.match(CJK_REGEX)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const nonCjkCount = Math.max(0, text.length - cjkCount)
  const rawEstimate = cjkCount / 1.5 + nonCjkCount / 3.8
  const scale = calibration ? calibration.scaleFactor : 1
  return Math.max(1, Math.ceil(rawEstimate * scale))
}

/**
 * Updates bidirectional calibration using actual prompt tokens reported via
 * `@ai-sdk/openai-compatible` with `includeUsage: true`.
 */
export function calibrateTokenEstimator(
  state: TokenCalibrationState,
  estimatedTokens: number,
  actualPromptTokens: number
): TokenCalibrationState {
  if (estimatedTokens <= 0 || actualPromptTokens <= 0) {
    return state
  }
  const observedRatio = Math.min(2.5, Math.max(0.4, actualPromptTokens / estimatedTokens))
  const alpha = state.sampleCount === 0 ? 0.5 : 0.25
  return {
    scaleFactor: Number((state.scaleFactor * (1 - alpha) + observedRatio * alpha).toFixed(4)),
    sampleCount: state.sampleCount + 1
  }
}

/**
 * Canonical FNV-1a 64-bit hex fingerprint over normalized prefix items so compacted
 * summaries remain invalidation-safe across restarts.
 */
export function computeCanonicalPrefixHash(parts: readonly string[]): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn

  for (const part of parts) {
    const normalized = part.replace(/\r\n/g, '\n')
    for (let i = 0; i < normalized.length; i++) {
      hash ^= BigInt(normalized.charCodeAt(i))
      hash = (hash * prime) & mask
    }
    hash ^= 0x1fn
    hash = (hash * prime) & mask
  }

  return hash.toString(16).padStart(16, '0')
}

export function formatCompactTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1_000_000) {
    const m = value / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`
  }
  if (value >= 1_000) {
    const k = value / 1_000
    return k >= 100
      ? `${Math.round(k)}k`
      : `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, '')}k`
  }
  return `${Math.round(value)}`
}
