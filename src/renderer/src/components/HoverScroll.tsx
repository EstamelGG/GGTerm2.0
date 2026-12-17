import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'

/**
 * Smooth horizontal auto-panner for overflow strips (tabs, etc.).
 * Hovering near the left/right edges scrolls continuously; wheel also maps to horizontal pan.
 */
function createEdgePanController() {
  let raf: number | null = null
  let lastTime = 0
  let dir = 0
  let intensity = 1
  let getEl: (() => HTMLElement | null) | null = null
  let pos = 0

  const stop = () => {
    dir = 0
    if (raf !== null) {
      cancelAnimationFrame(raf)
      raf = null
    }
  }

  const tick = (now: number) => {
    const el = getEl?.()
    if (!el || dir === 0) {
      raf = null
      return
    }
    const dt = Math.min(32, now - lastTime || 16)
    lastTime = now
    const max = el.scrollWidth - el.clientWidth
    if (max <= 0) {
      stop()
      return
    }
    const pxPerFrame = (1.4 + intensity * 2.4) * (dt / 16.67)
    pos = Math.max(0, Math.min(max, pos + dir * pxPerFrame))
    el.scrollLeft = pos
    const atEdge =
      (dir < 0 && pos <= 0.5) || (dir > 0 && pos >= max - 0.5)
    if (atEdge) {
      stop()
      return
    }
    raf = requestAnimationFrame(tick)
  }

  return {
    update(el: HTMLElement | null, clientX: number) {
      if (!el) return
      const max = el.scrollWidth - el.clientWidth
      if (max <= 1) {
        stop()
        return
      }
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = (clientX - rect.left) / rect.width
      const edgeZone = 0.22
      if (ratio < edgeZone) {
        dir = -1
        intensity = Math.max(0, 1 - ratio / edgeZone)
      } else if (ratio > 1 - edgeZone) {
        dir = 1
        intensity = Math.max(0, (ratio - (1 - edgeZone)) / edgeZone)
      } else {
        dir = 0
        stop()
        return
      }
      getEl = () => el
      if (raf === null) {
        pos = el.scrollLeft
        lastTime = performance.now()
        raf = requestAnimationFrame(tick)
      }
    },
    stop
  }
}

interface HoverScrollTextProps {
  children?: ReactNode
  text?: string
  className?: string
  title?: string
}

/**
 * Single-line truncated text that performs a smooth auto-scrolling marquee while hovered,
 * pausing briefly at each end and returning to the start when the pointer leaves.
 */
