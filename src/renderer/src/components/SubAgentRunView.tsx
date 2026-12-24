import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Pause, Play } from 'lucide-react'
import { isSubAgentActive, SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
import type { SubAgentMessage, SubAgentRun, SubAgentStep } from '@shared/types'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  BranchForkIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockTaskIcon,
  SubAgentGlyph,
  SubAgentTreeIcon
} from './Icons'
import { MarkdownBlocks } from './MarkdownBlocks'
import { ProcessTrace } from './ProcessTrace'
import { StatusIcon } from './StatusIcon'
import { Collapse } from './Collapse'
import { useNow } from '../hooks/useNow'
import { formatCommandDuration } from '../utils/format-duration'

interface SubAgentRunListProps {
  runs: SubAgentRun[]
  onOpenRun: (runId: string) => void
}

interface SubAgentRunDetailProps {
  run: SubAgentRun
  onTogglePause: (runId: string) => Promise<SubAgentRun | null>
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}

const STATUS_CHIP_CLASSES: Record<SubAgentRun['status'], string> = {
  running: 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]',
  'waiting-approval': 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]',
  completed: 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]',
  paused: 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
  failed: 'bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
}

const ACTIVE_RUN_STATUSES = new Set<SubAgentRun['status']>([
  'running',
  'waiting-approval',
  'paused'
])

function VerticalScrollPreview({
  children,
  maxHeight,
  previewKey,
  label,
  fadeColor = 'var(--bg-elevated)',
  fillAvailable = false
}: {
  children: ReactNode
  maxHeight?: string
  previewKey: string
  label: string
  fadeColor?: string
  fillAvailable?: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ top: false, bottom: false })

  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    const syncFade = () => {
      const overflow = node.scrollHeight > node.clientHeight + 1
      const top = overflow && node.scrollTop > 1
      const bottom =
        overflow && node.scrollTop + node.clientHeight < node.scrollHeight - 1
      setFade((previous) =>
        previous.top === top && previous.bottom === bottom
          ? previous
          : { top, bottom }
      )
    }
    syncFade()
    const frame = requestAnimationFrame(syncFade)
    const content = node.firstElementChild
    const resizeObserver = new ResizeObserver(syncFade)
    resizeObserver.observe(node)
    if (content instanceof Element) resizeObserver.observe(content)
    node.addEventListener('scroll', syncFade, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      node.removeEventListener('scroll', syncFade)
    }
  }, [previewKey])

  return (
    <div
      className={`relative min-w-0 ${
        fillAvailable ? 'flex min-h-0 flex-1 flex-col' : ''
      }`}
    >
      <div
        ref={scrollRef}
        role="region"
        aria-label={label}
        tabIndex={0}
        className={`subagent-text-preview overflow-y-auto overscroll-y-auto pr-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
          fillAvailable ? 'min-h-0 flex-1' : ''
        }`}
        style={fillAvailable ? undefined : { maxHeight }}
      >
        {children}
      </div>
      {fade.top && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-0 right-2.5 top-0 h-5"
          style={{
            backgroundImage: `linear-gradient(to bottom, ${fadeColor}, transparent)`
          }}
        />
      )}
      {fade.bottom && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 right-2.5 h-6"
          style={{
            backgroundImage: `linear-gradient(to top, ${fadeColor}, transparent)`
          }}
        />
      )}
    </div>
  )
}

function summarizeText(content: string): string {
  return content.replace(/\s+/g, ' ').trim()
}

