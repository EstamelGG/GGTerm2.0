import { useEffect, useId, useRef, useState } from 'react'
import type { MessagePart } from '@shared/types'
import {
  ActivityRingIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  TerminalPromptIcon
} from './Icons'

type ExecutionBadgePart = Extract<MessagePart, { type: 'execution-badge' }>
type ApprovalRequestPart = Extract<MessagePart, { type: 'approval-request' }>

export type ProcessTraceEntry =
  | { kind: 'execution'; part: ExecutionBadgePart }
  | { kind: 'approval'; part: ApprovalRequestPart }

interface ProcessTraceProps {
  entries: ProcessTraceEntry[]
  onOpenAuditDrawer: (hostId?: string) => void
}

function entryStatus(
  entry: ProcessTraceEntry
): 'running' | 'completed' | 'failed' | 'rejected' {
  if (entry.kind === 'execution') {
    if (entry.part.status === 'running') return 'running'
    return entry.part.status === 'completed' ? 'completed' : 'failed'
  }
  if (entry.part.status === 'approved') return 'running'
  if (entry.part.status === 'rejected') return 'rejected'
  return entry.part.status === 'failed' ? 'failed' : 'completed'
}

function formatElapsedDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function getSectionLabel(toolName?: string): string {
  if (!toolName) return 'Shell'
  if (toolName.startsWith('browser_')) return 'Browser'
  if (toolName.startsWith('sftp_')) return 'SFTP'
  if (
    toolName === 'exec_command' ||
    toolName === 'write_stdin' ||
    toolName === 'list_exec_sessions' ||
    toolName === 'close_exec_session'
  ) {
    return 'Shell'
  }
  if (toolName.startsWith('local_') && !toolName.includes('shell') && toolName !== 'local_exec') {
    return '本地文件'
  }
  if (toolName.startsWith('ssh_') || toolName.startsWith('local_')) return 'Shell'
  return 'Tool'
}

function ProcessEntryRow({
  entry,
  showConnector,
  onOpenAuditDrawer
}: {
  entry: ProcessTraceEntry
  showConnector: boolean
  onOpenAuditDrawer: (hostId?: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const contentId = useId()
  const liveOutputRef = useRef<HTMLPreElement | null>(null)
  const status = entryStatus(entry)
  const { part } = entry
  const output = part.resultSummary?.trim() ?? ''
  const rawLiveOutput = part.liveOutput ?? ''
  const displayOutput =
    status === 'running' ? rawLiveOutput : rawLiveOutput.trim() ? rawLiveOutput : output
  const statusVerb =
    status === 'running'
      ? '正在运行'
      : status === 'failed'
        ? '执行失败'
        : status === 'rejected'
          ? '已拒绝'
          : '已运行'
  const statusText =
    status === 'completed'
      ? '成功'
      : status === 'rejected'
        ? '已拒绝'
        : status === 'running'
          ? '运行中'
          : '失败'
  const startedAt = part.startedAt
  const elapsedLabel =
    status === 'running' && startedAt
      ? `，已用时 ${formatElapsedDuration(now - startedAt)}`
      : ''
  const sectionLabel = getSectionLabel(part.toolName)
  const hostAlias =
    part.hostAlias &&
    part.hostAlias !== '本机' &&
    part.hostAlias !== '内嵌浏览器' &&
    part.hostAlias !== '工作区'
      ? part.hostAlias
      : null

  useEffect(() => {
    if (status !== 'running') return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [status])

  useEffect(() => {
    if (!expanded || status !== 'running') return
    const node = liveOutputRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [expanded, status, rawLiveOutput])

  return (
    <div className="relative">
      {showConnector && (
        <span
          aria-hidden="true"
          className="absolute left-[9px] top-5 bottom-[-10px] w-px bg-[var(--border-hairline)]"
        />
      )}

      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        aria-controls={contentId}
        className="group flex w-full min-w-0 items-start gap-2 rounded-lg py-0.5 text-left transition-colors"
      >
        <span
          className={`relative z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border bg-[var(--bg-canvas)] ${
            status === 'failed'
              ? 'border-[var(--status-err-dot)] text-[var(--status-err-ink)]'
              : 'border-[var(--border-hairline)] text-[var(--ink-secondary)]'
          }`}
        >
          <TerminalPromptIcon size={11} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 pt-0.5 text-[13px]">
          <span
            className={`shrink-0 ${
              status === 'failed'
                ? 'text-[var(--status-err-ink)]'
                : status === 'running'
                  ? 'text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)]'
            }`}
          >
            {statusVerb}
          </span>
          <span
            title={part.command}
            className={`min-w-0 truncate font-mono text-[13px] ${
              status === 'failed'
                ? 'text-[var(--status-err-ink)]'
                : 'text-[var(--ink-primary)]'
            }`}
          >
            {part.command}
          </span>
          {elapsedLabel && (
            <span className="shrink-0 whitespace-nowrap text-[12px] tabular-nums text-[var(--ink-secondary)]">
              {elapsedLabel}
            </span>
          )}
          <ChevronDownIcon
            size={12}
            className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-150 ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {expanded && (
        <div
          id={contentId}
          className="conversation-card-enter ml-7 mt-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-[var(--ink-secondary)]">
              {sectionLabel}
            </span>
            {hostAlias && (
              <span className="truncate font-mono text-[11.5px] text-[var(--ink-secondary)]">
                {hostAlias}
              </span>
            )}
          </div>

          <div className="mt-3 flex items-start gap-1.5 font-mono text-[13px] leading-[1.65]">
            <span className="shrink-0 select-none text-[var(--ink-secondary)]">$</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[var(--ink-primary)]">
              {part.command}
            </span>
          </div>

          {status === 'running' ? (
            rawLiveOutput ? (
              <pre
                ref={liveOutputRef}
                className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-[1.65] text-[var(--ink-secondary)]"
              >
                {rawLiveOutput}
              </pre>
            ) : (
              <div className="mt-2 text-[12.5px] text-[var(--ink-secondary)]">
                命令正在执行中…
              </div>
            )
          ) : displayOutput ? (
            <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-[1.65] text-[var(--ink-secondary)]">
              {displayOutput}
            </pre>
          ) : null}

          <div className="mt-3 flex justify-end">
            {status === 'running' ? (
              <span className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-secondary)]">
                <ActivityRingIcon size={10} />
                <span>{statusText}</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuditDrawer(part.hostId || undefined)}
                title="查看命令记录"
                className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                {status === 'completed' ? (
                  <CheckIcon size={11} className="text-[var(--status-ok-dot)]" />
                ) : (
                  <CloseIcon
                    size={11}
                    className={
                      status === 'failed'
                        ? 'text-[var(--status-err-dot)]'
                        : 'text-[var(--ink-secondary)]'
                    }
                  />
                )}
                <span>{statusText}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function ProcessTrace({ entries, onOpenAuditDrawer }: ProcessTraceProps) {
  return (
    <div className="process-trace space-y-2">
      {entries.map((entry, index) => (
        <ProcessEntryRow
          key={entry.part.id}
          entry={entry}
          showConnector={index < entries.length - 1}
          onOpenAuditDrawer={onOpenAuditDrawer}
        />
      ))}
    </div>
  )
}
