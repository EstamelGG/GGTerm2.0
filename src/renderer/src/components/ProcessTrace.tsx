import { translate } from '@shared/i18n'
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { CircleAlert } from 'lucide-react'
import type { MessagePart } from '@shared/types'
import { HostTraceLocation } from './HostTraceLocation'
import { Collapse } from './Collapse'
import {
  ActivityRingIcon,
  AuditShieldIcon,
  BackgroundTasksIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockTaskIcon,
  CopyIcon,
  EditPencilIcon,
  FileTextIcon,
  GlobeIcon,
  HostNodeIcon,
  LightbulbPlanIcon,
  MoreHorizontalIcon,
  PluginGridIcon,
  PortForwardIcon,
  SearchIcon,
  SettingsGearIcon,
  TerminalPromptIcon
} from './Icons'
import { StatusIcon } from './StatusIcon'
import { hasVerticalOverflow, resolveBottomFollow } from '../utils/scroll-follow'

type ExecutionBadgePart = Extract<MessagePart, { type: 'execution-badge' }>
type ApprovalRequestPart = Extract<MessagePart, { type: 'approval-request' }>

export type ProcessTraceEntry =
  | { kind: 'execution'; part: ExecutionBadgePart }
  | { kind: 'approval'; part: ApprovalRequestPart }

export type ProcessCategory =
  | 'read'
  | 'search'
  | 'write'
  | 'command'
  | 'background'
  | 'browser'
  | 'mcp'
  | 'host'
  | 'workspace'
  | 'automation'
  | 'skill'
  | 'network'
  | 'permission'
  | 'other'

const PROCESS_CATEGORY_ICONS = {
  read: FileTextIcon,
  search: SearchIcon,
  write: EditPencilIcon,
  command: TerminalPromptIcon,
  background: BackgroundTasksIcon,
  browser: GlobeIcon,
  mcp: PluginGridIcon,
  host: HostNodeIcon,
  workspace: SettingsGearIcon,
  automation: ClockTaskIcon,
  skill: LightbulbPlanIcon,
  network: PortForwardIcon,
  permission: AuditShieldIcon,
  other: MoreHorizontalIcon
} as const

const EXACT_TOOL_CATEGORY_GROUPS: ReadonlyArray<{
  category: ProcessCategory
  tools: readonly string[]
}> = [
  {
    category: 'read',
    tools: [
      'local_read_file',
      'sftp_read',
      'local_list_directory',
      'sftp_list',
      'local_open_path',
      'local_reveal_path'
    ]
  },
  {
    category: 'write',
    tools: [
      'local_write_file',
      'sftp_write',
      'sftp_upload',
      'sftp_download',
      'local_mkdir',
      'local_remove',
      'local_rename',
      'sftp_mkdir',
      'sftp_remove',
      'sftp_rename'
    ]
  },
  {
    category: 'host',
    tools: [
      'list_hosts',
      'get_host_details',
      'create_host',
      'update_host',
      'delete_host',
      'move_host_folder',
      'toggle_host_pin',
      'test_host_connection',
      'list_folders',
      'create_folder',
      'update_folder',
      'delete_folder'
    ]
  },
  {
    category: 'workspace',
    tools: [
      'list_projects',
      'create_project',
      'update_project',
      'delete_project',
      'toggle_project_pin',
      'set_project_archived',
      'list_threads',
      'create_thread',
      'update_thread',
      'fork_thread',
      'delete_thread'
    ]
  },
  {
    category: 'automation',
    tools: [
      'list_scheduled_tasks',
      'create_scheduled_task',
      'update_scheduled_task',
      'delete_scheduled_task'
    ]
  },
  {
    category: 'skill',
    tools: ['skill_list', 'skill_read', 'skill_write', 'skill_install']
  },
  {
    category: 'network',
    tools: [
      'list_port_forwards',
      'create_port_forward',
      'update_port_forward',
      'close_port_forward'
    ]
  },
  {
    category: 'permission',
    tools: ['request_resource_authorization']
  },
  {
    category: 'mcp',
    tools: [
      'list_mcp_servers',
      'create_mcp_server',
      'update_mcp_server',
      'delete_mcp_server',
      'test_mcp_server'
    ]
  }
]

const EXACT_TOOL_CATEGORY_BY_NAME = new Map<string, ProcessCategory>(
  EXACT_TOOL_CATEGORY_GROUPS.flatMap((group) =>
    group.tools.map((tool) => [tool, group.category] as const)
  )
)