function RunStatusChip({ status }: { status: SubAgentRun['status'] }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${STATUS_CHIP_CLASSES[status]}`}
    >
      {status === 'running' && <ActivityRingIcon size={10} />}
      {status === 'completed' && <CheckIcon size={9} strokeWidth={2.1} />}
      {status === 'failed' && <AlertCircleIcon size={10} />}
      {SUB_AGENT_STATUS_LABELS[status]}
    </span>
  )
}

function StepStatusIcon({
  status,
  runFailed = false
}: {
  status: SubAgentStep['status']
  runFailed?: boolean
}) {
  if (status === 'done') {
    return <StatusIcon status="success" size={14} />
  }
  if (status === 'running') {
    return (
      <span className="inline-flex text-[var(--accent)]">
        <ActivityRingIcon size={14} />
      </span>
    )
  }
  if (runFailed) {
    return <StatusIcon status="error" size={14} />
  }
  return (
    <span className="inline-flex text-[var(--status-warn-text)]">
      <ClockTaskIcon size={14} />
    </span>
  )
}

function getStepTone(status: SubAgentStep['status'], runFailed: boolean): string {
  if (status === 'done') return 'var(--status-ok-dot)'
  if (status === 'running') return 'var(--accent)'
  if (runFailed) return 'var(--status-err-dot)'
  return 'var(--status-warn-dot)'
}

function getStepStatusLabel(
  status: SubAgentStep['status'],
  runFailed: boolean
): string {
  if (status === 'done') return '已完成'
  if (status === 'running') return '执行中'
  if (runFailed) return '异常'
  if (status === 'waiting') return '等待中'
  return '已暂停'
}

function runDuration(run: SubAgentRun, now: number): number {
  const end = isSubAgentActive(run) ? Math.max(now, run.startedAt) : run.updatedAt
  return Math.max(0, end - run.startedAt)
}

function sortRuns(runs: readonly SubAgentRun[]): SubAgentRun[] {
  const statusOrder: Record<SubAgentRun['status'], number> = {
    running: 0,
    'waiting-approval': 1,
    paused: 2,
    failed: 3,
    completed: 4
  }
  return [...runs].sort(
    (left, right) =>
      statusOrder[left.status] - statusOrder[right.status] ||
      right.updatedAt - left.updatedAt ||
      right.startedAt - left.startedAt
  )
}

function getRunVariant(runId: string): number {
  return Array.from(runId).reduce(
    (value, character) => value + character.charCodeAt(0),
    0
  )
}

function RunCard({
  run,
  now,
  onOpen
}: {
  run: SubAgentRun
  now: number
  onOpen: () => void
}) {
  const active = isSubAgentActive(run)
  const doneSteps = run.steps.filter((step) => step.status === 'done').length
  const previewSteps = run.steps.slice(-2)
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`查看子代理 ${run.title}`}
      className={`group relative w-full overflow-hidden rounded-2xl border bg-[var(--bg-elevated)] p-3.5 text-left shadow-[var(--shadow-inline-card)] transition-[border-color,background-color,box-shadow] duration-150 hover:border-[var(--accent)] hover:shadow-[var(--shadow-composer)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        active
          ? 'border-[var(--accent)]/35'
          : 'border-[var(--border-hairline)]'
      }`}
    >
      {active && (
        <span
          aria-hidden="true"
          className="absolute inset-y-3 left-0 w-0.5 rounded-r-full bg-[var(--accent)]"
        />
      )}
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
          <SubAgentGlyph variant={getRunVariant(run.id)} size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-start justify-between gap-2">
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-semibold leading-5 text-[var(--ink-primary)]">
                {run.title}
              </span>
              <span className="mt-0.5 block truncate text-[11.5px] leading-4 text-[var(--ink-secondary)]">
                {run.role ? `${run.role} · ` : ''}
                {run.hostAlias}
              </span>
            </span>
            <RunStatusChip status={run.status} />
          </span>
        </span>
      </div>

      {previewSteps.length > 0 ? (
        <span className="mt-3 block space-y-1.5 pl-0.5">
          {previewSteps.map((step) => (
            <span
              key={step.id}
              className="flex min-w-0 items-center gap-2 text-[12px] leading-5 text-[var(--ink-secondary)]"
            >
              <StepStatusIcon status={step.status} runFailed={run.status === 'failed'} />
              <span className="min-w-0 flex-1 truncate text-[var(--ink-primary)]">
                {step.label}
              </span>
            </span>
          ))}
        </span>
      ) : (
        <span className="mt-3 block truncate rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)]">
          {run.resultSummary || run.messages?.[0]?.content || '等待子代理开始执行'}
        </span>
      )}

      <span className="mt-3 flex items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-[11px] text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-1">
          <ClockTaskIcon size={11} />
          <span className="font-mono tabular-nums">
            {formatCommandDuration(runDuration(run, now))}
          </span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono tabular-nums">
          {doneSteps}/{run.steps.length} 步
        </span>
        <span className="min-w-0 flex-1 truncate text-right">
          {run.modelLabel || run.modelId || '子代理'}
        </span>
        <ChevronRightIcon
          size={12}
          className="shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
        />
      </span>
    </button>
  )
}

export function SubAgentRunList({ runs, onOpenRun }: SubAgentRunListProps) {
  const now = useNow(1_000)
  const sortedRuns = useMemo(() => sortRuns(runs), [runs])
  const activeRuns = sortedRuns.filter((run) => ACTIVE_RUN_STATUSES.has(run.status))
  const historyRuns = sortedRuns.filter((run) => !ACTIVE_RUN_STATUSES.has(run.status))
  const runningCount = runs.filter(isSubAgentActive).length
  const historyCount = runs.filter((run) => !ACTIVE_RUN_STATUSES.has(run.status)).length

  if (runs.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10">
        <div className="max-w-[290px] text-center">
          <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
            <SubAgentTreeIcon size={19} />
          </span>
          <h2 className="mt-3 text-[15px] font-semibold text-[var(--ink-primary)]">
            暂无子代理运行
          </h2>
          <p className="mt-1 text-[12.5px] leading-5 text-[var(--ink-secondary)]">
            主代理委派任务后，运行中和已完成的子代理会集中显示在这里。
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="@container mx-auto w-full max-w-[760px] px-3.5 py-4 @[520px]:px-5 @[520px]:py-5">
      <header className="mb-4 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[19px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
            子代理运行
          </h1>
          <p className="mt-1 text-[12.5px] text-[var(--ink-secondary)]">
            查看当前会话中所有正在执行和历史子代理任务
          </p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
            runningCount > 0
              ? 'border-[var(--accent)]/25 bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
          }`}
        >
          {runningCount > 0 && <ActivityRingIcon size={11} />}
          {runningCount} 运行中
        </span>
      </header>

      {activeRuns.length > 0 && (
        <section className="mb-5">
          <div className="mb-2 flex items-center justify-between px-0.5">
            <h2 className="text-[12px] font-semibold text-[var(--ink-secondary)]">当前运行</h2>
            <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
              {activeRuns.length}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 @[680px]:grid-cols-2">
            {activeRuns.map((run) => (
              <RunCard
                key={run.id}
                run={run}
                now={now}
                onOpen={() => onOpenRun(run.id)}
              />
            ))}
          </div>
        </section>
      )}

      {historyRuns.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between px-0.5">
            <h2 className="text-[12px] font-semibold text-[var(--ink-secondary)]">历史运行</h2>
            <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
              {historyCount}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 @[680px]:grid-cols-2">
            {historyRuns.map((run) => (
              <RunCard
                key={run.id}
                run={run}
                now={now}
                onOpen={() => onOpenRun(run.id)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function getTaskMessage(messages: readonly SubAgentMessage[]): SubAgentMessage | null {
  return (
    messages.find((message) => message.from === 'parent' && message.kind === 'task') ??
    messages.find((message) => message.from === 'parent') ??
    null
  )
}

interface StepEntry {
  step: SubAgentStep
  index: number
}

function StepTimelineList({
  entries,
  runFailed,
  expandedStepIds,
  onToggleStep,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: {
  entries: StepEntry[]
  runFailed: boolean
  expandedStepIds: ReadonlySet<string>
  onToggleStep: (stepId: string) => void
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}) {
  const listRef = useRef<HTMLOListElement>(null)
  const [lastArcOffset, setLastArcOffset] = useState(9)
  const lastStepId = entries[entries.length - 1]?.step.id ?? null

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const lastRow = list.lastElementChild
    if (!(lastRow instanceof HTMLElement)) return
    const updateOffset = () => {
      setLastArcOffset(Math.max(9, lastRow.offsetTop + 9))
    }
    updateOffset()
    const observer = new ResizeObserver(updateOffset)
    observer.observe(list)
    observer.observe(lastRow)
    return () => observer.disconnect()
  }, [entries.length, lastStepId])

  return (
    <ol
      ref={listRef}
      aria-label="执行步骤"
      className="relative ml-[7px] space-y-0.5"
    >
      <span
        aria-hidden="true"
        className="absolute left-0 top-0 w-0.5 rounded-b-full"
        style={{
          backgroundColor: 'var(--status-ok-dot)',
          height: `${lastArcOffset}px`
        }}
      />
      {entries.map(({ step, index }) => {
        const tone = getStepTone(step.status, runFailed)
        const showStatus = step.status !== 'done'
        const expanded = expandedStepIds.has(step.id)
        const detailId = `subagent-step-detail-${step.id}`
        return (
          <li key={step.id} className="relative">
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={detailId}
              onClick={() => onToggleStep(step.id)}
              className="group relative flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-md pl-7 pr-0.5 text-left focus-visible:outline-none"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 28 18"
                className="pointer-events-none absolute left-0 top-0 h-[18px] w-7 overflow-visible"
              >
                <path
                  d="M1 9C1 14 5 18 10.5 18H28"
                  fill="none"
                  stroke={tone}
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <StepStatusIcon status={step.status} runFailed={runFailed} />
              <span
                className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] py-1.5 pl-2 pr-1.5 transition-colors ${
                  expanded
                    ? 'bg-[var(--bg-subtle)]/75'
                    : 'group-hover:bg-[var(--bg-subtle)]/70 group-focus-visible:bg-[var(--bg-subtle)]/70'
                }`}
              >
                <span className="min-w-0 flex-1 select-text truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {step.label}
                </span>
                <span
                  className="shrink-0 font-mono text-[10px] tabular-nums"
                  style={{ color: showStatus ? tone : 'var(--ink-secondary)' }}
                >
                  {showStatus
                    ? getStepStatusLabel(step.status, runFailed)
                    : String(index + 1).padStart(2, '0')}
                </span>
                <ChevronRightIcon
                  size={11}
                  className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    expanded ? 'rotate-90' : ''
                  }`}
                />
              </span>
            </button>
            <Collapse open={expanded} lightweight unmountWhenClosed durationMs={200}>
              <div
                id={detailId}
                className="ml-[60px] mr-1 mb-2 mt-1 select-text rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[11.5px] leading-[1.6] text-[var(--ink-secondary)]"
              >
                <div className="mb-1 flex items-center gap-1.5 text-[10.5px] opacity-80">
                  <span className="font-mono tabular-nums">
                    步骤 {String(index + 1).padStart(2, '0')}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{getStepStatusLabel(step.status, runFailed)}</span>
                </div>
                {step.trace ? (
                  <div className="mt-1.5">
                    <ProcessTrace
                      entries={[step.trace]}
                      defaultExpanded
                      onOpenAuditDrawer={onOpenAuditDrawer}
                      onOpenExecSessionView={onOpenExecSessionView}
                    />
                  </div>
                ) : (
                  <p className="break-words whitespace-pre-wrap text-[var(--ink-secondary)]">
                    {step.label}
                  </p>
                )}
              </div>
            </Collapse>
          </li>
        )
      })}
    </ol>
  )
}

export function SubAgentRunDetail({
  run,
  onTogglePause,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: SubAgentRunDetailProps) {
  const active = isSubAgentActive(run)
  const now = useNow(active ? 1_000 : 60_000)
  const [taskExpanded, setTaskExpanded] = useState(false)
  const [stepsExpanded, setStepsExpanded] = useState(false)
  const [expandedStepIds, setExpandedStepIds] = useState<Set<string>>(() => new Set())
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const messages = useMemo(() => run.messages ?? [], [run.messages])
  const taskMessage = useMemo(() => getTaskMessage(messages), [messages])
  const doneSteps = run.steps.filter((step) => step.status === 'done').length
  const taskText = taskMessage?.content.trim() || run.title
  const variant = getRunVariant(run.id)
  const activeStepIndex = run.steps.findIndex(
    (step) => step.status === 'running' || step.status === 'waiting'
  )
  const previewCount = 4
  let previewStart =
    run.steps.length <= previewCount ? 0 : Math.max(0, run.steps.length - previewCount)
  if (activeStepIndex >= 0 && run.steps.length > previewCount) {
    previewStart = Math.max(
      0,
      Math.min(activeStepIndex - 1, run.steps.length - previewCount)
    )
  }
  const previewSteps = run.steps
    .slice(previewStart, previewStart + previewCount)
    .map((step, offset) => ({ step, index: previewStart + offset }))
  const stepsCanExpand = run.steps.length > previewSteps.length
  const visibleStepEntries = stepsExpanded
    ? run.steps.map((step, index) => ({ step, index }))
    : previewSteps

  const handleTogglePause = async () => {
    if (toggling) return
    setToggling(true)
    setToggleError(null)
    try {
      const updated = await onTogglePause(run.id)
      if (!updated) setToggleError('无法更新运行状态')
    } catch (error) {
      setToggleError(error instanceof Error ? error.message : '无法更新运行状态')
    } finally {
      setToggling(false)
    }
  }

  const toggleStepDetails = (stepId: string) => {
    setExpandedStepIds((previous) => {
      const next = new Set(previous)
      if (next.has(stepId)) next.delete(stepId)
      else next.add(stepId)
      return next
    })
  }

  return (
    <div
      className="@container flex h-full min-h-0 w-full min-w-0 flex-col px-3 py-3 @[560px]:px-4 @[560px]:py-4"
    >
      <header className="flex shrink-0 items-center gap-3 px-1.5 pb-3">
        <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)] shadow-[var(--shadow-inline-card)]">
          <SubAgentGlyph variant={variant} size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="truncate text-[16px] font-semibold leading-6 tracking-[-0.01em] text-[var(--ink-primary)]">
                {run.role || '子代理运行'}
              </h1>
              <p className="mt-0.5 truncate text-[12px] text-[var(--ink-secondary)]">
                {run.hostAlias}
                {run.modelLabel || run.modelId
                  ? ` · ${run.modelLabel || run.modelId}`
                  : ''}
              </p>
            </div>
            <RunStatusChip status={run.status} />
          </div>
        </div>
      </header>

      <div
        className="flex min-h-0 flex-col overflow-hidden rounded-[20px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-4 shadow-[var(--shadow-inline-card)] transition-[flex-grow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] @[560px]:px-5 @[560px]:py-5"
        style={{ flexGrow: stepsExpanded ? 1 : 0 }}
      >
        <div
          className={`relative min-w-0 ${
            stepsExpanded ? 'flex min-h-0 flex-1 flex-col' : ''
          }`}
        >
          <div className="relative shrink-0">
            {run.steps.length > 0 && (
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-[7px] top-[9px] w-0.5 rounded-t-full"
                style={{ backgroundColor: 'var(--status-ok-dot)' }}
              />
            )}
            <section className="relative shrink-0">
              <button
                type="button"
                aria-expanded={taskExpanded}
                aria-controls={`subagent-task-${run.id}`}
                onClick={() => setTaskExpanded((expanded) => !expanded)}
                className="group relative flex w-full min-w-0 items-start gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                  <span
                    aria-hidden="true"
                    className="relative z-10 h-2 w-2 rounded-full bg-[var(--ink-primary)]"
                  />
                </span>
                <span
                  title={summarizeText(taskText)}
                  className="min-w-0 flex-1 truncate text-[14px] font-medium leading-5 text-[var(--ink-primary)]"
                >
                  {summarizeText(taskText)}
                </span>
                <ChevronRightIcon
                  size={13}
                  className={`mt-1 shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    taskExpanded ? 'rotate-90' : ''
                  }`}
                />
              </button>
              <Collapse open={taskExpanded} lightweight unmountWhenClosed durationMs={220}>
                <div
                  id={`subagent-task-${run.id}`}
                  className="ml-7 mt-2 pr-1"
                >
                  <VerticalScrollPreview
                    maxHeight="140px"
                    previewKey={taskText}
                    label="任务目标详情，可滚动查看全文"
                  >
                    <div className="select-text break-words text-[12.5px] leading-5 text-[var(--ink-secondary)]">
                      <MarkdownBlocks content={taskText} />
                    </div>
                  </VerticalScrollPreview>
                </div>
              </Collapse>
            </section>

            {run.steps.length > 0 && (
              <div className="relative mt-4 pb-2">
                {stepsCanExpand ? (
                  <button
                    type="button"
                    aria-expanded={stepsExpanded}
                    onClick={() => setStepsExpanded((expanded) => !expanded)}
                    className="group relative flex w-full items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <span className="inline-flex h-5 w-4 shrink-0 items-center justify-center text-[var(--ink-secondary)]">
                      <BranchForkIcon size={13} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--ink-secondary)]">
                      拆分为 {run.steps.length} 个执行步骤
                    </span>
                    <ChevronRightIcon
                      size={13}
                      className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        stepsExpanded ? 'rotate-90' : ''
                      }`}
                    />
                  </button>
                ) : (
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-5 w-4 shrink-0 items-center justify-center text-[var(--ink-secondary)]">
                      <BranchForkIcon size={13} />
                    </span>
                    <span className="text-[12.5px] text-[var(--ink-secondary)]">
                      拆分为 {run.steps.length} 个执行步骤
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {run.steps.length > 0 && (
            <div
              key={stepsExpanded ? 'expanded' : 'preview'}
              className={`subagent-step-list-transition ${
                stepsExpanded ? 'flex min-h-0 flex-1 flex-col' : ''
              }`}
            >
              {stepsExpanded ? (
                <VerticalScrollPreview
                  fillAvailable
                  previewKey={run.steps
                    .map((step) => `${step.id}:${step.status}:${step.label}`)
                    .join('\n')}
                  label="全部执行步骤，可滚动查看"
                >
                  <StepTimelineList
                    entries={visibleStepEntries}
                    runFailed={run.status === 'failed'}
                    expandedStepIds={expandedStepIds}
                    onToggleStep={toggleStepDetails}
                    onOpenAuditDrawer={onOpenAuditDrawer}
                    onOpenExecSessionView={onOpenExecSessionView}
                  />
                </VerticalScrollPreview>
              ) : (
                <StepTimelineList
                  entries={visibleStepEntries}
                  runFailed={run.status === 'failed'}
                  expandedStepIds={expandedStepIds}
                  onToggleStep={toggleStepDetails}
                  onOpenAuditDrawer={onOpenAuditDrawer}
                  onOpenExecSessionView={onOpenExecSessionView}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <footer className="mt-3 flex shrink-0 flex-wrap items-center gap-2 px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="min-w-[64px]">
            <div className="text-[10.5px] text-[var(--ink-secondary)]">用时</div>
            <div className="mt-0.5 font-mono text-[12px] font-medium tabular-nums text-[var(--ink-primary)]">
              {formatCommandDuration(runDuration(run, now))}
            </div>
          </div>
          <span aria-hidden="true" className="h-7 w-px bg-[var(--border-hairline)]" />
          <div className="min-w-[54px]">
            <div className="text-[10.5px] text-[var(--ink-secondary)]">步骤</div>
            <div className="mt-0.5 font-mono text-[12px] font-medium tabular-nums text-[var(--ink-primary)]">
              {doneSteps}/{run.steps.length}
            </div>
          </div>
          <span
            aria-hidden="true"
            className="hidden h-7 w-px bg-[var(--border-hairline)] @[470px]:block"
          />
          <div className="hidden min-w-0 @[470px]:block">
            <div className="text-[10.5px] text-[var(--ink-secondary)]">更新</div>
            <div
              className="mt-0.5 font-mono text-[11.5px] font-medium tabular-nums text-[var(--ink-primary)]"
            >
              {new Date(run.updatedAt).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
              })}
            </div>
          </div>
        </div>
        {(run.status === 'running' || run.status === 'paused') && (
          <button
            type="button"
            disabled={toggling}
            onClick={() => void handleTogglePause()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[var(--btn-solid-bg)] px-3.5 text-[12px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-wait disabled:opacity-60"
          >
            {toggling ? (
              <ActivityRingIcon size={12} />
            ) : run.status === 'paused' ? (
              <Play size={12} fill="currentColor" />
            ) : (
              <Pause size={12} fill="currentColor" />
            )}
            {run.status === 'paused' ? '继续运行' : '暂停'}
          </button>
        )}
        {toggleError && (
          <div role="alert" className="w-full text-[11px] text-[var(--status-err-ink)]">
            {toggleError}
          </div>
        )}
      </footer>
    </div>
  )
}
