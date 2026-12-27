import { translate } from '@shared/i18n'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import type { HostFolder, HostMetricSnapshot, HostRecord } from '@shared/types'
import { HOST_METRICS_POLL_INTERVAL_MS } from '@shared/metrics'
import { isReducedMotion } from '../../utils/motion'
import { HostPickerModal } from '../HostPickerModal'
import { MetricsPulseIcon, PlusIcon, RefreshIcon } from '../Icons'
import { MetricCardGrid } from './MetricCardGrid'
import type { HostMetricsSampleOptions } from '../../hooks/useHostMetricsSampler'

const METRIC_CARD_REMOVE_ANIMATION_MS = 220
const MAX_CONCURRENT_METRIC_SAMPLES = 4
const METRICS_COMPACT_MODE_STORAGE_KEY = 'ggterm2.metricsCompactMode.v1'

function readMetricsCompactMode(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(METRICS_COMPACT_MODE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function MetricsPanel({
  isOpen,
  resetKey,
  metricHosts,
  folders,
  visibleMetricHosts,
  selectedMetricHostIds,
  updateMetricSelection,
  metricsByHost,
  samplingHostIds,
  errorsByHost,
  metricHostRevealRequest,
  scrollContainerRef,
  onSampleHostMetrics,
  onClearHostMetrics
}: {
  isOpen: boolean
  resetKey: string
  metricHosts: HostRecord[]
  folders: HostFolder[]
  visibleMetricHosts: HostRecord[]
  selectedMetricHostIds: string[]
  updateMetricSelection: (updater: (current: string[]) => string[]) => void
  metricsByHost: Record<string, HostMetricSnapshot>
  samplingHostIds: ReadonlySet<string>
  errorsByHost: Record<string, string>
  metricHostRevealRequest?: { hostIds: string[]; nonce: number } | null
  scrollContainerRef: RefObject<HTMLDivElement | null>
  onSampleHostMetrics?: (
    hostId: string,
    options?: HostMetricsSampleOptions
  ) => Promise<{ ok: boolean; error?: string }>
  onClearHostMetrics?: (hostId: string) => void
}) {
  const [metricsPaused, setMetricsPaused] = useState(false)
  const [metricsCompactMode, setMetricsCompactMode] = useState(readMetricsCompactMode)
  const [metricHostPickerOpen, setMetricHostPickerOpen] = useState(false)
  const [visibleSamplingMetricHostIds, setVisibleSamplingMetricHostIds] = useState<
    Set<string>
  >(() => new Set())
  const [removingMetricHostIds, setRemovingMetricHostIds] = useState<Set<string>>(
    () => new Set()
  )
  const removalTimersRef = useRef<Map<string, number>>(new Map())
  const compactModeRef = useRef(metricsCompactMode)

  const visibleMetricHostIds = useMemo(
    () => visibleMetricHosts.map((host) => host.id),
    [visibleMetricHosts]
  )
  const visibleMetricHostIdsKey = visibleMetricHostIds.join(',')
  const sampledViewportMetricHosts = useMemo(
    () => visibleMetricHosts.filter((host) => visibleSamplingMetricHostIds.has(host.id)),
    [visibleMetricHosts, visibleSamplingMetricHostIds]
  )
  const sampledViewportMetricHostIdsKey = sampledViewportMetricHosts
    .map((host) => host.id)
    .join(',')
  const hasVisibleMetricFailure = visibleMetricHosts.some((host) =>
    Boolean(errorsByHost[host.id])
  )
  const metricStatusText =
    visibleMetricHosts.length === 0
      ? translate("未添加监控项")
      : metricsPaused
        ? translate("采样已暂停")
        : hasVisibleMetricFailure
          ? translate("实时采样 · 5s（失败降为 30s）")
          : translate("实时采样 · 5s")

  const cancelMetricHostRemovals = useCallback((hostIds: readonly string[]) => {
    for (const hostId of hostIds) {
      const pendingRemoval = removalTimersRef.current.get(hostId)
      if (pendingRemoval === undefined) continue
      window.clearTimeout(pendingRemoval)
      removalTimersRef.current.delete(hostId)
    }
    setRemovingMetricHostIds((previous) => {
      if (!hostIds.some((hostId) => previous.has(hostId))) return previous
      const next = new Set(previous)
      for (const hostId of hostIds) next.delete(hostId)
      return next
    })
  }, [])

  useEffect(() => {
    if (!isOpen) setMetricHostPickerOpen(false)
  }, [isOpen])

  useEffect(() => {
    for (const timer of removalTimersRef.current.values()) {
      window.clearTimeout(timer)
    }
    removalTimersRef.current.clear()
    setMetricHostPickerOpen(false)
    setRemovingMetricHostIds((previous) =>
      previous.size === 0 ? previous : new Set()
    )
  }, [resetKey])

  useEffect(() => {
    if (!metricHostRevealRequest) return
    const available = new Set(metricHosts.map((host) => host.id))
    const validHostIds = Array.from(
      new Set(
        metricHostRevealRequest.hostIds.filter((hostId) => available.has(hostId))
      )
    )
    cancelMetricHostRemovals(validHostIds)
  }, [cancelMetricHostRemovals, metricHostRevealRequest, metricHosts])

  useEffect(() => {
    return () => {
      for (const timer of removalTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      removalTimersRef.current.clear()
    }
  }, [])

  const removeMetricHost = useCallback(
    (hostId: string) => {
      const available = new Set(metricHosts.map((host) => host.id))
      updateMetricSelection((current) =>
        current.filter((id) => available.has(id) && id !== hostId)
      )
      onClearHostMetrics?.(hostId)
    },
    [metricHosts, onClearHostMetrics, updateMetricSelection]
  )

  const handleHideMetricHost = useCallback(
    (hostId: string) => {
      if (removalTimersRef.current.has(hostId)) return
      if (isReducedMotion()) {
        removeMetricHost(hostId)
        return
      }
      setRemovingMetricHostIds((previous) => {
        const next = new Set(previous)
        next.add(hostId)
        return next
      })
      const timer = window.setTimeout(() => {
        removalTimersRef.current.delete(hostId)
        try {
          removeMetricHost(hostId)
        } finally {
          setRemovingMetricHostIds((previous) => {
            if (!previous.has(hostId)) return previous
            const next = new Set(previous)
            next.delete(hostId)
            return next
          })
        }
      }, METRIC_CARD_REMOVE_ANIMATION_MS)
      removalTimersRef.current.set(hostId, timer)
    },
    [removeMetricHost]
  )

  const handleApplyMetricHosts = useCallback(
    (hostIds: string[]) => {
      const selectedIds = new Set(hostIds)
      const nextSelectedHostIds = metricHosts
        .filter((host) => selectedIds.has(host.id))
        .map((host) => host.id)
      const nextSelectedIdSet = new Set(nextSelectedHostIds)
      const removedHostIds = selectedMetricHostIds.filter(
        (hostId) => !nextSelectedIdSet.has(hostId)
      )
      cancelMetricHostRemovals(nextSelectedHostIds)
      updateMetricSelection(() => nextSelectedHostIds)
      for (const hostId of removedHostIds) onClearHostMetrics?.(hostId)
      setMetricHostPickerOpen(false)
    },
    [
      cancelMetricHostRemovals,
      metricHosts,
      onClearHostMetrics,
      selectedMetricHostIds,
      updateMetricSelection
    ]
  )

  const handleManualSample = useCallback(
    (hostId: string) => {
      void onSampleHostMetrics?.(hostId, {
        manual: true,
        compact: metricsCompactMode
      })
    },
    [metricsCompactMode, onSampleHostMetrics]
  )

  useEffect(() => {
    if (!isOpen || visibleMetricHostIds.length === 0) {
      setVisibleSamplingMetricHostIds((previous) =>
        previous.size === 0 ? previous : new Set()
      )
      return
    }
    const root = scrollContainerRef.current
    if (!root || typeof IntersectionObserver === 'undefined') {
      setVisibleSamplingMetricHostIds(new Set(visibleMetricHostIds))
      return
    }

    const intersecting = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const hostId = (entry.target as HTMLElement).dataset.metricHostId
          if (!hostId) continue
          if (entry.isIntersecting) intersecting.add(hostId)
          else intersecting.delete(hostId)
        }
        setVisibleSamplingMetricHostIds((previous) => {
          if (
            previous.size === intersecting.size &&
            Array.from(intersecting).every((hostId) => previous.has(hostId))
          ) {
            return previous
          }
          return new Set(intersecting)
        })
      },
      { root, threshold: 0.01 }
    )
    root
      .querySelectorAll<HTMLElement>('[data-metric-host-id]')
      .forEach((card) => observer.observe(card))
    return () => observer.disconnect()
  }, [
    isOpen,
    scrollContainerRef,
    visibleMetricHostIds.length,
    visibleMetricHostIdsKey
  ])

  useEffect(() => {
    if (
      !isOpen ||
      !onSampleHostMetrics ||
      sampledViewportMetricHosts.length === 0 ||
      metricsPaused
    ) {
      return
    }
    const modeChanged = compactModeRef.current !== metricsCompactMode
    compactModeRef.current = metricsCompactMode
    const sampleViewportHosts = (force: boolean) => {
      if (document.hidden) return
      const queue = [...sampledViewportMetricHosts]
      let nextIndex = 0
      const worker = async () => {
        while (nextIndex < queue.length) {
          const host = queue[nextIndex]!
          nextIndex += 1
          await onSampleHostMetrics(host.id, {
            ...(force ? { force: true } : {}),
            compact: metricsCompactMode
          })
        }
      }
      const workerCount = Math.min(MAX_CONCURRENT_METRIC_SAMPLES, queue.length)
      void Promise.all(
        Array.from({ length: workerCount }, () => worker())
      )
    }
    sampleViewportHosts(modeChanged)
    const timer = window.setInterval(
      () => sampleViewportHosts(true),
      HOST_METRICS_POLL_INTERVAL_MS
    )
    return () => window.clearInterval(timer)
  }, [
    isOpen,
    metricsCompactMode,
    metricsPaused,
    onSampleHostMetrics,
    sampledViewportMetricHostIdsKey,
    sampledViewportMetricHosts
  ])

  if (metricHosts.length === 0) {
    return (
      <div className="@container p-2.5" data-density="dense">
        <div className="py-10 text-center">
          <p className="ui-body text-[var(--ink-secondary)]">{translate("暂无可监控主机")}</p>
          <p className="mt-1 ui-help-text text-[var(--ink-secondary)]">{translate("请先在主机资产中添加主机")}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="@container p-2.5" data-density="dense">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 ui-status-label text-[var(--ink-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                visibleMetricHosts.length === 0
                  ? 'bg-[var(--ink-secondary)]/40'
                  : metricsPaused
                    ? 'bg-[var(--ink-secondary)]/40'
                    : 'bg-[var(--status-ok-dot)]'
              }`}
            />
            <span
              title={
                hasVisibleMetricFailure
                  ? translate("采样成功的主机每 5 秒刷新；连接失败后自动降频为每 30 秒重试，也可点击重试立即刷新。")
                  : undefined
              }
            >
              <span key={metricStatusText} className="lightweight-text-enter">
                {metricStatusText}
              </span>
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed={metricsCompactMode}
              onClick={() => {
                setMetricsCompactMode((previous) => {
                  const next = !previous
                  try {
                    window.localStorage.setItem(
                      METRICS_COMPACT_MODE_STORAGE_KEY,
                      next ? '1' : '0'
                    )
                  } catch {}
                  return next
                })
              }}
              aria-label={
                metricsCompactMode
                  ? translate("切换为完整模式，采集全部性能指标")
                  : translate("切换为精简模式，仅采集 CPU、内存、磁盘和基础系统信息")
              }
              title={
                metricsCompactMode
                  ? translate("切换为完整模式，采集全部性能指标")
                  : translate("切换为精简模式，仅采集 CPU、内存、磁盘和基础系统信息")
              }
              className={`rounded-md border px-1.5 py-0.5 ui-action-label transition-colors ${
                metricsCompactMode
                  ? 'border-[var(--accent)]/40 bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {metricsCompactMode ? translate("完整模式") : translate("精简模式")}
            </button>
            {visibleMetricHosts.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={metricHosts.length === 0}
                  onClick={() => setMetricHostPickerOpen(true)}
                  aria-haspopup="dialog"
                  aria-label={translate("添加性能监控项")}
                  title={translate("从主机资产选择性能监控卡片")}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 ui-action-label text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-45 disabled:hover:border-[var(--border-hairline)] disabled:hover:text-[var(--ink-secondary)]"
                >
                  <PlusIcon size={11} />
                  <span>{translate("添加监控项")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMetricsPaused((previous) => !previous)}
                  className="rounded px-1.5 py-0.5 ui-action-label text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <span
                    key={metricsPaused ? 'resume' : 'pause'}
                    className="lightweight-text-enter"
                  >
                    {metricsPaused ? translate("继续") : translate("暂停")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    for (const host of sampledViewportMetricHosts) {
                      handleManualSample(host.id)
                    }
                  }}
                  title={translate("刷新当前可见卡片的性能指标")}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 ui-action-label text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <RefreshIcon size={11} />
                  <span>{translate("刷新")}</span>
                </button>
              </>
            )}
          </div>
        </div>
        {visibleMetricHosts.length === 0 ? (
          <div className="mx-auto flex max-w-[420px] flex-col items-center rounded-xl border border-dashed border-[var(--border-hairline)] px-4 py-8 text-center">
            <MetricsPulseIcon size={20} className="text-[var(--ink-secondary)]" />
            <p className="mt-2 ui-body text-[var(--ink-secondary)]">{translate("还没有监控项")}</p>
            <p className="mt-1 ui-help-text text-[var(--ink-secondary)]/80">{translate("添加主机后会在性能卡片页实时采样并展示")}</p>
            <button
              type="button"
              disabled={metricHosts.length === 0}
              onClick={() => setMetricHostPickerOpen(true)}
              aria-haspopup="dialog"
              className="mt-3 inline-flex h-7 items-center gap-1 rounded-md bg-[var(--btn-solid-bg)] px-2.5 ui-action-label text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-default disabled:opacity-45"
            >
              <PlusIcon size={12} />
              <span>{translate("添加监控项")}</span>
            </button>
          </div>
        ) : (
          <MetricCardGrid
            hosts={visibleMetricHosts}
            metricsByHost={metricsByHost}
            samplingHostIds={samplingHostIds}
            errorsByHost={errorsByHost}
            removingHostIds={removingMetricHostIds}
            compact={metricsCompactMode}
            onSample={handleManualSample}
            onRemove={handleHideMetricHost}
          />
        )}
      </div>
      <HostPickerModal
        open={metricHostPickerOpen}
        hosts={metricHosts}
        folders={folders}
        initialSelectedHostIds={visibleMetricHostIds}
        title={translate("添加监控项")}
        onClose={() => setMetricHostPickerOpen(false)}
        onConfirm={handleApplyMetricHosts}
      />
    </div>
  )
}
