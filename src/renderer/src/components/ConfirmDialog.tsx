import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon } from './Icons'

interface ConfirmDialogProps {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = '取消',
  tone = 'primary',
  onCancel,
  onConfirm
}: ConfirmDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const overlayZIndex = useOverlayZIndex(open)

  useDismissable({
    open,
    onDismiss: onCancel,
    ignoreRefs: [panelRef],
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  if (!open || overlayZIndex === null) return null

  const titleId = `confirm-title-${tone}`
  return createPortal(
    <div
      className="lightweight-dialog-overlay app-no-drag fixed inset-0 flex items-center justify-center bg-black/25 p-4"
      style={{ zIndex: overlayZIndex }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="lightweight-dialog-panel w-full max-w-[400px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <h2
            id={titleId}
            className="text-[18.5px] font-semibold leading-snug text-[var(--ink-primary)]"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="mt-2 whitespace-pre-line text-[14.5px] leading-relaxed text-[var(--ink-secondary)]">
          {description}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 rounded-xl bg-[var(--bg-subtle)] px-4 text-[14px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={
              tone === 'danger'
                ? 'h-9 rounded-xl bg-[var(--status-err-bg)] px-4 text-[14px] font-medium text-[var(--status-err-ink)] transition-opacity hover:opacity-90'
                : 'h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]'
            }
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
