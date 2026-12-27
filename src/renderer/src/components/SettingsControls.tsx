import { useId, type ReactNode } from 'react'
import { AlertCircle } from 'lucide-react'

export function SectionHeader({ title, description }: { title: string; description?: string }) {
  return (
    <header className="mb-7">
      <h1 className="ui-page-title text-[var(--ink-primary)]">{title}</h1>
      {description && <p className="ui-subtitle mt-1.5 text-[var(--ink-secondary)]">{description}</p>}
    </header>
  )
}

export function SettingGroup({
  label,
  searchName,
  action,
  className = '',
  children
}: {
  label: string
  searchName?: string
  action?: ReactNode
  className?: string
  children: ReactNode
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} data-setting-name={searchName} className={className}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 id={headingId} data-setting-title className="ui-section-title text-[var(--ink-secondary)]">{label}</h2>
        {action}
      </div>
      <div className="border-t border-[var(--border-hairline)]">{children}</div>
    </section>
  )
}

export function SettingRow({
  title,
  searchName,
  description,
  htmlFor,
  children
}: {
  title: ReactNode
  searchName?: string
  description?: ReactNode
  htmlFor?: string
  children: ReactNode
}) {
  const Title = htmlFor ? 'label' : 'div'
  return (
    <div
      data-setting-name={searchName ?? (typeof title === 'string' ? title : undefined)}
      className="flex flex-col gap-3 border-b border-[var(--border-hairline)] py-4 @[540px]:flex-row @[540px]:items-center @[540px]:justify-between @[540px]:gap-8"
    >
      <div className="min-w-0 @[540px]:max-w-[360px]">
        <Title htmlFor={htmlFor} className="ui-field-label block text-[var(--ink-primary)]">
          <span data-setting-title className="inline-block">{title}</span>
        </Title>
        {description && <div className="ui-help-text mt-1 text-[var(--ink-secondary)]">{description}</div>}
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2 @[540px]:max-w-[60%] @[540px]:justify-end">
        {children}
      </div>
    </div>
  )
}

// Native radios provide one tab stop per setting and arrow-key navigation.
export function SettingChoices<Option extends { value: string; label: string; description?: string }>({
  label,
  value,
  options,
  onChange,
  disabled = false
}: {
  label: string
  value: string
  options: readonly Option[]
  onChange: (option: Option) => void
  disabled?: boolean
}) {
  const name = useId()
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex max-w-full flex-wrap gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5"
    >
      {options.map((option) => (
        <label key={option.value} title={option.description} className="min-w-0 flex-auto">
          <input
            type="radio"
            className="peer sr-only"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option)}
            disabled={disabled}
          />
          <span className="ui-action-label flex min-h-7 cursor-pointer items-center justify-center rounded-lg px-2.5 text-center text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] peer-checked:bg-[var(--bg-active)] peer-checked:text-[var(--ink-primary)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)] peer-disabled:cursor-wait peer-disabled:opacity-50">
            {option.label}
          </span>
        </label>
      ))}
    </div>
  )
}

export function SettingNotice({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  const tone = warning
    ? 'border-[var(--border-hairline)] bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]'
    : 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
  return (
    <div
      role={warning ? 'status' : 'alert'}
      className={`ui-feedback flex w-full items-start gap-2 rounded-xl border px-3 py-2.5 ${tone}`}
    >
      <AlertCircle size={14} className="mt-0.5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </div>
  )
}

export function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors disabled:cursor-wait disabled:opacity-50 ${
        checked
          ? 'border-[var(--accent)] bg-[var(--accent)]'
          : 'border-[var(--border-control)] bg-[var(--border-control)]'
      }`}
    >
      <span
        className="block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform"
        style={{ transform: checked ? 'translateX(19px)' : 'translateX(3px)' }}
      />
    </button>
  )
}
