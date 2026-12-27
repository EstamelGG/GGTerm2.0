import type { ComponentPropsWithRef } from 'react'
import { ActivityRingIcon } from './Icons'

const variants = {
  primary: 'bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)] hover:bg-[var(--btn-solid-hover)]',
  danger: 'bg-[var(--status-err-bg)] text-[var(--status-err-ink)] hover:bg-[var(--status-err-bg-hover)]',
  subtle: 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]',
  ghost: 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]',
  outline: 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
}

type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: keyof typeof variants
  compact?: boolean
  loading?: boolean
}

const base = 'inline-flex shrink-0 items-center justify-center gap-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45'

export function Button({
  type = 'button',
  variant = 'subtle',
  compact = false,
  loading = false,
  disabled,
  className = '',
  children,
  ...props
}: ButtonProps) {
  const size = compact ? 'min-h-8 rounded-lg px-3' : 'min-h-9 rounded-xl px-4'
  return (
    <button
      {...props}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy']}
      className={`${base} ui-action-label ${size} ${variants[variant]} ${className}`}
    >
      {loading && <ActivityRingIcon size={12} />}
      {children}
    </button>
  )
}

type IconButtonProps = ComponentPropsWithRef<'button'> & { 'aria-label': string }

export function IconButton({ type = 'button', className = '', ...props }: IconButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={`${base} h-7 w-7 rounded-md ${variants.ghost} ${className}`}
    />
  )
}
