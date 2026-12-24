import { translate } from '@shared/i18n'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'

interface AnchoredConfirmBubbleProps {
  anchor: HTMLElement | null
  title: string
  description: string
  confirmLabel: string
  cancelLabel?: string
  onCancel: () => void
  onConfirm: () => void
}

interface BubblePosition {
  left: number
  top: number
  arrowLeft: number
}

const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 8

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function AnchoredConfirmBubble({
  anchor,
  title,
  description,
  confirmLabel,
  cancelLabel = translate("取消"),
  onCancel,
  onConfirm
}: AnchoredConfirmBubbleProps) {
  const open = anchor !== null
  const panelRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLElement | null>(anchor)
  anchorRef.current = anchor
  const [position, setPosition] = useState<BubblePosition | null>(null)
  const overlayZIndex = useOverlayZIndex(open)

  useDismissable({
    open,
    onDismiss: onCancel,
    ignoreRefs: [panelRef, anchorRef],
    closeOnOutsideClick: true,
    restoreFocus: false
  })

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPosition(null)
      return
    }

    const updatePosition = () => {
      const panel = panelRef.current
      if (!panel || !anchor.isConnected) return
      const anchorRect = anchor.getBoundingClientRect()
      const panelRect = panel.getBoundingClientRect()
      const centeredLeft =
        anchorRect.left + anchorRect.width / 2 - panelRect.width / 2
      const maxLeft = Math.max(
        VIEWPORT_MARGIN,
        window.innerWidth - panelRect.width - VIEWPORT_MARGIN
      )
      const left = clamp(centeredLeft, VIEWPORT_MARGIN, maxLeft)
      const top = Math.max(
        VIEWPORT_MARGIN,
        Math.min(
          anchorRect.bottom + ANCHOR_GAP,
          window.innerHeight - panelRect.height - VIEWPORT_MARGIN
        )
      )
      const arrowLeft = clamp(
        anchorRect.left + anchorRect.width / 2 - left,
        16,
        Math.max(16, panelRect.width - 16)
      )
      setPosition((current) => {
        if (
          current &&
          Math.abs(current.left - left) < 0.5 &&
          Math.abs(current.top - top) < 0.5 &&
          Math.abs(current.arrowLeft - arrowLeft) < 0.5
        ) {
          return current
        }
        return { left, top, arrowLeft }
      })
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    const observer = new ResizeObserver(updatePosition)
    if (panelRef.current) observer.observe(panelRef.current)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [anchor, open])

  if (!open || overlayZIndex === null) return null

  const titleId = 'anchored-confirm-title'
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-labelledby={titleId}
      className="anchored-confirm-bubble app-no-drag fixed w-[304px] max-w-[calc(100vw-16px)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-[var(--ink-primary)]"
      style={{
        zIndex: overlayZIndex,
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? 'visible' : 'hidden',
        boxShadow: 'var(--shadow-popover)'
      }}
    >
      <span
        aria-hidden="true"
        className="absolute -top-[5px] h-2.5 w-2.5 rotate-45 border-l border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{ left: position ? position.arrowLeft - 5 : 0 }}
      />
      <div className="relative">
        <h2
          id={titleId}
          className="text-[13px] font-semibold leading-snug text-[var(--ink-primary)]"
        >
          {title}
        </h2>
        <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
          {description}
        </p>
        <div className="mt-3 flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={onCancel}
            className="h-7 rounded-lg bg-[var(--bg-subtle)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-7 rounded-lg bg-[var(--status-err-bg)] px-2.5 text-[12px] font-medium text-[var(--status-err-ink)] transition-opacity hover:opacity-90"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
