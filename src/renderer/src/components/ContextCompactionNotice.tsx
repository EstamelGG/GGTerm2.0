import { useId, useState } from 'react'
import { ChevronRight, FileStack } from 'lucide-react'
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

  const hasTokenDelta =
    typeof part.beforeTokens === 'number' && typeof part.afterTokens === 'number'
  const hasDetails = Boolean(
    part.summary?.trim() ||
      hasTokenDelta ||
      part.compactedMessageCount ||
      part.error?.trim()
  )

  const label =
    part.status === 'running'
      ? '正在压缩上下文…'
      : part.status === 'failed'
        ? '上下文压缩失败'
        : '上下文已自动压缩'

  const labelColor =
    part.status === 'failed' ? 'var(--status-err-ink)' : 'var(--ink-secondary)'

  const headerContent = (
    <>
      <span
        className={`relative z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border bg-[var(--bg-canvas)] ${
          part.status === 'failed'
            ? 'border-[var(--status-err-dot)] text-[var(--status-err-ink)]'
            : 'border-[var(--border-hairline)] text-[var(--ink-secondary)]'
        }`}
      >
        {part.status === 'running' ? (
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 animate-pulse rounded-full"
            style={{ backgroundColor: 'var(--accent)' }}
          />
        ) : (
          <FileStack size={12} strokeWidth={1.8} aria-hidden="true" />
        )}
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <span>{label}</span>
        {hasDetails && (
          <ChevronRight
            size={12}
            strokeWidth={1.9}
            aria-hidden="true"
            className={`shrink-0 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        )}
      </span>
    </>
  )

  return (
    <div className="context-compaction-notice">
      {hasDetails ? (
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          aria-controls={contentId}
          className="group inline-flex max-w-full items-center gap-2 rounded-lg py-0.5 text-left text-[13px] transition-colors hover:text-[var(--ink-primary)]"
          style={{ color: labelColor }}
        >
          {headerContent}
        </button>
      ) : (
        <div
          className="inline-flex max-w-full items-center gap-2 py-0.5 text-[13px]"
          style={{ color: labelColor }}
        >
          {headerContent}
        </div>
      )}

      {hasDetails && (
        <Collapse open={expanded} lightweight unmountWhenClosed>
          <div id={contentId} className="ml-7 pt-1.5">
            <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
              {(hasTokenDelta || part.compactedMessageCount) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {part.compactedMessageCount ? (
                    <span>已合并 {part.compactedMessageCount} 条较早消息</span>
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
                  <div className="mb-1 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                    压缩摘要
                  </div>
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
