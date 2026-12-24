import { translate } from '@shared/i18n'
import { useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { MessagePart } from '@shared/types'
import { Collapse } from './Collapse'

type ContextCompactionPart = Extract<MessagePart, { type: 'context-compaction' }>

interface ContextCompactionNoticeProps {
  part: ContextCompactionPart
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}K`
  return String(value)
}

export function ContextCompactionNotice({ part }: ContextCompactionNoticeProps) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()

  const completed = part.status === 'completed'
  const hasTokenDelta = completed &&
    typeof part.beforeTokens === 'number' && typeof part.afterTokens === 'number'
  const count = completed ? part.compactedMessageCount : undefined
  const hasDetails = Boolean(part.summary?.trim() || hasTokenDelta || count || part.error?.trim())
  const label = {
    running: translate("正在压缩上下文 · 可能需要几分钟"),
    completed: part.manual ? translate("上下文已压缩") : translate("上下文已自动压缩"),
    failed: translate("上下文压缩失败"),
    stopped: translate("上下文压缩已停止")
  }[part.status]

  const header = (
    <>
      <svg
        viewBox="0 0 16 16"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        aria-hidden="true"
        className={`shrink-0 ${part.status === 'running' ? 'motion-safe:animate-pulse' : ''}`}
      >
        <path d="M2 3v8a3 3 0 0 0 3 3h1M14 13V5a3 3 0 0 0-3-3h-1M5.5 6.5h5M5.5 9.5h3" />
        <circle cx="2" cy="2.5" r=".8" fill="currentColor" />
        <circle cx="14" cy="13.5" r=".8" fill="currentColor" />
      </svg>
      <span>{label}</span>
    </>
  )
  const row = 'inline-flex max-w-full items-center gap-2 py-0.5 text-left text-[13px]'
  return (
    <div
      className={`context-compaction-notice ${part.status === 'failed' ? 'text-[var(--status-err-ink)]' : 'text-[var(--ink-secondary)]'}`}
    >
      <div
        role="status"
        aria-atomic="true"
        className={
          expanded
            ? 'sticky top-0 z-[21] -mx-1 flex bg-[var(--bg-canvas)] px-1'
            : 'flex'
        }
      >
        {hasDetails ? (
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            aria-controls={contentId}
            className={`${row} rounded-md transition-colors hover:text-[var(--ink-primary)]`}
          >
            {header}
            <ChevronRight
              size={12}
              aria-hidden="true"
              className={`shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          </button>
        ) : (
          <div className={row}>{header}</div>
        )}
      </div>

      {hasDetails && (
        <Collapse
          open={expanded}
          lightweight
          unmountWhenClosed
          allowOverflowWhenOpen
        >
          <div id={contentId} className="ml-5 pt-1.5">
            <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
              {(hasTokenDelta || count) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {count ? (
                    <span>{(translate("已合并") + " ")}{count}{(" " + translate("条较早消息"))}</span>
                  ) : null}
                  {hasTokenDelta ? (
                    <span className="tabular-nums">
                      {formatTokenCount(part.beforeTokens!)} →{' '}
                      {formatTokenCount(part.afterTokens!)} tokens
                    </span>
                  ) : null}
                </div>
              )}
              {part.error?.trim() ? (
                <p style={{ color: 'var(--status-err-ink)' }}>{part.error.trim()}</p>
              ) : null}
              {part.summary?.trim() ? (
                <div>
                  <div className="mb-1 text-[11.5px] font-medium text-[var(--ink-secondary)]">{translate("压缩摘要")}</div>
                  <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-[var(--ink-primary)]">
                    {part.summary.trim()}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </Collapse>
      )}
    </div>
  )
}
