export const THREAD_DRAG_ID_MIME = 'text/ggterm-thread-id'
export const THREAD_DRAG_IDS_MIME = 'text/ggterm-thread-ids'

const THREAD_SELECTION_PREFIX = 'thread:'

export interface DraggableThreadRef {
  id: string
  projectId: string | null
}

function uniqueThreadIds(values: Iterable<unknown>): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue
    seen.add(value)
    ids.push(value)
  }
  return ids
}

export function buildThreadDragIds(
  selectionKeys: Iterable<string>,
  draggedThreadId: string
): string[] {
  if (!draggedThreadId) return []
  const keys = Array.from(selectionKeys)
  const draggedKey = `${THREAD_SELECTION_PREFIX}${draggedThreadId}`
  if (!keys.includes(draggedKey)) return [draggedThreadId]

  const selectedThreadIds = keys
    .filter((key) => key.startsWith(THREAD_SELECTION_PREFIX))
    .map((key) => key.slice(THREAD_SELECTION_PREFIX.length))
  const ids = uniqueThreadIds(selectedThreadIds)
  return ids.length > 0 ? ids : [draggedThreadId]
}

export function serializeThreadDragIds(threadIds: Iterable<unknown>): string {
  return JSON.stringify(uniqueThreadIds(threadIds))
}

function parseThreadDragIds(payload: string | null | undefined): string[] {
  if (typeof payload !== 'string') return []
  const trimmed = payload.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return Array.isArray(parsed) ? uniqueThreadIds(parsed) : []
    } catch {
      return []
    }
  }
  return [trimmed]
}

export function parseThreadDragPayload(
  multiPayload: string | null | undefined,
  legacyPayload: string | null | undefined
): string[] {
  const multiIds = parseThreadDragIds(multiPayload)
  if (multiIds.length > 0) return multiIds
  return parseThreadDragIds(legacyPayload)
}

export function hasThreadDragType(types: readonly string[]): boolean {
  return types.includes(THREAD_DRAG_IDS_MIME) || types.includes(THREAD_DRAG_ID_MIME)
}

export function getMovableThreadIds(
  threads: readonly DraggableThreadRef[],
  candidateIds: readonly string[],
  targetProjectId: string
): string[] {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]))
  const movable: string[] = []
  const seen = new Set<string>()
  for (const id of candidateIds) {
    if (seen.has(id)) continue
    seen.add(id)
    const thread = threadsById.get(id)
    if (!thread || thread.projectId === targetProjectId) continue
    movable.push(id)
  }
  return movable
}
