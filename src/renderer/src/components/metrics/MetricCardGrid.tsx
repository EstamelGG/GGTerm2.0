import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HostMetricSnapshot, HostRecord } from '@shared/types'
import { MetricHostCard } from './MetricHostCard'

export function MetricCardGrid({
  hosts,
  metricsByHost,
  samplingHostIds,
  errorsByHost,
  removingHostIds,
  compact,
  onSample,
  onRemove
}: {
  hosts: HostRecord[]
  metricsByHost: Record<string, HostMetricSnapshot>
  samplingHostIds: ReadonlySet<string>
  errorsByHost: Record<string, string>
  removingHostIds: ReadonlySet<string>
  compact: boolean
  onSample: (hostId: string) => void
  onRemove: (hostId: string) => void
}) {
  const [rowSpans, setRowSpans] = useState<Record<string, number>>({})
  const gridRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<number | null>(null)
  const hostsKey = useMemo(() => hosts.map((host) => host.id).join('\u0000'), [hosts])

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid || hosts.length === 0) {
      setRowSpans((previous) => (Object.keys(previous).length === 0 ? previous : {}))
      return
    }

    const updateRowSpans = () => {
      const cards = grid.querySelectorAll<HTMLElement>('[data-metric-host-id]')
      const next: Record<string, number> = {}
      for (const card of cards) {
        const hostId = card.dataset.metricHostId
        if (!hostId) continue
        const marginBottom =
          Number.parseFloat(window.getComputedStyle(card).marginBottom) || 0
        const content = card.querySelector<HTMLElement>('[data-metric-card-content]')
        const section = content?.parentElement
        const sectionStyle = section ? window.getComputedStyle(section) : null
        const sectionChrome = sectionStyle
          ? [
              sectionStyle.paddingTop,
              sectionStyle.paddingBottom,
              sectionStyle.borderTopWidth,
              sectionStyle.borderBottomWidth
            ].reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0)
          : 0
        const contentHeight = content?.offsetHeight ?? card.scrollHeight
        const occupiedHeight = contentHeight + sectionChrome + marginBottom
        next[hostId] = Math.max(1, Math.ceil(occupiedHeight))
      }
      setRowSpans((previous) => {
        const entries = Object.entries(next)
        if (
          entries.length === Object.keys(previous).length &&
          entries.every(([hostId, span]) => previous[hostId] === span)
        ) {
          return previous
        }
        return next
      })
    }

    const scheduleUpdate = () => {
      if (frameRef.current !== null) return
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null
        updateRowSpans()
      })
    }

    updateRowSpans()
    const observer = new ResizeObserver(scheduleUpdate)
    grid
      .querySelectorAll<HTMLElement>('[data-metric-card-content]')
      .forEach((content) => observer.observe(content))
    return () => {
      observer.disconnect()
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [hosts.length, hostsKey])

  return (
    <div
      ref={gridRef}
      className="grid grid-flow-row-dense auto-rows-[1px] grid-cols-1 items-start gap-x-1.5 @[540px]:grid-cols-2 @[900px]:grid-cols-3"
    >
      {hosts.map((host) => (
        <MetricHostCard
          key={host.id}
          host={host}
          snapshot={metricsByHost[host.id]}
          isSampling={samplingHostIds.has(host.id)}
          metricError={errorsByHost[host.id]}
          rowSpan={rowSpans[host.id] ?? 1}
          removing={removingHostIds.has(host.id)}
          compact={compact}
          onSample={onSample}
          onRemove={onRemove}
        />
      ))}
    </div>
  )
}
