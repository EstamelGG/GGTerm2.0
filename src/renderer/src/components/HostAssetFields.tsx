import { useId, type ComponentPropsWithRef, type ReactNode } from 'react'
import { Check, Eye, EyeOff } from 'lucide-react'
import { translate } from '@shared/i18n'
import { IconButton } from './Button'

type AssetPasswordFieldProps = ComponentPropsWithRef<'input'> & {
  label: string
  revealed: boolean
  onToggle?: () => void
}

export function AssetPasswordField({ label, revealed, onToggle, ...input }: AssetPasswordFieldProps) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="ui-field-label mb-1.5 block text-[var(--ink-primary)]">
        {label}
      </label>
      <div className="relative">
        <input
          {...input}
          id={id}
          type={revealed ? 'text' : 'password'}
          spellCheck={false}
          className={`ui-field-value h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-3 text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none ${onToggle ? 'pr-10' : 'pr-3'}`}
        />
        {onToggle && (
          <IconButton
            disabled={input.disabled}
            onClick={onToggle}
            aria-label={revealed ? translate("隐藏密码") : translate("显示密码")}
            className="absolute right-1 top-1/2 -translate-y-1/2"
          >
            {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
          </IconButton>
        )}
      </div>
    </div>
  )
}

export function AssetTransferError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <div role="alert" className="ui-feedback mt-3 rounded-xl border border-[var(--field-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-[var(--status-err-ink)] [overflow-wrap:anywhere]">
      {message}
    </div>
  )
}

export function AssetTransferSuccess({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2.5 rounded-xl border border-[var(--status-ok-dot)]/30 bg-[var(--status-ok-bg)] px-3 py-3 text-[var(--status-ok-ink)]">
      <Check size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <div className="ui-card-title">{title}</div>
        {children}
      </div>
    </div>
  )
}
