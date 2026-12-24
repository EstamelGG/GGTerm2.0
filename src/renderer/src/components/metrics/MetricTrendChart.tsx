import { translate } from '@shared/i18n'
import { useLocaleSubscription } from '../../i18n'
import { memo, useState } from 'react'
import type { HostMetricSeries, HostMetricSnapshot } from '@shared/types'
import {
  HOST_METRICS_TREND_CAPACITY,
  METRIC_TREND_VIEWBOX_HEIGHT,
  METRIC_TREND_VIEWBOX_WIDTH
} from '@shared/metrics'
import { ArrowUpIcon } from '../Icons'
import {
  findVisibleTrendPeak,
  hasEnoughMetricTrendSamples
} from '../../utils/metric-trend'
import { formatThroughput } from '../../utils/metric-format'
import { METRIC_GREEN, METRIC_RED } from '../../utils/metric-colors'

type MetricTrendMode = 'performance' | 'network' | 'disk'

function createMetricTrendOptions(): Array<{
  id: MetricTrendMode
  label: string
  title: string
}> {
  return [
    { id: 'performance', label: translate("性能"), title: translate("CPU 与内存使用率") },
    { id: 'network', label: translate("网络"), title: translate("网络上下行速率") },
    { id: 'disk', label: translate("磁盘"), title: translate("磁盘读写速率") }
  ]
}

function buildSparkSegments(
  values: HostMetricSeries,
  width: number,
  height: number,
  maxValue = 100,
  totalSlots?: number
): Array<Array<{ x: number; y: number }>> {
  const visible =
    totalSlots && totalSlots > 1 ? values.slice(-totalSlots) : values
  if (visible.length === 0) return []
  const padY = 4
  const usableHeight = height - padY * 2
  const scaleMax = Math.max(0.0001, maxValue)
  const toY = (value: number) => {
    const clamped = Math.max(0, Math.min(scaleMax, value))
    return height - padY - (clamped / scaleMax) * usableHeight
  }
  const usesSlots = Boolean(totalSlots && totalSlots > 1)
  const offset = usesSlots ? totalSlots! - visible.length : 0
  const denominator = usesSlots
    ? totalSlots! - 1
    : Math.max(1, visible.length - 1)
  const segments: Array<Array<{ x: number; y: number }>> = []
  let current: Array<{ x: number; y: number }> = []

  const flushSegment = () => {
    if (current.length === 0) return
    if (current.length === 1) {
      const point = current[0]!
      if (!usesSlots) {
        segments.push([
          { x: 0, y: point.y },
          { x: width, y: point.y }
        ])
      } else {
        const halfStep = width / (totalSlots! - 1) / 2
        segments.push([
          { x: Math.max(0, point.x - halfStep), y: point.y },
          { x: Math.min(width, point.x + halfStep), y: point.y }
        ])
      }
    } else {
      segments.push(current)
    }
    current = []
  }

  visible.forEach((value, index) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      flushSegment()
      return
    }
    current.push({
      x: ((offset + index) / denominator) * width,
      y: toY(value)
    })
  })
  flushSegment()
  return segments
}

function buildSparkPath(
  values: HostMetricSeries,
  width: number,
  height: number,
  maxValue = 100,
  totalSlots?: number
): string {
  return buildSparkSegments(values, width, height, maxValue, totalSlots)
    .map((segment) =>
      segment
        .map(
          (point, index) =>
            `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)},${point.y.toFixed(1)}`
        )
        .join(' ')
    )
    .join(' ')
}

function buildSparkAreaPath(
  values: HostMetricSeries,
  width: number,
  height: number,
  maxValue = 100,
  totalSlots?: number
): string {
  return buildSparkSegments(values, width, height, maxValue, totalSlots)
    .map((segment) => {
      const line = segment
        .map(
          (point, index) =>
            `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)},${point.y.toFixed(1)}`
        )
        .join(' ')
      const firstX = segment[0]!.x.toFixed(1)
      const lastX = segment[segment.length - 1]!.x.toFixed(1)
      return `${line} L${lastX},${height} L${firstX},${height} Z`
    })
    .join(' ')
}

