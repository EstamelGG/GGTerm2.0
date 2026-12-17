import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CreateFolderInput, CreateHostInput, CreateProjectInput } from '@shared/ipc'
import { applyStreamDelta } from '@shared/streaming'
import { mergeModelPresets } from '@shared/model-discovery'
import { getReasoningEffortLabel, normalizeReasoningEffort } from '@shared/reasoning-effort'
import type {
  AppSettings,
  ApprovalPolicy,
  AuditLogEntry,
  ChatMessage,
  HostFolder,
  HostMetricSnapshot,
  HostRecord,
  ModelPreset,
  ProjectRecord,
  SubAgentRun,
  ThemeMode,
  ThreadRecord,
  ViewLoadState
} from '@shared/types'
import { CenterStage } from './components/CenterStage'
import { LeftSidebar } from './components/LeftSidebar'
import { LocalFileActionsProvider } from './components/LocalFileActions'
import { RightDrawer } from './components/RightDrawer'
import { SecondaryViews } from './components/SecondaryViews'
import { SettingsPage } from './components/SettingsPage'
import { TitleBar } from './components/TitleBar'
import { TooltipLayer } from './components/TooltipLayer'
import { getReadableInk, normalizeHexColor } from './utils/color'

const HostEditorModal = lazy(() =>
  import('./components/HostEditorModal').then((m) => ({ default: m.HostEditorModal }))
)
const HostPickerModal = lazy(() =>
  import('./components/HostPickerModal').then((m) => ({ default: m.HostPickerModal }))
)
const ProjectSettingsModal = lazy(() =>
  import('./components/ProjectSettingsModal').then((m) => ({ default: m.ProjectSettingsModal }))
)
import { useDrawerTabs } from './hooks/useDrawerTabs'
import { useNavigationHistory } from './hooks/useNavigationHistory'
import { getBridge } from './state/bridge'

const INITIAL_SETTINGS: AppSettings = {
  theme: 'light',
  themePreset: 'default',
  accentColor: 'blue',
  customAccentColor: '#2563eb',
  customBackground: null,
  customForeground: null,
  fontFamily: 'system',
  fontSize: 'standard',
  reduceMotion: false,
  defaultApprovalPolicy: 'readonly-auto',
  selectedModelId: 'deepseek-v4-pro',
  contextWindow: 128000,
  contextWindowSource: 'preset',
  reasoningEffort: 'default',
  apiBaseURL: 'https://api.deepseek.com/v1',
  apiKeyConfigured: false,
  discoveredModels: [],
  sendShortcut: 'enter',
  spellCheck: true,
  showContextUsage: true,
  autoArchiveInactiveDays: 0
}

const DRAWER_MIN_WIDTH = 280
const DRAWER_DEFAULT_WIDTH = 340
const DOCKED_CENTER_MIN_WIDTH = 360
const DRAWER_FULLSCREEN_DRAG_OVERSHOOT = 64

