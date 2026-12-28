import { translate } from '@shared/i18n'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SlashCommandDef } from '@shared/composer-directives'
import type { ChatMessage, MessagePart } from '@shared/types'
import { collectExecShellSessions } from '../utils/exec-sessions'
import { formatHostAlias } from '../utils/host-alias'
import { Collapse } from './Collapse'
import { HostTraceLocation } from './HostTraceLocation'
import { ChartBlock } from './ChartBlock'
import { ContextCompactionNotice } from './ContextCompactionNotice'
import { TopologyDiagram } from './TopologyDiagram'
import { ActivityRingIcon, ChevronRightIcon, TerminalPromptIcon } from './Icons'
import { MarkdownBlocks } from './MarkdownBlocks'
import {
  getProcessCategory,
  getProcessCategoryIcon,
  ProcessTrace,
  PROCESS_CATEGORY_PRIORITY,
  type ProcessCategory,
  type ProcessTraceEntry
} from './ProcessTrace'

type TextPart = Extract<MessagePart, { type: 'text' }>
type SubAgentPart = Extract<MessagePart, { type: 'subagent-summary' }>
type UserChoicePart = Extract<MessagePart, { type: 'user-choice-request' }>
type SecretRequestPart = Extract<MessagePart, { type: 'secret-request' }>
type TopologyPart = Extract<MessagePart, { type: 'topology' }>
type ChartPart = Extract<MessagePart, { type: 'chart' }>
interface ProcessSegment {
  category: ProcessCategory
  count: number
  running: number
}
interface ProcessGroup {
  type: 'process'
  id: string
  category: ProcessCategory
  entries: ProcessTraceEntry[]
  running: number
  segments: ProcessSegment[]
}
type SteeringPart = Extract<MessagePart, { type: 'steering' }>
type Step =
  | TextPart
  | SteeringPart
  | SubAgentPart
  | UserChoicePart
  | SecretRequestPart
  | Extract<MessagePart, { type: 'context-compaction' }>
  | ProcessGroup
type TimelineItem = Step | TopologyPart | ChartPart

/** Group only adjacent operations. A public update always starts a new section. */
export function getTaskActivityLayout(parts: readonly MessagePart[]) {
  const steps: Step[] = []
  const topologies: TopologyPart[] = []
  const charts: ChartPart[] = []
  const timeline: TimelineItem[] = []
  let answer: TextPart[] = []
  let failedCount = 0
  let pendingApproval = false
  let pendingChoice = false
  let pendingSecret = false
  let busy = false
  let thinking = true
  const flushAnswer = () => {
    if (!answer.length) return
    steps.push(...answer)
    timeline.push(...answer)
    answer = []
  }
  for (const part of parts) {
    if (part.type === 'image') continue
    if (part.type === 'reasoning') {
      thinking = true
      continue
    }
    if (part.type === 'text') {
      if (!part.text.trim()) continue
      // A reasoning break can separate two public messages without a tool call.
      if (thinking && answer.length) flushAnswer()
      answer.push(part)
      thinking = false
      continue
    }

    flushAnswer()
    thinking = true
    if (part.type === 'steering') {
      steps.push(part)
      timeline.push(part)
      continue
    }
    if (part.type === 'subagent-summary' || part.type === 'context-compaction') {
      steps.push(part)
      timeline.push(part)
      if (part.type === 'context-compaction' && part.status === 'failed') failedCount++
      busy ||= part.type === 'subagent-summary' ? part.runningCount > 0 : part.status === 'running'
      continue
    }
    if (part.type === 'topology') {
      topologies.push(part)
      timeline.push(part)
      continue
    }
    if (part.type === 'chart') {
      charts.push(part)
      timeline.push(part)
      continue
    }
    if (part.type === 'user-choice-request') {
      steps.push(part)
      timeline.push(part)
      if (part.status === 'pending') {
        pendingChoice = true
        busy = true
      }
      continue
    }
    if (part.type === 'secret-request') {
      steps.push(part)
      timeline.push(part)
      if (part.status === 'pending') {
        pendingSecret = true
        busy = true
      }
      continue
    }
    if (part.status === 'pending') {
      pendingApproval = true
      continue
    }
    const entry: ProcessTraceEntry = part.type === 'execution-badge'
      ? { kind: 'execution', part }
      : { kind: 'approval', part }
    const category = getProcessCategory(entry)
    const running = part.status === 'running' || part.status === 'approved'
    busy ||= running
    if (part.status === 'failed' || part.status === 'rejected') failedCount++
    const previous = timeline.at(-1)
    if (previous?.type === 'process') {
      previous.entries.push(entry)
      if (running) previous.running++
      const segment = previous.segments.find((item) => item.category === category)
      if (segment) {
        segment.count += 1
        if (running) segment.running += 1
      } else {
        previous.segments.push({
          category,
          count: 1,
          running: Number(running)
        })
      }
    } else {
      const group: ProcessGroup = {
        type: 'process',
        id: part.id,
        category,
        entries: [entry],
        running: Number(running),
        segments: [{ category, count: 1, running: Number(running) }]
      }
      steps.push(group)
      timeline.push(group)
    }
  }
  let status: string | null = null
  if (pendingSecret) status = translate("等待输入密码")
  else if (pendingChoice) status = translate("等待你的选择")
  else if (pendingApproval) status = translate("等待确认")
  // Keep the thinking indicator mounted while a tool is running as well. Tool
  // calls are part of the model's current turn, and removing this row between
  // two parts makes the conversation jump vertically.
  else if (thinking) status = translate("正在思考问题")
  else if (!busy && timeline.length) status = translate("正在生成回复")
  return { steps, answer, topologies, charts, timeline, status, failedCount }
}

