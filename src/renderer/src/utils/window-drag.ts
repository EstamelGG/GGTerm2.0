import type { PointerEvent as ReactPointerEvent } from 'react'

export function windowDragRegion(target: EventTarget) {
  if (!(target instanceof Element)) return null
  if (target.closest('.app-no-drag, button, [role="dialog"], [role="tab"]')) return null
  return target.closest<HTMLElement>('.app-drag-region')
}

// On macOS the hidden-inset title bar can swallow drag events without moving the window.
export function startWindowDrag(event: ReactPointerEvent) {
  if (event.button !== 0 || event.ctrlKey || !event.isPrimary) return
  const region = windowDragRegion(event.target)
  if (!region) return

  const { pointerId, screenX, screenY } = event
  const startX = window.screenX
  const startY = window.screenY
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const stop = () => controller.abort()
  let dragging = false

  function move(pointer: PointerEvent) {
    if (pointer.pointerId !== pointerId) return
    const dx = pointer.screenX - screenX
    const dy = pointer.screenY - screenY
    if (!dragging && Math.hypot(dx, dy) < 3) return
    dragging = true
    window.moveTo(Math.round(startX + dx), Math.round(startY + dy))
  }

  region.setPointerCapture(pointerId)
  region.addEventListener('pointermove', move, options)
  region.addEventListener('pointerup', move, options)
  region.addEventListener('lostpointercapture', stop, options)
  window.addEventListener('blur', stop, options)
}