export function App() {
  const bridge = useMemo(() => getBridge(), [])
  const isElectronDarwin = bridge.getPlatform() === 'darwin'

  const [loadState, setLoadState] = useState<ViewLoadState>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)

  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [hosts, setHosts] = useState<HostRecord[]>([])
  const [folders, setFolders] = useState<HostFolder[]>([])
  const [threads, setThreads] = useState<ThreadRecord[]>([])
  const [messagesByThread, setMessagesByThread] = useState<Record<string, ChatMessage[]>>({})
  const [subAgents, setSubAgents] = useState<SubAgentRun[]>([])
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([])
  const [metricsByHost, setMetricsByHost] = useState<Record<string, HostMetricSnapshot>>({})
  const [baseModels, setBaseModels] = useState<ModelPreset[]>([])
  const [settings, setSettings] = useState<AppSettings>(INITIAL_SETTINGS)
  const [systemDark, setSystemDark] = useState(() =>
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  )

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const effectiveTheme: 'light' | 'dark' =
    settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings.theme

  const {
    currentEntry,
    canGoBack,
    canGoForward,
    historyIndex,
    navigate,
    stepTo
  } = useNavigationHistory()

  const activeNav = currentEntry.nav
  const activeProjectId = currentEntry.projectId
  const activeThreadId = currentEntry.threadId
  const sessionKey = activeThreadId ?? (activeProjectId ? `draft:${activeProjectId}` : 'draft:temp')

  const [selectedLocalDirs, setSelectedLocalDirs] = useState<string[]>([])
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([])
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>('readonly-auto')
  const [selectedModelId, setSelectedModelId] = useState<string>('deepseek-v4-pro')
  const [composerDraft, setComposerDraft] = useState('')
  const [composerFocusSignal, setComposerFocusSignal] = useState(0)
  const [isSending, setIsSending] = useState(false)
  const modelPresets = useMemo(
    () => mergeModelPresets(baseModels, settings.discoveredModels),
    [baseModels, settings.discoveredModels]
  )
  const models = useMemo(
    () =>
      modelPresets.map((model) => {
        if (model.id !== settings.selectedModelId) return model
        const effort = normalizeReasoningEffort(settings.reasoningEffort)
        const effortLabel =
          effort === 'default' ? model.effortLabel : getReasoningEffortLabel(effort)
        return {
          ...model,
          ...(settings.contextWindow > 0
            ? {
                contextWindow: settings.contextWindow,
                contextWindowSource: settings.contextWindowSource ?? model.contextWindowSource
              }
            : {}),
          ...(effortLabel ? { effortLabel } : {})
        }
      }),
    [
      modelPresets,
      settings.selectedModelId,
      settings.contextWindow,
      settings.contextWindowSource,
      settings.reasoningEffort
    ]
  )

  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 460)
  const [activityView, setActivityView] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem('ggterm2.sidebarWidth.v2'))
    return saved >= 200 && saved <= 480 ? saved : 256
  })
  const [isResizingSidebar, setIsResizingSidebar] = useState(false)
  const [drawerWidth, setDrawerWidth] = useState(DRAWER_DEFAULT_WIDTH)
  const [isResizingDrawer, setIsResizingDrawer] = useState(false)
  const [selectedAssetHostId, setSelectedAssetHostId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [hostPickerOpen, setHostPickerOpen] = useState(false)
  const [hostPickerMode, setHostPickerMode] = useState<'session' | 'project'>('session')
  const [hostPickerSeedIds, setHostPickerSeedIds] = useState<string[]>([])
  const [projectModalOpen, setProjectModalOpen] = useState(false)
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null)
  const [projectModalSeed, setProjectModalSeed] = useState<{
    localDirs: string[]
    hostIds: string[]
  }>({ localDirs: [], hostIds: [] })
  const [pendingProjectHostIds, setPendingProjectHostIds] = useState<string[] | null>(null)
  const [hostEditorOpen, setHostEditorOpen] = useState(false)
  const [editingHostId, setEditingHostId] = useState<string | null>(null)
  const [newlyCreatedHostId, setNewlyCreatedHostId] = useState<string | null>(null)
  const [autoOpenAddHost, setAutoOpenAddHost] = useState(false)

  const resizingRef = useRef(false)
  const dragFullscreenRef = useRef(false)
  const resizingSidebarRef = useRef(false)
  const sidebarWidthRef = useRef(sidebarWidth)
  sidebarWidthRef.current = sidebarWidth
  const sidebarOpenRef = useRef(sidebarOpen)
  sidebarOpenRef.current = sidebarOpen
  const activityViewRef = useRef(activityView)
  activityViewRef.current = activityView

  const handleBeforeOpenDrawer = useCallback(() => {
    if (window.innerWidth < 760) setSidebarOpen(false)
  }, [])

  const {
    drawerOpen,
    setDrawerOpen,
    drawerFullscreen,
    setDrawerFullscreen,
    tabs: activeDrawerTabs,
    activeTabId: activeDrawerTabId,
    openTabInStack,
    openDrawerTab,
    selectTab: handleSelectDrawerTab,
    addNewTab: handleAddNewTab,
    closeTab: handleCloseTab,
    closeOtherTabs: handleCloseOtherDrawerTabs,
    closeTabsToRight: handleCloseDrawerTabsToRight,
    closeAllTabs: handleCloseAllDrawerTabs,
    updateTabUrl: handleUpdateTabUrl
  } = useDrawerTabs({
    activeNav,
    sessionKey,
    onBeforeOpenDrawer: handleBeforeOpenDrawer
  })
  const drawerFullscreenRef = useRef(drawerFullscreen)
  drawerFullscreenRef.current = drawerFullscreen

  const loadWorkspace = useCallback(async () => {
    setLoadState('loading')
    setLoadError(null)
    try {
      const data = await bridge.bootstrap()
      setProjects(data.projects)
      setHosts(data.hosts)
      setSelectedAssetHostId((prev) => prev ?? data.hosts[0]?.id ?? null)
      setFolders(data.folders)
      setThreads(data.threads)
      setMessagesByThread(data.messagesByThread)
      setSubAgents(data.subAgents)
      setAuditLogs(data.auditLogs)
      setMetricsByHost(data.metricsByHost)
      setBaseModels(data.models)
      setSettings(data.settings)
      setApprovalPolicy(data.settings.defaultApprovalPolicy)
      setSelectedModelId(data.settings.selectedModelId)
      setLoadState('ready')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '初始化工作区失败')
      setLoadState('error')
    }
  }, [bridge])

  useEffect(() => {
    void loadWorkspace()
  }, [loadWorkspace])

  useEffect(() => {
    const root = document.documentElement
    const customBackground = settings.customBackground
      ? normalizeHexColor(settings.customBackground)
      : null
    const customForeground = settings.customForeground
      ? normalizeHexColor(settings.customForeground)
      : null
    const effectiveCustomInk =
      customForeground ?? (customBackground ? getReadableInk(customBackground) : null)
    const customAccent =
      settings.accentColor === 'custom'
        ? normalizeHexColor(settings.customAccentColor) ?? '#2563eb'
        : null

    root.dataset.theme = effectiveTheme
    root.dataset.themePreset = settings.themePreset
    root.dataset.accent = settings.accentColor
    root.dataset.fontSize = settings.fontSize
    root.dataset.fontFamily = settings.fontFamily
    root.dataset.reduceMotion = String(settings.reduceMotion)
    root.dataset.customBg = String(Boolean(customBackground))
    root.dataset.customInk = String(Boolean(effectiveCustomInk))

    if (customBackground) {
      root.style.setProperty('--custom-bg', customBackground)
    } else {
      root.style.removeProperty('--custom-bg')
    }
    if (effectiveCustomInk) {
      root.style.setProperty('--custom-ink', effectiveCustomInk)
    } else {
      root.style.removeProperty('--custom-ink')
    }
    if (customAccent) {
      root.style.setProperty('--custom-accent', customAccent)
      root.style.setProperty('--custom-accent-ink', getReadableInk(customAccent))
    } else {
      root.style.removeProperty('--custom-accent')
      root.style.removeProperty('--custom-accent-ink')
    }
    bridge.setNativeTheme?.(settings.theme)
  }, [
    effectiveTheme,
    settings.theme,
    settings.themePreset,
    settings.accentColor,
    settings.customAccentColor,
    settings.customBackground,
    settings.customForeground,
    settings.fontFamily,
    settings.fontSize,
    settings.reduceMotion,
    bridge
  ])

  useEffect(() => {
    const offDelta = bridge.onStreamDelta((chunk) => {
      setMessagesByThread((prev) => {
        const list = prev[chunk.threadId]
        if (!list) return prev
        const nextList = applyStreamDelta(list, chunk)
        if (nextList === list) return prev
        return { ...prev, [chunk.threadId]: nextList }
      })
    })
    const offSub = bridge.onSubAgentUpdate((run) => {
      setSubAgents((prev) => prev.map((item) => (item.id === run.id ? run : item)))
    })
    return () => {
      offDelta()
      offSub()
    }
  }, [bridge])

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth
      setViewportWidth(w)
      if (w < 920) {
        setDrawerOpen(false)
        setDrawerFullscreen(false)
      }
      if (w < 460) {
        setSidebarOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setSidebarOpen((open) => {
          const next = !open
          if (next && !drawerFullscreenRef.current && window.innerWidth < 880) {
            setDrawerOpen(false)
          }
          return next
        })
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.altKey &&
        (e.code === 'KeyU' || e.key.toLowerCase() === 'u')
      ) {
        e.preventDefault()
        const next = !activityViewRef.current
        setActivityView(next)
        if (next) setSidebarOpen(true)
      }
    }
    const onMouseMove = (e: MouseEvent) => {
      if (resizingSidebarRef.current) {
        const maxSidebar = Math.min(480, Math.max(260, window.innerWidth * 0.5))
        const next = Math.min(maxSidebar, Math.max(200, e.clientX))
        sidebarWidthRef.current = next
        setSidebarWidth(next)
        return
      }
      if (!resizingRef.current) return
      const viewport = window.innerWidth
      const visibleSidebarWidth = sidebarOpenRef.current
        ? Math.min(sidebarWidthRef.current, Math.max(200, Math.floor(viewport * 0.55)))
        : 0
      const maxDockedWidth = Math.max(
        DRAWER_MIN_WIDTH,
        Math.floor(viewport - visibleSidebarWidth - DOCKED_CENTER_MIN_WIDTH)
      )
      const requestedWidth = viewport - e.clientX
      if (dragFullscreenRef.current) {
        if (requestedWidth <= maxDockedWidth) {
          dragFullscreenRef.current = false
          setDrawerFullscreen(false)
          setDrawerWidth(Math.min(maxDockedWidth, Math.max(DRAWER_MIN_WIDTH, requestedWidth)))
        }
        return
      }
      if (requestedWidth >= maxDockedWidth + DRAWER_FULLSCREEN_DRAG_OVERSHOOT) {
        dragFullscreenRef.current = true
        setDrawerWidth(maxDockedWidth)
        setDrawerFullscreen(true)
        return
      }
      setDrawerWidth(Math.min(maxDockedWidth, Math.max(DRAWER_MIN_WIDTH, requestedWidth)))
    }
    const onMouseUp = () => {
      if (resizingSidebarRef.current) {
        resizingSidebarRef.current = false
        setIsResizingSidebar(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        try {
          window.localStorage.setItem(
            'ggterm2.sidebarWidth.v2',
            String(Math.round(sidebarWidthRef.current))
          )
        } catch {
          // ignore storage errors
        }
      }
      if (resizingRef.current) {
        resizingRef.current = false
        dragFullscreenRef.current = false
        setIsResizingDrawer(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }

    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('blur', onMouseUp)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('blur', onMouseUp)
    }
  }, [])

  const { pendingApprovalThreadIds, pendingApprovalProjectIds } = useMemo(() => {
    const threadIds = new Set<string>()
    for (const [threadId, msgs] of Object.entries(messagesByThread)) {
      for (const msg of msgs) {
        if (
          msg.parts.some(
            (part) => part.type === 'approval-request' && part.status === 'pending'
          )
        ) {
          threadIds.add(threadId)
          break
        }
      }
    }
    for (const entry of auditLogs) {
      if (entry.status === 'pending' && entry.threadId) {
        threadIds.add(entry.threadId)
      }
    }
    const projectIds = new Set<string>()
    for (const t of threads) {
      if (t.projectId && threadIds.has(t.id)) {
        projectIds.add(t.projectId)
      }
    }
    return { pendingApprovalThreadIds: threadIds, pendingApprovalProjectIds: projectIds }
  }, [messagesByThread, auditLogs, threads])

  const openLeftDocked = () => {
    if (!drawerFullscreen && window.innerWidth < 880) setDrawerOpen(false)
    setSidebarOpen(true)
  }

  const openRightDocked = () => {
    if (window.innerWidth < 880) setSidebarOpen(false)
    setDrawerOpen(true)
  }

  const handleChangeTheme = async (theme: ThemeMode) => {
    const updated = await bridge.updateSettings({ theme })
    setSettings(updated)
  }

  const handleToggleTheme = async () => {
    await handleChangeTheme(effectiveTheme === 'light' ? 'dark' : 'light')
  }

  const handleSaveSettings = async (patch: Partial<AppSettings> & { apiKey?: string }) => {
    const updated = await bridge.updateSettings(patch)
    setSettings(updated)
    setApprovalPolicy(updated.defaultApprovalPolicy)
    setSelectedModelId(updated.selectedModelId)

    if (updated.autoArchiveInactiveDays > 0) {
      const cutoff = Date.now() - updated.autoArchiveInactiveDays * 86_400_000
      const staleThreads = threads.filter(
        (thread) => !thread.isArchived && !thread.isPinned && thread.updatedAt < cutoff
      )
      if (staleThreads.length > 0) {
        const staleIds = new Set(staleThreads.map((thread) => thread.id))
        setThreads((prev) =>
          prev.map((thread) =>
            staleIds.has(thread.id) ? { ...thread, isArchived: true, isPinned: false } : thread
          )
        )
        if (activeThreadId && staleIds.has(activeThreadId)) {
          setSelectedLocalDirs([])
          setSelectedHostIds([])
          navigate({ nav: 'chat', projectId: null, threadId: null })
        }
        for (const thread of staleThreads) {
          void bridge.updateThread(thread.id, { isArchived: true, isPinned: false })
        }
      }
    }
  }

  const handleCreateProject = async (input: CreateProjectInput) => {
    const created = await bridge.createProject(input)
    setProjects((prev) => [created, ...prev])
    setSelectedLocalDirs(created.localDirs)
    setSelectedHostIds(created.hostIds)
    navigate({ nav: 'chat', projectId: created.id, threadId: null })
  }

  const handleOpenSaveAsProject = () => {
    setEditingProjectId(null)
    setProjectModalSeed({
      localDirs: [...selectedLocalDirs],
      hostIds: [...selectedHostIds]
    })
    setProjectModalOpen(true)
  }

  const handleToggleProjectPin = async (projectId: string) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === projectId ? { ...p, isPinned: !p.isPinned } : p))
    )
    const updated = await bridge.toggleProjectPin(projectId)
    if (updated) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, ...updated } : p)))
    }
  }

  const handleSetProjectArchived = async (projectId: string, archived: boolean) => {
    const affectedThreadIds = archived
      ? threads.filter((t) => t.projectId === projectId && !t.isArchived).map((t) => t.id)
      : []
    setProjects((prev) =>
      prev.map((p) =>
        p.id === projectId
          ? { ...p, isArchived: archived, ...(archived ? { isPinned: false } : {}) }
          : p
      )
    )
    if (archived) {
      setThreads((prev) =>
        prev.map((t) =>
          t.projectId === projectId ? { ...t, isArchived: true, isPinned: false } : t
        )
      )
      if (
        activeProjectId === projectId ||
        (activeThreadId && affectedThreadIds.includes(activeThreadId))
      ) {
        handleStartTempChat()
      }
    }
    const res = await bridge.setProjectArchived(projectId, archived)
    if (res.project) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, ...res.project! } : p)))
    }
  }

  const handleDeleteProject = async (projectId: string) => {
    await bridge.deleteProject(projectId)
    setProjects((prev) => prev.filter((p) => p.id !== projectId))
    setThreads((prev) =>
      prev.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t))
    )
    if (activeProjectId === projectId) {
      navigate({ nav: 'chat', projectId: null, threadId: activeThreadId })
    }
  }

  const openSessionHostPicker = () => {
    setHostPickerMode('session')
    setHostPickerSeedIds(selectedHostIds)
    setHostPickerOpen(true)
  }

  const openProjectHostPicker = (currentIds: string[]) => {
    setHostPickerMode('project')
    setHostPickerSeedIds(currentIds)
    setHostPickerOpen(true)
  }

  const handleSaveProjectSettings = async (
    projectId: string,
    patch: {
      name: string
      localDirs: string[]
      hostIds: string[]
      hostAccountScope?: Record<string, string[]>
    }
  ) => {
    const updated = await bridge.updateProject(projectId, patch)
    if (!updated) return
    setProjects((prev) => prev.map((p) => (p.id === projectId ? updated : p)))
    setThreads((prev) =>
      prev.map((t) =>
        t.projectId === projectId
          ? {
              ...t,
              localDirs: updated.localDirs,
              hostIds: updated.hostIds,
              hostAccountScope: updated.hostAccountScope
            }
          : t
      )
    )
    if (activeProjectId === projectId) {
      setSelectedLocalDirs(updated.localDirs)
      setSelectedHostIds(updated.hostIds)
    }
    if (updated.hostIds.length > 0) {
      void touchHosts(updated.hostIds)
    }
  }

  const syncContextToActiveSession = useCallback(
    async (nextDirs: string[], nextHosts: string[]) => {
      if (activeThreadId) {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === activeThreadId ? { ...t, localDirs: nextDirs, hostIds: nextHosts } : t
          )
        )
        return
      }
      if (!activeProjectId) return
      const updated = await bridge.updateProject(activeProjectId, {
        localDirs: nextDirs,
        hostIds: nextHosts
      })
      if (updated) {
        setProjects((prev) => prev.map((p) => (p.id === activeProjectId ? updated : p)))
      }
    },
    [activeThreadId, activeProjectId, bridge]
  )

  const handleNewProjectThread = (projectId: string) => {
    const project = projects.find((p) => p.id === projectId)
    if (!project) return
    setSelectedLocalDirs(project.localDirs)
    setSelectedHostIds(project.hostIds)
    navigate({ nav: 'chat', projectId, threadId: null })
    setComposerFocusSignal((value) => value + 1)
  }

  const handleStartTempChat = () => {
    setSelectedLocalDirs([])
    setSelectedHostIds([])
    navigate({ nav: 'chat', projectId: null, threadId: null })
    setComposerFocusSignal((value) => value + 1)
  }

  const handleAddLocalDir = (dirPath: string) => {
    if (selectedLocalDirs.includes(dirPath)) return
    const nextDirs = [...selectedLocalDirs, dirPath]
    setSelectedLocalDirs(nextDirs)
    void syncContextToActiveSession(nextDirs, selectedHostIds)
  }

  const handleRemoveLocalDir = (dirPath: string) => {
    const nextDirs = selectedLocalDirs.filter((d) => d !== dirPath)
    setSelectedLocalDirs(nextDirs)
    void syncContextToActiveSession(nextDirs, selectedHostIds)
  }

  const handleCreateHost = async (input: CreateHostInput) => {
    const created = await bridge.createHost(input)
    setHosts((prev) => [created, ...prev])
    setSelectedAssetHostId(created.id)
    if (hostPickerOpen) {
      setNewlyCreatedHostId(created.id)
    }
  }

  const handleUpdateHost = async (hostId: string, patch: Partial<CreateHostInput>) => {
    const updated = await bridge.updateHost(hostId, patch)
    if (!updated) return
    setHosts((prev) => prev.map((h) => (h.id === hostId ? updated : h)))
  }

  const handleSaveHostEditor = async (hostId: string | null, input: CreateHostInput) => {
    if (hostId) {
      await handleUpdateHost(hostId, input)
    } else {
      await handleCreateHost(input)
    }
  }

  const handleOpenCreateHost = useCallback(() => {
    setEditingHostId(null)
    setHostEditorOpen(true)
    setAutoOpenAddHost(false)
  }, [])

  const handleOpenEditHost = useCallback((host: HostRecord) => {
    setEditingHostId(host.id)
    setHostEditorOpen(true)
  }, [])

  const handleDeleteHost = async (hostId: string) => {
    await bridge.deleteHost(hostId)
    setHosts((prev) => {
      const next = prev.filter((h) => h.id !== hostId)
      if (selectedAssetHostId === hostId) {
        setSelectedAssetHostId(next[0]?.id ?? null)
      }
      return next
    })
    setSelectedHostIds((prev) => prev.filter((id) => id !== hostId))
  }

  const handleToggleHostPin = async (hostId: string) => {
    const updated = await bridge.toggleHostPin(hostId)
    if (!updated) return
    setHosts((prev) => prev.map((h) => (h.id === hostId ? updated : h)))
  }

  const handleCreateFolder = async (input: CreateFolderInput) => {
    const created = await bridge.createFolder(input)
    setFolders((prev) => [...prev, created])
    return created
  }

  const handleDeleteFolder = async (folderId: string) => {
    await bridge.deleteFolder(folderId)
    const removed = new Set<string>([folderId])
    let added = true
    while (added) {
      added = false
      for (const f of folders) {
        if (f.parentId && removed.has(f.parentId) && !removed.has(f.id)) {
          removed.add(f.id)
          added = true
        }
      }
    }
    setFolders((prev) => prev.filter((f) => !removed.has(f.id)))
    setHosts((prev) =>
      prev.map((h) => (h.folderId && removed.has(h.folderId) ? { ...h, folderId: null } : h))
    )
  }

  const touchHosts = useCallback(
    async (hostIds: string[]) => {
      const updatedMap = new Map<string, HostRecord>()
      for (const id of hostIds) {
        const res = await bridge.touchHost(id)
        if (res) updatedMap.set(id, res)
      }
      if (updatedMap.size > 0) {
        setHosts((prev) => prev.map((h) => updatedMap.get(h.id) ?? h))
      }
    },
    [bridge]
  )

  const handleConfirmHostPicker = (nextHostIds: string[]) => {
    if (hostPickerMode === 'project') {
      setPendingProjectHostIds(nextHostIds)
      setHostPickerOpen(false)
      return
    }
    setSelectedHostIds(nextHostIds)
    void syncContextToActiveSession(selectedLocalDirs, nextHostIds)
    if (nextHostIds.length > 0) {
      void touchHosts(nextHostIds)
    }
    setHostPickerOpen(false)
  }

  const handleOpenHostMetricsView = (hostId: string) => {
    openTabInStack('session', 'metrics', { hostId })
  }

  const handleSelectAssetHost = (hostId: string) => {
    setSelectedAssetHostId(hostId)
    openTabInStack('asset', 'metrics', { hostId }, { revealDrawer: false })
  }

  const handleConnectAssetHost = (host: HostRecord) => {
    setSelectedAssetHostId(host.id)
    void touchHosts([host.id])
    openTabInStack('asset', 'remote-shell', { hostId: host.id, title: host.alias })
  }

  const handleAddLocalDirFromDrawer = async () => {
    const picked = await bridge.pickLocalDirectory()
    if (picked) {
      handleAddLocalDir(picked)
    }
  }

  const handleShellCommandExecuted = (payload: {
    mode: 'remote' | 'local'
    host?: HostRecord
    cwd?: string
    command: string
    output: string
  }) => {
    const nowTime = new Date().toTimeString().slice(0, 5)
    const entry: AuditLogEntry = {
      id: `audit-shell-${Date.now()}`,
      threadId: activeNav === 'chat' ? activeThreadId : null,
      hostId: payload.mode === 'remote' ? (payload.host?.id ?? 'local') : 'local',
      hostAlias:
        payload.mode === 'remote' ? (payload.host?.alias ?? 'remote') : (payload.cwd ?? 'local'),
      timestamp: nowTime,
      command: payload.command,
      summary: payload.command,
      category: 'readonly',
      status: 'completed',
      durationMs: 24,
      outputPreview: payload.output
    }
    setAuditLogs((prev) => [entry, ...prev])
  }

  const handleSelectThread = (threadId: string) => {
    const target = threads.find((t) => t.id === threadId)
    if (target) {
      setSelectedLocalDirs(target.localDirs)
      setSelectedHostIds(target.hostIds)
      if (target.isUnread) {
        setThreads((prev) =>
          prev.map((t) => (t.id === threadId ? { ...t, isUnread: false } : t))
        )
        void bridge.updateThread(threadId, { isUnread: false })
      }
      navigate({ nav: 'chat', projectId: target.projectId, threadId })
    }
  }

  const handleRenameThread = async (threadId: string, title: string) => {
    const updated = await bridge.updateThread(threadId, { title })
    if (!updated) return
    setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, ...updated } : t)))
  }

  const handleToggleThreadPin = async (threadId: string) => {
    const existing = threads.find((t) => t.id === threadId)
    if (!existing) return
    const nextPinned = !existing.isPinned
    setThreads((prev) =>
      prev.map((t) => (t.id === threadId ? { ...t, isPinned: nextPinned } : t))
    )
    const updated = await bridge.updateThread(threadId, { isPinned: nextPinned })
    if (updated) {
      setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, ...updated } : t)))
    }
  }

  const handleToggleThreadUnread = async (threadId: string) => {
    const existing = threads.find((t) => t.id === threadId)
    if (!existing) return
    const nextUnread = !existing.isUnread
    setThreads((prev) =>
      prev.map((t) => (t.id === threadId ? { ...t, isUnread: nextUnread } : t))
    )
    const updated = await bridge.updateThread(threadId, { isUnread: nextUnread })
    if (updated) {
      setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, ...updated } : t)))
    }
  }

  const handleMoveThreadToProject = async (threadId: string, projectId: string | null) => {
    setThreads((prev) =>
      prev.map((t) => (t.id === threadId ? { ...t, projectId } : t))
    )
    if (activeThreadId === threadId) {
      navigate({ nav: 'chat', projectId, threadId })
    }
    const updated = await bridge.updateThread(threadId, { projectId })
    if (updated) {
      setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, ...updated } : t)))
    }
  }

  const handleForkThread = async (threadId: string) => {
    const forked = await bridge.forkThread(threadId)
    if (!forked) return
    setThreads((prev) => [forked.thread, ...prev])
    setMessagesByThread((prev) => ({ ...prev, [forked.thread.id]: forked.messages }))
    setSelectedLocalDirs(forked.thread.localDirs)
    setSelectedHostIds(forked.thread.hostIds)
    navigate({ nav: 'chat', projectId: forked.thread.projectId, threadId: forked.thread.id })
  }

  const handleCopyThreadTitle = (threadId: string) => {
    const target = threads.find((t) => t.id === threadId)
    if (target) {
      void navigator.clipboard?.writeText(target.title)
    }
  }

  const handleCopyThreadTranscript = (threadId: string) => {
    const target = threads.find((t) => t.id === threadId)
    const msgs = messagesByThread[threadId] ?? []
    const lines: string[] = []
    if (target) lines.push(`# ${target.title}`, '')
    for (const msg of msgs) {
      const roleLabel = msg.role === 'user' ? '用户' : '助手'
      const body = msg.parts
        .map((p) => {
          if (p.type === 'text') return p.text
          if (p.type === 'approval-request') return `$ ${p.command}`
          if (p.type === 'subagent-summary') return p.label
          return ''
        })
        .filter(Boolean)
        .join('\n')
      if (body) lines.push(`## ${roleLabel}`, body, '')
    }
    void navigator.clipboard?.writeText(lines.join('\n').trim())
  }

  const handleToggleThreadArchive = async (threadId: string) => {
    const existing = threads.find((t) => t.id === threadId)
    if (!existing) return
    const nextArchived = !existing.isArchived
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId
          ? { ...t, isArchived: nextArchived, ...(nextArchived ? { isPinned: false } : {}) }
          : t
      )
    )
    if (nextArchived && activeThreadId === threadId) {
      handleStartTempChat()
    }
    const updated = await bridge.updateThread(threadId, {
      isArchived: nextArchived,
      ...(nextArchived ? { isPinned: false } : {})
    })
    if (updated) {
      setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, ...updated } : t)))
    }
  }

  const handleDeleteThread = async (threadId: string) => {
    await bridge.deleteThread(threadId)
    setThreads((prev) => prev.filter((t) => t.id !== threadId))
    setMessagesByThread((prev) => {
      const next = { ...prev }
      delete next[threadId]
      return next
    })
    if (activeThreadId === threadId) {
      handleStartTempChat()
    }
  }

  const handleSendMessage = async () => {
    const trimmed = composerDraft.trim()
    if (!trimmed || isSending) return
    setIsSending(true)
    setComposerDraft('')

    try {
      if (selectedHostIds.length > 0) {
        void touchHosts(selectedHostIds)
      }
      let threadId = activeThreadId
      if (!threadId) {
        const title = trimmed.slice(0, 26)
        const created = await bridge.createThread({
          projectId: activeProjectId,
          localDirs: selectedLocalDirs,
          hostIds: selectedHostIds,
          title
        })
        setThreads((prev) => [created, ...prev])
        setMessagesByThread((prev) => ({ ...prev, [created.id]: [] }))
        threadId = created.id
        navigate({ nav: 'chat', projectId: activeProjectId, threadId })
      }

      const { userMessage, assistantMessage } = await bridge.sendMessage({
        threadId,
        content: trimmed,
        localDirs: selectedLocalDirs,
        hostIds: selectedHostIds,
        approvalPolicy,
        modelId: selectedModelId
      })

      setMessagesByThread((prev) => ({
        ...prev,
        [threadId!]: [...(prev[threadId!] ?? []), userMessage, assistantMessage]
      }))
    } finally {
      setIsSending(false)
    }
  }

  const handleDecideApproval = async (
    messageId: string,
    toolCallId: string,
    decision: 'approve' | 'reject',
    overrideThreadId?: string
  ) => {
    const targetThreadId = overrideThreadId ?? activeThreadId
    if (!targetThreadId) return
    const result = await bridge.decideApproval({
      threadId: targetThreadId,
      messageId,
      toolCallId,
      decision
    })

    setMessagesByThread((prev) => {
      const list = prev[targetThreadId] ?? []
      const updated = list.map((msg) => {
        if (msg.id !== messageId) return msg
        return {
          ...msg,
          parts: msg.parts.map((part) => {
            if (part.type === 'approval-request' && part.toolCallId === toolCallId) {
              return { ...part, status: result.status, resultSummary: result.summary }
            }
            if (part.type === 'subagent-summary' && decision === 'approve') {
              return {
                ...part,
                runningCount: 0,
                label: '后台 3 个子 Agent 已完成排查与重载验证'
              }
            }
            return part
          })
        }
      })

      const followup: ChatMessage = {
        id: `msg-followup-${Date.now()}`,
        threadId: targetThreadId,
        role: 'assistant',
        createdAt: Date.now(),
        parts: [{ id: `part-followup-${Date.now()}`, type: 'text', text: result.summary }]
      }
      return { ...prev, [targetThreadId]: [...updated, followup] }
    })

    const nowTime = new Date().toTimeString().slice(0, 5)
    setAuditLogs((prev) => {
      let matched = false
      const updated = prev.map((entry) => {
        if (
          entry.status === 'pending' &&
          (entry.toolCallId === toolCallId ||
            (entry.threadId === targetThreadId && entry.category === 'mutation'))
        ) {
          matched = true
          return {
            ...entry,
            timestamp: nowTime,
            summary: decision === 'approve' ? entry.command : `已拒绝: ${entry.command}`,
            status: (decision === 'approve' ? 'completed' : 'rejected') as AuditLogEntry['status'],
            durationMs: decision === 'approve' ? 320 : 0,
            outputPreview: result.summary
          }
        }
        return entry
      })

      if (matched) return updated
      return [
        {
          id: `audit-${Date.now()}`,
          threadId: targetThreadId,
          messageId,
          toolCallId,
          hostId: 'sample-host-api-01',
          hostAlias: 'prod-api-01',
          timestamp: nowTime,
          command: 'systemctl reload api-gateway',
          summary: decision === 'approve' ? 'systemctl reload api-gateway' : '拒绝执行 reload',
          category: 'mutation',
          status: decision === 'approve' ? 'completed' : 'rejected',
          durationMs: decision === 'approve' ? 320 : 0,
          outputPreview: result.summary,
          isSample: true
        },
        ...prev
      ]
    })

    if (decision === 'approve') {
      setSubAgents((prev) =>
        prev.map((run) =>
          run.threadId === targetThreadId
            ? {
                ...run,
                status: 'completed',
                steps: run.steps.map((s) => ({ ...s, status: 'done' }))
              }
            : run
        )
      )
      setProjects((prev) =>
        prev.map((p) => (p.id === activeProjectId ? { ...p, activeSubAgentCount: 0 } : p))
      )
      setThreads((prev) =>
        prev.map((t) => (t.id === targetThreadId ? { ...t, activeSubAgentCount: 0 } : t))
      )
    }
  }

  const handleDecideAuditApproval = async (
    entry: AuditLogEntry,
    decision: 'approve' | 'reject'
  ) => {
    if (entry.threadId && entry.messageId && entry.toolCallId) {
      await handleDecideApproval(entry.messageId, entry.toolCallId, decision, entry.threadId)
      return
    }
    const nowTime = new Date().toTimeString().slice(0, 5)
    setAuditLogs((prev) =>
      prev.map((item) =>
        item.id === entry.id
          ? {
              ...item,
              timestamp: nowTime,
              status: decision === 'approve' ? 'completed' : 'rejected',
              summary: decision === 'approve' ? item.command : `已拒绝: ${item.command}`,
              outputPreview:
                decision === 'approve'
                  ? '已批准并在后台完成执行。'
                  : '已拒绝执行该变更命令。'
            }
          : item
      )
    )
  }

  const handleToggleSubAgentPause = async (runId: string) => {
    const updated = await bridge.toggleSubAgentPause(runId)
    if (updated) {
      setSubAgents((prev) => prev.map((r) => (r.id === runId ? updated : r)))
    }
  }

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null
  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null
  const activeMessages = activeThreadId ? messagesByThread[activeThreadId] ?? [] : []
  const isChatView = activeNav === 'chat'
  const isHostsView = activeNav === 'hosts'
  const supportsRightDrawer = isChatView || isHostsView
  const showRightDrawer = supportsRightDrawer && drawerOpen
  const isDrawerFullscreen = supportsRightDrawer && drawerFullscreen
  const leftVisible = sidebarOpen
  const sidebarWidthPx = Math.min(sidebarWidth, Math.max(200, Math.floor(viewportWidth * 0.55)))
  const visibleSidebarWidth = leftVisible ? sidebarWidthPx : 0
  const maxDockedDrawerWidth = Math.max(
    DRAWER_MIN_WIDTH,
    Math.floor(viewportWidth - visibleSidebarWidth - DOCKED_CENTER_MIN_WIDTH)
  )
  const effectiveDrawerWidth = Math.min(drawerWidth, maxDockedDrawerWidth)

  const selectedAssetHost =
    hosts.find((h) => h.id === selectedAssetHostId) ?? hosts[0] ?? null
  const assetHostAuditLogs = useMemo(() => {
    if (!selectedAssetHost) return []
    return auditLogs.filter((entry) => entry.hostId === selectedAssetHost.id)
  }, [auditLogs, selectedAssetHost])

  const assetHostSubAgents = useMemo(() => {
    if (!selectedAssetHost) return []
    const statusOrder: Record<SubAgentRun['status'], number> = {
      running: 0,
      'waiting-approval': 1,
      paused: 2,
      failed: 3,
      completed: 4
    }
    return subAgents
      .filter((run) => run.hostId === selectedAssetHost.id)
      .sort(
        (a, b) =>
          statusOrder[a.status] - statusOrder[b.status] || b.updatedAt - a.updatedAt
      )
  }, [subAgents, selectedAssetHost])

  const applyHistoryIndex = (nextIdx: number) => {
    const entry = stepTo(nextIdx)
    if (!entry) return
    if (entry.threadId) {
      const targetThread = threads.find((t) => t.id === entry.threadId)
      if (targetThread) {
        setSelectedLocalDirs(targetThread.localDirs)
        setSelectedHostIds(targetThread.hostIds)
        return
      }
    }
    if (entry.projectId) {
      const targetProject = projects.find((p) => p.id === entry.projectId)
      if (targetProject) {
        setSelectedLocalDirs(targetProject.localDirs)
        setSelectedHostIds(targetProject.hostIds)
        return
      }
    }
    if (entry.nav === 'chat') {
      setSelectedLocalDirs([])
      setSelectedHostIds([])
    }
  }

  // Strictly scope right-hand inspector & metrics view to the active conversation.
  const scopedSubAgents = useMemo(() => {
    if (!activeThreadId) return []
    return subAgents.filter((run) => run.threadId === activeThreadId)
  }, [subAgents, activeThreadId])

  const scopedAuditLogs = useMemo(() => {
    if (!activeThreadId) return []
    return auditLogs.filter((entry) => entry.threadId === activeThreadId)
  }, [auditLogs, activeThreadId])

  const scopedSessionHosts = useMemo(() => {
    return hosts.filter((h) => selectedHostIds.includes(h.id))
  }, [hosts, selectedHostIds])

  return (
    <LocalFileActionsProvider localDirs={selectedLocalDirs}>
      <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <TitleBar
        isElectronDarwin={isElectronDarwin}
        settingsMode={settingsOpen}
        sidebarVisible={leftVisible}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onGoBack={() => applyHistoryIndex(historyIndex - 1)}
        onGoForward={() => applyHistoryIndex(historyIndex + 1)}
        onToggleSidebar={() => {
          if (leftVisible) setSidebarOpen(false)
          else openLeftDocked()
        }}
        onNewChat={handleStartTempChat}
        onNewProject={() => {
          setEditingProjectId(null)
          setProjectModalSeed({ localDirs: [], hostIds: [] })
          setProjectModalOpen(true)
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        theme={effectiveTheme}
        onToggleTheme={() => void handleToggleTheme()}
        drawerOpen={showRightDrawer}
        onToggleDrawer={() => {
          if (isDrawerFullscreen) {
            setDrawerFullscreen(false)
            setDrawerOpen(false)
            return
          }
          if (!supportsRightDrawer) return
          if (drawerOpen) setDrawerOpen(false)
          else openRightDocked()
        }}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
      {settingsOpen ? (
        <SettingsPage
          settings={settings}
          effectiveTheme={effectiveTheme}
          models={modelPresets}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveSettings}
          onDiscoverModels={(input) => bridge.discoverModels(input)}
        />
      ) : (
      <>
      <div
        aria-hidden={!leftVisible}
        inert={!leftVisible}
        style={{
          width: leftVisible ? `${sidebarWidthPx}px` : '0px',
          transition: isResizingSidebar ? 'none' : 'width 220ms cubic-bezier(0.22, 1, 0.36, 1)'
        }}
        className="h-full shrink-0 overflow-hidden will-change-[width]"
      >
        <div
          style={{
            width: `${sidebarWidthPx}px`,
            opacity: leftVisible ? 1 : 0,
            transform: leftVisible ? 'translateX(0)' : 'translateX(-12px)',
            transition: 'opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
          }}
          className="h-full"
        >
          <LeftSidebar
            activeNav={activeNav}
            activeProjectId={activeProjectId}
            activeThreadId={activeThreadId}
            projects={projects}
            threads={threads}
            pendingApprovalProjectIds={pendingApprovalProjectIds}
            pendingApprovalThreadIds={pendingApprovalThreadIds}
            activityView={activityView}
            theme={settings.theme}
            onSelectNav={(nav) => {
              setAutoOpenAddHost(false)
              setDrawerFullscreen(false)
              navigate({ nav, projectId: activeProjectId, threadId: activeThreadId })
            }}
            onStartTempChat={handleStartTempChat}
            onNewProjectThread={handleNewProjectThread}
            onEditProject={(projectId) => {
              setEditingProjectId(projectId)
              setProjectModalSeed({ localDirs: [], hostIds: [] })
              setProjectModalOpen(true)
            }}
            onOpenCreateProject={() => {
              setEditingProjectId(null)
              setProjectModalSeed({ localDirs: [], hostIds: [] })
              setProjectModalOpen(true)
            }}
            onToggleProjectPin={(id) => void handleToggleProjectPin(id)}
            onSetProjectArchived={(id, archived) => void handleSetProjectArchived(id, archived)}
            onSelectThread={handleSelectThread}
            onRenameThread={(id, title) => void handleRenameThread(id, title)}
            onToggleThreadPin={(id) => void handleToggleThreadPin(id)}
            onToggleThreadUnread={(id) => void handleToggleThreadUnread(id)}
            onMoveThreadToProject={(id, pid) => void handleMoveThreadToProject(id, pid)}
            onForkThread={(id) => void handleForkThread(id)}
            onCopyThreadTitle={handleCopyThreadTitle}
            onCopyThreadTranscript={handleCopyThreadTranscript}
            onToggleThreadArchive={(id) => void handleToggleThreadArchive(id)}
            onDeleteThread={(id) => void handleDeleteThread(id)}
            onToggleActivityView={() => setActivityView((prev) => !prev)}
            onChangeTheme={(theme) => void handleChangeTheme(theme)}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </div>
      </div>

      {leftVisible && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整左侧边栏宽度"
          onMouseDown={(e) => {
            e.preventDefault()
            resizingSidebarRef.current = true
            setIsResizingSidebar(true)
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
          className="group relative z-20 -mx-1.5 w-3 shrink-0 cursor-col-resize"
        >
          <span
            className={`pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors ${
              isResizingSidebar
                ? 'bg-[var(--accent)]'
                : 'bg-transparent group-hover:bg-[var(--border-hairline)]'
            }`}
          />
        </div>
      )}

      {!isDrawerFullscreen &&
        (isChatView ? (
          <CenterStage
            activeProject={activeProject}
            activeThread={activeThread}
            messages={activeMessages}
            hosts={hosts}
            subAgents={scopedSubAgents}
            auditLogs={scopedAuditLogs}
            hasPendingApproval={
              activeThreadId ? pendingApprovalThreadIds.has(activeThreadId) : false
            }
            selectedLocalDirs={selectedLocalDirs}
            selectedHostIds={selectedHostIds}
            approvalPolicy={approvalPolicy}
            models={models}
            selectedModelId={selectedModelId}
            composerDraft={composerDraft}
            composerFocusSignal={composerFocusSignal}
            sendShortcut={settings.sendShortcut}
            spellCheck={settings.spellCheck}
            showContextUsage={settings.showContextUsage}
            sidebarCollapsed={!sidebarOpen}
            drawerCollapsed={!drawerOpen}
            isSending={isSending}
            onExpandSidebar={openLeftDocked}
            onToggleDrawer={openRightDocked}
            onOpenSaveAsProject={handleOpenSaveAsProject}
            onComposerDraftChange={setComposerDraft}
            onAddLocalDir={handleAddLocalDir}
            onPickLocalDir={() => bridge.pickLocalDirectory()}
            onOpenHostPicker={openSessionHostPicker}
            onInspectHostMetrics={handleOpenHostMetricsView}
            onChangeApprovalPolicy={setApprovalPolicy}
            onChangeModel={setSelectedModelId}
            onSendMessage={() => void handleSendMessage()}
            onOpenSubAgentsDrawer={(subAgentId) => openDrawerTab('subagents', { subAgentId })}
            onOpenAuditDrawer={() => openDrawerTab('audit')}
            onDecideApproval={(msgId, tcId, dec) => void handleDecideApproval(msgId, tcId, dec)}
          />
        ) : (
          <SecondaryViews
            activeNav={activeNav}
            hosts={hosts}
            folders={folders}
            selectedHostId={selectedAssetHost?.id ?? null}
            subAgents={subAgents}
            auditLogs={auditLogs}
            loadState={loadState}
            loadError={loadError}
            sidebarCollapsed={!sidebarOpen}
            drawerCollapsed={!drawerOpen}
            autoOpenAddHost={autoOpenAddHost}
            onExpandSidebar={openLeftDocked}
            onExpandDrawer={openRightDocked}
            onRetryBootstrap={() => void loadWorkspace()}
            onSelectHost={handleSelectAssetHost}
            onConnectHost={handleConnectAssetHost}
            onOpenCreateHost={handleOpenCreateHost}
            onOpenEditHost={handleOpenEditHost}
            onDeleteHost={handleDeleteHost}
            onToggleHostPin={handleToggleHostPin}
            onCreateFolder={handleCreateFolder}
            onDeleteFolder={handleDeleteFolder}
            onDecideAuditApproval={(entry, dec) => void handleDecideAuditApproval(entry, dec)}
            onToggleSubAgentPause={(id) => void handleToggleSubAgentPause(id)}
            onOpenThread={handleSelectThread}
          />
        ))}

      {showRightDrawer && !isDrawerFullscreen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右侧面板宽度"
          onMouseDown={() => {
            resizingRef.current = true
            dragFullscreenRef.current = false
            setIsResizingDrawer(true)
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
          className="group relative z-20 -mx-1.5 w-3 shrink-0 cursor-col-resize"
        >
          <span
            className={`pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors ${
              isResizingDrawer
                ? 'bg-[var(--accent)]'
                : 'bg-transparent group-hover:bg-[var(--border-hairline)]'
            }`}
          />
        </div>
      )}

      <div
        aria-hidden={!showRightDrawer}
        inert={!showRightDrawer}
        style={
          isDrawerFullscreen
            ? undefined
            : {
                width: showRightDrawer ? `${effectiveDrawerWidth}px` : '0px',
                transition: isResizingDrawer
                  ? 'none'
                  : 'width 220ms cubic-bezier(0.22, 1, 0.36, 1)'
              }
        }
        className={`h-full overflow-hidden ${
          isDrawerFullscreen ? 'min-w-0 flex-1' : 'shrink-0 will-change-[width]'
        }`}
      >
        <div
          style={
            isDrawerFullscreen
              ? undefined
              : {
                  width: `${effectiveDrawerWidth}px`,
                  opacity: showRightDrawer ? 1 : 0,
                  transform: showRightDrawer ? 'translateX(0)' : 'translateX(12px)',
                  transition: isResizingDrawer
                    ? 'none'
                    : 'opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                }
          }
          className={isDrawerFullscreen ? 'h-full w-full' : 'h-full'}
        >
          <RightDrawer
            contextMode={isHostsView ? 'asset' : 'session'}
            sessionKey={isHostsView ? `asset:${selectedAssetHost?.id ?? 'none'}` : sessionKey}
            tabs={activeDrawerTabs}
            activeTabId={activeDrawerTabId}
            isFullscreen={isDrawerFullscreen}
            sessionLocalDirs={selectedLocalDirs}
            scopedHosts={isHostsView ? hosts : scopedSessionHosts}
            allHosts={hosts}
            hostAccountScope={activeProject?.hostAccountScope}
            selectedAssetHost={selectedAssetHost}
            metricsByHost={metricsByHost}
            subAgents={isHostsView ? assetHostSubAgents : scopedSubAgents}
            auditLogs={isHostsView ? assetHostAuditLogs : scopedAuditLogs}
            onSelectTab={handleSelectDrawerTab}
            onCloseTab={handleCloseTab}
            onCloseOtherTabs={handleCloseOtherDrawerTabs}
            onCloseTabsToRight={handleCloseDrawerTabsToRight}
            onCloseAllTabs={handleCloseAllDrawerTabs}
            onAddNewTab={handleAddNewTab}
            onOpenToolInTab={openDrawerTab}
            onUpdateTabUrl={handleUpdateTabUrl}
            onToggleFullscreen={() => setDrawerFullscreen((f) => !f)}
            onCollapseDrawer={() => {
              setDrawerFullscreen(false)
              setDrawerOpen(false)
            }}
            onToggleSubAgentPause={(id) => void handleToggleSubAgentPause(id)}
            onAddLocalDir={() => void handleAddLocalDirFromDrawer()}
            onRemoveLocalDir={handleRemoveLocalDir}
            onOpenHostPicker={openSessionHostPicker}
            onDecideAuditApproval={(entry, dec) => void handleDecideAuditApproval(entry, dec)}
            onShellCommandExecuted={handleShellCommandExecuted}
          />
        </div>
      </div>
      </>
      )}
      </div>

      {hostPickerOpen && (
        <Suspense fallback={null}>
          <HostPickerModal
            open={hostPickerOpen}
            hosts={hosts}
            folders={folders}
            initialSelectedHostIds={hostPickerSeedIds}
            hostEditorOpen={hostEditorOpen}
            newlyCreatedHostId={newlyCreatedHostId}
            onConsumeNewlyCreatedHostId={() => setNewlyCreatedHostId(null)}
            onClose={() => setHostPickerOpen(false)}
            onConfirm={handleConfirmHostPicker}
            onOpenCreateHost={handleOpenCreateHost}
          />
        </Suspense>
      )}

      {projectModalOpen && (
        <Suspense fallback={null}>
          <ProjectSettingsModal
            open={projectModalOpen}
            project={editingProjectId ? (projects.find((p) => p.id === editingProjectId) ?? null) : null}
            initialLocalDirs={projectModalSeed.localDirs}
            initialHostIds={projectModalSeed.hostIds}
            hosts={hosts}
            hostPickerOpen={hostPickerOpen}
            pendingHostIds={pendingProjectHostIds}
            onConsumePendingHostIds={() => setPendingProjectHostIds(null)}
            onClose={() => {
              setProjectModalOpen(false)
              setEditingProjectId(null)
              setProjectModalSeed({ localDirs: [], hostIds: [] })
            }}
            onPickLocalDir={() => bridge.pickLocalDirectory()}
            onOpenHostPickerForProject={openProjectHostPicker}
            onDelete={handleDeleteProject}
            onCreate={handleCreateProject}
            onSave={handleSaveProjectSettings}
          />
        </Suspense>
      )}

      {hostEditorOpen && (
        <Suspense fallback={null}>
          <HostEditorModal
            open={hostEditorOpen}
            host={editingHostId ? (hosts.find((h) => h.id === editingHostId) ?? null) : null}
            allHosts={hosts}
            folders={folders}
            onClose={() => {
              setHostEditorOpen(false)
              setEditingHostId(null)
            }}
            onSave={handleSaveHostEditor}
          />
        </Suspense>
      )}

        <TooltipLayer />
      </div>
    </LocalFileActionsProvider>
  )
}
