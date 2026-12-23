import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { isReducedMotion } from '../utils/motion'
import {
  SCROLL_INTENT_TTL_MS,
  clearProgrammaticScrollMarker,
  findNestedVerticalScroller,
  getActiveProgrammaticScrollMarker,
  hasVerticalOverflow,
  isAtScrollBottom,
  isScrollbarPointer,
  normalizeWheelDirection,
  resolveFollowTailAfterIntent,
  resolveFollowTailState,
  type ProgrammaticScrollKind,
  type ProgrammaticScrollMarker,
  type ScrollDirection
} from '../utils/scroll-follow'

export const FOLLOW_SCROLL_MARKER_MS = 180
export const JUMP_SCROLL_MARKER_MS = 1500

interface WheelLikeEvent {
  deltaX: number
  deltaY: number
  ctrlKey?: boolean
  target: EventTarget | null
  currentTarget: HTMLElement
}

interface TouchLikeEvent {
  target: EventTarget
  currentTarget: HTMLElement
  touches: ArrayLike<{ clientY: number }>
}

interface FingerPointerLikeEvent {
  pointerType: string
  clientX: number
  target: EventTarget | null
}

interface UseFollowTailScrollOptions<T extends HTMLElement> {
  containerRef: RefObject<T | null>
  attachKey?: unknown
  cancelOnInteract?: () => void
  onFollowChange?: (following: boolean) => void
  onPause?: (element: T) => void
  onPausedScroll?: (element: T) => void
  onScrollTopChange?: (element: T) => void
}