export const MetricTrendChart = memo(function MetricTrendChart({
  hostId,
  hostAlias,
  snapshot
}: {
  hostId: string
  hostAlias: string
  snapshot: HostMetricSnapshot
}) {
  useLocaleSubscription()
  const [mode, setMode] = useState<MetricTrendMode>('performance')
  const metricTrendOptions = createMetricTrendOptions()
  const width = METRIC_TREND_VIEWBOX_WIDTH
  const height = METRIC_TREND_VIEWBOX_HEIGHT
  const networkRx = snapshot.networkRxMBps ?? snapshot.networkMBps
  const networkTx = snapshot.networkTxMBps
  const netRxSeries =
    snapshot.networkRxSeries ??
    (snapshot.networkRxMBps !== undefined ? [snapshot.networkRxMBps] : [])
  const netTxSeries =
    snapshot.networkTxSeries ?? (networkTx !== undefined ? [networkTx] : [])
  const diskReadSeries =
    snapshot.diskReadSeries ??
    (snapshot.diskReadMBps !== undefined ? [snapshot.diskReadMBps] : [])
  const diskWriteSeries =
    snapshot.diskWriteSeries ??
    (snapshot.diskWriteMBps !== undefined ? [snapshot.diskWriteMBps] : [])

  const primarySeries =
    mode === 'performance'
      ? snapshot.cpuSeries
      : mode === 'network'
        ? netRxSeries
        : diskReadSeries
  const secondarySeries =
    mode === 'performance'
      ? snapshot.memorySeries
      : mode === 'network'
        ? netTxSeries
        : diskWriteSeries
  const primaryLegend =
    mode === 'performance'
      ? { label: 'CPU', value: `${snapshot.cpuPercent}%` }
      : mode === 'network'
        ? { label: translate("下行"), value: formatThroughput(networkRx) }
        : { label: translate("读"), value: formatThroughput(snapshot.diskReadMBps) }
  const secondaryLegend =
    mode === 'performance'
      ? { label: translate("内存"), value: `${snapshot.memoryPercent}%` }
      : mode === 'network'
        ? { label: translate("上行"), value: formatThroughput(networkTx) }
        : { label: translate("写"), value: formatThroughput(snapshot.diskWriteMBps) }
  const visiblePrimarySeries = primarySeries.slice(-HOST_METRICS_TREND_CAPACITY)
  const visibleSecondarySeries = secondarySeries.slice(-HOST_METRICS_TREND_CAPACITY)
  const hasData = [...visiblePrimarySeries, ...visibleSecondarySeries].some(
    (value) => typeof value === 'number' && Number.isFinite(value)
  )
  const rawPeak = Math.max(
    0,
    ...visiblePrimarySeries.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value)
    ),
    ...visibleSecondarySeries.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value)
    )
  )
  const scaleMax =
    mode === 'performance' ? 100 : Math.max(0.05, rawPeak * 1.15)
  const formatPeakValue = (value: number) =>
    mode === 'performance' ? `${Math.round(value)}%` : formatThroughput(value)
  const primaryPeak = hasEnoughMetricTrendSamples(primarySeries)
    ? findVisibleTrendPeak(
        primarySeries,
        scaleMax,
        HOST_METRICS_TREND_CAPACITY,
        width,
        height
      )
    : null
  const secondaryPeak = hasEnoughMetricTrendSamples(secondarySeries)
    ? findVisibleTrendPeak(
        secondarySeries,
        scaleMax,
        HOST_METRICS_TREND_CAPACITY,
        width,
        height
      )
    : null
  const peaks = [
    ...(primaryPeak
      ? [
          {
            ...primaryPeak,
            key: 'primary',
            label: primaryLegend.label,
            color: METRIC_GREEN,
            valueLabel: formatPeakValue(primaryPeak.value)
          }
        ]
      : []),
    ...(secondaryPeak
      ? [
          {
            ...secondaryPeak,
            key: 'secondary',
            label: secondaryLegend.label,
            color: METRIC_RED,
            valueLabel: formatPeakValue(secondaryPeak.value)
          }
        ]
      : [])
  ]
  const stackedPeakBadges = peaks.length > 1
  const ariaLabel =
    mode === 'performance'
      ? translate("{0} CPU 与内存使用率趋势图", { 0: hostAlias })
      : mode === 'network'
        ? translate("{0} 网络上下行速率趋势图", { 0: hostAlias })
        : translate("{0} 磁盘读写速率趋势图", { 0: hostAlias })
  const peakSummary = peaks
    .map((peak) => translate("{0}峰值 {1}", { 0: peak.label, 1: peak.valueLabel }))
    .join(translate("，"))
  const chartAriaLabel = peakSummary
    ? translate("{0}，15 分钟内 {1}", { 0: ariaLabel, 1: peakSummary })
    : ariaLabel
  const emptyLabel =
    mode === 'performance'
      ? translate("暂无 CPU 与内存采样")
      : mode === 'network'
        ? translate("暂无网络上下行采样")
        : translate("暂无磁盘读写采样")
  const safeHostKey = hostId.replace(/[^a-zA-Z0-9_-]/g, '')
  const primaryGradientId = `metric-primary-${safeHostKey}-${mode}`
  const secondaryGradientId = `metric-secondary-${safeHostKey}-${mode}`
  const secondaryAreaPath = buildSparkAreaPath(
    secondarySeries,
    width,
    height,
    scaleMax,
    HOST_METRICS_TREND_CAPACITY
  )
  const primaryAreaPath = buildSparkAreaPath(
    primarySeries,
    width,
    height,
    scaleMax,
    HOST_METRICS_TREND_CAPACITY
  )
  const secondaryPath = buildSparkPath(
    secondarySeries,
    width,
    height,
    scaleMax,
    HOST_METRICS_TREND_CAPACITY
  )
  const primaryPath = buildSparkPath(
    primarySeries,
    width,
    height,
    scaleMax,
    HOST_METRICS_TREND_CAPACITY
  )
  const gridLines = [0.24, 0.5, 0.76].map((ratio) =>
    Math.round(height * ratio)
  )

  return (
    <div className="metric-inset mt-1.5 overflow-hidden rounded-lg px-2 pb-1 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--ink-secondary)]">
        <div className="flex items-center gap-2.5">
          {mode === 'network' ? (
            <>
              <span className="inline-flex items-center gap-1">
                <ArrowUpIcon
                  size={9}
                  className="rotate-180"
                  style={{ color: METRIC_GREEN }}
                />
                <span>{primaryLegend.label}</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                  {primaryLegend.value}
                </span>
              </span>
              <span className="inline-flex items-center gap-1">
                <ArrowUpIcon size={9} style={{ color: METRIC_RED }} />
                <span>{secondaryLegend.label}</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                  {secondaryLegend.value}
                </span>
              </span>
            </>
          ) : (
            [
              { ...primaryLegend, color: METRIC_GREEN },
              { ...secondaryLegend, color: METRIC_RED }
            ].map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="h-[2px] w-2.5 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                <span>{item.label}</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                  {item.value}
                </span>
              </span>
            ))
          )}
        </div>
        <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-75">
          15m
        </span>
      </div>

      <div className="mt-0.5 flex items-stretch gap-2">
        <div
          key={`${safeHostKey}-${mode}`}
          className="metric-trend-chart-enter relative min-w-0 flex-1"
        >
          {hasData ? (
            <svg
              viewBox={`0 0 ${width} ${height}`}
              preserveAspectRatio="none"
              className="block w-full"
              style={{ height }}
              role="img"
              aria-label={chartAriaLabel}
            >
              <defs>
                <linearGradient
                  id={primaryGradientId}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor={METRIC_GREEN} stopOpacity="0.22" />
                  <stop offset="100%" stopColor={METRIC_GREEN} stopOpacity="0" />
                </linearGradient>
                <linearGradient
                  id={secondaryGradientId}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor={METRIC_RED} stopOpacity="0.16" />
                  <stop offset="100%" stopColor={METRIC_RED} stopOpacity="0" />
                </linearGradient>
              </defs>
              {gridLines.map((y) => (
                <line
                  key={y}
                  x1="0"
                  y1={y}
                  x2={width}
                  y2={y}
                  stroke="var(--border-hairline)"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path
                d={secondaryAreaPath}
                fill={`url(#${secondaryGradientId})`}
              />
              <path d={primaryAreaPath} fill={`url(#${primaryGradientId})`} />
              <path
                d={secondaryPath}
                fill="none"
                stroke={METRIC_RED}
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={primaryPath}
                fill="none"
                stroke={METRIC_GREEN}
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              {peaks.map((peak) => (
                <line
                  key={`peak-line-${peak.key}`}
                  x1={peak.x}
                  y1={4}
                  x2={peak.x}
                  y2={height - 4}
                  stroke={peak.color}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.72"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
          ) : (
            <div
              style={{ height }}
              className="flex items-center justify-center rounded-md border border-dashed border-[var(--border-hairline)] text-[10.5px] text-[var(--ink-secondary)]"
            >
              {emptyLabel}
            </div>
          )}
          {peaks.map((peak) => (
            <span
              key={`peak-dot-${peak.key}`}
              aria-hidden="true"
              className="pointer-events-none absolute z-10 h-[5px] w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--bg-elevated)]"
              style={{
                left: `${(peak.x / width) * 100}%`,
                top: `${(peak.y / height) * 100}%`,
                backgroundColor: peak.color
              }}
            />
          ))}
          {peaks.map((peak, index) => (
            <span
              key={`peak-badge-${peak.key}`}
              aria-hidden="true"
              className="pointer-events-none absolute z-20 whitespace-nowrap rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/95 px-1 py-[1px] font-mono text-[9px] font-medium leading-none tabular-nums shadow-[var(--shadow-inline-card)]"
              style={{
                top: stackedPeakBadges && index > 0 ? '14px' : 0,
                left:
                  peak.x > width * 0.55
                    ? `calc(${(peak.x / width) * 100}% - 3px)`
                    : `calc(${(peak.x / width) * 100}% + 3px)`,
                transform:
                  peak.x > width * 0.55 ? 'translateX(-100%)' : undefined,
                color: peak.color
              }}
            >
              {peak.label}{(translate("峰值") + " ")}{peak.valueLabel}
            </span>
          ))}
        </div>
        <div
          role="group"
          aria-label={translate("趋势指标")}
          className="flex shrink-0 flex-col justify-between gap-0.5 border-l border-[var(--border-hairline)] pl-1.5"
        >
          {metricTrendOptions.map((option) => {
            const selected = mode === option.id
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                title={option.title}
                onClick={() => setMode(option.id)}
                className={`inline-flex h-[18px] w-10 items-center justify-center rounded-md border px-1 text-[10px] font-medium transition-[color,background-color,border-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  selected
                    ? 'border-[var(--accent)]/25 bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                    : 'border-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
})
