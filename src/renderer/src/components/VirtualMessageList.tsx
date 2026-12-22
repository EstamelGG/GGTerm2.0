import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { isReducedMotion } from '../utils/motion'

export interface VirtualMessageListOverlayContext {
  scrollTop: number
  viewportHeight: number
  totalHeight: number
  offsets: number[]
  heights: number[]
  isAtBottom: boolean
  scrollToOffset: (offset: number) => void
  scrollToBottom: () => void
}

interface VirtualMessageListProps<T> {
  items: T[]
  itemKey: (item: T, index: number) => string
  renderItem: (item: T, index: number) => ReactNode
  renderOverlay?: (context: VirtualMessageListOverlayContext) => ReactNode
  resetKey?: string
  estimatedItemHeight?: number
  overscan?: number
  paddingTop?: number
  paddingBottom?: number
  className?: string
  contentClassName?: string
  pinToBottomSignal?: number
  followStreamingSignal?: string
}

const DISCLOSURE_TOP_MARGIN = 12
const DISCLOSURE_BOTTOM_MARGIN = 16

function findDisclosureTrigger(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const trigger = target.closest<HTMLElement>('[aria-expanded]')
  if (!trigger || trigger.getAttribute('aria-expanded') !== 'false') return null
  return trigger
}

function findDisclosureContent(trigger: HTMLElement): HTMLElement | null {
  const controlsId = trigger.getAttribute('aria-controls')
  if (controlsId) {
    const controlled = document.getElementById(controlsId)
    if (controlled instanceof HTMLElement) return controlled
  }
  const collapse = trigger.nextElementSibling
  if (!(collapse instanceof HTMLElement)) return null
  const inner = collapse.firstElementChild
  const content = inner?.firstElementChild
  return content instanceof HTMLElement ? content : null
}

/**
 * Lightweight dynamic-height virtualized list.
 * Only renders items within the viewport (plus overscan), keeping long chat threads fast.
 */