export const PROCESS_CATEGORY_PRIORITY: readonly ProcessCategory[] = [
  'background',
  'command',
  'write',
  'browser',
  'mcp',
  'network',
  'host',
  'workspace',
  'automation',
  'skill',
  'permission',
  'read',
  'search',
  'other'
]

export function getProcessCategory(entry: ProcessTraceEntry): ProcessCategory {
  const toolName = entry.part.toolName ?? ''
  if (
    entry.part.background === true ||
    toolName === 'run_background_command' ||
    toolName === 'list_exec_sessions' ||
    toolName === 'close_exec_session'
  ) {
    return 'background'
  }
  if (toolName === 'set_asset_pinned') return entry.part.hostId ? 'host' : 'workspace'
  const exactCategory = EXACT_TOOL_CATEGORY_BY_NAME.get(toolName)
  if (exactCategory) return exactCategory
  if (toolName.startsWith('browser_')) return 'browser'
  if (toolName.startsWith('mcp_')) return 'mcp'
  if (toolName === 'exec_command') {
    const summary = entry.part.summary?.trim() ?? ''
    if (/(搜索|检索|查找|search)/i.test(summary)) return 'search'
    if (/(读取|查看.*文件|打开.*文件|read file)/i.test(summary)) return 'read'
    const command = entry.part.command.trim()
    if (!command.includes(';')) {
      if (/(^|[|]\s*)(rg|grep|egrep|fgrep|ag|ack|fd|findstr|Select-String)\b/i.test(command)) {
        return 'search'
      }
      if (/^(cat|head|tail|sed\s+-n|less|more|nl|Get-Content|type)\b/i.test(command)) {
        return 'read'
      }
    }
    return 'command'
  }
  if (toolName === 'write_stdin') {
    return 'command'
  }
  return 'other'
}

export function getProcessCategoryLabel(
  category: ProcessCategory,
  count: number,
  running: boolean
): string {
  switch (category) {
    case 'read':
      return running ? translate("正在读取文件") : translate("已读取 {0} 个文件", { 0: count })
    case 'search':
      return running ? translate("正在搜索文件") : translate("已搜索 {0} 次文件", { 0: count })
    case 'write':
      return running ? translate("正在修改文件") : translate("已修改 {0} 个文件", { 0: count })
    case 'command':
      return translate("{0} {1} 条命令", {
        0: running ? translate("正在执行") : translate("执行了"),
        1: count
      })
    case 'background':
      return running ? translate("正在处理后台任务") : translate("已处理 {0} 个后台任务", { 0: count })
    case 'browser':
      return running ? translate("正在操作浏览器") : translate("已操作浏览器 {0} 次", { 0: count })
    case 'mcp':
      return running ? translate("正在调用 MCP 工具") : translate("调用了 {0} 次 MCP 工具", { 0: count })
    case 'host':
      return running ? translate("正在处理主机配置") : translate("执行了 {0} 次主机配置操作", { 0: count })
    case 'workspace':
      return running ? translate("正在处理工作区操作") : translate("执行了 {0} 次工作区操作", { 0: count })
    case 'automation':
      return running ? translate("正在处理计划任务") : translate("执行了 {0} 次计划任务操作", { 0: count })
    case 'skill':
      return running ? translate("正在处理技能操作") : translate("执行了 {0} 次技能操作", { 0: count })
    case 'network':
      return running ? translate("正在处理端口转发") : translate("执行了 {0} 次端口转发操作", { 0: count })
    case 'permission':
      return running ? translate("正在处理授权操作") : translate("执行了 {0} 次授权操作", { 0: count })
    case 'other':
      return running ? translate("正在处理任务") : translate("已执行 {0} 次其他操作", { 0: count })
  }
}

export function getProcessCategoryIcon(category: ProcessCategory) {
  return PROCESS_CATEGORY_ICONS[category]
}

const OUTPUT_PREVIEW_LINES_BELOW_COMMAND = 6

interface ProcessTraceProps {
  entries: ProcessTraceEntry[]
  category?: ProcessCategory
  defaultExpanded?: boolean
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}

