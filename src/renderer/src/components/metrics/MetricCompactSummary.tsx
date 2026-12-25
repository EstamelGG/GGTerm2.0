import { translate } from '@shared/i18n'
import type { HostDiskPartition, HostMetricSnapshot } from '@shared/types'
import { formatMemorySize, formatStorageSize } from '../../utils/metric-format'
import {
  getMetricRingColor,
  METRIC_BLUE,
  METRIC_GREEN,
  METRIC_RED
} from '../../utils/metric-colors'

interface CompactMetricRow {
  key: string
  label: string
  percent: number
  color: string
  title: string
}

export function MetricCompactSummary({
  snapshot,
  rootPart
}: {
  snapshot: HostMetricSnapshot
  rootPart?: HostDiskPartition
}) {
  const memoryPercent = snapshot.memoryUsedPercent ?? snapshot.memoryPercent
  const memoryTitle = [
    `${translate("已用")} ${Math.max(0, Math.min(100, Math.round(memoryPercent)))}%`,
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
    `${translate("已用")} ${Math.max(0, Math.min(100, Math.round(snapshot.diskPercent)))}%`,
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
      percent: snapshot.cpuPercent,
      color: getMetricRingColor(snapshot.cpuPercent, METRIC_GREEN),
      title: [
        `${translate("已用")} ${Math.max(0, Math.min(100, Math.round(snapshot.cpuPercent)))}%`,
        `${translate("空闲")} ${Math.max(0, 100 - Math.round(snapshot.cpuPercent))}%`,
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
      color: getMetricRingColor(memoryPercent, METRIC_RED),
      title: memoryTitle
    },
    {
      key: 'disk',
      label: translate("磁盘"),
      percent: snapshot.diskPercent,
      color: getMetricRingColor(snapshot.diskPercent, METRIC_BLUE),
      title: diskTitle
    }
  ]

  return (
    <div className="metric-inset mt-1.5 space-y-2 rounded-lg px-2.5 py-2">
      {rows.map((row) => {
        const clamped = Math.max(0, Math.min(100, Math.round(row.percent)))
        const width = clamped > 0 ? Math.max(4, clamped) : 0
        return (
          <div key={row.key} title={row.title} className="flex items-center gap-2.5">
            <div
              role="progressbar"
              aria-label={row.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={clamped}
              className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]"
            >
              <div
                className="h-full rounded-full transition-[width,background-color] duration-500 ease-out"
                style={{ width: `${width}%`, backgroundColor: row.color }}
              />
            </div>
            <div className="flex shrink-0 items-baseline justify-end gap-1.5 whitespace-nowrap font-mono text-[10.5px] tabular-nums">
              <span className="font-sans font-medium text-[var(--ink-secondary)]">
                {row.label}
              </span>
              <span className="text-[var(--ink-primary)]">
                {translate("已用")} {clamped}%
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
