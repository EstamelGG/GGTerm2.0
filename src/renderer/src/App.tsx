import { translate } from '@shared/i18n'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type {
  AppMenuAction,
  BrowserDownloadEntry,
  ContextUsageProfile,
  CreateFolderInput,
  CreateHostInput,
  CreateProjectInput,
  SecretResponsePayload,
  SecretResponseResult,
  UserChoiceResponsePayload,
  UserChoiceResponseResult
} from '@shared/ipc'
import {
  deriveThreadTitleFromPrompt,
  parseComposerInput,
  type ComposerMode
} from '@shared/composer-directives'
import { rejectionSummary } from '@shared/approval-policy'
import { applyStreamDelta, applyStreamDone, applyStreamPartUpdate } from '@shared/streaming'
import { recordModelChange, resolveModelPreset } from '@shared/model-selection'
import { mergeModelPresets } from '@shared/model-discovery'
import { DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { resolveModelContextWindow } from '@shared/context-window'
import { resolveReasoningEffortForModel } from '@shared/reasoning-effort'
import { getHostIdsWithJumpDependencies } from '@shared/host-utils'
import type {
  AppSettings,
  ApprovalPolicy,
  AuditLogEntry,
  BackgroundTaskSummary,
  ChatMessage,
  HostFolder,
  HostRecord,
  ImageAttachmentInput,
  MessagePart,
  ModelPreset,
  PendingMessage,
  ProjectCustomCommand,
  ProjectRecord,
  ReasoningEffort,
  ScheduledTask,
  SessionResourceAuthorization,
  SubAgentRun,
  ThemeMode,
  ThreadRecord,
  ViewLoadState
} from '@shared/types'
import { CenterStage } from './components/CenterStage'
import { DraftSessionDialog } from './components/DraftSessionDialog'
import { LeftSidebar } from './components/LeftSidebar'
import { LocalFileActionsProvider } from './components/LocalFileActions'
import {
  RightDrawer,
  type AuditFocusRequest,
  type MetricHostRevealRequest
} from './components/RightDrawer'
import { SecondaryViews, type MoveHostsToFolderOutcome } from './components/SecondaryViews'
import {
  SettingsContent,
  SettingsSidebar,
  type SettingsJumpTarget,
  type SettingsSection
} from './components/SettingsPage'
import { TitleBar } from './components/TitleBar'
import { WorkspaceLayout } from './components/WorkspaceLayout'
import { TooltipLayer } from './components/TooltipLayer'
import { getReadableInk, normalizeHexColor } from './utils/color'
import { clampDrawerWidth, getDrawerLayout } from './utils/drawer-layout'
import { windowDragRegion } from './utils/window-drag'
import { formatBrowserTabTitle } from '@shared/browser-url'
import {
  loadBrowserFavorites,
  loadBrowserHistory,
  migrateBrowserHistoryContext,
  normalizeStoredBrowserUrl,
  recordBrowserVisit,
  refreshFavoriteTitle,
  saveBrowserFavorites,
  saveBrowserHistory,
  toggleBrowserFavorite,
  type BrowserFavorite,
  type BrowserHistoryEntry,
  type BrowserVisitContext
} from './utils/browser-library'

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
import { useHostMetricsSampler } from './hooks/useHostMetricsSampler'
import { useNavigationHistory } from './hooks/useNavigationHistory'
import { getBridge } from './state/bridge'
import { setLanguage } from '@shared/i18n'
import {
  hasActiveLocalShellSession,
  subscribeShellSessions
} from './state/shell-sessions'
import {
  countLocalTerminalSessions,
  createTerminalRequestId,
  disposeTerminalWorkspace,
  getTerminalWorkspaceKey
} from './state/terminal-workspace'

const DRAWER_FULLSCREEN_DRAG_OVERSHOOT = 80
const SIDEBAR_GLASS_ALPHA = 56
const DRAWER_DRAG_MIN_WIDTH = 350
const DRAWER_COLLAPSE_DRAG_OVERSHOOT = 80
const SIDEBAR_MIN_WIDTH = 200
const SIDEBAR_COLLAPSE_DRAG_OVERSHOOT = 80
const SIDEBAR_COLLAPSE_THRESHOLD = SIDEBAR_MIN_WIDTH - SIDEBAR_COLLAPSE_DRAG_OVERSHOOT

function resolveBrowserVisitContext(
  ownerSessionKey: string,
  threads: ThreadRecord[]
): BrowserVisitContext {
  if (ownerSessionKey.startsWith('draft:')) {
    const projectId = ownerSessionKey.slice('draft:'.length)
    return {
      sessionKey: ownerSessionKey,
      ...(projectId && projectId !== 'temp' ? { projectId } : {})
    }
  }
  const thread = threads.find((item) => item.id === ownerSessionKey)
  return {
    sessionKey: ownerSessionKey,
    threadId: ownerSessionKey,
    ...(thread?.projectId ? { projectId: thread.projectId } : {})
  }
}

export function App() {
  const bridge = useMemo(() => getBridge(), [])
  const hasActiveLocalShell = useSyncExternalStore(
    subscribeShellSessions,
    hasActiveLocalShellSession,
    () => false
  )
  const isElectronDarwin = bridge.getPlatform() === 'darwin'

  const [loadState, setLoadState] = useState<ViewLoadState>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)

  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [hosts, setHosts] = useState<HostRecord[]>([])
  const [folders, setFolders] = useState<HostFolder[]>([])
  const [threads, setThreads] = useState<ThreadRecord[]>([])
  const [pendingByThread, setPendingByThread] = useState<Record<string, PendingMessage[]>>({})
  const [messagesByThread, setMessagesByThread] = useState<Record<string, ChatMessage[]>>({})
  const [enteringMessageId, setEnteringMessageId] = useState<string | null>(null)
  const [subAgents, setSubAgents] = useState<SubAgentRun[]>([])
  const [focusedSubAgentId, setFocusedSubAgentId] = useState<string | null>(null)
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([])
  const [auditFocusRequest, setAuditFocusRequest] = useState<AuditFocusRequest | null>(null)
  const [metricHostRevealRequest, setMetricHostRevealRequest] =
    useState<MetricHostRevealRequest | null>(null)
  const [auditRecordsRequestNonce, setAuditRecordsRequestNonce] = useState(0)
  const [backgroundTasks, setBackgroundTasks] = useState<BackgroundTaskSummary[]>([])
  const [browserHistory, setBrowserHistory] = useState<BrowserHistoryEntry[]>(() =>
    loadBrowserHistory()
  )
  const [browserFavorites, setBrowserFavorites] = useState<BrowserFavorite[]>(() =>
    loadBrowserFavorites()
  )
  const [browserDownloads, setBrowserDownloads] = useState<BrowserDownloadEntry[]>([])
  const [agentBrowserTabIds, setAgentBrowserTabIds] = useState<Set<string>>(() => new Set())
  const [drawerRevealFlashNonce, setDrawerRevealFlashNonce] = useState(0)
  const [resourceAuthorizations, setResourceAuthorizations] = useState<
    SessionResourceAuthorization[]
  >([])
  const {
    snapshots: metricsByHost,
    samplingHostIds: metricSamplingHostIds,
    errorsByHost: metricErrorsByHost,
    replaceSnapshots: replaceMetricSnapshots,
    sampleHost: handleSampleHostMetrics,
    clearHost: handleClearHostMetrics
  } = useHostMetricsSampler(bridge)
  const [baseModels, setBaseModels] = useState<ModelPreset[]>([])
  const [settings, setSettings] = useState<AppSettings>(() => {
    const base = structuredClone(DEFAULT_APP_SETTINGS)
    const initial = (
      window as Window & {
        __GGTERM_INITIAL_APPEARANCE__?: Partial<
          Pick<AppSettings, 'theme' | 'themePreset' | 'language'>
        >
      }
    ).__GGTERM_INITIAL_APPEARANCE__
    if (initial) {
      if (initial.theme === 'light' || initial.theme === 'dark' || initial.theme === 'system') {
        base.theme = initial.theme
      }
      if (initial.themePreset) {
        base.themePreset = initial.themePreset
      }
      if (initial.language) {
        base.language = initial.language
      }
    }
    return base
  })
  const [systemDark, setSystemDark] = useState(() =>
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  )

  useEffect(() => {
    let cancelled = false
    const unsubscribe =
      typeof bridge.onBackgroundTasksUpdate === 'function'
        ? bridge.onBackgroundTasksUpdate((tasks) => {
            if (!cancelled) setBackgroundTasks(tasks)
          })
        : () => {}
    if (typeof bridge.listBackgroundTasks === 'function') {
      void bridge.listBackgroundTasks().then(
        (tasks) => {
          if (!cancelled) setBackgroundTasks(tasks)
        },
        () => {}
      )
    }
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [bridge])

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    saveBrowserHistory(browserHistory)
  }, [browserHistory])

  useEffect(() => {
    saveBrowserFavorites(browserFavorites)
  }, [browserFavorites])

  useEffect(() => {
    let cancelled = false
    void bridge
      .listBrowserDownloads()
      .then((entries) => {
        if (cancelled) return
        setBrowserDownloads((prev) => {
          const byId = new Map(entries.map((entry) => [entry.id, entry]))
          for (const current of prev) {
            const existing = byId.get(current.id)
            if (!existing || current.updatedAt > existing.updatedAt) {
              byId.set(current.id, current)
            }
          }
          return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt)
        })
      })
      .catch(() => {})
    const unsubscribe = bridge.onBrowserDownloadUpdate((entry) => {
      setBrowserDownloads((prev) => {
        const exists = prev.some((item) => item.id === entry.id)
        const next = exists
          ? prev.map((item) => (item.id === entry.id ? entry : item))
          : [entry, ...prev]
        return next.sort((a, b) => b.createdAt - a.createdAt)
      })
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [bridge])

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
  const backgroundTasksByThread = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const task of backgroundTasks) {
      if (task.state !== 'running') continue
      counts[task.threadId] = (counts[task.threadId] ?? 0) + 1
    }
    return counts
  }, [backgroundTasks])
  const sessionBackgroundTasks = useMemo(
    () =>
      activeThreadId
        ? backgroundTasks.filter((task) => task.threadId === activeThreadId)
        : [],
    [activeThreadId, backgroundTasks]
  )
  const hasActiveBackgroundTasks = useMemo(
    () => backgroundTasks.some((task) => task.state === 'running'),
    [backgroundTasks]
  )

  const [selectedLocalDirs, setSelectedLocalDirs] = useState<string[]>([])
  const [selectedLocalFiles, setSelectedLocalFiles] = useState<string[]>([])
  const [sessionTempDir, setSessionTempDir] = useState<string | null>(null)
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([])
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>('readonly-auto')
  const [draftModelSelections, setDraftModelSelections] = useState<
    Record<string, Pick<ThreadRecord, 'modelId' | 'reasoningEffort' | 'modelChanges'>>
  >({})
  const [composerDraft, setComposerDraft] = useState('')
  const [composerFocusSignal, setComposerFocusSignal] = useState(0)
  const [isSending, setIsSending] = useState(false)
  const [contextUsageProfileState, setContextUsageProfileState] = useState<{
    key: string
    profile: ContextUsageProfile
  } | null>(null)
  const modelPresets = useMemo(
    () => mergeModelPresets(baseModels, settings.discoveredModels),
    [baseModels, settings.discoveredModels]
  )
  const models = useMemo(
    () =>
      modelPresets.map((model) => {
        const resolvedContext = resolveModelContextWindow(model)
        return {
          ...model,
          contextWindow: resolvedContext.contextWindow,
          contextWindowSource: resolvedContext.contextWindowSource
        }
      }),
    [modelPresets]
  )
  const activeThread = useMemo(
    () => (activeThreadId ? threads.find((thread) => thread.id === activeThreadId) ?? null : null),
    [activeThreadId, threads]
  )
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null
  const contextCompactionSignature = useMemo(() => {
    const threadMessages = activeThreadId ? messagesByThread[activeThreadId] ?? [] : []
    return threadMessages
      .flatMap((message) =>
        message.parts
          .filter(
            (part): part is Extract<MessagePart, { type: 'context-compaction' }> =>
              part.type === 'context-compaction'
          )
          .map(
            (part) =>
              `${message.id}:${part.id}:${part.status}:${part.summary?.length ?? 0}:${
                part.compactedMessageCount ?? 0
              }`
          )
      )
      .join('|')
  }, [activeThreadId, messagesByThread])
  const contextUsageKey = useMemo(
    () =>
      JSON.stringify({
        threadId: activeThreadId,
        approvalPolicy,
        localDirs: selectedLocalDirs,
        localFiles: selectedLocalFiles,
        hostIds: selectedHostIds,
        skills: (settings.skills ?? []).filter((item) => item.enabled).map((item) => item.path),
        mcpClients: settings.mcpClients,
        hosts: hosts.map((host) => `${host.id}:${host.alias}:${host.updatedAt}`),
        compaction: contextCompactionSignature
      }),
    [
      activeThreadId,
      approvalPolicy,
      selectedLocalDirs,
      selectedLocalFiles,
      selectedHostIds,
      settings.skills,
      settings.mcpClients,
      hosts,
      contextCompactionSignature
    ]
  )
  useEffect(() => {
    let cancelled = false
    void bridge
      .getContextUsageProfile({
        threadId: activeThreadId,
        approvalPolicy,
        localDirs: selectedLocalDirs,
        localFiles: selectedLocalFiles,
        hostIds: selectedHostIds
      })
      .then((profile) => {
        if (!cancelled) setContextUsageProfileState({ key: contextUsageKey, profile })
      })
      .catch(() => {
        if (!cancelled) setContextUsageProfileState(null)
      })
    return () => {
      cancelled = true
    }
  }, [bridge, contextUsageKey])
  const recentBrowserUrls = useMemo<BrowserHistoryEntry[]>(() => {
    const projectId = activeThread?.projectId ?? activeProjectId ?? null
    const projectThreadIds = projectId
      ? new Set(
          threads
            .filter((thread) => thread.projectId === projectId)
            .map((thread) => thread.id)
        )
      : null
    const seen = new Set<string>()
    const result: BrowserHistoryEntry[] = []
    for (const entry of browserHistory) {
      const matchesThread = activeThreadId
        ? entry.threadId === activeThreadId || entry.sessionKey === activeThreadId
        : false
      const matchesProject = projectId
        ? entry.projectId === projectId ||
          entry.sessionKey === `draft:${projectId}` ||
          (entry.threadId !== undefined && projectThreadIds?.has(entry.threadId) === true)
        : false
      const matchesDraft = !activeThreadId && !projectId && entry.sessionKey === sessionKey
      if (!matchesThread && !matchesProject && !matchesDraft) continue
      if (seen.has(entry.url)) continue
      seen.add(entry.url)
      result.push(entry)
      if (result.length >= 5) break
    }
    return result
  }, [browserHistory, activeThread, activeThreadId, activeProjectId, sessionKey, threads])
  const effectiveHostAccountScope =
    activeThread?.hostAccountScope ?? activeProject?.hostAccountScope
  const pendingContextMutationRef = useRef(0)
  const appliedContextKeyRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!activeThreadId) {
      setSessionTempDir(null)
      return
    }
    void bridge
      .getSessionTempDir(activeThreadId)
      .then((dir) => {
        if (!cancelled) setSessionTempDir(dir)
      })
      .catch(() => {
        if (!cancelled) setSessionTempDir(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeThreadId, bridge])

  useEffect(() => {
    const persisted = activeThread ?? activeProject
    if (!persisted) {
      appliedContextKeyRef.current = null
      return
    }
    const contextKey = [
      activeThread ? `thread:${activeThread.id}` : `project:${activeProject?.id ?? ''}`,
      persisted.localDirs.join('\u0000'),
      persisted.localFiles.join('\u0000'),
      persisted.hostIds.join('\u0000')
    ].join('\u0001')
    if (contextKey === appliedContextKeyRef.current) return
    if (pendingContextMutationRef.current > 0) return
    appliedContextKeyRef.current = contextKey
    setSelectedLocalDirs(persisted.localDirs)
    setSelectedLocalFiles(persisted.localFiles)
    setSelectedHostIds(persisted.hostIds)
  }, [activeProject, activeThread, activeProjectId, activeThreadId])

  const draftModelSelection = activeThreadId ? undefined : draftModelSelections[sessionKey]
  const preferredModelId =
    activeThread?.modelId ?? draftModelSelection?.modelId ?? settings.selectedModelId
  const selectedModel = resolveModelPreset(models, preferredModelId, settings.selectedModelId)
  const selectedModelId = selectedModel?.id ?? preferredModelId
  const selectedReasoningEffort = resolveReasoningEffortForModel(
    selectedModel,
    activeThread?.reasoningEffort ??
      draftModelSelection?.reasoningEffort ??
      settings.reasoningEffort
  )

  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 460)
  const [activityView, setActivityView] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem('ggterm2.sidebarWidth.v2'))
    return saved >= 200 && saved <= 480 ? saved : 256
  })
  const [isResizingSidebar, setIsResizingSidebar] = useState(false)
  const [preferredDrawerWidth, setPreferredDrawerWidth] = useState<number | null>(null)
  const [isResizingDrawer, setIsResizingDrawer] = useState(false)
  const [selectedAssetHostId, setSelectedAssetHostId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance')
  const [settingsPendingJump, setSettingsPendingJump] = useState<SettingsJumpTarget | null>(null)
  const [hostPickerOpen, setHostPickerOpen] = useState(false)
  const hostPickerConfirmedRef = useRef<((pickedAliases: string[]) => void) | null>(null)
  const [hostPickerMode, setHostPickerMode] = useState<'session' | 'project' | 'scheduled'>('session')
  const [hostPickerSeedIds, setHostPickerSeedIds] = useState<string[]>([])
  const scheduledHostPickerConfirmedRef = useRef<((hostIds: string[]) => void) | null>(null)
  const [projectModalOpen, setProjectModalOpen] = useState(false)
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null)
  const [projectModalSeed, setProjectModalSeed] = useState<{
    localDirs: string[]
    localFiles: string[]
    hostIds: string[]
  }>({ localDirs: [], localFiles: [], hostIds: [] })
  const [projectThreadToMoveId, setProjectThreadToMoveId] = useState<string | null>(null)
  const [pendingProjectHostIds, setPendingProjectHostIds] = useState<string[] | null>(null)
  const [hostEditorOpen, setHostEditorOpen] = useState(false)
  const [editingHostId, setEditingHostId] = useState<string | null>(null)
  const [hostEditorTemplate, setHostEditorTemplate] = useState<HostRecord | null>(null)
  const [newlyCreatedHostId, setNewlyCreatedHostId] = useState<string | null>(null)
  const [autoOpenAddHost, setAutoOpenAddHost] = useState(false)
  const [draftLeaveDialogOpen, setDraftLeaveDialogOpen] = useState(false)

  const resizingRef = useRef(false)
  const dragFullscreenRef = useRef(false)
  const dragCollapsedRef = useRef(false)
  const resizingSidebarRef = useRef(false)
  const sidebarDragCollapsedRef = useRef(false)
  const [sidebarSnapAnimating, setSidebarSnapAnimating] = useState(false)
  const sidebarSnapTimerRef = useRef<number | null>(null)
  const [drawerSnapAnimating, setDrawerSnapAnimating] = useState(false)
  const drawerSnapTimerRef = useRef<number | null>(null)
  const triggerDrawerSnapAnimation = useCallback(() => {
    if (drawerSnapTimerRef.current !== null) {
      window.clearTimeout(drawerSnapTimerRef.current)
    }
    setDrawerSnapAnimating(true)
    drawerSnapTimerRef.current = window.setTimeout(() => {
      drawerSnapTimerRef.current = null
      setDrawerSnapAnimating(false)
    }, 240)
  }, [])
  const sidebarWidthRef = useRef(sidebarWidth)
  sidebarWidthRef.current = sidebarWidth
  const activityViewRef = useRef(activityView)
  activityViewRef.current = activityView
  const auditFocusNonceRef = useRef(0)
  const menuActionRef = useRef<(action: AppMenuAction) => void>(() => {})

  const {
    drawerOpen,
    setDrawerOpen,
    drawerFullscreen,
    setDrawerFullscreen,
    tabs: activeDrawerTabs,
    activeTabId: activeDrawerTabId,
    hasUnseenTab: hasUnseenDrawerTab,
    allBrowserTabs,
    openTabInStack,
    openDrawerTab,
    openAgentBrowserTab,
    revealSessionTab,
    selectTab: handleSelectDrawerTab,
    addNewTab: handleAddNewTab,
    closeTab: handleCloseTab,
    closeOtherTabs: handleCloseOtherDrawerTabs,
    closeTabsToRight: handleCloseDrawerTabsToRight,
    closeAllTabs: handleCloseAllDrawerTabs,
    reorderTab: handleReorderDrawerTab,
    duplicateTab: handleDuplicateDrawerTab,
    updateTabUrl: updateDrawerTabUrl,
    updateTabFavicon: updateDrawerTabFavicon,
    updateTabTitle: updateDrawerTabTitle,
    migrateSessionDrawer,
    resetSessionDrawer
  } = useDrawerTabs({ activeNav, sessionKey })
  const isChatView = activeNav === 'chat'
  const isHostsView = activeNav === 'hosts'
  const supportsRightDrawer = isChatView || isHostsView
  const showRightDrawer = supportsRightDrawer && drawerOpen
  const visibleRightDrawer = showRightDrawer && !settingsOpen
  const layout = getDrawerLayout(
    viewportWidth,
    sidebarWidth,
    settingsOpen ? true : sidebarOpen,
    visibleRightDrawer,
    preferredDrawerWidth
  )
  const { leftVisible } = layout
  const isDrawerFullscreen = visibleRightDrawer && (drawerFullscreen || layout.compact)
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const handleOpenAuditEntry = useCallback(
    (entryId: string) => {
      auditFocusNonceRef.current += 1
      setAuditFocusRequest({ entryId, nonce: auditFocusNonceRef.current })
      openDrawerTab('audit')
    },
    [openDrawerTab]
  )
  const openAuditRecordsTab = useCallback(() => {
    setAuditRecordsRequestNonce((value) => value + 1)
    openDrawerTab('audit')
  }, [openDrawerTab])
  const handleOpenExecSessionView = useCallback(
    (sessionId: string) => {
      setFocusedSubAgentId(null)
      openDrawerTab('terminal', {
        terminalMode: 'readonly',
        execSessionId: sessionId,
        title: translate("终端会话"),
        requestId: createTerminalRequestId()
      })
    },
    [openDrawerTab]
  )
  const handleOpenSubAgentConversation = useCallback(
    (subAgentId?: string) => {
      const scoped = activeThreadId
        ? subAgents.filter((run) => run.threadId === activeThreadId)
        : subAgents
      const targetId =
        subAgentId && scoped.some((run) => run.id === subAgentId)
          ? subAgentId
          : null
      setFocusedSubAgentId(targetId)
      openDrawerTab('subagents')
      setDrawerOpen(true)
    },
    [activeThreadId, openDrawerTab, setDrawerOpen, subAgents]
  )
  const handleCloseSubAgentConversation = useCallback(() => {
    setFocusedSubAgentId(null)
  }, [])
  useEffect(() => {
    setFocusedSubAgentId(null)
  }, [activeThreadId, activeNav])
  const activeThreadIdRef = useRef<string | null>(activeThreadId)
  activeThreadIdRef.current = activeThreadId
  const activeProjectIdRef = useRef<string | null>(activeProjectId)
  activeProjectIdRef.current = activeProjectId
  const activeNavRef = useRef(activeNav)
  activeNavRef.current = activeNav
  const settingsOpenRef = useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const sessionKeyRef = useRef(sessionKey)
  sessionKeyRef.current = sessionKey
  const hostsRef = useRef(hosts)
  hostsRef.current = hosts
  const projectsRef = useRef(projects)
  projectsRef.current = projects
  const threadsRef = useRef(threads)
  threadsRef.current = threads
  const selectedLocalDirsRef = useRef(selectedLocalDirs)
  selectedLocalDirsRef.current = selectedLocalDirs
  const selectedLocalFilesRef = useRef(selectedLocalFiles)
  selectedLocalFilesRef.current = selectedLocalFiles
  const selectedHostIdsRef = useRef(selectedHostIds)
  selectedHostIdsRef.current = selectedHostIds
  const draftSelection = {
    modelId: selectedModelId,
    reasoningEffort: selectedReasoningEffort,
    initialModelChange: draftModelSelection?.modelChanges?.[0]
  }
  const draftSelectionRef = useRef(draftSelection)
  draftSelectionRef.current = draftSelection
  const effectiveHostAccountScopeRef = useRef(effectiveHostAccountScope)
  effectiveHostAccountScopeRef.current = effectiveHostAccountScope
  const activeDrawerTabsRef = useRef(activeDrawerTabs)
  activeDrawerTabsRef.current = activeDrawerTabs
  const materializePromiseRef = useRef<{ sourceKey: string; promise: Promise<string> } | null>(
    null
  )
  const handleUpdateTabUrl = useCallback(
    (tabId: string, nextUrl: string, nextTitle: string, ownerSessionKey?: string) => {
      updateDrawerTabUrl(tabId, nextUrl, nextTitle, ownerSessionKey)
      if (!normalizeStoredBrowserUrl(nextUrl)) return
      const context = resolveBrowserVisitContext(
        ownerSessionKey ?? sessionKeyRef.current,
        threadsRef.current
      )
      setBrowserHistory((prev) =>
        recordBrowserVisit(prev, { url: nextUrl, title: nextTitle, context })
      )
      setBrowserFavorites((prev) => refreshFavoriteTitle(prev, nextUrl, nextTitle))
    },
    [updateDrawerTabUrl]
  )

  const handleToggleBrowserFavorite = useCallback((url: string, title?: string) => {
    setBrowserFavorites((prev) => toggleBrowserFavorite(prev, url, title))
  }, [])

  const handleClearBrowserHistory = useCallback(() => {
    setBrowserHistory([])
    saveBrowserHistory([])
  }, [])

  const buildDraftActivityTitle = useCallback(() => {
    const hostIds = selectedHostIdsRef.current
    const firstHost = hostIds
      .map((hostId) => hostsRef.current.find((host) => host.id === hostId))
      .find((host): host is HostRecord => Boolean(host))
    if (firstHost) {
      return hostIds.length > 1
        ? translate("{0} 等 {1} 台主机操作", { 0: firstHost.alias, 1: hostIds.length })
        : translate("{0} 操作会话", { 0: firstHost.alias })
    }
    const firstDir = selectedLocalDirsRef.current[0]
    if (firstDir) {
      const name = firstDir.split(/[\\/]/).filter(Boolean).pop() || firstDir
      return translate("{0} 操作会话", { 0: name })
    }
    return translate("未命名操作会话")
  }, [])

  const createThreadFromDraft = useCallback(
    async (options?: {
      title?: string
      navigateToThread?: boolean
    }): Promise<ThreadRecord> => {
      const sourceKey = sessionKeyRef.current
      const created = await bridge.createThread({
        projectId: activeProjectIdRef.current,
        localDirs: [...selectedLocalDirsRef.current],
        localFiles: [...selectedLocalFilesRef.current],
        hostIds: [...selectedHostIdsRef.current],
        hostAccountScope: effectiveHostAccountScopeRef.current,
        title: options?.title?.trim() || buildDraftActivityTitle(),
        ...draftSelectionRef.current
      })
      setThreads((prev) => [created, ...prev])
      setMessagesByThread((prev) => ({ ...prev, [created.id]: [] }))
      setDraftModelSelections((prev) => {
        if (!(sourceKey in prev)) return prev
        const next = { ...prev }
        delete next[sourceKey]
        return next
      })
      migrateSessionDrawer(sourceKey, created.id)
      setBrowserHistory((prev) => migrateBrowserHistoryContext(prev, sourceKey, created))
      if (options?.navigateToThread !== false) {
        activeThreadIdRef.current = created.id
        sessionKeyRef.current = created.id
        navigate({
          nav: 'chat',
          projectId: created.projectId,
          threadId: created.id
        })
      }
      return created
    },
    [bridge, buildDraftActivityTitle, migrateSessionDrawer, navigate]
  )

  const ensureDraftThreadForActivity = useCallback(async (): Promise<string | null> => {
    if (activeNavRef.current !== 'chat') return null
    if (activeThreadIdRef.current) return activeThreadIdRef.current
    const sourceKey = sessionKeyRef.current
    if (materializePromiseRef.current?.sourceKey === sourceKey) {
      return materializePromiseRef.current.promise
    }
    const promise = createThreadFromDraft({ navigateToThread: true }).then(
      (created) => created.id
    )
    materializePromiseRef.current = { sourceKey, promise }
    try {
      return await promise
    } finally {
      if (materializePromiseRef.current?.promise === promise) {
        materializePromiseRef.current = null
      }
    }
  }, [createThreadFromDraft])

  const cleanupCurrentDraftDrawer = useCallback(() => {
    if (activeNavRef.current !== 'chat') return
    const key = sessionKeyRef.current
    if (key !== 'draft:temp' && !key.startsWith('draft:')) return
    for (const tab of activeDrawerTabsRef.current) {
      if (tab.kind === 'terminal') {
        disposeTerminalWorkspace(getTerminalWorkspaceKey('session', tab.id))
      }
    }
    resetSessionDrawer(key)
  }, [resetSessionDrawer])

  const resetDraftContextAndNavigate = useCallback(() => {
    setDraftModelSelections((prev) => {
      if (!('draft:temp' in prev)) return prev
      const next = { ...prev }
      delete next['draft:temp']
      return next
    })
    setSelectedLocalDirs([])
    setSelectedLocalFiles([])
    setSelectedHostIds([])
    materializePromiseRef.current = null
    activeThreadIdRef.current = null
    sessionKeyRef.current = 'draft:temp'
    navigate({ nav: 'chat', projectId: null, threadId: null })
    setComposerFocusSignal((value) => value + 1)
  }, [navigate])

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
      setPendingByThread(data.pendingByThread ?? {})
      setSubAgents(data.subAgents)
      setAuditLogs(data.auditLogs)
      setResourceAuthorizations(data.resourceAuthorizations)
      replaceMetricSnapshots(data.metricsByHost)
      setBaseModels(data.models)
      const nextSettings: AppSettings = {
        ...DEFAULT_APP_SETTINGS,
        ...data.settings,
        scheduledTasks: data.settings.scheduledTasks ?? []
      }
      setLanguage(nextSettings.language)
      setSettings(nextSettings)
      setApprovalPolicy(nextSettings.defaultApprovalPolicy)
      setLoadState('ready')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : translate("初始化工作区失败"))
      setLoadState('error')
    }
  }, [bridge])

  const refreshWorkspaceData = useCallback(async () => {
    try {
      const data = await bridge.bootstrap()
      setProjects(data.projects)
      setHosts(data.hosts)
      setSelectedAssetHostId((prev) =>
        prev && data.hosts.some((host) => host.id === prev)
          ? prev
          : data.hosts[0]?.id ?? null
      )
      setSelectedHostIds((prev) => {
        if (prev.length === 0) return prev
        const available = new Set(data.hosts.map((host) => host.id))
        const next = prev.filter((hostId) => available.has(hostId))
        return next.length === prev.length ? prev : next
      })
      setFolders(data.folders)
      setThreads(data.threads)
      setMessagesByThread((prev) => {
        const next: Record<string, ChatMessage[]> = {}
        for (const [threadId, messages] of Object.entries(data.messagesByThread)) {
          const current = prev[threadId]
          next[threadId] = current?.some((message) => message.isStreaming)
            ? current
            : messages
        }
        for (const [threadId, messages] of Object.entries(prev)) {
          if (!(threadId in next) && messages.some((message) => message.isStreaming)) {
            next[threadId] = messages
          }
        }
        return next
      })
      setSubAgents(data.subAgents)
      setAuditLogs(data.auditLogs)
      setResourceAuthorizations(data.resourceAuthorizations)
      const nextScheduledTasks = data.settings.scheduledTasks ?? []
      const nextMcpClients = data.settings.mcpClients ?? []
      setSettings((prev) => {
        const scheduledTasksChanged =
          JSON.stringify(prev.scheduledTasks) !== JSON.stringify(nextScheduledTasks)
        const mcpClientsChanged =
          JSON.stringify(prev.mcpClients) !== JSON.stringify(nextMcpClients)
        if (!scheduledTasksChanged && !mcpClientsChanged) return prev
        return {
          ...prev,
          ...(scheduledTasksChanged ? { scheduledTasks: nextScheduledTasks } : {}),
          ...(mcpClientsChanged ? { mcpClients: nextMcpClients } : {})
        }
      })
    } catch {
      // Keep the current workspace visible when a background refresh fails.
    }
  }, [bridge])

  useEffect(() => {
    void loadWorkspace()
  }, [loadWorkspace])

  useEffect(
    () => bridge.onAppMenuAction((action) => menuActionRef.current(action)),
    [bridge]
  )

  useEffect(() => {
    const root = document.documentElement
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
    root.dataset.rgbEffects = String(settings.rgbEffects)
    root.lang = settings.language
    if (customAccent) {
      root.style.setProperty('--custom-accent', customAccent)
      root.style.setProperty('--custom-accent-ink', getReadableInk(customAccent))
    } else {
      root.style.removeProperty('--custom-accent')
      root.style.removeProperty('--custom-accent-ink')
    }
    root.dataset.glass = 'true'
    const rawSidebar = window.getComputedStyle(root).getPropertyValue('--bg-sidebar').trim()
    if (rawSidebar) {
      root.style.setProperty(
        '--sidebar-glass-bg',
        `color-mix(in srgb, ${rawSidebar} ${SIDEBAR_GLASS_ALPHA}%, transparent)`
      )
    }
    bridge.setNativeTheme?.(settings.theme)
    try {
      window.localStorage.setItem(
        'ggterm:appearance-cache',
        JSON.stringify({
          theme: settings.theme,
          themePreset: settings.themePreset,
          language: settings.language
        })
      )
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }, [
    effectiveTheme,
    settings.theme,
    settings.themePreset,
    settings.accentColor,
    settings.customAccentColor,
    settings.fontFamily,
    settings.fontSize,
    settings.reduceMotion,
    settings.rgbEffects,
    settings.language,
    bridge
  ])

  useEffect(() => {
    const offTurn = bridge.onTurnUpdate?.(({ threadId, pending, started }) => {
      setPendingByThread(prev => ({ ...prev, [threadId]: pending }))
      if (started) {
        setMessagesByThread(prev => {
          const list = prev[threadId] ?? []
          const added = started.filter(item => !list.some(msg => msg.id === item.id))
          return added.length ? { ...prev, [threadId]: [...list, ...added] } : prev
        })
      }
    })
    const offDelta = bridge.onStreamDelta((chunk) => {
      setMessagesByThread((prev) => {
        const list = prev[chunk.threadId]
        if (!list) return prev
        const nextList = applyStreamDelta(list, chunk)
        if (nextList === list) return prev
        return { ...prev, [chunk.threadId]: nextList }
      })
    })
    const offPart = bridge.onStreamPartUpdate((update) => {
      setMessagesByThread((prev) => {
        const list = prev[update.threadId]
        if (!list) return prev
        const nextList = applyStreamPartUpdate(list, update)
        if (nextList === list) return prev
        return { ...prev, [update.threadId]: nextList }
      })
    })
    const offDone = bridge.onStreamDone((event) => {
      setMessagesByThread((prev) => {
        const list = prev[event.threadId]
        if (!list) return prev
        const nextList = applyStreamDone(list, event)
        if (nextList === list) return prev
        return { ...prev, [event.threadId]: nextList }
      })
      const isViewingThread =
        !settingsOpenRef.current &&
        activeNavRef.current === 'chat' &&
        activeThreadIdRef.current === event.threadId
      if (!isViewingThread) {
        const target = threadsRef.current.find((thread) => thread.id === event.threadId)
        if (target && !target.isUnread) {
          setThreads((prev) =>
            prev.map((thread) =>
              thread.id === event.threadId ? { ...thread, isUnread: true } : thread
            )
          )
          void bridge.updateThread(event.threadId, { isUnread: true }).catch(() => {})
        }
      }
    })
    const offAudit = bridge.onAuditLogUpdate((entry) => {
      setAuditLogs((prev) => {
        const index = prev.findIndex((item) => item.id === entry.id)
        if (index === -1) return [entry, ...prev]
        if (prev[index] === entry) return prev
        const next = prev.slice()
        next[index] = entry
        return next
      })
    })
    const offSub = bridge.onSubAgentUpdate((run) => {
      setSubAgents((prev) => {
        const index = prev.findIndex((item) => item.id === run.id)
        if (index === -1) return [run, ...prev]
        const next = prev.slice()
        next[index] = run
        return next
      })
    })
    return () => {
      offTurn?.()
      offDelta()
      offPart()
      offDone()
      offAudit()
      offSub()
    }
  }, [bridge])

  useEffect(() => {
    const clearActiveThreadUnread = () => {
      if (activeNavRef.current !== 'chat') return
      const threadId = activeThreadIdRef.current
      if (!threadId) return
      const target = threadsRef.current.find((thread) => thread.id === threadId)
      if (!target?.isUnread) return
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === threadId ? { ...thread, isUnread: false } : thread
        )
      )
      void bridge.updateThread(threadId, { isUnread: false }).catch(() => {})
    }
    window.addEventListener('focus', clearActiveThreadUnread)
    return () => window.removeEventListener('focus', clearActiveThreadUnread)
  }, [bridge])

  useEffect(() => {
    let refreshTimer: number | undefined
    const scheduleRefresh = () => {
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined
        void refreshWorkspaceData()
      }, 120)
    }

    const offData = bridge.onDataChanged(() => scheduleRefresh())
    const offThreadTitle = bridge.onThreadTitleUpdated((updated) => {
      setThreads((prev) =>
        prev.map((thread) => (thread.id === updated.id ? { ...thread, ...updated } : thread))
      )
    })
    const offBrowser = bridge.onBrowserOpenRequest((request) => {
      const targetSessionKey = request.sessionKey ?? sessionKeyRef.current
      const reveal =
        Boolean(request.reveal) &&
        targetSessionKey === sessionKeyRef.current &&
        activeNavRef.current === 'chat'
      const tabId = openAgentBrowserTab(
        targetSessionKey,
        { url: request.url, title: formatBrowserTabTitle(request.url) },
        { reveal }
      )
      if (reveal) {
        setDrawerRevealFlashNonce((value) => value + 1)
      }
      setAgentBrowserTabIds((previous) => {
        if (previous.has(tabId)) return previous
        const next = new Set(previous)
        next.add(tabId)
        return next
      })
    })
    const offBrowserReveal = bridge.onBrowserRevealRequest((request) => {
      const targetSessionKey = request.sessionKey ?? sessionKeyRef.current
      revealSessionTab(request.tabId, targetSessionKey)
      if (
        request.highlight !== false &&
        targetSessionKey === sessionKeyRef.current &&
        activeNavRef.current === 'chat'
      ) {
        setDrawerRevealFlashNonce((value) => value + 1)
      }
    })
    const offBrowserControl = bridge.onBrowserAgentControl((event) => {
      setAgentBrowserTabIds((previous) => {
        const next = new Set(previous)
        if (event.locked) next.add(event.tabId)
        else next.delete(event.tabId)
        return next
      })
    })

    return () => {
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer)
      offData()
      offThreadTitle()
      offBrowser()
      offBrowserReveal()
      offBrowserControl()
    }
  }, [bridge, openAgentBrowserTab, refreshWorkspaceData, revealSessionTab])

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth
      setViewportWidth(w)
      if (w < 460) {
        setSidebarOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        menuActionRef.current('toggle-sidebar')
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.altKey &&
        (e.code === 'KeyU' || e.key.toLowerCase() === 'u')
      ) {
        e.preventDefault()
        const next = !activityViewRef.current
        setActivityView(next)
        if (next && !layoutRef.current.leftVisible) menuActionRef.current('toggle-sidebar')
      }
    }
    const triggerSidebarSnapAnimation = () => {
      if (sidebarSnapTimerRef.current !== null) {
        window.clearTimeout(sidebarSnapTimerRef.current)
      }
      setSidebarSnapAnimating(true)
      sidebarSnapTimerRef.current = window.setTimeout(() => {
        sidebarSnapTimerRef.current = null
        setSidebarSnapAnimating(false)
      }, 240)
    }

    const onMouseMove = (e: MouseEvent) => {
      if (resizingSidebarRef.current) {
        const maxSidebar = layoutRef.current.maxSidebarWidth
        if (sidebarDragCollapsedRef.current) {
          if (e.clientX >= SIDEBAR_COLLAPSE_THRESHOLD) {
            sidebarDragCollapsedRef.current = false
            const next = Math.min(maxSidebar, Math.max(SIDEBAR_MIN_WIDTH, e.clientX))
            sidebarWidthRef.current = next
            setSidebarWidth(next)
            triggerSidebarSnapAnimation()
            setSidebarOpen(true)
          }
          return
        }
        if (e.clientX < SIDEBAR_COLLAPSE_THRESHOLD) {
          sidebarDragCollapsedRef.current = true
          triggerSidebarSnapAnimation()
          setSidebarOpen(false)
          return
        }
        const next = Math.min(maxSidebar, Math.max(SIDEBAR_MIN_WIDTH, e.clientX))
        sidebarWidthRef.current = next
        setSidebarWidth(next)
        return
      }
      if (!resizingRef.current) return
      const viewport = window.innerWidth
      const requestedWidth = viewport - e.clientX
      const { maxDrawerWidth } = layoutRef.current
      const clampedMin = Math.min(DRAWER_DRAG_MIN_WIDTH, maxDrawerWidth)
      const collapseThreshold = clampedMin - DRAWER_COLLAPSE_DRAG_OVERSHOOT
      const drawerWidth = clampDrawerWidth(Math.max(clampedMin, requestedWidth), maxDrawerWidth)
      if (dragCollapsedRef.current) {
        if (requestedWidth >= collapseThreshold) {
          dragCollapsedRef.current = false
          setDrawerOpen(true)
          setPreferredDrawerWidth(drawerWidth)
        }
        return
      }
      if (requestedWidth < collapseThreshold) {
        dragCollapsedRef.current = true
        dragFullscreenRef.current = false
        setDrawerFullscreen(false)
        setDrawerOpen(false)
        return
      }
      if (dragFullscreenRef.current) {
        if (requestedWidth <= maxDrawerWidth) {
          dragFullscreenRef.current = false
          triggerDrawerSnapAnimation()
          setDrawerFullscreen(false)
          setPreferredDrawerWidth(drawerWidth)
        }
        return
      }
      if (requestedWidth >= maxDrawerWidth + DRAWER_FULLSCREEN_DRAG_OVERSHOOT) {
        dragFullscreenRef.current = true
        triggerDrawerSnapAnimation()
        setPreferredDrawerWidth(maxDrawerWidth)
        setDrawerFullscreen(true)
        return
      }
      setPreferredDrawerWidth(drawerWidth)
    }
    const onMouseUp = () => {
      if (resizingSidebarRef.current) {
        const wasCollapsed = sidebarDragCollapsedRef.current
        resizingSidebarRef.current = false
        sidebarDragCollapsedRef.current = false
        setIsResizingSidebar(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        if (!wasCollapsed) {
          try {
            window.localStorage.setItem(
              'ggterm2.sidebarWidth.v2',
              String(Math.round(sidebarWidthRef.current))
            )
          } catch {
            // ignore storage errors
          }
        }
      }
      if (resizingRef.current) {
        resizingRef.current = false
        dragFullscreenRef.current = false
        dragCollapsedRef.current = false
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

  const runningThreadIds = useMemo(() => {
    const ids = new Set<string>()
    for (const [threadId, msgs] of Object.entries(messagesByThread)) {
      if (msgs.some((message) => message.isStreaming)) ids.add(threadId)
    }
    for (const run of subAgents) {
      if (run.status === 'running') ids.add(run.threadId)
    }
    return ids
  }, [messagesByThread, subAgents])

  const openLeftDocked = () => {
    if (!layout.canShowBoth) {
      setDrawerFullscreen(false)
      setDrawerOpen(false)
    }
    setSidebarOpen(true)
  }

  const openRightDocked = () => {
    setDrawerOpen(true)
  }

  const handleChangeTheme = async (theme: ThemeMode) => {
    const updated = await bridge.updateSettings({ theme })
    setSettings(updated)
  }

  const handleToggleTheme = async () => {
    await handleChangeTheme(effectiveTheme === 'light' ? 'dark' : 'light')
  }

  const handleChangeApprovalPolicy = (policy: ApprovalPolicy) => {
    setApprovalPolicy(policy)
    void bridge.updateApprovalPolicy({ approvalPolicy: policy }).catch(() => {})
  }

  const openSettings = (section: SettingsSection = 'appearance') => {
    setSettingsSection(section)
    setSettingsPendingJump(null)
    setSettingsOpen(true)
  }

  const closeSettings = () => {
    setSettingsOpen(false)
    setSettingsPendingJump(null)
  }

  const handleSettingsPendingJumpHandled = useCallback(() => {
    setSettingsPendingJump(null)
  }, [])

  const handleSaveSettings = async (patch: Partial<AppSettings> & { apiKey?: string }) => {
    const updated = await bridge.updateSettings(patch)
    setLanguage(updated.language)
    setSettings(updated)
    setApprovalPolicy(updated.defaultApprovalPolicy)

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
          setSelectedLocalFiles([])
          setSelectedHostIds([])
          navigate({ nav: 'chat', projectId: null, threadId: null })
        }
        for (const thread of staleThreads) {
          void bridge.updateThread(thread.id, { isArchived: true, isPinned: false })
        }
      }
    }
  }

  const handleUpdateScheduledTasks = async (scheduledTasks: ScheduledTask[]) => {
    const updated = await bridge.updateScheduledTasks(scheduledTasks)
    setSettings(updated)
  }

  const handleCreateProject = async (input: CreateProjectInput) => {
    const threadToMove = projectThreadToMoveId
      ? threads.find(
          (thread) => thread.id === projectThreadToMoveId && thread.projectId === null
        ) ?? null
      : null
    const created = await bridge.createProject(input)
    let attachedThread: ThreadRecord | null = null
    let resolvedProject = created
    if (threadToMove) {
      const moved = await bridge.moveThreadsToProject({
        threadIds: [threadToMove.id],
        projectId: created.id
      })
      attachedThread = moved?.threads.find((thread) => thread.id === threadToMove.id) ?? null
      resolvedProject =
        moved?.projects.find((project) => project.id === created.id) ?? created
    }
    setProjects((prev) => [resolvedProject, ...prev])
    setProjectThreadToMoveId(null)
    if (attachedThread) {
      const movedThread = attachedThread
      setThreads((prev) =>
        prev.map((thread) => (thread.id === movedThread.id ? movedThread : thread))
      )
      setSelectedLocalDirs(movedThread.localDirs)
      setSelectedLocalFiles(movedThread.localFiles)
      setSelectedHostIds(movedThread.hostIds)
      navigate({ nav: 'chat', projectId: created.id, threadId: movedThread.id })
      return
    }
    setSelectedLocalDirs(created.localDirs)
    setSelectedLocalFiles(created.localFiles)
    setSelectedHostIds(created.hostIds)
    navigate({ nav: 'chat', projectId: created.id, threadId: null })
  }

  const handleOpenSaveAsProject = () => {
    setEditingProjectId(null)
    setProjectThreadToMoveId(
      activeThread && activeThread.projectId === null ? activeThread.id : null
    )
    setProjectModalSeed({
      localDirs: [...selectedLocalDirs],
      localFiles: [...selectedLocalFiles],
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
    const result = await bridge.deleteProject(projectId)
    if (!result.deleted) return result
    setProjects((prev) => prev.filter((p) => p.id !== projectId))
    if (activeProjectId === projectId) {
      navigate({ nav: 'chat', projectId: null, threadId: activeThreadId })
    }
    return result
  }

  const openSessionHostPicker = (onConfirmed?: (pickedAliases: string[]) => void) => {
    hostPickerConfirmedRef.current = typeof onConfirmed === 'function' ? onConfirmed : null
    setHostPickerMode('session')
    setHostPickerSeedIds(selectedHostIds)
    setHostPickerOpen(true)
  }

  const openProjectHostPicker = (currentIds: string[]) => {
    setHostPickerMode('project')
    setHostPickerSeedIds(currentIds)
    setHostPickerOpen(true)
  }

  const openScheduledHostPicker = (
    currentIds: string[],
    onConfirmed: (hostIds: string[]) => void
  ) => {
    scheduledHostPickerConfirmedRef.current = onConfirmed
    setHostPickerMode('scheduled')
    setHostPickerSeedIds(currentIds)
    setHostPickerOpen(true)
  }

  const handleSaveProjectSettings = async (
    projectId: string,
    patch: {
      name: string
      prompt?: string
      customCommands?: ProjectCustomCommand[]
      localDirs: string[]
      localFiles: string[]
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
              localFiles: updated.localFiles,
              hostIds: updated.hostIds,
              hostAccountScope: updated.hostAccountScope
            }
          : t
      )
    )
    if (activeProjectId === projectId) {
      setSelectedLocalDirs(updated.localDirs)
      setSelectedLocalFiles(updated.localFiles)
      setSelectedHostIds(updated.hostIds)
    }
    if (updated.hostIds.length > 0) {
      void touchHosts(updated.hostIds)
    }
  }

  const syncContextToActiveSession = useCallback(
    async (nextDirs: string[], nextHosts: string[], nextFiles: string[]) => {
      if (!activeThreadId && !activeProjectId) return
      pendingContextMutationRef.current += 1
      try {
        if (activeThreadId) {
          setThreads((prev) =>
            prev.map((t) =>
              t.id === activeThreadId
                ? {
                    ...t,
                    localDirs: nextDirs,
                    localFiles: nextFiles,
                    hostIds: nextHosts
                  }
                : t
            )
          )
          const updated = await bridge.updateThread(activeThreadId, {
            localDirs: nextDirs,
            localFiles: nextFiles,
            hostIds: nextHosts
          })
          if (updated) {
            setThreads((prev) =>
              prev.map((t) => (t.id === activeThreadId ? { ...t, ...updated } : t))
            )
          }
          return
        }
        if (!activeProjectId) return
        const updated = await bridge.updateProject(activeProjectId, {
          localDirs: nextDirs,
          localFiles: nextFiles,
          hostIds: nextHosts
        })
        if (updated) {
          setProjects((prev) => prev.map((p) => (p.id === activeProjectId ? updated : p)))
        }
      } finally {
        pendingContextMutationRef.current = Math.max(0, pendingContextMutationRef.current - 1)
      }
    },
    [activeThreadId, activeProjectId, bridge]
  )

  const handleNewProjectThread = (projectId: string) => {
    const project = projects.find((p) => p.id === projectId)
    if (!project) return
    setDraftModelSelections((prev) => {
      const draftKey = `draft:${projectId}`
      if (!(draftKey in prev)) return prev
      const next = { ...prev }
      delete next[draftKey]
      return next
    })
    setSelectedLocalDirs(project.localDirs)
    setSelectedLocalFiles(project.localFiles)
    setSelectedHostIds(project.hostIds)
    navigate({ nav: 'chat', projectId, threadId: null })
    setComposerFocusSignal((value) => value + 1)
  }

  const handleStartTempChat = useCallback(() => {
    if (!activeThreadIdRef.current) {
      if (
        activeDrawerTabsRef.current.some(
          (tab) =>
            tab.kind === 'terminal' &&
            countLocalTerminalSessions(
              getTerminalWorkspaceKey('session', tab.id)
            ) > 0
        )
      ) {
        setDraftLeaveDialogOpen(true)
        return
      }
      cleanupCurrentDraftDrawer()
    }
    resetDraftContextAndNavigate()
  }, [cleanupCurrentDraftDrawer, resetDraftContextAndNavigate])

  const handleRequestStartTempChat = useCallback(() => {
    if (!activeThreadIdRef.current) {
      const hasDraftResources =
        selectedLocalDirsRef.current.length > 0 ||
        selectedLocalFilesRef.current.length > 0 ||
        selectedHostIdsRef.current.length > 0
      const hasLocalTerminal = activeDrawerTabsRef.current.some(
        (tab) =>
          tab.kind === 'terminal' &&
          countLocalTerminalSessions(getTerminalWorkspaceKey('session', tab.id)) > 0
      )
      if (hasDraftResources || hasLocalTerminal) {
        setDraftLeaveDialogOpen(true)
        return
      }
    }
    handleStartTempChat()
  }, [handleStartTempChat])

  const handleKeepDraftAndStartNew = async () => {
    setDraftLeaveDialogOpen(false)
    try {
      await createThreadFromDraft({
        title: translate("未命名操作会话"),
        navigateToThread: false
      })
    } catch {
      return
    }
    resetDraftContextAndNavigate()
  }

  const handleDiscardDraftAndStartNew = () => {
    setDraftLeaveDialogOpen(false)
    cleanupCurrentDraftDrawer()
    resetDraftContextAndNavigate()
  }

  const handleAddLocalDir = (dirPath: string) => {
    if (selectedLocalDirs.includes(dirPath)) return
    const nextDirs = [...selectedLocalDirs, dirPath]
    setSelectedLocalDirs(nextDirs)
    void syncContextToActiveSession(nextDirs, selectedHostIds, selectedLocalFiles)
  }

  const handleRemoveLocalDir = (dirPath: string) => {
    const nextDirs = selectedLocalDirs.filter((d) => d !== dirPath)
    setSelectedLocalDirs(nextDirs)
    void syncContextToActiveSession(nextDirs, selectedHostIds, selectedLocalFiles)
  }

  const handleAddLocalFiles = (filePaths: string[]) => {
    const additions = filePaths.filter(
      (filePath, index) =>
        filePath.trim().length > 0 &&
        !selectedLocalFiles.includes(filePath) &&
        filePaths.indexOf(filePath) === index
    )
    if (additions.length === 0) return
    const nextFiles = [...selectedLocalFiles, ...additions]
    setSelectedLocalFiles(nextFiles)
    void syncContextToActiveSession(selectedLocalDirs, selectedHostIds, nextFiles)
  }

  const handleAddLocalResources = (dirs: string[], files: string[]) => {
    const nextDirs = Array.from(
      new Set([...selectedLocalDirs, ...dirs.filter((dir) => dir.trim().length > 0)])
    )
    const nextFiles = Array.from(
      new Set([
        ...selectedLocalFiles,
        ...files.filter((file) => file.trim().length > 0)
      ])
    )
    if (
      nextDirs.length === selectedLocalDirs.length &&
      nextFiles.length === selectedLocalFiles.length
    ) {
      return
    }
    setSelectedLocalDirs(nextDirs)
    setSelectedLocalFiles(nextFiles)
    void syncContextToActiveSession(nextDirs, selectedHostIds, nextFiles)
  }

  const handleRemoveLocalFile = (filePath: string) => {
    const nextFiles = selectedLocalFiles.filter((file) => file !== filePath)
    setSelectedLocalFiles(nextFiles)
    void syncContextToActiveSession(selectedLocalDirs, selectedHostIds, nextFiles)
  }

  const handleCreateHost = async (input: CreateHostInput) => {
    const created = await bridge.createHost(input)
    setHosts((prev) => [created, ...prev])
    setSelectedAssetHostId(created.id)
    if (hostPickerOpen) {
      setNewlyCreatedHostId(created.id)
    }
  }

  const handleDuplicateHost = (host: HostRecord) => {
    setEditingHostId(null)
    setHostEditorTemplate(host)
    setHostEditorOpen(true)
    setAutoOpenAddHost(false)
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
    setHostEditorTemplate(null)
    setHostEditorOpen(true)
    setAutoOpenAddHost(false)
  }, [])

  const handleOpenEditHost = useCallback((host: HostRecord) => {
    setEditingHostId(host.id)
    setHostEditorTemplate(null)
    setHostEditorOpen(true)
  }, [])

  const handleDeleteHost = async (hostId: string) => {
    await bridge.deleteHost(hostId)
    handleClearHostMetrics(hostId)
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

  const handleMoveHostsToFolder = async (
    hostIds: string[],
    folderId: string | null
  ): Promise<MoveHostsToFolderOutcome> => {
    if (hostIds.length === 0) return { ok: true, movedHostIds: [] }
    try {
      const result = await bridge.moveHostsToFolder({ hostIds, folderId })
      if (!result) {
        return { ok: false, error: translate("移动主机失败：目标目录不存在或已被删除。") }
      }
      if (result.hosts.length > 0) {
        const updatedHosts = new Map(result.hosts.map((host) => [host.id, host]))
        setHosts((prev) => prev.map((host) => updatedHosts.get(host.id) ?? host))
      }
      if (result.folders.length > 0) {
        const updatedFolders = new Map(result.folders.map((folder) => [folder.id, folder]))
        setFolders((prev) => {
          const existingIds = new Set(prev.map((folder) => folder.id))
          const next = prev.map((folder) => updatedFolders.get(folder.id) ?? folder)
          const additions = result.folders.filter((folder) => !existingIds.has(folder.id))
          return additions.length > 0 ? [...next, ...additions] : next
        })
      }
      return {
        ok: true,
        movedHostIds: Array.from(
          new Set(
            result.hosts
              .filter((host) => host.folderId === folderId)
              .map((host) => host.id)
          )
        )
      }
    } catch (error) {
      return {
        ok: false,
        error: translate("移动主机失败：{0}", { 0: error instanceof Error && error.message ? error.message : translate("未知错误") })
      }
    }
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

  const handleGrantTerminalHostInProject = useCallback(
    async (hostId: string) => {
      const threadId = activeThreadIdRef.current
      const projectId =
        activeProjectIdRef.current ??
        (threadId
          ? threadsRef.current.find((thread) => thread.id === threadId)?.projectId ?? null
          : null)
      if (!projectId) return
      const project = projectsRef.current.find((item) => item.id === projectId)
      if (!project) return

      if (!project.hostIds.includes(hostId)) {
        const nextProjectHostIds = [...project.hostIds, hostId]
        const updatedProject = await bridge.updateProject(projectId, {
          hostIds: nextProjectHostIds
        })
        if (!updatedProject) throw new Error(translate("添加项目主机资源失败"))
        setProjects((prev) =>
          prev.map((item) => (item.id === projectId ? updatedProject : item))
        )
      }

      const nextHostIds = Array.from(new Set([...selectedHostIdsRef.current, hostId]))
      setSelectedHostIds(nextHostIds)
      if (threadId) {
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === threadId ? { ...thread, hostIds: nextHostIds } : thread
          )
        )
        const updatedThread = await bridge.updateThread(threadId, { hostIds: nextHostIds })
        if (updatedThread) {
          setThreads((prev) =>
            prev.map((thread) => (thread.id === threadId ? { ...thread, ...updatedThread } : thread))
          )
        }
      }
      await touchHosts([hostId])
    },
    [bridge, touchHosts]
  )

  const handleConfirmHostPicker = (nextHostIds: string[]) => {
    if (hostPickerMode === 'scheduled') {
      const onConfirmed = scheduledHostPickerConfirmedRef.current
      scheduledHostPickerConfirmedRef.current = null
      onConfirmed?.(nextHostIds)
      setHostPickerOpen(false)
      return
    }
    if (hostPickerMode === 'project') {
      setPendingProjectHostIds(nextHostIds)
      setHostPickerOpen(false)
      return
    }
    const addedIds = nextHostIds.filter((id) => !selectedHostIds.includes(id))
    const callbackIds = addedIds.length > 0 ? addedIds : nextHostIds
    const onConfirmed = hostPickerConfirmedRef.current
    hostPickerConfirmedRef.current = null

    setSelectedHostIds(nextHostIds)
    void syncContextToActiveSession(selectedLocalDirs, nextHostIds, selectedLocalFiles)
    if (nextHostIds.length > 0) {
      void touchHosts(nextHostIds)
    }
    setHostPickerOpen(false)

    if (onConfirmed && callbackIds.length > 0) {
      const aliasById = new Map(hosts.map((h) => [h.id, h.alias]))
      const pickedAliases = callbackIds
        .map((id) => aliasById.get(id))
        .filter((alias): alias is string => Boolean(alias))
      if (pickedAliases.length > 0) {
        onConfirmed(pickedAliases)
      }
    }
  }

  const handleSelectAssetHost = (hostId: string) => {
    setSelectedAssetHostId(hostId)
    openTabInStack('asset', 'metrics', { hostId }, { revealDrawer: false })
  }

  const handleViewAssetHostMetrics = (targetHosts: HostRecord[]) => {
    const validHosts = targetHosts.filter(Boolean)
    if (validHosts.length === 0) return
    const primaryHost = validHosts[0]!
    setSelectedAssetHostId(primaryHost.id)
    setMetricHostRevealRequest((prev) => ({
      hostIds: validHosts.map((host) => host.id),
      nonce: (prev?.nonce ?? 0) + 1
    }))
    openTabInStack('asset', 'metrics', { hostId: primaryHost.id }, { revealDrawer: true })
  }

  const handleViewAssetHostAudit = (host: HostRecord) => {
    if (!host) return
    setSelectedAssetHostId(host.id)
    setAuditRecordsRequestNonce((value) => value + 1)
    openTabInStack('asset', 'audit', { hostId: host.id }, { revealDrawer: true })
  }

  const handleConnectAssetHost = (host: HostRecord) => {
    setSelectedAssetHostId(host.id)
    void touchHosts([host.id])
    openTabInStack('asset', 'terminal', {
      hostId: host.id,
      title: host.alias,
      terminalMode: 'remote',
      requestId: createTerminalRequestId()
    })
  }

  const handleCreateHostSession = async (targetHosts: HostRecord[]) => {
    const validHosts = targetHosts.filter(Boolean)
    if (validHosts.length === 0) return
    const hostIds = Array.from(new Set(validHosts.map((host) => host.id)))
    const primaryHost = validHosts[0]!
    const mentions = validHosts.map((host) => `@${host.alias}`).join(' ')
    setSelectedAssetHostId(primaryHost.id)
    void touchHosts(hostIds)
    try {
      const created = await bridge.createThread({
        projectId: null,
        localDirs: [],
        localFiles: [],
        hostIds,
        title:
          validHosts.length > 1
            ? translate("{0} 等 {1} 台主机 会话", { 0: primaryHost.alias, 1: validHosts.length })
            : translate("{0} 会话", { 0: primaryHost.alias }),
        modelId: selectedModelId,
        reasoningEffort: selectedReasoningEffort
      })
      setThreads((prev) => [created, ...prev])
      setMessagesByThread((prev) => ({ ...prev, [created.id]: [] }))
      setSelectedLocalDirs([])
      setSelectedLocalFiles([])
      setSelectedHostIds(hostIds)
      setComposerDraft(`${mentions} `)
      navigate({ nav: 'chat', projectId: created.projectId, threadId: created.id })
      setComposerFocusSignal((value) => value + 1)
    } catch (error) {
      console.error('创建主机会话失败', error)
    }
  }

  const handleOpenHostShell = (hostId: string) => {
    const host = hosts.find((item) => item.id === hostId)
    if (!host) return
    setFocusedSubAgentId(null)
    setSelectedAssetHostId(host.id)
    void touchHosts([host.id])
    openTabInStack('session', 'terminal', {
      hostId: host.id,
      title: host.alias,
      terminalMode: 'remote',
      requestId: createTerminalRequestId()
    })
  }

  const handleAddLocalDirFromDrawer = async () => {
    const picked = await bridge.pickLocalDirectory()
    if (picked) {
      handleAddLocalDir(picked)
    }
  }

  const handleAddLocalFilesFromDrawer = async () => {
    const picked = await bridge.pickLocalFiles()
    if (picked.length > 0) {
      handleAddLocalFiles(picked)
    }
  }

  const handleSelectThread = (threadId: string) => {
    const target = threads.find((t) => t.id === threadId)
    if (target) {
      setSelectedLocalDirs(target.localDirs)
      setSelectedLocalFiles(target.localFiles)
      setSelectedHostIds(target.hostIds)
      if (target.isUnread) {
        setThreads((prev) =>
          prev.map((t) => (t.id === threadId ? { ...t, isUnread: false } : t))
        )
        void bridge.updateThread(threadId, { isUnread: false })
      }
      navigate({ nav: 'chat', projectId: target.projectId, threadId })
      setComposerFocusSignal((value) => value + 1)
    }
  }

  const handleRenameThread = async (threadId: string, title: string) => {
    const updated = await bridge.updateThread(threadId, { title })
    if (!updated) return
    setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, ...updated } : t)))
  }

  const applyThreadUpdates = (
    updates: Array<{ id: string; updated: ThreadRecord | null }>
  ) => {
    const updatedById = new Map(
      updates.flatMap((entry) => (entry.updated ? [[entry.id, entry.updated] as const] : []))
    )
    if (updatedById.size === 0) return
    setThreads((prev) =>
      prev.map((thread) => {
        const updated = updatedById.get(thread.id)
        return updated ? { ...thread, ...updated } : thread
      })
    )
  }

  const handleSetThreadsPinned = async (threadIds: string[], isPinned: boolean) => {
    if (threadIds.length === 0) return
    const idSet = new Set(threadIds)
    setThreads((prev) =>
      prev.map((thread) => (idSet.has(thread.id) ? { ...thread, isPinned } : thread))
    )
    const updates = await Promise.all(
      threadIds.map(async (threadId) => ({
        id: threadId,
        updated: await bridge.updateThread(threadId, { isPinned })
      }))
    )
    applyThreadUpdates(updates)
  }

  const handleSetThreadsUnread = async (threadIds: string[], isUnread: boolean) => {
    if (threadIds.length === 0) return
    const idSet = new Set(threadIds)
    setThreads((prev) =>
      prev.map((thread) => (idSet.has(thread.id) ? { ...thread, isUnread } : thread))
    )
    const updates = await Promise.all(
      threadIds.map(async (threadId) => ({
        id: threadId,
        updated: await bridge.updateThread(threadId, { isUnread })
      }))
    )
    applyThreadUpdates(updates)
  }

  const handleMoveThreadsToProject = async (
    threadIds: string[],
    projectId: string | null
  ) => {
    if (threadIds.length === 0) return
    const idSet = new Set(threadIds)
    setThreads((prev) =>
      prev.map((thread) => (idSet.has(thread.id) ? { ...thread, projectId } : thread))
    )
    if (activeThreadId && idSet.has(activeThreadId)) {
      navigate({ nav: 'chat', projectId, threadId: activeThreadId })
    }
    const result = await bridge.moveThreadsToProject({ threadIds, projectId })
    if (!result) return
    const updatedThreads = new Map(result.threads.map((thread) => [thread.id, thread]))
    setThreads((prev) =>
      prev.map((thread) => updatedThreads.get(thread.id) ?? thread)
    )
    if (result.projects.length > 0) {
      const updatedProjects = new Map(result.projects.map((project) => [project.id, project]))
      setProjects((prev) =>
        prev.map((project) => updatedProjects.get(project.id) ?? project)
      )
    }
  }

  const handleForkThread = async (threadId: string) => {
    const forked = await bridge.forkThread(threadId)
    if (!forked) return
    setThreads((prev) => [forked.thread, ...prev])
    setMessagesByThread((prev) => ({ ...prev, [forked.thread.id]: forked.messages }))
    setSelectedLocalDirs(forked.thread.localDirs)
    setSelectedLocalFiles(forked.thread.localFiles)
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
      const roleLabel = msg.role === 'user' ? translate("用户") : translate("助手")
      const body = msg.parts
        .map((p) => {
          if (p.type === 'text') return p.text
          if (p.type === 'approval-request') return `$ ${p.command}`
          if (p.type === 'user-choice-request') {
            if (p.status === 'answered' && p.answer) {
              return `${p.question}\n→ ${p.isCustom ? translate("{0}：", { 0: p.otherLabel || translate("其他") }) : ''}${p.answer}`
            }
            return p.question
          }
          if (p.type === 'subagent-summary') return p.label
          return ''
        })
        .filter(Boolean)
        .join('\n')
      if (body) lines.push(`## ${roleLabel}`, body, '')
    }
    void navigator.clipboard?.writeText(lines.join('\n').trim())
  }

  const handleExportThread = async (threadId: string) => {
    try {
      const result = await bridge.exportThread(threadId)
      if (!result.ok && !result.canceled) {
        console.error(result.error || translate("导出会话失败"))
      }
    } catch (error) {
      console.error(translate("导出会话失败"), error)
    }
  }

  const handleSetThreadsArchived = async (threadIds: string[], isArchived: boolean) => {
    if (threadIds.length === 0) return
    const idSet = new Set(threadIds)
    setThreads((prev) =>
      prev.map((thread) =>
        idSet.has(thread.id)
          ? { ...thread, isArchived, ...(isArchived ? { isPinned: false } : {}) }
          : thread
      )
    )
    if (isArchived && activeThreadId && idSet.has(activeThreadId)) {
      handleStartTempChat()
    }
    const patch = { isArchived, ...(isArchived ? { isPinned: false } : {}) }
    const updates = await Promise.all(
      threadIds.map(async (threadId) => ({
        id: threadId,
        updated: await bridge.updateThread(threadId, patch)
      }))
    )
    applyThreadUpdates(updates)
  }

  const handleDeleteThreads = async (threadIds: string[]) => {
    if (threadIds.length === 0) return
    const idSet = new Set(threadIds)
    setThreads((prev) => prev.filter((thread) => !idSet.has(thread.id)))
    setMessagesByThread((prev) => {
      const next = { ...prev }
      for (const threadId of threadIds) {
        delete next[threadId]
      }
      return next
    })
    if (activeThreadId && idSet.has(activeThreadId)) {
      handleStartTempChat()
    }
    await Promise.all(threadIds.map((threadId) => bridge.deleteThread(threadId)))
  }

  const persistSessionModelSelection = async (selection: {
    modelId: string
    reasoningEffort: ReasoningEffort
  }) => {
    if (activeThreadId) {
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === activeThreadId ? { ...thread, ...selection } : thread
        )
      )
      const updated = await bridge.updateThread(activeThreadId, selection)
      if (updated) {
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === activeThreadId &&
            thread.modelId === selection.modelId &&
            thread.reasoningEffort === selection.reasoningEffort
              ? { ...thread, modelChanges: updated.modelChanges }
              : thread
          )
        )
      }
      return
    }

    setDraftModelSelections((prev) => ({
      ...prev,
      [sessionKey]: {
        ...selection,
        modelChanges: recordModelChange(prev[sessionKey] ?? {}, selection, settings, 0)
      }
    }))
  }

  const handleChangeModel = (nextModelId: string) => {
    const nextModel = models.find((model) => model.id === nextModelId)
    if (!nextModel || nextModelId === selectedModelId) return
    const nextEffort = resolveReasoningEffortForModel(nextModel, selectedReasoningEffort)
    void persistSessionModelSelection({
      modelId: nextModelId,
      reasoningEffort: nextEffort
    })
  }

  const handleChangeReasoningEffort = (nextEffort: ReasoningEffort) => {
    if (!selectedModelId) return
    const resolvedEffort = resolveReasoningEffortForModel(selectedModel, nextEffort)
    const alreadyStored = activeThread
      ? activeThread.modelId === selectedModelId &&
        activeThread.reasoningEffort === resolvedEffort
      : draftModelSelection?.modelId === selectedModelId &&
        draftModelSelection?.reasoningEffort === resolvedEffort
    if (alreadyStored) {
      return
    }
    void persistSessionModelSelection({
      modelId: selectedModelId,
      reasoningEffort: resolvedEffort
    })
  }

  const handleSendMessage = async (
    contentOverride?: string,
    activeModes?: ComposerMode[],
    images?: ImageAttachmentInput[],
    editMessageId?: string,
    mode?: 'steer' | 'queue'
  ) => {
    const trimmed = (contentOverride ?? composerDraft).trim()
    const messageImages = images ?? []
    if ((!trimmed && messageImages.length === 0) || isSending) return
    setIsSending(true)
    setComposerDraft('')

    try {
      const parsed = parseComposerInput(
        trimmed,
        hosts,
        selectedLocalDirs,
        activeModes ?? [],
        [],
        selectedLocalFiles,
        activeProject?.customCommands ?? []
      )
      const effectiveHostIds = Array.from(
        new Set([...selectedHostIds, ...parsed.mentionedHostIds])
      )
      const effectiveLocalFiles = Array.from(
        new Set([...selectedLocalFiles, ...parsed.mentionedLocalFiles])
      )
      if (effectiveHostIds.length > 0) {
        void touchHosts(effectiveHostIds)
      }
      if (editMessageId) {
        if (!activeThreadId) return
        const edited = await bridge.editAndResendMessage({
          threadId: activeThreadId,
          messageId: editMessageId,
          content: trimmed,
          images: messageImages.length > 0 ? messageImages : undefined,
          localDirs: selectedLocalDirs,
          localFiles: effectiveLocalFiles,
          hostIds: effectiveHostIds,
          hostAccountScope: effectiveHostAccountScope,
          approvalPolicy,
          modelId: selectedModelId,
          reasoningEffort: selectedReasoningEffort,
          activeModes
        })
        setThreads((prev) =>
          prev.map((thread) => (thread.id === edited.thread.id ? edited.thread : thread))
        )
        setEnteringMessageId(edited.userMessage.id)
        window.setTimeout(() => {
          setEnteringMessageId((current) =>
            current === edited.userMessage.id ? null : current
          )
        }, 420)
        setMessagesByThread((prev) => ({
          ...prev,
          [edited.thread.id]: edited.messages
        }))
        return
      }
      let threadId = activeThreadId
      if (!threadId) {
        const title = trimmed
          ? deriveThreadTitleFromPrompt(
              trimmed,
              hosts,
              selectedLocalDirs,
              activeProject?.customCommands ?? []
            )
          : translate("图片分析")
        const created = await bridge.createThread({
          projectId: activeProjectId,
          localDirs: selectedLocalDirs,
          localFiles: effectiveLocalFiles,
          hostIds: effectiveHostIds,
          hostAccountScope: effectiveHostAccountScope,
          title,
          ...draftSelection
        })
        setThreads((prev) => [created, ...prev])
        setMessagesByThread((prev) => ({ ...prev, [created.id]: [] }))
        setDraftModelSelections((prev) => {
          if (!(sessionKey in prev)) return prev
          const next = { ...prev }
          delete next[sessionKey]
          return next
        })
        threadId = created.id
        migrateSessionDrawer(sessionKey, created.id)
        setBrowserHistory((prev) => migrateBrowserHistoryContext(prev, sessionKey, created))
        navigate({ nav: 'chat', projectId: activeProjectId, threadId })
      } else if (activeThread && (!activeThread.modelId || !activeThread.reasoningEffort)) {
        const selection = {
          modelId: selectedModelId,
          reasoningEffort: selectedReasoningEffort
        }
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === activeThread.id ? { ...thread, ...selection } : thread
          )
        )
        void bridge.updateThread(activeThread.id, selection)
      }

      const targetThreadId = threadId
      const sent = await bridge.sendMessage({
        mode,
        threadId,
        content: trimmed,
        images: messageImages.length > 0 ? messageImages : undefined,
        localDirs: selectedLocalDirs,
        localFiles: effectiveLocalFiles,
        hostIds: effectiveHostIds,
        hostAccountScope: effectiveHostAccountScope,
        approvalPolicy,
        modelId: selectedModelId,
        reasoningEffort: selectedReasoningEffort,
        activeModes
      })

      if ('pending' in sent) return
      const { userMessage, assistantMessage } = sent
      setMessagesByThread((prev) => ({
        ...prev,
        [targetThreadId]: [...(prev[targetThreadId] ?? []), userMessage, assistantMessage]
      }))
      setEnteringMessageId(userMessage.id)
      window.setTimeout(() => {
        setEnteringMessageId((current) => (current === userMessage.id ? null : current))
      }, 420)
    } finally {
      setIsSending(false)
    }
  }

  const handleStopExecution = async () => {
    if (!activeThreadId) return { ok: false }
    return bridge.stopAgent({ threadId: activeThreadId })
  }

  const handleResumeExecution = async (activeModes?: ComposerMode[]) => {
    if (!activeThreadId || isSending) return
    const targetThreadId = activeThreadId
    const threadMessages = messagesByThread[targetThreadId] ?? []
    const lastUserMessage = [...threadMessages]
      .reverse()
      .find((message) => message.role === 'user')
    if (!lastUserMessage) return
    const lastUserContent = lastUserMessage.parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim()

    setIsSending(true)
    try {
      const sent = await bridge.sendMessage({
        threadId: targetThreadId,
        content: lastUserContent,
        localDirs: selectedLocalDirs,
        localFiles: selectedLocalFiles,
        hostIds: selectedHostIds,
        hostAccountScope: effectiveHostAccountScope,
        approvalPolicy,
        modelId: selectedModelId,
        reasoningEffort: selectedReasoningEffort,
        activeModes,
        resume: true
      })
      if ('pending' in sent || !sent.resumed) return
      const { assistantMessage } = sent
      setMessagesByThread((prev) => ({
        ...prev,
        [targetThreadId]: [...(prev[targetThreadId] ?? []), assistantMessage]
      }))
    } finally {
      setIsSending(false)
    }
  }

  const handleDecideApproval = async (
    messageId: string,
    toolCallId: string,
    decision: 'approve' | 'reject',
    rejectionReason?: string,
    overrideThreadId?: string
  ) => {
    const targetThreadId = overrideThreadId ?? activeThreadId
    if (!targetThreadId) return
    const result = await bridge.decideApproval({
      threadId: targetThreadId,
      messageId,
      toolCallId,
      decision,
      rejectionReason
    })
    if (!result.accepted) return
  }

  const handleDecideApprovals = async (
    items: Array<{ messageId: string; toolCallId: string }>,
    decision: 'approve' | 'reject',
    rejectionReason?: string
  ) => {
    if (!activeThreadId || items.length === 0) return
    await Promise.all(
      items.map((item) =>
        handleDecideApproval(item.messageId, item.toolCallId, decision, rejectionReason, activeThreadId)
      )
    )
  }

  const handleRespondUserChoice = async (
    messageId: string,
    toolCallId: string,
    payload: UserChoiceResponsePayload
  ): Promise<UserChoiceResponseResult> => {
    if (!activeThreadId) {
      return { accepted: false, error: translate("当前没有活动会话。") }
    }
    return bridge.respondUserChoice({
      threadId: activeThreadId,
      messageId,
      toolCallId,
      ...payload
    })
  }

  const handleRespondSecret = async (
    messageId: string,
    toolCallId: string,
    payload: SecretResponsePayload
  ): Promise<SecretResponseResult> => {
    if (!activeThreadId) {
      return { accepted: false, error: translate("当前没有活动会话。") }
    }
    return bridge.respondSecret({
      threadId: activeThreadId,
      messageId,
      toolCallId,
      ...payload
    })
  }

  const handleDecideAuditApproval = async (
    entry: AuditLogEntry,
    decision: 'approve' | 'reject',
    rejectionReason?: string
  ) => {
    if (entry.threadId && entry.messageId && entry.toolCallId) {
      await handleDecideApproval(entry.messageId, entry.toolCallId, decision, rejectionReason, entry.threadId)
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
              summary: decision === 'approve' ? item.command : translate("已拒绝: {0}", { 0: item.command }),
              outputPreview:
                decision === 'approve'
                  ? translate("已批准并在后台完成执行。")
                  : rejectionSummary(rejectionReason)
            }
          : item
      )
    )
  }

  const handleToggleSubAgentPause = async (runId: string) => {
    const updatedRun = await bridge.toggleSubAgentPause(runId)
    if (updatedRun) {
      setSubAgents((prev) => {
        const index = prev.findIndex((item) => item.id === updatedRun.id)
        if (index === -1) return [updatedRun, ...prev]
        const next = prev.slice()
        next[index] = updatedRun
        return next
      })
    }
    return updatedRun
  }

  const activeMessages = activeThreadId ? messagesByThread[activeThreadId] ?? [] : []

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
        setSelectedLocalFiles(targetThread.localFiles)
        setSelectedHostIds(targetThread.hostIds)
        return
      }
    }
    if (entry.projectId) {
      const targetProject = projects.find((p) => p.id === entry.projectId)
      if (targetProject) {
        setSelectedLocalDirs(targetProject.localDirs)
        setSelectedLocalFiles(targetProject.localFiles)
        setSelectedHostIds(targetProject.hostIds)
        return
      }
    }
    if (entry.nav === 'chat') {
      setSelectedLocalDirs([])
      setSelectedLocalFiles([])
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

  const scopedResourceAuthorizations = useMemo(() => {
    const scopeThreadId = activeThreadId ?? 'draft'
    const result: SessionResourceAuthorization[] = []
    const seen = new Set<string>()
    const add = (
      kind: SessionResourceAuthorization['kind'],
      resourceId: string,
      source: SessionResourceAuthorization['source'],
      expiresAt?: number
    ) => {
      const key = `${kind}\u0000${resourceId}`
      if (seen.has(key)) return
      seen.add(key)
      result.push({
        threadId: scopeThreadId,
        kind,
        resourceId,
        source,
        ...(expiresAt !== undefined ? { expiresAt } : {})
      })
    }

    const hostIds = Array.from(
      new Set(activeThreadId ? (activeThread?.hostIds ?? selectedHostIds) : selectedHostIds)
    )
    const primaryHostIds = new Set(hostIds)
    const expandedHostIds = getHostIdsWithJumpDependencies(hosts, hostIds)
    for (const hostId of expandedHostIds) {
      add('host', hostId, primaryHostIds.has(hostId) ? 'granted' : 'jump-dependency')
    }

    const localDirs = Array.from(
      new Set(
        activeThreadId
          ? (activeThread?.localDirs ?? selectedLocalDirs)
          : selectedLocalDirs
      )
    )
    const localFiles = Array.from(
      new Set(
        activeThreadId
          ? (activeThread?.localFiles ?? selectedLocalFiles)
          : selectedLocalFiles
      )
    )
    for (const dir of localDirs) add('directory', dir, 'granted')
    for (const file of localFiles) add('file', file, 'granted')

    if (activeThreadId) {
      if (localDirs.length === 0 && sessionTempDir) {
        add('directory', sessionTempDir, 'session-temp')
      }
      for (const entry of resourceAuthorizations) {
        if (entry.threadId !== activeThreadId) continue
        add(entry.kind, entry.resourceId, entry.source, entry.expiresAt)
      }
    }
    return result
  }, [
    activeThreadId,
    activeThread,
    selectedLocalDirs,
    selectedLocalFiles,
    selectedHostIds,
    sessionTempDir,
    resourceAuthorizations,
    hosts
  ])

  const scopedSessionHosts = useMemo(() => {
    return hosts.filter((h) => selectedHostIds.includes(h.id))
  }, [hosts, selectedHostIds])

  menuActionRef.current = (action) => {
    switch (action) {
      case 'new-chat':
        handleRequestStartTempChat()
        break
      case 'new-project':
        setEditingProjectId(null)
        setProjectThreadToMoveId(null)
        setProjectModalSeed({ localDirs: [], localFiles: [], hostIds: [] })
        setProjectModalOpen(true)
        break
      case 'open-settings':
        openSettings()
        break
      case 'toggle-sidebar':
        if (leftVisible) setSidebarOpen(false)
        else openLeftDocked()
        break
      case 'toggle-drawer':
        if (isDrawerFullscreen) {
          setDrawerFullscreen(false)
          setDrawerOpen(false)
        } else if (supportsRightDrawer) {
          if (drawerOpen) setDrawerOpen(false)
          else openRightDocked()
        }
        break
      case 'toggle-theme':
        void handleToggleTheme()
        break
      case 'about':
        window.dispatchEvent(new Event('ggterm:show-about'))
        break
      case 'check-updates':
        window.dispatchEvent(new Event('ggterm:check-updates'))
        break
    }
  }

  const titleBar = (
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
      onNewChat={handleRequestStartTempChat}
      onNewProject={() => {
        setEditingProjectId(null)
        setProjectModalSeed({ localDirs: [], localFiles: [], hostIds: [] })
        setProjectModalOpen(true)
      }}
      onOpenSettings={() => openSettings()}
      theme={effectiveTheme}
      onToggleTheme={() => void handleToggleTheme()}
      drawerOpen={visibleRightDrawer}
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
  )

  return (
    <LocalFileActionsProvider
      localDirs={selectedLocalDirs}
      sessionTempDir={sessionTempDir}
      knownHosts={hosts}
      onOpenHostShell={handleOpenHostShell}
      onBeforeSideEffect={ensureDraftThreadForActivity}
    >
      <div
        onDoubleClick={isElectronDarwin ? undefined : (event) => {
          if (windowDragRegion(event.target)) bridge.windowToggleMaximize()
        }}
        className={`flex h-dvh w-screen flex-col overflow-hidden bg-[var(--sidebar-glass-bg)] text-[var(--ink-primary)] ${
          isElectronDarwin ? 'mac-window' : ''
        }`}
      >
        <WorkspaceLayout
          integratedTitleBar={isElectronDarwin}
          layout={layout}
          drawerOpen={visibleRightDrawer}
          drawerFullscreen={isDrawerFullscreen}
          resizingSidebar={isResizingSidebar && !sidebarSnapAnimating}
          resizingDrawer={isResizingDrawer && !drawerSnapAnimating}
          drawerSnapAnimating={drawerSnapAnimating}
          onResizeSidebar={() => {
            resizingSidebarRef.current = true
            sidebarDragCollapsedRef.current = false
            setIsResizingSidebar(true)
          }}
          onResizeDrawer={() => {
            resizingRef.current = true
            dragFullscreenRef.current = false
            dragCollapsedRef.current = false
            setIsResizingDrawer(true)
          }}
          onResetDrawer={() => setPreferredDrawerWidth(null)}
          titleBar={titleBar}
          sidebar={
            settingsOpen ? (
              <SettingsSidebar
                integratedTitleBar={isElectronDarwin}
                activeSection={settingsSection}
                onSelectSection={(section) => {
                  setSettingsPendingJump(null)
                  setSettingsSection(section)
                }}
                onJumpToSetting={(section, name) => {
                  setSettingsSection(section)
                  setSettingsPendingJump({ section, name })
                }}
                onClose={closeSettings}
              />
            ) : (
              <LeftSidebar
              integratedTitleBar={isElectronDarwin}
              activeNav={activeNav}
              activeProjectId={activeProjectId}
              activeThreadId={activeThreadId}
              projects={projects}
              threads={threads}
              hosts={hosts}
              messagesByThread={messagesByThread}
              pendingApprovalProjectIds={pendingApprovalProjectIds}
              pendingApprovalThreadIds={pendingApprovalThreadIds}
              runningThreadIds={runningThreadIds}
              backgroundTaskCounts={backgroundTasksByThread}
              activityView={activityView}
              theme={settings.theme}
              onSelectNav={(nav) => {
                setAutoOpenAddHost(false)
                setDrawerFullscreen(false)
                navigate({ nav, projectId: activeProjectId, threadId: activeThreadId })
              }}
              onStartTempChat={handleRequestStartTempChat}
              onNewProjectThread={handleNewProjectThread}
              onEditProject={(projectId) => {
                setEditingProjectId(projectId)
                setProjectThreadToMoveId(null)
                setProjectModalSeed({ localDirs: [], localFiles: [], hostIds: [] })
                setProjectModalOpen(true)
              }}
              onOpenCreateProject={() => {
                setEditingProjectId(null)
                setProjectThreadToMoveId(null)
                setProjectModalSeed({ localDirs: [], localFiles: [], hostIds: [] })
                setProjectModalOpen(true)
              }}
              onToggleProjectPin={(id) => void handleToggleProjectPin(id)}
              onSetProjectArchived={(id, archived) => void handleSetProjectArchived(id, archived)}
              onDeleteProject={handleDeleteProject}
              onSelectThread={handleSelectThread}
              onRenameThread={(id, title) => void handleRenameThread(id, title)}
              onSetThreadsPinned={(ids, pinned) => void handleSetThreadsPinned(ids, pinned)}
              onSetThreadsUnread={(ids, unread) => void handleSetThreadsUnread(ids, unread)}
              onMoveThreadsToProject={(ids, pid) => void handleMoveThreadsToProject(ids, pid)}
              onForkThread={(id) => void handleForkThread(id)}
              onExportThread={(id) => void handleExportThread(id)}
              onCopyThreadTitle={handleCopyThreadTitle}
              onCopyThreadTranscript={handleCopyThreadTranscript}
              onSetThreadsArchived={(ids, archived) => void handleSetThreadsArchived(ids, archived)}
              onDeleteThreads={(ids) => void handleDeleteThreads(ids)}
              onToggleActivityView={() => setActivityView((prev) => !prev)}
              onChangeTheme={(theme) => void handleChangeTheme(theme)}
              onOpenSettings={() => openSettings()}
              />
            )
          }
          drawer={
            <RightDrawer
              integratedTitleBar={isElectronDarwin}
              contextMode={isHostsView ? 'asset' : 'session'}
              sessionKey={isHostsView ? `asset:${selectedAssetHost?.id ?? 'none'}` : sessionKey}
              tabs={activeDrawerTabs}
              activeTabId={activeDrawerTabId}
              allBrowserTabs={allBrowserTabs}
              agentBrowserTabIds={agentBrowserTabIds}
              onSyncAgentBrowserControl={(tabId, locked) => {
                setAgentBrowserTabIds((previous) => {
                  const has = previous.has(tabId)
                  if (locked === has) return previous
                  const next = new Set(previous)
                  if (locked) next.add(tabId)
                  else next.delete(tabId)
                  return next
                })
              }}
              recentBrowserUrls={recentBrowserUrls}
              browserHistory={browserHistory}
              browserFavorites={browserFavorites}
              browserDownloads={browserDownloads}
              browserPasswordDisabledOrigins={settings.browserPasswordDisabledOrigins}
              onToggleBrowserFavorite={handleToggleBrowserFavorite}
              onClearBrowserHistory={handleClearBrowserHistory}
              isOpen={visibleRightDrawer}
              isFullscreen={isDrawerFullscreen}
              revealFlashNonce={drawerRevealFlashNonce}
              sessionLocalDirs={selectedLocalDirs}
              sessionLocalFiles={selectedLocalFiles}
              scopedHosts={isHostsView ? hosts : scopedSessionHosts}
              allHosts={hosts}
              folders={folders}
              selectedAssetHost={selectedAssetHost}
              metricsByHost={metricsByHost}
              metricSamplingHostIds={metricSamplingHostIds}
              metricErrorsByHost={metricErrorsByHost}
              metricHostRevealRequest={metricHostRevealRequest}
              onMetricHostRevealRequestHandled={(nonce) =>
                setMetricHostRevealRequest((prev) =>
                  prev?.nonce === nonce ? null : prev
                )
              }
              onSampleHostMetrics={handleSampleHostMetrics}
              onClearHostMetrics={handleClearHostMetrics}
              subAgents={isHostsView ? assetHostSubAgents : scopedSubAgents}
              focusedSubAgentId={isHostsView ? null : focusedSubAgentId}
              onOpenSubAgentConversation={handleOpenSubAgentConversation}
              onCloseSubAgentConversation={handleCloseSubAgentConversation}
              auditLogs={isHostsView ? assetHostAuditLogs : scopedAuditLogs}
              auditScope={
                isHostsView
                  ? { hostId: selectedAssetHost?.id ?? null }
                  : { threadId: activeThreadId }
              }
              auditRecordsRequestNonce={auditRecordsRequestNonce}
              resourceAuthorizations={isHostsView ? [] : scopedResourceAuthorizations}
              auditFocusRequest={isHostsView ? null : auditFocusRequest}
              onAuditFocusRequestHandled={(nonce) =>
                setAuditFocusRequest((prev) => (prev?.nonce === nonce ? null : prev))
              }
              onBeforeSideEffect={ensureDraftThreadForActivity}
              onSelectTab={handleSelectDrawerTab}
              onCloseTab={handleCloseTab}
              onCloseOtherTabs={handleCloseOtherDrawerTabs}
              onCloseTabsToRight={handleCloseDrawerTabsToRight}
              onCloseAllTabs={handleCloseAllDrawerTabs}
              onAddNewTab={handleAddNewTab}
              onReorderTab={handleReorderDrawerTab}
              onDuplicateTab={handleDuplicateDrawerTab}
              onOpenToolInTab={openDrawerTab}
              onUpdateTabUrl={handleUpdateTabUrl}
              onUpdateTabFavicon={updateDrawerTabFavicon}
              onUpdateTabTitle={updateDrawerTabTitle}
              onToggleFullscreen={() => {
                if (layout.compact) setDrawerOpen(false)
                triggerDrawerSnapAnimation()
                setDrawerFullscreen(!isDrawerFullscreen)
              }}
              onCollapseDrawer={() => {
                setDrawerFullscreen(false)
                setDrawerOpen(false)
              }}
              onToggleSubAgentPause={handleToggleSubAgentPause}
              onAddLocalDir={() => void handleAddLocalDirFromDrawer()}
              onAddLocalFiles={() => void handleAddLocalFilesFromDrawer()}
              onRemoveLocalDir={handleRemoveLocalDir}
              onRemoveLocalFile={handleRemoveLocalFile}
              onOpenHostPicker={openSessionHostPicker}
              backgroundTasks={sessionBackgroundTasks}
              projectId={
                isHostsView ? null : activeThread?.projectId ?? activeProjectId
              }
              projectHostIds={
                isHostsView
                  ? []
                  : projects.find(
                      (project) =>
                        project.id === (activeThread?.projectId ?? activeProjectId)
                    )?.hostIds ?? []
              }
              onAddHostToProject={handleGrantTerminalHostInProject}
            />
          }
        >
          {settingsOpen ? (
            <SettingsContent
              integratedTitleBar={isElectronDarwin}
              settings={settings}
              activeSection={settingsSection}
              pendingJump={settingsPendingJump}
              onPendingJumpHandled={handleSettingsPendingJumpHandled}
              models={modelPresets}
              onSave={handleSaveSettings}
              onGetStoredApiKey={() => bridge.getStoredApiKey()}
              onDiscoverModels={(input) => bridge.discoverModels(input)}
              onScanSkills={() => bridge.scanSkills()}
              onCreateSkill={(input) => bridge.createSkill(input)}
              onUpdateSkill={(input) => bridge.updateSkill(input)}
              onReadSkill={(path) => bridge.readSkill(path)}
              onTestMcpServer={(config) => bridge.testMcpServer(config)}
              onGetMcpGatewayStatus={() => bridge.getMcpGatewayStatus()}
              onPickDirectory={() => bridge.pickLocalDirectory()}
              browserHistoryCount={browserHistory.length}
              onClearBrowserHistory={handleClearBrowserHistory}
              onClearBrowserCache={bridge.clearBrowserCache}
              onListBrowserCredentials={bridge.listBrowserCredentials}
              onSaveBrowserCredential={bridge.saveBrowserCredential}
              onDeleteBrowserCredential={bridge.deleteBrowserCredential}
            />
          ) : isChatView ? (
            <CenterStage
              activeProject={activeProject}
              activeThread={activeThread}
              integratedTitleBar={isElectronDarwin}
              contextUsageProfile={
                contextUsageProfileState?.key === contextUsageKey
                  ? contextUsageProfileState.profile
                  : null
              }
              messages={activeMessages}
              enteringMessageId={enteringMessageId}
              hosts={hosts}
              folders={folders}
              sessionTabs={activeDrawerTabs}
              subAgents={scopedSubAgents}
              auditLogs={scopedAuditLogs}
              hasPendingApproval={
                activeThreadId ? pendingApprovalThreadIds.has(activeThreadId) : false
              }
              selectedLocalDirs={selectedLocalDirs}
              selectedLocalFiles={selectedLocalFiles}
              selectedHostIds={selectedHostIds}
              approvalPolicy={approvalPolicy}
              models={models}
              selectionChanges={activeThread?.modelChanges ?? draftModelSelection?.modelChanges}
              selectedModelId={selectedModelId}
              reasoningEffort={selectedReasoningEffort}
              composerDraft={composerDraft}
              composerFocusSignal={composerFocusSignal}
              sendShortcut={settings.sendShortcut}
              spellCheck={settings.spellCheck}
              showContextUsage={settings.showContextUsage}
              sidebarCollapsed={!leftVisible}
              drawerCollapsed={!drawerOpen}
              hasUnseenDrawerTab={hasUnseenDrawerTab}
              hasActiveLocalShell={hasActiveLocalShell}
              hasActiveBackgroundTasks={hasActiveBackgroundTasks}
              isSending={isSending}
              onStopExecution={handleStopExecution}
              onResumeExecution={handleResumeExecution}
              onExpandSidebar={openLeftDocked}
              onToggleDrawer={openRightDocked}
              onOpenSaveAsProject={handleOpenSaveAsProject}
              onComposerDraftChange={setComposerDraft}
              onAddLocalDir={handleAddLocalDir}
              onAddLocalFiles={handleAddLocalFiles}
              onAddLocalResources={handleAddLocalResources}
              onPickLocalDir={() => bridge.pickLocalDirectory()}
              onPickLocalFiles={() => bridge.pickLocalFiles()}
              onOpenHostPicker={openSessionHostPicker}
              onFetchUrlTitle={(url) => bridge.fetchUrlTitle(url)}
              onOpenUrl={(url) => openDrawerTab('browser', { url })}
              onOpenHostShell={handleOpenHostShell}
              onChangeApprovalPolicy={handleChangeApprovalPolicy}
              onChangeModel={handleChangeModel}
              onChangeReasoningEffort={handleChangeReasoningEffort}
              pendingMessages={activeThreadId ? pendingByThread[activeThreadId] : undefined}
              onPendingAction={(id, action, content) => {
                if (activeThreadId) void bridge.pendingAction(activeThreadId, id, action, content)
              }}
              onSendMessage={handleSendMessage}
              onOpenSubAgentsDrawer={(subAgentId) => handleOpenSubAgentConversation(subAgentId)}
              onOpenAuditDrawer={openAuditRecordsTab}
              onOpenAuditEntry={handleOpenAuditEntry}
              onOpenSettings={() => openSettings('models')}
              onOpenExecSessionView={handleOpenExecSessionView}
              onDecideApprovals={handleDecideApprovals}
              onRespondUserChoice={handleRespondUserChoice}
              onRespondSecret={handleRespondSecret}
              onPredictComposer={(input) => bridge.predictComposer(input)}
              onCancelComposerPrediction={(input) => bridge.cancelComposerPrediction(input)}
            />
          ) : (
            <SecondaryViews
              integratedTitleBar={isElectronDarwin}
              activeNav={activeNav}
              hosts={hosts}
              folders={folders}
              projects={projects}
              threads={threads}
              selectedHostId={selectedAssetHost?.id ?? null}
              subAgents={subAgents}
              scheduledTasks={settings.scheduledTasks}
              models={models}
              defaultModelId={settings.selectedModelId}
              defaultReasoningEffort={settings.reasoningEffort}
              defaultApprovalPolicy={settings.defaultApprovalPolicy}
              auditLogs={auditLogs}
              loadState={loadState}
              loadError={loadError}
              sidebarCollapsed={!leftVisible}
              drawerCollapsed={!drawerOpen}
              hasUnseenDrawerTab={hasUnseenDrawerTab}
              hasActiveLocalShell={hasActiveLocalShell}
              hasActiveBackgroundTasks={hasActiveBackgroundTasks}
              autoOpenAddHost={autoOpenAddHost}
              onExpandSidebar={openLeftDocked}
              onExpandDrawer={openRightDocked}
              onRetryBootstrap={() => void loadWorkspace()}
              onSelectHost={handleSelectAssetHost}
              onViewHostMetrics={handleViewAssetHostMetrics}
              onViewHostAudit={handleViewAssetHostAudit}
              onConnectHost={handleConnectAssetHost}
              onCreateHostSession={handleCreateHostSession}
              onOpenCreateHost={handleOpenCreateHost}
              onOpenEditHost={handleOpenEditHost}
              onDuplicateHost={handleDuplicateHost}
              onDeleteHost={handleDeleteHost}
              onToggleHostPin={handleToggleHostPin}
              onCreateFolder={handleCreateFolder}
              onDeleteFolder={handleDeleteFolder}
              onMoveHostsToFolder={handleMoveHostsToFolder}
              onDecideAuditApproval={handleDecideAuditApproval}
              onUpdateScheduledTasks={handleUpdateScheduledTasks}
              onRunScheduledTask={(id) => bridge.runScheduledTask(id)}
              onOpenScheduledHostPicker={openScheduledHostPicker}
              onOpenThread={handleSelectThread}
            />
          )}
        </WorkspaceLayout>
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
            onClose={() => {
              hostPickerConfirmedRef.current = null
              setHostPickerOpen(false)
            }}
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
            initialLocalFiles={projectModalSeed.localFiles}
            initialHostIds={projectModalSeed.hostIds}
            hosts={hosts}
            hostPickerOpen={hostPickerOpen}
            pendingHostIds={pendingProjectHostIds}
            onConsumePendingHostIds={() => setPendingProjectHostIds(null)}
            onClose={() => {
              setProjectModalOpen(false)
              setEditingProjectId(null)
              setProjectThreadToMoveId(null)
              setProjectModalSeed({ localDirs: [], localFiles: [], hostIds: [] })
            }}
            onPickLocalDir={() => bridge.pickLocalDirectory()}
            onPickLocalFiles={() => bridge.pickLocalFiles()}
            onOpenHostPickerForProject={openProjectHostPicker}
            onDelete={handleDeleteProject}
            projectThreadCount={
              editingProjectId
                ? threads.filter((thread) => thread.projectId === editingProjectId).length
                : 0
            }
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
            templateHost={hostEditorTemplate}
            allHosts={hosts}
            folders={folders}
            onClose={() => {
              setHostEditorOpen(false)
              setEditingHostId(null)
              setHostEditorTemplate(null)
            }}
            onSave={handleSaveHostEditor}
          />
        </Suspense>
      )}

      <DraftSessionDialog
        open={draftLeaveDialogOpen}
        hasLocalTerminal={activeDrawerTabs.some(
          (tab) =>
            tab.kind === 'terminal' &&
            countLocalTerminalSessions(getTerminalWorkspaceKey('session', tab.id)) > 0
        )}
        onCancel={() => setDraftLeaveDialogOpen(false)}
        onKeep={() => void handleKeepDraftAndStartNew()}
        onDiscard={handleDiscardDraftAndStartNew}
      />

        <TooltipLayer />
      </div>
    </LocalFileActionsProvider>
  )
}
