import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'

interface ActiveTooltip {
  el: HTMLElement
  text: string
}

const SHOW_DELAY_MS = 280
const GAP_PX = 6
const VIEWPORT_MARGIN_PX = 6

function normalizeTooltipText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function isRedundantVisibleTitle(el: HTMLElement, title: string): boolean {
  const visibleText = normalizeTooltipText(el.innerText || el.textContent || '')
  if (!visibleText || normalizeTooltipText(title) !== visibleText) return false
  return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
}

/**
 * Global themed tooltip layer. It replaces native browser `title` tooltips with a
 * rounded, theme-aware bubble while keeping every existing `title` attribute as the
 * single source of truth for tooltip content.
 */
export function TooltipLayer() {
  const [active, setActive] = useState<ActiveTooltip | null>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const activeElRef = useRef<HTMLElement | null>(null)
  const suppressedTitlesRef = useRef<Array<{ el: HTMLElement; title: string }>>([])
  const timerRef = useRef<number | null>(null)
  const overlayZIndex = useOverlayZIndex(Boolean(active))

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const restoreTitle = useCallback(() => {
    for (const { el, title } of suppressedTitlesRef.current) {
      if (el.isConnected && !el.hasAttribute('title')) {
        el.setAttribute('title', title)
      }
    }
    suppressedTitlesRef.current = []
  }, [])

  const dismiss = useCallback(
    (restore: boolean) => {
      clearTimer()
      if (restore) restoreTitle()
      activeElRef.current = null
      setActive(null)
      setPosition(null)
    },
    [clearTimer, restoreTitle]
  )

  useEffect(() => {
    const scheduleShow = (el: HTMLElement, text: string) => {
      clearTimer()
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        if (activeElRef.current === el && el.isConnected) {
          setActive({ el, text })
        }
      }, SHOW_DELAY_MS)
    }

    const activate = (el: HTMLElement) => {
      if (el === activeElRef.current) return
      dismiss(true)
      const title = el.getAttribute('title')
      if (!title || !title.trim()) return
      const suppressed: Array<{ el: HTMLElement; title: string }> = []
      let node: HTMLElement | null = el
      while (node) {
        const nodeTitle = node.getAttribute('title')
        if (nodeTitle !== null) {
          node.removeAttribute('title')
          suppressed.push({ el: node, title: nodeTitle })
        }
        node = node.parentElement
      }
      suppressedTitlesRef.current = suppressed
      activeElRef.current = el
      if (isRedundantVisibleTitle(el, title)) return
      scheduleShow(el, title)
    }

    const onMouseOver = (e: MouseEvent) => {
      const target = e.target
      if (!(target instanceof Element)) return
      const titled = target.closest<HTMLElement>('[title]')
      if (titled) {
        if (titled !== activeElRef.current) activate(titled)
        return
      }
      const activeEl = activeElRef.current
      if (activeEl && !activeEl.contains(target)) dismiss(true)
    }

    const onMouseOut = (e: MouseEvent) => {
      const activeEl = activeElRef.current
      if (!activeEl) return
      const related = e.relatedTarget
      if (related instanceof Node && activeEl.contains(related)) return
      dismiss(true)
    }

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target
      if (!(target instanceof Element) || !target.matches(':focus-visible')) return
      const titled = target.closest<HTMLElement>('[title]')
      if (titled) activate(titled)
    }

    const onFocusOut = () => {
      if (activeElRef.current) dismiss(true)
    }

    const hideBubble = () => {
      dismiss(true)
    }

    document.addEventListener('mouseover', onMouseOver, true)
    document.addEventListener('mouseout', onMouseOut, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    document.addEventListener('mousedown', hideBubble, true)
    document.addEventListener('click', hideBubble, true)
    window.addEventListener('scroll', hideBubble, true)
    window.addEventListener('resize', hideBubble)

    return () => {
      document.removeEventListener('mouseover', onMouseOver, true)
      document.removeEventListener('mouseout', onMouseOut, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
      document.removeEventListener('mousedown', hideBubble, true)
      document.removeEventListener('click', hideBubble, true)
      window.removeEventListener('scroll', hideBubble, true)
      window.removeEventListener('resize', hideBubble)
      clearTimer()
      restoreTitle()
    }
  }, [clearTimer, dismiss, restoreTitle])

  useLayoutEffect(() => {
    if (!active) {
      setPosition(null)
      return
    }
    const bubble = bubbleRef.current
    if (!bubble || !active.el.isConnected) return

    const triggerRect = active.el.getBoundingClientRect()
    const bubbleRect = bubble.getBoundingClientRect()
    const maxLeft = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerWidth - bubbleRect.width - VIEWPORT_MARGIN_PX
    )
    const left = Math.min(
      Math.max(triggerRect.left + triggerRect.width / 2 - bubbleRect.width / 2, VIEWPORT_MARGIN_PX),
      maxLeft
    )
    let top = triggerRect.top - bubbleRect.height - GAP_PX
    if (top < VIEWPORT_MARGIN_PX) {
      top = triggerRect.bottom + GAP_PX
    }
    setPosition({ top, left })
  }, [active])

  if (!active || overlayZIndex === null) return null

  return createPortal(
    <div
      ref={bubbleRef}
      role="tooltip"
      style={{
        zIndex: overlayZIndex,
        top: position?.top ?? -9999,
        left: position?.left ?? -9999,
        boxShadow: 'var(--shadow-popover)'
      }}
      className={`pointer-events-none fixed w-max max-w-[280px] select-none break-words rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left text-[12.5px] font-medium leading-snug text-[var(--ink-primary)] transition-[opacity,transform] duration-150 ease-out ${
        position ? 'translate-y-0 opacity-100' : 'translate-y-0.5 opacity-0'
      }`}
    >
      {active.text}
    </div>,
    document.body
  )
}
