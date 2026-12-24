import { translate } from '@shared/i18n'
import { useLocaleSubscription } from '../i18n'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { createPortal } from 'react-dom'
import type { MessagePart } from '@shared/types'
import {
  chartToneColor,
  computeNiceScale,
  formatChartNumber
} from '@shared/chart'
import { isReducedMotion } from '../utils/motion'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { ChartIcon, CloseIcon, ExpandIcon } from './Icons'

type ChartPart = Extract<MessagePart, { type: 'chart' }>
type CartesianPart = Extract<ChartPart, { kind: 'line' | 'area' | 'bar' }>
type PiePart = Extract<ChartPart, { kind: 'pie' | 'doughnut' }>

const CHART_VIEW_WIDTH = 720
const CHART_VIEW_HEIGHT = 300
const PLOT_LEFT = 58
const PLOT_RIGHT = 702
const PLOT_TOP = 18
const PLOT_BOTTOM = 260
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP
const LINE_X_INSET = 8
const PIE_VIEW_WIDTH = 300
const PIE_VIEW_HEIGHT = 240
const PIE_CENTER_X = 150
const PIE_CENTER_Y = 120
const PIE_RADIUS = 94
const PIE_INNER_RADIUS = 56

function getChartKindLabel(kind: ChartPart['kind']): string {
  switch (kind) {
    case 'line':
      return translate("折线图")
    case 'area':
      return translate("面积图")
    case 'bar':
      return translate("柱状图")
    case 'pie':
      return translate("饼图")
    case 'doughnut':
      return translate("环形图")
  }
}

function isPiePart(part: ChartPart): part is PiePart {
  return part.kind === 'pie' || part.kind === 'doughnut'
}

