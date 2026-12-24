import { translate } from '@shared/i18n'
import { useMemo, useState } from 'react'
import type { BackgroundTaskSummary } from '@shared/types'
import { useNow } from '../hooks/useNow'
import { getBridge } from '../state/bridge'
import { formatCommandDuration } from '../utils/format-duration'
import { formatHostAlias } from '../utils/host-alias'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  BackgroundTasksIcon,
  CheckIcon,
  ClockTaskIcon
} from './Icons'
import { ReadOnlyTerminal } from './ReadOnlyTerminal'
import {
  TaskCard,
  TaskCollectionEmptyState,
  TaskCollectionSection,
  TaskCollectionView,
  TaskDetailHeader,
  TaskStatusChip,
  type TaskStatusTone
} from './TaskCollectionView'

interface BackgroundTasksPanelProps {
  tasks: BackgroundTaskSummary[]
  onOpenTask: (taskId: string) => void
}

export function getBackgroundTaskStatus(task: BackgroundTaskSummary): {
  label: string
  dotClass: string
  tone: TaskStatusTone
} {
  switch (task.state) {
    case 'running':
      return {
        label: translate("运行中"),
        dotClass: 'bg-[var(--status-ok-dot)]',
        tone: 'running'
      }
    case 'terminated':
      return {
        label: translate("已终止"),
        dotClass: 'bg-[var(--term-muted)]',
        tone: 'neutral'
      }
    case 'failed':
    case 'start_failed':
      return {
        label: translate("执行失败"),
        dotClass: 'bg-[var(--status-err-dot)]',
        tone: 'error'
      }
    case 'exited':
      return task.exitCode && task.exitCode !== 0
        ? {
            label: translate("已结束 · exit {0}", { 0: task.exitCode }),
            dotClass: 'bg-[var(--status-err-dot)]',
            tone: 'error'
          }
        : {
            label: translate("已结束"),
            dotClass: 'bg-[var(--status-ok-dot)]',
            tone: 'success'
          }
    default:
      return {
        label: translate("已结束"),
        dotClass: 'bg-[var(--term-muted)]',
        tone: 'neutral'
      }
  }
}

function getBackgroundTaskStatusIcon(task: BackgroundTaskSummary) {
  if (task.state === 'running') return <ActivityRingIcon size={10} />
  if (task.state === 'failed' || task.state === 'start_failed') {
    return <AlertCircleIcon size={10} />
  }
  if (task.state === 'exited') {
    return task.exitCode && task.exitCode !== 0 ? (
      <AlertCircleIcon size={10} />
    ) : (
      <CheckIcon size={9} strokeWidth={2.1} />
    )
  }
  return undefined
}

export function BackgroundTaskDetail({
  task
}: {
  task: BackgroundTaskSummary
}) {
  const status = getBackgroundTaskStatus(task)
  const label = task.label?.trim()
  const title = label || task.command
  const subtitle = label ? task.command : formatHostAlias(task.hostAlias)
  return (
    <div className="@container flex h-full min-h-0 w-full min-w-0 flex-col px-3 py-3 @[560px]:px-4 @[560px]:py-4">
      <TaskDetailHeader
        icon={<BackgroundTasksIcon size={19} />}
        title={title}
        subtitle={subtitle}
        subtitleClassName={
          label ? 'font-mono text-[11.5px]' : 'text-[12px]'
        }
        status={
          <TaskStatusChip
            tone={status.tone}
            icon={getBackgroundTaskStatusIcon(task)}
          >
            {status.label}
          </TaskStatusChip>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-inline-card)]">
        <ReadOnlyTerminal sessionId={task.sessionId} variant="embedded" />
      </div>
    </div>
  )
}

