import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import type { MessagePart } from '@shared/types'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import {
  ActivityRingIcon,
  AuditShieldIcon,
  CheckIcon,
  CloseIcon
} from './Icons'

export type SecretRequestPart = Extract<MessagePart, { type: 'secret-request' }>

const PURPOSE_LABELS: Record<NonNullable<SecretRequestPart['purpose']>, string> = {
  ssh_password: 'SSH 登录密码',
  generic: '密码'
}

function purposeLabel(part: SecretRequestPart): string {
  return PURPOSE_LABELS[part.purpose ?? 'ssh_password']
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
              {part.title?.trim() || '安全密码输入'}
            </span>
            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-secondary)]">
              {purposeLabel(part)}
            </span>
          </div>
          <div className="mt-0.5 text-[13px] font-medium leading-snug text-[var(--ink-primary)]">
            {part.question}
          </div>
          {(part.hostAlias || part.username) && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
              {part.hostAlias && <span>主机：{part.hostAlias}</span>}
              {part.username && <span className="font-mono">账号：{part.username}</span>}
            </div>
          )}
          <div className="mt-1.5 text-[11.5px] leading-snug text-[var(--ink-secondary)]">
            {provided
              ? '已安全提供。密码未返回给 Agent，也未写入会话记录、数据库或日志。'
              : pending
                ? '等待在弹出的安全密码框中输入。'
                : part.status === 'expired'
                  ? '请求已过期，请让 Agent 重新发起。'
                  : '已取消，未提供密码。'}
          </div>
        </div>
      </div>
    </div>
  )
}

interface SecretPromptModalProps {
  part: SecretRequestPart | null
  onSubmit: (value: string) => Promise<{ accepted: boolean; error?: string }>
  onCancel: () => Promise<{ accepted: boolean; error?: string }> | void
}

export function SecretPromptModal({ part, onSubmit, onCancel }: SecretPromptModalProps) {
  const overlayZIndex = useOverlayZIndex(Boolean(part))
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
        .catch(() => setError('取消失败，请重试。'))
        .finally(() => setBusy(null))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onCancel, part])

  if (!part || overlayZIndex === null) return null

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (value.length === 0) {
      setError('请输入密码。')
      inputRef.current?.focus()
      return
    }
    setBusy('submit')
    setError(null)
    try {
      const result = await onSubmit(value)
      if (!result.accepted) {
        setError(result.error?.trim() || '提交失败，请重试。')
        setBusy(null)
        return
      }
      setValue('')
      setShowValue(false)
      setBusy(null)
    } catch {
      setError('提交失败，请重试。')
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
      setError('取消失败，请重试。')
      setBusy(null)
    }
  }

  const label = purposeLabel(part)
  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/35 p-4"
      style={{ zIndex: overlayZIndex }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-[430px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
            <AuditShieldIcon size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="text-[16px] font-semibold leading-snug text-[var(--ink-primary)]"
            >
              {part.title?.trim() || `输入${label}`}
            </h2>
            <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-[var(--ink-secondary)]">
              {part.question}
            </p>
            {(part.hostAlias || part.username) && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)]">
                {part.hostAlias && <span>主机：{part.hostAlias}</span>}
                {part.username && <span className="font-mono">账号：{part.username}</span>}
              </div>
            )}
          </div>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void handleCancel()}
            aria-label="取消密码输入"
            title="取消"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
          >
            <CloseIcon size={13} />
          </button>
        </div>

        <form className="mt-4" onSubmit={handleSubmit} autoComplete="off">
          <label
            htmlFor={`${titleId}-secret`}
            className="text-[12px] font-medium text-[var(--ink-secondary)]"
          >
            {label}
          </label>
          <div className="relative mt-1.5">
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
              placeholder={`请输入${label}`}
              className="h-10 w-full rounded-xl border border-[var(--border-control)] bg-[var(--bg-canvas)] pl-3 pr-16 text-[14px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => setShowValue((current) => !current)}
              className="absolute right-2 top-1/2 h-7 -translate-y-1/2 rounded-lg px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
            >
              {showValue ? '隐藏' : '显示'}
            </button>
          </div>

          <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
            密码仅通过本机主进程内存传给本次 SSH 连接，不会发送给 Agent，也不会写入会话、数据库、审计或调试日志。凭据
            在任务结束时自动清除，最长保留 5 分钟。
          </p>

          {error && (
            <p
              role="alert"
              className="mt-2 text-[12px] leading-snug text-[var(--status-err-ink)]"
            >
              {error}
            </p>
          )}

          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleCancel()}
              className="h-9 rounded-xl bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={Boolean(busy) || value.length === 0}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busy === 'submit' && <ActivityRingIcon size={12} />}
              <span>提供密码</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
