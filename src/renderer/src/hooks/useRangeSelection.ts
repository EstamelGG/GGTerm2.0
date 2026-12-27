import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'

type RowKey = (row: HTMLElement) => string | undefined
type ActiveKey = () => string | null

export function resolveSelectionRange(
  rows: Iterable<HTMLElement>,
  keyOf: RowKey,
  anchor: HTMLElement | null,
  target: HTMLElement | null,
  key: string
) {
  if (!target) return { anchor, keys: [key] }
  if (!anchor?.isConnected) return { anchor: target, keys: [key] }

  // The same thread may be visible under its project and in Recent. Keep the clicked occurrence.
  const keys: string[] = []
  let start = -1
  let end = -1
  for (const row of rows) {
    const rowKey = keyOf(row)
    if (!rowKey || row.closest('[aria-hidden="true"]')) continue
    const { width, height } = row.getBoundingClientRect()
    if (width <= 0 || height <= 0) continue
    if (row === anchor) start = keys.length
    if (row === target) end = keys.length
    keys.push(rowKey)
    if (start >= 0 && end >= 0) break
  }
  if (start < 0 || end < 0) return { anchor: target, keys: [key] }
  return { anchor, keys: keys.slice(Math.min(start, end), Math.max(start, end) + 1) }
}

export function toggleSelection(previous: ReadonlySet<string>, key: string, activeKey?: ActiveKey) {
  const next = new Set(previous)
  if (next.delete(key)) return next
  if (next.size === 0) {
    const active = activeKey?.()
    if (active) next.add(active)
  }
  next.add(key)
  return next
}

interface RangeSelectionOptions {
  containerRef: RefObject<HTMLElement | null>
  rowSelector: string
  keyOf: RowKey
  suspendDismissal: boolean
  menuSelector?: string
}

export function useRangeSelection({
  containerRef,
  rowSelector,
  keyOf,
  suspendDismissal,
  menuSelector = '[role="menu"]'
}: RangeSelectionOptions) {
  const [selection, setSelection] = useState<Set<string>>(() => new Set())
  const anchorRef = useRef<HTMLElement | null>(null)

  const clearSelection = useCallback(() => {
    anchorRef.current = null
    setSelection((previous) => previous.size ? new Set() : previous)
  }, [])

  const retainSelection = useCallback((validKeys: ReadonlySet<string>) => {
    setSelection((previous) => {
      if (!previous.size) return previous
      const next = new Set([...previous].filter((key) => validKeys.has(key)))
      return next.size === previous.size ? previous : next
    })
  }, [])

  useEffect(() => {
    if (selection.size === 0 || suspendDismissal) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target
      if (target instanceof HTMLElement &&
          (target.isContentEditable || target.matches('input,textarea,select'))) return
      clearSelection()
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element) || target.closest(rowSelector) || target.closest(menuSelector)) return
      clearSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [clearSelection, menuSelector, rowSelector, selection.size, suspendDismissal])

  const handleRowClick = (
    event: ReactMouseEvent,
    row: HTMLElement | null,
    key: string,
    activate: () => void,
    activeKey?: ActiveKey
  ) => {
    const additive = event.metaKey || event.ctrlKey
    if (event.shiftKey) {
      event.preventDefault()
      const rows = containerRef.current?.querySelectorAll<HTMLElement>(rowSelector) ?? []
      const range = resolveSelectionRange(rows, keyOf, anchorRef.current, row, key)
      anchorRef.current = range.anchor
      setSelection((previous) => {
        const next = additive ? new Set(previous) : new Set<string>()
        for (const id of range.keys) next.add(id)
        return next
      })
      return
    }
    anchorRef.current = row
    if (additive) {
      event.preventDefault()
      setSelection((previous) => toggleSelection(previous, key, activeKey))
      return
    }
    if (selection.size) setSelection(new Set())
    activate()
  }

  return { selection, setSelection, anchorRef, clearSelection, retainSelection, handleRowClick }
}
