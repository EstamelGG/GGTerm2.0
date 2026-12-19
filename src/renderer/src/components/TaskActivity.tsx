import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import type { MessagePart } from '@shared/types'
import { Collapse } from './Collapse'
import { ActivityRingIcon, ChevronRightIcon, TerminalPromptIcon } from './Icons'
import {
  getProcessCategory,
  getProcessCategoryIcon,
  getProcessCategoryLabel,
  PROCESS_CATEGORY_ORDER,
  ProcessTrace,
  type ProcessCategory,
  type ProcessTraceEntry
} from './ProcessTrace'

function isTaskWorkPart(part: MessagePart): boolean {
  return (
    part.type === 'execution-badge' ||
    part.type === 'approval-request' ||
    part.type === 'subagent-summary' ||
    part.type === 'context-compaction'
  )
}

export interface TaskActivityLayout {
  hasWork: boolean
  finalTextPartIds: string[]
}

/**
 * Splits one assistant turn into collapsible working activity and the final
 * visible answer. Text emitted after the last tool/process step is the answer;
 * everything before and between steps belongs to the collapsed task trace.
 */
export function getTaskActivityLayout(parts: readonly MessagePart[]): TaskActivityLayout {
  let lastWorkIndex = -1
  for (let index = 0; index < parts.length; index += 1) {
    if (isTaskWorkPart(parts[index]!)) lastWorkIndex = index
  }
  if (lastWorkIndex === -1) {
    return { hasWork: false, finalTextPartIds: [] }
  }

  const finalTextPartIds: string[] = []
  for (let index = lastWorkIndex + 1; index < parts.length; index += 1) {
    const part = parts[index]!
    if (part.type === 'text' && part.text.trim().length > 0) {
      finalTextPartIds.push(part.id)
    }
  }
  return { hasWork: true, finalTextPartIds }
}

