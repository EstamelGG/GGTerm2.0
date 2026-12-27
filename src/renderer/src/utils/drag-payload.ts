function uniqueIds(values: Iterable<unknown>): string[] {
  const ids = new Set<string>()
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) ids.add(value)
  }
  return [...ids]
}

export function buildDragIds(selected: Iterable<unknown>, draggedId: string): string[] {
  if (!draggedId) return []
  const ids = uniqueIds(selected)
  return ids.includes(draggedId) ? ids : [draggedId]
}

export function serializeDragIds(ids: Iterable<unknown>): string {
  return JSON.stringify(uniqueIds(ids))
}

type DragPayload = string | null | undefined

export function parseDragPayload(
  multi: DragPayload,
  legacy: DragPayload,
  singleIdFormat: 'raw' | 'raw-or-json'
): string[] {
  for (const payload of [multi, legacy]) {
    if (typeof payload !== 'string') continue
    const text = payload.trim()
    if (!text) continue
    const jsonSingle = singleIdFormat === 'raw-or-json' && (text[0] === '"' || text[0] === '{')
    if (text[0] !== '[' && !jsonSingle) return [text]
    try {
      const value: unknown = JSON.parse(text)
      const ids = uniqueIds(Array.isArray(value) ? value : [value])
      if (ids.length) return ids
    } catch {
      // A malformed multi-ID payload can still carry a usable legacy ID.
    }
  }
  return []
}

export function getMovableIds<T extends { id: string }>(
  items: readonly T[],
  candidates: readonly string[],
  parentOf: (item: T) => string | null,
  target: string | null
): string[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  return uniqueIds(candidates).filter((id) => {
    const item = byId.get(id)
    return item && parentOf(item) !== target
  })
}
