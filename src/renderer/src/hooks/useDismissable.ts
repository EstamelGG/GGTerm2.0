import { useEffect, useRef, type RefObject } from 'react'

const layerStack: symbol[] = []

interface UseDismissableOptions {
  open: boolean
  onDismiss: () => void
  /** Elements inside these refs are treated as inside the layer (e.g. triggers or portals). */
  ignoreRefs?: Array<RefObject<HTMLElement | null>>
  closeOnOutsideClick?: boolean
  closeOnEscape?: boolean
  restoreFocus?: boolean
}

export function useDismissable({
  open,
  onDismiss,
  ignoreRefs = [],
  closeOnOutsideClick = true,
  closeOnEscape = true,
  restoreFocus = false
}: UseDismissableOptions) {
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const ignoreRefsRef = useRef(ignoreRefs)
  ignoreRefsRef.current = ignoreRefs

  useEffect(() => {
    if (!open) return
    const layerId = Symbol('dismissable-layer')
    layerStack.push(layerId)
    const previousFocus = restoreFocus ? (document.activeElement as HTMLElement | null) : null

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!closeOnEscape || e.key !== 'Escape') return
      if (layerStack[layerStack.length - 1] !== layerId) return
      e.preventDefault()
      e.stopPropagation()
      onDismissRef.current()
    }

    const handlePointerDown = (e: MouseEvent) => {
      if (!closeOnOutsideClick) return
      const target = e.target as Node | null
      if (!target) return
      for (const ref of ignoreRefsRef.current) {
        if (ref.current?.contains(target)) return
      }
      onDismissRef.current()
    }

    document.addEventListener('keydown', handleKeyDown, true)
    if (closeOnOutsideClick) {
      document.addEventListener('mousedown', handlePointerDown, true)
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      if (closeOnOutsideClick) {
        document.removeEventListener('mousedown', handlePointerDown, true)
      }
      const idx = layerStack.indexOf(layerId)
      if (idx >= 0) layerStack.splice(idx, 1)
      if (previousFocus && document.contains(previousFocus)) {
        requestAnimationFrame(() => {
          if (document.hasFocus() && document.contains(previousFocus)) {
            previousFocus.focus({ preventScroll: true })
          }
        })
      }
    }
  }, [open, closeOnOutsideClick, closeOnEscape, restoreFocus])
}