function formatValueWithUnit(value: number, unit?: string): string {
  const formatted = formatChartNumber(value)
  if (!unit) return formatted
  return unit === '%' ? `${formatted}%` : `${formatted} ${unit}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function shortenLabel(label: string, maxLength = 10): string {
  return label.length > maxLength ? `${label.slice(0, maxLength - 1)}…` : label
}

function buildLinePath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return ''
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(' ')
}

function buildAreaPath(points: Array<{ x: number; y: number }>, baselineY: number): string {
  if (points.length === 0) return ''
  const line = buildLinePath(points)
  const first = points[0]!
  const last = points[points.length - 1]!
  return `${line} L${last.x.toFixed(2)},${baselineY.toFixed(2)} L${first.x.toFixed(2)},${baselineY.toFixed(2)} Z`
}

function CartesianChart({ part }: { part: CartesianPart }) {
  const gradientUid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const { categories, series, stacked } = part
  const seriesColors = useMemo(
    () =>
      series.map((item, index) => ({
        series: item,
        color: chartToneColor(item.tone, index)
      })),
    [series]
  )

  const scale = useMemo(() => {
    const values: number[] = []
    if (part.kind === 'bar' && stacked) {
      for (let categoryIndex = 0; categoryIndex < categories.length; categoryIndex += 1) {
        let positive = 0
        let negative = 0
        for (const item of series) {
          const value = item.values[categoryIndex] ?? 0
          if (value >= 0) positive += value
          else negative += value
        }
        values.push(positive, negative)
      }
    } else {
      for (const item of series) values.push(...item.values)
    }
    if (part.kind === 'bar' || part.kind === 'area') values.push(0)
    const min = values.length > 0 ? Math.min(...values) : 0
    const max = values.length > 0 ? Math.max(...values) : 1
    return computeNiceScale(min, max, 5)
  }, [categories.length, part.kind, series, stacked])

  const scaleSpan = Math.max(1e-9, scale.max - scale.min)
  const yFor = (value: number) =>
    PLOT_TOP + ((scale.max - value) / scaleSpan) * PLOT_HEIGHT
  const xForLinePoint = (index: number) => {
    if (categories.length <= 1) return PLOT_LEFT + PLOT_WIDTH / 2
    const usable = PLOT_WIDTH - LINE_X_INSET * 2
    return PLOT_LEFT + LINE_X_INSET + (index / (categories.length - 1)) * usable
  }
  const bandWidth = PLOT_WIDTH / Math.max(1, categories.length)
  const xForBand = (index: number) => PLOT_LEFT + (index + 0.5) * bandWidth
  const zeroY = yFor(clamp(0, scale.min, scale.max))

  const xLabelIndexes = useMemo(() => {
    const count = categories.length
    if (count <= 8) return categories.map((_, index) => index)
    const step = Math.max(1, Math.ceil((count - 1) / 7))
    const result: number[] = []
    for (let index = 0; index < count; index += step) result.push(index)
    if (result[result.length - 1] !== count - 1) result.push(count - 1)
    return result
  }, [categories])

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const svgX = ((event.clientX - rect.left) / rect.width) * CHART_VIEW_WIDTH
    if (svgX < PLOT_LEFT || svgX > PLOT_RIGHT) {
      setHoverIndex(null)
      return
    }
    if (categories.length === 0) return
    if (part.kind === 'bar') {
      setHoverIndex(
        clamp(Math.floor((svgX - PLOT_LEFT) / Math.max(1, bandWidth)), 0, categories.length - 1)
      )
      return
    }
    if (categories.length === 1) {
      setHoverIndex(0)
      return
    }
    const usable = Math.max(1, PLOT_WIDTH - LINE_X_INSET * 2)
    const ratio = clamp((svgX - PLOT_LEFT - LINE_X_INSET) / usable, 0, 1)
    setHoverIndex(Math.round(ratio * (categories.length - 1)))
  }

  const activeIndex =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < categories.length ? hoverIndex : null
  const tooltipX =
    activeIndex === null
      ? 0
      : part.kind === 'bar'
        ? xForBand(activeIndex)
        : xForLinePoint(activeIndex)
  const tooltipLeftPct = clamp((tooltipX / CHART_VIEW_WIDTH) * 100, 14, 86)

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-secondary)]">
        {seriesColors.map(({ series: item, color }) => (
          <span key={item.name} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
            />
            <span className="max-w-[180px] truncate">{item.name}</span>
          </span>
        ))}
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${CHART_VIEW_WIDTH} ${CHART_VIEW_HEIGHT}`}
          className="block h-auto w-full touch-none select-none"
          role="img"
          aria-label={translate("{0}，{1}", {
            0: part.title || translate("数据图表"),
            1: getChartKindLabel(part.kind)
          })}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoverIndex(null)}
        >
          <defs>
            {seriesColors.map(({ color }, index) => (
              <linearGradient
                key={`${index}-${color}`}
                id={`${gradientUid}-area-${index}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={color} stopOpacity="0.26" />
                <stop offset="100%" stopColor={color} stopOpacity="0.02" />
              </linearGradient>
            ))}
          </defs>

          {scale.ticks.map((tick) => {
            const y = yFor(tick)
            return (
              <g key={tick}>
                <line
                  x1={PLOT_LEFT}
                  y1={y}
                  x2={PLOT_RIGHT}
                  y2={y}
                  stroke="var(--border-hairline)"
                  strokeWidth="1"
                  strokeDasharray={tick === 0 ? undefined : '3 4'}
                />
                <text
                  x={PLOT_LEFT - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10.5"
                  fill="var(--ink-secondary)"
                >
                  {formatChartNumber(tick)}
                </text>
              </g>
            )
          })}

          {scale.min < 0 && scale.max > 0 && (
            <line
              x1={PLOT_LEFT}
              y1={yFor(0)}
              x2={PLOT_RIGHT}
              y2={yFor(0)}
              stroke="var(--border-control)"
              strokeWidth="1"
              strokeOpacity="0.65"
            />
          )}

          {part.kind === 'bar' ? (
            <BarSeries
              part={part}
              seriesColors={seriesColors}
              yFor={yFor}
              zeroY={zeroY}
              xForBand={xForBand}
              bandWidth={bandWidth}
              activeIndex={activeIndex}
            />
          ) : (
            <LineSeries
              part={part}
              seriesColors={seriesColors}
              xForPoint={xForLinePoint}
              yFor={yFor}
              baselineY={zeroY}
              gradientUid={gradientUid}
            />
          )}

          {xLabelIndexes.map((index) => {
            const x = part.kind === 'bar' ? xForBand(index) : xForLinePoint(index)
            return (
              <text
                key={index}
                x={x}
                y={PLOT_BOTTOM + 20}
                textAnchor="middle"
                fontSize="10.5"
                fill="var(--ink-secondary)"
              >
                {shortenLabel(categories[index] ?? '')}
              </text>
            )
          })}

          {activeIndex !== null && part.kind !== 'bar' && (
            <line
              x1={xForLinePoint(activeIndex)}
              y1={PLOT_TOP}
              x2={xForLinePoint(activeIndex)}
              y2={PLOT_BOTTOM}
              stroke="var(--border-control)"
              strokeWidth="1"
              strokeDasharray="3 3"
              strokeOpacity="0.75"
              pointerEvents="none"
            />
          )}

          {activeIndex !== null &&
            part.kind !== 'bar' &&
            seriesColors.map(({ series: item, color }) => {
              const value = item.values[activeIndex]
              if (value === undefined) return null
              return (
                <circle
                  key={item.name}
                  cx={xForLinePoint(activeIndex)}
                  cy={yFor(value)}
                  r="4"
                  fill={color}
                  stroke="var(--bg-subtle)"
                  strokeWidth="1.5"
                  pointerEvents="none"
                />
              )
            })}

          {activeIndex !== null && part.kind === 'bar' && (
            <rect
              x={PLOT_LEFT + activeIndex * bandWidth}
              y={PLOT_TOP}
              width={bandWidth}
              height={PLOT_HEIGHT}
              fill="var(--ink-primary)"
              fillOpacity="0.045"
              pointerEvents="none"
            />
          )}
        </svg>

        {activeIndex !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-[120px] max-w-[240px] -translate-x-1/2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-2 text-[11px] leading-snug"
            style={{ left: `${tooltipLeftPct}%`, boxShadow: 'var(--shadow-popover)' }}
          >
            <div className="mb-1 truncate font-medium text-[var(--ink-primary)]">
              {categories[activeIndex]}
            </div>
            <div className="space-y-0.5">
              {seriesColors.map(({ series: item, color }) => (
                <div key={item.name} className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-1.5 text-[var(--ink-secondary)]">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="truncate">{item.name}</span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatValueWithUnit(item.values[activeIndex] ?? 0, part.unit)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function LineSeries({
  part,
  seriesColors,
  xForPoint,
  yFor,
  baselineY,
  gradientUid
}: {
  part: CartesianPart
  seriesColors: Array<{ series: CartesianPart['series'][number]; color: string }>
  xForPoint: (index: number) => number
  yFor: (value: number) => number
  baselineY: number
  gradientUid: string
}) {
  return (
    <>
      {seriesColors.map(({ series: item, color }, index) => {
        const points = item.values.map((value, valueIndex) => ({
          x: xForPoint(valueIndex),
          y: yFor(value)
        }))
        const linePath = buildLinePath(points)
        return (
          <g key={item.name}>
            {part.kind === 'area' && (
              <path
                d={buildAreaPath(points, baselineY)}
                fill={`url(#${gradientUid}-area-${index})`}
                pointerEvents="none"
              />
            )}
            <path
              d={linePath}
              fill="none"
              stroke={color}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
            {part.categories.length <= 24 &&
              points.map((point, pointIndex) => (
                <circle
                  key={pointIndex}
                  cx={point.x}
                  cy={point.y}
                  r="2.1"
                  fill={color}
                  pointerEvents="none"
                />
              ))}
          </g>
        )
      })}
    </>
  )
}

