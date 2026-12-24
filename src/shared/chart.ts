import { translate } from './i18n'
import type {
  ChartColorTone,
  ChartKind,
  ChartSeries,
  ChartSlice
} from './types'

export const CHART_KINDS: readonly ChartKind[] = ['line', 'area', 'bar', 'pie', 'doughnut']

export const CHART_TONES: readonly ChartColorTone[] = [
  'blue',
  'green',
  'amber',
  'red',
  'purple',
  'cyan',
  'pink',
  'slate'
]

export const CHART_TONE_COLORS: Record<ChartColorTone, string> = {
  blue: '#3b82f6',
  green: '#10b981',
  amber: '#f59e0b',
  red: '#f43f5e',
  purple: '#8b5cf6',
  cyan: '#06b6d4',
  pink: '#ec4899',
  slate: '#94a3b8'
}

export const CHART_PALETTE: readonly string[] = CHART_TONES.map(
  (tone) => CHART_TONE_COLORS[tone]
)

export const MAX_CHART_SERIES = 8
export const MAX_CHART_CATEGORIES = 80
export const MAX_CHART_BAR_CATEGORIES = 30
export const MAX_CHART_SLICES = 16

const KIND_LABELS: Record<ChartKind, string> = {
  line: '折线图',
  area: '面积图',
  bar: '柱状图',
  pie: '饼图',
  doughnut: '环形图'
}

export interface ChartDraftInput {
  chartId?: string
  title?: string
  caption?: string
  kind?: string
  unit?: string
  categories?: string[]
  series?: Array<{
    name?: string
    values?: number[]
    tone?: string
  }>
  slices?: Array<{
    label?: string
    value?: number
    tone?: string
  }>
  stacked?: boolean
}

interface ChartMeta {
  chartId?: string
  title?: string
  caption?: string
  unit?: string
}

export interface NormalizedCartesianChartDraft extends ChartMeta {
  kind: 'line' | 'area' | 'bar'
  categories: string[]
  series: ChartSeries[]
  stacked?: boolean
}

export interface NormalizedPieChartDraft extends ChartMeta {
  kind: 'pie' | 'doughnut'
  slices: ChartSlice[]
}

export type NormalizedChartDraft =
  | NormalizedCartesianChartDraft
  | NormalizedPieChartDraft

export function isCartesianChartDraft(
  value: NormalizedChartDraft
): value is NormalizedCartesianChartDraft {
  return value.kind === 'line' || value.kind === 'area' || value.kind === 'bar'
}

export type NormalizeChartResult =
  | { ok: true; value: NormalizedChartDraft }
  | { ok: false; error: string }

