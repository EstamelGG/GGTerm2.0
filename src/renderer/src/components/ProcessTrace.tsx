import { useEffect, useId, useRef, useState } from 'react'
import type { MessagePart } from '@shared/types'
import { Collapse } from './Collapse'
import {
  ActivityRingIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  TerminalPromptIcon
} from './Icons'

type ExecutionBadgePart = Extract<MessagePart, { type: 'execution-badge' }>
type ApprovalRequestPart = Extract<MessagePart, { type: 'approval-request' }>

export type ProcessTraceEntry =
  | { kind: 'execution'; part: ExecutionBadgePart }
  | { kind: 'approval'; part: ApprovalRequestPart }

const OUTPUT_PREVIEW_LINES_BELOW_COMMAND = 6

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
  onOpenAuditDrawer
}: {
  entry: ProcessTraceEntry
  onOpenAuditDrawer: (hostId?: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [outputOverflowing, setOutputOverflowing] = useState(false)
  const contentId = useId()
  const outputRef = useRef<HTMLPreElement | null>(null)
  const status = entryStatus(entry)
  const { part } = entry
  const output = part.resultSummary?.trim() ?? ''
  const rawLiveOutput = part.liveOutput ?? ''
  const displayOutput =
    status === 'running' ? rawLiveOutput : rawLiveOutput.trim() ? rawLiveOutput : output
  const statusVerb =
    status === 'running'
      ? '正在执行命令'
      : status === 'failed'
        ? '命令执行失败'
        : status === 'rejected'
          ? '已拒绝命令'
          : '已运行命令'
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
    if (!expanded) {
      setOutputOverflowing(false)
      return
    }
    const node = outputRef.current
    if (!node) {
      setOutputOverflowing(false)
      return
    }
    const sync = () => {
      node.scrollTop = node.scrollHeight
      setOutputOverflowing(node.scrollHeight > node.clientHeight + 1)
    }
    sync()
    const frame = requestAnimationFrame(sync)
    return () => cancelAnimationFrame(frame)
  }, [expanded, status, rawLiveOutput, displayOutput])

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        aria-controls={contentId}
        title={part.summary || part.command}
        className="group flex w-full min-w-0 items-center gap-2 rounded-lg py-0.5 text-left transition-colors"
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
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <span
            className={`shrink-0 tabular-nums ${
              status === 'failed'
                ? 'text-[var(--status-err-ink)]'
                : status === 'running'
                  ? 'text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)]'
            }`}
          >
            {statusVerb}
            {elapsedLabel && (
              <span className="text-[12px] text-[var(--ink-secondary)]">{elapsedLabel}</span>
            )}
          </span>
          <ChevronRightIcon
            size={12}
            className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </span>
      </button>

      <Collapse open={expanded}>
        <div id={contentId} className="ml-7 pt-2">
          <div
            className={`overflow-hidden rounded-xl border bg-[var(--bg-subtle)] ${
              status === 'failed'
                ? 'border-[var(--status-err-dot)]'
                : 'border-[var(--border-hairline)]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 px-3 pb-1 pt-2.5">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {sectionLabel}
              </span>
              {hostAlias && (
                <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                  {hostAlias}
                </span>
              )}
            </div>

            {part.summary && (
              <div
                className="truncate px-3 pb-1 text-[12.5px] font-medium text-[var(--ink-primary)]"
                title={part.summary}
              >
                {part.summary}
              </div>
            )}

            <div
              title={part.command}
              className="no-scrollbar overflow-x-auto whitespace-pre px-3 py-1.5 font-mono text-[12.5px] leading-[1.65] text-[var(--ink-primary)]"
            >
              <span className="select-none text-[var(--ink-secondary)]">$ </span>
              {part.command}
            </div>

            {displayOutput ? (
              <div className="relative">
                <pre
                  ref={outputRef}
                  className="command-output-scroll overflow-auto whitespace-pre px-3 py-2 font-mono text-[12.5px] leading-[1.65] text-[var(--ink-secondary)]"
                  style={{
                    maxHeight: `calc(${OUTPUT_PREVIEW_LINES_BELOW_COMMAND} * 1.65em + 16px)`
                  }}
                >
                  {displayOutput}
                </pre>
                {outputOverflowing && (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 top-0 h-4 bg-gradient-to-b from-[var(--bg-subtle)] to-transparent"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 bottom-2 h-4 bg-gradient-to-t from-[var(--bg-subtle)] to-transparent"
                    />
                  </>
                )}
              </div>
            ) : status === 'running' ? (
              <div className="px-3 py-2 text-[12.5px] text-[var(--ink-secondary)]">
                命令正在执行中…
              </div>
            ) : null}

            <div className="flex justify-end px-3 pb-2.5 pt-1">
              {status === 'running' ? (
                <span className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-secondary)]">
                  <ActivityRingIcon size={10} />
                  <span>{statusText}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenAuditDrawer(part.hostId || undefined)}
                  title="查看 Agent 命令记录"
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
        </div>
      </Collapse>
    </div>
  )
}

export function ProcessTrace({ entries, onOpenAuditDrawer }: ProcessTraceProps) {
  return (
    <div className="process-trace space-y-1">
      {entries.map((entry) => (
        <ProcessEntryRow
          key={entry.part.id}
          entry={entry}
          onOpenAuditDrawer={onOpenAuditDrawer}
        />
      ))}
    </div>
  )
}