function BarSeries({
  part,
  seriesColors,
  yFor,
  zeroY,
  xForBand,
  bandWidth,
  activeIndex
}: {
  part: CartesianPart
  seriesColors: Array<{ series: CartesianPart['series'][number]; color: string }>
  yFor: (value: number) => number
  zeroY: number
  xForBand: (index: number) => number
  bandWidth: number
  activeIndex: number | null
}) {
  const categoryCount = part.categories.length
  if (part.stacked) {
    const positive = new Array<number>(categoryCount).fill(0)
    const negative = new Array<number>(categoryCount).fill(0)
    const barWidth = Math.max(2, bandWidth * 0.64)
    return (
      <>
        {seriesColors.map(({ series: item, color }) => (
          <g key={item.name}>
            {item.values.map((value, categoryIndex) => {
              if (value === 0) return null
              const start = value >= 0 ? positive[categoryIndex]! : negative[categoryIndex]!
              const end = start + value
              if (value >= 0) positive[categoryIndex] = end
              else negative[categoryIndex] = end
              const yStart = yFor(start)
              const yEnd = yFor(end)
              const y = Math.min(yStart, yEnd)
              const height = Math.max(1, Math.abs(yEnd - yStart))
              return (
                <rect
                  key={categoryIndex}
                  x={xForBand(categoryIndex) - barWidth / 2}
                  y={y}
                  width={barWidth}
                  height={height}
                  rx={height > 4 ? 2 : 0}
                  fill={color}
                  opacity={activeIndex === null || activeIndex === categoryIndex ? 0.92 : 0.42}
                  pointerEvents="none"
                />
              )
            })}
          </g>
        ))}
      </>
    )
  }

  const barGap = 2
  const groupWidth = Math.max(4, bandWidth * 0.68)
  const barWidth = Math.max(
    2,
    (groupWidth - barGap * Math.max(0, seriesColors.length - 1)) / Math.max(1, seriesColors.length)
  )
  return (
    <>
      {seriesColors.map(({ series: item, color }, seriesIndex) => (
        <g key={item.name}>
          {item.values.map((value, categoryIndex) => {
            const yValue = yFor(value)
            const y = Math.min(yValue, zeroY)
            const height = Math.max(1, Math.abs(yValue - zeroY))
            const groupX = PLOT_LEFT + categoryIndex * bandWidth + (bandWidth - groupWidth) / 2
            const x = groupX + seriesIndex * (barWidth + barGap)
            return (
              <rect
                key={categoryIndex}
                x={x}
                y={y}
                width={barWidth}
                height={height}
                rx={height > 4 ? 2 : 0}
                fill={color}
                opacity={activeIndex === null || activeIndex === categoryIndex ? 0.92 : 0.42}
                pointerEvents="none"
              />
            )
          })}
        </g>
      ))}
    </>
  )
}