export function VirtualMessageList<T>({
  items,
  itemKey,
  renderItem,
  renderOverlay,
  resetKey = '',
  estimatedItemHeight = 96,
  overscan = 6,
  paddingTop = 16,
  paddingBottom = 24,
  className = '',
  contentClassName = '',
  pinToBottomSignal,
  followStreamingSignal
}: VirtualMessageListProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const heightsRef = useRef<Map<string, number>>(new Map())
  const observersRef = useRef<Map<Element, ResizeObserver>>(new Map())
  const stickBottomRef = useRef(true)
  const lastScrollTopRef = useRef(0)
  const touchStartYRef = useRef<number | null>(null)
  const appliedResetKeyRef = useRef(resetKey)
  const pendingThreadResetRef = useRef(false)
  const rafScrollRef = useRef<number | null>(null)
  const bottomAnimationRef = useRef<number | null>(null)
  const lastPinAtRef = useRef(0)
  const ignoreStickUntilRef = useRef(0)
  const prevPinSignalRef = useRef(pinToBottomSignal)
  const prevFollowStreamingRef = useRef(followStreamingSignal)
  const pendingFollowRef = useRef(false)
  const followRafRef = useRef<number | null>(null)
  const revealFrameRef = useRef<number | null>(null)
  const revealStateRef = useRef<{
    trigger: HTMLElement
    atBottom: boolean
    until: number
  } | null>(null)
  const initialBottomPinRef = useRef(true)
  const initialBottomPinTimerRef = useRef<number | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(640)
  const [, bumpTick] = useState(0)

  if (appliedResetKeyRef.current !== resetKey) {
    appliedResetKeyRef.current = resetKey
    heightsRef.current.clear()
    stickBottomRef.current = true
    pendingThreadResetRef.current = true
    initialBottomPinRef.current = true
  }

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight)
    })
    ro.observe(el)
    setViewportHeight(el.clientHeight)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      for (const ro of observersRef.current.values()) ro.disconnect()
      observersRef.current.clear()
      if (rafScrollRef.current !== null) cancelAnimationFrame(rafScrollRef.current)
      if (bottomAnimationRef.current !== null) {
        cancelAnimationFrame(bottomAnimationRef.current)
      }
      if (followRafRef.current !== null) cancelAnimationFrame(followRafRef.current)
      if (revealFrameRef.current !== null) cancelAnimationFrame(revealFrameRef.current)
      revealStateRef.current = null
      if (initialBottomPinTimerRef.current !== null) {
        window.clearTimeout(initialBottomPinTimerRef.current)
      }
    }
  }, [])

  const releaseInitialBottomPin = useCallback(() => {
    initialBottomPinRef.current = false
    if (initialBottomPinTimerRef.current !== null) {
      window.clearTimeout(initialBottomPinTimerRef.current)
      initialBottomPinTimerRef.current = null
    }
  }, [])

  const pauseAutoFollow = useCallback(() => {
    revealStateRef.current = null
    if (revealFrameRef.current !== null) {
      cancelAnimationFrame(revealFrameRef.current)
      revealFrameRef.current = null
    }
    stickBottomRef.current = false
    pendingFollowRef.current = false
    releaseInitialBottomPin()
    if (bottomAnimationRef.current !== null) {
      cancelAnimationFrame(bottomAnimationRef.current)
      bottomAnimationRef.current = null
    }
    if (followRafRef.current !== null) {
      cancelAnimationFrame(followRafRef.current)
      followRafRef.current = null
    }
  }, [releaseInitialBottomPin])

  const handleDisclosureInteraction = (event: { target: EventTarget | null }) => {
    if (findDisclosureTrigger(event.target) || (event.target instanceof Element && event.target.closest('summary'))) {
      pauseAutoFollow()
    }
  }

  const cancelDisclosureReveal = useCallback(() => {
    revealStateRef.current = null
    if (revealFrameRef.current !== null) {
      cancelAnimationFrame(revealFrameRef.current)
      revealFrameRef.current = null
    }
  }, [])

  const computeDisclosureScrollTarget = (
    el: HTMLDivElement,
    trigger: HTMLElement,
    atBottom: boolean
  ): number | null => {
    const content = findDisclosureContent(trigger)
    if (!content || !el.contains(trigger) || !el.contains(content)) return null
    const scrollerRect = el.getBoundingClientRect()
    const triggerRect = trigger.getBoundingClientRect()
    const contentRect = content.getBoundingClientRect()
    const contentHeight = Math.max(contentRect.height, content.scrollHeight)
    if (contentHeight <= 0) return null
    const viewportTop = scrollerRect.top + DISCLOSURE_TOP_MARGIN
    const viewportBottom = scrollerRect.bottom - DISCLOSURE_BOTTOM_MARGIN
    const viewportHeight = viewportBottom - viewportTop
    if (viewportHeight <= 0) return null
    const contentBottom = contentRect.top + contentHeight
    const blockHeight = contentBottom - triggerRect.top
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    if (atBottom && blockHeight <= viewportHeight) {
      return maxScroll
    }
    if (blockHeight <= viewportHeight) {
      let delta = 0
      if (contentBottom > viewportBottom) {
        delta = contentBottom - viewportBottom
      }
      const maxDeltaKeepingHeading = Math.max(0, triggerRect.top - viewportTop)
      delta = Math.min(delta, maxDeltaKeepingHeading)
      if (Math.abs(delta) < 1) return el.scrollTop
      return el.scrollTop + delta
    }
    return el.scrollTop + (triggerRect.top - viewportTop)
  }

  const scheduleRevealAfterExpand = (trigger: HTMLElement, atBottom: boolean) => {
    cancelDisclosureReveal()
    const state = {
      trigger,
      atBottom,
      until: performance.now() + 420
    }
    revealStateRef.current = state
    const tick = () => {
      if (revealStateRef.current !== state) {
        revealFrameRef.current = null
        return
      }
      const el = containerRef.current
      if (!el || !trigger.isConnected || trigger.getAttribute('aria-expanded') !== 'true') {
        revealStateRef.current = null
        revealFrameRef.current = null
        return
      }
      const target = computeDisclosureScrollTarget(el, trigger, state.atBottom)
      if (target !== null) {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
        const clamped = Math.max(0, Math.min(maxScroll, target))
        if (Math.abs(clamped - el.scrollTop) >= 0.5) {
          ignoreStickUntilRef.current = performance.now() + 500
          el.scrollTop = clamped
        }
      }
      if (performance.now() >= state.until) {
        revealStateRef.current = null
        revealFrameRef.current = null
        return
      }
      revealFrameRef.current = requestAnimationFrame(tick)
    }
    revealFrameRef.current = requestAnimationFrame(tick)
  }

  const handleDisclosureClick = (event: { target: EventTarget | null }) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const summary = target.closest('summary')
    if (summary) {
      pauseAutoFollow()
      return
    }
    const trigger = target.closest<HTMLElement>('[aria-expanded]')
    if (!trigger) return
    const el = containerRef.current
    const atBottom = el
      ? el.scrollHeight - el.scrollTop - el.clientHeight <= 24
      : false
    pauseAutoFollow()
    if (trigger.getAttribute('aria-expanded') === 'false') {
      scheduleRevealAfterExpand(trigger, atBottom)
    }
  }

  const scheduleInitialBottomPinRelease = useCallback(() => {
    if (!initialBottomPinRef.current) return
    if (initialBottomPinTimerRef.current !== null) {
      window.clearTimeout(initialBottomPinTimerRef.current)
    }
    initialBottomPinTimerRef.current = window.setTimeout(() => {
      initialBottomPinTimerRef.current = null
      initialBottomPinRef.current = false
    }, 180)
  }, [])

  const animateToBottom = useCallback((duration = 320) => {
    const el = containerRef.current
    if (!el) return
    if (bottomAnimationRef.current !== null) {
      cancelAnimationFrame(bottomAnimationRef.current)
      bottomAnimationRef.current = null
    }
    stickBottomRef.current = true
    const jumpToBottom = () => {
      const node = containerRef.current
      if (!node) return
      node.scrollTop = node.scrollHeight
      lastScrollTopRef.current = node.scrollTop
      setScrollTop(node.scrollTop)
    }
    if (isReducedMotion()) {
      jumpToBottom()
      return
    }
    const startTop = el.scrollTop
    const initialTarget = Math.max(0, el.scrollHeight - el.clientHeight)
    if (initialTarget - startTop <= 1) {
      jumpToBottom()
      return
    }
    const startTime = performance.now()
    const step = (now: number) => {
      const node = containerRef.current
      if (!node || !stickBottomRef.current) {
        bottomAnimationRef.current = null
        return
      }
      const progress = Math.min(1, (now - startTime) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      const target = Math.max(0, node.scrollHeight - node.clientHeight)
      const nextTop = startTop + (target - startTop) * eased
      node.scrollTop = nextTop
      lastScrollTopRef.current = node.scrollTop
      setScrollTop(node.scrollTop)
      if (progress < 1) {
        bottomAnimationRef.current = requestAnimationFrame(step)
      } else {
        bottomAnimationRef.current = null
        if (stickBottomRef.current) jumpToBottom()
      }
    }
    bottomAnimationRef.current = requestAnimationFrame(step)
  }, [])

  const scrollToOffset = useCallback((targetTop: number) => {
    const el = containerRef.current
    if (!el) return
    releaseInitialBottomPin()
    if (bottomAnimationRef.current !== null) {
      cancelAnimationFrame(bottomAnimationRef.current)
      bottomAnimationRef.current = null
    }
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const nextTop = Math.max(0, Math.min(targetTop, maxScroll))
    stickBottomRef.current = maxScroll - nextTop <= 24
    if (isReducedMotion()) {
      el.scrollTop = nextTop
      lastScrollTopRef.current = nextTop
      setScrollTop(nextTop)
      return
    }
    ignoreStickUntilRef.current = performance.now() + 600
    el.scrollTo({ top: nextTop, behavior: 'smooth' })
  }, [releaseInitialBottomPin])

  const prevLengthRef = useRef(items.length)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    if (pendingThreadResetRef.current) {
      pendingThreadResetRef.current = false
      if (bottomAnimationRef.current !== null) {
        cancelAnimationFrame(bottomAnimationRef.current)
        bottomAnimationRef.current = null
      }
      prevLengthRef.current = items.length
      stickBottomRef.current = true
      initialBottomPinRef.current = true
      el.scrollTop = el.scrollHeight
      lastScrollTopRef.current = el.scrollTop
      setScrollTop(el.scrollTop)
      return
    }
    if (items.length > prevLengthRef.current && stickBottomRef.current) {
      if (bottomAnimationRef.current === null) {
        if (performance.now() - lastPinAtRef.current < 800) {
          animateToBottom(300)
        } else {
          requestAnimationFrame(() => {
            const node = containerRef.current
            if (!node || !stickBottomRef.current || bottomAnimationRef.current !== null) return
            node.scrollTop = node.scrollHeight
            lastScrollTopRef.current = node.scrollTop
            setScrollTop(node.scrollTop)
          })
        }
      }
    }
    prevLengthRef.current = items.length
  }, [animateToBottom, resetKey, items.length])

  useLayoutEffect(() => {
    if (
      pinToBottomSignal === undefined ||
      pinToBottomSignal === prevPinSignalRef.current
    ) {
      return
    }
    prevPinSignalRef.current = pinToBottomSignal
    ignoreStickUntilRef.current = 0
    revealStateRef.current = null
    if (revealFrameRef.current !== null) {
      cancelAnimationFrame(revealFrameRef.current)
      revealFrameRef.current = null
    }
    lastPinAtRef.current = performance.now()
    stickBottomRef.current = true
    animateToBottom(340)
  }, [animateToBottom, pinToBottomSignal])

  useLayoutEffect(() => {
    if (
      followStreamingSignal === undefined ||
      followStreamingSignal === prevFollowStreamingRef.current
    ) {
      return
    }
    prevFollowStreamingRef.current = followStreamingSignal
    if (!followStreamingSignal || !stickBottomRef.current || bottomAnimationRef.current !== null) {
      return
    }
    pendingFollowRef.current = true
    const el = containerRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
      lastScrollTopRef.current = el.scrollTop
      setScrollTop(el.scrollTop)
    }
    if (followRafRef.current !== null) cancelAnimationFrame(followRafRef.current)
    followRafRef.current = requestAnimationFrame(() => {
      followRafRef.current = null
      if (!stickBottomRef.current) {
        pendingFollowRef.current = false
        return
      }
      const node = containerRef.current
      if (node) {
        node.scrollTop = node.scrollHeight
        lastScrollTopRef.current = node.scrollTop
        setScrollTop(node.scrollTop)
      }
      pendingFollowRef.current = false
    })
  }, [followStreamingSignal])

  // Layout measurements may arrive after streaming text was appended or after
  // entering a thread with virtualized heights. Follow those measurements while
  // streaming or first settling at the bottom, then stop so later resizes do
  // not pull a reader back down.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (
      !el ||
      !stickBottomRef.current ||
      bottomAnimationRef.current !== null ||
      (!pendingFollowRef.current && !initialBottomPinRef.current)
    ) {
      return
    }
    el.scrollTop = el.scrollHeight
    const nextTop = el.scrollTop
    lastScrollTopRef.current = nextTop
    setScrollTop((prev) => (Math.abs(prev - nextTop) > 0.5 ? nextTop : prev))
  })

  // Re-measure only visible items; keep cached heights for off-screen items.
  const measureRef = useCallback((key: string, node: HTMLDivElement | null) => {
    if (!node) return
    if (observersRef.current.has(node)) return
    const updateHeight = () => {
      const h = node.getBoundingClientRect().height
      if (h <= 0) return
      const prev = heightsRef.current.get(key)
      if (prev === undefined || Math.abs(prev - h) > 0.5) {
        heightsRef.current.set(key, h)
        scheduleInitialBottomPinRelease()
        bumpTick((t) => (t + 1) % 1000000)
      }
    }
    updateHeight()
    const ro = new ResizeObserver(updateHeight)
    ro.observe(node)
    observersRef.current.set(node, ro)
  }, [scheduleInitialBottomPinRelease])

  // Cleanup observers for unmounted nodes after each render.
  useEffect(() => {
    const live = new Set<Element>()
    containerRef.current
      ?.querySelectorAll('[data-virtual-item="true"]')
      .forEach((n) => live.add(n))
    for (const [node, ro] of observersRef.current.entries()) {
      if (!live.has(node)) {
        ro.disconnect()
        observersRef.current.delete(node)
      }
    }
  })

  const offsets: number[] = []
  const heights: number[] = []
  let cursor = paddingTop
  for (let i = 0; i < items.length; i++) {
    const key = itemKey(items[i]!, i)
    const h = heightsRef.current.get(key) ?? estimatedItemHeight
    offsets.push(cursor)
    heights.push(h)
    cursor += h
  }
  const totalHeight = cursor + paddingBottom

  // Determine visible window.
  const bufferPx = 500
  let start = 0
  let end = items.length
  if (items.length > 40) {
    const minTop = scrollTop - bufferPx
    const maxBottom = scrollTop + viewportHeight + bufferPx
    start = 0
    for (let i = 0; i < items.length; i++) {
      if (offsets[i]! + heights[i]! >= minTop) {
        start = Math.max(0, i - 2)
        break
      }
    }
    end = items.length
    for (let i = start; i < items.length; i++) {
      if (offsets[i]! > maxBottom) {
        end = Math.min(items.length, i + overscan)
        break
      }
    }
  }

  const handleScroll = () => {
    const el = containerRef.current
    if (!el) return
    const nextTop = el.scrollTop
    const distanceFromBottom = el.scrollHeight - nextTop - el.clientHeight
    if (bottomAnimationRef.current !== null) {
      if (distanceFromBottom <= 24) {
        stickBottomRef.current = true
      }
    } else if (performance.now() >= ignoreStickUntilRef.current) {
      if (nextTop < lastScrollTopRef.current - 1) {
        stickBottomRef.current = false
        releaseInitialBottomPin()
      } else if (distanceFromBottom <= 24) {
        stickBottomRef.current = true
      }
    }
    lastScrollTopRef.current = nextTop
    if (rafScrollRef.current !== null) return
    rafScrollRef.current = requestAnimationFrame(() => {
      rafScrollRef.current = null
      const node = containerRef.current
      if (node) setScrollTop(node.scrollTop)
    })
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={containerRef}
        style={{ overflowAnchor: 'none' }}
        onScroll={handleScroll}
        onPointerDown={handleDisclosureInteraction}
        onClick={handleDisclosureClick}
        onWheel={(event) => {
          cancelDisclosureReveal()
          if (event.deltaY < 0) {
            stickBottomRef.current = false
            releaseInitialBottomPin()
          }
        }}
        onTouchStart={(event) => {
          touchStartYRef.current = event.touches[0]?.clientY ?? null
        }}
        onTouchMove={(event) => {
          cancelDisclosureReveal()
          const startY = touchStartYRef.current
          const currentY = event.touches[0]?.clientY
          if (startY !== null && currentY !== undefined && currentY > startY + 2) {
            stickBottomRef.current = false
            releaseInitialBottomPin()
          }
        }}
        onTouchEnd={() => {
          touchStartYRef.current = null
        }}
        className={`h-full overflow-y-auto ${className}`}
      >
        <div
          className={`relative mx-auto ${contentClassName}`}
          style={{ height: `${totalHeight}px` }}
        >
          {items.slice(start, end).map((item, relIdx) => {
            const idx = start + relIdx
            const key = itemKey(item, idx)
            return (
              <div
                key={key}
                data-virtual-item="true"
                ref={(node) => measureRef(key, node)}
                style={{
                  position: 'absolute',
                  top: offsets[idx],
                  left: 0,
                  right: 0
                }}
              >
                {renderItem(item, idx)}
              </div>
            )
          })}
        </div>
      </div>
      {renderOverlay?.({
        scrollTop,
        viewportHeight,
        totalHeight,
        offsets,
        heights,
        isAtBottom: stickBottomRef.current,
        scrollToOffset,
        scrollToBottom: () => animateToBottom(320)
      })}
    </div>
  )
}
