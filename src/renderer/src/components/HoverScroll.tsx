import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode
} from 'react'
import { isReducedMotion } from '../utils/motion'

interface OverflowEdges {
  left: boolean
  right: boolean
}

function getOverflowMask(edges: OverflowEdges): string | undefined {
  if (edges.left && edges.right) {
    return 'linear-gradient(to right, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%)'
  }
  if (edges.left) {
    return 'linear-gradient(to right, transparent 0, #000 16px)'
  }
  if (edges.right) {
    return 'linear-gradient(to right, #000 calc(100% - 16px), transparent 100%)'
  }
  return undefined
}

function normalizeWheelDelta(event: WheelEvent, viewportWidth: number): number {
  const primaryDelta =
    Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  if (primaryDelta === 0) return 0
  if (event.deltaMode === 1) return primaryDelta * 16
  if (event.deltaMode === 2) return primaryDelta * Math.max(1, viewportWidth)
  return primaryDelta
}

function useHorizontalScroll<T extends HTMLElement>(
  contentKey: unknown,
  wheelEnabled: boolean,
  onUserWheel?: () => void
) {
  const ref = useRef<T>(null)
  const onUserWheelRef = useRef(onUserWheel)
  onUserWheelRef.current = onUserWheel
  const [overflowEdges, setOverflowEdges] = useState<OverflowEdges>({
    left: false,
    right: false
  })

  const updateOverflowEdges = useCallback(() => {
    const el = ref.current
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setOverflowEdges((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    )
  }, [])

  useLayoutEffect(() => {
    updateOverflowEdges()
  }, [contentKey, updateOverflowEdges])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const frame = requestAnimationFrame(updateOverflowEdges)
    const resizeObserver = new ResizeObserver(updateOverflowEdges)
    resizeObserver.observe(el)
    el.addEventListener('scroll', updateOverflowEdges, { passive: true })

    const onWheel = wheelEnabled
      ? (event: WheelEvent) => {
          const maxScroll = el.scrollWidth - el.clientWidth
          if (maxScroll <= 1) return
          const delta = normalizeWheelDelta(event, el.clientWidth)
          if (delta === 0) return
          const next = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta))
          if (Math.abs(next - el.scrollLeft) < 0.5) return
          event.preventDefault()
          event.stopPropagation()
          el.scrollLeft = next
          onUserWheelRef.current?.()
          updateOverflowEdges()
        }
      : null
    if (onWheel) el.addEventListener('wheel', onWheel, { passive: false })

    return () => {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      el.removeEventListener('scroll', updateOverflowEdges)
      if (onWheel) el.removeEventListener('wheel', onWheel)
    }
  }, [updateOverflowEdges, wheelEnabled])

  return { ref, overflowEdges, updateOverflowEdges }
}

interface HoverScrollTextProps {
  children?: ReactNode
  text?: string
  className?: string
  title?: string
  wheelScroll?: boolean
  autoScroll?: boolean
  showOverflowMask?: boolean
}

/**
 * Single-line truncated text with edge fades. Supports optional mouse-wheel scrolling and
 * automatic slow horizontal reveal.
 */
export function HoverScrollText({
  text,
  children,
  className = '',
  title,
  wheelScroll = true,
  autoScroll = false,
  showOverflowMask = true
}: HoverScrollTextProps) {
  const stopAutoScrollRef = useRef<(() => void) | null>(null)
  const { ref, overflowEdges, updateOverflowEdges } = useHorizontalScroll<HTMLSpanElement>(
    children ?? text,
    wheelScroll,
    () => stopAutoScrollRef.current?.()
  )
  const mask = showOverflowMask ? getOverflowMask(overflowEdges) : undefined

  useEffect(() => {
    if (!autoScroll || isReducedMotion()) return
    const el = ref.current
    if (!el) return

    let frame = 0
    let startTimer = 0
    let stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      window.clearTimeout(startTimer)
      if (frame) cancelAnimationFrame(frame)
    }
    stopAutoScrollRef.current = stop
    el.addEventListener('pointerdown', stop)
    el.addEventListener('touchstart', stop, { passive: true })
    startTimer = window.setTimeout(() => {
      if (stopped) return
      const maxScroll = el.scrollWidth - el.clientWidth
      if (maxScroll <= 1) return
      const startedAt = performance.now()
      const pixelsPerSecond = 42
      const tick = (now: number) => {
        if (stopped) return
        const elapsed = now - startedAt
        const nextScroll = (elapsed / 1000) * pixelsPerSecond
        if (nextScroll >= maxScroll) {
          el.scrollLeft = maxScroll
          updateOverflowEdges()
          return
        }
        el.scrollLeft = nextScroll
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
    }, 500)

    return () => {
      stop()
      el.removeEventListener('pointerdown', stop)
      el.removeEventListener('touchstart', stop)
      if (stopAutoScrollRef.current === stop) stopAutoScrollRef.current = null
      el.scrollLeft = 0
      updateOverflowEdges()
    }
  }, [autoScroll, children, ref, text, updateOverflowEdges])

  return (
    <span
      ref={ref}
      title={title}
      style={mask ? { WebkitMaskImage: mask, maskImage: mask } : undefined}
      className={`no-scrollbar block min-w-0 ${
        wheelScroll ? 'overflow-x-auto' : 'overflow-x-hidden'
      } whitespace-nowrap ${className}`}
    >
      {children ?? text}
    </span>
  )
}

interface HoverAutoScrollProps {
  children: ReactNode
  className?: string
  scrollRef?: React.RefObject<HTMLDivElement | null>
  role?: string
  'aria-label'?: string
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void
}

/** Horizontal strip (tabs, etc.) scrolled only by the mouse wheel. */
export function HoverAutoScroll({
  children,
  className = '',
  scrollRef,
  role,
  'aria-label': ariaLabel,
  onDragOver
}: HoverAutoScrollProps) {
  const { ref: innerRef, overflowEdges } = useHorizontalScroll<HTMLDivElement>(children, true)
  const mask = getOverflowMask(overflowEdges)

  const setRefs = (node: HTMLDivElement | null) => {
    innerRef.current = node
    if (scrollRef) {
      ;(scrollRef as React.MutableRefObject<HTMLDivElement | null>).current = node
    }
  }

  return (
    <div
      ref={setRefs}
      role={role}
      aria-label={ariaLabel}
      onDragOver={onDragOver}
      style={mask ? { WebkitMaskImage: mask, maskImage: mask } : undefined}
      className={`no-scrollbar overflow-x-auto ${className}`}
    >
      {children}
    </div>
  )
}