export function formatTaskDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (totalSeconds < 1) return translate("不足 1 秒")
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return minutes > 0 ? translate("{0}小时 {1}分钟", { 0: hours, 1: minutes }) : translate("{0}小时", { 0: hours })
  }
  if (minutes > 0) {
    return seconds > 0 ? translate("{0}分钟 {1}秒", { 0: minutes, 1: seconds }) : translate("{0}分钟", { 0: minutes })
  }
  return translate("{0}秒", { 0: seconds })
}

interface TaskActivityProps {
  message: ChatMessage
  onSelectCommand: (command: SlashCommandDef) => void
  renderSteering: (part: SteeringPart) => ReactNode
  renderSubAgents: (part: SubAgentPart) => ReactNode
  renderUserChoice: (part: UserChoicePart) => ReactNode
  renderSecretRequest: (part: SecretRequestPart) => ReactNode
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}

function RollingDigit({ digit }: { digit: string }) {
  const [previousDigit, setPreviousDigit] = useState<string | null>(null)
  const currentRef = useRef(digit)

  useEffect(() => {
    if (digit === currentRef.current) return
    setPreviousDigit(currentRef.current)
    currentRef.current = digit
    const timer = window.setTimeout(() => setPreviousDigit(null), 300)
    return () => window.clearTimeout(timer)
  }, [digit])

  return (
    <span className="rolling-digit" aria-hidden="true">
      {previousDigit !== null && (
        <span
          key={`old-${previousDigit}-${digit}`}
          className="rolling-digit-old"
        >
          {previousDigit}
        </span>
      )}
      <span key={`new-${digit}`} className="rolling-digit-new">
        {digit}
      </span>
    </span>
  )
}

function RollingNumber({ value }: { value: number }) {
  const safeValue = Math.max(0, Math.trunc(value))
  const digits = String(safeValue).split('')
  return (
    <span className="inline-flex items-center align-baseline tabular-nums">
      <span className="sr-only">{safeValue}</span>
      {digits.map((digit, index) => (
        <RollingDigit key={`${digits.length}-${index}`} digit={digit} />
      ))}
    </span>
  )
}

function ProcessSegmentLabel({ segment }: { segment: ProcessSegment }) {
  const count = segment.count
  switch (segment.category) {
    case 'read':
      return (
        <>{(translate("已读取") + " ")}<RollingNumber value={count} />{(" " + translate("个文件"))}</>
      )
    case 'search':
      return (
        <>{(translate("已搜索") + " ")}<RollingNumber value={count} />{(" " + translate("次文件"))}</>
      )
    case 'write':
      return (
        <>{(translate("已修改") + " ")}<RollingNumber value={count} />{(" " + translate("个文件"))}</>
      )
    case 'command':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("条命令"))}</>
      )
    case 'background':
      return (
        <>{(translate("已处理") + " ")}<RollingNumber value={count} />{(" " + translate("个后台任务"))}</>
      )
    case 'browser':
      return (
        <>{(translate("已操作浏览器") + " ")}<RollingNumber value={count} />{(" " + translate("次"))}</>
      )
    case 'mcp':
      return (
        <>{(translate("调用了") + " ")}<RollingNumber value={count} />{(" " + translate("次 MCP 工具"))}</>
      )
    case 'host':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次主机配置操作"))}</>
      )
    case 'workspace':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次工作区操作"))}</>
      )
    case 'automation':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次计划任务操作"))}</>
      )
    case 'skill':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次技能操作"))}</>
      )
    case 'network':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次端口转发操作"))}</>
      )
    case 'permission':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次授权操作"))}</>
      )
    case 'other':
      return (
        <>{(translate("执行了") + " ")}<RollingNumber value={count} />{(" " + translate("次其他操作"))}</>
      )
  }
}