export function HoverScrollText({ text, children, className = '', title }: HoverScrollTextProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const stateRef = useRef<{
    raf: number | null
    phase: 'idle' | 'waitStart' | 'forward' | 'waitEnd' | 'backward'
    pauseUntil: number
    lastTime: number
  }>({ raf: null, phase: 'idle', pauseUntil: 0, lastTime: 0 })

  const stop = () => {
    const st = stateRef.current
    st.phase = 'idle'
    st.pauseUntil = 0
    if (st.raf !== null) {
      cancelAnimationFrame(st.raf)
      st.raf = null
    }
  }

  useEffect(() => stop, [])

  const onMouseEnter = () => {
    const el = ref.current
    if (!el) return

    stop()
    const st = stateRef.current
    st.phase = 'waitStart'
    st.pauseUntil = performance.now() + 260
    st.lastTime = performance.now()
    let pos = el.scrollLeft

    const step = (now: number) => {
      const node = ref.current
      if (!node || st.phase === 'idle') {
        st.raf = null
        return
      }
      const maxScroll = node.scrollWidth - node.clientWidth
      if (maxScroll <= 1) {
        const dt = Math.min(32, now - st.lastTime || 16)
        st.lastTime = now
        if (st.phase === 'forward' || st.phase === 'backward') {
          stop()
          return
        }
        // Hover state/layout may still be settling; wait briefly and re-check.
        st.pauseUntil = now + dt
        st.raf = requestAnimationFrame(step)
        return
      }
      const dt = Math.min(32, now - st.lastTime || 16)
      st.lastTime = now
      const pxPerSec = 22
      const delta = (pxPerSec * dt) / 1000

      if (now < st.pauseUntil) {
        st.raf = requestAnimationFrame(step)
        return
      }

      if (st.phase === 'waitStart') {
        st.phase = 'forward'
      } else if (st.phase === 'waitEnd') {
        st.phase = 'backward'
      }

      if (st.phase === 'forward') {
        pos = Math.min(maxScroll, pos + delta)
        node.scrollLeft = pos
        if (pos >= maxScroll - 0.5) {
          pos = maxScroll
          node.scrollLeft = pos
          st.phase = 'waitEnd'
          // pause proportional to distance, clamped nicely
          st.pauseUntil = now + Math.min(1400, Math.max(700, maxScroll * 12))
        }
      } else if (st.phase === 'backward') {
        pos = Math.max(0, pos - delta * 1.5)
        node.scrollLeft = pos
        if (pos <= 0.5) {
          pos = 0
          node.scrollLeft = 0
          st.phase = 'waitStart'
          st.pauseUntil = now + 900
        }
      }
      st.raf = requestAnimationFrame(step)
    }

    st.raf = requestAnimationFrame(step)
  }

  const onMouseLeave = () => {
    stop()
    if (ref.current) ref.current.scrollLeft = 0
  }

  // Start/stop marquee from the whole row host so moving the pointer onto the
  // hover action buttons (pin/archive/more) keeps the text scrolling.
  const stepRef = useRef<{ enter: () => void; leave: () => void } | null>(null)
  stepRef.current = { enter: onMouseEnter, leave: onMouseLeave }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const host = el.closest<HTMLElement>('[data-row-hover-host="true"]') ?? el
    const handleEnter = () => stepRef.current?.enter()
    const handleLeave = () => stepRef.current?.leave()
    host.addEventListener('mouseenter', handleEnter)
    host.addEventListener('mouseleave', handleLeave)
    return () => {
      host.removeEventListener('mouseenter', handleEnter)
      host.removeEventListener('mouseleave', handleLeave)
    }
  }, [])

  return (
    <span
      ref={ref}
      title={title}
      style={{
        WebkitMaskImage:
          'linear-gradient(to right, #000 calc(100% - 16px), transparent 100%)',
        maskImage: 'linear-gradient(to right, #000 calc(100% - 16px), transparent 100%)'
      }}
      className={`no-scrollbar block min-w-0 overflow-x-auto whitespace-nowrap ${className}`}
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
}

/** Horizontal strip (tabs, etc.) that smoothly pans while hovering near either edge. */
export function HoverAutoScroll({
  children,
  className = '',
  scrollRef,
  role,
  'aria-label': ariaLabel
}: HoverAutoScrollProps) {
  const innerRef = useRef<HTMLDivElement>(null)
  const ctrlRef = useRef<ReturnType<typeof createEdgePanController> | null>(null)
  if (!ctrlRef.current) ctrlRef.current = createEdgePanController()

  useEffect(() => () => ctrlRef.current?.stop(), [])

  const setRefs = (node: HTMLDivElement | null) => {
    innerRef.current = node
    if (scrollRef) {
      ;(scrollRef as React.MutableRefObject<HTMLDivElement | null>).current = node
    }
  }

  const onMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.buttons !== 0) {
      ctrlRef.current?.stop()
      return
    }
    ctrlRef.current?.update(innerRef.current, e.clientX)
  }

  const onMouseLeave = () => {
    ctrlRef.current?.stop()
  }

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = innerRef.current
    if (!el) return
    if (el.scrollWidth <= el.clientWidth) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY
    }
  }

  return (
    <div
      ref={setRefs}
      role={role}
      aria-label={ariaLabel}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      onWheel={onWheel}
      className={`no-scrollbar overflow-x-auto ${className}`}
    >
      {children}
    </div>
  )
}
