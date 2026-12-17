import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PrimaryNavKey, ProjectRecord, ThemeMode, ThreadRecord } from '@shared/types'
import {
  ActivityRingIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  AuditShieldIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockTaskIcon,
  CloseIcon,
  ComposeIcon,
  EditPencilIcon,
  FilterIcon,
  FolderIcon,
  FolderOpenIcon,
  HostNodeIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  SettingsGearIcon,
  SidebarToggleIcon,
  SunIcon
} from './Icons'
import { Collapse } from './Collapse'
import { HoverScrollText } from './HoverScroll'
import type { ThreadContextMenuState } from './ThreadContextMenu'
import { useDismissable } from '../hooks/useDismissable'

const ThreadContextMenu = lazy(() =>
  import('./ThreadContextMenu').then((m) => ({ default: m.ThreadContextMenu }))
)

const MAX_RECENT_ACTIVE_THREADS = 5

interface LeftSidebarProps {
  isElectronDarwin: boolean
  activeNav: PrimaryNavKey
  activeProjectId: string | null
  activeThreadId: string | null
  projects: ProjectRecord[]
  threads: ThreadRecord[]
  pendingApprovalProjectIds: Set<string>
  pendingApprovalThreadIds: Set<string>
  theme: ThemeMode
  canGoBack: boolean
  canGoForward: boolean
  onGoBack: () => void
  onGoForward: () => void
  onCollapse: () => void
  onSelectNav: (nav: PrimaryNavKey) => void
  onStartTempChat: () => void
  onNewProjectThread: (projectId: string) => void
  onEditProject: (projectId: string) => void
  onOpenCreateProject: () => void
  onToggleProjectPin: (projectId: string) => void
  onSetProjectArchived: (projectId: string, archived: boolean) => void
  onSelectThread: (threadId: string) => void
  onRenameThread: (threadId: string, title: string) => void
  onToggleThreadPin: (threadId: string) => void
  onToggleThreadUnread: (threadId: string) => void
  onMoveThreadToProject: (threadId: string, projectId: string | null) => void
  onForkThread: (threadId: string) => void
  onCopyThreadTitle: (threadId: string) => void
  onCopyThreadTranscript: (threadId: string) => void
  onToggleThreadArchive: (threadId: string) => void
  onDeleteThread: (threadId: string) => void
  onToggleTheme: () => void
  onOpenSettings: () => void
}

const PRIMARY_NAV: Array<{
  key: PrimaryNavKey
  label: string
  Icon: typeof ComposeIcon
}> = [
  { key: 'chat', label: '新聊天', Icon: ComposeIcon },
  { key: 'hosts', label: '主机资产', Icon: HostNodeIcon },
  { key: 'tasks', label: '后台任务', Icon: ClockTaskIcon },
  { key: 'audit', label: '操作审计', Icon: AuditShieldIcon }
]

