import { getMetricRingColor, METRIC_IDLE } from '../../utils/metric-colors'

export const MetricRingGauge = ({
  label,
  percent,
  color,
  segments,
  headerMeta,
  legend,
  className = '',
  title
}: {
  label: string
  percent: number
  color: string
  segments?: Array<{ percent: number; color: string }>
  headerMeta?: string
  legend: Array<{ label: string; value: string; color: string }>
  className?: string
  title?: string
}) => {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  const radius = 16.5
  const strokeWidth = 4.5
  const circumference = 2 * Math.PI * radius
  const activeSegments = (
    segments && segments.length > 0
      ? segments
      : [{ percent: clamped, color: getMetricRingColor(clamped, color) }]
  ).filter((seg) => seg.percent > 0)

  const usedTotal = activeSegments.reduce((sum, seg) => sum + seg.percent, 0)
  const remainingPct = Math.max(0, 100 - usedTotal)
  const allSegments =
    remainingPct > 0
      ? [...activeSegments, { percent: remainingPct, color: METRIC_IDLE }]
      : activeSegments

  const isMulti = allSegments.length > 1
  const visualGap = 2.5
  const minSlot = strokeWidth + visualGap
  const rawSlots = allSegments.map((seg) => (seg.percent / 100) * circumference)
  const slotLengths = [...rawSlots]
  if (isMulti) {
    let deficit = 0
    for (let i = 0; i < slotLengths.length; i += 1) {
      if (slotLengths[i]! < minSlot) {
        deficit += minSlot - slotLengths[i]!
        slotLengths[i] = minSlot
      }
    }
    if (deficit > 0) {
      const totalSlack = slotLengths.reduce(
        (sum, len) => sum + Math.max(0, len - minSlot),
        0
      )
      if (totalSlack > 0) {
        for (let i = 0; i < slotLengths.length; i += 1) {
          const slack = Math.max(0, slotLengths[i]! - minSlot)
          if (slack > 0) {
            slotLengths[i] = slotLengths[i]! - (deficit * slack) / totalSlack
          }
        }
      }
    }
  }

  let cursorLen = 0
  const placedSegments = allSegments.map((seg, idx) => {
    const slotLen = slotLengths[idx] ?? 0
    const startLen = cursorLen
    cursorLen += slotLen
    return { startLen, slotLen, color: seg.color }
  })

  return (
    <div
      title={title}
      className={`metric-inset flex items-center gap-2 rounded-lg px-2 py-1.5 ${className}`}
    >
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped}
        aria-label={label}
        className="ui-metric-value relative h-[4.25em] w-[4.25em] shrink-0"
      >
        <svg viewBox="0 0 44 44" className="h-full w-full -rotate-90" aria-hidden="true">
          {placedSegments.map((seg, idx) => {
            if (seg.slotLen <= 0) return null
            const dashLength = isMulti
              ? Math.max(0.01, seg.slotLen - minSlot)
              : seg.slotLen
            const dashOffset = isMulti ? -(seg.startLen + minSlot / 2) : 0
            return (
              <circle
                key={idx}
                cx="22"
                cy="22"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={`${dashLength} ${circumference}`}
                strokeDashoffset={dashOffset}
                className="transition-[stroke-dasharray,stroke-dashoffset,stroke] duration-500 ease-out"
              />
            )
          })}
        </svg>
        <div className="absolute inset-0 flex items-center justify-center font-mono font-semibold text-[var(--ink-primary)]">
          {clamped}%
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-1">
          <span className="ui-metric-label font-medium text-[var(--ink-primary)]">
            {label}
          </span>
          {headerMeta && (
            <span
              title={headerMeta}
              className="truncate font-mono ui-metadata tabular-nums text-[var(--ink-secondary)]"
            >
              {headerMeta}
            </span>
          )}
        </div>
        <div className="mt-1 space-y-0.5">
          {legend.map((item) => (
            <div
              key={item.label}
              className="flex flex-wrap items-center justify-between gap-x-1"
            >
              <span className="ui-metric-label inline-flex min-w-0 items-center gap-1 text-[var(--ink-secondary)]">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                <span className="truncate">{item.label}</span>
              </span>
              <span className="ui-metric-value max-w-full [overflow-wrap:anywhere] font-mono text-[var(--ink-primary)]">
                {item.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
