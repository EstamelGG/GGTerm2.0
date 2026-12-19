import { useId, useLayoutEffect, useState } from 'react'
import { CheckIcon, ChevronDownIcon, CopyIcon, PolicyOctagonIcon } from './Icons'
import { RejectionForm } from './RejectionForm'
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
  copiedId: string | null
  onDecide: (
    items: PendingApprovalItem[],
    decision: 'approve' | 'reject',
    rejectionReason?: string
  ) => Promise<void> | void
  onCopyCommand: (partId: string, command: string) => void
  onOpenHostShell: (hostId: string) => void
}

const EXIT_MS = 240

export function PendingApprovalPanel({
  approvals,
  decidingToolCalls,
  copiedId,
  onDecide,
  onCopyCommand,
  onOpenHostShell
}: PendingApprovalPanelProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [rejecting, setRejecting] = useState<PendingApprovalItem[]>([])
  const [rows, setRows] = useState(approvals)
  const contentId = useId()
  const visible = approvals.length > 0
  const liveIds = new Set(approvals.map(item => item.partId))
  const headerItems = visible ? approvals : rows
  const multiple = headerItems.length > 1
  const first = headerItems[0]
  const membership = JSON.stringify(approvals.map(item => item.partId))
  const collapsedHint = first?.summary?.trim() || first?.command.trim()
  const busy = approvals.some(item => decidingToolCalls.has(item.toolCallId))
  const batchReject = rejecting.length > 1

  // Keep resolved rows mounted briefly so an IPC update cannot cut off their exit.
  useLayoutEffect(() => {
    const live = new Set(approvals.map(item => item.partId))
    setRows(previous => {
      const next = [...approvals]
      previous.forEach((item, index) => {
        if (!live.has(item.partId)) next.splice(index, 0, item)
      })
      return next
    })
    const timer = window.setTimeout(() => {
      setRows(approvals)
      if (!approvals.length) setCollapsed(false)
      setRejecting(items => items.some(item => !live.has(item.partId)) ? [] : items)
    }, EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [membership])

  const buttons = (items: PendingApprovalItem[]) => {
    const batch = items.length > 1
    const inactive = busy || items.some(item => !liveIds.has(item.partId))
    return (
      <>
        <button
          type="button"
          disabled={inactive}
          onClick={() => {
            setRejecting(items)
            setCollapsed(false)
          }}
          className="inline-flex h-7 items-center whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
        >
          {batch ? '全部拒绝' : '拒绝'}
        </button>
        <button
          type="button"
          disabled={inactive}
          onClick={() => void onDecide(items, 'approve')}
          className="inline-flex h-7 items-center whitespace-nowrap rounded-lg bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
        >
          {batch ? `全部批准（${items.length}）` : '批准'}
        </button>
      </>
    )
  }

  const rejectionForm = (open: boolean) => (
    <RejectionForm
      open={open}
      disabled={busy || rejecting.some(item => !liveIds.has(item.partId))}
      count={rejecting.length}
      onCancel={() => setRejecting([])}
      onConfirm={reason => void onDecide(rejecting, 'reject', reason)}
    />
  )
  const collapseButton = (
    <button
      type="button"
      onClick={() => setCollapsed(value => !value)}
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

  if (!rows.length) return null
  return (
    <Collapse open={visible} durationMs={EXIT_MS} collapseDown className="shrink-0">
      <div className="px-3 pb-2 @[480px]:px-6">
        <div
          className="conversation-card-enter mx-auto w-full max-w-[700px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--warning-bg)] text-[var(--warning-ink)]">
                <PolicyOctagonIcon size={13} />
              </span>
              <div className="min-w-0 text-[13px] font-medium text-[var(--ink-primary)]">
                {multiple ? `有 ${headerItems.length} 项操作等待审批` : '需要你的批准'}
                {multiple && <p className="text-[11.5px] font-normal text-[var(--ink-secondary)]">批量批准后将并行执行</p>}
              </div>
              {collapsed && !multiple && collapsedHint && (
                <span className="min-w-0 truncate text-[12px] text-[var(--ink-secondary)]" title={collapsedHint}>
                  {collapsedHint}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!multiple && !collapsed && (
                <span className="text-[11.5px] text-[var(--ink-secondary)]">确认后将执行该操作</span>
              )}
              {(collapsed || (multiple && !rejecting.length)) && buttons(headerItems)}
              {collapseButton}
            </div>
          </div>
          <Collapse open={!collapsed} durationMs={220}>
            {rejectionForm(batchReject)}
            <div
              id={contentId}
              className={rows.length > 1 ? 'max-h-[min(38vh,360px)] overflow-y-auto pr-1' : ''}
            >
              {rows.map(approval => {
                const rejectingRow = !batchReject && rejecting[0]?.partId === approval.partId
                return (
                  <Collapse
                    key={approval.partId}
                    open={!visible || liveIds.has(approval.partId)}
                    durationMs={EXIT_MS}
                    collapseDown
                  >
                    <div className="pt-2">
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 p-3">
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

                        {rejectionForm(rejectingRow)}
                        {!rejectingRow && !batchReject && (
                          <div className="mt-2.5 flex items-center gap-2">{buttons([approval])}</div>
                        )}
                      </div>
                    </div>
                  </Collapse>
                )
              })}
            </div>
          </Collapse>
        </div>
      </div>
    </Collapse>
  )
}
