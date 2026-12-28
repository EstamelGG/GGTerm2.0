import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { isReducedMotion } from '../utils/motion'
import {
  captureVirtualScrollAnchor,
  hasVerticalOverflow,
  isAtScrollBottom,
  isEditableEventTarget,
  isNearBottom,
  resolveVirtualAnchorScrollTop,
  scrollKeyDirection,
  type VirtualScrollAnchor
} from '../utils/scroll-follow'
import {
  JUMP_SCROLL_MARKER_MS,
  useFollowTailScroll
} from '../hooks/useFollowTailScroll'

export interface VirtualMessageListOverlayContext {
  scrollTop: number
  viewportHeight: number
  totalHeight: number
  offsets: number[]
  heights: number[]
  isAtBottom: boolean
  isFollowing: boolean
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
const PROGRAMMATIC_REVEAL_MS = 700
const PROGRAMMATIC_ANCHOR_MS = 220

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
 * Lightweight dynamic-height virtualized list with native-first scrolling and
 * an explicit follow-tail state machine. Only renders visible items plus overscan.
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

  const appliedResetKeyRef = useRef(resetKey)
  const pendingThreadResetRef = useRef(false)
  const rafScrollRef = useRef<number | null>(null)
  const prevPinSignalRef = useRef(pinToBottomSignal)
  const prevFollowStreamingRef = useRef(followStreamingSignal)
  const prevLengthRef = useRef(items.length)

  const revealFrameRef = useRef<number | null>(null)
  const revealStateRef = useRef<{
    trigger: HTMLElement
    atBottom: boolean
    until: number
  } | null>(null)

  const layoutRef = useRef<{
    offsets: number[]
    heights: number[]
    keys: string[]
    totalHeight: number
    viewportHeight: number
  }>({
    offsets: [],
    heights: [],
    keys: [],
    totalHeight: 0,
    viewportHeight: 0
  })
  const anchorRef = useRef<VirtualScrollAnchor | null>(null)
  const prevLayoutRef = useRef<{
    totalHeight: number
    viewportHeight: number
    itemCount: number
  } | null>(null)

  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(640)
  const [, bumpTick] = useState(0)

  if (appliedResetKeyRef.current !== resetKey) {
    appliedResetKeyRef.current = resetKey
    heightsRef.current.clear()
    pendingThreadResetRef.current = true
    anchorRef.current = null
  }

  const captureCurrentAnchor = useCallback((element?: HTMLElement | null) => {
    const node = element ?? containerRef.current
    if (!node) return
    const layout = layoutRef.current
    anchorRef.current = captureVirtualScrollAnchor(
      node.scrollTop,
      layout.offsets,
      layout.heights,
      layout.keys
    )
  }, [])

  const cancelDisclosureReveal = useCallback(() => {
    revealStateRef.current = null
    if (revealFrameRef.current !== null) {
      cancelAnimationFrame(revealFrameRef.current)
      revealFrameRef.current = null
    }
  }, [])

  const scheduleScrollTopSync = useCallback(() => {
    if (rafScrollRef.current !== null) return
    rafScrollRef.current = requestAnimationFrame(() => {
      rafScrollRef.current = null
      const node = containerRef.current
      if (node) setScrollTop(node.scrollTop)
    })
  }, [])

  const syncScrollTopNow = useCallback((element: HTMLDivElement) => {
    setScrollTop(element.scrollTop)
  }, [])

  const {
    followTail,
    atBottom,
    followTailRef,
    setFollowTail,
    syncAtBottomState,
    markProgrammatic,
    getActiveProgrammatic,
    clearProgrammatic,
    scrollToBottom,
    pauseAutoFollow,
    handleScroll,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleKeyDirection,
    handleScrollbarPointerDown,
    resetInteractionState
  } = useFollowTailScroll<HTMLDivElement>({
    containerRef,
    cancelOnInteract: cancelDisclosureReveal,
    onFollowChange: (following) => {
      if (following) anchorRef.current = null
    },
    onPause: (element) => captureCurrentAnchor(element),
    onPausedScroll: (element) => captureCurrentAnchor(element),
    onScrollTopChange: scheduleScrollTopSync
  })

