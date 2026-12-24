export const METRICS_CARD_SELECTION_STORAGE_KEY = 'ggterm2.metrics-card-selection.v1'
export const METRICS_DASHBOARD_SELECTION_KEY = 'dashboard'

export function getDefaultMetricHostIds(
  hosts: readonly { id: string }[],
  preferredHostId?: string | null
): string[] {
  if (hosts.length === 0) return []
  if (preferredHostId && hosts.some((host) => host.id === preferredHostId)) {
    return [preferredHostId]
  }
  return [hosts[0]!.id]
}

export function resolveVisibleMetricHosts<T extends { id: string }>(
  hosts: readonly T[],
  selectedHostIds: readonly string[]
): T[] {
  const selected = new Set(selectedHostIds)
  return hosts.filter((host) => selected.has(host.id))
}

export function ensureMetricHostSelected(
  selectedHostIds: string[],
  hostId: string
): string[] {
  return selectedHostIds.includes(hostId) ? selectedHostIds : [...selectedHostIds, hostId]
}

export function parseMetricsSelectionStore(raw: string | null): Record<string, string[]> {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const store: Record<string, string[]> = {}
  for (const [sessionKey, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!sessionKey || !Array.isArray(value)) continue
    store[sessionKey] = Array.from(
      new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))
    )
  }
  return store
}

export function serializeMetricsSelectionStore(
  store: Readonly<Record<string, readonly string[]>>
): string {
  return JSON.stringify(store)
}