function entryStatus(
  entry: ProcessTraceEntry
): 'running' | 'completed' | 'failed' | 'rejected' | 'cancelled' {
  if (entry.kind === 'execution') {
    if (entry.part.status === 'running') return 'running'
    if (entry.part.status === 'cancelled') return 'cancelled'
    return entry.part.status === 'completed' ? 'completed' : 'failed'
  }
  if (entry.part.status === 'approved') return 'running'
  if (entry.part.status === 'rejected') return 'rejected'
  return entry.part.status === 'failed' ? 'failed' : 'completed'
}

function getStatusVerb(
  category: ProcessCategory,
  status: ReturnType<typeof entryStatus>,
  toolName?: string
): string {
  const externalMcp = category === 'mcp' && Boolean(toolName?.startsWith('mcp_'))
  if (status === 'running') {
    switch (category) {
      case 'read':
        return translate("正在读取")
      case 'search':
        return translate("正在搜索")
      case 'write':
        return translate("正在修改")
      case 'browser':
        return translate("正在操作浏览器")
      case 'background':
        return translate("正在处理后台任务")
      case 'mcp':
        return externalMcp ? translate("正在调用") : translate("正在执行")
      case 'host':
      case 'workspace':
      case 'automation':
      case 'skill':
      case 'network':
      case 'permission':
      case 'other':
        return translate("正在执行")
      default:
        return translate("正在执行命令")
    }
  }
  if (status === 'failed') {
    switch (category) {
      case 'read':
        return translate("读取失败")
      case 'search':
        return translate("搜索失败")
      case 'write':
        return translate("修改失败")
      case 'browser':
        return translate("浏览器操作失败")
      case 'background':
        return translate("后台任务操作失败")
      case 'mcp':
        return externalMcp ? translate("调用失败") : translate("执行失败")
      case 'host':
      case 'workspace':
      case 'automation':
      case 'skill':
      case 'network':
      case 'permission':
      case 'other':
        return translate("执行失败")
      default:
        return translate("命令执行失败")
    }
  }
  if (status === 'rejected') {
    switch (category) {
      case 'read':
        return translate("已拒绝读取")
      case 'search':
        return translate("已拒绝搜索")
      case 'write':
        return translate("已拒绝修改")
      case 'browser':
        return translate("已拒绝浏览器操作")
      case 'background':
        return translate("已拒绝后台任务操作")
      case 'mcp':
        return externalMcp ? translate("已拒绝调用") : translate("已拒绝")
      case 'host':
      case 'workspace':
      case 'automation':
      case 'skill':
      case 'network':
      case 'permission':
      case 'other':
        return translate("已拒绝")
      default:
        return translate("已拒绝命令")
    }
  }
  if (status === 'cancelled') {
    return category === 'command' ? translate("已停止命令") : translate("已停止")
  }
  switch (category) {
    case 'read':
      return translate("已读取")
    case 'search':
      return translate("已搜索")
    case 'write':
      return translate("已修改")
    case 'browser':
      return translate("已操作浏览器")
    case 'background':
      return translate("已处理后台任务")
    case 'mcp':
      return externalMcp ? translate("已调用") : translate("已执行")
    case 'host':
    case 'workspace':
    case 'automation':
    case 'skill':
    case 'network':
    case 'permission':
    case 'other':
      return translate("已执行")
    default:
      return translate("已运行命令")
  }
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

function getSectionLabel(toolName?: string, category?: ProcessCategory): string {
  if (category === 'background') return translate("后台任务")
  if (!toolName) return 'Shell'
  if (toolName.startsWith('browser_')) return 'Browser'
  if (toolName.startsWith('sftp_')) return 'SFTP'
  const exactCategory = EXACT_TOOL_CATEGORY_BY_NAME.get(toolName) ?? category
  if (toolName.startsWith('mcp_') || exactCategory === 'mcp') {
    return 'MCP'
  }
  if (exactCategory === 'host') return translate("主机配置")
  if (exactCategory === 'workspace') return translate("工作区")
  if (exactCategory === 'automation') return translate("计划任务")
  if (exactCategory === 'skill') return translate("技能")
  if (exactCategory === 'network') return translate("端口转发")
  if (exactCategory === 'permission') return translate("授权")
  if (
    toolName === 'exec_command' ||
    toolName === 'write_stdin' ||
    toolName === 'list_exec_sessions' ||
    toolName === 'close_exec_session'
  ) {
    return 'Shell'
  }
  if (toolName.startsWith('local_') && !toolName.includes('shell') && toolName !== 'local_exec') {
    return translate("本地文件")
  }
  if (toolName.startsWith('ssh_') || toolName.startsWith('local_')) return 'Shell'
  return 'Tool'
}

function getExitCode(entry: ProcessTraceEntry): number | undefined {
  if (typeof entry.part.exitCode === 'number') return entry.part.exitCode
  const match = entry.part.resultSummary?.match(/(?:exit|退出码)\s*(\d+)/i)
  return match ? Number(match[1]) : undefined
}

function ProcessEntryRow({
  entry,
  category,
  defaultExpanded,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: {
  entry: ProcessTraceEntry
  category: ProcessCategory
  defaultExpanded: boolean
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [now, setNow] = useState(() => Date.now())
  const [outputFade, setOutputFade] = useState({ top: false, bottom: false })
  const [outputHScroll, setOutputHScroll] = useState({
    visible: false,
    widthPct: 100,
    leftPct: 0
  })
  const [copiedField, setCopiedField] = useState<'command' | 'output' | null>(null)
  const contentId = useId()
  const { part } = entry
  const outputRef = useRef<HTMLPreElement | null>(null)
  const horizontalTrackRef = useRef<HTMLDivElement | null>(null)
  const horizontalDragRef = useRef<{
    pointerId: number
    startX: number
    startScrollLeft: number
    scrollableWidth: number
    thumbTravel: number
  } | null>(null)
  const copyResetTimerRef = useRef<number | null>(null)
  const followOutputRef = useRef(true)
  const lastOutputScrollTopRef = useRef(0)
  const outputExpandedRef = useRef(false)
  const outputToolNameRef = useRef(part.toolName)
  const status = entryStatus(entry)
  const CategoryIcon = PROCESS_CATEGORY_ICONS[category]
  const exitCode = getExitCode(entry)
  const output = part.resultSummary?.trim() ?? ''
  const rawLiveOutput = (part.liveOutput ?? '').trimEnd()
  const displayOutput =
    status === 'running' ? rawLiveOutput : rawLiveOutput.trim() ? rawLiveOutput : output
  const outputKeepsTop =
    part.toolName === 'browser_inspect' ||
    part.toolName === 'browser_query' ||
    part.toolName === 'browser_eval'
  const statusVerb = getStatusVerb(category, status, part.toolName)
  const rawItemLabel = (part.summary?.trim() || part.command).replace(/\s+/g, ' ')
  const itemLabel =
    category === 'mcp'
      ? rawItemLabel.replace(/^调用\s*/, '') || rawItemLabel
      : rawItemLabel
  const isBackgroundSession = part.background === true && status === 'completed'
  const hasNonZeroExit =
    status === 'completed' && typeof exitCode === 'number' && exitCode !== 0
  const statusText =
    status === 'completed'
      ? isBackgroundSession
        ? translate("后台运行中")
        : hasNonZeroExit
          ? translate("已结束 · exit {0}", { 0: exitCode })
          : translate("成功")
      : status === 'cancelled'
        ? translate("已停止")
      : status === 'rejected'
        ? translate("已拒绝")
        : status === 'running'
          ? translate("运行中")
          : typeof exitCode === 'number'
            ? translate("失败 · exit {0}", { 0: exitCode })
            : translate("失败")
  const displayVerb =
    isBackgroundSession
      ? translate("命令已转后台")
      : hasNonZeroExit
        ? translate("命令已结束")
        : statusVerb
  const startedAt = part.startedAt
  const elapsedLabel =
    status === 'running' && startedAt
      ? translate("，已用时 {0}", { 0: formatElapsedDuration(now - startedAt) })
      : ''
  const sectionLabel = getSectionLabel(part.toolName, category)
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
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current)
      }
    }
  }, [])

  const handleCopyField = (field: 'command' | 'output', text: string) => {
    if (!text) return
    void navigator.clipboard?.writeText(text)
    setCopiedField(field)
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current)
    }
    copyResetTimerRef.current = window.setTimeout(() => {
      copyResetTimerRef.current = null
      setCopiedField(null)
    }, 1500)
  }

  const syncHorizontalScroll = () => {
    const node = outputRef.current
    if (!node) return
    const scrollableWidth = node.scrollWidth - node.clientWidth
    const visible = scrollableWidth > 1
    const widthPct = visible
      ? Math.max(8, Math.min(100, (node.clientWidth / node.scrollWidth) * 100))
      : 100
    const maxLeftPct = 100 - widthPct
    const leftPct =
      visible && maxLeftPct > 0
        ? Math.min(maxLeftPct, Math.max(0, (node.scrollLeft / scrollableWidth) * maxLeftPct))
        : 0
    setOutputHScroll((previous) =>
      previous.visible === visible &&
      Math.abs(previous.widthPct - widthPct) < 0.1 &&
      Math.abs(previous.leftPct - leftPct) < 0.1
        ? previous
        : { visible, widthPct, leftPct }
    )
  }

  const handleHorizontalThumbPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const node = outputRef.current
    const track = horizontalTrackRef.current
    if (!node || !track) return
    const scrollableWidth = node.scrollWidth - node.clientWidth
    const trackWidth = track.clientWidth
    if (scrollableWidth <= 1 || trackWidth <= 0) return
    const thumbWidth = (node.clientWidth / node.scrollWidth) * trackWidth
    const thumbTravel = Math.max(1, trackWidth - thumbWidth)
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    horizontalDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: node.scrollLeft,
      scrollableWidth,
      thumbTravel
    }
  }

  const handleHorizontalThumbPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = horizontalDragRef.current
    const node = outputRef.current
    if (!drag || !node || drag.pointerId !== event.pointerId) return
    const deltaX = event.clientX - drag.startX
    const nextScrollLeft =
      drag.startScrollLeft + (deltaX / drag.thumbTravel) * drag.scrollableWidth
    node.scrollLeft = Math.min(drag.scrollableWidth, Math.max(0, nextScrollLeft))
    syncHorizontalScroll()
  }

  const handleHorizontalThumbPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (horizontalDragRef.current?.pointerId === event.pointerId) {
      horizontalDragRef.current = null
    }
  }

  const handleHorizontalTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const node = outputRef.current
    if (!node) return
    const scrollableWidth = node.scrollWidth - node.clientWidth
    if (scrollableWidth <= 1) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const clickRatio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const widthRatio = Math.min(1, Math.max(0.08, node.clientWidth / node.scrollWidth))
    const maxThumbLeftRatio = 1 - widthRatio
    if (maxThumbLeftRatio <= 0) return
    const thumbLeftRatio = Math.min(
      maxThumbLeftRatio,
      Math.max(0, clickRatio - widthRatio / 2)
    )
    node.scrollLeft = (thumbLeftRatio / maxThumbLeftRatio) * scrollableWidth
    syncHorizontalScroll()
  }

  useEffect(() => {
    if (!expanded) {
      outputExpandedRef.current = false
      setOutputFade({ top: false, bottom: false })
      setOutputHScroll({ visible: false, widthPct: 100, leftPct: 0 })
      return
    }
    const node = outputRef.current
    if (!node) {
      setOutputFade({ top: false, bottom: false })
      setOutputHScroll({ visible: false, widthPct: 100, leftPct: 0 })
      return
    }
    const becameExpanded =
      !outputExpandedRef.current || outputToolNameRef.current !== part.toolName
    outputExpandedRef.current = true
    outputToolNameRef.current = part.toolName
    if (becameExpanded) {
      followOutputRef.current = true
      lastOutputScrollTopRef.current = 0
    }
    const followAnchor = () => {
      if (!followOutputRef.current) return
      node.scrollTop = outputKeepsTop ? 0 : node.scrollHeight
      lastOutputScrollTopRef.current = node.scrollTop
    }
    const syncFade = () => {
      const overflow = node.scrollHeight > node.clientHeight + 1
      const top = overflow && node.scrollTop > 1
      const bottom = overflow && node.scrollTop + node.clientHeight < node.scrollHeight - 1
      setOutputFade((previous) =>
        previous.top === top && previous.bottom === bottom
          ? previous
          : { top, bottom }
      )
    }
    const sync = () => {
      followAnchor()
      syncFade()
      syncHorizontalScroll()
    }
    const handleScroll = () => {
      const nextTop = node.scrollTop
      if (!hasVerticalOverflow(node)) {
        followOutputRef.current = true
      } else if (outputKeepsTop) {
        followOutputRef.current = nextTop <= 1
      } else {
        followOutputRef.current = resolveBottomFollow(
          followOutputRef.current,
          lastOutputScrollTopRef.current,
          node
        )
      }
      lastOutputScrollTopRef.current = nextTop
      syncFade()
      syncHorizontalScroll()
    }
    sync()
    const frame = requestAnimationFrame(sync)
    const resizeObserver = new ResizeObserver(() => {
      followAnchor()
      syncFade()
      syncHorizontalScroll()
    })
    resizeObserver.observe(node)
    node.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      node.removeEventListener('scroll', handleScroll)
    }
  }, [expanded, status, rawLiveOutput, displayOutput, part.toolName, outputKeepsTop])

  return (
    <div>
      <div
        className={
          expanded
            ? 'sticky top-0 z-[22] -mx-1 flex bg-[var(--bg-canvas)] px-1'
            : 'flex'
        }
      >
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          aria-controls={contentId}
          className="group flex w-full min-w-0 items-start gap-2 rounded-lg py-0.5 text-left transition-colors"
        >
          <span
            className={`relative z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center ${
              status === 'failed'
                ? 'text-[var(--status-err-ink)]'
                : 'text-[var(--ink-secondary)]'
            }`}
          >
            <CategoryIcon size={11} strokeWidth={1.8} aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="flex min-w-0 items-center gap-1.5 text-[13px]">
              <span
                className={`shrink-0 tabular-nums ${
                  status === 'failed'
                    ? 'text-[var(--status-err-ink)]'
                    : status === 'running'
                      ? 'text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              >
                {displayVerb}
                {elapsedLabel && (
                  <span className="text-[12px] text-[var(--ink-secondary)]">{elapsedLabel}</span>
                )}
              </span>
              <span
                title={itemLabel}
                className="min-w-0 truncate text-[12.5px] text-[var(--ink-secondary)]"
              >
                {itemLabel}
              </span>
              <ChevronRightIcon
                size={12}
                className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  expanded ? 'rotate-90' : ''
                }`}
              />
            </span>
            <HostTraceLocation
              hostLocation={part.hostLocation}
              hostAlias={part.hostAlias}
              hostId={part.toolName === 'request_resource_authorization' ? undefined : part.hostId}
            />
          </span>
        </button>
      </div>

      <Collapse open={expanded} lightweight unmountWhenClosed allowOverflowWhenOpen>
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

            <div className="group/cmd relative mx-3 mb-2 overflow-hidden rounded-lg border border-[color-mix(in_srgb,var(--ink-secondary)_22%,transparent)] bg-[var(--bg-canvas)]">
              <div
                title={part.command}
                className="command-line-scroll overflow-x-auto whitespace-pre pb-2.5 pl-3 pr-10 pt-2 font-mono text-[12.5px] leading-[1.65] text-[var(--ink-primary)]"
              >
                <span className="select-none text-[var(--ink-secondary)]">$ </span>
                {part.command}
              </div>
              <button
                type="button"
                onClick={() => handleCopyField('command', part.command)}
                aria-label={copiedField === 'command' ? translate("已复制命令") : translate("复制命令")}
                title={copiedField === 'command' ? translate("已复制") : translate("复制命令")}
                className={`absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] transition-opacity hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
                  copiedField === 'command'
                    ? 'text-[var(--accent-link)] opacity-100'
                    : 'text-[var(--ink-secondary)] opacity-0 group-hover/cmd:opacity-100'
                }`}
                style={{ boxShadow: 'var(--shadow-popover)' }}
              >
                {copiedField === 'command' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              </button>
            </div>

            {displayOutput ? (
              <div className="group/output relative mx-3 mb-2 overflow-hidden rounded-lg border border-[color-mix(in_srgb,var(--ink-secondary)_22%,transparent)] bg-[var(--bg-canvas)]">
                <div className="relative">
                  <pre
                    ref={outputRef}
                    onWheel={(event) => {
                      if (!hasVerticalOverflow(event.currentTarget)) return
                      if (
                        outputKeepsTop
                          ? event.deltaY > 0
                          : event.deltaY < 0
                      ) {
                        followOutputRef.current = false
                      }
                    }}
                    className="command-output-scroll overflow-auto whitespace-pre pb-3 pl-3 pr-10 pt-2 font-mono text-[12.5px] leading-[1.65] text-[var(--ink-secondary)]"
                    style={{
                      maxHeight: `calc(${OUTPUT_PREVIEW_LINES_BELOW_COMMAND} * 1.65em + 16px)`
                    }}
                  >
                    {displayOutput}
                  </pre>
                  {outputFade.top && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 right-3 top-0 h-4 bg-gradient-to-b from-[var(--bg-canvas)] to-transparent"
                    />
                  )}
                  {outputFade.bottom && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-0 left-0 right-3 h-4 bg-gradient-to-t from-[var(--bg-canvas)] to-transparent"
                    />
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyField('output', displayOutput.trimEnd())}
                  aria-label={copiedField === 'output' ? translate("已复制输出") : translate("复制输出")}
                  title={copiedField === 'output' ? translate("已复制") : translate("复制输出")}
                  className={`absolute right-2 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] transition-opacity hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
                    copiedField === 'output'
                      ? 'text-[var(--accent-link)] opacity-100'
                      : 'text-[var(--ink-secondary)] opacity-0 group-hover/output:opacity-100'
                  }`}
                  style={{ boxShadow: 'var(--shadow-popover)' }}
                >
                  {copiedField === 'output' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                </button>
                {outputHScroll.visible && (
                  <div className="px-3 pb-2 pt-1.5">
                    <div
                      ref={horizontalTrackRef}
                      role="scrollbar"
                      aria-orientation="horizontal"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(outputHScroll.leftPct)}
                      onPointerDown={handleHorizontalTrackPointerDown}
                      className="relative h-1 w-full cursor-pointer rounded-full bg-[color-mix(in_srgb,var(--ink-secondary)_10%,transparent)]"
                    >
                      <div
                        onPointerDown={handleHorizontalThumbPointerDown}
                        onPointerMove={handleHorizontalThumbPointerMove}
                        onPointerUp={handleHorizontalThumbPointerEnd}
                        onPointerCancel={handleHorizontalThumbPointerEnd}
                        className="absolute top-0 h-1 cursor-grab rounded-full bg-[color-mix(in_srgb,var(--ink-secondary)_34%,transparent)] transition-colors hover:bg-[color-mix(in_srgb,var(--ink-secondary)_50%,transparent)] active:cursor-grabbing"
                        style={{
                          width: `${outputHScroll.widthPct}%`,
                          left: `${outputHScroll.leftPct}%`
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : status === 'running' ? (
              <div className="mx-3 mb-2 rounded-lg border border-[color-mix(in_srgb,var(--ink-secondary)_22%,transparent)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--ink-secondary)]">{translate("命令正在执行中…")}</div>
            ) : null}

            <div className="flex justify-end px-3 pb-2.5 pt-1">
              <div className="flex items-center gap-1">
                {status === 'running' ? (
                  <span className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-secondary)]">
                    <ActivityRingIcon size={10} />
                    <span>{statusText}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenAuditDrawer(part.hostId || undefined)}
                    title={translate("查看 Agent 命令记录")}
                    className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {status === 'completed' ? (
                      isBackgroundSession ? (
                        <ActivityRingIcon size={11} className="text-[var(--accent-link)]" />
                      ) : hasNonZeroExit ? (
                        <CircleAlert size={11} className="text-[var(--status-warn-dot)]" />
                      ) : (
                        <StatusIcon status="success" size={12} />
                      )
                    ) : status === 'cancelled' ? (
                      <CircleAlert size={11} className="text-[var(--ink-secondary)]" />
                    ) : (
                      <StatusIcon status="error" size={12} />
                    )}
                    <span>{statusText}</span>
                  </button>
                )}
                {part.execSessionId && (
                  <button
                    type="button"
                    onClick={() => onOpenExecSessionView(part.execSessionId!)}
                    title={translate("查看运行中的终端")}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-[var(--accent-link)] transition-colors hover:bg-[var(--accent-soft-bg)]"
                  >
                    <TerminalPromptIcon size={10} />
                    <span>{translate("查看终端")}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </Collapse>
    </div>
  )
}

export function ProcessTrace({
  entries,
  defaultExpanded = false,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: ProcessTraceProps) {
  return (
    <div className="process-trace space-y-1">
      {entries.map((entry) => (
        <ProcessEntryRow
          key={entry.part.id}
          entry={entry}
          category={getProcessCategory(entry)}
          defaultExpanded={defaultExpanded}
          onOpenAuditDrawer={onOpenAuditDrawer}
          onOpenExecSessionView={onOpenExecSessionView}
        />
      ))}
    </div>
  )
}
