import { buildDragIds, getMovableIds, parseDragPayload } from './drag-payload'

export { serializeDragIds as serializeThreadDragIds } from './drag-payload'

export const THREAD_DRAG_ID_MIME = 'text/ggterm-thread-id'
export const THREAD_DRAG_IDS_MIME = 'text/ggterm-thread-ids'

const THREAD_SELECTION_PREFIX = 'thread:'

export interface DraggableThreadRef {
  id: string
  projectId: string | null
}

export function buildThreadDragIds(
  selectionKeys: Iterable<string>,
  draggedThreadId: string
): string[] {
  const threadIds = Array.from(selectionKeys)
    .filter((key) => key.startsWith(THREAD_SELECTION_PREFIX))
    .map((key) => key.slice(THREAD_SELECTION_PREFIX.length))
  return buildDragIds(threadIds, draggedThreadId)
}

export function parseThreadDragPayload(
  multiPayload: string | null | undefined,
  legacyPayload: string | null | undefined
): string[] {
  return parseDragPayload(multiPayload, legacyPayload, 'raw')
}

export function hasThreadDragType(types: readonly string[]): boolean {
  return types.includes(THREAD_DRAG_IDS_MIME) || types.includes(THREAD_DRAG_ID_MIME)
}

export function getMovableThreadIds(
  threads: readonly DraggableThreadRef[],
  candidateIds: readonly string[],
  targetProjectId: string
): string[] {
  return getMovableIds(threads, candidateIds, (thread) => thread.projectId, targetProjectId)
}
