import { getLanguage, translate } from '@shared/i18n'
import type { ReactNode } from 'react'
import { ActivityRingIcon, ChevronRightIcon } from './Icons'

export type TaskStatusTone = 'running' | 'success' | 'warning' | 'error' | 'neutral'

const TASK_STATUS_TONE_CLASSES: Record<TaskStatusTone, string> = {
  running: 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]',
  success: 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]',
  warning: 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]',
  error: 'bg-[var(--status-err-bg)] text-[var(--status-err-ink)]',
  neutral: 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
}

function formatTaskStartedAt(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '--'
  const current = new Date(now)
  const time = date.toLocaleTimeString(getLanguage(), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  if (
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate()
  ) {
    return time
  }
  if (date.getFullYear() === current.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()} ${time}`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${time}`
}

export function TaskStatusChip({
  tone,
  icon,
  children
}: {
  tone: TaskStatusTone
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-medium ${TASK_STATUS_TONE_CLASSES[tone]}`}
    >
      {icon}
      {children}
    </span>
  )
}

export function TaskDetailHeader({
  icon,
  title,
  subtitle,
  status,
  subtitleClassName = 'text-[12px]'
}: {
  icon: ReactNode
  title: string
  subtitle: string
  status: ReactNode
  subtitleClassName?: string
}) {
  return (
    <header className="flex shrink-0 items-center gap-3 px-1.5 pb-3">
      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)] shadow-[var(--shadow-inline-card)]">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0">
            <h1
              title={title}
              className="truncate text-[16px] font-semibold leading-6 tracking-[-0.01em] text-[var(--ink-primary)]"
            >
              {title}
            </h1>
            <p
              title={subtitle}
              className={`mt-0.5 truncate text-[var(--ink-secondary)] ${subtitleClassName}`}
            >
              {subtitle}
            </p>
          </div>
          {status}
        </div>
      </div>
    </header>
  )
}

export function TaskCollectionView({
  title,
  description,
  activeCount,
  activeLabel = translate("运行中"),
  notice,
  emptyState,
  children
}: {
  title: string
  description: string
  activeCount: number
  activeLabel?: string
  notice?: ReactNode
  emptyState?: ReactNode
  children?: ReactNode
}) {
  if (emptyState) {
    return (
      <div className="@container mx-auto flex h-full min-h-0 w-full max-w-[760px] flex-col px-3.5 py-4 @[520px]:px-5 @[520px]:py-5">
        {notice}
        {emptyState}
      </div>
    )
  }

  return (
    <div className="@container mx-auto w-full max-w-[760px] px-3.5 py-4 @[520px]:px-5 @[520px]:py-5">
      {notice}
      <header className="mb-4 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[19px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
            {title}
          </h1>
          <p className="mt-1 text-[12.5px] text-[var(--ink-secondary)]">
            {description}
          </p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
            activeCount > 0
              ? 'border-[var(--accent)]/25 bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
          }`}
        >
          {activeCount > 0 && <ActivityRingIcon size={11} />}
          {activeCount} {activeLabel}
        </span>
      </header>
      {children}
    </div>
  )
}

export function TaskCollectionEmptyState({
  icon,
  title,
  description
}: {
  icon: ReactNode
  title: string
  description: string
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-10">
      <div className="max-w-[290px] text-center">
        <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
          {icon}
        </span>
        <h2 className="mt-3 text-[15px] font-semibold text-[var(--ink-primary)]">
          {title}
        </h2>
        <p className="mt-1 text-[12.5px] leading-5 text-[var(--ink-secondary)]">
          {description}
        </p>
      </div>
    </div>
  )
}

export function TaskCollectionSection({
  title,
  count,
  children
}: {
  title: string
  count: number
  children: ReactNode
}) {
  return (
    <section className="mb-5 last:mb-0">
      <div className="mb-2 flex items-center justify-between px-0.5">
        <h2 className="text-[12px] font-semibold text-[var(--ink-secondary)]">
          {title}
        </h2>
        <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
          {count}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 @[680px]:grid-cols-2">
        {children}
      </div>
    </section>
  )
}

export function TaskCard({
  onOpen,
  openLabel,
  icon,
  title,
  subtitle,
  status,
  startedAt,
  highlighted = false,
  footerLeft,
  footerRight,
  children
}: {
  onOpen: () => void
  openLabel: string
  icon: ReactNode
  title: string
  subtitle: string
  status: ReactNode
  startedAt: number
  highlighted?: boolean
  footerLeft: ReactNode
  footerRight?: ReactNode
  children?: ReactNode
}) {
  const startedDate = new Date(startedAt)
  const validStartedAt = !Number.isNaN(startedDate.getTime())
  return (
    <article
      className={`group relative w-full overflow-hidden rounded-2xl border bg-[var(--bg-elevated)] shadow-[var(--shadow-inline-card)] transition-[border-color,background-color,box-shadow] duration-150 hover:border-[var(--accent)] hover:shadow-[var(--shadow-composer)] ${
        highlighted
          ? 'border-[var(--accent)]/35'
          : 'border-[var(--border-hairline)]'
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={openLabel}
        className="absolute inset-0 z-10 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
      />
      <div className="pointer-events-none relative z-20 p-3.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            {icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-start justify-between gap-2">
              <span className="min-w-0">
                <span
                  title={title}
                  className="block truncate text-[14px] font-semibold leading-5 text-[var(--ink-primary)]"
                >
                  {title}
                </span>
                <span
                  title={subtitle}
                  className="mt-0.5 block truncate text-[11.5px] leading-4 text-[var(--ink-secondary)]"
                >
                  {subtitle}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                {status}
                <time
                  dateTime={validStartedAt ? startedDate.toISOString() : undefined}
                  title={
                    validStartedAt
                      ? translate("发起时间：{0}", { 0: startedDate.toLocaleString(getLanguage(), { hour12: false }) })
                      : undefined
                  }
                  className="whitespace-nowrap font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]"
                >{(translate("发起") + " ")}{formatTaskStartedAt(startedAt)}
                </time>
              </span>
            </span>
          </span>
        </div>

        {children}

        <div className="mt-3 flex min-w-0 items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-[11px] text-[var(--ink-secondary)]">
          <div className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap">
            {footerLeft}
          </div>
          {footerRight}
          <ChevronRightIcon
            size={12}
            className="shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
          />
        </div>
      </div>
    </article>
  )
}
