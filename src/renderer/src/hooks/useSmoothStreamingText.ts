import { useEffect, useMemo, useRef, useState } from 'react'

export function useSmoothStreamingText(content: string, isStreaming: boolean): string {
  const characters = useMemo(() => Array.from(content), [content])
  const [visibleCount, setVisibleCount] = useState(() =>
    isStreaming && characters.length <= 48 ? 0 : characters.length
  )
  const visibleCountRef = useRef(visibleCount)
  const wasStreamingRef = useRef(isStreaming)
  const frameRef = useRef<number | null>(null)
  visibleCountRef.current = visibleCount

  useEffect(() => {
    const wasStreaming = wasStreamingRef.current
    wasStreamingRef.current = isStreaming
    const targetCount = characters.length
    const reduceMotion =
      document.documentElement.dataset.reduceMotion === 'true' ||
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

    if (reduceMotion || (!isStreaming && !wasStreaming)) {
      if (visibleCountRef.current !== targetCount) {
        visibleCountRef.current = targetCount
        setVisibleCount(targetCount)
      }
      return
    }

    if (targetCount < visibleCountRef.current) {
      visibleCountRef.current = 0
      setVisibleCount(0)
    }
    if (targetCount === visibleCountRef.current) return

    let cancelled = false
    const tick = () => {
      if (cancelled) return
      const current = visibleCountRef.current
      if (current >= targetCount) {
        frameRef.current = null
        return
      }
      const remaining = targetCount - current
      const step = isStreaming
        ? Math.max(1, Math.ceil(remaining / 10))
        : Math.max(1, Math.ceil(remaining / 4))
      const next = Math.min(targetCount, current + step)
      visibleCountRef.current = next
      setVisibleCount(next)
      if (next < targetCount) {
        frameRef.current = requestAnimationFrame(tick)
      } else {
        frameRef.current = null
      }
    }

    frameRef.current = requestAnimationFrame(tick)
    return () => {
      cancelled = true
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [characters.length, isStreaming])

  if (visibleCount >= characters.length) return content
  return characters.slice(0, visibleCount).join('')
}
