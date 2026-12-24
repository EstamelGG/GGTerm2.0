import type { ModelPreset, ReasoningEffort } from './types'
import { translate } from './i18n'

const REASONING_EFFORT_LABELS: Record<string, string> = {
  default: '默认',
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高'
}

const REASONING_EFFORT_LIST_KEYS = [
  'reasoning_efforts',
  'reasoningEfforts',
  'supported_reasoning_efforts',
  'supportedReasoningEfforts',
  'reasoning_effort_levels',
  'reasoningEffortLevels',
  'supported_reasoning_levels',
  'supportedReasoningLevels',
  'reasoning_levels',
  'reasoningLevels'
] as const

const REASONING_OPTIONS_KEYS = ['reasoning_options', 'reasoningOptions'] as const

const REASONING_EFFORT_SINGLE_KEYS = [
  'reasoning_effort',
  'reasoningEffort',
  'supported_reasoning_effort',
  'supportedReasoningEffort'
] as const

const REASONING_METADATA_CONTAINERS = ['capabilities', 'metadata', 'meta', 'reasoning'] as const

const REASONING_EFFORT_ITEM_KEYS = [
  'effort',
  'reasoningEffort',
  'reasoning_effort',
  'value',
  'level'
] as const

function pushReasoningValues(
  target: string[],
  seen: Set<string>,
  value: unknown,
  depth = 0
): void {
  if (depth > 4 || value == null) return

  if (typeof value === 'string') {
    const normalized = value.trim()
    if (!normalized) return
    const key = normalized.toLowerCase()
    if (key === 'default' || seen.has(key)) return
    seen.add(key)
    target.push(normalized)
    return
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      pushReasoningValues(target, seen, item, depth + 1)
    }
    return
  }

  if (typeof value !== 'object') return
  const record = value as Record<string, unknown>
  if (
    typeof record.type === 'string' &&
    record.type.trim().toLowerCase() === 'effort' &&
    Array.isArray(record.values)
  ) {
    pushReasoningValues(target, seen, record.values, depth + 1)
    return
  }

  for (const key of REASONING_EFFORT_ITEM_KEYS) {
    const candidate = record[key]
    if (typeof candidate === 'string') {
      pushReasoningValues(target, seen, candidate, depth + 1)
      return
    }
  }
}

export function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  if (typeof value !== 'string') return 'default'
  const normalized = value.trim()
  if (!normalized) return 'default'
  return normalized.toLowerCase() === 'default' ? 'default' : normalized
}

function normalizeReasoningEfforts(value: unknown): ReasoningEffort[] {
  const efforts: ReasoningEffort[] = []
  pushReasoningValues(efforts, new Set<string>(), value)
  return efforts
}

export function extractModelReasoningEfforts(
  record: Record<string, unknown>
): ReasoningEffort[] {
  const explicitValues: unknown[] = []
  const singleValues: unknown[] = []

  const collectFrom = (source: Record<string, unknown>) => {
    for (const key of REASONING_EFFORT_LIST_KEYS) {
      if (source[key] !== undefined) explicitValues.push(source[key])
    }
    for (const key of REASONING_OPTIONS_KEYS) {
      if (source[key] !== undefined) explicitValues.push(source[key])
    }
    for (const key of REASONING_EFFORT_SINGLE_KEYS) {
      if (source[key] !== undefined) singleValues.push(source[key])
    }
  }

  collectFrom(record)
  for (const key of REASONING_METADATA_CONTAINERS) {
    const container = record[key]
    if (!container || typeof container !== 'object' || Array.isArray(container)) continue
    collectFrom(container as Record<string, unknown>)
  }

  const explicit = normalizeReasoningEfforts(explicitValues)
  if (explicit.length > 0) return explicit
  return normalizeReasoningEfforts(singleValues)
}

export function getReasoningEffortLabel(effort: ReasoningEffort): string {
  const normalized = normalizeReasoningEffort(effort)
  return translate(
    REASONING_EFFORT_LABELS[normalized] ??
    REASONING_EFFORT_LABELS[normalized.toLowerCase()] ??
    normalized
  )
}

const REASONING_COLOR_START = { hue: 204, saturation: 90, lightness: 65 }
const REASONING_COLOR_END = { hue: 272, saturation: 82, lightness: 54 }

function interpolateColorChannel(start: number, end: number, ratio: number): number {
  return Math.round(start + (end - start) * ratio)
}

export function getReasoningEffortColorAtRatio(ratio: number): string {
  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  const hue = interpolateColorChannel(
    REASONING_COLOR_START.hue,
    REASONING_COLOR_END.hue,
    clampedRatio
  )
  const saturation = interpolateColorChannel(
    REASONING_COLOR_START.saturation,
    REASONING_COLOR_END.saturation,
    clampedRatio
  )
  const lightness = interpolateColorChannel(
    REASONING_COLOR_START.lightness,
    REASONING_COLOR_END.lightness,
    clampedRatio
  )
  return `color-mix(in srgb, hsl(${hue} ${saturation}% ${lightness}%) 84%, var(--ink-primary))`
}

export function getReasoningEffortColor(
  efforts: readonly ReasoningEffort[],
  effort: ReasoningEffort | undefined
): string | undefined {
  if (!effort) return undefined
  const normalized = normalizeReasoningEffort(effort)
  if (normalized === 'default') return undefined
  const index = efforts.findIndex((item) => item.toLowerCase() === normalized.toLowerCase())
  if (index < 0) return undefined

  let ratio = efforts.length > 1 ? index / (efforts.length - 1) : 0.5
  if (efforts.length === 1) {
    const knownPositions: Record<string, number> = {
      none: 0,
      minimal: 0.1,
      low: 0.25,
      medium: 0.5,
      high: 0.75,
      xhigh: 0.9,
      max: 1
    }
    ratio = knownPositions[normalized.toLowerCase()] ?? ratio
  }

  return getReasoningEffortColorAtRatio(ratio)
}

export function resolveReasoningEffortForModel(
  model: Pick<ModelPreset, 'reasoningEfforts'> | null | undefined,
  value: unknown
): ReasoningEffort {
  const normalized = normalizeReasoningEffort(value)
  if (normalized === 'default') return 'default'
  const matched = model?.reasoningEfforts?.find(
    (effort) => effort.toLowerCase() === normalized.toLowerCase()
  )
  return matched ?? 'default'
}

export function resolveFastReasoningEffortForModel(
  model: Pick<ModelPreset, 'reasoningEfforts'> | null | undefined
): ReasoningEffort {
  const efforts = model?.reasoningEfforts?.map((effort) => effort.trim()).filter(Boolean) ?? []
  if (efforts.length === 0) return 'default'
  for (const preferred of ['none', 'minimal', 'low']) {
    const matched = efforts.find((effort) => effort.toLowerCase() === preferred)
    if (matched) return matched
  }
  return efforts[0] ?? 'default'
}
