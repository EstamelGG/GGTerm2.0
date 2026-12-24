import { translate } from '@shared/i18n'
import { CloseIcon } from './Icons'

interface ShellErrorToastProps {
  message: string
  actionLabel?: string
  actionTitle?: string
  onAction?: () => void
  onDismiss: () => void
}

export function ShellErrorToast({
  message,
  actionLabel,
  actionTitle,
  onAction,
  onDismiss
}: ShellErrorToastProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-11 z-30 flex justify-center px-3">
      <div
        role="alert"
        aria-atomic="true"
        className="pointer-events-auto flex max-w-[min(560px,100%)] items-center gap-2 rounded-xl border border-[var(--status-err-dot)]/35 bg-[var(--status-err-bg)] px-3 py-2 text-[12px] leading-snug text-[var(--status-err-ink)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <span className="min-w-0 flex-1 break-words">{message}</span>
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            title={actionTitle}
            className="inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[11.5px] font-medium text-[var(--term-ink)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--status-err-dot)]"
          >
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label={translate("关闭错误提示")}
          title={translate("关闭错误提示")}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--status-err-dot)]"
        >
          <CloseIcon size={8} />
        </button>
      </div>
    </div>
  )
}
