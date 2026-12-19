import { useEffect, useId, useState } from 'react'
import { CheckIcon, ChevronDownIcon, CopyIcon, PolicyOctagonIcon } from './Icons'
import { Collapse } from './Collapse'

export interface PendingApprovalItem {
  partId: string
  messageId: string
  toolCallId: string
  command: string
  hostAlias: string
  hostId?: string
  summary?: string
  reason?: string
}

interface PendingApprovalPanelProps {
  approvals: PendingApprovalItem[]
  decidingToolCalls: Set<string>
  batchDeciding: boolean
  copiedId: string | null
  onSingleDecide: (
    messageId: string,
    toolCallId: string,
    decision: 'approve' | 'reject'
  ) => Promise<void> | void
  onBatchDecide: (decision: 'approve' | 'reject') => Promise<void> | void
  onCopyCommand: (partId: string, command: string) => void
  onOpenHostShell: (hostId: string) => void
}

export function PendingApprovalPanel({
  approvals,
  decidingToolCalls,
  batchDeciding,
  copiedId,
  onSingleDecide,
  onBatchDecide,
  onCopyCommand,
  onOpenHostShell
}: PendingApprovalPanelProps) {
  const [collapsed, setCollapsed] = useState(false)
  const contentId = useId()

  useEffect(() => {
    if (approvals.length === 0) setCollapsed(false)
  }, [approvals.length])

  if (approvals.length === 0) return null
  const hasMultiple = approvals.length > 1
  const firstApproval = approvals[0]
  const firstApprovalDeciding =
    firstApproval !== undefined &&
    (decidingToolCalls.has(firstApproval.toolCallId) || batchDeciding)
  const collapsedHint =
    firstApproval?.summary?.trim() || firstApproval?.command.trim() || ''
  const collapseButton = (
    <button
      type="button"
      onClick={() => setCollapsed((value) => !value)}
      aria-expanded={!collapsed}
      aria-controls={contentId}
      aria-label={collapsed ? '展开审批卡' : '折叠审批卡'}
      title={collapsed ? '展开审批卡' : '折叠审批卡'}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
    >
      <ChevronDownIcon
        size={14}
        className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? '-rotate-90' : ''
        }`}
      />
    </button>
  )

  return (
    <div className="shrink-0 px-3 pb-2 @[480px]:px-6">
      <div
        className="conversation-card-enter mx-auto w-full max-w-[700px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        {hasMultiple ? (
          <div className="flex items-center justify-between gap-3 pb-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--warning-bg)] text-[var(--warning-ink)]">
                <PolicyOctagonIcon size={14} />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                  有 {approvals.length} 项操作等待审批
                </div>
                <div className="truncate text-[11.5px] text-[var(--ink-secondary)]">
                  批量批准后将并行执行
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={batchDeciding}
                onClick={() => void onBatchDecide('reject')}
                className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                全部拒绝
              </button>
              <button
                type="button"
                disabled={batchDeciding}
                onClick={() => void onBatchDecide('approve')}
                className="inline-flex h-7 items-center whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
              >
                全部批准（{approvals.length}）
              </button>
              {collapseButton}
            </div>
          </div>
        ) : (
          <div className="flex min-h-7 items-center justify-between gap-2 pb-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--warning-bg)] text-[var(--warning-ink)]">
                <PolicyOctagonIcon size={13} />
              </span>
              <span className="shrink-0 text-[13px] font-medium text-[var(--ink-primary)]">
                需要你的批准
              </span>
              {collapsed && collapsedHint && (
                <span
                  className="min-w-0 truncate text-[12px] text-[var(--ink-secondary)]"
                  title={collapsedHint}
                >
                  {collapsedHint}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!collapsed && (
                <span className="text-[11.5px] text-[var(--ink-secondary)]">
                  确认后将执行该操作
                </span>
              )}
              {collapsed && firstApproval && (
                <>
                  <button
                    type="button"
                    disabled={firstApprovalDeciding}
                    onClick={() =>
                      void onSingleDecide(
                        firstApproval.messageId,
                        firstApproval.toolCallId,
                        'reject'
                      )
                    }
                    className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    disabled={firstApprovalDeciding}
                    onClick={() =>
                      void onSingleDecide(
                        firstApproval.messageId,
                        firstApproval.toolCallId,
                        'approve'
                      )
                    }
                    className="inline-flex h-7 items-center whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[12px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                  >
                    批准
                  </button>
                </>
              )}
              {collapseButton}
            </div>
          </div>
        )}

        <Collapse open={!collapsed} durationMs={300}>
          <div
            id={contentId}
            className={`space-y-2 ${
              hasMultiple ? 'max-h-[min(38vh,360px)] overflow-y-auto pr-1' : ''
            }`}
          >
            {approvals.map((approval) => {
              const isDeciding =
                decidingToolCalls.has(approval.toolCallId) || batchDeciding
              return (
                <div
                  key={approval.toolCallId}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 p-3"
                >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ink-primary)]">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                    等待确认
                  </span>
                  {approval.hostId ? (
                    <button
                      type="button"
                      onClick={() => onOpenHostShell(approval.hostId!)}
                      className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                    >
                      {approval.hostAlias}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-secondary)]">
                      {approval.hostAlias}
                    </span>
                  )}
                </div>

                {approval.summary && (
                  <div
                    className="mt-2 truncate text-[13px] font-medium text-[var(--ink-primary)]"
                    title={approval.summary}
                  >
                    {approval.summary}
                  </div>
                )}

                <div
                  className={`${approval.summary ? 'mt-1.5' : 'mt-2'} flex items-start justify-between gap-2 rounded-lg bg-[var(--bg-subtle)] px-3 py-2`}
                >
                  <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-[var(--ink-primary)]">
                    {approval.command}
                  </code>
                  <button
                    type="button"
                    onClick={() => onCopyCommand(approval.partId, approval.command)}
                    aria-label="复制待确认命令"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {copiedId === approval.partId ? (
                      <CheckIcon size={13} />
                    ) : (
                      <CopyIcon size={13} />
                    )}
                  </button>
                </div>

                {approval.reason && (
                  <p className="mt-2 text-[12px] leading-snug text-[var(--ink-secondary)]">
                    {approval.reason}
                  </p>
                )}

                <div className="mt-2.5 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isDeciding}
                    onClick={() =>
                      void onSingleDecide(
                        approval.messageId,
                        approval.toolCallId,
                        'reject'
                      )
                    }
                    className="rounded-lg bg-[var(--bg-subtle)] px-3 py-1.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    disabled={isDeciding}
                    onClick={() =>
                      void onSingleDecide(
                        approval.messageId,
                        approval.toolCallId,
                        'approve'
                      )
                    }
                    className="rounded-lg bg-[var(--btn-solid-bg)] px-3 py-1.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                  >
                    批准
                  </button>
                </div>
                </div>
              )
            })}
          </div>
        </Collapse>
      </div>
    </div>
  )
}