function getPrimaryProcessCategory(segments: readonly ProcessSegment[]): ProcessCategory {
  return (
    PROCESS_CATEGORY_PRIORITY.find((category) =>
      segments.some((segment) => segment.category === category)
    ) ??
    segments[0]?.category ??
    'other'
  )
}

function ProcessGroupRow({
  group,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: { group: ProcessGroup } & Pick<TaskActivityProps, 'onOpenAuditDrawer' | 'onOpenExecSessionView'>) {
  const [open, setOpen] = useState(false)
  const Icon = getProcessCategoryIcon(getPrimaryProcessCategory(group.segments))
  const targets = new Map<string, ProcessTraceEntry['part']>()
  if (!open) {
    for (const { part } of group.entries) {
      if (!part.hostId || part.toolName === 'get_host_details' || part.toolName === 'request_resource_authorization') continue
      const key = JSON.stringify([part.hostId, part.hostAlias, part.hostLocation])
      targets.set(key, part)
    }
  }
  return (
    <div>
      <div
        className={
          open
            ? 'sticky top-0 z-[21] -mx-1 flex bg-[var(--bg-canvas)] px-1'
            : 'flex'
        }
      >
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="inline-flex max-w-full items-center gap-2 rounded-md py-0.5 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
        >
          <Icon size={14} strokeWidth={1.75} className="shrink-0" />
          <span className="tabular-nums">
            {group.segments.map((segment, index) => (
              <span key={`${group.id}-${segment.category}`}>
                {index > 0 && translate("，")}
                <ProcessSegmentLabel segment={segment} />
              </span>
            ))}
          </span>
          <ChevronRightIcon
            size={12}
            className={`transition-transform ${open ? 'rotate-90' : ''}`}
          />
        </button>
      </div>
      {targets.size > 0 && (
        <div className="ml-5 space-y-0.5">
          {Array.from(targets, ([key, part]) => (
            <HostTraceLocation key={key} hostLocation={part.hostLocation} hostAlias={part.hostAlias} hostId={part.hostId} />
          ))}
        </div>
      )}
      <Collapse open={open} lightweight unmountWhenClosed allowOverflowWhenOpen>
        <div className="pt-1 pl-5">
          <ProcessTrace
            entries={group.entries}
            onOpenAuditDrawer={onOpenAuditDrawer}
            onOpenExecSessionView={onOpenExecSessionView}
          />
        </div>
      </Collapse>
    </div>
  )
}

export function TaskActivity({
  message,
  onSelectCommand,
  renderSteering,
  renderSubAgents,
  renderUserChoice,
  renderSecretRequest,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: TaskActivityProps) {
  const { parts, isStreaming, createdAt, completedAt } = message
  const [expanded, setExpanded] = useState(false)
  const [shellSessionsOpen, setShellSessionsOpen] = useState(false)
  const contentId = useId()
  const { steps, answer, topologies, charts, timeline, status, failedCount } = useMemo(
    () => getTaskActivityLayout(parts),
    [parts]
  )
  const interactiveShellSessions = useMemo(() => collectExecShellSessions([parts]), [parts])
  const duration = completedAt === undefined ? translate("执行摘要") : translate("用时 {0}", { 0: formatTaskDuration(completedAt - createdAt) })
  const renderText = (part: TextPart) => (
    <MarkdownBlocks
      key={part.id}
      content={part.text}
      isStreaming={isStreaming && part === parts.at(-1)}
      onSelectCommand={onSelectCommand}
    />
  )
  const hasPendingTarget = parts.some(part =>
    part.type === 'user-choice-request' && part.hostTargetChoice && part.status === 'pending'
  )
  const timelineVisible = isStreaming || expanded || hasPendingTarget
  const renderTimelineItem = (item: TimelineItem) => {
    if (item.type === 'topology') {
      return <TopologyDiagram key={item.id} part={item} />
    }
    if (item.type === 'chart') {
      return <ChartBlock key={item.id} part={item} />
    }
    switch (item.type) {
      case 'text':
        return renderText(item)
      case 'steering':
        return renderSteering(item)
      case 'subagent-summary':
        return renderSubAgents(item)
      case 'user-choice-request':
        return renderUserChoice(item)
      case 'secret-request':
        return renderSecretRequest(item)
      case 'context-compaction':
        return <ContextCompactionNotice key={item.id} part={item} />
      case 'process':
        return (
          <ProcessGroupRow
            key={item.id}
            group={item}
            onOpenAuditDrawer={onOpenAuditDrawer}
            onOpenExecSessionView={onOpenExecSessionView}
          />
        )
    }
  }

  return (
    <>
      {steps.length > 0 && (
        <div className="task-activity min-w-0">
          {!isStreaming && !hasPendingTarget && (
            <div
              className={
                expanded
                  ? 'sticky top-0 z-[20] -mx-1 flex bg-[var(--bg-canvas)] px-1'
                  : 'flex'
              }
            >
              <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                aria-controls={contentId}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg py-0.5 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <span className="tabular-nums">
                  {duration}{failedCount > 0 ? (" " + translate("· {0} 项失败", { 0: failedCount })) : ''}
                </span>
                <ChevronRightIcon
                  size={12}
                  strokeWidth={1.9}
                  className={`shrink-0 transition-transform duration-300 ${expanded ? 'rotate-90' : ''}`}
                />
              </button>
            </div>
          )}
          <Collapse
            open={timelineVisible}
            lightweight
            unmountWhenClosed
            allowOverflowWhenOpen
          >
            <div id={contentId} className={`space-y-3 ${isStreaming ? '' : 'pt-3'}`}>
              {timeline.map(renderTimelineItem)}
              {interactiveShellSessions.length > 0 && (
                <div>
                  <div
                    className={
                      shellSessionsOpen
                        ? 'sticky top-0 z-[21] -mx-1 flex bg-[var(--bg-canvas)] px-1'
                        : 'flex'
                    }
                  >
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
                      <span className="min-w-0 truncate tabular-nums">{(translate("交互式 Shell ·") + " ")}{interactiveShellSessions.length}{(" " + translate("个会话"))}</span>
                      <ChevronRightIcon
                        size={11}
                        className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                          shellSessionsOpen ? 'rotate-90' : ''
                        }`}
                      />
                    </button>
                  </div>
                  <Collapse
                    open={shellSessionsOpen}
                    lightweight
                    unmountWhenClosed
                    allowOverflowWhenOpen
                  >
                    <div className="space-y-0.5 pb-1 pl-5">
                      {interactiveShellSessions.map((session) => (
                        <button
                          key={session.sessionId}
                          type="button"
                          onClick={() => onOpenExecSessionView(session.sessionId)}
                          title={translate("只读查看终端：{0}", { 0: session.label })}
                          className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <TerminalPromptIcon size={11} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{session.label}</span>
                          {session.hostAlias &&
                            session.hostAlias !== '本机' &&
                            session.hostAlias !== '工作区' && (
                              <span className="shrink-0 font-mono text-[11px] opacity-70">
                                {formatHostAlias(session.hostAlias)}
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
            </div>
          </Collapse>
        </div>
      )}
      {steps.length === 0
        ? (
            <>
              {topologies.map((part) => (
                <TopologyDiagram key={part.id} part={part} />
              ))}
              {charts.map((part) => (
                <ChartBlock key={part.id} part={part} />
              ))}
            </>
          )
        : !timelineVisible
          ? timeline.map((item) => {
              if (item.type === 'topology') {
                return <TopologyDiagram key={item.id} part={item} />
              }
              if (item.type === 'chart') {
                return <ChartBlock key={item.id} part={item} />
              }
              if (item.type === 'steering') return renderSteering(item)
              return null
            })
          : null}
      {answer.map(renderText)}
      {isStreaming && status && (
        <div role="status" className="inline-flex max-w-full items-center gap-1.5 py-0.5 text-[13px] text-[var(--ink-secondary)]">
          <ActivityRingIcon size={12} className="shrink-0" />
          <span>{status}</span>
        </div>
      )}
    </>
  )
}