export function BackgroundTasksPanel({
  tasks,
  onOpenTask
}: BackgroundTasksPanelProps) {
  const now = useNow(1000)
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(() => new Set())
  const [actionError, setActionError] = useState<string | null>(null)

  const sortedTasks = useMemo(
    () =>
      [...tasks].sort((left, right) => {
        const activeDelta =
          Number(right.state === 'running') - Number(left.state === 'running')
        return (
          activeDelta ||
          right.lastActivityAt - left.lastActivityAt ||
          right.createdAt - left.createdAt
        )
      }),
    [tasks]
  )
  const runningTasks = sortedTasks.filter((task) => task.state === 'running')
  const historyTasks = sortedTasks.filter((task) => task.state !== 'running')

  const stopTask = async (task: BackgroundTaskSummary) => {
    if (stoppingIds.has(task.sessionId)) return
    setActionError(null)
    setStoppingIds((prev) => new Set(prev).add(task.sessionId))
    try {
      const result = await getBridge().stopBackgroundTask(task.sessionId)
      if (!result.ok) setActionError(result.error || translate("停止后台任务失败"))
    } catch (error) {
      setActionError(error instanceof Error ? error.message : translate("停止后台任务失败"))
    } finally {
      setStoppingIds((prev) => {
        if (!prev.has(task.sessionId)) return prev
        const next = new Set(prev)
        next.delete(task.sessionId)
        return next
      })
    }
  }

  const renderTaskCard = (task: BackgroundTaskSummary) => {
    const stopping = stoppingIds.has(task.sessionId)
    const running = task.state === 'running'
    const status = getBackgroundTaskStatus(task)
    const elapsed = running
      ? Math.max(0, now - task.createdAt)
      : Math.max(0, task.lastActivityAt - task.createdAt)
    const label = task.label?.trim()
    const title = label || task.command
    return (
      <TaskCard
        key={task.sessionId}
        onOpen={() => onOpenTask(task.sessionId)}
        openLabel={translate("查看后台任务详情：{0}", { 0: title })}
        icon={
          <span className="text-[var(--accent)]">
            <BackgroundTasksIcon size={16} />
          </span>
        }
        title={title}
        subtitle={formatHostAlias(
          task.hostAlias,
          task.kind === 'local' ? translate("本机") : translate("远程主机")
        )}
        status={
          <TaskStatusChip
            tone={status.tone}
            icon={getBackgroundTaskStatusIcon(task)}
          >
            {status.label}
          </TaskStatusChip>
        }
        startedAt={task.createdAt}
        highlighted={running}
        footerLeft={
          <>
            <span className="inline-flex items-center gap-1">
              <ClockTaskIcon size={11} />
              <span className="font-mono tabular-nums">
                {formatCommandDuration(elapsed)}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>{task.kind === 'local' ? translate("本地") : translate("远程")}</span>
          </>
        }
        footerRight={
          running ? (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void stopTask(task)}
              className="pointer-events-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-[var(--status-err-dot)]/15 bg-[var(--status-err-bg)]/65 px-1.5 text-[10px] font-medium text-[var(--status-err-ink)] transition-colors hover:border-[var(--status-err-dot)]/30 hover:bg-[var(--status-err-bg-hover)] disabled:cursor-wait disabled:opacity-50"
            >
              <span
                className="h-1.5 w-1.5 rounded-[1px] bg-current"
                aria-hidden="true"
              />
              <span>{stopping ? translate("终止中") : translate("终止")}</span>
            </button>
          ) : undefined
        }
      >
        {label && (
          <div
            title={task.command}
            className="mt-3 truncate rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px] leading-[1.5] text-[var(--ink-secondary)]"
          >
            {task.command}
          </div>
        )}
      </TaskCard>
    )
  }

  return (
    <TaskCollectionView
      title={translate("后台任务")}
      description={translate("查看当前会话中所有正在执行和历史后台任务")}
      activeCount={runningTasks.length}
      notice={
        actionError ? (
          <div
            role="alert"
            className="mb-3 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-err-ink)]"
          >
            {actionError}
          </div>
        ) : undefined
      }
      emptyState={
        tasks.length === 0 ? (
          <TaskCollectionEmptyState
            icon={<BackgroundTasksIcon size={19} />}
            title={translate("暂无后台任务")}
            description={translate("Agent 启动临时 Web 服务、监听进程或常驻命令后，会集中显示在这里。")}
          />
        ) : undefined
      }
    >
      {runningTasks.length > 0 && (
        <TaskCollectionSection title={translate("当前运行")} count={runningTasks.length}>
          {runningTasks.map(renderTaskCard)}
        </TaskCollectionSection>
      )}
      {historyTasks.length > 0 && (
        <TaskCollectionSection title={translate("历史运行")} count={historyTasks.length}>
          {historyTasks.map(renderTaskCard)}
        </TaskCollectionSection>
      )}
    </TaskCollectionView>
  )
}
