import { translate } from '@shared/i18n'
import { useEffect, useId, useState, type FormEvent } from 'react'
import type {
  UserChoiceResponsePayload,
  UserChoiceResponseResult
} from '@shared/ipc'
import type { MessagePart } from '@shared/types'
import {
  ActivityRingIcon,
  ArrowUpIcon,
  CheckIcon,
  CloseIcon,
  ListStatusIcon
} from './Icons'

type UserChoicePart = Extract<MessagePart, { type: 'user-choice-request' }>

interface UserChoiceCardProps {
  part: UserChoicePart
  onRespond: (
    payload: UserChoiceResponsePayload
  ) => Promise<UserChoiceResponseResult> | UserChoiceResponseResult
}

const MAX_CUSTOM_ANSWER_CHARS = 2_000

export function UserChoiceCard({ part, onRespond }: UserChoiceCardProps) {
  const inputId = useId()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [customText, setCustomText] = useState('')
  const pending = part.status === 'pending'
  const answered = part.status === 'answered'
  const otherLabel = part.otherLabel?.trim() || translate("其他")

  useEffect(() => {
    if (!pending) {
      setBusy(null)
      setError(null)
    }
  }, [part.id, pending])

  useEffect(() => {
    setBusy(null)
    setError(null)
    setCustomText('')
  }, [part.id])

  const submit = async (payload: UserChoiceResponsePayload, key: string) => {
    if (busy || !pending) return
    setBusy(key)
    setError(null)
    try {
      const result = await onRespond(payload)
      if (!result.accepted) {
        setBusy(null)
        setError(result.error?.trim() || translate("提交失败，请重试。"))
      }
    } catch {
      setBusy(null)
      setError(translate("提交失败，请重试。"))
    }
  }

  const handleCustomSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = customText.trim()
    if (!trimmed || busy || !pending) return
    void submit({ customText: trimmed }, 'custom')
  }

  return (
    <div
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5"
      style={{ boxShadow: 'var(--shadow-inline-card)' }}
    >
      <div className="flex items-start gap-2">
        <span
          className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
            answered
              ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
              : part.status === 'cancelled'
                ? 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                : 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
          }`}
        >
          {answered ? (
            <CheckIcon size={13} />
          ) : part.status === 'cancelled' ? (
            <CloseIcon size={12} />
          ) : (
            <ListStatusIcon size={12} />
          )}
        </span>

        <div className="min-w-0 flex-1">
          {part.title?.trim() && (
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {part.title.trim()}
            </span>
          )}

          <div
            className={`${part.title?.trim() ? 'mt-0.5' : ''} text-[13px] font-medium leading-snug text-[var(--ink-primary)]`}
          >
            {part.question}
          </div>

          {part.status === 'answered' && part.answer ? (
            <div className="mt-2 inline-flex max-w-full items-start gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12.5px] leading-snug text-[var(--ink-primary)]">
              <CheckIcon
                size={13}
                className="mt-[2px] shrink-0 text-[var(--status-ok-dot)]"
              />
              <span className="min-w-0 break-words">
                {part.isCustom ? translate("{0}：", { 0: otherLabel }) : ''}
                {part.answer}
              </span>
            </div>
          ) : part.status === 'cancelled' ? (
            <div className="mt-1.5 text-[12px] text-[var(--ink-secondary)]">{translate("未作选择，已失效")}</div>
          ) : (
            <div
              role="group"
              aria-label={part.question}
              className="mt-2 overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
            >
              <div className="divide-y divide-[var(--border-hairline)]">
                {part.options.map((option) => {
                  const active = busy === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void submit({ selectedOptionId: option.id }, option.id)
                      }
                      className="group/choice flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--accent-soft-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] disabled:cursor-wait disabled:opacity-55"
                    >
                      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-[var(--border-control)] bg-[var(--bg-elevated)] text-[var(--accent-link)]">
                        {active ? (
                          <ActivityRingIcon size={9} />
                        ) : (
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] opacity-0 transition-opacity group-hover/choice:opacity-100" />
                        )}
                      </span>
                      <span className={part.hostTargetChoice ? 'flex min-w-0 flex-1 flex-col items-start [overflow-wrap:anywhere]' : 'flex min-w-0 flex-1 items-center gap-2'}>
                        <span className={`${part.hostTargetChoice ? 'max-w-full' : 'max-w-[55%] shrink-0 truncate'} text-[12.5px] font-medium leading-5 text-[var(--ink-primary)]`}>
                          {option.label}
                        </span>
                        {option.description && (
                          <span
                            className={`${part.hostTargetChoice ? 'max-w-full' : 'min-w-0 flex-1 truncate'} text-[11.5px] leading-5 text-[var(--ink-secondary)]`}
                          >
                            {option.description}
                          </span>
                        )}
                        {option.recommended && (
                          <span className="shrink-0 rounded-full bg-[var(--accent-soft-bg)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-soft-ink)]">{translate("推荐")}</span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>

              {part.allowOther && (
                <form
                  onSubmit={handleCustomSubmit}
                  className="flex items-center gap-2 border-t border-[var(--border-hairline)] px-2.5 py-1 transition-colors focus-within:bg-[var(--bg-subtle)]"
                >
                  <label
                    htmlFor={inputId}
                    className="shrink-0 text-[11.5px] font-medium text-[var(--ink-secondary)]"
                  >
                    {otherLabel}
                  </label>
                  <input
                    id={inputId}
                    type="text"
                    value={customText}
                    maxLength={MAX_CUSTOM_ANSWER_CHARS}
                    disabled={Boolean(busy)}
                    onChange={(event) => {
                      setCustomText(event.target.value)
                      if (error) setError(null)
                    }}
                    placeholder={translate("输入答案…")}
                    className="min-w-0 flex-1 bg-transparent py-1 text-[12.5px] leading-5 text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-secondary)]/65 disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={Boolean(busy) || customText.trim().length === 0}
                    aria-label={translate("提交{0}答案", { 0: otherLabel })}
                    title={translate("提交{0}答案", { 0: otherLabel })}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    {busy === 'custom' ? (
                      <ActivityRingIcon size={10} />
                    ) : (
                      <ArrowUpIcon size={11} />
                    )}
                  </button>
                </form>
              )}
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="mt-1.5 text-[11.5px] leading-snug text-[var(--status-err-ink)]"
            >
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
