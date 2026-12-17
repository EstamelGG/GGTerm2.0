import type { ReasoningEffort } from './types'

export const REASONING_EFFORT_VALUES = [
  'default',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const satisfies readonly ReasoningEffort[]

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  default: '默认',
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高'
}

export function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  if (typeof value !== 'string') return 'default'
  const normalized = value.trim().toLowerCase()
  return (REASONING_EFFORT_VALUES as readonly string[]).includes(normalized)
    ? (normalized as ReasoningEffort)
    : 'default'
}

export function normalizeReasoningEfforts(value: unknown): ReasoningEffort[] {
  if (!Array.isArray(value)) return []
  const found = new Set<ReasoningEffort>()
  for (const item of value) {
    const normalized = normalizeReasoningEffort(item)
    if (normalized !== 'default') found.add(normalized)
  }
  return REASONING_EFFORT_VALUES.filter(
    (effort) => effort !== 'default' && found.has(effort)
  )
}

export function getReasoningEffortLabel(effort: ReasoningEffort): string {
  return REASONING_EFFORT_LABELS[effort] ?? REASONING_EFFORT_LABELS.default
}
