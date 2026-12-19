export function windowDragRegion(target: EventTarget) {
  if (!(target instanceof Element)) return null
  if (target.closest('.app-no-drag, button, [role="dialog"], [role="tab"]')) return null
  return target.closest<HTMLElement>('.app-drag-region')
}
