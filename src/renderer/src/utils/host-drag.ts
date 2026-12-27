import { getMovableIds, parseDragPayload } from './drag-payload'

export { buildDragIds as buildHostDragIds, serializeDragIds as serializeHostDragIds } from './drag-payload'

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

export function parseHostDragPayload(
  multiPayload: string | null | undefined,
  legacyPayload: string | null | undefined
): string[] {
  return parseDragPayload(multiPayload, legacyPayload, 'raw-or-json')
}

export function hasHostDragType(types: readonly string[]): boolean {
  return types.includes(HOST_DRAG_IDS_MIME) || types.includes(HOST_DRAG_ID_MIME)
}

export function getMovableHostIds(
  hosts: readonly DraggableHostRef[],
  candidateIds: readonly string[],
  targetFolderId: string | null
): string[] {
  return getMovableIds(hosts, candidateIds, (host) => host.folderId, targetFolderId)
}