  const scrollToOffset = useCallback(
    (targetTop: number) => {
      const element = containerRef.current
      if (!element) return
      cancelDisclosureReveal()
      const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
      const nextTop = Math.max(0, Math.min(targetTop, maxScroll))
      const targetFollows = isAtScrollBottom({
        scrollTop: nextTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight
      })
      setFollowTail(targetFollows)
      anchorRef.current = null
      const smooth = !isReducedMotion()
      markProgrammatic(
        smooth ? 'jump' : 'anchor',
        smooth ? JUMP_SCROLL_MARKER_MS : PROGRAMMATIC_ANCHOR_MS
      )
      if (smooth) {
        element.scrollTo({ top: nextTop, behavior: 'smooth' })
        return
      }
      element.scrollTop = nextTop
      syncAtBottomState(element)
      syncScrollTopNow(element)
    },
    [
      cancelDisclosureReveal,
      markProgrammatic,
      setFollowTail,
      syncAtBottomState,
      syncScrollTopNow
    ]
  )

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      setViewportHeight(element.clientHeight)
    })
    observer.observe(element)
    setViewportHeight(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableEventTarget(event.target)) return
      const direction = scrollKeyDirection(event.key)
      if (!direction) return
      const element = containerRef.current
      if (!element) return
      const target = event.target
      if (
        target instanceof Node &&
        target !== document.body &&
        !element.contains(target)
      ) {
        return
      }
      handleKeyDirection(direction, target, element)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDirection])

  useEffect(() => {
    return () => {
      for (const observer of observersRef.current.values()) observer.disconnect()
      observersRef.current.clear()
      if (rafScrollRef.current !== null) cancelAnimationFrame(rafScrollRef.current)
      if (revealFrameRef.current !== null) cancelAnimationFrame(revealFrameRef.current)
      revealStateRef.current = null
    }
  }, [])

  const handleDisclosureInteraction = (event: { target: EventTarget | null }) => {
    if (
      findDisclosureTrigger(event.target) ||
      (event.target instanceof Element && event.target.closest('summary'))
    ) {
      pauseAutoFollow()
    }
  }

  const computeDisclosureScrollTarget = (
    element: HTMLDivElement,
    trigger: HTMLElement,
    atBottomBeforeExpand: boolean
  ): number | null => {
    const content = findDisclosureContent(trigger)
    if (!content || !element.contains(trigger) || !element.contains(content)) return null
    const scrollerRect = element.getBoundingClientRect()
    const triggerRect = trigger.getBoundingClientRect()
    const contentRect = content.getBoundingClientRect()
    const contentHeight = Math.max(contentRect.height, content.scrollHeight)
    if (contentHeight <= 0) return null
    const viewportTop = scrollerRect.top + DISCLOSURE_TOP_MARGIN
    const viewportBottom = scrollerRect.bottom - DISCLOSURE_BOTTOM_MARGIN
    const disclosureViewportHeight = viewportBottom - viewportTop
    if (disclosureViewportHeight <= 0) return null
    const contentBottom = contentRect.top + contentHeight
    const blockHeight = contentBottom - triggerRect.top
    const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
    if (atBottomBeforeExpand && blockHeight <= disclosureViewportHeight) {
      return maxScroll
    }
    if (blockHeight <= disclosureViewportHeight) {
      let delta = 0
      if (contentBottom > viewportBottom) {
        delta = contentBottom - viewportBottom
      }
      const maxDeltaKeepingHeading = Math.max(0, triggerRect.top - viewportTop)
      delta = Math.min(delta, maxDeltaKeepingHeading)
      if (Math.abs(delta) < 1) return element.scrollTop
      return element.scrollTop + delta
    }
    return element.scrollTop + (triggerRect.top - viewportTop)
  }

  const scheduleRevealAfterExpand = (trigger: HTMLElement, atBottomBeforeExpand: boolean) => {
    cancelDisclosureReveal()
    markProgrammatic('reveal', PROGRAMMATIC_REVEAL_MS)
    const state = {
      trigger,
      atBottom: atBottomBeforeExpand,
      until: performance.now() + 420
    }
    revealStateRef.current = state
    const tick = () => {
      if (revealStateRef.current !== state) {
        revealFrameRef.current = null
        return
      }
      const element = containerRef.current
      if (
        !element ||
        !trigger.isConnected ||
        trigger.getAttribute('aria-expanded') !== 'true'
      ) {
        revealStateRef.current = null
        revealFrameRef.current = null
        clearProgrammatic('reveal')
        return
      }
      const target = computeDisclosureScrollTarget(element, trigger, state.atBottom)
      if (target !== null) {
        const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
        const clamped = Math.max(0, Math.min(maxScroll, target))
        if (Math.abs(clamped - element.scrollTop) >= 0.5) {
          element.scrollTop = clamped
          syncAtBottomState(element)
          syncScrollTopNow(element)
        }
      }
      if (performance.now() >= state.until) {
        revealStateRef.current = null
        revealFrameRef.current = null
        clearProgrammatic('reveal')
        captureCurrentAnchor(element)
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
    const element = containerRef.current
    const atBottomBeforeExpand = element ? isNearBottom(element) : false
    pauseAutoFollow()
    if (trigger.getAttribute('aria-expanded') === 'false') {
      scheduleRevealAfterExpand(trigger, atBottomBeforeExpand)
    }
  }

  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    if (pendingThreadResetRef.current) {
      pendingThreadResetRef.current = false
      prevLengthRef.current = items.length
      resetInteractionState()
      setFollowTail(true)
      anchorRef.current = null
      scrollToBottom('instant')
      syncScrollTopNow(element)
      return
    }
    if (items.length > prevLengthRef.current && followTailRef.current) {
      scrollToBottom('instant')
    }
    prevLengthRef.current = items.length
  }, [
    items.length,
    resetKey,
    resetInteractionState,
    scrollToBottom,
    setFollowTail,
    syncScrollTopNow
  ])

  useLayoutEffect(() => {
    if (
      pinToBottomSignal === undefined ||
      pinToBottomSignal === prevPinSignalRef.current
    ) {
      return
    }
    prevPinSignalRef.current = pinToBottomSignal
    scrollToBottom('instant')
  }, [pinToBottomSignal, scrollToBottom])

  useLayoutEffect(() => {
    if (
      followStreamingSignal === undefined ||
      followStreamingSignal === prevFollowStreamingRef.current
    ) {
      return
    }
    prevFollowStreamingRef.current = followStreamingSignal
    if (!followStreamingSignal || !followTailRef.current) return
    scrollToBottom('instant')
  }, [followStreamingSignal, scrollToBottom])

  const measureRef = useCallback((key: string, node: HTMLDivElement | null) => {
    if (!node) return
    if (observersRef.current.has(node)) return
    const updateHeight = (resized: boolean) => {
      const height = node.getBoundingClientRect().height
      if (height <= 0) return
      const previous = heightsRef.current.get(key)
      if (previous === undefined || Math.abs(previous - height) > 0.5) {
        heightsRef.current.set(key, height)
        // The rendered rows are in flow, so scrollHeight already includes the
        // new line. Follow it before paint, without waiting for the cache render.
        if (resized && followTailRef.current && layoutRef.current.keys.at(-1) === key) {
          scrollToBottom('instant')
        }
        bumpTick((tick) => (tick + 1) % 1000000)
      }
    }
    updateHeight(false)
    const observer = new ResizeObserver(() => updateHeight(true))
    observer.observe(node)
    observersRef.current.set(node, observer)
  }, [followTailRef, scrollToBottom])

  useEffect(() => {
    const live = new Set<Element>()
    containerRef.current
      ?.querySelectorAll('[data-virtual-item="true"]')
      .forEach((node) => live.add(node))
    for (const [node, observer] of observersRef.current.entries()) {
      if (!live.has(node)) {
        observer.disconnect()
        observersRef.current.delete(node)
      }
    }
  })

  const keys = items.map((item, index) => itemKey(item, index))
  const offsets: number[] = []
  const heights: number[] = []
  let cursor = paddingTop
  for (let index = 0; index < items.length; index += 1) {
    const height = heightsRef.current.get(keys[index]!) ?? estimatedItemHeight
    offsets.push(cursor)
    heights.push(height)
    cursor += height
  }
  const totalHeight = cursor + paddingBottom

  const bufferPx = 500
  let start = 0
  let end = items.length
  if (items.length > 40) {
    const minTop = scrollTop - bufferPx
    const maxBottom = scrollTop + viewportHeight + bufferPx
    start = 0
    for (let index = 0; index < items.length; index += 1) {
      if (offsets[index]! + heights[index]! >= minTop) {
        start = Math.max(0, index - 2)
        break
      }
    }
    end = items.length
    for (let index = start; index < items.length; index += 1) {
      if (offsets[index]! > maxBottom) {
        end = Math.min(items.length, index + overscan)
        break
      }
    }
  }

  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    layoutRef.current = { offsets, heights, keys, totalHeight, viewportHeight }
    const previousLayout = prevLayoutRef.current
    const layoutChanged =
      !previousLayout ||
      previousLayout.totalHeight !== totalHeight ||
      previousLayout.viewportHeight !== viewportHeight ||
      previousLayout.itemCount !== items.length
    prevLayoutRef.current = {
      totalHeight,
      viewportHeight,
      itemCount: items.length
    }

    if (followTailRef.current) {
      if (layoutChanged) scrollToBottom('instant')
      anchorRef.current = null
      return
    }

    if (!hasVerticalOverflow(element)) {
      setFollowTail(true)
      anchorRef.current = null
      return
    }

    syncAtBottomState(element)
    const activeProgrammatic = getActiveProgrammatic()
    if (
      activeProgrammatic?.kind === 'reveal' ||
      activeProgrammatic?.kind === 'jump'
    ) {
      return
    }
    const anchor = anchorRef.current
    if (!anchor) return
    const resolved = resolveVirtualAnchorScrollTop(anchor, offsets, keys)
    if (resolved === null) {
      captureCurrentAnchor(element)
      return
    }
    const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
    const clamped = Math.max(0, Math.min(resolved, maxScroll))
    if (Math.abs(clamped - element.scrollTop) < 0.5) return
    markProgrammatic('anchor', PROGRAMMATIC_ANCHOR_MS)
    element.scrollTop = clamped
    syncAtBottomState(element)
    syncScrollTopNow(element)
  })

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={containerRef}
        style={{ overflowAnchor: 'none' }}
        onScroll={handleScroll}
        onPointerDown={(event) => {
          handleDisclosureInteraction(event)
          handleScrollbarPointerDown(event)
        }}
        onClick={handleDisclosureClick}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className={`h-full overflow-y-auto ${className}`}
      >
        <div
          className={`relative mx-auto ${contentClassName}`}
          style={{
            paddingTop: offsets[start] ?? paddingTop,
            paddingBottom: totalHeight - (offsets[end] ?? cursor)
          }}
        >
          {items.slice(start, end).map((item, relativeIndex) => {
            const index = start + relativeIndex
            const key = keys[index]!
            return (
              <div
                key={key}
                data-virtual-item="true"
                ref={(node) => measureRef(key, node)}
                className="flow-root relative"
              >
                {renderItem(item, index)}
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
        isAtBottom: atBottom,
        isFollowing: followTail,
        scrollToOffset,
        scrollToBottom: () =>
          scrollToBottom(isReducedMotion() ? 'instant' : 'smooth')
      })}
    </div>
  )
}