export function LeftSidebar({
  isElectronDarwin,
  activeNav,
  activeProjectId,
  activeThreadId,
  projects,
  threads,
  pendingApprovalProjectIds,
  pendingApprovalThreadIds,
  theme,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onCollapse,
  onSelectNav,
  onStartTempChat,
  onNewProjectThread,
  onEditProject,
  onOpenCreateProject,
  onToggleProjectPin,
  onSetProjectArchived,
  onSelectThread,
  onRenameThread,
  onToggleThreadPin,
  onToggleThreadUnread,
  onMoveThreadToProject,
  onForkThread,
  onCopyThreadTitle,
  onCopyThreadTranscript,
  onToggleThreadArchive,
  onDeleteThread,
  onToggleTheme,
  onOpenSettings
}: LeftSidebarProps) {
  const [projectMenuKey, setProjectMenuKey] = useState<string | null>(null)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [recentOpen, setRecentOpen] = useState(true)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [expandedProjectIds, setExpandedProjectIds] = useState<Record<string, boolean>>({})
  const [searchOpen, setSearchOpen] = useState(false)
  const [onlyActive, setOnlyActive] = useState(false)
  const [query, setQuery] = useState('')
  const [contextMenu, setContextMenu] = useState<ThreadContextMenuState | null>(null)
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmArchiveProject, setConfirmArchiveProject] = useState<ProjectRecord | null>(null)
  const [confirmMoveThread, setConfirmMoveThread] = useState<{
    thread: ThreadRecord
    project: ProjectRecord
  } | null>(null)
  const [dragOverProjectId, setDragOverProjectId] = useState<string | null>(null)
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set())

  const listContainerRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const animTimersRef = useRef<number[]>([])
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
    }
  }, [])

  const scheduleAnim = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      animTimersRef.current = animTimersRef.current.filter((t) => t !== id)
      fn()
    }, ms)
    animTimersRef.current.push(id)
  }

  const captureFlip = (flyingKey: string, sourceEl?: HTMLElement | null) => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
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
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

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
    onToggleThreadPin(thread.id)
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

  const triggerThreadArchive = (thread: ThreadRecord, sourceEl?: HTMLElement | null) => {
    const key = `thread:${thread.id}`
    if (thread.isArchived || archivedOpen) {
      captureFlip(key, sourceEl ?? findFlipElement(key))
      if (thread.isArchived && thread.projectId) {
        setExpandedProjectIds((prev) => ({ ...prev, [thread.projectId!]: true }))
      }
      onToggleThreadArchive(thread.id)
    } else {
      animateCollapseOut(thread.id, () => onToggleThreadArchive(thread.id))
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
    onMoveThreadToProject(thread.id, projectId)
  }

  useEffect(() => {
    if (activeProjectId) {
      setExpandedProjectIds((prev) =>
        prev[activeProjectId] ? prev : { ...prev, [activeProjectId]: true }
      )
    }
  }, [activeProjectId])

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus()
  }, [searchOpen])

  useEffect(() => {
    if (renamingThreadId) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus()
        renameInputRef.current?.select()
      })
    }
  }, [renamingThreadId])

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target?.closest('[data-project-menu="true"]')) {
        setProjectMenuKey(null)
      }
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [])

  useDismissable({
    open: confirmArchiveProject !== null,
    onDismiss: () => setConfirmArchiveProject(null),
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  useDismissable({
    open: confirmMoveThread !== null,
    onDismiss: () => setConfirmMoveThread(null),
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const normalizedQuery = query.trim().toLowerCase()

  const activeProjects = projects.filter((p) => !p.isArchived)
  const archivedProjects = projects.filter((p) => Boolean(p.isArchived))
  const activeThreads = threads.filter((t) => !t.isArchived)
  const archivedThreads = threads.filter((t) => Boolean(t.isArchived))

  const matchesThreadFilter = (t: ThreadRecord) => {
    if (onlyActive && t.activeSubAgentCount <= 0 && !pendingApprovalThreadIds.has(t.id)) {
      return false
    }
    if (!normalizedQuery) return true
    return t.title.toLowerCase().includes(normalizedQuery)
  }

  // Exclude pinned and archived threads from project children so a thread never appears twice in the sidebar.
  const getProjectThreads = (projectId: string, includeArchived = false) =>
    (includeArchived ? archivedThreads : activeThreads)
      .filter((t) => t.projectId === projectId && !t.isPinned && matchesThreadFilter(t))
      .sort((a, b) => b.updatedAt - a.updatedAt)

  const matchesProjectFilter = (project: ProjectRecord) => {
    const matchingThreads = getProjectThreads(project.id)
    if (
      onlyActive &&
      project.activeSubAgentCount <= 0 &&
      !pendingApprovalProjectIds.has(project.id) &&
      matchingThreads.length === 0
    ) {
      return false
    }
    if (!normalizedQuery) return true
    const projectMatch =
      project.name.toLowerCase().includes(normalizedQuery) ||
      project.localDirs.some((d) => d.toLowerCase().includes(normalizedQuery))
    return projectMatch || matchingThreads.length > 0
  }

  // Strictly mutually exclusive: a project lives EITHER in "置顶" OR in "项目", never both.
  const pinnedProjects = activeProjects
    .filter((p) => p.isPinned && matchesProjectFilter(p))
    .sort((a, b) => b.updatedAt - a.updatedAt)

  const unpinnedProjects = activeProjects
    .filter((p) => !p.isPinned && matchesProjectFilter(p))
    .sort((a, b) => b.updatedAt - a.updatedAt)

  const filteredArchivedProjects = archivedProjects
    .filter((p) =>
      !normalizedQuery ? true : p.name.toLowerCase().includes(normalizedQuery)
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)

  const pinnedThreads = activeThreads
    .filter((t) => t.isPinned && matchesThreadFilter(t))
    .sort((a, b) => b.updatedAt - a.updatedAt)

  // "最近" always shows the most recently active non-archived sessions regardless of pin state.
  const recentActiveThreads = activeThreads
    .filter((t) => matchesThreadFilter(t))
    .sort((a, b) => {
      const aHot = pendingApprovalThreadIds.has(a.id) || a.activeSubAgentCount > 0 ? 1 : 0
      const bHot = pendingApprovalThreadIds.has(b.id) || b.activeSubAgentCount > 0 ? 1 : 0
      if (aHot !== bHot) return bHot - aHot
      return b.updatedAt - a.updatedAt
    })
    .slice(0, MAX_RECENT_ACTIVE_THREADS)

  const archivedProjectIdSet = new Set(archivedProjects.map((p) => p.id))
  const filteredArchivedThreads = archivedThreads.filter((t) => {
    if (t.projectId && archivedProjectIdSet.has(t.projectId)) return false
    return !normalizedQuery ? true : t.title.toLowerCase().includes(normalizedQuery)
  })

  const hasPinnedItems = pinnedProjects.length > 0 || pinnedThreads.length > 0

  const toggleProjectExpand = (projectId: string) => {
    setExpandedProjectIds((prev) => ({ ...prev, [projectId]: !prev[projectId] }))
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

  const renderStatusIndicator = (hasPending: boolean, isRunning: boolean, isUnread = false) => {
    if (hasPending) {
      return (
        <span
          aria-label="有待确认步骤"
          title="有待确认步骤"
          className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--status-warn-dot)]"
        />
      )
    }
    if (isRunning) {
      return (
        <span
          title="后台任务运行中"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--ink-secondary)]"
        >
          <ActivityRingIcon size={12} />
        </span>
      )
    }
    if (isUnread) {
      return (
        <span
          aria-label="未读"
          title="未读"
          className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--accent)]"
        />
      )
    }
    return null
  }

  const renderThreadRow = (thread: ThreadRecord, keyPrefix: string) => {
    const isActive = activeNav === 'chat' && activeThreadId === thread.id
    const isContextTarget = contextMenu?.thread.id === thread.id
    const isRenaming = renamingThreadId === thread.id
    const indicator = renderStatusIndicator(
      pendingApprovalThreadIds.has(thread.id),
      thread.activeSubAgentCount > 0,
      Boolean(thread.isUnread)
    )
    const rowBgToken = isActive ? 'var(--bg-active)' : 'var(--bg-hover)'

    if (isRenaming) {
      return (
        <div key={`${keyPrefix}-${thread.id}`} className="px-1 py-0.5">
          <input
            ref={renameInputRef}
            type="text"
            aria-label="重命名会话"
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

    return (
      <Collapse key={`${keyPrefix}-${thread.id}`} open={!isLeaving} allowOverflowWhenOpen>
        <div
          data-flip-id={flipId}
          data-row-hover-host="true"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData('text/ggterm-thread-id', thread.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragEnd={() => setDragOverProjectId(null)}
          onContextMenu={(e) => {
            e.preventDefault()
            setProjectMenuKey(null)
            setContextMenu({ thread, x: e.clientX, y: e.clientY })
          }}
          className={`group relative flex min-w-0 cursor-grab items-center rounded-lg transition-colors active:cursor-grabbing ${
            isActive
              ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
              : isContextTarget
                ? 'bg-[var(--bg-hover)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelectThread(thread.id)}
            aria-current={isActive ? 'page' : undefined}
            title={thread.title}
            className={`flex w-full min-w-0 items-center py-1.5 pl-2 text-left text-[13.5px] transition-[padding] duration-150 group-hover:pr-16 focus-within:pr-16 ${
              indicator ? 'pr-7' : 'pr-2'
            }`}
          >
            <HoverScrollText
              text={thread.title}
              className={`min-w-0 flex-1 ${
                thread.isUnread ? 'font-semibold text-[var(--ink-primary)]' : ''
              }`}
            />
          </button>

          {indicator && (
            <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center group-hover:hidden">
              {indicator}
            </div>
          )}

          <div
            style={{
              background: `linear-gradient(to left, ${rowBgToken} 62%, color-mix(in srgb, ${rowBgToken} 0%, transparent) 100%)`
            }}
            className="absolute inset-y-0 right-0 hidden items-center gap-0.5 rounded-r-lg pl-6 pr-1 focus-within:flex group-hover:flex"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                const rowEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-flip-id]')
                triggerThreadPinFlip(thread, rowEl)
              }}
              aria-label={thread.isPinned ? `取消置顶 ${thread.title}` : `置顶 ${thread.title}`}
              title={thread.isPinned ? '取消置顶' : '置顶'}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-primary)] ${
                thread.isPinned ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-secondary)]'
              }`}
            >
              {thread.isPinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                const rowEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-flip-id]')
                triggerThreadArchive(thread, rowEl)
              }}
              aria-label={thread.isArchived ? `取消归档 ${thread.title}` : `归档 ${thread.title}`}
              title={thread.isArchived ? '取消归档' : '归档'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-primary)]"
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
    const isMenuOpen = projectMenuKey === project.id
    const hasPendingApproval = pendingApprovalProjectIds.has(project.id)
    const isRunning = !isExpanded && project.activeSubAgentCount > 0
    const statusIndicator = !isMenuOpen
      ? renderStatusIndicator(hasPendingApproval, isRunning)
      : null

    const isLeaving = leavingIds.has(project.id)
    const isDragOver = dragOverProjectId === project.id

    return (
      <Collapse key={project.id} open={!isLeaving} allowOverflowWhenOpen>
        <div data-flip-id={`project:${project.id}`} className="min-w-0">
          <div
            data-project-menu="true"
            data-row-hover-host="true"
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('text/ggterm-thread-id')) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              if (dragOverProjectId !== project.id) setDragOverProjectId(project.id)
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
              setDragOverProjectId((cur) => (cur === project.id ? null : cur))
            }}
            onDrop={(e) => {
              e.preventDefault()
              setDragOverProjectId(null)
              const threadId = e.dataTransfer.getData('text/ggterm-thread-id')
              if (!threadId) return
              const found = threads.find((t) => t.id === threadId)
              if (!found || found.projectId === project.id) return
              setConfirmMoveThread({ thread: found, project })
            }}
            className={`group relative flex min-w-0 items-center rounded-lg text-[var(--ink-primary)] transition-colors ${
              isDragOver
                ? 'bg-[var(--accent-soft-bg)] ring-1 ring-[var(--accent)]'
                : isMenuOpen
                  ? 'bg-[var(--bg-hover)]'
                  : 'hover:bg-[var(--bg-hover)]'
            }`}
          >
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={() => toggleProjectExpand(project.id)}
            title={
              project.localDirs.length > 0
                ? `${project.name} (${project.localDirs.join(', ')})`
                : project.name
            }
            className={`flex w-full min-w-0 items-center gap-2 py-1.5 pl-2 text-left transition-[padding] duration-150 group-hover:pr-16 focus-within:pr-16 ${
              statusIndicator ? 'pr-7' : 'pr-2'
            }`}
          >
            {isExpanded ? (
              <FolderOpenIcon size={13} className="shrink-0 text-[var(--ink-primary)]" />
            ) : (
              <FolderIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
            )}
            <HoverScrollText
              text={project.name}
              className="min-w-0 flex-1 text-[13.5px]"
            />
          </button>

          {statusIndicator && (
            <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center group-hover:hidden">
              {statusIndicator}
            </div>
          )}

          <div
            style={{
              background:
                'linear-gradient(to left, var(--bg-hover) 62%, color-mix(in srgb, var(--bg-hover) 0%, transparent) 100%)'
            }}
            className={`absolute inset-y-0 right-0 items-center gap-0.5 rounded-r-lg pl-6 pr-1 ${
              isMenuOpen ? 'flex' : 'hidden focus-within:flex group-hover:flex'
            }`}
          >
            <button
              type="button"
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              onClick={() => setProjectMenuKey((cur) => (cur === project.id ? null : project.id))}
              aria-label={`项目 ${project.name} 更多操作`}
              title="更多"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-primary)]"
            >
              <MoreHorizontalIcon size={14} />
            </button>
            <button
              type="button"
              onClick={() => {
                setProjectMenuKey(null)
                setExpandedProjectIds((prev) => ({ ...prev, [project.id]: true }))
                onNewProjectThread(project.id)
              }}
              aria-label={`在项目 ${project.name} 中新建对话`}
              title="新建项目对话"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-primary)]"
            >
              <ComposeIcon size={13} />
            </button>
          </div>

          {isMenuOpen && (
            <div
              role="menu"
              aria-label={`${project.name} 项目操作`}
              className="absolute right-1 top-8 z-30 w-32 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProjectMenuKey(null)
                  onEditProject(project.id)
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <EditPencilIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>编辑</span>
              </button>
              {!project.isArchived && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProjectMenuKey(null)
                    triggerProjectPinFlip(project)
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  {project.isPinned ? (
                    <PinOffIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                  ) : (
                    <PinIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                  )}
                  <span>{project.isPinned ? '取消置顶' : '置顶'}</span>
                </button>
              )}
              <div className="my-1 border-t border-[var(--border-hairline)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProjectMenuKey(null)
                  if (project.isArchived) {
                    triggerProjectArchive(project, false)
                  } else {
                    setConfirmArchiveProject(project)
                  }
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                {project.isArchived ? (
                  <ArchiveRestoreIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                ) : (
                  <ArchiveIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                )}
                <span>{project.isArchived ? '取消归档' : '归档'}</span>
              </button>
            </div>
          )}
        </div>

        <Collapse open={isExpanded} allowOverflowWhenOpen>
          <div className="ml-[14px] mt-0.5 space-y-0.5 border-l border-[var(--border-hairline)] pb-1 pl-2.5">
            {isComposingDraft && (
              <div className="flex items-center rounded-lg bg-[var(--bg-active)] px-2 py-1.5 text-[13.5px] font-medium text-[var(--ink-primary)]">
                <span className="truncate">新对话</span>
              </div>
            )}
            {projectThreads.length === 0 && !isComposingDraft ? (
              (() => {
                const activeInProject = activeThreads.filter((t) => t.projectId === project.id)
                const allPinned =
                  activeInProject.length > 0 && activeInProject.every((t) => t.isPinned)
                return (
                  <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">
                    {allPinned ? '会话均已置顶' : '暂无会话'}
                  </p>
                )
              })()
            ) : (
              projectThreads.map((thread) => renderThreadRow(thread, `proj-${project.id}`))
            )}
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

  return (
    <aside
      aria-label="主导航侧边栏"
      className="flex h-full w-full flex-col border-r border-[var(--border-panel)] bg-[var(--bg-sidebar)] select-none"
    >
      <div
        className={`app-drag-region flex h-11 shrink-0 items-center justify-between px-2.5 ${
          isElectronDarwin ? 'pl-[74px]' : ''
        }`}
      >
        <button
          type="button"
          onClick={onCollapse}
          aria-label="收起侧边栏"
          title="收起侧边栏 (⌘B)"
          className="app-no-drag inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <SidebarToggleIcon size={15} />
        </button>

        <div className="app-no-drag flex items-center gap-0.5">
          <button
            type="button"
            onClick={onGoBack}
            disabled={!canGoBack}
            aria-label="后退"
            title="后退"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronLeftIcon size={14} />
          </button>
          <button
            type="button"
            onClick={onGoForward}
            disabled={!canGoForward}
            aria-label="前进"
            title="前进"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronRightIcon size={14} />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between px-3 pb-1.5">
        <span className="px-1 text-[15.5px] font-semibold tracking-tight text-[var(--ink-primary)]">
          GGTerm
        </span>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setOnlyActive((prev) => !prev)}
            aria-pressed={onlyActive}
            aria-label="仅看活跃项目和对话"
            title={onlyActive ? '显示全部' : '仅看活跃'}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              onlyActive
                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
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
            aria-label="搜索项目和对话"
            title="搜索"
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              searchOpen
                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <SearchIcon size={13} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="px-2.5 pb-1.5">
          <label htmlFor="sidebar-search" className="sr-only">
            搜索项目或对话
          </label>
          <input
            id="sidebar-search"
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索"
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
          />
        </div>
      )}

      <nav aria-label="主要功能" className="shrink-0 space-y-0.5 border-b border-[var(--border-panel)] px-2 pb-2">
        {PRIMARY_NAV.map(({ key, label, Icon }) => {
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
                  ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                  : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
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
        className="flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2 pt-2"
      >
        {hasPinnedItems && (
          <section data-flip-id="sec:pinned" aria-label="置顶" className="mb-2.5">
            <button
              type="button"
              onClick={() => setPinnedOpen((prev) => !prev)}
              aria-expanded={pinnedExpanded}
              className="flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
            >
              <span className="inline-flex items-center gap-1">
                <span>置顶</span>
                <ChevronRightIcon
                  size={11}
                  className={`transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    pinnedExpanded ? 'rotate-90' : ''
                  }`}
                />
              </span>
              {!pinnedExpanded && pinnedHasPending && (
                <span
                  aria-label="有待确认步骤"
                  title="有待确认步骤"
                  className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--status-warn-dot)]"
                />
              )}
            </button>

            <Collapse open={pinnedExpanded} allowOverflowWhenOpen>
              <div className="space-y-0.5 pt-0.5">
                {pinnedThreads.map((thread) => renderThreadRow(thread, 'pinned-thread'))}
                {pinnedProjects.map((project) => renderProjectDirectory(project))}
              </div>
            </Collapse>
          </section>
        )}

        <section data-flip-id="sec:projects" aria-label="项目列表">
          <div className="flex h-7 items-center justify-between">
            <button
              type="button"
              onClick={() => setProjectsOpen((prev) => !prev)}
              aria-expanded={projectsExpanded}
              className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
            >
              <span>项目</span>
              <ChevronRightIcon
                size={11}
                className={`transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  projectsExpanded ? 'rotate-90' : ''
                }`}
              />
              {!projectsExpanded &&
                unpinnedProjects.some((p) => pendingApprovalProjectIds.has(p.id)) && (
                  <span
                    aria-label="有待确认步骤"
                    title="有待确认步骤"
                    className="ml-1 h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--status-warn-dot)]"
                  />
                )}
            </button>
            <button
              type="button"
              onClick={onOpenCreateProject}
              aria-label="新建项目"
              title="新建项目"
              className="mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <PlusIcon size={12} />
            </button>
          </div>

          <Collapse open={projectsExpanded} allowOverflowWhenOpen>
            <div className="space-y-0.5 pt-0.5">
              {unpinnedProjects.length === 0 ? (
                <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">
                  {pinnedProjects.length > 0 ? '项目均已置顶' : '暂无项目'}
                </p>
              ) : (
                unpinnedProjects.map((project) => renderProjectDirectory(project))
              )}
            </div>
          </Collapse>
        </section>

        <section data-flip-id="sec:recent" aria-label="最近对话" className="mt-3">
          <button
            type="button"
            onClick={() => setRecentOpen((prev) => !prev)}
            aria-expanded={recentExpanded}
            className="flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
          >
            <span className="inline-flex items-center gap-1">
              <span>最近</span>
              <ChevronRightIcon
                size={11}
                className={`transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  recentExpanded ? 'rotate-90' : ''
                }`}
              />
            </span>
            {!recentExpanded &&
              recentActiveThreads.some((t) => pendingApprovalThreadIds.has(t.id)) && (
                <span
                  aria-label="有待确认步骤"
                  title="有待确认步骤"
                  className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--status-warn-dot)]"
                />
              )}
          </button>

          <Collapse open={recentExpanded} allowOverflowWhenOpen>
            <div className="space-y-0.5 pt-0.5">
              {recentActiveThreads.length === 0 ? (
                <p className="px-2 py-1.5 text-[13px] text-[var(--ink-secondary)]">暂无活跃会话</p>
              ) : (
                recentActiveThreads.map((thread) => renderThreadRow(thread, 'recent'))
              )}
            </div>
          </Collapse>
        </section>

        {(filteredArchivedProjects.length > 0 || filteredArchivedThreads.length > 0) && (
          <section data-flip-id="sec:archived" aria-label="已归档" className="mt-3">
            <button
              type="button"
              onClick={() => setArchivedOpen((prev) => !prev)}
              aria-expanded={archivedExpanded}
              className="flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
            >
              <span className="inline-flex items-center gap-1">
                <span>已归档</span>
                <span className="font-mono text-[11.5px] tabular-nums opacity-75">
                  {filteredArchivedProjects.length + filteredArchivedThreads.length}
                </span>
                <ChevronRightIcon
                  size={11}
                  className={`transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    archivedExpanded ? 'rotate-90' : ''
                  }`}
                />
              </span>
            </button>

            <Collapse open={archivedExpanded} allowOverflowWhenOpen>
              <div className="space-y-0.5 pt-0.5 opacity-80">
                {filteredArchivedProjects.map((project) => renderProjectDirectory(project))}
                {filteredArchivedThreads.map((thread) => renderThreadRow(thread, 'archived'))}
              </div>
            </Collapse>
          </section>
        )}
      </div>

      <div className="flex h-11 shrink-0 items-center justify-between border-t border-[var(--border-panel)] px-2.5">
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-[13.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--btn-solid-bg)] text-[11px] font-semibold text-[var(--btn-solid-ink)]"
          >
            GG
          </span>
          <span className="truncate">本地工作区</span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
            title={theme === 'light' ? '深色模式' : '浅色模式'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            {theme === 'light' ? <MoonIcon size={14} /> : <SunIcon size={14} />}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="设置"
            title="设置"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <SettingsGearIcon size={14} />
          </button>
        </div>
      </div>

      {contextMenu && (
        <Suspense fallback={null}>
          <ThreadContextMenu
            state={contextMenu}
            projects={activeProjects}
            onClose={() => setContextMenu(null)}
            onRename={startInlineRename}
            onTogglePin={(t) => triggerThreadPinFlip(t)}
            onToggleUnread={(t) => onToggleThreadUnread(t.id)}
            onMoveToProject={(t, pid) => triggerThreadMoveProject(t, pid)}
            onFork={(t) => onForkThread(t.id)}
            onCopyTitle={(t) => onCopyThreadTitle(t.id)}
            onCopyTranscript={(t) => onCopyThreadTranscript(t.id)}
            onToggleArchive={(t) => triggerThreadArchive(t)}
            onDelete={(t) => animateCollapseOut(t.id, () => onDeleteThread(t.id))}
          />
        </Suspense>
      )}

      {confirmArchiveProject &&
        createPortal(
          (() => {
            const activeCount = activeThreads.filter(
              (t) => t.projectId === confirmArchiveProject.id
            ).length
            return (
              <div
                className="fixed inset-0 z-[80] flex items-center justify-center bg-black/25 p-4"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) setConfirmArchiveProject(null)
                }}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="archive-project-title"
                  className="w-full max-w-[380px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
                  style={{ boxShadow: 'var(--shadow-popover)' }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <h2
                      id="archive-project-title"
                      className="text-[18.5px] font-semibold leading-snug text-[var(--ink-primary)]"
                    >
                      {activeCount > 0 ? `归档 ${activeCount} 个聊天？` : '归档项目？'}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setConfirmArchiveProject(null)}
                      aria-label="关闭"
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <CloseIcon size={14} />
                    </button>
                  </div>

                  <p className="mt-2 text-[14.5px] leading-relaxed text-[var(--ink-secondary)]">
                    {activeCount > 0
                      ? `这会将 ${confirmArchiveProject.name} 中的聊天归档。之后你可以在已归档中找到它们`
                      : `这会将 ${confirmArchiveProject.name} 归档。之后你可以在已归档中找到它`}
                  </p>

                  <div className="mt-5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmArchiveProject(null)}
                      className="h-9 rounded-xl bg-[var(--bg-subtle)] px-4 text-[14px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const targetProject = confirmArchiveProject
                        setConfirmArchiveProject(null)
                        triggerProjectArchive(targetProject, true)
                      }}
                      className="h-9 rounded-xl bg-[var(--status-err-bg)] px-4 text-[14px] font-medium text-[var(--status-err-ink)] transition-opacity hover:opacity-90"
                    >
                      {activeCount > 0 ? '全部归档' : '归档'}
                    </button>
                  </div>
                </div>
              </div>
            )
          })(),
          document.body
        )}
      {confirmMoveThread &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center bg-black/25 p-4"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setConfirmMoveThread(null)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="move-thread-title"
              className="w-full max-w-[380px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <h2
                  id="move-thread-title"
                  className="text-[18.5px] font-semibold leading-snug text-[var(--ink-primary)]"
                >
                  移动会话？
                </h2>
                <button
                  type="button"
                  onClick={() => setConfirmMoveThread(null)}
                  aria-label="关闭"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <CloseIcon size={14} />
                </button>
              </div>
              <p className="mt-2 text-[14.5px] leading-relaxed text-[var(--ink-secondary)]">
                确定将会话「{confirmMoveThread.thread.title}」移至项目「{confirmMoveThread.project.name}」？
              </p>
              <div className="mt-5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmMoveThread(null)}
                  className="h-9 rounded-xl bg-[var(--bg-subtle)] px-4 text-[14px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = confirmMoveThread
                    setConfirmMoveThread(null)
                    setProjectsOpen(true)
                    setExpandedProjectIds((prev) => ({ ...prev, [target.project.id]: true }))
                    triggerThreadMoveProject(target.thread, target.project.id)
                  }}
                  className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                >
                  移动
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </aside>
  )
}
