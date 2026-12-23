export const SCROLL_FOLLOW_THRESHOLD_PX = 24
export const SCROLL_BOTTOM_EPSILON_PX = 8
export const SCROLL_DETACH_THRESHOLD_PX = 32
export const SCROLL_INTENT_TTL_MS = 350

export type ScrollDirection = 'up' | 'down'
export type ProgrammaticScrollKind = 'follow' | 'jump' | 'reveal' | 'anchor' | 'reset'

export interface ProgrammaticScrollMarker {
  kind: ProgrammaticScrollKind
  token: number
  until: number
}

export interface VerticalScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface VirtualScrollAnchor {
  key: string
  offsetInViewport: number
}

export function distanceFromBottom(metrics: VerticalScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function isNearBottom(
  metrics: VerticalScrollMetrics,
  threshold = SCROLL_FOLLOW_THRESHOLD_PX
): boolean {
  return distanceFromBottom(metrics) <= threshold
}

export function isAtScrollBottom(metrics: VerticalScrollMetrics): boolean {
  return distanceFromBottom(metrics) <= SCROLL_BOTTOM_EPSILON_PX
}

export function hasVerticalOverflow(metrics: VerticalScrollMetrics): boolean {
  return metrics.scrollHeight > metrics.clientHeight + 1
}

export function canScrollVertically(
  metrics: VerticalScrollMetrics,
  direction: ScrollDirection,
  epsilon = 1
): boolean {
  if (!hasVerticalOverflow(metrics)) return false
  if (direction === 'up') return metrics.scrollTop > epsilon
  return metrics.scrollTop + metrics.clientHeight < metrics.scrollHeight - epsilon
}

export function normalizeWheelDirection(event: {
  deltaX: number
  deltaY: number
  ctrlKey?: boolean
}): ScrollDirection | null {
  if (event.ctrlKey) return null
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return null
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return null
  return event.deltaY < 0 ? 'up' : 'down'
}

export function scrollKeyDirection(key: string): ScrollDirection | null {
  if (key === 'ArrowUp' || key === 'PageUp' || key === 'Home') return 'up'
  if (key === 'ArrowDown' || key === 'PageDown' || key === 'End') return 'down'
  return null
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  )
}

/**
 * Finds an inner vertically scrollable element that can still consume the
 * gesture. Native scroll chaining should only reach the outer list once the
 * inner scroller reaches its boundary.
 */
export function findNestedVerticalScroller(
  target: EventTarget | null,
  boundary: HTMLElement,
  direction: ScrollDirection
): HTMLElement | null {
  let node: Element | null = target instanceof Element ? target : null
  while (node && node !== boundary) {
    if (node instanceof HTMLElement) {
      const overflowY = getComputedStyle(node).overflowY
      const scrollable =
        overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
      if (scrollable && canScrollVertically(node, direction)) return node
    }
    node = node.parentElement
  }
  return null
}

export function isScrollbarPointer(
  event: { pointerType: string; clientX: number; target: EventTarget | null },
  element: HTMLElement
): boolean {
  if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return false
  const rect = element.getBoundingClientRect()
  const gutter = element.offsetWidth - element.clientWidth
  if (gutter > 1) {
    return event.clientX >= rect.left + element.clientWidth - 1
  }
  return event.target === element && event.clientX >= rect.right - 16
}

export function getActiveProgrammaticScrollMarker<T extends { until: number }>(
  marker: T | null,
  now = performance.now()
): T | null {
  if (!marker) return null
  return now <= marker.until ? marker : null
}

export function clearProgrammaticScrollMarker<T extends { kind: ProgrammaticScrollKind }>(
  marker: T | null,
  kind?: ProgrammaticScrollKind
): T | null {
  if (!marker) return null
  if (kind && marker.kind !== kind) return marker
  return null
}

/**
 * App-level follow-tail state transition. Programmatic scrolls must be filtered
 * out before calling this function.
 */
export function resolveFollowTailState(params: {
  following: boolean
  previousScrollTop: number
  current: VerticalScrollMetrics
  recentIntent: ScrollDirection | null
}): boolean {
  const { following, previousScrollTop, current, recentIntent } = params
  if (!hasVerticalOverflow(current)) return true
  const atBottom = isAtScrollBottom(current)
  const movingUp = current.scrollTop < previousScrollTop - 1
  const movingDown = current.scrollTop > previousScrollTop + 1

  if (following) {
    if (movingUp && !atBottom) {
      if (
        recentIntent === 'up' ||
        distanceFromBottom(current) > SCROLL_DETACH_THRESHOLD_PX
      ) {
        return false
      }
    }
    return true
  }

  if (!atBottom || recentIntent === 'up') return false
  return movingDown || recentIntent === 'down'
}

export function resolveFollowTailAfterIntent(
  following: boolean,
  metrics: VerticalScrollMetrics,
  direction: ScrollDirection
): boolean {
  if (!hasVerticalOverflow(metrics)) return true
  if (direction === 'up') return false
  if (!following && isAtScrollBottom(metrics)) return true
  return following
}

export function captureVirtualScrollAnchor(
  scrollTop: number,
  offsets: readonly number[],
  heights: readonly number[],
  keys: readonly string[]
): VirtualScrollAnchor | null {
  if (keys.length === 0) return null
  let low = 0
  let high = keys.length - 1
  let found = -1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const bottom = offsets[mid]! + heights[mid]!
    if (bottom > scrollTop + 1) {
      found = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  if (found < 0) return null
  const key = keys[found]
  if (!key) return null
  return {
    key,
    offsetInViewport: offsets[found]! - scrollTop
  }
}

export function resolveVirtualAnchorScrollTop(
  anchor: VirtualScrollAnchor,
  offsets: readonly number[],
  keys: readonly string[]
): number | null {
  const index = keys.indexOf(anchor.key)
  if (index < 0) return null
  return offsets[index]! - anchor.offsetInViewport
}

export function resolveBottomFollow(
  previousFollow: boolean,
  previousScrollTop: number,
  metrics: VerticalScrollMetrics,
  threshold = SCROLL_FOLLOW_THRESHOLD_PX
): boolean {
  if (isNearBottom(metrics, threshold)) return true
  if (metrics.scrollTop < previousScrollTop - 1) return false
  return previousFollow
}
