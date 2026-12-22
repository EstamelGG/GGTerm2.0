export function normalizeJumpHopSelection(
  selectedIds: readonly string[],
  candidateIds: Iterable<string>
): string[] {
  const allowed = new Set(candidateIds)
  const result: string[] = []
  for (const id of selectedIds) {
    if (!id || !allowed.has(id) || result.includes(id)) continue
    result.push(id)
  }
  return result
}

export function reorderJumpHopIds(
  hopIds: readonly string[],
  sourceId: string,
  targetId: string
): string[] {
  const sourceIndex = hopIds.indexOf(sourceId)
  const targetIndex = hopIds.indexOf(targetId)
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) {
    return [...hopIds]
  }
  const next = [...hopIds]
  const [moved] = next.splice(sourceIndex, 1)
  next.splice(targetIndex, 0, moved!)
  return next
}
