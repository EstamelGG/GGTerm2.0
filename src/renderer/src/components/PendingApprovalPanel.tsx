import { translate } from '@shared/i18n'
import type { HostLocation } from '@shared/types'
import { HostTraceLocation } from './HostTraceLocation'
import { formatHostAlias } from '../utils/host-alias'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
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
  hostLocation?: HostLocation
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
const APPROVAL_COMMAND_MAX_LINES = 10

function ApprovalCommandBlock({
  command,
  copied,
  onCopy
}: {
  command: string
  copied: boolean
  onCopy: () => void
}) {
  const codeRef = useRef<HTMLPreElement>(null)
  const [overflowing, setOverflowing] = useState(false)

  useEffect(() => {
    const node = codeRef.current
    if (!node) return
    const sync = () => {
      setOverflowing(node.scrollHeight > node.clientHeight + 1)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    return () => observer.disconnect()
  }, [command])

  return (
    <div className="relative mt-1.5 overflow-hidden rounded-lg bg-[var(--bg-subtle)]">
      <pre
        ref={codeRef}
        className="no-scrollbar overflow-y-auto whitespace-pre-wrap break-words py-2 pl-3 pr-10 font-mono text-[12.5px] leading-[1.65] text-[var(--ink-primary)]"
        style={{
          maxHeight: `calc(${APPROVAL_COMMAND_MAX_LINES} * 1.65em + 16px)`
        }}
      >
        <code>{command}</code>
      </pre>
      {overflowing && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-4 bg-gradient-to-b from-[var(--bg-subtle)] to-transparent"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-[var(--bg-subtle)] to-transparent"
          />
        </>
      )}
      <button
        type="button"
        onClick={onCopy}
        aria-label={copied ? translate("已复制待确认命令") : translate("复制待确认命令")}
        title={copied ? translate("已复制") : translate("复制命令")}
        className="absolute right-2 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
      >
        {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      </button>
    </div>
  )
}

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
          {batch ? translate("全部拒绝") : translate("拒绝")}
        </button>
        <button
          type="button"
          disabled={inactive}
          onClick={() => void onDecide(items, 'approve')}
          className="inline-flex h-7 items-center whitespace-nowrap rounded-lg bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
        >
          {batch ? translate("全部批准（{0}）", { 0: items.length }) : translate("批准")}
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
      aria-label={collapsed ? translate("展开审批卡") : translate("折叠审批卡")}
      title={collapsed ? translate("展开审批卡") : translate("折叠审批卡")}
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
          className="conversation-card-enter mx-auto flex max-h-[min(72dvh,620px)] w-full max-w-[700px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
          style={{ boxShadow: 'var(--shadow-inline-card)' }}
        >
          <div className="flex min-h-7 shrink-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--warning-bg)] text-[var(--warning-ink)]">
                <PolicyOctagonIcon size={13} />
              </span>
              <div className="min-w-0 text-[13px] font-medium text-[var(--ink-primary)]">
                {multiple ? translate("有 {0} 项操作等待审批", { 0: headerItems.length }) : translate("需要你的批准")}
              </div>
              {collapsed && !multiple && collapsedHint && (
                <span className="min-w-0 truncate text-[12px] text-[var(--ink-secondary)]" title={collapsedHint}>
                  {collapsedHint}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {collapseButton}
            </div>
          </div>
          <Collapse open={!collapsed} durationMs={220} className="min-h-0 flex-1">
            <div className="flex h-full min-h-0 flex-col">
              <div
                id={contentId}
                className="min-h-0 flex-1 overflow-y-auto pr-1"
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
                      <div className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ink-primary)]">
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: 'var(--accent)' }}
                            />{translate("等待确认")}</span>
                          {approval.hostId ? (
                            <button
                              type="button"
                              onClick={() => onOpenHostShell(approval.hostId!)}
                              className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                            >
                              {formatHostAlias(approval.hostAlias)}
                            </button>
                          ) : (
                            <span className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-secondary)]">
                              {formatHostAlias(approval.hostAlias)}
                            </span>
                          )}
                        </div>

                        <HostTraceLocation hostAlias={approval.hostAlias} hostLocation={approval.hostLocation} />
                        {approval.summary && (
                          <div
                            className="mt-2 truncate text-[13px] font-medium text-[var(--ink-primary)]"
                            title={approval.summary}
                          >
                            {approval.summary}
                          </div>
                        )}

                        <ApprovalCommandBlock
                          command={approval.command}
                          copied={copiedId === approval.partId}
                          onCopy={() => onCopyCommand(approval.partId, approval.command)}
                        />

                        {approval.reason && (
                          <p className="mt-2 max-h-[4.2em] overflow-y-auto whitespace-pre-wrap break-words pr-1 text-[12px] leading-snug text-[var(--ink-secondary)]">
                            {approval.reason}
                          </p>
                        )}

                        {multiple && rejectionForm(rejectingRow)}
                        {multiple && !rejectingRow && !batchReject && (
                          <div className="sticky bottom-0 z-10 -mx-3 -mb-3 mt-2.5 flex shrink-0 items-center justify-end gap-2 rounded-b-xl border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5">
                            {buttons([approval])}
                          </div>
                        )}
                      </div>
                    </div>
                  </Collapse>
                )
              })}
              </div>
              {!multiple && visible && first && !batchReject && (
                <div className="mt-2 shrink-0 border-t border-[var(--border-hairline)] pt-2">
                  {rejecting.length === 1 && rejecting[0]?.partId === first.partId ? (
                    rejectionForm(true)
                  ) : (
                    <div className="flex items-center justify-end gap-2">{buttons([first])}</div>
                  )}
                </div>
              )}
            </div>
          </Collapse>
          {multiple && visible && (
            <div className="mt-2 shrink-0 border-t border-[var(--border-hairline)] pt-2">
              {batchReject ? (
                rejectionForm(true)
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11.5px] font-normal text-[var(--ink-secondary)]">{translate("批量批准后将并行执行")}</p>
                  <div className="ml-auto flex items-center gap-2">
                    {buttons(headerItems)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Collapse>
  )
}
