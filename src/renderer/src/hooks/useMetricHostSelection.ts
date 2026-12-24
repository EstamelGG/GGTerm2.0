import { useCallback, useEffect, useMemo, useState } from 'react'
import type { HostRecord } from '@shared/types'
import {
  ensureMetricHostSelected,
  getDefaultMetricHostIds,
  METRICS_CARD_SELECTION_STORAGE_KEY,
  METRICS_DASHBOARD_SELECTION_KEY,
  parseMetricsSelectionStore,
  resolveVisibleMetricHosts,
  serializeMetricsSelectionStore
} from '../utils/metrics-card-selection'

export interface MetricHostRevealRequest {
  hostIds: string[]
  nonce: number
}

const EMPTY_METRIC_HOST_SELECTION: string[] = []

function loadMetricSelectionStore(): Record<string, string[]> {
  try {
    return parseMetricsSelectionStore(
      window.localStorage.getItem(METRICS_CARD_SELECTION_STORAGE_KEY)
    )
  } catch {
    return {}
  }
}

function persistMetricSelectionStore(
  store: Readonly<Record<string, readonly string[]>>
): void {
  try {
    window.localStorage.setItem(
      METRICS_CARD_SELECTION_STORAGE_KEY,
      serializeMetricsSelectionStore(store)
    )
  } catch {}
}

export function useMetricHostSelection({
  hosts,
  preferredHostId,
  revealRequest,
  onRevealRequestHandled
}: {
  hosts: HostRecord[]
  preferredHostId?: string | null
  revealRequest?: MetricHostRevealRequest | null
  onRevealRequestHandled?: (nonce: number) => void
}) {
  const [selectionsBySession, setSelectionsBySession] = useState<
    Record<string, string[]>
  >(() => loadMetricSelectionStore())

  const defaultHostIds = useMemo(
    () => getDefaultMetricHostIds(hosts, preferredHostId),
    [hosts, preferredHostId]
  )
  const selectedHostIds =
    selectionsBySession[METRICS_DASHBOARD_SELECTION_KEY] ??
    selectionsBySession['asset:dashboard'] ??
    defaultHostIds
  const visibleHosts = useMemo(
    () => resolveVisibleMetricHosts(hosts, selectedHostIds),
    [hosts, selectedHostIds]
  )

  useEffect(() => {
    persistMetricSelectionStore(selectionsBySession)
  }, [selectionsBySession])

  const updateSelection = useCallback(
    (updater: (current: string[]) => string[]) => {
      setSelectionsBySession((previous) => {
        const hasStoredSelection = Object.prototype.hasOwnProperty.call(
          previous,
          METRICS_DASHBOARD_SELECTION_KEY
        )
        const current = hasStoredSelection
          ? previous[METRICS_DASHBOARD_SELECTION_KEY] ?? EMPTY_METRIC_HOST_SELECTION
          : [...selectedHostIds]
        const next = updater(current)
        if (
          hasStoredSelection &&
          next.length === current.length &&
          next.every((id, index) => id === current[index])
        ) {
          return previous
        }
        return { ...previous, [METRICS_DASHBOARD_SELECTION_KEY]: next }
      })
    },
    [selectedHostIds]
  )

  const availableHostIdSet = useMemo(
    () => new Set(hosts.map((host) => host.id)),
    [hosts]
  )

  useEffect(() => {
    if (!revealRequest) return
    const { hostIds, nonce } = revealRequest
    const validHostIds = Array.from(
      new Set(hostIds.filter((hostId) => availableHostIdSet.has(hostId)))
    )
    if (validHostIds.length > 0) {
      updateSelection((current) =>
        validHostIds.reduce(
          (next, hostId) => ensureMetricHostSelected(next, hostId),
          current
        )
      )
    }
    onRevealRequestHandled?.(nonce)
  }, [availableHostIdSet, onRevealRequestHandled, revealRequest, updateSelection])

  return {
    selectedHostIds,
    visibleHosts,
    updateSelection
  }
}
