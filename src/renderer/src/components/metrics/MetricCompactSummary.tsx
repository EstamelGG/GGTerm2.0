import type { ReactNode } from 'react'
import { translate } from '@shared/i18n'
import type { HostDiskPartition, HostMetricSnapshot } from '@shared/types'
import { formatMemorySize, formatStorageSize } from '../../utils/metric-format'
import {
  getMetricRingColor,
  METRIC_AMBER,
  METRIC_BLUE,
  METRIC_GREEN,
  METRIC_RED
} from '../../utils/metric-colors'
import { CpuIcon, DiskIcon, MemoryIcon } from '../Icons'

const COMPACT_TRACK_COLOR = 'color-mix(in srgb, var(--border-control) 48%, transparent)'

interface CompactMetricSegment {
  key: string
  label?: string
  percent: number
  color: string
}

interface CompactMetricRow {
  key: string
  label: string
  percent: number
  icon: ReactNode
  accent: string
  segments: CompactMetricSegment[]
  summary: string
  title: string
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function SegmentedMetricBar({
  label,
  percent,
  segments,
  valueText
}: {
  label: string
  percent: number
  segments: CompactMetricSegment[]
  valueText: string
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={valueText}
      className="flex h-1 w-full items-stretch gap-[3px]"
    >
      {segments
        .filter((segment) => segment.percent > 0)
        .map((segment) => (
          <div
            key={segment.key}
            aria-hidden="true"
            className="min-w-[2px] rounded-full transition-[flex-grow,background-color] duration-500 ease-out"
            style={{
              flexGrow: segment.percent,
              flexBasis: 0,
              backgroundColor: segment.color
            }}
          />
        ))}
    </div>
  )
}

export function MetricCompactSummary({
  snapshot,
  rootPart
}: {
  snapshot: HostMetricSnapshot
  rootPart?: HostDiskPartition
}) {
  const cpuPercent = clampPercent(snapshot.cpuPercent)
  const diskPercent = clampPercent(snapshot.diskPercent)
  const memoryPercent = clampPercent(snapshot.memoryUsedPercent ?? snapshot.memoryPercent)
  const memoryHasCache = snapshot.memoryCachedPercent !== undefined
  const memoryCachedPercent = memoryHasCache
    ? clampPercent(snapshot.memoryCachedPercent ?? 0)
    : 0
  const memoryAvailablePercent = Math.max(0, 100 - memoryPercent - memoryCachedPercent)
  const cpuColor = getMetricRingColor(cpuPercent, METRIC_GREEN)
  const memoryColor = getMetricRingColor(memoryPercent, METRIC_RED)
  const diskColor = getMetricRingColor(diskPercent, METRIC_BLUE)
  const cpuSummary = translate("CPU：{0}%", { 0: cpuPercent })
  const memorySummary = memoryHasCache
    ? translate("内存：已用{0}%，缓存{1}%，可用{2}%", {
        0: memoryPercent,
        1: memoryCachedPercent,
        2: memoryAvailablePercent
      })
    : translate("内存：已用{0}%，可用{1}%", {
        0: memoryPercent,
        1: memoryAvailablePercent
      })
  const diskSummary = translate("硬盘：已用{0}%", { 0: diskPercent })

  const memoryTitle = [
    `${translate("已用")} ${memoryPercent}%`,
    snapshot.memoryTotalMB !== undefined
      ? `${formatMemorySize(snapshot.memoryUsedMB)}/${formatMemorySize(snapshot.memoryTotalMB)}`
      : null,
    snapshot.memoryCachedMB !== undefined
      ? `${translate("缓存")} ${formatMemorySize(snapshot.memoryCachedMB)}`
      : null,
    snapshot.memoryFreeMB !== undefined
      ? `${translate("空闲")} ${formatMemorySize(snapshot.memoryFreeMB)}`
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const diskTitle = [
    `${translate("已用")} ${diskPercent}%`,
    rootPart
      ? `${formatStorageSize(rootPart.usedGB)}/${formatStorageSize(rootPart.totalGB)}`
      : null,
    rootPart
      ? `${translate("可用")} ${formatStorageSize(Math.max(0, rootPart.totalGB - rootPart.usedGB))}`
      : null
  ]
    .filter(Boolean)
    .join(' · ')

  const rows: CompactMetricRow[] = [
    {
      key: 'cpu',
      label: 'CPU',
      percent: cpuPercent,
      icon: <CpuIcon size={13} />,
      accent: cpuColor,
      segments: [
        { key: 'used', label: '', percent: cpuPercent, color: cpuColor },
        { key: 'idle', percent: 100 - cpuPercent, color: COMPACT_TRACK_COLOR }
      ],
      summary: cpuSummary,
      title: [
        `${translate("已用")} ${cpuPercent}%`,
        `${translate("空闲")} ${100 - cpuPercent}%`,
        snapshot.cpuCoreCount
          ? translate("{0} 核", { 0: snapshot.cpuCoreCount })
          : null
      ]
        .filter(Boolean)
        .join(' · ')
    },
    {
      key: 'memory',
      label: translate("内存"),
      percent: memoryPercent,
      icon: <MemoryIcon size={13} />,
      accent: memoryColor,
      segments: [
        { key: 'used', label: translate("已用"), percent: memoryPercent, color: memoryColor },
        ...(memoryHasCache
          ? [{ key: 'cached', label: translate("缓存"), percent: memoryCachedPercent, color: METRIC_AMBER }]
          : []),
        {
          key: 'available',
          label: translate("可用"),
          percent: memoryAvailablePercent,
          color: COMPACT_TRACK_COLOR
        }
      ],
      summary: memorySummary,
      title: memoryTitle
    },
    {
      key: 'disk',
      label: translate("硬盘"),
      percent: diskPercent,
      icon: <DiskIcon size={13} />,
      accent: diskColor,
      segments: [
        { key: 'used', label: translate("已用"), percent: diskPercent, color: diskColor },
        { key: 'available', percent: 100 - diskPercent, color: COMPACT_TRACK_COLOR }
      ],
      summary: diskSummary,
      title: diskTitle
    }
  ]

  return (
    <div className="metric-inset mt-1.5 space-y-2.5 rounded-lg px-2.5 py-2">
      {rows.map((row) => (
        <div key={row.key} title={row.title} className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
            style={{ color: row.accent }}
          >
            {row.icon}
          </span>
          <div className="min-w-0 flex-1">
            <SegmentedMetricBar
              label={row.label}
              percent={row.percent}
              segments={row.segments}
              valueText={row.summary}
            />
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[var(--ink-secondary)]" aria-hidden="true">
              <span className="ui-metric-label">{row.label}</span>
              {row.segments.map((segment) => segment.label !== undefined && (
                <span key={segment.key} className="inline-flex items-baseline gap-1">
                  {segment.label && <span className="ui-metric-label">{segment.label}</span>}
                  <span className="ui-metric-value font-mono text-[var(--ink-primary)]">
                    {segment.percent}%
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
