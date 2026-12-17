import { useId, useState } from 'react'
import { ChevronRight, Terminal } from 'lucide-react'
import type { MessagePart } from '@shared/types'
import { CheckIcon, CloseIcon } from './Icons'

type ExecutionBadgePart = Extract<MessagePart, { type: 'execution-badge' }>
type ApprovalRequestPart = Extract<MessagePart, { type: 'approval-request' }>

export type ProcessTraceEntry =
  | { kind: 'execution'; part: ExecutionBadgePart }
  | { kind: 'approval'; part: ApprovalRequestPart }

interface ProcessTraceProps {
  entries: ProcessTraceEntry[]
  onOpenAuditDrawer: (hostId?: string) => void
}

function entryStatus(entry: ProcessTraceEntry): 'completed' | 'failed' | 'rejected' {
  if (entry.kind === 'execution') {
    return entry.part.status === 'completed' ? 'completed' : 'failed'
  }
  if (entry.part.status === 'rejected') return 'rejected'
  return entry.part.status === 'failed' ? 'failed' : 'completed'
}

function statusLabel(status: ReturnType<typeof entryStatus>): string {
  if (status === 'failed') return '执行失败'
  if (status === 'rejected') return '已拒绝'
  return '已执行'
}

export function ProcessTrace({ entries, onOpenAuditDrawer }: ProcessTraceProps) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()

  const failedCount = entries.filter((entry) => entryStatus(entry) === 'failed').length
  const rejectedCount = entries.filter((entry) => entryStatus(entry) === 'rejected').length
  const hasFailure = failedCount > 0 || rejectedCount > 0

  let label = '运行了命令'
  if (entries.length > 1) {
    label = `已运行 ${entries.length} 条命令`
  } else if (entries.length === 1) {
    const status = entryStatus(entries[0]!)
    if (status === 'failed') label = '命令执行失败'
    if (status === 'rejected') label = '已拒绝命令'
  }

  return (
    <div className="process-trace">
      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        aria-controls={contentId}
        className="inline-flex max-w-full items-center gap-2 rounded-lg py-0.5 text-left text-[13px] transition-colors"
        style={{
          color: hasFailure ? 'var(--status-err-ink)' : 'var(--ink-secondary)'
        }}
      >
        <Terminal size={13} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
        <span>{label}</span>
        {failedCount > 0 && (
          <span className="text-[11.5px] opacity-80">{failedCount} 条失败</span>
        )}
        {rejectedCount > 0 && (
          <span className="text-[11.5px] opacity-80">{rejectedCount} 条拒绝</span>
        )}
        <ChevronRight
          size={12}
          strokeWidth={1.9}
          aria-hidden="true"
          className={`shrink-0 transition-transform duration-150 ${
            expanded ? 'rotate-90' : ''
          }`}
        />
      </button>

      {expanded && (
        <div
          id={contentId}
          className="mt-1.5 space-y-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1.5"
        >
          {entries.map((entry) => {
            const status = entryStatus(entry)
            const { part } = entry
            const hostId = entry.kind === 'approval' ? entry.part.hostId : undefined
            const reason =
              entry.kind === 'approval'
                ? entry.part.reason
                : undefined
            const resultSummary =
              entry.kind === 'approval' ? entry.part.resultSummary : undefined

            return (
              <button
                key={part.id}
                type="button"
                onClick={() => onOpenAuditDrawer(hostId)}
                className="flex w-full flex-col gap-1 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {status === 'completed' ? (
                    <CheckIcon
                      size={12}
                      className="shrink-0 text-[var(--status-ok-dot)]"
                    />
                  ) : (
                    <CloseIcon
                      size={12}
                      className="shrink-0"
                      style={{
                        color:
                          status === 'rejected'
                            ? 'var(--ink-secondary)'
                            : 'var(--status-err-dot)'
                      }}
                    />
                  )}
                  <span
                    className="shrink-0 text-[12px]"
                    style={{
                      color:
                        status === 'failed'
                          ? 'var(--status-err-ink)'
                          : 'var(--ink-secondary)'
                    }}
                  >
                    {statusLabel(status)}
                  </span>
                  <code
                    title={part.command}
                    className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-[var(--ink-primary)]"
                  >
                    {part.command}
                  </code>
                  <span className="shrink-0 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                    {part.hostAlias}
                  </span>
                </div>
                {(reason || resultSummary) && (
                  <div className="pl-5 text-[12px] leading-snug text-[var(--ink-secondary)]">
                    {resultSummary || reason}
                  </div>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
