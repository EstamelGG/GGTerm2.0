import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon } from './Icons'

interface DraftSessionDialogProps {
  open: boolean
  hasLocalTerminal?: boolean
  onCancel: () => void
  onKeep: () => void
  onDiscard: () => void
}

export function DraftSessionDialog({
  open,
  hasLocalTerminal = false,
  onCancel,
  onKeep,
  onDiscard
}: DraftSessionDialogProps) {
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

  return createPortal(
    <div
      className="lightweight-dialog-overlay app-no-drag fixed inset-0 flex items-center justify-center bg-black/25 p-4"
      style={{ zIndex: overlayZIndex }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="draft-session-title"
        className="lightweight-dialog-panel w-full max-w-[420px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <h2
            id="draft-session-title"
            className="text-[18px] font-semibold leading-snug text-[var(--ink-primary)]"
          >
            当前草稿还未发送消息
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

        <p className="mt-2 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
          草稿里已有未发送的资源或操作内容。保留后会生成一个会话并出现在左侧“最近”中；
          {hasLocalTerminal
            ? '丢弃会关闭当前草稿的本地终端并清理临时目录。'
            : '丢弃会关闭当前草稿的终端并清理临时目录。'}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 rounded-xl px-3.5 text-[13.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onDiscard}
            className="h-9 rounded-xl bg-[var(--status-err-bg)] px-3.5 text-[13.5px] font-medium text-[var(--status-err-ink)] transition-opacity hover:opacity-90"
          >
            丢弃并清理
          </button>
          <button
            type="button"
            onClick={onKeep}
            className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
          >
            保留为会话
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
