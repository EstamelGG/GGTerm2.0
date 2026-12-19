import { useEffect, useMemo, useRef, useState } from 'react'

const STREAM_BASE_CPS = 86
const STREAM_CATCHUP_SECONDS = 0.36
const FINISH_BASE_CPS = 520
const FINISH_CATCHUP_SECONDS = 0.1

export function useSmoothStreamingText(content: string, isStreaming: boolean): string {
  const characters = useMemo(() => Array.from(content), [content])
  const targetRef = useRef(characters.length)
  targetRef.current = characters.length
  const streamingRef = useRef(isStreaming)
  streamingRef.current = isStreaming
  const [visibleCount, setVisibleCount] = useState(() =>
    isStreaming && characters.length <= 48 ? 0 : characters.length
  )
  const visibleCountRef = useRef(visibleCount)
  visibleCountRef.current = visibleCount
  const creditRef = useRef(0)
  const frameRef = useRef<number | null>(null)
  const lastFrameRef = useRef<number | null>(null)
  const loopActiveRef = useRef(false)

  useEffect(() => {
    const reduceMotion =
      document.documentElement.dataset.reduceMotion === 'true' ||
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

    if (reduceMotion) {
      if (visibleCountRef.current !== targetRef.current) {
        visibleCountRef.current = targetRef.current
        setVisibleCount(targetRef.current)
      }
      creditRef.current = 0
      return
    }

    if (targetRef.current < visibleCountRef.current) {
      visibleCountRef.current = 0
      setVisibleCount(0)
      creditRef.current = 0
    }
    if (!isStreaming && visibleCountRef.current >= targetRef.current) return

    let cancelled = false
    loopActiveRef.current = true
    lastFrameRef.current = null

    const tick = (now: number) => {
      if (cancelled) return
      const targetCount = targetRef.current
      if (visibleCountRef.current > targetCount) {
        visibleCountRef.current = 0
        creditRef.current = 0
        setVisibleCount(0)
      }
      const remaining = targetCount - visibleCountRef.current
      const streaming = streamingRef.current
      if (remaining <= 0 && !streaming) {
        visibleCountRef.current = targetCount
        setVisibleCount(targetCount)
        creditRef.current = 0
        frameRef.current = null
        lastFrameRef.current = null
        loopActiveRef.current = false
        return
      }

      const deltaMs =
        lastFrameRef.current === null
          ? 1000 / 120
          : Math.min(50, Math.max(0, now - lastFrameRef.current))
      lastFrameRef.current = now

      if (remaining > 0) {
        const baseRate = streaming ? STREAM_BASE_CPS : FINISH_BASE_CPS
        const catchupRate =
          remaining /
          (streaming ? STREAM_CATCHUP_SECONDS : FINISH_CATCHUP_SECONDS)
        const rate = Math.max(baseRate, catchupRate)
        creditRef.current += (rate * deltaMs) / 1000
        const step = Math.min(remaining, Math.floor(creditRef.current))
        if (step > 0) {
          creditRef.current -= step
          visibleCountRef.current += step
          setVisibleCount(visibleCountRef.current)
        }
      } else {
        creditRef.current = 0
      }

      frameRef.current = requestAnimationFrame(tick)
    }

    frameRef.current = requestAnimationFrame(tick)
    return () => {
      cancelled = true
      loopActiveRef.current = false
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      lastFrameRef.current = null
    }
  }, [isStreaming])

  useEffect(() => {
    if (isStreaming || loopActiveRef.current) return
    const targetCount = characters.length
    if (visibleCountRef.current !== targetCount) {
      visibleCountRef.current = targetCount
      creditRef.current = 0
      setVisibleCount(targetCount)
    }
  }, [characters.length, isStreaming])

  if (visibleCount >= characters.length) return content
  return characters.slice(0, visibleCount).join('')
}