function buildPieSlicePath(
  start: number,
  end: number,
  radius: number,
  innerRadius: number
): string {
  const point = (r: number, angle: number) => [
    (PIE_CENTER_X + r * Math.cos(angle)).toFixed(2),
    (PIE_CENTER_Y + r * Math.sin(angle)).toFixed(2)
  ]
  const [x1, y1] = point(radius, start)
  const [x2, y2] = point(radius, end)
  const delta = end - start
  const largeArc = Math.abs(delta) > Math.PI ? 1 : 0
  const sweep = delta >= 0 ? 1 : 0
  if (innerRadius <= 0) {
    return `M ${PIE_CENTER_X} ${PIE_CENTER_Y} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} ${sweep} ${x2} ${y2} Z`
  }
  const [ix2, iy2] = point(innerRadius, end)
  const [ix1, iy1] = point(innerRadius, start)
  return `M ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} ${sweep} ${x2} ${y2} L ${ix2} ${iy2} A ${innerRadius} ${innerRadius} 0 ${largeArc} ${sweep === 1 ? 0 : 1} ${ix1} ${iy1} Z`
}

function PieChart({ part }: { part: PiePart }) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const total = useMemo(
    () => part.slices.reduce((sum, slice) => sum + slice.value, 0),
    [part.slices]
  )
  const coloredSlices = useMemo(
    () =>
      part.slices.map((slice, index) => ({
        slice,
        color: chartToneColor(slice.tone, index),
        percent: total > 0 ? (slice.value / total) * 100 : 0
      })),
    [part.slices, total]
  )
  const innerRadius = part.kind === 'doughnut' ? PIE_INNER_RADIUS : 0
  let cursor = -Math.PI / 2
  const renderedSlices = coloredSlices.map((item) => {
    const angle = total > 0 ? (item.slice.value / total) * Math.PI * 2 : 0
    const start = cursor
    cursor -= angle
    return { ...item, start, end: cursor }
  })
  const active = activeIndex === null ? null : renderedSlices[activeIndex] ?? null

  return (
    <div className="@container">
      <div className="flex flex-col items-center gap-4 @[540px]:flex-row @[540px]:items-center">
        <div className="w-full max-w-[280px] shrink-0">
          <svg
            viewBox={`0 0 ${PIE_VIEW_WIDTH} ${PIE_VIEW_HEIGHT}`}
            className="block h-auto w-full select-none"
            role="img"
            aria-label={translate("{0}，{1}", {
              0: part.title || translate("数据图表"),
              1: getChartKindLabel(part.kind)
            })}
          >
            {renderedSlices.length === 1 ? (
              part.kind === 'doughnut' ? (
                <circle
                  cx={PIE_CENTER_X}
                  cy={PIE_CENTER_Y}
                  r={(PIE_RADIUS + innerRadius) / 2}
                  fill="none"
                  stroke={renderedSlices[0]!.color}
                  strokeWidth={PIE_RADIUS - innerRadius}
                  onMouseEnter={() => setActiveIndex(0)}
                  onMouseLeave={() => setActiveIndex(null)}
                >
                  <title>{translate("{0}：{1} (100%)", {
                    0: renderedSlices[0]!.slice.label,
                    1: formatValueWithUnit(renderedSlices[0]!.slice.value, part.unit)
                  })}</title>
                </circle>
              ) : (
                <circle
                  cx={PIE_CENTER_X}
                  cy={PIE_CENTER_Y}
                  r={PIE_RADIUS}
                  fill={renderedSlices[0]!.color}
                  onMouseEnter={() => setActiveIndex(0)}
                  onMouseLeave={() => setActiveIndex(null)}
                >
                  <title>{translate("{0}：{1} (100%)", {
                    0: renderedSlices[0]!.slice.label,
                    1: formatValueWithUnit(renderedSlices[0]!.slice.value, part.unit)
                  })}</title>
                </circle>
              )
            ) : (
              renderedSlices.map(({ slice, color, start, end, percent }, index) => (
                <path
                  key={`${slice.label}-${index}`}
                  d={buildPieSlicePath(start, end, PIE_RADIUS, innerRadius)}
                  fill={color}
                  stroke="var(--bg-canvas)"
                  strokeWidth="1.5"
                  opacity={activeIndex === null || activeIndex === index ? 1 : 0.48}
                  className="cursor-pointer transition-opacity"
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseLeave={() => setActiveIndex(null)}
                >
                  <title>{translate("{0}：{1} ({2}%)", {
                    0: slice.label,
                    1: formatValueWithUnit(slice.value, part.unit),
                    2: percent.toFixed(1)
                  })}</title>
                </path>
              ))
            )}

            {part.kind === 'doughnut' && (
              <>
                <text
                  x={PIE_CENTER_X}
                  y={PIE_CENTER_Y - 4}
                  textAnchor="middle"
                  fontSize="16"
                  fontWeight="600"
                  fill="var(--ink-primary)"
                >
                  {formatValueWithUnit(active ? active.slice.value : total, part.unit)}
                </text>
                <text
                  x={PIE_CENTER_X}
                  y={PIE_CENTER_Y + 15}
                  textAnchor="middle"
                  fontSize="10.5"
                  fill="var(--ink-secondary)"
                >
                  {shortenLabel(active ? active.slice.label : translate("总计"), 14)}
                </text>
              </>
            )}
          </svg>
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          {renderedSlices.map(({ slice, color, percent }, index) => (
            <div
              key={`${slice.label}-${index}`}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseLeave={() => setActiveIndex(null)}
              className={`flex min-w-0 items-baseline justify-between gap-2 rounded-md px-1.5 py-1 text-[11.5px] transition-colors ${
                activeIndex === index ? 'bg-[var(--bg-hover)]' : ''
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-[var(--ink-secondary)]">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                />
                <span className="truncate">{slice.label}</span>
              </span>
              <span className="shrink-0 font-mono tabular-nums text-[var(--ink-primary)]">
                {formatValueWithUnit(slice.value, part.unit)}
                <span className="ml-1.5 text-[10.5px] text-[var(--ink-secondary)]">
                  {percent.toFixed(1)}%
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function ChartBlockComponent({
  part,
  displayMode = 'inline'
}: {
  part: ChartPart
  displayMode?: 'inline' | 'modal'
}) {
  useLocaleSubscription()
  const isModal = displayMode === 'modal'
  const [fullscreen, setFullscreen] = useState(false)
  const [fullscreenClosing, setFullscreenClosing] = useState(false)
  const fullscreenCloseTimerRef = useRef<number | null>(null)
  const pie = isPiePart(part)
  const statsLabel = pie
    ? translate("{0} 个分片{1}", { 0: part.slices.length, 1: part.unit ? ` · ${part.unit}` : '' })
    : translate("{0} 个系列 · {1} 个数据点{2}", { 0: part.series.length, 1: part.categories.length, 2: part.unit ? ` · ${part.unit}` : '' })
  const title = part.title || getChartKindLabel(part.kind)
  const fullscreenHost =
    !isModal && fullscreen && typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>('[data-chat-fullscreen-host]')
      : null
  const overlayZIndex = useOverlayZIndex(
    !isModal && fullscreen && !fullscreenHost && typeof document !== 'undefined'
  )

  const openFullscreen = useCallback(() => {
    if (fullscreenCloseTimerRef.current !== null) {
      window.clearTimeout(fullscreenCloseTimerRef.current)
      fullscreenCloseTimerRef.current = null
    }
    setFullscreenClosing(false)
    setFullscreen(true)
  }, [])

  const closeFullscreen = useCallback(() => {
    if (!fullscreen || fullscreenClosing) return
    setFullscreenClosing(true)
    if (fullscreenCloseTimerRef.current !== null) {
      window.clearTimeout(fullscreenCloseTimerRef.current)
    }
    fullscreenCloseTimerRef.current = window.setTimeout(() => {
      fullscreenCloseTimerRef.current = null
      setFullscreen(false)
      setFullscreenClosing(false)
    }, isReducedMotion() ? 0 : 180)
  }, [fullscreen, fullscreenClosing])

  useEffect(() => {
    if (!fullscreen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeFullscreen()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeFullscreen, fullscreen])

  useEffect(
    () => () => {
      if (fullscreenCloseTimerRef.current !== null) {
        window.clearTimeout(fullscreenCloseTimerRef.current)
      }
    },
    []
  )

  return (
    <>
      <section
        aria-label={part.title ? translate("图表：{0}", { 0: part.title }) : translate("数据图表")}
        className={
          isModal
            ? 'bg-[var(--bg-canvas)]'
            : 'overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-inline-card)]'
        }
      >
        {!isModal && (
          <header className="flex items-start gap-2.5 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)]">
              <ChartIcon size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <h3 className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                  {title}
                </h3>
                <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                  {getChartKindLabel(part.kind)}
                </span>
                <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                  {statsLabel}
                </span>
              </div>
              {part.caption && (
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {part.caption}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={openFullscreen}
              aria-label={translate("全屏查看图表")}
              title={translate("全屏查看")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ExpandIcon size={13} />
            </button>
          </header>
        )}

        <div className={isModal ? '' : 'bg-[var(--bg-canvas)] px-3.5 py-3'}>
          {pie ? <PieChart part={part} /> : <CartesianChart part={part} />}
        </div>
      </section>

      {!isModal &&
        fullscreen &&
        (fullscreenHost || overlayZIndex !== null) &&
        createPortal(
          <div
            className={`topology-fullscreen-layer app-no-drag inset-0 isolate flex flex-col bg-[var(--bg-canvas)] ${
              fullscreenHost ? 'absolute z-[100]' : 'fixed'
            } ${fullscreenClosing ? 'topology-fullscreen-exit' : 'topology-fullscreen-enter'}`}
            style={fullscreenHost ? undefined : { zIndex: overlayZIndex ?? undefined }}
            role="dialog"
            aria-modal="true"
            aria-label={part.title ? translate("全屏查看图表：{0}", { 0: part.title }) : translate("全屏查看图表")}
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)]">
                  <ChartIcon size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <h2 className="truncate text-[15px] font-semibold text-[var(--ink-primary)]">
                      {title}
                    </h2>
                    <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                      {getChartKindLabel(part.kind)}
                    </span>
                    <span className="hidden shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)] sm:inline">
                      {statsLabel}
                    </span>
                  </div>
                  {part.caption && (
                    <p className="mt-0.5 truncate text-[12px] text-[var(--ink-secondary)]">
                      {part.caption}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={closeFullscreen}
                aria-label={translate("关闭全屏图表")}
                title={translate("关闭全屏 (Esc)")}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <CloseIcon size={15} />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] p-6">
              <div className="mx-auto w-full max-w-[1100px]">
                <ChartBlock part={part} displayMode="modal" />
              </div>
            </div>
          </div>,
          fullscreenHost ?? document.body
        )}
    </>
  )
}

export const ChartBlock = memo(ChartBlockComponent)
