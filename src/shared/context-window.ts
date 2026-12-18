import type { ContextWindowSource, ModelPreset } from './types'

export const DEFAULT_CONTEXT_WINDOW = 128_000
export const AUTO_COMPACTION_TRIGGER_RATIO = 0.78
export const AUTO_COMPACTION_WARNING_RATIO = 0.75

export interface ResolvedContextWindow {
  contextWindow: number
  contextWindowSource: ContextWindowSource
}

export function resolveModelContextWindow(
  model?: Pick<ModelPreset, 'contextWindow' | 'contextWindowSource'> | null
): ResolvedContextWindow {
  if (
    model &&
    Number.isFinite(model.contextWindow) &&
    model.contextWindow > 0 &&
    model.contextWindowSource !== 'manual' &&
    model.contextWindowSource !== 'unknown'
  ) {
    return {
      contextWindow: Math.round(model.contextWindow),
      contextWindowSource: model.contextWindowSource ?? 'api'
    }
  }

  return {
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    contextWindowSource: 'default'
  }
}
