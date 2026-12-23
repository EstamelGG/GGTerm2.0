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
  SCROLL_INTENT_TTL_MS,
  captureVirtualScrollAnchor,
  clearProgrammaticScrollMarker,
  findNestedVerticalScroller,
  getActiveProgrammaticScrollMarker,
  hasVerticalOverflow,
  isAtScrollBottom,
  isEditableEventTarget,
  isNearBottom,
  isScrollbarPointer,
  normalizeWheelDirection,
  resolveFollowTailAfterIntent,
  resolveFollowTailState,
  resolveVirtualAnchorScrollTop,
  scrollKeyDirection,
  type ProgrammaticScrollKind,
  type ScrollDirection,
  type VirtualScrollAnchor
} from '../utils/scroll-follow'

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
const PROGRAMMATIC_FOLLOW_MS = 180
const PROGRAMMATIC_JUMP_MS = 1500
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

  const followTailRef = useRef(true)
  const [followTail, setFollowTailState] = useState(true)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottomState] = useState(true)
  const lastScrollTopRef = useRef(0)
  const touchLastYRef = useRef<number | null>(null)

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
    token: number
  } | null>(null)

  const programmaticScrollRef = useRef<{
    kind: ProgrammaticScrollKind
    token: number
    until: number
  } | null>(null)
  const programmaticTokenRef = useRef(0)
  const recentIntentRef = useRef<{ direction: ScrollDirection; at: number } | null>(null)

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
    programmaticScrollRef.current = null
    recentIntentRef.current = null
  }

  const setFollowTail = useCallback((next: boolean) => {
    if (followTailRef.current === next) return
    followTailRef.current = next
    setFollowTailState(next)
    if (next) anchorRef.current = null
  }, [])

  const syncAtBottomState = useCallback((element: HTMLElement) => {
    const next = !hasVerticalOverflow(element) || isAtScrollBottom(element)
    if (atBottomRef.current === next) return
    atBottomRef.current = next
    setAtBottomState(next)
  }, [])

  const markProgrammatic = useCallback(
    (kind: ProgrammaticScrollKind, durationMs: number): number => {
      programmaticTokenRef.current += 1
      programmaticScrollRef.current = {
        kind,
        token: programmaticTokenRef.current,
        until: performance.now() + durationMs
      }
      return programmaticTokenRef.current
    },
    []
  )

  const getActiveProgrammatic = useCallback(() => {
    const active = getActiveProgrammaticScrollMarker(programmaticScrollRef.current)
    if (!active && programmaticScrollRef.current) {
      programmaticScrollRef.current = null
    }
    return active
  }, [])

  const clearProgrammatic = useCallback((kind?: ProgrammaticScrollKind) => {
    programmaticScrollRef.current = clearProgrammaticScrollMarker(
      programmaticScrollRef.current,
      kind
    )
  }, [])

  const noteIntent = useCallback((direction: ScrollDirection) => {
    recentIntentRef.current = { direction, at: performance.now() }
  }, [])

  const getRecentIntent = useCallback((): ScrollDirection | null => {
    const current = recentIntentRef.current
    if (!current) return null
    if (performance.now() - current.at > SCROLL_INTENT_TTL_MS) {
      recentIntentRef.current = null
      return null
    }
    return current.direction
  }, [])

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
    clearProgrammatic('reveal')
  }, [clearProgrammatic])

  const pauseAutoFollow = useCallback(() => {
    cancelDisclosureReveal()
    clearProgrammatic()
    const element = containerRef.current
    if (element && hasVerticalOverflow(element)) captureCurrentAnchor(element)
    setFollowTail(false)
  }, [cancelDisclosureReveal, captureCurrentAnchor, clearProgrammatic, setFollowTail])

  const scrollToBottomProgrammatic = useCallback(
    (behavior: 'instant' | 'smooth' = 'instant') => {
      const element = containerRef.current
      if (!element) return
      cancelDisclosureReveal()
      setFollowTail(true)
      anchorRef.current = null
      const smooth = behavior === 'smooth' && !isReducedMotion()
      markProgrammatic(
        smooth ? 'jump' : 'follow',
        smooth ? PROGRAMMATIC_JUMP_MS : PROGRAMMATIC_FOLLOW_MS
      )
      if (smooth) {
        element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
        return
      }
      element.scrollTop = element.scrollHeight
      lastScrollTopRef.current = element.scrollTop
      syncAtBottomState(element)
      setScrollTop(element.scrollTop)
    },
    [cancelDisclosureReveal, markProgrammatic, setFollowTail, syncAtBottomState]
  )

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
        smooth ? PROGRAMMATIC_JUMP_MS : PROGRAMMATIC_ANCHOR_MS
      )
      if (smooth) {
        element.scrollTo({ top: nextTop, behavior: 'smooth' })
        return
      }
      element.scrollTop = nextTop
      lastScrollTopRef.current = element.scrollTop
      syncAtBottomState(element)
      setScrollTop(element.scrollTop)
    },
    [cancelDisclosureReveal, markProgrammatic, setFollowTail, syncAtBottomState]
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
    const element = containerRef.current
    if (!element) return
    const handleScrollEnd = () => {
      const active = programmaticScrollRef.current
      if (!active || active.kind === 'reveal') return
      programmaticScrollRef.current = null
      syncAtBottomState(element)
      lastScrollTopRef.current = element.scrollTop
      if (!followTailRef.current) captureCurrentAnchor(element)
    }
    element.addEventListener('scrollend', handleScrollEnd)
    return () => element.removeEventListener('scrollend', handleScrollEnd)
  }, [captureCurrentAnchor, syncAtBottomState])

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
      if (findNestedVerticalScroller(target, element, direction)) return
      cancelDisclosureReveal()
      clearProgrammatic()
      noteIntent(direction)
      const nextFollow = resolveFollowTailAfterIntent(
        followTailRef.current,
        element,
        direction
      )
      if (!nextFollow) {
        if (followTailRef.current) pauseAutoFollow()
      } else if (!followTailRef.current) {
        setFollowTail(true)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    cancelDisclosureReveal,
    clearProgrammatic,
    noteIntent,
    pauseAutoFollow,
    setFollowTail
  ])

  useEffect(() => {
    return () => {
      for (const observer of observersRef.current.values()) observer.disconnect()
      observersRef.current.clear()
      if (rafScrollRef.current !== null) cancelAnimationFrame(rafScrollRef.current)
      if (revealFrameRef.current !== null) cancelAnimationFrame(revealFrameRef.current)
      revealStateRef.current = null
      programmaticScrollRef.current = null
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
    const token = markProgrammatic('reveal', PROGRAMMATIC_REVEAL_MS)
    const state = {
      trigger,
      atBottom: atBottomBeforeExpand,
      until: performance.now() + 420,
      token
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
          lastScrollTopRef.current = element.scrollTop
          syncAtBottomState(element)
          setScrollTop(element.scrollTop)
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
      setFollowTail(true)
      anchorRef.current = null
      clearProgrammatic()
      markProgrammatic('reset', PROGRAMMATIC_FOLLOW_MS)
      element.scrollTop = element.scrollHeight
      lastScrollTopRef.current = element.scrollTop
      syncAtBottomState(element)
      setScrollTop(element.scrollTop)
      return
    }
    if (items.length > prevLengthRef.current && followTailRef.current) {
      scrollToBottomProgrammatic('instant')
    }
    prevLengthRef.current = items.length
  }, [
    clearProgrammatic,
    items.length,
    markProgrammatic,
    resetKey,
    scrollToBottomProgrammatic,
    setFollowTail,
    syncAtBottomState
  ])

  useLayoutEffect(() => {
    if (
      pinToBottomSignal === undefined ||
      pinToBottomSignal === prevPinSignalRef.current
    ) {
      return
    }
    prevPinSignalRef.current = pinToBottomSignal
    scrollToBottomProgrammatic('instant')
  }, [pinToBottomSignal, scrollToBottomProgrammatic])

  useLayoutEffect(() => {
    if (
      followStreamingSignal === undefined ||
      followStreamingSignal === prevFollowStreamingRef.current
    ) {
      return
    }
    prevFollowStreamingRef.current = followStreamingSignal
    if (!followStreamingSignal || !followTailRef.current) return
    scrollToBottomProgrammatic('instant')
  }, [followStreamingSignal, scrollToBottomProgrammatic])

  const measureRef = useCallback((key: string, node: HTMLDivElement | null) => {
    if (!node) return
    if (observersRef.current.has(node)) return
    const updateHeight = () => {
      const height = node.getBoundingClientRect().height
      if (height <= 0) return
      const previous = heightsRef.current.get(key)
      if (previous === undefined || Math.abs(previous - height) > 0.5) {
        heightsRef.current.set(key, height)
        bumpTick((tick) => (tick + 1) % 1000000)
      }
    }
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(node)
    observersRef.current.set(node, observer)
  }, [])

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
      if (layoutChanged) scrollToBottomProgrammatic('instant')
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
    lastScrollTopRef.current = element.scrollTop
    syncAtBottomState(element)
    setScrollTop(element.scrollTop)
  })

  const handleScroll = () => {
    const element = containerRef.current
    if (!element) return
    const nextTop = element.scrollTop
    const previousTop = lastScrollTopRef.current
    syncAtBottomState(element)

    if (!getActiveProgrammatic()) {
      const nextFollow = resolveFollowTailState({
        following: followTailRef.current,
        previousScrollTop: previousTop,
        current: {
          scrollTop: nextTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight
        },
        recentIntent: getRecentIntent()
      })
      if (nextFollow !== followTailRef.current) setFollowTail(nextFollow)
      if (!nextFollow) captureCurrentAnchor(element)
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
        onPointerDown={(event) => {
          handleDisclosureInteraction(event)
          const element = containerRef.current
          if (!element) return
          if (isScrollbarPointer(event, element)) {
            cancelDisclosureReveal()
            clearProgrammatic()
            recentIntentRef.current = null
            if (hasVerticalOverflow(element)) pauseAutoFollow()
          }
        }}
        onClick={handleDisclosureClick}
        onWheel={(event) => {
          const element = containerRef.current
          if (!element) return
          const direction = normalizeWheelDirection(event)
          if (!direction) return
          if (findNestedVerticalScroller(event.target, element, direction)) return
          cancelDisclosureReveal()
          clearProgrammatic()
          noteIntent(direction)
          const nextFollow = resolveFollowTailAfterIntent(
            followTailRef.current,
            element,
            direction
          )
          if (!nextFollow) {
            if (followTailRef.current) pauseAutoFollow()
          } else if (!followTailRef.current) {
            setFollowTail(true)
          }
        }}
        onTouchStart={(event) => {
          touchLastYRef.current = event.touches[0]?.clientY ?? null
        }}
        onTouchMove={(event) => {
          const element = containerRef.current
          const currentY = event.touches[0]?.clientY
          const lastY = touchLastYRef.current
          if (!element || lastY === null || currentY === undefined) return
          const deltaY = currentY - lastY
          if (Math.abs(deltaY) < 1) return
          touchLastYRef.current = currentY
          const direction: ScrollDirection = deltaY > 0 ? 'up' : 'down'
          if (findNestedVerticalScroller(event.target, element, direction)) return
          cancelDisclosureReveal()
          clearProgrammatic()
          noteIntent(direction)
          const nextFollow = resolveFollowTailAfterIntent(
            followTailRef.current,
            element,
            direction
          )
          if (!nextFollow) {
            if (followTailRef.current) pauseAutoFollow()
          } else if (!followTailRef.current) {
            setFollowTail(true)
          }
        }}
        onTouchEnd={() => {
          touchLastYRef.current = null
        }}
        onTouchCancel={() => {
          touchLastYRef.current = null
        }}
        className={`h-full overflow-y-auto ${className}`}
      >
        <div
          className={`relative mx-auto ${contentClassName}`}
          style={{ height: `${totalHeight}px` }}
        >
          {items.slice(start, end).map((item, relativeIndex) => {
            const index = start + relativeIndex
            const key = keys[index]!
            return (
              <div
                key={key}
                data-virtual-item="true"
                ref={(node) => measureRef(key, node)}
                style={{
                  position: 'absolute',
                  top: offsets[index],
                  left: 0,
                  right: 0
                }}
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
          scrollToBottomProgrammatic(isReducedMotion() ? 'instant' : 'smooth')
      })}
    </div>
  )
}
