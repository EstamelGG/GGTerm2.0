import { translate } from '@shared/i18n'
import { useEffect, useRef } from 'react'
import { MAX_REJECTION_REASON_LENGTH } from '@shared/approval-policy'
import { Collapse } from './Collapse'

interface RejectionFormProps {
  open: boolean
  disabled: boolean
  count?: number
  onCancel: () => void
  onConfirm: (reason?: string) => void
}

export function RejectionForm({ open, disabled, count = 1, onCancel, onConfirm }: RejectionFormProps) {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      if (!document.hasFocus()) return
      field.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  return (
    <Collapse open={open} durationMs={180} unmountWhenClosed>
      <form
        className="pt-2.5"
        onSubmit={event => {
          event.preventDefault()
          if (open && !disabled) onConfirm(field.current?.value.trim() || undefined)
        }}
      >
        <textarea
          ref={field}
          aria-label={translate("拒绝原因（选填）")}
          placeholder={translate("拒绝原因（选填），例如：只查看日志，不修改配置")}
          rows={2}
          maxLength={MAX_REJECTION_REASON_LENGTH}
          disabled={disabled}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onCancel()
            } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
          className="block w-full resize-none rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] leading-5 text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
        />
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11.5px] text-[var(--ink-secondary)]">{translate("原因会发给 Agent，请勿填写敏感信息")}</span>
          <button type="button" disabled={disabled} onClick={onCancel}
            className="rounded-lg px-3 py-1.5 text-[13px] hover:bg-[var(--bg-hover)]">{translate("取消")}</button>
          <button type="submit" disabled={disabled}
            className="rounded-lg bg-[var(--btn-solid-bg)] px-3 py-1.5 text-[13px] font-medium text-[var(--btn-solid-ink)] hover:bg-[var(--btn-solid-hover)] disabled:opacity-50">
            {count > 1 ? translate("确认拒绝（{0}）", { 0: count }) : translate("确认拒绝")}
          </button>
        </div>
      </form>
    </Collapse>
  )
}