export function formatTaskDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (totalSeconds < 1) return '不足 1 秒'
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return minutes > 0 ? `${hours}小时 ${minutes}分钟` : `${hours}小时`
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes}分钟 ${seconds}秒` : `${minutes}分钟`
  }
  return `${seconds}秒`
}

const CATEGORY_RUNNING_LABELS: Record<ProcessCategory, string> = {
  read: '正在读取文件',
  search: '正在搜索文件',
  write: '正在修改文件',
  command: '正在执行命令',
  browser: '正在操作浏览器',
  other: '正在处理任务'
}

interface TaskActivityProps {
  startedAt: number
  completedAt?: number
  isStreaming: boolean
  hasPendingApproval: boolean
  parts: MessagePart[]
  children?: ReactNode
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}

export function TaskActivity({
  startedAt,
  completedAt,
  isStreaming,
  hasPendingApproval,
  parts,
  children,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: TaskActivityProps) {
  const [expanded, setExpanded] = useState(false)
  const [expandedCategories, setExpandedCategories] = useState<
    Partial<Record<ProcessCategory, boolean>>
  >({})
  const [shellSessionsOpen, setShellSessionsOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const contentId = useId()

  useEffect(() => {
    if (!isStreaming) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isStreaming])

  const open = hasPendingApproval || expanded
  const endTime = isStreaming ? now : completedAt
  const duration = endTime !== undefined ? formatTaskDuration(endTime - startedAt) : null
  const entries = useMemo<ProcessTraceEntry[]>(() => {
    const result: ProcessTraceEntry[] = []
    for (const part of parts) {
      if (part.type === 'execution-badge') {
        result.push({ kind: 'execution', part })
      } else if (part.type === 'approval-request' && part.status !== 'pending') {
        result.push({ kind: 'approval', part })
      }
    }
    return result
  }, [parts])
  const groupedEntries = useMemo(() => {
    const grouped = new Map<ProcessCategory, ProcessTraceEntry[]>()
    for (const entry of entries) {
      const category = getProcessCategory(entry)
      const list = grouped.get(category)
      if (list) list.push(entry)
      else grouped.set(category, [entry])
    }
    return PROCESS_CATEGORY_ORDER.flatMap((category) => {
      const list = grouped.get(category)
      return list && list.length > 0 ? [[category, list] as const] : []
    })
  }, [entries])
  const interactiveShellSessions = useMemo(() => {
    const sessions = new Map<
      string,
      { sessionId: string; label: string; hostAlias?: string; primary: boolean }
    >()
    for (const entry of entries) {
      const sessionId = entry.part.execSessionId
      if (!sessionId) continue
      const toolName = entry.part.toolName ?? ''
      const isPrimary =
        toolName !== 'write_stdin' &&
        toolName !== 'close_exec_session' &&
        toolName !== 'list_exec_sessions'
      const label = (entry.part.summary?.trim() || entry.part.command).replace(/\s+/g, ' ')
      const existing = sessions.get(sessionId)
      if (!existing || (isPrimary && !existing.primary)) {
        sessions.set(sessionId, {
          sessionId,
          label,
          hostAlias: entry.part.hostAlias,
          primary: isPrimary
        })
      }
    }
    return Array.from(sessions.values())
  }, [entries])
  const failedCount = entries.filter((entry) =>
    entry.kind === 'execution'
      ? entry.part.status === 'failed'
      : entry.part.status === 'failed' || entry.part.status === 'rejected'
  ).length
  const activeEntry = [...entries]
    .reverse()
    .find((entry) =>
      entry.kind === 'execution'
        ? entry.part.status === 'running'
        : entry.part.status === 'approved'
    )
  const lastPart = parts[parts.length - 1]
  const latestActivityLabel = hasPendingApproval
    ? '等待确认'
    : activeEntry
      ? CATEGORY_RUNNING_LABELS[getProcessCategory(activeEntry)]
      : lastPart?.type === 'reasoning' && !lastPart.isComplete
        ? '正在思考问题'
        : lastPart?.type === 'context-compaction' && lastPart.status === 'running'
          ? '正在整理上下文'
          : lastPart?.type === 'text' && lastPart.text.trim().length > 0
            ? '正在生成回复'
            : '正在思考问题'
  const elapsed = duration ?? formatTaskDuration(now - startedAt)
  const label = isStreaming
    ? `${latestActivityLabel} · 已用时 ${elapsed}`
    : duration !== null
      ? `已处理 · 用时 ${duration}${failedCount > 0 ? ` · ${failedCount} 项失败` : ''}`
      : `执行摘要${failedCount > 0 ? ` · ${failedCount} 项失败` : ''}`

  return (
    <div className="task-activity">
      <button
        type="button"
        onClick={() => {
          setExpanded((previous) => !previous)
        }}
        aria-expanded={open}
        aria-controls={contentId}
        className="inline-flex max-w-full items-center gap-1.5 rounded-lg py-0.5 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
      >
        {isStreaming && <ActivityRingIcon size={12} className="shrink-0" />}
        <span className="tabular-nums">{label}</span>
        <ChevronRightIcon
          size={12}
          strokeWidth={1.9}
          className={`shrink-0 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${open ? 'rotate-90' : ''}`}
        />
      </button>
      <Collapse open={open} lightweight unmountWhenClosed>
        <div id={contentId} className="ml-1 pt-1.5">
          <div className="space-y-0.5 border-l border-[var(--border-hairline)] pl-3">
            {groupedEntries.map(([category, categoryEntries]) => {
              const categoryOpen = Boolean(expandedCategories[category])
              const CategoryIcon = getProcessCategoryIcon(category)
              return (
                <div key={category}>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCategories((previous) => ({
                        ...previous,
                        [category]: !previous[category]
                      }))
                    }
                    aria-expanded={categoryOpen}
                    className="flex w-full items-center gap-2 rounded-md py-1 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                  >
                    <CategoryIcon
                      size={13}
                      strokeWidth={1.75}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span className="min-w-0 flex-1 truncate tabular-nums">
                      {getProcessCategoryLabel(category, categoryEntries.length)}
                    </span>
                    <ChevronRightIcon
                      size={11}
                      className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        categoryOpen ? 'rotate-90' : ''
                      }`}
                    />
                  </button>
                  <Collapse open={categoryOpen} lightweight unmountWhenClosed>
                    <div className="pb-1 pl-5">
                      <ProcessTrace
                        entries={categoryEntries}
                        category={category}
                        onOpenAuditDrawer={onOpenAuditDrawer}
                      />
                    </div>
                  </Collapse>
                </div>
              )
            })}
            {interactiveShellSessions.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setShellSessionsOpen((previous) => !previous)}
                  aria-expanded={shellSessionsOpen}
                  className="flex w-full items-center gap-2 rounded-md py-1 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                >
                  <TerminalPromptIcon
                    size={13}
                    strokeWidth={1.75}
                    className="shrink-0 text-[var(--ink-secondary)]"
                  />
                  <span className="min-w-0 flex-1 truncate tabular-nums">
                    交互式 Shell · {interactiveShellSessions.length} 个会话
                  </span>
                  <ChevronRightIcon
                    size={11}
                    className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      shellSessionsOpen ? 'rotate-90' : ''
                    }`}
                  />
                </button>
                <Collapse open={shellSessionsOpen} lightweight unmountWhenClosed>
                  <div className="space-y-0.5 pb-1 pl-5">
                    {interactiveShellSessions.map((session) => (
                      <button
                        key={session.sessionId}
                        type="button"
                        onClick={() => onOpenExecSessionView(session.sessionId)}
                        title={`只读查看终端：${session.label}`}
                        className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                      >
                        <TerminalPromptIcon size={11} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{session.label}</span>
                        {session.hostAlias &&
                          session.hostAlias !== '本机' &&
                          session.hostAlias !== '工作区' && (
                            <span className="shrink-0 font-mono text-[11px] opacity-70">
                              {session.hostAlias}
                            </span>
                          )}
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums opacity-55">
                          {session.sessionId.slice(-8)}
                        </span>
                        <ChevronRightIcon
                          size={10}
                          className="shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5"
                        />
                      </button>
                    ))}
                  </div>
                </Collapse>
              </div>
            )}
            {children}
          </div>
        </div>
      </Collapse>
    </div>
  )
}
