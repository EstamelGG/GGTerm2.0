import {
  useEffect,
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
  ChevronDownIcon,
  ChevronRightIcon,
  ClockTaskIcon,
  SubAgentGlyph,
  SubAgentTreeIcon
} from './Icons'
import { MarkdownBlocks } from './MarkdownBlocks'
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
  fadeColor = 'var(--bg-elevated)'
}: {
  children: ReactNode
  maxHeight: string
  previewKey: string
  label: string
  fadeColor?: string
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
    <div className="relative min-w-0">
      <div
        ref={scrollRef}
        role="region"
        aria-label={label}
        tabIndex={0}
        className="subagent-text-preview overflow-y-auto overscroll-y-auto pr-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        style={{ maxHeight }}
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

function CollapsibleDetailRow({
  contentId,
  label,
  summary,
  leading,
  trailing,
  open,
  onToggle,
  previewKey,
  previewLabel,
  maxHeight,
  children
}: {
  contentId: string
  label: string
  summary: string
  leading?: ReactNode
  trailing?: ReactNode
  open: boolean
  onToggle: () => void
  previewKey: string
  previewLabel: string
  maxHeight: string
  children: ReactNode
}) {
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={onToggle}
        className="group flex min-h-12 w-full min-w-0 items-center gap-2.5 px-4 text-left transition-colors hover:bg-[var(--bg-subtle)]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] @[560px]:px-5"
      >
        {leading && <span className="inline-flex shrink-0 items-center">{leading}</span>}
        <span className="shrink-0 text-[12.5px] font-medium text-[var(--ink-primary)]">
          {label}
        </span>
        <span
          title={summary}
          className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-secondary)]"
        >
          {summary}
        </span>
        {trailing && (
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--ink-secondary)]">
            {trailing}
          </span>
        )}
        <ChevronRightIcon
          size={12}
          className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            open ? 'rotate-90' : ''
          }`}
        />
      </button>
      <Collapse open={open} lightweight unmountWhenClosed durationMs={220}>
        <div
          id={contentId}
          className="px-4 pb-4 pt-0.5 @[560px]:px-5"
        >
          <VerticalScrollPreview
            maxHeight={maxHeight}
            previewKey={previewKey}
            label={previewLabel}
            fadeColor="var(--bg-canvas)"
          >
            <div className="break-words pr-1 text-[12.5px] leading-5 text-[var(--ink-secondary)]">
              {children}
            </div>
          </VerticalScrollPreview>
        </div>
      </Collapse>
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

function getResultMessage(
  messages: readonly SubAgentMessage[]
): SubAgentMessage | null {
  return (
    [...messages]
      .reverse()
      .find((message) => message.from === 'subagent' && message.kind === 'result') ?? null
  )
}

function getMessageLabel(message: SubAgentMessage): string {
  if (message.from === 'user') return '人工指示'
  if (message.from === 'parent') return '主代理指示'
  if (message.kind === 'question') return '请求确认'
  if (message.kind === 'progress') return '进度更新'
  if (message.kind === 'result') return '阶段结果'
  return '子代理记录'
}

function formatMessageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
}

export function SubAgentRunDetail({ run, onTogglePause }: SubAgentRunDetailProps) {
  const active = isSubAgentActive(run)
  const now = useNow(active ? 1_000 : 60_000)
  const [showAllMessages, setShowAllMessages] = useState(false)
  const [openDetailRows, setOpenDetailRows] = useState<Record<string, boolean>>({})
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const messages = useMemo(() => run.messages ?? [], [run.messages])
  const taskMessage = useMemo(() => getTaskMessage(messages), [messages])
  const resultMessage = useMemo(() => getResultMessage(messages), [messages])
  const resultText = run.resultSummary?.trim() || resultMessage?.content.trim() || ''
  const excludedMessageIds = new Set<string>(
    [taskMessage?.id, resultMessage?.id].filter((id): id is string => Boolean(id))
  )
  const otherMessages = messages.filter((message) => !excludedMessageIds.has(message.id))
  const visibleMessages = showAllMessages ? otherMessages : otherMessages.slice(-3)
  const hiddenMessageCount = otherMessages.length - visibleMessages.length
  const doneSteps = run.steps.filter((step) => step.status === 'done').length
  const taskText = taskMessage?.content.trim() || run.title
  const variant = getRunVariant(run.id)
  const activeStep =
    run.steps.find((step) => step.status === 'running' || step.status === 'waiting') ??
    run.steps[run.steps.length - 1]
  const stepsSummary =
    run.steps.length === 0
      ? '暂无执行步骤'
      : doneSteps === run.steps.length
        ? `${run.steps.length} 步全部完成`
        : `${doneSteps}/${run.steps.length} 已完成${activeStep ? ` · ${activeStep.label}` : ''}`
  const resultLabel =
    run.status === 'failed'
      ? '异常信息'
      : resultText
        ? '最终结论'
        : run.status === 'paused'
          ? '已暂停'
          : '正在整理结论'
  const resultSummary = resultText
    ? summarizeText(resultText)
    : run.status === 'paused'
      ? '子代理已暂停，继续运行后更新'
      : '任务完成后在这里查看'
  const resultLeading =
    run.status === 'failed' ? (
      <StatusIcon status="error" size={14} />
    ) : resultText ? (
      <StatusIcon status="success" size={14} />
    ) : run.status === 'paused' ? (
      <span className="inline-flex text-[var(--status-warn-text)]">
        <ClockTaskIcon size={14} />
      </span>
    ) : (
      <ActivityRingIcon size={13} />
    )
  const isDetailRowOpen = (key: string) => Boolean(openDetailRows[key])
  const toggleDetailRow = (key: string) => {
    setOpenDetailRows((previous) => ({ ...previous, [key]: !previous[key] }))
  }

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

  return (
    <div className="@container w-full min-w-0">
      <header className="flex items-start gap-3 border-b border-[var(--border-panel)] px-4 py-4 @[560px]:px-5">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)]">
          <SubAgentGlyph variant={variant} size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="break-words text-[15.5px] font-semibold leading-6 tracking-[-0.01em] text-[var(--ink-primary)]">
                {run.title}
              </h1>
              <p className="mt-0.5 truncate text-[12px] text-[var(--ink-secondary)]">
                {run.role || '子代理任务'} · {run.hostAlias}
              </p>
            </div>
            <RunStatusChip status={run.status} />
          </div>
        </div>
      </header>

      <div className="min-w-0">
        <section className="border-b border-[var(--border-panel)]">
          <CollapsibleDetailRow
            contentId={`subagent-task-${run.id}`}
            label="任务目标"
            summary={summarizeText(taskText)}
            leading={
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[var(--ink-secondary)]"
              />
            }
            open={isDetailRowOpen('task')}
            onToggle={() => toggleDetailRow('task')}
            previewKey={taskText}
            previewLabel="任务目标详情，可滚动查看全文"
            maxHeight="140px"
          >
            <div className="select-text">
              <MarkdownBlocks content={taskText} />
            </div>
          </CollapsibleDetailRow>
        </section>

        {run.steps.length > 0 && (
          <section className="border-b border-[var(--border-panel)]">
            <CollapsibleDetailRow
              contentId={`subagent-steps-${run.id}`}
              label="执行步骤"
              summary={stepsSummary}
              leading={<BranchForkIcon size={13} />}
              open={isDetailRowOpen('steps')}
              onToggle={() => toggleDetailRow('steps')}
              previewKey={run.steps
                .map((step) => `${step.id}:${step.status}:${step.label}`)
                .join('\n')}
              previewLabel="执行步骤详情，可滚动查看全部步骤"
              maxHeight="224px"
            >
              <ol className="space-y-0.5">
                {run.steps.map((step, index) => (
                  <li
                    key={step.id}
                    title={step.label}
                    className="flex h-8 min-w-0 items-center gap-2.5"
                  >
                    <span className="shrink-0">
                      <StepStatusIcon
                        status={step.status}
                        runFailed={run.status === 'failed'}
                      />
                    </span>
                    <span className="min-w-0 flex-1 select-text truncate">
                      {step.label}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-75">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </li>
                ))}
              </ol>
            </CollapsibleDetailRow>
          </section>
        )}

        {otherMessages.length > 0 && (
          <section className="border-b border-[var(--border-panel)]">
            <div className="flex h-10 items-center justify-between gap-2 px-4 @[560px]:px-5">
              <h2 className="text-[11px] font-semibold text-[var(--ink-secondary)]">
                运行记录
              </h2>
              <span className="font-mono text-[10px] tabular-nums text-[var(--ink-secondary)]">
                {otherMessages.length}
              </span>
            </div>
            {hiddenMessageCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllMessages(true)}
                className="flex h-8 w-full items-center gap-1.5 px-4 text-left text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)]/60 hover:text-[var(--ink-primary)] @[560px]:px-5"
              >
                <ChevronDownIcon size={11} />
                展开更早的 {hiddenMessageCount} 条记录
              </button>
            )}
            <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
              {visibleMessages.map((message) => {
                const isQuestion = message.kind === 'question'
                const label = getMessageLabel(message)
                return (
                  <CollapsibleDetailRow
                    key={message.id}
                    contentId={`subagent-message-${run.id}-${message.id}`}
                    label={label}
                    summary={summarizeText(message.content)}
                    leading={
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${
                          isQuestion
                            ? 'bg-[var(--warning-border)]'
                            : 'bg-[var(--border-control)]'
                        }`}
                      />
                    }
                    trailing={formatMessageTime(message.createdAt)}
                    open={isDetailRowOpen(`message:${message.id}`)}
                    onToggle={() => toggleDetailRow(`message:${message.id}`)}
                    previewKey={message.content}
                    previewLabel={`${label}详情，可滚动查看全文`}
                    maxHeight="140px"
                  >
                    <div className="select-text">
                      <MarkdownBlocks content={message.content} />
                    </div>
                  </CollapsibleDetailRow>
                )
              })}
            </div>
          </section>
        )}

        {(resultText || active || run.status === 'paused') && (
          <section>
            <CollapsibleDetailRow
              contentId={`subagent-result-${run.id}`}
              label={resultLabel}
              summary={resultSummary}
              leading={resultLeading}
              open={isDetailRowOpen('result')}
              onToggle={() => toggleDetailRow('result')}
              previewKey={resultText || resultSummary}
              previewLabel={`${resultLabel}详情，可滚动查看全文`}
              maxHeight="140px"
            >
              {resultText ? (
                <div className="select-text">
                  <MarkdownBlocks content={resultText} />
                </div>
              ) : (
                <span>
                  {run.status === 'paused'
                    ? '子代理已暂停，继续运行后会更新执行记录和结论。'
                    : '子代理仍在执行，完成后会在这里沉淀结果。'}
                </span>
              )}
            </CollapsibleDetailRow>
          </section>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-2 px-4 py-3 @[560px]:px-5">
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
            <div className="text-[10.5px] text-[var(--ink-secondary)]">模型</div>
            <div
              title={run.modelLabel || run.modelId}
              className="mt-0.5 max-w-[140px] truncate text-[11.5px] font-medium text-[var(--ink-primary)]"
            >
              {run.modelLabel || run.modelId || '默认模型'}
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
