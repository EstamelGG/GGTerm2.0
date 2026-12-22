export const HOST_DRAG_ID_MIME = 'text/ggterm-host-id'
export const HOST_DRAG_IDS_MIME = 'text/ggterm-host-ids'

export interface DraggableHostRef {
  id: string
  folderId: string | null
}

export interface DropRect {
  left: number
  top: number
  right: number
  bottom: number
}

export function isPointInsideDropRect(
  rect: DropRect,
  clientX: number,
  clientY: number
): boolean {
  return (
    clientX > rect.left &&
    clientX < rect.right &&
    clientY > rect.top &&
    clientY < rect.bottom
  )
}

function uniqueHostIds(values: Iterable<unknown>): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue
    seen.add(value)
    ids.push(value)
  }
  return ids
}

export function buildHostDragIds(
  selectedHostIds: Iterable<unknown>,
  draggedHostId: string
): string[] {
  if (!draggedHostId) return []
  const selectedIds = uniqueHostIds(selectedHostIds)
  if (!selectedIds.includes(draggedHostId)) return [draggedHostId]
  return selectedIds
}

export function serializeHostDragIds(hostIds: Iterable<unknown>): string {
  return JSON.stringify(uniqueHostIds(hostIds))
}

function parseHostDragIds(payload: string | null | undefined): string[] {
  if (typeof payload !== 'string') return []
  const trimmed = payload.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[') || trimmed.startsWith('{') || trimmed.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return uniqueHostIds(parsed)
      return typeof parsed === 'string' ? uniqueHostIds([parsed]) : []
    } catch {
      return []
    }
  }
  return uniqueHostIds([trimmed])
}

export function parseHostDragPayload(
  multiPayload: string | null | undefined,
  legacyPayload: string | null | undefined
): string[] {
  const multiIds = parseHostDragIds(multiPayload)
  if (multiIds.length > 0) return multiIds
  return parseHostDragIds(legacyPayload)
}

export function hasHostDragType(types: readonly string[]): boolean {
  return types.includes(HOST_DRAG_IDS_MIME) || types.includes(HOST_DRAG_ID_MIME)
}

export function getMovableHostIds(
  hosts: readonly DraggableHostRef[],
  candidateIds: readonly string[],
  targetFolderId: string | null
): string[] {
  const hostsById = new Map(hosts.map((host) => [host.id, host]))
  const movable: string[] = []
  const seen = new Set<string>()
  for (const candidateId of candidateIds) {
    if (typeof candidateId !== 'string' || candidateId.length === 0 || seen.has(candidateId)) {
      continue
    }
    seen.add(candidateId)
    const host = hostsById.get(candidateId)
    if (!host || host.folderId === targetFolderId) continue
    movable.push(candidateId)
  }
  return movable
}