function clipText(value: string | undefined, max: number): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function oneOf<T extends string>(
  value: string | undefined,
  allowed: readonly T[]
): T | undefined {
  return value && allowed.includes(value as T) ? (value as T) : undefined
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function chartToneColor(
  tone: ChartColorTone | undefined,
  index: number
): string {
  if (tone) return CHART_TONE_COLORS[tone]
  return CHART_PALETTE[index % CHART_PALETTE.length]!
}

export function normalizeChartDraft(input: ChartDraftInput): NormalizeChartResult {
  const rawKind = input.kind?.trim().toLowerCase()
  const kind = (rawKind ? oneOf(rawKind, CHART_KINDS) : 'line') as ChartKind | undefined
  if (!kind) {
    return {
      ok: false,
      error: translate("不支持的图表类型：{0}。可用类型：{1}", { 0: input.kind ?? '', 1: CHART_KINDS.join(translate("、")) })
    }
  }

  const meta: ChartMeta = {
    ...(clipText(input.chartId, 64) ? { chartId: clipText(input.chartId, 64) } : {}),
    ...(clipText(input.title, 100) ? { title: clipText(input.title, 100) } : {}),
    ...(clipText(input.caption, 300) ? { caption: clipText(input.caption, 300) } : {}),
    ...(clipText(input.unit, 16) ? { unit: clipText(input.unit, 16) } : {})
  }

  if (kind === 'pie' || kind === 'doughnut') {
    if (!Array.isArray(input.slices) || input.slices.length === 0) {
      return { ok: false, error: translate("饼图/环形图需要提供非空的 slices 数据") }
    }
    if (input.slices.length > MAX_CHART_SLICES) {
      return { ok: false, error: translate("饼图最多支持 {0} 个分片", { 0: MAX_CHART_SLICES }) }
    }
    const slices: ChartSlice[] = []
    for (let index = 0; index < input.slices.length; index += 1) {
      const item = input.slices[index]!
      if (!isFiniteNumber(item.value)) {
        return { ok: false, error: translate("第 {0} 个分片的 value 必须是有限数字", { 0: index + 1 }) }
      }
      if (item.value < 0) {
        return { ok: false, error: translate("饼图数据不能包含负数") }
      }
      if (item.value === 0) continue
      const label = clipText(item.label, 40) ?? translate("分片 {0}", { 0: index + 1 })
      const tone = oneOf(item.tone, CHART_TONES)
      slices.push({ label, value: item.value, ...(tone ? { tone } : {}) })
    }
    if (slices.length === 0) {
      return { ok: false, error: translate("饼图至少需要一个大于 0 的数据项") }
    }
    return { ok: true, value: { ...meta, kind, slices } }
  }

  if (!Array.isArray(input.categories) || input.categories.length === 0) {
    return { ok: false, error: translate("折线图/面积图/柱状图需要提供非空的 categories") }
  }
  const maxCategories =
    kind === 'bar' ? MAX_CHART_BAR_CATEGORIES : MAX_CHART_CATEGORIES
  if (input.categories.length > maxCategories) {
    return { ok: false, error: translate("当前图表最多支持 {0} 个分类/数据点", { 0: maxCategories }) }
  }
  const categories: string[] = []
  for (let index = 0; index < input.categories.length; index += 1) {
    const label = clipText(input.categories[index], 40)
    if (!label) {
      return { ok: false, error: translate("第 {0} 个分类标签不能为空", { 0: index + 1 }) }
    }
    categories.push(label)
  }

  if (!Array.isArray(input.series) || input.series.length === 0) {
    return { ok: false, error: translate("折线图/面积图/柱状图需要提供至少一个 series") }
  }
  if (input.series.length > MAX_CHART_SERIES) {
    return { ok: false, error: translate("图表最多支持 {0} 个数据系列", { 0: MAX_CHART_SERIES }) }
  }
  if (input.stacked && kind !== 'bar') {
    return { ok: false, error: translate("stacked 仅支持柱状图（bar）") }
  }

  const series: ChartSeries[] = []
  for (let seriesIndex = 0; seriesIndex < input.series.length; seriesIndex += 1) {
    const item = input.series[seriesIndex]!
    if (!Array.isArray(item.values) || item.values.length !== categories.length) {
      return {
        ok: false,
        error: translate("第 {0} 个系列的 values 数量必须与 categories 一致（{1} 个）", { 0: seriesIndex + 1, 1: categories.length })
      }
    }
    const values: number[] = []
    for (let valueIndex = 0; valueIndex < item.values.length; valueIndex += 1) {
      const value = item.values[valueIndex]
      if (!isFiniteNumber(value)) {
        return {
          ok: false,
          error: translate("第 {0} 个系列的第 {1} 个值必须是有限数字", { 0: seriesIndex + 1, 1: valueIndex + 1 })
        }
      }
      values.push(value)
    }
    const name =
      clipText(item.name, 40) ??
      (input.series.length === 1 ? translate("数值") : translate("系列 {0}", { 0: seriesIndex + 1 }))
    const tone = oneOf(item.tone, CHART_TONES)
    series.push({ name, values, ...(tone ? { tone } : {}) })
  }

  return {
    ok: true,
    value: {
      ...meta,
      kind,
      categories,
      series,
      ...(kind === 'bar' && input.stacked ? { stacked: true } : {})
    }
  }
}

export interface ChartScale {
  min: number
  max: number
  ticks: number[]
}

export function computeNiceScale(
  rawMin: number,
  rawMax: number,
  targetTicks = 5
): ChartScale {
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
    return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] }
  }
  let min = Math.min(rawMin, rawMax)
  let max = Math.max(rawMin, rawMax)
  if (min === max) {
    if (min === 0) max = 1
    else if (min > 0) min = 0
    else max = 0
  }
  const span = max - min
  const rawStep = span / Math.max(1, targetTicks)
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)))
  const residual = rawStep / magnitude
  const niceResidual = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10
  const step = niceResidual * magnitude
  const niceMin = Math.floor(min / step + 1e-9) * step
  const niceMax = Math.ceil(max / step - 1e-9) * step
  const ticks: number[] = []
  const count = Math.max(1, Math.round((niceMax - niceMin) / step))
  for (let index = 0; index <= count; index += 1) {
    const value = niceMin + index * step
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : Number(value.toFixed(10)))
  }
  return { min: niceMin, max: niceMax, ticks }
}

export function formatChartNumber(value: number): string {
  if (!Number.isFinite(value)) return '--'
  const abs = Math.abs(value)
  const trim = (input: string) => input.replace(/\.0+$|(\.\d*?)0+$/, '$1')
  if (abs >= 1_000_000_000) return `${trim((value / 1_000_000_000).toFixed(1))}B`
  if (abs >= 1_000_000) return `${trim((value / 1_000_000).toFixed(1))}M`
  if (abs >= 1_000) return `${trim((value / 1_000).toFixed(1))}K`
  if (abs >= 10) return String(Math.round(value))
  if (abs >= 1) return trim(value.toFixed(1))
  return trim(value.toFixed(2))
}

export function summarizeChartForContext(part: {
  title?: string
  caption?: string
  kind: ChartKind
  unit?: string
  categories?: readonly string[]
  series?: readonly ChartSeries[]
  slices?: readonly ChartSlice[]
}): string {
  const title = part.title || translate("未命名图表")
  const header = translate("[图表] {0}（{1}）{2}{3}", { 0: title, 1: translate(KIND_LABELS[part.kind]), 2: part.caption ? translate("：{0}", { 0: part.caption }) : '', 3: part.unit ? translate("，单位：{0}", { 0: part.unit }) : '' })
  let detail = ''
  if (part.kind === 'pie' || part.kind === 'doughnut') {
    detail = translate("分片：{0}", { 0: (part.slices ?? [])
      .map((slice) => `${slice.label}=${formatChartNumber(slice.value)}${part.unit ?? ''}`)
      .join(translate("；")) })
  } else {
    const categories = part.categories ?? []
    const series = part.series ?? []
    detail = [
      translate("类别：{0}", { 0: categories.join(translate("、")) }),
      ...series.map(
        (item) =>
          `${item.name}=[${item.values.map((value) => formatChartNumber(value)).join(', ')}]`
      )
    ].join('\n')
  }
  const text = `${header}\n${detail}`
  return text.length > 1600 ? `${text.slice(0, 1599)}…` : text
}
