import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'

interface VirtualMessageListProps<T> {
  items: T[]
  itemKey: (item: T, index: number) => string
  renderItem: (item: T, index: number) => ReactNode
  resetKey?: string
  estimatedItemHeight?: number
  overscan?: number
  paddingTop?: number
  paddingBottom?: number
  className?: string
  contentClassName?: string
}

/**
 * Lightweight dynamic-height virtualized list.
 * Only renders items within the viewport (plus overscan), keeping long chat threads fast.
 */
export function VirtualMessageList<T>({
  items,
  itemKey,
  renderItem,
  resetKey = '',
  estimatedItemHeight = 96,
  overscan = 6,
  paddingTop = 16,
  paddingBottom = 24,
  className = '',
  contentClassName = ''
}: VirtualMessageListProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const heightsRef = useRef<Map<string, number>>(new Map())
  const observersRef = useRef<Map<Element, ResizeObserver>>(new Map())
  const stickBottomRef = useRef(true)
  const rafScrollRef = useRef<number | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(640)
  const [, bumpTick] = useState(0)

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
    }
  }, [])

  const prevResetKeyRef = useRef(resetKey)
  const prevLengthRef = useRef(items.length)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const threadChanged = prevResetKeyRef.current !== resetKey
    if (threadChanged) {
      prevResetKeyRef.current = resetKey
      prevLengthRef.current = items.length
      heightsRef.current.clear()
      stickBottomRef.current = true
      el.scrollTop = el.scrollHeight
      setScrollTop(el.scrollTop)
      return
    }
    if (items.length > prevLengthRef.current && stickBottomRef.current) {
      requestAnimationFrame(() => {
        const node = containerRef.current
        if (!node) return
        node.scrollTop = node.scrollHeight
        setScrollTop(node.scrollTop)
      })
    }
    prevLengthRef.current = items.length
  }, [resetKey, items.length])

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
        const container = containerRef.current
        if (container && stickBottomRef.current) {
          container.scrollTop = container.scrollHeight
          setScrollTop(container.scrollTop)
        }
        bumpTick((t) => (t + 1) % 1000000)
      }
    }
    updateHeight()
    const ro = new ResizeObserver(updateHeight)
    ro.observe(node)
    observersRef.current.set(node, ro)
  }, [])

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
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (rafScrollRef.current !== null) return
    rafScrollRef.current = requestAnimationFrame(() => {
      rafScrollRef.current = null
      const node = containerRef.current
      if (node) setScrollTop(node.scrollTop)
    })
  }

  return (
    <div ref={containerRef} onScroll={handleScroll} className={`overflow-y-auto ${className}`}>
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
              style={{ position: 'absolute', top: 0, left: 0, right: 0, transform: `translateY(${offsets[idx]}px)` }}
            >
              {renderItem(item, idx)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