export function useFollowTailScroll<T extends HTMLElement>({
  containerRef,
  attachKey,
  cancelOnInteract,
  onFollowChange,
  onPause,
  onPausedScroll,
  onScrollTopChange
}: UseFollowTailScrollOptions<T>) {
  const followTailRef = useRef(true)
  const [followTail, setFollowTailState] = useState(true)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottomState] = useState(true)
  const lastScrollTopRef = useRef(0)
  const touchLastYRef = useRef<number | null>(null)
  const programmaticScrollRef = useRef<ProgrammaticScrollMarker | null>(null)
  const programmaticTokenRef = useRef(0)
  const recentIntentRef = useRef<{ direction: ScrollDirection; at: number } | null>(null)

  const callbacksRef = useRef({
    cancelOnInteract,
    onFollowChange,
    onPause,
    onPausedScroll,
    onScrollTopChange
  })
  callbacksRef.current = {
    cancelOnInteract,
    onFollowChange,
    onPause,
    onPausedScroll,
    onScrollTopChange
  }

  const setFollowTail = useCallback((next: boolean) => {
    if (followTailRef.current === next) return
    followTailRef.current = next
    setFollowTailState(next)
    callbacksRef.current.onFollowChange?.(next)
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

  const pauseAutoFollow = useCallback(() => {
    callbacksRef.current.cancelOnInteract?.()
    programmaticScrollRef.current = null
    const element = containerRef.current
    if (element && hasVerticalOverflow(element)) {
      callbacksRef.current.onPause?.(element)
    }
    setFollowTail(false)
  }, [containerRef, setFollowTail])

  const applyUserDirection = useCallback(
    (direction: ScrollDirection, element: T) => {
      callbacksRef.current.cancelOnInteract?.()
      programmaticScrollRef.current = null
      noteIntent(direction)
      const nextFollow = resolveFollowTailAfterIntent(
        followTailRef.current,
        element,
        direction
      )
      if (!nextFollow) {
        if (followTailRef.current) {
          if (hasVerticalOverflow(element)) callbacksRef.current.onPause?.(element)
          setFollowTail(false)
        }
      } else if (!followTailRef.current) {
        setFollowTail(true)
      }
    },
    [noteIntent, setFollowTail]
  )

  const scrollToBottom = useCallback(
    (behavior: 'instant' | 'smooth' = 'instant') => {
      const element = containerRef.current
      if (!element) return
      callbacksRef.current.cancelOnInteract?.()
      setFollowTail(true)
      const smooth = behavior === 'smooth' && !isReducedMotion()
      if (smooth) {
        markProgrammatic('jump', JUMP_SCROLL_MARKER_MS)
        element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
        return
      }
      markProgrammatic('follow', FOLLOW_SCROLL_MARKER_MS)
      element.scrollTop = element.scrollHeight
      lastScrollTopRef.current = element.scrollTop
      syncAtBottomState(element)
      callbacksRef.current.onScrollTopChange?.(element)
    },
    [containerRef, markProgrammatic, setFollowTail, syncAtBottomState]
  )

  const handleScroll = useCallback(
    (event: { currentTarget: T }) => {
      const element = event.currentTarget ?? containerRef.current
      if (!element) return
      const nextTop = element.scrollTop
      const previousTop = lastScrollTopRef.current
      syncAtBottomState(element)
      if (!getActiveProgrammatic()) {
        const nextFollow = resolveFollowTailState({
          following: followTailRef.current,
          previousScrollTop: previousTop,
          current: element,
          recentIntent: getRecentIntent()
        })
        if (nextFollow !== followTailRef.current) setFollowTail(nextFollow)
        if (!nextFollow) callbacksRef.current.onPausedScroll?.(element)
      }
      lastScrollTopRef.current = nextTop
      callbacksRef.current.onScrollTopChange?.(element)
    },
    [
      containerRef,
      getActiveProgrammatic,
      getRecentIntent,
      setFollowTail,
      syncAtBottomState
    ]
  )

  const handleWheel = useCallback(
    (event: WheelLikeEvent) => {
      const element = (event.currentTarget ?? containerRef.current) as T | null
      if (!element) return
      const direction = normalizeWheelDirection(event)
      if (!direction) return
      if (findNestedVerticalScroller(event.target, element, direction)) return
      applyUserDirection(direction, element)
    },
    [applyUserDirection, containerRef]
  )

  const handleTouchStart = useCallback((event: TouchLikeEvent) => {
    touchLastYRef.current = event.touches[0]?.clientY ?? null
  }, [])

  const handleTouchMove = useCallback(
    (event: TouchLikeEvent) => {
      const element = (event.currentTarget ?? containerRef.current) as T | null
      const currentY = event.touches[0]?.clientY
      const lastY = touchLastYRef.current
      if (!element || lastY === null || currentY === undefined) return
      const deltaY = currentY - lastY
      if (Math.abs(deltaY) < 1) return
      touchLastYRef.current = currentY
      const direction: ScrollDirection = deltaY > 0 ? 'up' : 'down'
      if (findNestedVerticalScroller(event.target, element, direction)) return
      applyUserDirection(direction, element)
    },
    [applyUserDirection, containerRef]
  )

  const handleTouchEnd = useCallback(() => {
    touchLastYRef.current = null
  }, [])

  const handleKeyDirection = useCallback(
    (direction: ScrollDirection, target: EventTarget | null, elementOverride?: T | null) => {
      const element = elementOverride ?? containerRef.current
      if (!element) return
      if (findNestedVerticalScroller(target, element, direction)) return
      applyUserDirection(direction, element)
    },
    [applyUserDirection, containerRef]
  )

  const handleScrollbarPointerDown = useCallback(
    (event: FingerPointerLikeEvent, elementOverride?: T | null) => {
      const element = elementOverride ?? containerRef.current
      if (!element || !isScrollbarPointer(event, element)) return
      callbacksRef.current.cancelOnInteract?.()
      programmaticScrollRef.current = null
      recentIntentRef.current = null
      if (hasVerticalOverflow(element)) pauseAutoFollow()
    },
    [containerRef, pauseAutoFollow]
  )

  const resetInteractionState = useCallback(() => {
    programmaticScrollRef.current = null
    recentIntentRef.current = null
    touchLastYRef.current = null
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
      if (!followTailRef.current) callbacksRef.current.onPausedScroll?.(element)
    }
    element.addEventListener('scrollend', handleScrollEnd)
    return () => element.removeEventListener('scrollend', handleScrollEnd)
  }, [attachKey, containerRef, syncAtBottomState])

  useEffect(() => {
    return () => {
      programmaticScrollRef.current = null
    }
  }, [])

  return {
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
  }
}
