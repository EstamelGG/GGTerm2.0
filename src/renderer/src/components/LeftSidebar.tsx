import { translate } from '@shared/i18n'
import {
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import { MessageSquareDashed } from 'lucide-react'
import type { DeleteProjectResult } from '@shared/ipc'
import type {
  ChatMessage,
  HostRecord,
  PrimaryNavKey,
  ProjectRecord,
  ThemeMode,
  ThreadRecord
} from '@shared/types'
import {
  ActivityRingIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  AuditShieldIcon,
  BrandMarkIcon,
  ChevronRightIcon,
  ClockTaskIcon,
  ComposeIcon,
  EditPencilIcon,
  FileTextIcon,
  FilterIcon,
  FolderIcon,
  FolderMoveIcon,
  FolderOpenIcon,
  HostNodeIcon,
  MonitorIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  SettingsGearIcon,
  SunIcon,
  TrashIcon
} from './Icons'
import { Collapse } from './Collapse'
import { ConfirmDialog } from './ConfirmDialog'
import { HoverScrollText } from './HoverScroll'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { appDisplayName } from '../utils/app-metadata'
import type { ThreadContextMenuState } from './ThreadContextMenu'
import {
  formatActivityDateLabel,
  groupThreadsByActivityDate,
  orderByConversation
} from '../utils/activity-groups'
import { isReducedMotion } from '../utils/motion'
import {
  buildThreadDragIds,
  getMovableThreadIds,
  hasThreadDragType,
  parseThreadDragPayload,
  serializeThreadDragIds,
  THREAD_DRAG_ID_MIME,
  THREAD_DRAG_IDS_MIME
} from '../utils/thread-drag'

const ThreadContextMenu = lazy(() =>
  import('./ThreadContextMenu').then((m) => ({ default: m.ThreadContextMenu }))
)

interface LeftSidebarProps {
  integratedTitleBar?: boolean
  activeNav: PrimaryNavKey
  activeProjectId: string | null
  activeThreadId: string | null
  projects: ProjectRecord[]
  threads: ThreadRecord[]
  hosts: HostRecord[]
  messagesByThread: Record<string, ChatMessage[]>
  pendingApprovalProjectIds: Set<string>
  pendingApprovalThreadIds: Set<string>
  runningThreadIds: Set<string>
  backgroundTaskCounts?: Readonly<Record<string, number>>
  activityView: boolean
  theme: ThemeMode
  onSelectNav: (nav: PrimaryNavKey) => void
  onStartTempChat: () => void
  onNewProjectThread: (projectId: string) => void
  onEditProject: (projectId: string) => void
  onOpenCreateProject: () => void
  onToggleProjectPin: (projectId: string) => void
  onSetProjectArchived: (projectId: string, archived: boolean) => void
  onDeleteProject: (projectId: string) => Promise<DeleteProjectResult>
  onSelectThread: (threadId: string) => void
  onRenameThread: (threadId: string, title: string) => void
  onSetThreadsPinned: (threadIds: string[], pinned: boolean) => void
  onSetThreadsUnread: (threadIds: string[], unread: boolean) => void
  onMoveThreadsToProject: (threadIds: string[], projectId: string | null) => void
  onForkThread: (threadId: string) => void
  onExportThread: (threadId: string) => void
  onCopyThreadTitle: (threadId: string) => void
  onCopyThreadTranscript: (threadId: string) => void
  onSetThreadsArchived: (threadIds: string[], archived: boolean) => void
  onDeleteThreads: (threadIds: string[]) => void
  onToggleActivityView: () => void
  onChangeTheme: (theme: ThemeMode) => void
  onOpenSettings: () => void
}

function getThemeModeLabel(theme: ThemeMode): string {
  switch (theme) {
    case 'light':
      return translate("浅色")
    case 'dark':
      return translate("深色")
    case 'system':
      return translate("自动")
  }
}

const NEXT_THEME_MODE: Record<ThemeMode, ThemeMode> = {
  light: 'dark',
  dark: 'system',
  system: 'light'
}

function createPrimaryNav(): Array<{
  key: PrimaryNavKey
  label: string
  Icon: typeof ComposeIcon
}> {
  return [
    { key: 'chat', label: translate("新聊天"), Icon: ComposeIcon },
    { key: 'hosts', label: translate("主机资产"), Icon: HostNodeIcon },
    { key: 'tasks', label: translate("计划任务"), Icon: ClockTaskIcon },
    { key: 'audit', label: translate("操作审计"), Icon: AuditShieldIcon }
  ]
}

function formatThreadRelativeTime(timestamp: number | undefined, now = Date.now()): string {
  if (timestamp === undefined) return translate("暂无消息")
  const elapsed = Math.max(0, now - timestamp)
  if (elapsed < 60_000) return translate("刚刚")
  if (elapsed < 3_600_000) return translate("{0}分钟前", { 0: Math.floor(elapsed / 60_000) })
  if (elapsed < 86_400_000) return translate("{0}小时前", { 0: Math.floor(elapsed / 3_600_000) })
  if (elapsed < 7 * 86_400_000) return translate("{0}天前", { 0: Math.floor(elapsed / 86_400_000) })
  return formatActivityDateLabel(timestamp, now)
}

const threadSelectionKey = (id: string) => `thread:${id}`
const projectSelectionKey = (id: string) => `project:${id}`

export function LeftSidebar({
  integratedTitleBar = false,
  activeNav,
  activeProjectId,
  activeThreadId,
  projects,
  threads,
  hosts,
  messagesByThread,
  pendingApprovalProjectIds,
  pendingApprovalThreadIds,
  runningThreadIds,
  backgroundTaskCounts = {},
  activityView,
  theme,
  onSelectNav,
  onStartTempChat,
  onNewProjectThread,
  onEditProject,
  onOpenCreateProject,
  onToggleProjectPin,
  onSetProjectArchived,
  onDeleteProject,
  onSelectThread,
  onRenameThread,
  onSetThreadsPinned,
  onSetThreadsUnread,
  onMoveThreadsToProject,
  onForkThread,
  onExportThread,
  onCopyThreadTitle,
  onCopyThreadTranscript,
  onSetThreadsArchived,
  onDeleteThreads,
  onToggleActivityView,
  onChangeTheme,
  onOpenSettings
}: LeftSidebarProps) {
  const [projectMenu, setProjectMenu] = useState<{
    project: ProjectRecord
    projects: ProjectRecord[]
    x: number
    y: number
  } | null>(null)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [recentOpen, setRecentOpen] = useState(true)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [expandedProjectIds, setExpandedProjectIds] = useState<Record<string, boolean>>({})
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [contextMenu, setContextMenu] = useState<ThreadContextMenuState | null>(null)
  const [selection, setSelection] = useState<Set<string>>(() => new Set())
  const [listScrolled, setListScrolled] = useState(false)
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmArchiveProjects, setConfirmArchiveProjects] = useState<ProjectRecord[] | null>(
    null
  )
  const [confirmDeleteProjects, setConfirmDeleteProjects] = useState<ProjectRecord[] | null>(null)
  const [confirmDeleteThreads, setConfirmDeleteThreads] = useState<ThreadRecord[] | null>(null)
  const [confirmMoveThreads, setConfirmMoveThreads] = useState<{
    threads: ThreadRecord[]
    project: ProjectRecord
  } | null>(null)
  const [dragOverProjectId, setDragOverProjectId] = useState<string | null>(null)
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set())
  const [hoveredThreadCard, setHoveredThreadCard] = useState<{
    threadId: string
    left: number
    top: number
  } | null>(null)
  const [hoveredProjectCard, setHoveredProjectCard] = useState<{
    projectId: string
    left: number
    top: number
  } | null>(null)
  const [hoveredRowKey, setHoveredRowKey] = useState<string | null>(null)
  const projectMenuZIndex = useOverlayZIndex(Boolean(projectMenu))
  const threadCardZIndex = useOverlayZIndex(Boolean(hoveredThreadCard))
  const projectCardZIndex = useOverlayZIndex(Boolean(hoveredProjectCard))

  const sidebarRef = useRef<HTMLElement>(null)
  const listContainerRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const rangeAnchorRef = useRef<HTMLElement | null>(null)
  const animTimersRef = useRef<number[]>([])
  const hoverCardTimerRef = useRef<number | null>(null)
  const hoverCardDismissTimerRef = useRef<number | null>(null)
  const projectDragLeaveTimerRef = useRef<number | null>(null)
  const hoverCardTargetRef = useRef<{
    kind: 'thread' | 'project'
    id: string
    rowEl: HTMLElement
  } | null>(null)
  const hoveredRowKeyRef = useRef<string | null>(null)
  const flipSnapshotRef = useRef<{
    rects: Map<string, DOMRect>
    flyingKey: string
  } | null>(null)

  useEffect(() => {
    return () => {
      for (const timer of animTimersRef.current) {
        window.clearTimeout(timer)
      }
      animTimersRef.current = []
      if (hoverCardTimerRef.current !== null) {
        window.clearTimeout(hoverCardTimerRef.current)
        hoverCardTimerRef.current = null
      }
      if (hoverCardDismissTimerRef.current !== null) {
        window.clearTimeout(hoverCardDismissTimerRef.current)
        hoverCardDismissTimerRef.current = null
      }
      if (projectDragLeaveTimerRef.current !== null) {
        window.clearTimeout(projectDragLeaveTimerRef.current)
        projectDragLeaveTimerRef.current = null
      }
    }
  }, [])

  const clearThreadInfoCard = () => {
    hoverCardTargetRef.current = null
    hoveredRowKeyRef.current = null
    setHoveredRowKey(null)
    if (hoverCardTimerRef.current !== null) {
      window.clearTimeout(hoverCardTimerRef.current)
      hoverCardTimerRef.current = null
    }
    if (hoverCardDismissTimerRef.current !== null) {
      window.clearTimeout(hoverCardDismissTimerRef.current)
      hoverCardDismissTimerRef.current = null
    }
    setHoveredThreadCard(null)
    setHoveredProjectCard(null)
  }

  const cancelPendingProjectDragLeave = () => {
    if (projectDragLeaveTimerRef.current === null) return
    window.clearTimeout(projectDragLeaveTimerRef.current)
    projectDragLeaveTimerRef.current = null
  }

  const clearProjectDropTarget = () => {
    cancelPendingProjectDragLeave()
    setDragOverProjectId(null)
  }

  const cancelHoverCardDismiss = () => {
    if (hoverCardDismissTimerRef.current !== null) {
      window.clearTimeout(hoverCardDismissTimerRef.current)
      hoverCardDismissTimerRef.current = null
    }
  }

  const markRowHovered = (rowKey: string) => {
    hoveredRowKeyRef.current = rowKey
    setHoveredRowKey((current) => (current === rowKey ? current : rowKey))
  }

  const clearRowHovered = (rowKey: string) => {
    if (hoveredRowKeyRef.current !== rowKey) return
    hoveredRowKeyRef.current = null
    setHoveredRowKey((current) => (current === rowKey ? null : current))
  }

  const scheduleHoverCardDismiss = (kind: 'thread' | 'project', id: string) => {
    const currentTarget = hoverCardTargetRef.current
    if (!currentTarget || currentTarget.kind !== kind || currentTarget.id !== id) return
    hoverCardTargetRef.current = null
    scheduleHoverCardClose()
  }

  const scheduleHoverCardClose = () => {
    cancelHoverCardDismiss()
    hoverCardDismissTimerRef.current = window.setTimeout(() => {
      hoverCardDismissTimerRef.current = null
      clearThreadInfoCard()
    }, 260)
  }

  const scheduleThreadInfoCard = (thread: ThreadRecord, rowEl: HTMLElement) => {
    cancelHoverCardDismiss()
    const previousTarget = hoverCardTargetRef.current
    hoverCardTargetRef.current = { kind: 'thread', id: thread.id, rowEl }
    if (previousTarget?.kind === 'thread' && previousTarget.id === thread.id) return
    setHoveredProjectCard(null)
    if (hoverCardTimerRef.current !== null) {
      window.clearTimeout(hoverCardTimerRef.current)
    }
    hoverCardTimerRef.current = window.setTimeout(() => {
      hoverCardTimerRef.current = null
      const currentTarget = hoverCardTargetRef.current
      if (
        !currentTarget ||
        currentTarget.kind !== 'thread' ||
        currentTarget.id !== thread.id ||
        currentTarget.rowEl !== rowEl
      ) return
      const aside = sidebarRef.current
      if (!aside || !rowEl.isConnected) return
      const asideRect = aside.getBoundingClientRect()
      const rowRect = rowEl.getBoundingClientRect()
      const cardWidth = 296
      const cardHeight = 96
      const left = Math.max(
        8,
        Math.min(asideRect.right + 8, window.innerWidth - cardWidth - 8)
      )
      const top = Math.max(
        8,
        Math.min(rowRect.top - 4, window.innerHeight - cardHeight - 8)
      )
      setHoveredThreadCard({ threadId: thread.id, left, top })
    }, 260)
  }

  const scheduleProjectInfoCard = (project: ProjectRecord, rowEl: HTMLElement) => {
    cancelHoverCardDismiss()
    const previousTarget = hoverCardTargetRef.current
    hoverCardTargetRef.current = { kind: 'project', id: project.id, rowEl }
    if (previousTarget?.kind === 'project' && previousTarget.id === project.id) return
    if (hoverCardTimerRef.current !== null) {
      window.clearTimeout(hoverCardTimerRef.current)
      hoverCardTimerRef.current = null
    }
    setHoveredThreadCard(null)
    hoverCardTimerRef.current = window.setTimeout(() => {
      hoverCardTimerRef.current = null
      const currentTarget = hoverCardTargetRef.current
      if (
        !currentTarget ||
        currentTarget.kind !== 'project' ||
        currentTarget.id !== project.id ||
        currentTarget.rowEl !== rowEl
      ) return
      const aside = sidebarRef.current
      if (!aside || !rowEl.isConnected) return
      const asideRect = aside.getBoundingClientRect()
      const rowRect = rowEl.getBoundingClientRect()
      const cardWidth = 296
      const cardHeight = 220
      const left = Math.max(
        8,
        Math.min(asideRect.right + 8, window.innerWidth - cardWidth - 8)
      )
      const top = Math.max(
        8,
        Math.min(rowRect.top - 4, window.innerHeight - cardHeight - 8)
      )
      setHoveredProjectCard({ projectId: project.id, left, top })
    }, 260)
  }

  const scheduleAnim = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      animTimersRef.current = animTimersRef.current.filter((t) => t !== id)
      fn()
    }, ms)
    animTimersRef.current.push(id)
  }

  const captureFlip = (flyingKey: string, sourceEl?: HTMLElement | null) => {
    if (isReducedMotion()) return
    const container = listContainerRef.current
    if (!container) return
    const rects = new Map<string, DOMRect>()
    const nodes = container.querySelectorAll<HTMLElement>('[data-flip-id]')
    for (const node of nodes) {
      const key = node.dataset.flipId
      if (!key) continue
      const rect = node.getBoundingClientRect()
      if (rect.height > 0 && !rects.has(key)) {
        rects.set(key, rect)
      }
    }
    if (sourceEl) {
      const originRect = sourceEl.getBoundingClientRect()
      if (originRect.height > 0) {
        rects.set(flyingKey, originRect)
      }
    }
    flipSnapshotRef.current = { rects, flyingKey }
  }

  useLayoutEffect(() => {
    const snapshot = flipSnapshotRef.current
    if (!snapshot) return
    flipSnapshotRef.current = null

    const container = listContainerRef.current
    if (!container) return
    if (isReducedMotion()) return

    const { rects, flyingKey } = snapshot
    const nodes = container.querySelectorAll<HTMLElement>('[data-flip-id]')
    const animated: Array<{ el: HTMLElement; isFlying: boolean }> = []

    for (const el of nodes) {
      const key = el.dataset.flipId
      if (!key) continue
      const oldRect = rects.get(key)
      if (!oldRect) continue
      const newRect = el.getBoundingClientRect()
      if (newRect.height === 0) continue

      const dx = oldRect.left - newRect.left
      const dy = oldRect.top - newRect.top
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue

      const isFlying = key === flyingKey
      el.style.transition = 'none'
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
      el.style.willChange = 'transform'
      if (isFlying) {
        el.style.position = 'relative'
        el.style.zIndex = '30'
      }
      animated.push({ el, isFlying })
    }

    if (animated.length === 0) return

    void container.offsetHeight

    requestAnimationFrame(() => {
      for (const { el, isFlying } of animated) {
        el.style.transition = isFlying
          ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)'
          : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)'
        el.style.transform = 'translate3d(0, 0, 0)'
      }
    })

    scheduleAnim(() => {
      for (const { el } of animated) {
        el.style.transition = ''
        el.style.transform = ''
        el.style.willChange = ''
        el.style.position = ''
        el.style.zIndex = ''
      }
    }, 350)
  }, [projects, threads])

  const animateCollapseOut = (id: string, commit: () => void) => {
    if (leavingIds.has(id)) return
    setLeavingIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    scheduleAnim(() => {
      commit()
      setLeavingIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }, 185)
  }

  const findFlipElement = (flipKey: string): HTMLElement | null =>
    listContainerRef.current?.querySelector<HTMLElement>(
      `[data-flip-id="${CSS.escape(flipKey)}"]`
    ) ?? null

  const triggerThreadPinFlip = (thread: ThreadRecord, sourceEl?: HTMLElement | null) => {
    const key = `thread:${thread.id}`
    captureFlip(key, sourceEl ?? findFlipElement(key))
    if (!thread.isPinned) {
      setPinnedOpen(true)
    } else if (thread.projectId) {
      setExpandedProjectIds((prev) => ({ ...prev, [thread.projectId!]: true }))
    }
    onSetThreadsPinned([thread.id], !thread.isPinned)
  }

  const triggerProjectPinFlip = (project: ProjectRecord, sourceEl?: HTMLElement | null) => {
    const key = `project:${project.id}`
    captureFlip(key, sourceEl ?? findFlipElement(key))
    if (!project.isPinned) {
      setPinnedOpen(true)
    } else {
      setProjectsOpen(true)
    }
    onToggleProjectPin(project.id)
  }

  const triggerThreadArchive = (
    thread: ThreadRecord,
    sourceEl?: HTMLElement | null,
    nextArchived = !thread.isArchived
  ) => {
    const key = `thread:${thread.id}`
    if (!nextArchived || archivedOpen) {
      captureFlip(key, sourceEl ?? findFlipElement(key))
      if (!nextArchived && thread.projectId) {
        setExpandedProjectIds((prev) => ({ ...prev, [thread.projectId!]: true }))
      }
      onSetThreadsArchived([thread.id], nextArchived)
    } else {
      animateCollapseOut(thread.id, () => onSetThreadsArchived([thread.id], nextArchived))
    }
  }

  const triggerProjectArchive = (
    project: ProjectRecord,
    archived: boolean,
    sourceEl?: HTMLElement | null
  ) => {
    const key = `project:${project.id}`
    if (!archived || archivedOpen) {
      captureFlip(key, sourceEl ?? findFlipElement(key))
      if (!archived) setProjectsOpen(true)
      onSetProjectArchived(project.id, archived)
    } else {
      animateCollapseOut(project.id, () => onSetProjectArchived(project.id, true))
    }
  }

  const triggerThreadMoveProject = (
    thread: ThreadRecord,
    projectId: string | null,
    sourceEl?: HTMLElement | null
  ) => {
    if (thread.projectId === projectId) return
    const key = `thread:${thread.id}`
    captureFlip(key, sourceEl ?? findFlipElement(key))
    if (projectId) {
      setProjectsOpen(true)
      setExpandedProjectIds((prev) => ({ ...prev, [projectId]: true }))
    }
    onMoveThreadsToProject([thread.id], projectId)
  }

  useEffect(() => {
    if (activeProjectId && !activeThreadId) {
      setExpandedProjectIds((prev) =>
        prev[activeProjectId] ? prev : { ...prev, [activeProjectId]: true }
      )
    }
  }, [activeProjectId, activeThreadId])

  useEffect(() => {
    if (searchOpen && document.hasFocus()) searchRef.current?.focus()
  }, [searchOpen])

  useEffect(() => {
    if (renamingThreadId) {
      requestAnimationFrame(() => {
        if (!document.hasFocus()) return
        renameInputRef.current?.focus()
        renameInputRef.current?.select()
      })
    }
  }, [renamingThreadId])

  useEffect(() => {
    const validKeys = new Set<string>()
    for (const thread of threads) validKeys.add(threadSelectionKey(thread.id))
    for (const project of projects) validKeys.add(projectSelectionKey(project.id))
    setSelection((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<string>()
      for (const key of prev) {
        if (validKeys.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [projects, threads])

  useEffect(() => {
    if (selection.size === 0 || contextMenu || projectMenu) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      ) {
        return
      }
      rangeAnchorRef.current = null
      setSelection(new Set())
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-sidebar-selectable="true"]')) return
      if (target.closest('[role="menu"]')) return
      rangeAnchorRef.current = null
      setSelection(new Set())
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [contextMenu, projectMenu, selection.size])

  useEffect(() => {
    const clearDropTarget = () => clearProjectDropTarget()
    window.addEventListener('dragend', clearDropTarget)
    window.addEventListener('drop', clearDropTarget)
    window.addEventListener('blur', clearDropTarget)
    return () => {
      window.removeEventListener('dragend', clearDropTarget)
      window.removeEventListener('drop', clearDropTarget)
      window.removeEventListener('blur', clearDropTarget)
    }
  }, [])

  useEffect(() => {
    if (!projectMenu) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target?.closest('[data-project-context-menu="true"]') ||
        target?.closest(`[data-project-menu-trigger="${projectMenu.project.id}"]`)
      ) {
        return
      }
      setProjectMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProjectMenu(null)
    }
    const onDismiss = () => setProjectMenu(null)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('resize', onDismiss)
    }
  }, [projectMenu])

  const normalizedQuery = query.trim().toLowerCase()

  const { orderedProjects, orderedThreads, threadTimes } = useMemo(
    () => orderByConversation(projects, threads, messagesByThread),
    [projects, threads, messagesByThread]
  )
  const activeProjects = orderedProjects.filter((p) => !p.isArchived)
  const archivedProjects = orderedProjects.filter((p) => p.isArchived)
  const activeThreads = orderedThreads.filter((t) => !t.isArchived)
  const archivedThreads = orderedThreads.filter((t) => t.isArchived)

  const matchesThreadFilter = (t: ThreadRecord) =>
    !normalizedQuery || t.title.toLowerCase().includes(normalizedQuery)

  // Pinned threads have their own section, but still contribute to project activity.
  const getProjectThreads = (projectId: string, includeArchived = false) =>
    (includeArchived ? archivedThreads : activeThreads).filter(
      (t) => t.projectId === projectId && !t.isPinned && matchesThreadFilter(t)
    )

  const matchingProjects = activeProjects.filter((project) =>
    !normalizedQuery ||
    project.name.toLowerCase().includes(normalizedQuery) ||
    project.localDirs.some((d) => d.toLowerCase().includes(normalizedQuery)) ||
    project.localFiles.some((file) => file.toLowerCase().includes(normalizedQuery)) ||
    getProjectThreads(project.id).length > 0
  )
  const pinnedProjects = matchingProjects.filter((p) => p.isPinned)
  const unpinnedProjects = matchingProjects.filter((p) => !p.isPinned)
  const filteredArchivedProjects = archivedProjects.filter(
    (p) => !normalizedQuery || p.name.toLowerCase().includes(normalizedQuery)
  )

  const recentActiveThreads = activeThreads.filter(matchesThreadFilter)
  const pinnedThreads = recentActiveThreads.filter((t) => t.isPinned)
  const activityDateGroups = activityView
    ? groupThreadsByActivityDate(recentActiveThreads.filter((t) => !t.isPinned), threadTimes)
    : []

  const archivedProjectIdSet = new Set(archivedProjects.map((p) => p.id))
  const filteredArchivedThreads = archivedThreads.filter((t) => {
    if (t.projectId && archivedProjectIdSet.has(t.projectId)) return false
    return matchesThreadFilter(t)
  })

  const hasPinnedItems = pinnedProjects.length > 0 || pinnedThreads.length > 0
  const recentThreadsLeavingAll =
    recentActiveThreads.length > 0 &&
    recentActiveThreads.every((thread) => leavingIds.has(thread.id))
  const showRecentEmpty = recentActiveThreads.length === 0 || recentThreadsLeavingAll
  const showActivityEmpty =
    recentThreadsLeavingAll ||
    (pinnedThreads.length === 0 && activityDateGroups.length === 0)
  const emptyStateDuration = leavingIds.size > 0 ? 180 : 0

  const clearSelection = () => {
    rangeAnchorRef.current = null
    setSelection((prev) => (prev.size > 0 ? new Set() : prev))
  }

  const getVisibleSelectableRows = (): HTMLElement[] => {
    const container = listContainerRef.current
    if (!container) return []
    const rows: HTMLElement[] = []
    for (const node of container.querySelectorAll<HTMLElement>(
      '[data-sidebar-selectable="true"]'
    )) {
      if (!node.dataset.selectKey) continue
      if (node.closest('[aria-hidden="true"]')) continue
      const rect = node.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      rows.push(node)
    }
    return rows
  }

  const selectRangeTo = (target: HTMLElement | null, key: string, additive: boolean) => {
    const applySingle = () => {
      setSelection((prev) => {
        if (!additive) return new Set([key])
        const next = new Set(prev)
        next.add(key)
        return next
      })
    }
    if (!target) {
      applySingle()
      return
    }
    const rows = getVisibleSelectableRows()
    const anchorEl =
      rangeAnchorRef.current && rangeAnchorRef.current.isConnected
        ? rangeAnchorRef.current
        : null
    const anchorIndex = anchorEl ? rows.indexOf(anchorEl) : -1
    const targetIndex = rows.indexOf(target)
    if (anchorIndex < 0 || targetIndex < 0) {
      rangeAnchorRef.current = target
      applySingle()
      return
    }
    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    const rangeKeys = rows
      .slice(start, end + 1)
      .map((row) => row.dataset.selectKey)
      .filter((item): item is string => Boolean(item))
    setSelection((prev) => {
      const next = additive ? new Set(prev) : new Set<string>()
      for (const rangeKey of rangeKeys) next.add(rangeKey)
      return next
    })
  }

  const handleThreadRowClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    thread: ThreadRecord,
    row: HTMLElement | null
  ) => {
    const additive = event.metaKey || event.ctrlKey
    const key = threadSelectionKey(thread.id)
    if (event.shiftKey) {
      event.preventDefault()
      selectRangeTo(row, key, additive)
      return
    }
    if (additive) {
      event.preventDefault()
      setSelection((prev) => {
        const next = new Set(prev)
        if (next.has(key)) {
          next.delete(key)
          return next
        }
        if (
          next.size === 0 &&
          activeNav === 'chat' &&
          activeThreadId &&
          activeThreadId !== thread.id
        ) {
          const active = threads.find((item) => item.id === activeThreadId)
          if (active && !active.isArchived) next.add(threadSelectionKey(active.id))
        }
        next.add(key)
        return next
      })
      rangeAnchorRef.current = row
      return
    }

    if (selection.size > 0) clearSelection()
    rangeAnchorRef.current = row
    onSelectThread(thread.id)
  }

  const handleThreadContextMenu = (
    event: ReactMouseEvent<HTMLDivElement>,
    thread: ThreadRecord
  ) => {
    event.preventDefault()
    setProjectMenu(null)
    rangeAnchorRef.current = event.currentTarget
    const wasSelected = selection.has(threadSelectionKey(thread.id))
    const selectedTargets = wasSelected
      ? threads.filter((item) => selection.has(threadSelectionKey(item.id)))
      : [thread]
    const targets = selectedTargets.some((item) => item.id === thread.id)
      ? selectedTargets
      : [thread]
    if (!wasSelected) {
      setSelection(new Set([threadSelectionKey(thread.id)]))
    }
    setContextMenu({ thread, threads: targets, x: event.clientX, y: event.clientY })
  }

  const toggleProjectExpand = (projectId: string) => {
    setExpandedProjectIds((prev) => ({ ...prev, [projectId]: !prev[projectId] }))
  }

  const handleProjectRowClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    project: ProjectRecord,
    row: HTMLElement | null
  ) => {
    const additive = event.metaKey || event.ctrlKey
    const key = projectSelectionKey(project.id)
    if (event.shiftKey) {
      event.preventDefault()
      selectRangeTo(row, key, additive)
      return
    }
    if (additive) {
      event.preventDefault()
      setSelection((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      rangeAnchorRef.current = row
      return
    }
    if (selection.size > 0) clearSelection()
    rangeAnchorRef.current = row
    toggleProjectExpand(project.id)
  }

  const openProjectMenuAt = (
    project: ProjectRecord,
    x: number,
    y: number,
    useSelection = false,
    sourceEl: HTMLElement | null = null
  ) => {
    clearThreadInfoCard()
    setContextMenu(null)
    rangeAnchorRef.current = sourceEl
    const key = projectSelectionKey(project.id)
    const keepMulti = useSelection && selection.has(key)
    const targets = keepMulti
      ? projects.filter((item) => selection.has(projectSelectionKey(item.id)))
      : [project]
    if (!keepMulti) {
      setSelection(new Set([key]))
    }
    setProjectMenu({
      project,
      projects: targets.length > 0 ? targets : [project],
      x: Math.max(8, Math.min(x, window.innerWidth - 184)),
      y: Math.max(8, Math.min(y, window.innerHeight - 240))
    })
  }

  const setProjectsPinned = (targets: ProjectRecord[], pinned: boolean) => {
    for (const project of targets) {
      if (Boolean(project.isPinned) !== pinned) triggerProjectPinFlip(project)
    }
    clearSelection()
  }

  const archiveProjects = (targets: ProjectRecord[]) => {
    if (targets.length === 0) return
    if (targets.every((project) => project.isArchived)) {
      targets.forEach((project) => triggerProjectArchive(project, false))
      clearSelection()
      return
    }
    setConfirmArchiveProjects(targets.filter((project) => !project.isArchived))
    clearSelection()
  }

  const requestDeleteProjects = (targets: ProjectRecord[]) => {
    const deletable = targets.filter(
      (project) => !threads.some((thread) => thread.projectId === project.id)
    )
    if (deletable.length === 0) return
    setConfirmDeleteProjects(deletable)
    clearSelection()
  }

  const startInlineRename = (thread: ThreadRecord) => {
    setRenamingThreadId(thread.id)
    setRenameDraft(thread.title)
  }

  const commitInlineRename = () => {
    if (!renamingThreadId) return
    const trimmed = renameDraft.trim()
    if (trimmed) {
      onRenameThread(renamingThreadId, trimmed)
    }
    setRenamingThreadId(null)
    setRenameDraft('')
  }

  const renderPendingTag = () => (
    <span
      aria-label={translate("需要处理")}
      title={translate("有待确认步骤")}
      className="inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-md bg-[var(--accent-soft-bg)] px-1.5 text-[11px] font-medium leading-none text-[var(--accent-soft-ink)]"
    >{translate("需要处理")}</span>
  )

  const renderStatusIndicator = (hasPending: boolean, isRunning: boolean, isUnread = false) => {
    if (hasPending) {
      return renderPendingTag()
    }
    if (isRunning) {
      return (
        <span
          title={translate("后台任务运行中")}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--ink-secondary)]"
        >
          <ActivityRingIcon size={12} />
        </span>
      )
    }
    if (isUnread) {
      return (
        <span
          aria-label={translate("未读")}
          title={translate("未读")}
          className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--accent)]"
        />
      )
    }
    return null
  }

  const renderThreadRow = (
    thread: ThreadRecord,
    keyPrefix: string,
    suppressSurface = false
  ) => {
    const isActive = activeNav === 'chat' && activeThreadId === thread.id
    const isContextTarget = contextMenu?.thread.id === thread.id
    const isSelected = selection.has(threadSelectionKey(thread.id))
    const isRenaming = renamingThreadId === thread.id
    const isTemporaryThread = !thread.projectId
    const hasPendingApproval = pendingApprovalThreadIds.has(thread.id)
    const isRunning = runningThreadIds.has(thread.id) || thread.activeSubAgentCount > 0
    const backgroundTaskCount = backgroundTaskCounts[thread.id] ?? 0
    const indicator = renderStatusIndicator(hasPendingApproval, isRunning, Boolean(thread.isUnread))
    if (isRenaming) {
      return (
        <div key={`${keyPrefix}-${thread.id}`} className="px-1 py-0.5">
          <input
            ref={renameInputRef}
            type="text"
            aria-label={translate("重命名会话")}
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={commitInlineRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitInlineRename()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setRenamingThreadId(null)
                setRenameDraft('')
              }
            }}
            className="h-7 w-full rounded-md border border-[var(--accent)] bg-[var(--bg-canvas)] px-2 text-[13.5px] text-[var(--ink-primary)] focus:outline-none"
          />
        </div>
      )
    }

    const isLeaving = leavingIds.has(thread.id)
    const flipId = keyPrefix === 'recent' ? `recent-thread:${thread.id}` : `thread:${thread.id}`
    const rowKey = `${keyPrefix}:${thread.id}`
    const isHovered = hoveredRowKey === rowKey

    return (
      <Collapse
        key={`${keyPrefix}-${thread.id}`}
        open={!isLeaving}
        allowOverflowWhenOpen
        lightweight
        durationMs={180}
      >
        <div
          data-flip-id={flipId}
          data-sidebar-selectable="true"
          data-select-key={threadSelectionKey(thread.id)}
          data-selected={isSelected ? 'true' : undefined}
          data-row-hover-host="true"
          data-row-hovered={isHovered ? 'true' : undefined}
          draggable
          onMouseEnter={(event) => {
            markRowHovered(rowKey)
            scheduleThreadInfoCard(thread, event.currentTarget)
          }}
          onMouseLeave={() => {
            clearRowHovered(rowKey)
            scheduleHoverCardDismiss('thread', thread.id)
          }}
          onDragStart={(e) => {
            clearProjectDropTarget()
            clearThreadInfoCard()
            const dragIds = buildThreadDragIds(selection, thread.id)
            if (dragIds.length === 0) {
              e.preventDefault()
              return
            }
            e.dataTransfer.setData(THREAD_DRAG_IDS_MIME, serializeThreadDragIds(dragIds))
            e.dataTransfer.setData(THREAD_DRAG_ID_MIME, thread.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragEnd={clearProjectDropTarget}
          onContextMenu={(e) => {
            clearThreadInfoCard()
            handleThreadContextMenu(e, thread)
          }}
          className={`sidebar-row-hit group relative flex min-w-0 cursor-grab items-center rounded-lg active:cursor-grabbing ${
            suppressSurface
              ? 'text-[var(--ink-primary)]'
              : isSelected
                ? 'bg-[var(--sidebar-selected-bg)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                : isActive
                  ? 'bg-[var(--sidebar-selected-bg)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                  : isContextTarget
                    ? 'bg-[var(--sidebar-hover-bg)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-primary)] hover:bg-[var(--sidebar-hover-bg)] hover:ring-1 hover:ring-inset hover:ring-[var(--sidebar-hover-ring)]'
          }`}
        >
          <button
            type="button"
            onClick={(event) => {
              clearThreadInfoCard()
              handleThreadRowClick(
                event,
                thread,
                event.currentTarget.closest<HTMLElement>('[data-sidebar-selectable="true"]')
              )
            }}
            aria-current={isActive ? 'page' : undefined}
            className={`relative z-[1] flex w-full min-w-0 items-center py-1.5 pl-2 text-left text-[13.5px] ${
              hasPendingApproval
                ? `sidebar-row-pending-trigger ${isTemporaryThread ? 'pr-24' : 'pr-20'}`
                : isTemporaryThread
                  ? indicator
                    ? 'sidebar-row-label sidebar-row-label-temporary-status'
                    : 'sidebar-row-label sidebar-row-label-temporary'
                  : indicator
                    ? 'sidebar-row-label sidebar-row-label-status'
                    : 'sidebar-row-label'
            }`}
          >
            <HoverScrollText
              text={thread.title}
              wheelScroll={false}
              autoScroll={isHovered}
              showOverflowMask={isHovered}
              className={`min-w-0 flex-1 ${
                thread.isUnread ? 'font-semibold text-[var(--ink-primary)]' : ''
              }`}
            />
            {backgroundTaskCount > 0 && (
              <span
                title={translate("{0} 个后台任务运行中", { 0: backgroundTaskCount })}
                className="relative z-[1] ml-1.5 inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-md bg-[var(--accent-soft-bg)] px-1.5 text-[10.5px] font-medium leading-none text-[var(--accent-soft-ink)]"
              >{translate("后台任务")}</span>
            )}
          </button>

          {indicator && (
            <div
              className={`${
                hasPendingApproval ? 'sidebar-row-status-persistent' : 'sidebar-row-status'
              } pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center ${
                isTemporaryThread ? 'right-7' : 'right-2'
              }`}
            >
              {indicator}
            </div>
          )}

          {isTemporaryThread && (
            <span
              role="img"
              aria-label={translate("临时对话")}
              title={translate("临时对话")}
              className="sidebar-row-status pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center text-[var(--ink-secondary)] opacity-70"
            >
              <MessageSquareDashed size={13} strokeWidth={1.7} />
            </span>
          )}

          <div className="sidebar-row-action-layer absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-lg pl-1 pr-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                clearThreadInfoCard()
                clearSelection()
                const rowEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-flip-id]')
                triggerThreadPinFlip(thread, rowEl)
              }}
              aria-label={thread.isPinned ? translate("取消置顶 {0}", { 0: thread.title }) : translate("置顶 {0}", { 0: thread.title })}
              title={thread.isPinned ? translate("取消置顶") : translate("置顶")}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)] ${
                thread.isPinned ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-secondary)]'
              }`}
            >
              {thread.isPinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                clearThreadInfoCard()
                clearSelection()
                const rowEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-flip-id]')
                triggerThreadArchive(thread, rowEl)
              }}
              aria-label={thread.isArchived ? translate("取消归档 {0}", { 0: thread.title }) : translate("归档 {0}", { 0: thread.title })}
              title={thread.isArchived ? translate("取消归档") : translate("归档")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
            >
              {thread.isArchived ? <ArchiveRestoreIcon size={14} /> : <ArchiveIcon size={14} />}
            </button>
          </div>
        </div>
      </Collapse>
    )
  }

  const renderProjectDirectory = (project: ProjectRecord) => {
    const isExpanded = Boolean(expandedProjectIds[project.id]) || Boolean(normalizedQuery)
    const projectThreads = getProjectThreads(project.id, Boolean(project.isArchived))
    const isComposingDraft =
      activeNav === 'chat' && activeProjectId === project.id && activeThreadId === null
    const isMenuOpen = projectMenu?.project.id === project.id
    const hasPendingApproval = !isExpanded && pendingApprovalProjectIds.has(project.id)
    const isRunning =
      !isExpanded &&
      (project.activeSubAgentCount > 0 ||
        activeThreads.some(
          (thread) =>
            thread.projectId === project.id &&
            (runningThreadIds.has(thread.id) || thread.activeSubAgentCount > 0)
        ))
    const statusIndicator = !isMenuOpen
      ? renderStatusIndicator(hasPendingApproval, isRunning)
      : null

    const isLeaving = leavingIds.has(project.id)
    const isDragOver = dragOverProjectId === project.id
    const isSelected = selection.has(projectSelectionKey(project.id))
    const projectRowKey = `project:${project.id}`
    const isHovered = hoveredRowKey === projectRowKey
    const projectThreadsLeavingAll =
      projectThreads.length > 0 &&
      projectThreads.every((thread) => leavingIds.has(thread.id))
    const showProjectEmpty =
      !isComposingDraft && (projectThreads.length === 0 || projectThreadsLeavingAll)
    const remainingProjectActiveThreads = activeThreads.filter(
      (thread) => thread.projectId === project.id && !leavingIds.has(thread.id)
    )
    const projectEmptyLabel =
      remainingProjectActiveThreads.length > 0 &&
      remainingProjectActiveThreads.every((thread) => thread.isPinned)
        ? translate("会话均已置顶")
        : translate("暂无会话")

    return (
      <Collapse
        key={project.id}
        open={!isLeaving}
        allowOverflowWhenOpen
        lightweight
        durationMs={180}
      >
        <div
          data-flip-id={`project:${project.id}`}
          data-project-drop-zone={project.id}
          data-drop-active={isDragOver ? 'true' : undefined}
          onDragOver={(e) => {
            if (!hasThreadDragType(e.dataTransfer.types)) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            cancelPendingProjectDragLeave()
            if (dragOverProjectId !== project.id) setDragOverProjectId(project.id)
          }}
          onDragLeave={(e) => {
            const relatedTarget = e.relatedTarget as Node | null
            if (relatedTarget && e.currentTarget.contains(relatedTarget)) return
            const rect = e.currentTarget.getBoundingClientRect()
            if (
              e.clientX >= rect.left &&
              e.clientX <= rect.right &&
              e.clientY >= rect.top &&
              e.clientY <= rect.bottom
            ) {
              return
            }
            cancelPendingProjectDragLeave()
            projectDragLeaveTimerRef.current = window.setTimeout(() => {
              projectDragLeaveTimerRef.current = null
              setDragOverProjectId((current) => (current === project.id ? null : current))
            }, 100)
          }}
          onDrop={(e) => {
            if (!hasThreadDragType(e.dataTransfer.types)) return
            e.preventDefault()
            clearProjectDropTarget()
            const targetProject = projects.find((item) => item.id === project.id)
            if (!targetProject) return
            const candidateIds = parseThreadDragPayload(
              e.dataTransfer.getData(THREAD_DRAG_IDS_MIME),
              e.dataTransfer.getData(THREAD_DRAG_ID_MIME)
            )
            if (candidateIds.length === 0) return
            const movableIds = getMovableThreadIds(threads, candidateIds, targetProject.id)
            if (movableIds.length === 0) return
            const threadsById = new Map(threads.map((thread) => [thread.id, thread]))
            const movableThreads = movableIds
              .map((id) => threadsById.get(id))
              .filter((thread): thread is ThreadRecord => Boolean(thread))
            if (movableThreads.length === 0) return
            setConfirmMoveThreads({ threads: movableThreads, project: targetProject })
          }}
          className={`relative min-w-0 rounded-xl transition-colors ${
            isDragOver ? 'bg-[var(--accent-soft-bg)]' : ''
          }`}
        >
          {isDragOver && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-20 rounded-xl border border-dashed border-[var(--accent)]"
            />
          )}
          <div
            data-project-menu="true"
            data-sidebar-selectable="true"
            data-select-key={projectSelectionKey(project.id)}
            data-selected={isSelected ? 'true' : undefined}
            data-menu-open={isMenuOpen ? 'true' : undefined}
            data-row-hover-host="true"
            data-row-hovered={isHovered ? 'true' : undefined}
            onMouseEnter={(event) => {
              markRowHovered(projectRowKey)
              scheduleProjectInfoCard(project, event.currentTarget)
            }}
            onMouseLeave={() => {
              clearRowHovered(projectRowKey)
              scheduleHoverCardDismiss('project', project.id)
            }}
            onContextMenu={(event) => {
              clearThreadInfoCard()
              event.preventDefault()
              openProjectMenuAt(project, event.clientX, event.clientY, true, event.currentTarget)
            }}
            className={`sidebar-row-hit group relative flex min-w-0 items-center rounded-lg text-[var(--ink-primary)] ${
              isDragOver
                ? 'text-[var(--ink-primary)]'
                : isSelected
                  ? 'bg-[var(--sidebar-selected-bg)] font-medium ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                  : isMenuOpen
                    ? 'bg-[var(--sidebar-selected-bg)] ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                    : 'hover:bg-[var(--sidebar-hover-bg)] hover:ring-1 hover:ring-inset hover:ring-[var(--sidebar-hover-ring)]'
            }`}
          >
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={(event) =>
              handleProjectRowClick(
                event,
                project,
                event.currentTarget.closest<HTMLElement>('[data-sidebar-selectable="true"]')
              )
            }
            className={`relative z-[1] flex w-full min-w-0 items-center gap-2 py-1.5 pl-2 text-left ${
              !isExpanded && hasPendingApproval
                ? 'sidebar-row-pending-trigger pr-16'
                : statusIndicator
                  ? 'sidebar-row-label sidebar-row-label-status'
                  : 'sidebar-row-label'
            }`}
          >
            {isExpanded ? (
              <FolderOpenIcon size={13} className="shrink-0 text-[var(--icon-folder)]" />
            ) : (
              <FolderIcon size={13} className="shrink-0 text-[var(--icon-folder)]" />
            )}
            <HoverScrollText
              text={project.name}
              showOverflowMask={isHovered || isMenuOpen}
              className="min-w-0 flex-1 text-[13.5px]"
            />
          </button>

          {statusIndicator && (
            <div
              className={`${
                !isExpanded && hasPendingApproval
                  ? 'sidebar-row-status-persistent'
                  : 'sidebar-row-status'
              } pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center`}
            >
              {statusIndicator}
            </div>
          )}

          <div className="sidebar-row-action-layer absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-lg pl-1 pr-1">
            <button
              type="button"
              data-project-menu-trigger={project.id}
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              onClick={(event) => {
                clearThreadInfoCard()
                const triggerRect = event.currentTarget.getBoundingClientRect()
                const rowEl = event.currentTarget.closest<HTMLElement>(
                  '[data-project-menu="true"]'
                )
                const rowRect = rowEl?.getBoundingClientRect()
                const anchorRight = rowRect?.right ?? triggerRect.right
                const anchorBottom = rowRect?.bottom ?? triggerRect.bottom
                if (projectMenu?.project.id === project.id) {
                  setProjectMenu(null)
                } else {
                  openProjectMenuAt(project, anchorRight - 176, anchorBottom + 4, false, rowEl)
                }
              }}
              aria-label={translate("项目 {0} 更多操作", { 0: project.name })}
              title={translate("更多")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
            >
              <MoreHorizontalIcon size={14} />
            </button>
            <button
              type="button"
              onClick={() => {
                clearThreadInfoCard()
                setProjectMenu(null)
                clearSelection()
                setExpandedProjectIds((prev) => ({ ...prev, [project.id]: true }))
                onNewProjectThread(project.id)
              }}
              aria-label={translate("在项目 {0} 中新建对话", { 0: project.name })}
              title={translate("新建项目对话")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
            >
              <ComposeIcon size={14} />
            </button>
          </div>

        </div>

        <Collapse
          open={isExpanded}
          allowOverflowWhenOpen
          lightweight
          durationMs={180}
        >
          <div className="ml-[14px] mt-0.5 border-l border-[var(--border-hairline)] pb-1 pl-2.5">
            <div className="space-y-0.5">
              {isComposingDraft && (
                <div
                  className={`flex items-center rounded-lg px-2 py-1.5 text-[13.5px] text-[var(--ink-primary)] ${
                    isDragOver
                      ? ''
                      : 'bg-[var(--sidebar-selected-bg)] font-medium ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                  }`}
                >
                  <span className="truncate">{translate("新对话")}</span>
                </div>
              )}
              {projectThreads.map((thread) =>
                renderThreadRow(thread, `proj-${project.id}`, isDragOver)
              )}
            </div>
            <Collapse
              open={showProjectEmpty}
              lightweight
              durationMs={emptyStateDuration}
            >
              <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">
                {projectEmptyLabel}
              </p>
            </Collapse>
          </div>
        </Collapse>
        </div>
      </Collapse>
    )
  }

  const pinnedExpanded = pinnedOpen || Boolean(normalizedQuery)
  const projectsExpanded = projectsOpen || Boolean(normalizedQuery)
  const recentExpanded = recentOpen || Boolean(normalizedQuery)
  const archivedExpanded = archivedOpen || Boolean(normalizedQuery)

  const pinnedHasPending =
    pinnedProjects.some((p) => pendingApprovalProjectIds.has(p.id)) ||
    pinnedThreads.some((t) => pendingApprovalThreadIds.has(t.id))
  const singleDeletingThread =
    confirmDeleteThreads && confirmDeleteThreads.length === 1 ? confirmDeleteThreads[0] : null
  const movingThreadCount = confirmMoveThreads?.threads.length ?? 0
  const singleMovingThread =
    movingThreadCount === 1 ? (confirmMoveThreads?.threads[0] ?? null) : null
  const movingThreadPreview =
    confirmMoveThreads && movingThreadCount > 1
      ? confirmMoveThreads.threads
          .slice(0, 3)
          .map((thread) => thread.title || translate("未命名会话"))
          .join(translate("、"))
      : ''
  const archiveProjectChatCount = confirmArchiveProjects
    ? confirmArchiveProjects.reduce(
        (sum, project) => sum + activeThreads.filter((t) => t.projectId === project.id).length,
        0
      )
    : 0
  const singleArchiveProject =
    confirmArchiveProjects && confirmArchiveProjects.length === 1
      ? confirmArchiveProjects[0] ?? null
      : null
  const singleDeleteProject =
    confirmDeleteProjects && confirmDeleteProjects.length === 1
      ? confirmDeleteProjects[0] ?? null
      : null
  const projectMenuTargets = projectMenu?.projects.length
    ? projectMenu.projects
    : projectMenu
      ? [projectMenu.project]
      : []
  const projectMenuIsMulti = projectMenuTargets.length > 1
  const projectMenuActiveTargets = projectMenuTargets.filter((item) => !item.isArchived)
  const projectMenuCanPin = projectMenuActiveTargets.length > 0
  const projectMenuAllPinned =
    projectMenuCanPin && projectMenuActiveTargets.every((item) => Boolean(item.isPinned))
  const projectMenuAllArchived =
    projectMenuTargets.length > 0 && projectMenuTargets.every((item) => item.isArchived)
  const projectMenuCanDelete =
    projectMenuTargets.length > 0 &&
    projectMenuTargets.every(
      (item) => !threads.some((thread) => thread.projectId === item.id)
    )
  const hoveredCardThread = hoveredThreadCard
    ? threads.find((thread) => thread.id === hoveredThreadCard.threadId) ?? null
    : null
  const hoveredCardProject =
    hoveredCardThread?.projectId
      ? projects.find((project) => project.id === hoveredCardThread.projectId) ?? null
      : null
  const hoveredCardProjectLabel = hoveredCardThread?.projectId
    ? hoveredCardProject?.name ?? translate("未知项目")
    : translate("临时对话")
  const hoveredCardHasProject = Boolean(hoveredCardThread?.projectId)

  return (
    <aside
      ref={sidebarRef}
      aria-label={translate("主导航侧边栏")}
      className={`flex h-full w-full flex-col bg-transparent select-none ${
        integratedTitleBar ? '' : 'border-r border-[var(--border-panel)]'
      }`}
    >
      <div className="flex items-center justify-between px-3 pb-1.5 pt-2.5">
        <div className="brand-lockup flex items-center gap-2 px-1">
          <span className="brand-icon-ring">
            <BrandMarkIcon size={19} />
          </span>
          <span
            className="brand-wordmark text-[18px] font-semibold leading-none tracking-[-0.02em] text-[var(--ink-primary)]"
            role="img"
            aria-label={appDisplayName}
          >
            <span className="brand-accent" data-text="GG" aria-hidden="true">
              GG
            </span>
            <span aria-hidden="true">Term</span>
            <span className="brand-accent" data-text="2" aria-hidden="true">
              2
            </span>
            {appDisplayName.startsWith('GGTerm2') && appDisplayName.length > 7 ? (
              <span className="brand-dev" aria-hidden="true">
                {appDisplayName.slice(7).trimStart()}
              </span>
            ) : null}
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleActivityView}
            aria-pressed={activityView}
            aria-label={activityView ? translate("退出活动视图") : translate("活动视图")}
            title={activityView ? translate("退出活动视图 (Ctrl+Alt+U)") : translate("活动视图 (Ctrl+Alt+U)")}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              activityView
                ? 'bg-[var(--sidebar-selected-bg)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <FilterIcon size={13} />
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchOpen((prev) => {
                if (prev) setQuery('')
                return !prev
              })
            }}
            aria-pressed={searchOpen}
            aria-label={translate("搜索项目和对话")}
            title={translate("搜索")}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              searchOpen
                ? 'bg-[var(--sidebar-selected-bg)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <SearchIcon size={13} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="px-2.5 pb-1.5">
          <label htmlFor="sidebar-search" className="sr-only">{translate("搜索项目或对话")}</label>
          <input
            id="sidebar-search"
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={translate("搜索")}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
          />
        </div>
      )}

      <nav
        aria-label={translate("主要功能")}
        data-scrolled={listScrolled ? 'true' : undefined}
        className="sidebar-nav-divider shrink-0 space-y-0.5 px-2 pb-2"
      >
        {createPrimaryNav().map(({ key, label, Icon }) => {
          const isActive =
            key === 'chat'
              ? activeNav === 'chat' && activeProjectId === null && activeThreadId === null
              : activeNav === key

          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                if (key === 'chat') {
                  onStartTempChat()
                } else {
                  onSelectNav(key)
                }
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[14px] transition-colors ${
                isActive
                  ? 'bg-[var(--sidebar-selected-bg)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                  : 'text-[var(--ink-primary)] hover:bg-[var(--sidebar-hover-bg)] hover:ring-1 hover:ring-inset hover:ring-[var(--sidebar-hover-ring)]'
              }`}
            >
              <Icon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </nav>

      <div
        ref={listContainerRef}
        onScroll={(event) => {
          clearThreadInfoCard()
          const scrolled = event.currentTarget.scrollTop > 1
          setListScrolled((previous) => (previous === scrolled ? previous : scrolled))
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2 pl-2 pr-0.5 pt-2 [scrollbar-gutter:stable]"
      >
        {activityView ? (
          <section data-flip-id="sec:activity" aria-label={translate("活动视图")}>
            <div className="space-y-3">
              {pinnedThreads.length > 0 && (
                <div data-flip-id="sec:activity-priority">
                  <div className="flex h-8 items-center px-2 text-[14px] font-semibold text-[var(--ink-secondary)]">{translate("优先事项")}</div>
                  <div className="space-y-0.5 pt-0.5">
                    {pinnedThreads.map((thread) =>
                      renderThreadRow(thread, 'activity-priority')
                    )}
                  </div>
                </div>
              )}

              {activityDateGroups.map((group) => (
                <div key={group.key} data-flip-id={`sec:activity-${group.key}`}>
                  <div className="flex h-8 items-center px-2 text-[14px] font-semibold text-[var(--ink-secondary)]">
                    {group.label}
                  </div>
                  <div className="space-y-0.5 pt-0.5">
                    {group.threads.map((thread) =>
                      renderThreadRow(thread, `activity-${group.key}`)
                    )}
                  </div>
                </div>
              ))}
            </div>

            <Collapse
              open={showActivityEmpty}
              lightweight
              durationMs={emptyStateDuration}
            >
              <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">
                {normalizedQuery ? translate("未找到匹配的会话") : translate("暂无活跃会话")}
              </p>
            </Collapse>
          </section>
        ) : (
          <>
            {hasPinnedItems && (
              <section data-flip-id="sec:pinned" aria-label={translate("置顶")} className="mb-2.5">
                <button
                  type="button"
                  onClick={() => setPinnedOpen((prev) => !prev)}
                  aria-expanded={pinnedExpanded}
                  className="flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-[14px] font-semibold text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span>{translate("置顶")}</span>
                    <ChevronRightIcon
                      size={12}
                      className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        pinnedExpanded ? 'rotate-90' : ''
                      }`}
                    />
                  </span>
                  {!pinnedExpanded && pinnedHasPending && (
                    renderPendingTag()
                  )}
                </button>

                <Collapse
                  open={pinnedExpanded}
                  allowOverflowWhenOpen
                  lightweight
                  durationMs={180}
                >
                  <div className="space-y-0.5 pt-0.5">
                    {pinnedThreads.map((thread) =>
                      renderThreadRow(thread, 'pinned-thread')
                    )}
                    {pinnedProjects.map((project) => renderProjectDirectory(project))}
                  </div>
                </Collapse>
              </section>
            )}

            <section data-flip-id="sec:projects" aria-label={translate("项目列表")}>
              <div className="flex h-8 items-center justify-between">
                <button
                  type="button"
                  onClick={() => setProjectsOpen((prev) => !prev)}
                  aria-expanded={projectsExpanded}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-[14px] font-semibold text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                >
                  <span>{translate("项目")}</span>
                  <ChevronRightIcon
                    size={12}
                    className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      projectsExpanded ? 'rotate-90' : ''
                    }`}
                  />
                  {!projectsExpanded &&
                    unpinnedProjects.some((p) => pendingApprovalProjectIds.has(p.id)) && (
                      renderPendingTag()
                    )}
                </button>
                <button
                  type="button"
                  onClick={onOpenCreateProject}
                  aria-label={translate("新建项目")}
                  title={translate("新建项目")}
                  className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
                >
                  <PlusIcon size={13} />
                </button>
              </div>

              <Collapse
                open={projectsExpanded}
                allowOverflowWhenOpen
                lightweight
                durationMs={180}
              >
                <div className="space-y-0.5 pt-0.5">
                  {unpinnedProjects.length === 0 ? (
                    <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">
                      {pinnedProjects.length > 0 ? translate("项目均已置顶") : translate("暂无项目")}
                    </p>
                  ) : (
                    unpinnedProjects.map((project) => renderProjectDirectory(project))
                  )}
                </div>
              </Collapse>
            </section>

            <section data-flip-id="sec:recent" aria-label={translate("最近对话")} className="mt-3">
              <button
                type="button"
                onClick={() => setRecentOpen((prev) => !prev)}
                aria-expanded={recentExpanded}
                className="flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-[14px] font-semibold text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <span>{translate("最近")}</span>
                  <ChevronRightIcon
                    size={12}
                    className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      recentExpanded ? 'rotate-90' : ''
                    }`}
                  />
                </span>
                {!recentExpanded &&
                  recentActiveThreads.some((t) => pendingApprovalThreadIds.has(t.id)) && (
                    renderPendingTag()
                  )}
              </button>

              <Collapse
                open={recentExpanded}
                allowOverflowWhenOpen
                lightweight
                durationMs={180}
              >
                <div className="pt-0.5">
                  <div className="space-y-0.5">
                    {recentActiveThreads.map((thread) => renderThreadRow(thread, 'recent'))}
                  </div>
                  <Collapse
                    open={showRecentEmpty}
                    lightweight
                    durationMs={emptyStateDuration}
                  >
                    <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">{translate("暂无活跃会话")}</p>
                  </Collapse>
                </div>
              </Collapse>
            </section>
          </>
        )}

        {!activityView &&
          (filteredArchivedProjects.length > 0 || filteredArchivedThreads.length > 0) && (
            <section data-flip-id="sec:archived" aria-label={translate("已归档")} className="mt-3">
              <button
                type="button"
                onClick={() => setArchivedOpen((prev) => !prev)}
                aria-expanded={archivedExpanded}
                className="flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-[14px] font-semibold text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <span>{translate("已归档")}</span>
                  <span className="font-mono text-[12.5px] tabular-nums opacity-75">
                    {filteredArchivedProjects.length + filteredArchivedThreads.length}
                  </span>
                  <ChevronRightIcon
                    size={12}
                    className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      archivedExpanded ? 'rotate-90' : ''
                    }`}
                  />
                </span>
              </button>

              <Collapse
                open={archivedExpanded}
                allowOverflowWhenOpen
                lightweight
                durationMs={180}
              >
                <div className="space-y-0.5 pt-0.5 opacity-80">
                  {filteredArchivedProjects.map((project) => renderProjectDirectory(project))}
                  {filteredArchivedThreads.map((thread) =>
                    renderThreadRow(thread, 'archived')
                  )}
                </div>
              </Collapse>
            </section>
          )}
      </div>

      <div className="flex h-11 shrink-0 items-center justify-between gap-1 border-t border-[var(--border-panel)] px-2">
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label={translate("设置")}
          className="inline-flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
        >
          <SettingsGearIcon size={15} className="shrink-0" />
          <span className="truncate">{translate("设置")}</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeTheme(NEXT_THEME_MODE[theme])}
          aria-label={translate("视觉模式：{0}，点击切换到{1}", { 0: getThemeModeLabel(theme), 1: getThemeModeLabel(NEXT_THEME_MODE[theme]) })}
          title={translate("视觉模式：{0}（点击切换到{1}）", { 0: getThemeModeLabel(theme), 1: getThemeModeLabel(NEXT_THEME_MODE[theme]) })}
          className="inline-flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
        >
          {theme === 'system' ? (
            <MonitorIcon size={14} className="shrink-0" />
          ) : theme === 'dark' ? (
            <MoonIcon size={14} className="shrink-0" />
          ) : (
            <SunIcon size={14} className="shrink-0" />
          )}
          <span className="truncate">{getThemeModeLabel(theme)}</span>
        </button>
      </div>

      {contextMenu && (
        <Suspense fallback={null}>
          <ThreadContextMenu
            state={contextMenu}
            projects={activeProjects}
            onClose={() => setContextMenu(null)}
            onRename={(t) => {
              clearSelection()
              startInlineRename(t)
            }}
            onSetPinned={(targets, pinned) => {
              const first = targets[0]
              if (targets.length === 1 && first) triggerThreadPinFlip(first)
              else onSetThreadsPinned(targets.map((t) => t.id), pinned)
              clearSelection()
            }}
            onSetUnread={(targets, unread) => {
              onSetThreadsUnread(targets.map((t) => t.id), unread)
              clearSelection()
            }}
            onMoveToProject={(targets, projectId) => {
              const first = targets[0]
              if (targets.length === 1 && first) {
                triggerThreadMoveProject(first, projectId)
              } else {
                onMoveThreadsToProject(targets.map((t) => t.id), projectId)
                if (projectId) {
                  setProjectsOpen(true)
                  setExpandedProjectIds((prev) => ({ ...prev, [projectId]: true }))
                }
              }
              clearSelection()
            }}
            onFork={(t) => {
              clearSelection()
              onForkThread(t.id)
            }}
            onExportThread={(t) => {
              clearSelection()
              onExportThread(t.id)
            }}
            onCopyTitle={(t) => {
              clearSelection()
              onCopyThreadTitle(t.id)
            }}
            onCopyTranscript={(t) => {
              clearSelection()
              onCopyThreadTranscript(t.id)
            }}
            onSetArchived={(targets, archived) => {
              const first = targets[0]
              if (targets.length === 1 && first) {
                triggerThreadArchive(first, undefined, archived)
              } else {
                onSetThreadsArchived(targets.map((t) => t.id), archived)
              }
              clearSelection()
            }}
            onDelete={(targets) => {
              if (targets.length === 0) return
              setConfirmDeleteThreads(targets)
            }}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteThreads)}
        title={
          confirmDeleteThreads
            ? singleDeletingThread
              ? translate("永久删除会话？")
              : translate("永久删除 {0} 个会话？", { 0: confirmDeleteThreads.length })
            : ''
        }
        description={
          confirmDeleteThreads
            ? singleDeletingThread
              ? translate("会话「{0}」及其消息记录将被永久删除，无法恢复。", { 0: singleDeletingThread.title || translate("未命名会话") })
              : translate("已选择的 {0} 个会话及其消息记录将被永久删除，无法恢复。", { 0: confirmDeleteThreads.length })
            : ''
        }
        confirmLabel={translate("永久删除")}
        tone="danger"
        onCancel={() => setConfirmDeleteThreads(null)}
        onConfirm={() => {
          const targets = confirmDeleteThreads
          setConfirmDeleteThreads(null)
          if (!targets || targets.length === 0) return
          const ids = targets.map((thread) => thread.id)
          clearSelection()
          setLeavingIds((prev) => {
            const next = new Set(prev)
            for (const id of ids) next.add(id)
            return next
          })
          scheduleAnim(() => {
            onDeleteThreads(ids)
            setLeavingIds((prev) => {
              const next = new Set(prev)
              for (const id of ids) next.delete(id)
              return next
            })
          }, 185)
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmArchiveProjects)}
        title={
          confirmArchiveProjects
            ? singleArchiveProject
              ? archiveProjectChatCount > 0
                ? translate("归档 {0} 个聊天？", { 0: archiveProjectChatCount })
                : translate("归档项目？")
              : translate("归档 {0} 个项目？", { 0: confirmArchiveProjects.length })
            : ''
        }
        description={
          confirmArchiveProjects
            ? singleArchiveProject
              ? archiveProjectChatCount > 0
                ? translate("这会将 {0} 中的聊天归档。之后你可以在已归档中找到它们", { 0: singleArchiveProject.name })
                : translate("这会将 {0} 归档。之后你可以在已归档中找到它", { 0: singleArchiveProject.name })
              : archiveProjectChatCount > 0
                ? translate("这会将所选 {0} 个项目及其中 {1} 个聊天一并归档。之后你可以在已归档中找到它们", { 0: confirmArchiveProjects.length, 1: archiveProjectChatCount })
                : translate("这会将所选 {0} 个项目归档。之后你可以在已归档中找到它们", { 0: confirmArchiveProjects.length })
            : ''
        }
        confirmLabel={archiveProjectChatCount > 0 ? translate("全部归档") : translate("归档")}
        tone="danger"
        onCancel={() => setConfirmArchiveProjects(null)}
        onConfirm={() => {
          const targets = confirmArchiveProjects
          setConfirmArchiveProjects(null)
          if (!targets || targets.length === 0) return
          targets.forEach((project) => triggerProjectArchive(project, true))
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteProjects)}
        title={
          confirmDeleteProjects
            ? singleDeleteProject
              ? translate("删除项目？")
              : translate("永久删除 {0} 个项目？", { 0: confirmDeleteProjects.length })
            : ''
        }
        description={
          confirmDeleteProjects
            ? singleDeleteProject
              ? translate("项目「{0}」及其配置将被永久删除，无法恢复。", { 0: singleDeleteProject.name })
              : translate("所选 {0} 个项目及其配置将被永久删除，无法恢复。", { 0: confirmDeleteProjects.length })
            : ''
        }
        confirmLabel={
          confirmDeleteProjects && confirmDeleteProjects.length > 1
            ? translate("删除 {0} 个项目", { 0: confirmDeleteProjects.length })
            : translate("删除项目")
        }
        tone="danger"
        onCancel={() => setConfirmDeleteProjects(null)}
        onConfirm={() => {
          const targets = confirmDeleteProjects
          setConfirmDeleteProjects(null)
          if (!targets || targets.length === 0) return
          if (targets.some((project) => threads.some((thread) => thread.projectId === project.id))) {
            return
          }
          targets.forEach((project) => void onDeleteProject(project.id))
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmMoveThreads)}
        title={
          confirmMoveThreads
            ? singleMovingThread
              ? translate("是否将会话：")
              : translate("移动 {0} 个会话？", { 0: movingThreadCount })
            : ''
        }
        description={
          confirmMoveThreads ? (
            singleMovingThread ? (
              <div className="space-y-2.5">
                <div className="break-words rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[var(--ink-primary)]">
                  <span className="text-[15.5px] font-black text-[var(--accent)]">{translate("「")}</span>
                  <span className="font-medium">{singleMovingThread.title}</span>
                  <span className="text-[15.5px] font-black text-[var(--accent)]">{translate("」")}</span>
                </div>
                <div className="flex items-center gap-1.5 px-1 text-[13px] font-medium text-[var(--ink-secondary)]">
                  <FolderMoveIcon size={14} className="shrink-0 text-[var(--accent)]" />
                  <span>{translate("移至项目：")}</span>
                </div>
                <div className="break-words rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[var(--ink-primary)]">
                  <span className="text-[15.5px] font-black text-[var(--accent)]">{translate("「")}</span>
                  <span className="font-medium">{confirmMoveThreads.project.name}</span>
                  <span className="text-[15.5px] font-black text-[var(--accent)]">{translate("」")}</span>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5">
                  <div className="font-medium text-[var(--ink-primary)]">{(translate("共") + " ")}{movingThreadCount}{(" " + translate("个会话"))}</div>
                  <div className="mt-1 break-words text-[12.5px] text-[var(--ink-secondary)]">
                    {movingThreadPreview}
                    {movingThreadCount > 3 ? (" " + translate("等 {0} 个会话", { 0: movingThreadCount })) : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 px-1 text-[13px] font-medium text-[var(--ink-secondary)]">
                  <FolderMoveIcon size={14} className="shrink-0 text-[var(--accent)]" />
                  <span>{translate("移至项目：")}</span>
                </div>
                <div className="break-words rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[var(--ink-primary)]">
                  <span className="text-[15.5px] font-black text-[var(--accent)]">{translate("「")}</span>
                  <span className="font-medium">{confirmMoveThreads.project.name}</span>
                  <span className="text-[15.5px] font-black text-[var(--accent)]">{translate("」")}</span>
                </div>
              </div>
            )
          ) : (
            ''
          )
        }
        confirmLabel={movingThreadCount > 1 ? translate("移动 {0} 个会话", { 0: movingThreadCount }) : translate("移动")}
        tone="primary"
        onCancel={() => setConfirmMoveThreads(null)}
        onConfirm={() => {
          const pending = confirmMoveThreads
          setConfirmMoveThreads(null)
          if (!pending) return
          const targetProject = projects.find((project) => project.id === pending.project.id)
          if (!targetProject) return
          const candidateIds = getMovableThreadIds(
            threads,
            pending.threads.map((thread) => thread.id),
            targetProject.id
          )
          const threadsById = new Map(threads.map((thread) => [thread.id, thread]))
          const targetThreads = candidateIds
            .map((id) => threadsById.get(id))
            .filter((thread): thread is ThreadRecord => Boolean(thread))
          if (targetThreads.length === 0) return
          if (targetThreads.length === 1 && targetThreads[0]) {
            setProjectsOpen(true)
            setExpandedProjectIds((prev) => ({ ...prev, [targetProject.id]: true }))
            triggerThreadMoveProject(targetThreads[0], targetProject.id)
          } else {
            onMoveThreadsToProject(
              targetThreads.map((thread) => thread.id),
              targetProject.id
            )
            setProjectsOpen(true)
            setExpandedProjectIds((prev) => ({ ...prev, [targetProject.id]: true }))
          }
          clearSelection()
        }}
      />

      {projectMenu &&
        projectMenuZIndex !== null &&
        createPortal(
          <div
            role="menu"
            aria-label={
              projectMenuIsMulti
                ? translate("已选择 {0} 个项目的操作", { 0: projectMenuTargets.length })
                : translate("{0} 项目操作", { 0: projectMenu.project.name })
            }
            data-project-context-menu="true"
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
            className="fixed flex w-44 flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px] text-[var(--ink-primary)] select-none"
            style={{
              zIndex: projectMenuZIndex,
              left: projectMenu.x,
              top: projectMenu.y,
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            {projectMenuIsMulti && (
              <div className="px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)]">{(translate("已选择") + " ")}{projectMenuTargets.length}{(" " + translate("个项目"))}</div>
            )}
            {!projectMenuIsMulti && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = projectMenu.project
                  setProjectMenu(null)
                  clearSelection()
                  onEditProject(target.id)
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                  <EditPencilIcon size={13} className="text-[var(--ink-secondary)]" />
                </span>
                <span>{translate("编辑")}</span>
              </button>
            )}
            {projectMenuCanPin && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProjectMenu(null)
                  setProjectsPinned(projectMenuActiveTargets, !projectMenuAllPinned)
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                  {projectMenuAllPinned ? (
                    <PinOffIcon size={13} className="text-[var(--ink-secondary)]" />
                  ) : (
                    <PinIcon size={13} className="text-[var(--ink-secondary)]" />
                  )}
                </span>
                <span>
                  {projectMenuIsMulti
                    ? projectMenuAllPinned
                      ? translate("取消置顶所选项目")
                      : translate("置顶所选项目")
                    : projectMenu.project.isPinned
                      ? translate("取消置顶")
                      : translate("置顶")}
                </span>
              </button>
            )}
            <div className="my-1 border-t border-[var(--border-hairline)]" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setProjectMenu(null)
                archiveProjects(projectMenuTargets)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                {projectMenuAllArchived ? (
                  <ArchiveRestoreIcon size={13} className="text-[var(--ink-secondary)]" />
                ) : (
                  <ArchiveIcon size={13} className="text-[var(--ink-secondary)]" />
                )}
              </span>
              <span>
                {projectMenuIsMulti
                  ? projectMenuAllArchived
                    ? translate("取消归档所选项目")
                    : translate("归档所选项目")
                  : projectMenu.project.isArchived
                    ? translate("取消归档")
                    : translate("归档")}
              </span>
            </button>
            {projectMenuCanDelete && (
              <>
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProjectMenu(null)
                    requestDeleteProjects(projectMenuTargets)
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--status-err-bg-hover)]"
                >
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                    <TrashIcon size={13} />
                  </span>
                  <span>
                    {projectMenuIsMulti
                      ? translate("永久删除 {0} 个项目", { 0: projectMenuTargets.length })
                      : translate("删除项目")}
                  </span>
                </button>
              </>
            )}
          </div>,
          document.body
        )}
      {hoveredThreadCard &&
        hoveredCardThread &&
        !hoveredProjectCard &&
        !contextMenu &&
        !renamingThreadId &&
        threadCardZIndex !== null &&
        createPortal(
          <div
            role="tooltip"
            aria-label={translate("{0} 会话信息", { 0: hoveredCardThread.title || translate("未命名会话") })}
            onMouseEnter={cancelHoverCardDismiss}
            onMouseLeave={scheduleHoverCardClose}
            className="thread-info-card-enter fixed w-[296px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3 text-[var(--ink-primary)] select-none"
            style={{
              zIndex: threadCardZIndex,
              left: hoveredThreadCard.left,
              top: hoveredThreadCard.top,
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            <div className="flex items-start justify-between gap-3">
              <HoverScrollText
                text={hoveredCardThread.title || translate("未命名会话")}
                autoScroll
                className="min-w-0 flex-1 text-[15px] font-semibold leading-[21px] tracking-[-0.01em]"
              />
              <span className="inline-flex shrink-0 items-center gap-1 text-[12px] leading-[21px] text-[var(--ink-secondary)]">
                <MonitorIcon size={12} className="shrink-0" />
                <span>{formatThreadRelativeTime(threadTimes.get(hoveredCardThread.id))}</span>
              </span>
            </div>
            <div className="my-2 border-t border-[var(--border-hairline)]" />
            <div className="flex min-w-0 items-center gap-1.5 text-[13px] leading-[18px] text-[var(--ink-secondary)]">
              {hoveredCardHasProject ? (
                <FolderIcon size={13} className="shrink-0 text-[var(--icon-folder)]" />
              ) : (
                <MessageSquareDashed
                  size={13}
                  strokeWidth={1.7}
                  className="shrink-0"
                />
              )}
              <span className="truncate">{hoveredCardProjectLabel}</span>
            </div>
          </div>,
          document.body
        )}
      {hoveredProjectCard &&
        !hoveredThreadCard &&
        (() => {
          const project = projects.find((item) => item.id === hoveredProjectCard.projectId)
          if (
            !project ||
            projectMenu ||
            contextMenu ||
            renamingThreadId ||
            projectCardZIndex === null
          ) {
            return null
          }
          const projectThreads = threads.filter(
            (thread) => thread.projectId === project.id && !thread.isArchived
          )
          const activeThreadCount = projectThreads.filter(
            (thread) =>
              pendingApprovalThreadIds.has(thread.id) ||
              runningThreadIds.has(thread.id) ||
              thread.activeSubAgentCount > 0
          ).length
          const resources = [
            ...project.localDirs.map((path) => ({ path, kind: 'directory' as const })),
            ...project.localFiles.map((path) => ({ path, kind: 'file' as const })),
            ...project.hostIds.map((hostId) => ({
              path: (() => {
                const host = hosts.find((item) => item.id === hostId)
                if (!host) return hostId
                return host.alias && host.alias !== host.hostname
                  ? `${host.alias} · ${host.hostname}`
                  : host.hostname
              })(),
              kind: 'host' as const
            }))
          ]
          return createPortal(
            <div
              role="tooltip"
              aria-label={translate("{0} 项目信息", { 0: project.name })}
              onMouseEnter={cancelHoverCardDismiss}
              onMouseLeave={scheduleHoverCardClose}
              className="thread-info-card-enter fixed w-[296px] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)] select-none"
              style={{
                zIndex: projectCardZIndex,
                left: hoveredProjectCard.left,
                top: hoveredProjectCard.top,
                boxShadow: 'var(--shadow-popover)'
              }}
            >
              <div className="flex items-center gap-2 px-3.5 py-3">
                <FolderIcon size={17} className="shrink-0 text-[var(--icon-folder)]" />
                <HoverScrollText
                  text={project.name}
                  autoScroll
                  className="min-w-0 flex-1 text-[17px] font-semibold leading-[21px] tracking-[-0.01em]"
                />
                {project.isPinned && (
                  <PinIcon size={17} className="shrink-0 text-[var(--ink-secondary)]" />
                )}
              </div>
              <div className="flex items-center gap-2 px-3.5 pb-3 text-[14px] leading-[20px] text-[var(--ink-primary)]">
                <MessageSquareDashed size={17} strokeWidth={1.55} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>{projectThreads.length}{(" " + translate("次聊天 ·") + " ")}{activeThreadCount}{(" " + translate("个活跃聊天"))}</span>
              </div>
              <div className="border-t border-[var(--border-hairline)]" />
              <div className="max-h-40 overflow-y-auto px-3.5 py-2">
                {resources.length === 0 ? (
                  <div className="py-1 text-[13px] text-[var(--ink-secondary)]">{translate("暂无资源范围")}</div>
                ) : (
                  resources.map((resource) => (
                    <div key={`${resource.kind}:${resource.path}`} className="flex min-w-0 items-center gap-2 py-1 text-[13.5px] leading-[20px] text-[var(--ink-secondary)]">
                      {resource.kind === 'directory' ? (
                        <FolderIcon size={16} className="shrink-0 text-[var(--icon-folder)]" />
                      ) : resource.kind === 'host' ? (
                        <HostNodeIcon size={16} className="shrink-0" />
                      ) : (
                        <FileTextIcon size={16} className="shrink-0" />
                      )}
                      <HoverScrollText
                        text={resource.path}
                        className="min-w-0 flex-1"
                      />
                    </div>
                  ))
                )}
              </div>
            </div>,
            document.body
          )
        })()}
    </aside>
  )
}
