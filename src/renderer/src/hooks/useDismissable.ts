import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'

interface Layer {
  panel?: HTMLElement | null
  zIndex?: number | null
}

const layerStack: Layer[] = []

function activeDialog() {
  return layerStack.findLast((layer) => layer.panel)?.panel
}

export function canRestoreFocus(element: HTMLElement): boolean {
  const dialog = activeDialog()
  return element.isConnected && (!dialog || dialog.contains(element))
}

function tabStops(panel: HTMLElement): HTMLElement[] {
  const candidates = panel.querySelectorAll<HTMLElement>(
    'a[href],button,input,select,textarea,summary,[contenteditable="true"],[tabindex]'
  )
  return Array.from(candidates).filter((element) =>
    element.tabIndex >= 0 &&
    !element.matches(':disabled') &&
    !element.closest('[hidden],[inert],[aria-hidden="true"]') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible'
  )
}

function wrapTab(event: KeyboardEvent, panel: HTMLElement) {
  const stops = tabStops(panel)
  const focused = document.activeElement
  const first = stops[0]
  const last = stops.at(-1)
  const boundary = event.shiftKey ? first : last
  if (first && focused !== panel && panel.contains(focused) && focused !== boundary) return
  event.preventDefault()
  const target = (event.shiftKey ? last : first) ?? panel
  target.focus({ preventScroll: true })
}

interface UseDismissableOptions {
  open: boolean
  onDismiss: () => void
  /** Elements inside these refs are treated as inside the layer (e.g. triggers or portals). */
  ignoreRefs?: Array<RefObject<HTMLElement | null>>
  closeOnOutsideClick?: boolean
  closeOnEscape?: boolean
  restoreFocus?: boolean
  dialogRef?: RefObject<HTMLElement | null>
  initialFocusRef?: RefObject<HTMLElement | null>
  zIndex?: number | null
}

export function useDismissable(options: UseDismissableOptions) {
  const { open, restoreFocus = false, dialogRef, initialFocusRef, zIndex } = options
  const latest = useRef(options)
  latest.current = options
  const layerRef = useRef<Layer | null>(null)
  const isTopLayer = () => layerStack.at(-1) === layerRef.current

  // React autoFocus may move focus before a layout effect runs.
  const opener = useMemo(() => (
    open && restoreFocus && typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  ), [open, restoreFocus])

  useLayoutEffect(() => {
    if (!open) return
    const panel = dialogRef?.current
    const layer: Layer = { panel, zIndex }
    layerRef.current = layer
    const higherLayer = layerStack.findIndex((item) =>
      zIndex != null && item.zIndex != null && item.zIndex > zIndex
    )
    if (higherLayer === -1) layerStack.push(layer)
    else layerStack.splice(higherLayer, 0, layer)

    if (panel && isTopLayer() && !panel.contains(document.activeElement)) {
      const initial = initialFocusRef?.current
      if (initial && panel.contains(initial)) initial.focus({ preventScroll: true })
      if (!panel.contains(document.activeElement)) {
        const fallback = tabStops(panel)[0] ?? panel
        fallback.focus({ preventScroll: true })
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return
      if (event.key === 'Tab' && panel && activeDialog() === panel) {
        wrapTab(event, panel)
        return
      }
      if (event.key !== 'Escape' || !isTopLayer() || latest.current.closeOnEscape === false) return
      event.preventDefault()
      event.stopPropagation()
      latest.current.onDismiss()
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (!isTopLayer() || latest.current.closeOnOutsideClick === false) return
      const target = event.target as Node | null
      if (!target || latest.current.ignoreRefs?.some((ref) => ref.current?.contains(target))) return
      latest.current.onDismiss()
    }

    document.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('mousedown', handlePointerDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('mousedown', handlePointerDown, true)
      const idx = layerStack.indexOf(layer)
      if (idx >= 0) layerStack.splice(idx, 1)
      layerRef.current = null
      if (opener) {
        queueMicrotask(() => {
          if (document.hasFocus() && canRestoreFocus(opener)) {
            opener.focus({ preventScroll: true })
          }
        })
      }
    }
  }, [open, opener, dialogRef, initialFocusRef, zIndex])

  return isTopLayer
}
