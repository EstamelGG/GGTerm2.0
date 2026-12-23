import type { DrawerTab } from '@shared/types'

export const DRAWER_TAB_DRAG_MIME = 'text/ggterm-drawer-tab-id'

export type DrawerTabDropPosition = 'before' | 'after'

export function sanitizeTabFaviconUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  if (/^data:image\/[a-z0-9.+-]+(?:;|,)/i.test(value)) return value
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
  } catch {}
  return undefined
}

export function moveDrawerTab<T extends { id: string }>(
  tabs: readonly T[],
  draggedId: string,
  targetId: string,
  position: DrawerTabDropPosition
): T[] | null {
  if (!draggedId || !targetId || draggedId === targetId) return null
  const draggedIndex = tabs.findIndex((tab) => tab.id === draggedId)
  if (draggedIndex < 0) return null
  if (!tabs.some((tab) => tab.id === targetId)) return null

  const dragged = tabs[draggedIndex]!
  const remaining = tabs.filter((tab) => tab.id !== draggedId)
  const targetIndex = remaining.findIndex((tab) => tab.id === targetId)
  if (targetIndex < 0) return null
  const insertIndex = position === 'before' ? targetIndex : targetIndex + 1
  const next = [...remaining]
  next.splice(insertIndex, 0, dragged)
  if (next.every((tab, index) => tab.id === tabs[index]?.id)) return null
  return next
}

export function duplicateBrowserDrawerTab<T extends DrawerTab>(
  tabs: readonly T[],
  sourceId: string,
  newId: string
): { tabs: T[]; duplicated: T } | null {
  if (!sourceId || !newId) return null
  const sourceIndex = tabs.findIndex((tab) => tab.id === sourceId)
  const source = sourceIndex >= 0 ? tabs[sourceIndex] : undefined
  if (!source || source.kind !== 'browser') return null
  const duplicated = { ...source, id: newId } as T
  const next = [...tabs]
  next.splice(sourceIndex + 1, 0, duplicated)
  return { tabs: next, duplicated }
}
