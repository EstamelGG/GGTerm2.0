import { useEffect, useId, useState, type ReactNode } from 'react'
import type { MessagePart } from '@shared/types'
import { ActivityRingIcon, ChevronRightIcon } from './Icons'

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

interface TaskActivityProps {
  startedAt: number
  completedAt?: number
  isStreaming: boolean
  hasPendingApproval: boolean
  children: ReactNode
}

export function TaskActivity({
  startedAt,
  completedAt,
  isStreaming,
  hasPendingApproval,
  children
}: TaskActivityProps) {
  const [expanded, setExpanded] = useState(() => isStreaming || hasPendingApproval)
  const [userToggled, setUserToggled] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const contentId = useId()

  useEffect(() => {
    if (!isStreaming) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isStreaming])

  useEffect(() => {
    if (userToggled) return
    setExpanded(isStreaming || hasPendingApproval)
  }, [isStreaming, hasPendingApproval, userToggled])

  const open = hasPendingApproval || expanded
  const endTime = isStreaming ? now : completedAt
  const duration = endTime !== undefined ? formatTaskDuration(endTime - startedAt) : null
  const label = isStreaming
    ? `${hasPendingApproval ? '等待确认' : '正在执行'} · 已用时 ${duration ?? formatTaskDuration(now - startedAt)}`
    : duration !== null
      ? `用时 ${duration}`
      : '执行过程'

  return (
    <div className="task-activity">
      <button
        type="button"
        onClick={() => {
          setUserToggled(true)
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
          className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          id={contentId}
          className="conversation-card-enter ml-1 mt-2 space-y-3 border-l border-[var(--border-hairline)] pl-3.5"
        >
          {children}
        </div>
      )}
    </div>
  )
}
