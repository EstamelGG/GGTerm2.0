import { translate } from '@shared/i18n'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { MessagePart } from '@shared/types'
import {
  ActivityRingIcon,
  AuditShieldIcon,
  CheckIcon,
  CloseIcon
} from './Icons'

export type SecretRequestPart = Extract<MessagePart, { type: 'secret-request' }>

function getPurposeLabel(purpose: NonNullable<SecretRequestPart['purpose']>): string {
  switch (purpose) {
    case 'ssh_password':
      return translate("SSH 登录密码")
    case 'generic':
      return translate("密码")
  }
}

function purposeLabel(part: SecretRequestPart): string {
  return getPurposeLabel(part.purpose ?? 'ssh_password')
}

export function SecretRequestCard({ part }: { part: SecretRequestPart }) {
  const provided = part.status === 'provided'
  const pending = part.status === 'pending'
  return (
    <div
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5"
      style={{ boxShadow: 'var(--shadow-inline-card)' }}
    >
      <div className="flex items-start gap-2">
        <span
          className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
            provided
              ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
              : pending
                ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
          }`}
        >
          {provided ? (
            <CheckIcon size={13} />
          ) : pending ? (
            <AuditShieldIcon size={12} />
          ) : (
            <CloseIcon size={12} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {part.title?.trim() || translate("安全密码输入")}
            </span>
          </div>
          <div className="mt-0.5 text-[13px] font-medium leading-snug text-[var(--ink-primary)]">
            {part.question}
          </div>
          {!provided && (
            <div className="mt-1.5 text-[11.5px] leading-snug text-[var(--ink-secondary)]">
              {pending
                ? translate("等待在下方输入面板中输入。")
                : part.status === 'expired'
                  ? translate("请求已过期，请让 Agent 重新发起。")
                  : translate("已取消，未提供密码。")}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

interface SecretPromptPanelProps {
  part: SecretRequestPart | null
  onSubmit: (value: string) => Promise<{ accepted: boolean; error?: string }>
  onCancel: () => Promise<{ accepted: boolean; error?: string }> | void
}

export function SecretPromptPanel({ part, onSubmit, onCancel }: SecretPromptPanelProps) {
  const titleId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  const [showValue, setShowValue] = useState(false)
  const [busy, setBusy] = useState<'submit' | 'cancel' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const partId = part?.id ?? null

  useEffect(() => {
    setValue('')
    setShowValue(false)
    setBusy(null)
    setError(null)
    if (!partId) return
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [partId])

  useEffect(() => {
    if (!part) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy) return
      event.preventDefault()
      setBusy('cancel')
      setError(null)
      Promise.resolve(onCancel())
        .catch(() => setError(translate("取消失败，请重试。")))
        .finally(() => setBusy(null))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onCancel, part])

  if (!part) return null

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (value.length === 0) {
      setError(translate("请输入密码。"))
      inputRef.current?.focus()
      return
    }
    setBusy('submit')
    setError(null)
    try {
      const result = await onSubmit(value)
      if (!result.accepted) {
        setError(result.error?.trim() || translate("提交失败，请重试。"))
        setBusy(null)
        return
      }
      setValue('')
      setShowValue(false)
      setBusy(null)
    } catch {
      setError(translate("提交失败，请重试。"))
      setBusy(null)
    }
  }

  const handleCancel = async () => {
    if (busy) return
    setBusy('cancel')
    setError(null)
    try {
      await onCancel()
      setValue('')
      setShowValue(false)
      setBusy(null)
    } catch {
      setError(translate("取消失败，请重试。"))
      setBusy(null)
    }
  }

  const label = purposeLabel(part)
  return (
    <div className="shrink-0 px-3 pb-2 @[480px]:px-6">
      <div
        aria-labelledby={titleId}
        className="conversation-card-enter mx-auto w-full max-w-[700px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
        style={{ boxShadow: 'var(--shadow-inline-card)' }}
      >
        <div className="flex items-start gap-2">
          <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
            <AuditShieldIcon size={13} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-h-6 items-center justify-between gap-2">
              <h2
                id={titleId}
                className="min-w-0 truncate text-[13px] font-medium leading-snug text-[var(--ink-primary)]"
              >
                {part.title?.trim() || translate("输入{0}", { 0: label })}
              </h2>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handleCancel()}
                aria-label={translate("取消密码输入")}
                title={translate("取消")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                <CloseIcon size={12} />
              </button>
            </div>
            <p className="mt-0.5 whitespace-pre-line text-[12.5px] leading-snug text-[var(--ink-secondary)]">
              {part.question}
            </p>
          </div>
        </div>

        <form className="mt-2.5" onSubmit={handleSubmit} autoComplete="off">
          <label
            htmlFor={`${titleId}-secret`}
            className="text-[12px] font-medium text-[var(--ink-secondary)]"
          >
            {label}
          </label>
          <div className="relative mt-1">
            <input
              ref={inputRef}
              id={`${titleId}-secret`}
              type={showValue ? 'text' : 'password'}
              value={value}
              onChange={(event) => {
                setValue(event.target.value)
                if (error) setError(null)
              }}
              disabled={Boolean(busy)}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              placeholder={translate("请输入{0}", { 0: label })}
              className="h-9 w-full rounded-xl border border-[var(--border-control)] bg-[var(--bg-canvas)] pl-3 pr-16 text-[13.5px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => setShowValue((current) => !current)}
              className="absolute right-2 top-1/2 h-7 -translate-y-1/2 rounded-lg px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
            >
              {showValue ? translate("隐藏") : translate("显示")}
            </button>
          </div>

          {error && (
            <p
              role="alert"
              className="mt-2 text-[12px] leading-snug text-[var(--status-err-ink)]"
            >
              {error}
            </p>
          )}

          <div className="mt-2.5 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleCancel()}
              className="inline-flex h-8 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >{translate("取消")}</button>
            <button
              type="submit"
              disabled={Boolean(busy) || value.length === 0}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busy === 'submit' && <ActivityRingIcon size={12} />}
              <span>{translate("提供密码")}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
