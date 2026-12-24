import { translate } from '@shared/i18n'
import type { ReactNode } from 'react'
import { CloseIcon } from './Icons'
import { Modal } from './Modal'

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
  cancelLabel = translate("取消"),
  tone = 'primary',
  onCancel,
  onConfirm
}: ConfirmDialogProps) {
  const titleId = `confirm-title-${tone}`
  return (
    <Modal
      open={open}
      onClose={onCancel}
      ariaLabelledBy={titleId}
      className="max-w-[400px] p-5"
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
          aria-label={translate("关闭")}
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
    </Modal>
  )
}
