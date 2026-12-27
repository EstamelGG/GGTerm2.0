import { translate } from '@shared/i18n'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type UIEvent
} from 'react'
import { Minimize2 } from 'lucide-react'
import type {
  AuditLogEntry,
  BackgroundTaskSummary,
  DrawerTab,
  DrawerTabKind,
  HostFolder,
  HostMetricSnapshot,
  HostRecord,
  PortForwardRecord,
  SessionResourceAuthorization,
  SubAgentRun
} from '@shared/types'
import type {
  BrowserDownloadEntry,
  CreatePortForwardInput,
  PortForwardCloseResult,
  PortForwardCreateResult,
  PortForwardUpdateEvent
} from '@shared/ipc'
import {
  ActivityRingIcon,
  BackgroundTasksIcon,
  ChevronLeftIcon,
  CloseIcon,
  DrawerToggleIcon,
  ExpandIcon,
  GlobeIcon,
  PlusIcon,
  PortForwardIcon,
  SubAgentTreeIcon,
  TerminalPromptIcon,
  VirtualCursorIcon
} from './Icons'
import { HoverAutoScroll, HoverScrollText } from './HoverScroll'
import {
  DrawerTabContextMenu,
  type DrawerTabContextMenuState
} from './DrawerTabContextMenu'
import type { BrowserFavorite, BrowserHistoryEntry } from '../utils/browser-library'
import { Select } from './Select'
import type { PersistedBrowserTabEntry } from '../hooks/useDrawerTabs'
import { isReducedMotion } from '../utils/motion'
import { LocalFileTree } from './LocalFileTree'
import { getBridge } from '../state/bridge'
import { useNow } from '../hooks/useNow'
import { SubAgentRunDetail, SubAgentRunList } from './SubAgentRunView'
import { ConfirmDialog } from './ConfirmDialog'
import { PortForwardPanel } from './PortForwardPanel'
import {
  BackgroundTaskDetail,
  BackgroundTasksPanel
} from './BackgroundTasksPanel'
import { AnchoredConfirmBubble } from './AnchoredConfirmBubble'
import { TerminalPanel } from './TerminalPanel'
import {
  countLocalTerminalSessions,
  countVisibleTerminalSessions,
  createTerminalRequestId,
  disposeTerminalWorkspace,
  getTerminalWorkspaceKey,
  getTerminalWorkspacesVersion,
  subscribeTerminalWorkspace
} from '../state/terminal-workspace'
import {
  useMetricHostSelection
} from '../hooks/useMetricHostSelection'
import type { HostMetricsSampleOptions } from '../hooks/useHostMetricsSampler'
import { MetricsPanel } from './metrics/MetricsPanel'
import {
  DRAWER_TAB_DRAG_MIME,
  type DrawerTabDropPosition
} from '../utils/drawer-tabs'
import { DrawerLauncher, DRAWER_TOOL_ICON_CLASS } from './DrawerLauncher'
import { DrawerAuditRow, getAuditOutputKey, type AuditOutputState } from './DrawerAuditRow'
import { Button, IconButton } from './Button'
import { SettingChoices } from './SettingsControls'
import { handleTabKey } from './TabContextMenu'

const BrowserPane = lazy(() =>
  import('./BrowserPane').then((m) => ({ default: m.BrowserPane }))
)
type DrawerPaneMotion = 'idle' | 'forward' | 'back'

type ExitingSubAgentPane =
  | { kind: 'list' }
  | { kind: 'detail'; run: SubAgentRun }

export interface AuditFocusRequest {
  entryId: string
  nonce: number
}

export interface MetricHostRevealRequest {
  hostIds: string[]
  nonce: number
}

interface RightDrawerProps {
  integratedTitleBar: boolean
  contextMode: 'session' | 'asset'
  sessionKey: string
  tabs: DrawerTab[]
  activeTabId: string
  allBrowserTabs: PersistedBrowserTabEntry[]
  agentBrowserTabIds: ReadonlySet<string>
  onSyncAgentBrowserControl?: (tabId: string, locked: boolean) => void
  recentBrowserUrls: BrowserHistoryEntry[]
  browserHistory: BrowserHistoryEntry[]
  browserFavorites: BrowserFavorite[]
  browserDownloads: BrowserDownloadEntry[]
  browserPasswordDisabledOrigins: string[]
  onToggleBrowserFavorite: (url: string, title?: string) => void
  onClearBrowserHistory: () => void
  isOpen: boolean
  isFullscreen: boolean
  revealFlashNonce?: number
  sessionLocalDirs: string[]
  sessionLocalFiles: string[]
  scopedHosts: HostRecord[]
  allHosts: HostRecord[]
  folders: HostFolder[]
  selectedAssetHost: HostRecord | null
  metricsByHost: Record<string, HostMetricSnapshot>
  metricSamplingHostIds: ReadonlySet<string>
  metricErrorsByHost: Record<string, string>
  metricHostRevealRequest?: MetricHostRevealRequest | null
  onMetricHostRevealRequestHandled?: (nonce: number) => void
  onSampleHostMetrics?: (
    hostId: string,
    options?: HostMetricsSampleOptions
  ) => Promise<{ ok: boolean; error?: string }>
  onClearHostMetrics?: (hostId: string) => void
  subAgents: SubAgentRun[]
  focusedSubAgentId?: string | null
  onOpenSubAgentConversation?: (subAgentId: string) => void
  onCloseSubAgentConversation?: () => void
  auditLogs: AuditLogEntry[]
  auditScope?: {
    hostId?: string | null
    threadId?: string | null
  }
  auditRecordsRequestNonce?: number
  resourceAuthorizations: SessionResourceAuthorization[]
  auditFocusRequest?: AuditFocusRequest | null
  onAuditFocusRequestHandled?: (nonce: number) => void
  onBeforeSideEffect?: () => Promise<unknown> | unknown
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onCloseOtherTabs: (tabId: string) => void
  onCloseTabsToRight: (tabId: string) => void
  onCloseAllTabs: () => void
  onAddNewTab: () => void
  onReorderTab: (
    draggedTabId: string,
    targetTabId: string,
    position: DrawerTabDropPosition
  ) => void
  onDuplicateTab: (tabId: string) => void
  onOpenToolInTab: (
    kind: Exclude<DrawerTabKind, 'new-tab'>,
    options?: {
      hostId?: string
      subAgentId?: string
      title?: string
      url?: string
      terminalMode?: 'local' | 'remote' | 'readonly'
      execSessionId?: string
      requestId?: string
    }
  ) => void
  onUpdateTabUrl: (tabId: string, url: string, title: string, ownerSessionKey?: string) => void
  onUpdateTabFavicon: (
    tabId: string,
    faviconUrl?: string,
    ownerSessionKey?: string
  ) => void
  onUpdateTabTitle: (tabId: string, title: string) => void
  onToggleFullscreen: () => void
  onCollapseDrawer: () => void
  onToggleSubAgentPause: (runId: string) => Promise<SubAgentRun | null>
  onAddLocalDir: () => void
  onAddLocalFiles: () => void
  onRemoveLocalDir: (dirPath: string) => void
  onRemoveLocalFile: (filePath: string) => void
  onOpenHostPicker: () => void
  backgroundTasks: BackgroundTaskSummary[]
  projectId?: string | null
  projectHostIds?: string[]
  onAddHostToProject?: (hostId: string) => Promise<void> | void
}

const TAB_DEFAULT_WIDTH = 152
const TAB_MIN_WIDTH = 96
const TAB_GAP = 2
const TAB_CLOSE_ANIMATION_MS = 180


function BrowserTabFavicon({
  url,
  agentControlled
}: {
  url?: string
  agentControlled: boolean
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  useEffect(() => {
    setFailedUrl(null)
  }, [url])

  if (url && failedUrl !== url) {
    return (
      <span className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center">
        <img
          src={url}
          alt=""
          draggable={false}
          onError={() => setFailedUrl(url)}
          className="h-3 w-3 rounded-[2px] object-contain"
        />
        {agentControlled && (
          <span
            aria-hidden="true"
            className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)] ring-1 ring-[var(--bg-canvas)]"
          />
        )}
      </span>
    )
  }

  return agentControlled ? (
    <VirtualCursorIcon
      size={12}
      className="browser-agent-cursor-icon shrink-0 text-[var(--accent-link)]"
      aria-hidden="true"
    />
  ) : (
    <GlobeIcon size={11} />
  )
}

export function RightDrawer({
  integratedTitleBar,
  contextMode,
  sessionKey,
  tabs,
  activeTabId,
  allBrowserTabs,
  agentBrowserTabIds,
  onSyncAgentBrowserControl,
  recentBrowserUrls,
  browserHistory,
  browserFavorites,
  browserDownloads,
  browserPasswordDisabledOrigins,
  onToggleBrowserFavorite,
  onClearBrowserHistory,
  isOpen,
  isFullscreen,
  revealFlashNonce = 0,
  sessionLocalDirs,
  sessionLocalFiles,
  scopedHosts,
  allHosts,
  folders,
  selectedAssetHost,
  metricsByHost,
  metricSamplingHostIds,
  metricErrorsByHost,
  metricHostRevealRequest,
  onMetricHostRevealRequestHandled,
  onSampleHostMetrics,
  onClearHostMetrics,
  subAgents,
  focusedSubAgentId,
  onOpenSubAgentConversation,
  onCloseSubAgentConversation,
  auditLogs,
  auditScope,
  auditRecordsRequestNonce = 0,
  resourceAuthorizations,
  auditFocusRequest,
  onAuditFocusRequestHandled,
  onBeforeSideEffect,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onAddNewTab,
  onReorderTab,
  onDuplicateTab,
  onOpenToolInTab,
  onUpdateTabUrl,
  onUpdateTabFavicon,
  onUpdateTabTitle,
  onToggleFullscreen,
  onCollapseDrawer,
  onToggleSubAgentPause,
  onAddLocalDir,
  onAddLocalFiles,
  onRemoveLocalDir,
  onRemoveLocalFile,
  onOpenHostPicker,
  backgroundTasks = [],
  projectId = null,
  projectHostIds = [],
  onAddHostToProject
}: RightDrawerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [auditHostFilter, setAuditHostFilter] = useState<string>('all')
  const tabsScrollRef = useRef<HTMLDivElement>(null)
  const activeTabRef = useRef<HTMLDivElement>(null)
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<'all' | 'readonly' | 'mutation'>(
    'all'
  )
  const [expandedAuditIds, setExpandedAuditIds] = useState<Record<string, boolean>>({})
  const [auditOutputs, setAuditOutputs] = useState<Record<string, AuditOutputState>>({})
  const now = useNow(30_000)
  useSyncExternalStore(
    subscribeTerminalWorkspace,
    getTerminalWorkspacesVersion,
    getTerminalWorkspacesVersion
  )
  const [tabContextMenu, setTabContextMenu] = useState<DrawerTabContextMenuState | null>(null)
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const [tabDropIndicator, setTabDropIndicator] = useState<{
    tabId: string
    position: DrawerTabDropPosition
  } | null>(null)
  const [tabsViewportWidth, setTabsViewportWidth] = useState(0)
  const drawerScrollRef = useRef<HTMLDivElement>(null)
  const browserPaneOrderRef = useRef<string[]>([])
  const [closingTabIds, setClosingTabIds] = useState<Set<string>>(() => new Set())
  const [pendingLocalShellClose, setPendingLocalShellClose] = useState<{
    tabIds: string[]
    localShellCount: number
    commit: () => void
    anchor?: HTMLElement | null
  } | null>(null)
  const closeTimersRef = useRef<number[]>([])
  const loadingAuditOutputIdsRef = useRef<Set<string>>(new Set())
  const [drawerAuditEntries, setDrawerAuditEntries] = useState<AuditLogEntry[]>([])
  const [drawerAuditTotal, setDrawerAuditTotal] = useState(0)
  const [drawerAuditLoading, setDrawerAuditLoading] = useState(false)
  const [drawerAuditLoadingMore, setDrawerAuditLoadingMore] = useState(false)
  const [drawerAuditHasMore, setDrawerAuditHasMore] = useState(false)
  const [drawerAuditError, setDrawerAuditError] = useState<string | null>(null)
  const [drawerAuditReloadNonce, setDrawerAuditReloadNonce] = useState(0)
  const drawerAuditRequestSeqRef = useRef(0)
  const drawerAuditLoadedOffsetRef = useRef(0)
  const [portForwards, setPortForwards] = useState<PortForwardRecord[]>([])
  const [portForwardsLoading, setPortForwardsLoading] = useState(false)
  const [portForwardsError, setPortForwardsError] = useState<string | null>(null)
  const [subagentViewMotion, setSubagentViewMotion] =
    useState<DrawerPaneMotion>('idle')
  const [exitingSubagentPane, setExitingSubagentPane] =
    useState<ExitingSubAgentPane | null>(null)
  const [focusedBackgroundTaskId, setFocusedBackgroundTaskId] = useState<
    string | null
  >(null)
  const [backgroundTaskViewMotion, setBackgroundTaskViewMotion] =
    useState<DrawerPaneMotion>('idle')
  const [exitingBackgroundTask, setExitingBackgroundTask] =
    useState<BackgroundTaskSummary | null>(null)
  const [drawerTabAnimating, setDrawerTabAnimating] = useState(false)
  const subAgentsRef = useRef(subAgents)
  subAgentsRef.current = subAgents
  const focusedBackgroundTaskRef = useRef<BackgroundTaskSummary | null>(null)
  const previousFocusedSubAgentIdRef = useRef<string | null>(
    focusedSubAgentId ?? null
  )
  const previousActiveTabIdRef = useRef<string | null>(activeTabId)
  const subagentMotionTimerRef = useRef<number | null>(null)
  const backgroundTaskMotionTimerRef = useRef<number | null>(null)
  const drawerTabMotionTimerRef = useRef<number | null>(null)

  const upsertPortForward = useCallback((forward: PortForwardRecord) => {
    setPortForwards((previous) => {
      const index = previous.findIndex((item) => item.id === forward.id)
      if (index === -1) return [...previous, forward]
      const next = previous.slice()
      next[index] = forward
      return next
    })
  }, [])

  const refreshPortForwards = useCallback(async () => {
    setPortForwardsLoading(true)
    setPortForwardsError(null)
    try {
      const list = await getBridge().listPortForwards()
      setPortForwards(list)
    } catch {
      setPortForwardsError(translate("读取端口映射失败"))
    } finally {
      setPortForwardsLoading(false)
    }
  }, [])

  const handleCreatePortForward = useCallback(
    async (input: CreatePortForwardInput): Promise<PortForwardCreateResult> => {
      const result = await getBridge().createPortForward(input)
      if (result.ok && result.forward) {
        setPortForwardsError(null)
        upsertPortForward(result.forward)
      }
      return result
    },
    [upsertPortForward]
  )

  const handleSetPortForwardEnabled = useCallback(
    async (
      forwardId: string,
      enabled: boolean
    ): Promise<PortForwardCreateResult> => {
      const result = await getBridge().setPortForwardEnabled(forwardId, enabled)
      if (result.forward) {
        upsertPortForward(result.forward)
      }
      if (result.ok) setPortForwardsError(null)
      return result
    },
    [upsertPortForward]
  )

  const handleClosePortForward = useCallback(
    async (forwardId: string): Promise<PortForwardCloseResult> => {
      const result = await getBridge().closePortForward(forwardId)
      if (result.ok) {
        setPortForwardsError(null)
        setPortForwards((previous) => previous.filter((item) => item.id !== forwardId))
      }
      return result
    },
    []
  )

  const handleRenamePortForward = useCallback(
    async (forwardId: string, name: string): Promise<PortForwardCreateResult> => {
      const result = await getBridge().renamePortForward(forwardId, name)
      if (result.ok && result.forward) {
        setPortForwardsError(null)
        upsertPortForward(result.forward)
      }
      return result
    },
    [upsertPortForward]
  )

  useEffect(() => {
    let active = true
    setPortForwardsLoading(true)
    void getBridge()
      .listPortForwards()
      .then((list) => {
        if (active) setPortForwards(list)
      })
      .catch(() => {
        if (active) setPortForwardsError(translate("读取端口映射失败"))
      })
      .finally(() => {
        if (active) setPortForwardsLoading(false)
      })
    const unsubscribe = getBridge().onPortForwardUpdate(
      (event: PortForwardUpdateEvent) => {
        if (event.type === 'remove') {
          setPortForwardsError(null)
          setPortForwards((previous) => previous.filter((item) => item.id !== event.id))
        } else {
          setPortForwardsError(null)
          upsertPortForward(event.forward)
        }
      }
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [upsertPortForward])

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]
  const handleTerminalSelectedTitleChange = useCallback(
    (title: string | null) => {
      if (!activeTab || activeTab.kind !== 'terminal') return
      onUpdateTabTitle(activeTab.id, title ?? translate("终端"))
    },
    [activeTab, onUpdateTabTitle]
  )
  const focusedSubAgent = focusedSubAgentId
    ? subAgents.find((run) => run.id === focusedSubAgentId) ?? null
    : null
  const focusedBackgroundTask = focusedBackgroundTaskId
    ? backgroundTasks.find((task) => task.sessionId === focusedBackgroundTaskId) ?? null
    : null
  const displayedBackgroundTask = focusedBackgroundTask ?? exitingBackgroundTask
  const backgroundTaskListHidden = Boolean(
    focusedBackgroundTask || exitingBackgroundTask
  )
  focusedBackgroundTaskRef.current = focusedBackgroundTask

  const clearBackgroundTaskMotionTimer = useCallback(() => {
    if (backgroundTaskMotionTimerRef.current === null) return
    window.clearTimeout(backgroundTaskMotionTimerRef.current)
    backgroundTaskMotionTimerRef.current = null
  }, [])

  useLayoutEffect(() => {
    const previousId = previousFocusedSubAgentIdRef.current
    const nextId = focusedSubAgentId ?? null
    if (previousId === nextId) return
    const previousRun = previousId
      ? subAgentsRef.current.find((run) => run.id === previousId) ?? null
      : null
    previousFocusedSubAgentIdRef.current = nextId
    if (subagentMotionTimerRef.current !== null) {
      window.clearTimeout(subagentMotionTimerRef.current)
    }
    if (nextId) {
      setSubagentViewMotion('forward')
      setExitingSubagentPane(
        previousRun ? { kind: 'detail', run: previousRun } : { kind: 'list' }
      )
    } else {
      setSubagentViewMotion('back')
      setExitingSubagentPane(previousRun ? { kind: 'detail', run: previousRun } : null)
    }
    subagentMotionTimerRef.current = window.setTimeout(() => {
      subagentMotionTimerRef.current = null
      setExitingSubagentPane(null)
      setSubagentViewMotion('idle')
    }, 240)
    return () => {
      if (subagentMotionTimerRef.current !== null) {
        window.clearTimeout(subagentMotionTimerRef.current)
        subagentMotionTimerRef.current = null
      }
    }
  }, [focusedSubAgentId])

  useEffect(() => {
    if (!focusedSubAgentId || activeTab?.kind === 'subagents') return
    onCloseSubAgentConversation?.()
  }, [activeTab?.kind, focusedSubAgentId, onCloseSubAgentConversation])

  useEffect(() => {
    const focusedTask = focusedBackgroundTaskRef.current
    clearBackgroundTaskMotionTimer()
    if (focusedTask) {
      setExitingBackgroundTask(focusedTask)
      setFocusedBackgroundTaskId(null)
      setBackgroundTaskViewMotion('back')
      backgroundTaskMotionTimerRef.current = window.setTimeout(() => {
        backgroundTaskMotionTimerRef.current = null
        setExitingBackgroundTask(null)
        setBackgroundTaskViewMotion('idle')
      }, 210)
      return
    }
    setFocusedBackgroundTaskId(null)
    setExitingBackgroundTask(null)
    setBackgroundTaskViewMotion('idle')
  }, [activeTab?.kind, clearBackgroundTaskMotionTimer, contextMode, sessionKey])

  useEffect(() => {
    if (!focusedBackgroundTaskId || focusedBackgroundTask) return
    clearBackgroundTaskMotionTimer()
    setFocusedBackgroundTaskId(null)
    setExitingBackgroundTask(null)
    setBackgroundTaskViewMotion('idle')
  }, [
    clearBackgroundTaskMotionTimer,
    focusedBackgroundTask,
    focusedBackgroundTaskId
  ])

  useEffect(
    () => () => {
      if (backgroundTaskMotionTimerRef.current !== null) {
        window.clearTimeout(backgroundTaskMotionTimerRef.current)
        backgroundTaskMotionTimerRef.current = null
      }
    },
    []
  )

  const handleOpenBackgroundTask = useCallback(
    (taskId: string) => {
      if (!backgroundTasks.some((task) => task.sessionId === taskId)) return
      clearBackgroundTaskMotionTimer()
      setExitingBackgroundTask(null)
      setFocusedBackgroundTaskId(taskId)
      setBackgroundTaskViewMotion('forward')
      backgroundTaskMotionTimerRef.current = window.setTimeout(() => {
        backgroundTaskMotionTimerRef.current = null
        setBackgroundTaskViewMotion('idle')
      }, 220)
    },
    [backgroundTasks, clearBackgroundTaskMotionTimer]
  )

  const handleCloseBackgroundTask = useCallback(() => {
    if (!focusedBackgroundTask) return
    clearBackgroundTaskMotionTimer()
    setExitingBackgroundTask(focusedBackgroundTask)
    setFocusedBackgroundTaskId(null)
    setBackgroundTaskViewMotion('back')
    backgroundTaskMotionTimerRef.current = window.setTimeout(() => {
      backgroundTaskMotionTimerRef.current = null
      setExitingBackgroundTask(null)
      setBackgroundTaskViewMotion('idle')
    }, 210)
  }, [
    clearBackgroundTaskMotionTimer,
    focusedBackgroundTask
  ])

  useLayoutEffect(() => {
    const nextTabId = activeTab?.id ?? null
    if (previousActiveTabIdRef.current === nextTabId) return
    previousActiveTabIdRef.current = nextTabId
    if (drawerTabMotionTimerRef.current !== null) {
      window.clearTimeout(drawerTabMotionTimerRef.current)
    }
    setDrawerTabAnimating(true)
    drawerTabMotionTimerRef.current = window.setTimeout(() => {
      drawerTabMotionTimerRef.current = null
      setDrawerTabAnimating(false)
    }, 220)
    return () => {
      if (drawerTabMotionTimerRef.current !== null) {
        window.clearTimeout(drawerTabMotionTimerRef.current)
        drawerTabMotionTimerRef.current = null
      }
    }
  }, [activeTab?.id])

  const openTerminalRequest = useCallback(
    (options: {
      terminalMode: 'local' | 'remote' | 'readonly'
      hostId?: string
      title?: string
      execSessionId?: string
    }) => {
      onOpenToolInTab('terminal', {
        ...options,
        requestId: createTerminalRequestId()
      })
    },
    [onOpenToolInTab]
  )
  const drawerAuditHostId =
    contextMode === 'asset'
      ? selectedAssetHost?.id ?? null
      : auditHostFilter !== 'all'
        ? auditHostFilter
        : null
  const drawerAuditThreadId = contextMode === 'session' ? auditScope?.threadId ?? null : null
  const drawerAuditCategory =
    auditCategoryFilter === 'all' ? undefined : auditCategoryFilter
  const drawerAuditScopeValid =
    contextMode === 'asset' ? Boolean(drawerAuditHostId) : Boolean(drawerAuditThreadId)

  useEffect(() => {
    setSearchQuery('')
    setAuditHostFilter('all')
    setAuditCategoryFilter('all')
    setExpandedAuditIds({})
    setAuditOutputs({})
    loadingAuditOutputIdsRef.current.clear()
    setDrawerAuditEntries([])
    setDrawerAuditTotal(0)
    setDrawerAuditHasMore(false)
    setDrawerAuditError(null)
    setTabContextMenu(null)
    for (const timer of closeTimersRef.current) window.clearTimeout(timer)
    closeTimersRef.current = []
    setClosingTabIds(new Set())
  }, [sessionKey, contextMode])

  useEffect(() => {
    if (!isOpen || activeTab?.kind !== 'audit') return
    if (!drawerAuditScopeValid) {
      setDrawerAuditEntries([])
      setDrawerAuditTotal(0)
      setDrawerAuditHasMore(false)
      setDrawerAuditLoading(false)
      return
    }
    const seq = ++drawerAuditRequestSeqRef.current
    let cancelled = false
    setDrawerAuditLoading(true)
    setDrawerAuditLoadingMore(false)
    setDrawerAuditError(null)
    setDrawerAuditEntries([])
    drawerAuditLoadedOffsetRef.current = 0
    void getBridge()
      .listAuditLogs({
        limit: 50,
        offset: 0,
        ...(drawerAuditHostId ? { hostId: drawerAuditHostId } : {}),
        ...(drawerAuditThreadId ? { threadId: drawerAuditThreadId } : {}),
        ...(drawerAuditCategory ? { category: drawerAuditCategory } : {})
      })
      .then((result) => {
        if (cancelled || seq !== drawerAuditRequestSeqRef.current) return
        if (!result.ok) throw new Error(result.error || translate("读取 Agent 命令记录失败"))
        drawerAuditLoadedOffsetRef.current = result.entries.length
        setDrawerAuditEntries(result.entries)
        setDrawerAuditTotal(result.total)
        setDrawerAuditHasMore(result.entries.length < result.total)
      })
      .catch((error) => {
        if (cancelled || seq !== drawerAuditRequestSeqRef.current) return
        setDrawerAuditError(error instanceof Error ? error.message : translate("读取 Agent 命令记录失败"))
      })
      .finally(() => {
        if (!cancelled && seq === drawerAuditRequestSeqRef.current) setDrawerAuditLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    isOpen,
    activeTab?.kind,
    contextMode,
    drawerAuditHostId,
    drawerAuditThreadId,
    drawerAuditCategory,
    drawerAuditScopeValid,
    auditRecordsRequestNonce,
    drawerAuditReloadNonce
  ])

  const loadMoreDrawerAuditLogs = useCallback(async () => {
    if (drawerAuditLoading || drawerAuditLoadingMore || !drawerAuditHasMore) return
    const seq = drawerAuditRequestSeqRef.current
    setDrawerAuditLoadingMore(true)
    try {
      const result = await getBridge().listAuditLogs({
        limit: 50,
        offset: drawerAuditLoadedOffsetRef.current,
        ...(drawerAuditHostId ? { hostId: drawerAuditHostId } : {}),
        ...(drawerAuditThreadId ? { threadId: drawerAuditThreadId } : {}),
        ...(drawerAuditCategory ? { category: drawerAuditCategory } : {})
      })
      if (seq !== drawerAuditRequestSeqRef.current) return
      if (!result.ok) throw new Error(result.error || translate("读取 Agent 命令记录失败"))
      drawerAuditLoadedOffsetRef.current += result.entries.length
      setDrawerAuditEntries((current) => {
        const existingIds = new Set(current.map((entry) => entry.id))
        return [...current, ...result.entries.filter((entry) => !existingIds.has(entry.id))]
      })
      setDrawerAuditTotal(result.total)
      setDrawerAuditHasMore(drawerAuditLoadedOffsetRef.current < result.total)
    } catch (error) {
      if (seq === drawerAuditRequestSeqRef.current) {
        setDrawerAuditError(error instanceof Error ? error.message : translate("读取 Agent 命令记录失败"))
      }
    } finally {
      if (seq === drawerAuditRequestSeqRef.current) setDrawerAuditLoadingMore(false)
    }
  }, [
    drawerAuditCategory,
    drawerAuditHasMore,
    drawerAuditHostId,
    drawerAuditLoading,
    drawerAuditLoadingMore,
    drawerAuditThreadId
  ])

  const handleDrawerAuditScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 240) {
      void loadMoreDrawerAuditLogs()
    }
  }

  useEffect(() => {
    return () => {
      for (const timer of closeTimersRef.current) window.clearTimeout(timer)
      closeTimersRef.current = []
    }
  }, [])

  useLayoutEffect(() => {
    const scrollEl = tabsScrollRef.current
    if (!scrollEl) return
    const updateWidth = () => setTabsViewportWidth(scrollEl.clientWidth)
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(scrollEl)
    return () => observer.disconnect()
  }, [focusedSubAgent?.id, focusedBackgroundTask?.sessionId])

  useEffect(() => {
    if (tabContextMenu && !tabs.some((tab) => tab.id === tabContextMenu.tab.id)) {
      setTabContextMenu(null)
    }
  }, [tabs, tabContextMenu])

  useEffect(() => {
    setDraggingTabId(null)
    setTabDropIndicator(null)
    setPendingLocalShellClose(null)
  }, [contextMode, sessionKey])

  useEffect(() => {
    if (!isOpen) setPendingLocalShellClose(null)
  }, [isOpen])

  useEffect(() => {
    if (draggingTabId && !tabs.some((tab) => tab.id === draggingTabId)) {
      setDraggingTabId(null)
    }
    setTabDropIndicator((previous) =>
      previous && !tabs.some((tab) => tab.id === previous.tabId) ? null : previous
    )
  }, [draggingTabId, tabs])

  const tabOrderKey = tabs.map((tab) => tab.id).join('\u0000')
  const orderedBrowserTabs = useMemo(() => {
    const byId = new Map(allBrowserTabs.map((entry) => [entry.tab.id, entry]))
    const nextOrder = browserPaneOrderRef.current.filter((id) => byId.has(id))
    const seen = new Set(nextOrder)
    for (const entry of allBrowserTabs) {
      if (!seen.has(entry.tab.id)) {
        nextOrder.push(entry.tab.id)
        seen.add(entry.tab.id)
      }
    }
    browserPaneOrderRef.current = nextOrder
    return nextOrder
      .map((id) => byId.get(id))
      .filter((entry): entry is PersistedBrowserTabEntry => Boolean(entry))
  }, [allBrowserTabs])

  useEffect(() => {
    if (!tabsViewportWidth) return
    const item = activeTabRef.current?.closest('[data-drawer-tab-item]')
    if (!item) return

    const revealActiveTab = () => {
      // Do not undo keyboard focus on an inactive tab during the delayed reveal.
      const focused = document.activeElement
      if (focused?.closest('[role="menu"]') || tabsScrollRef.current?.contains(focused)) return
      item.scrollIntoView({
        behavior: isReducedMotion() ? 'instant' : 'smooth',
        inline: 'nearest',
        block: 'nearest'
      })
    }

    const frame = requestAnimationFrame(revealActiveTab)
    const settleTimer = window.setTimeout(revealActiveTab, 240)

    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(settleTimer)
    }
  }, [
    tabsViewportWidth,
    activeTab?.id,
    activeTab?.kind,
    tabs.length,
    tabOrderKey,
    contextMode,
    sessionKey
  ])

  useEffect(() => {
    if (auditHostFilter !== 'all' && !scopedHosts.some((h) => h.id === auditHostFilter)) {
      setAuditHostFilter('all')
    }
  }, [scopedHosts, auditHostFilter])

  const metricHosts = allHosts
  const {
    selectedHostIds: selectedMetricHostIds,
    visibleHosts: visibleMetricHosts,
    updateSelection: updateMetricSelection
  } = useMetricHostSelection({
    hosts: metricHosts,
    preferredHostId: selectedAssetHost?.id,
    revealRequest: metricHostRevealRequest,
    onRevealRequestHandled: onMetricHostRevealRequestHandled
  })

  const activeResourceAuthorizations = useMemo(() => {
    const sourceOrder: Record<SessionResourceAuthorization['source'], number> = {
      granted: 0,
      'session-temp': 1,
      'jump-dependency': 2,
      temporary: 3
    }
    return resourceAuthorizations
      .filter((entry) => entry.expiresAt === undefined || entry.expiresAt > now)
      .slice()
      .sort(
        (left, right) =>
          sourceOrder[left.source] - sourceOrder[right.source] ||
          left.resourceId.localeCompare(right.resourceId, 'zh-CN')
      )
  }, [resourceAuthorizations, now])

  const resourceHosts = useMemo(() => {
    if (contextMode !== 'session') return scopedHosts
    const hostsById = new Map(allHosts.map((host) => [host.id, host]))
    return activeResourceAuthorizations
      .filter((entry) => entry.kind === 'host')
      .map((entry) => hostsById.get(entry.resourceId))
      .filter((host): host is HostRecord => Boolean(host))
  }, [contextMode, scopedHosts, allHosts, activeResourceAuthorizations])

  const resourceDirs = useMemo(
    () =>
      contextMode === 'session'
        ? activeResourceAuthorizations
            .filter((entry) => entry.kind === 'directory')
            .map((entry) => entry.resourceId)
        : sessionLocalDirs,
    [contextMode, activeResourceAuthorizations, sessionLocalDirs]
  )

  const resourceFiles = useMemo(
    () =>
      contextMode === 'session'
        ? activeResourceAuthorizations
            .filter((entry) => entry.kind === 'file')
            .map((entry) => entry.resourceId)
        : sessionLocalFiles,
    [contextMode, activeResourceAuthorizations, sessionLocalFiles]
  )

  const mergedDrawerAuditLogs = useMemo(() => {
    const byId = new Map<string, AuditLogEntry>()
    for (const entry of drawerAuditEntries) byId.set(entry.id, entry)
    for (const entry of auditLogs) byId.set(entry.id, entry)
    const ordered: AuditLogEntry[] = []
    const seen = new Set<string>()
    for (const entry of auditLogs) {
      if (seen.has(entry.id)) continue
      ordered.push(byId.get(entry.id) ?? entry)
      seen.add(entry.id)
    }
    for (const entry of drawerAuditEntries) {
      if (seen.has(entry.id)) continue
      ordered.push(byId.get(entry.id) ?? entry)
      seen.add(entry.id)
    }
    return ordered
  }, [auditLogs, drawerAuditEntries])

  const auditHostOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const host of scopedHosts) {
      map.set(host.id, host.alias)
    }
    for (const entry of mergedDrawerAuditLogs) {
      if (!map.has(entry.hostId)) {
        map.set(entry.hostId, entry.hostAlias)
      }
    }
    return Array.from(map.entries()).map(([id, alias]) => ({ id, alias }))
  }, [scopedHosts, mergedDrawerAuditLogs])

  const filteredAudits = useMemo(() => {
    return mergedDrawerAuditLogs.filter((entry) => {
      if (auditHostFilter !== 'all' && entry.hostId !== auditHostFilter) return false
      if (auditCategoryFilter !== 'all' && entry.category !== auditCategoryFilter) return false
      return true
    })
  }, [mergedDrawerAuditLogs, auditHostFilter, auditCategoryFilter])

  const loadAuditOutput = async (entry: AuditLogEntry) => {
    const key = getAuditOutputKey(entry)
    const existing = auditOutputs[entry.id]
    if (existing?.key === key && (existing.status === 'ready' || existing.status === 'loading')) {
      return
    }
    if (loadingAuditOutputIdsRef.current.has(entry.id)) return
    loadingAuditOutputIdsRef.current.add(entry.id)
    setAuditOutputs((prev) => ({
      ...prev,
      [entry.id]: {
        key,
        status: 'loading',
        ...(prev[entry.id]?.key === key && prev[entry.id]?.content !== undefined
          ? { content: prev[entry.id]!.content }
          : {})
      }
    }))
    try {
      const result = await getBridge().getAuditLogOutput(entry.id)
      if (!result.ok) {
        throw new Error(result.error ?? translate("无法读取完整输出"))
      }
      setAuditOutputs((prev) => ({
        ...prev,
        [entry.id]: { key, status: 'ready', content: result.output ?? '' }
      }))
    } catch (error) {
      setAuditOutputs((prev) => ({
        ...prev,
        [entry.id]: {
          key,
          status: 'error',
          error: error instanceof Error ? error.message : translate("无法读取完整输出")
        }
      }))
    } finally {
      loadingAuditOutputIdsRef.current.delete(entry.id)
    }
  }

  useEffect(() => {
    if (activeTab?.kind !== 'audit') return
    for (const entry of filteredAudits) {
      if (
        !expandedAuditIds[entry.id] ||
        entry.status === 'pending' ||
        entry.status === 'running'
      ) {
        continue
      }
      const key = getAuditOutputKey(entry)
      if (auditOutputs[entry.id]?.key === key) continue
      void loadAuditOutput(entry)
    }
  }, [activeTab?.kind, filteredAudits, expandedAuditIds, auditOutputs])

  useEffect(() => {
    if (!auditFocusRequest || activeTab?.kind !== 'audit') return
    const entry = mergedDrawerAuditLogs.find((item) => item.id === auditFocusRequest.entryId)
    if (!entry) {
      onAuditFocusRequestHandled?.(auditFocusRequest.nonce)
      return
    }
    setAuditHostFilter('all')
    setAuditCategoryFilter('all')
    setExpandedAuditIds((prev) => ({ ...prev, [entry.id]: true }))
    if (entry.status !== 'pending') void loadAuditOutput(entry)
    let firstFrame = 0
    let secondFrame = 0
    firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        const target = drawerScrollRef.current?.querySelector<HTMLElement>(
          `[data-audit-entry-id="${CSS.escape(entry.id)}"]`
        )
        target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        onAuditFocusRequestHandled?.(auditFocusRequest.nonce)
      })
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
    }
  }, [auditFocusRequest, activeTab?.kind, mergedDrawerAuditLogs])

  const portForwardPreferredHostIds =
    contextMode === 'asset'
      ? selectedAssetHost
        ? [selectedAssetHost.id]
        : []
      : scopedHosts.map((host) => host.id)
  const defaultPortForwardHostId =
    contextMode === 'asset'
      ? selectedAssetHost?.id ?? null
      : scopedHosts.length === 1
        ? scopedHosts[0]!.id
        : null

  const tileCounts: Partial<Record<Exclude<DrawerTabKind, 'new-tab'>, number>> = {
    terminal: tabs
      .filter((tab) => tab.kind === 'terminal')
      .reduce(
        (count, tab) =>
          count +
          countVisibleTerminalSessions(getTerminalWorkspaceKey(contextMode, tab.id)),
        0
      ),
    subagents: subAgents.length,
    files:
      contextMode === 'session'
        ? activeResourceAuthorizations.length
        : sessionLocalDirs.length + sessionLocalFiles.length,
    audit: Math.max(drawerAuditTotal, filteredAudits.length),
    'background-tasks': backgroundTasks.length,
    metrics: visibleMetricHosts.length,
    'port-forward': portForwards.filter((item) => item.status === 'active').length
  }

  const computedTabWidth =
    tabsViewportWidth > 0
      ? Math.min(
          TAB_DEFAULT_WIDTH,
          Math.max(
            TAB_MIN_WIDTH,
            (tabsViewportWidth - Math.max(0, tabs.length - 1) * TAB_GAP) / tabs.length
          )
        )
      : TAB_DEFAULT_WIDTH

  const executeCloseTabs = (uniqueIds: string[], commit: () => void) => {
    const closeTerminals = () => {
      for (const tabId of uniqueIds) {
        const tab = tabs.find((item) => item.id === tabId)
        if (tab?.kind === 'terminal') {
          disposeTerminalWorkspace(getTerminalWorkspaceKey(contextMode, tab.id))
        }
      }
    }
    if (isReducedMotion()) {
      closeTerminals()
      commit()
      return
    }

    setClosingTabIds((prev) => {
      const next = new Set(prev)
      for (const id of uniqueIds) next.add(id)
      return next
    })

    const timer = window.setTimeout(() => {
      closeTimersRef.current = closeTimersRef.current.filter((item) => item !== timer)
      closeTerminals()
      commit()
      setClosingTabIds((prev) => {
        const next = new Set(prev)
        for (const id of uniqueIds) next.delete(id)
        return next
      })
    }, TAB_CLOSE_ANIMATION_MS)
    closeTimersRef.current.push(timer)
  }

  const requestCloseTabs = (
    tabIds: string[],
    commit: () => void,
    anchor?: HTMLElement
  ) => {
    const uniqueIds = Array.from(new Set(tabIds)).filter((id) => !closingTabIds.has(id))
    if (uniqueIds.length === 0) return
    const localShellCount = uniqueIds.reduce((count, id) => {
      const tab = tabs.find((item) => item.id === id)
      if (tab?.kind !== 'terminal') return count
      return (
        count +
        countLocalTerminalSessions(getTerminalWorkspaceKey(contextMode, tab.id))
      )
    }, 0)
    if (localShellCount > 0) {
      setPendingLocalShellClose({
        tabIds: uniqueIds,
        localShellCount,
        commit,
        anchor: anchor ?? null
      })
      return
    }
    executeCloseTabs(uniqueIds, commit)
  }

  const confirmLocalShellClose = () => {
    if (!pendingLocalShellClose) return
    const pending = pendingLocalShellClose
    setPendingLocalShellClose(null)
    executeCloseTabs(pending.tabIds, pending.commit)
  }

  return (
    <aside
      aria-label={contextMode === 'asset' ? translate("右侧主机观察台") : translate("右侧会话观察台")}
      className={`relative flex h-full w-full flex-col border-[var(--border-panel)] bg-[var(--bg-canvas)] ${
        integratedTitleBar && isFullscreen ? '' : 'border-l'
      }`}
    >
      {revealFlashNonce > 0 && isOpen && (
        <div
          key={revealFlashNonce}
          aria-hidden="true"
          className="drawer-reveal-flash pointer-events-none absolute inset-0 z-30"
        />
      )}
      <header className={`app-drag-region flex shrink-0 items-center justify-between gap-1 border-b border-[var(--border-panel)] px-2 ${
        integratedTitleBar ? 'h-10' : 'h-11'
      } ${integratedTitleBar && isFullscreen ? 'mac-pane-title' : ''}`}>
        {focusedSubAgent || focusedBackgroundTask ? (
          <div className="flex min-w-0 flex-1 items-center">
            <Button
              compact
              variant="ghost"
              onClick={focusedSubAgent ? onCloseSubAgentConversation : handleCloseBackgroundTask}
              aria-label={focusedSubAgent ? translate("返回之前的标签页") : translate("返回后台任务")}
              title={focusedSubAgent ? translate("返回") : translate("返回后台任务")}
              className="app-no-drag"
            >
              <ChevronLeftIcon size={13} />
              <span>{translate("返回")}</span>
            </Button>
          </div>
        ) : (
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <HoverAutoScroll
            scrollRef={tabsScrollRef}
            role="tablist"
            aria-label={translate("观察台标签页")}
            onDragOver={(event) => {
              if (!draggingTabId) return
              const scrollEl = tabsScrollRef.current
              if (!scrollEl) return
              const rect = scrollEl.getBoundingClientRect()
              const edge = 32
              if (event.clientX < rect.left + edge) {
                scrollEl.scrollLeft -= 14
              } else if (event.clientX > rect.right - edge) {
                scrollEl.scrollLeft += 14
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-0.5"
          >
            {tabs.map((tab) => {
              const isSelected = tab.id === activeTab?.id
              const isClosing = closingTabIds.has(tab.id)
              const isDragging = draggingTabId === tab.id
              const dropPosition =
                tabDropIndicator?.tabId === tab.id ? tabDropIndicator.position : null
              const canDrag = !isClosing && tabs.length > 1
              return (
                <div
                  key={tab.id}
                  ref={isSelected ? activeTabRef : null}
                  data-drawer-tab-item={tab.id}
                  data-drawer-tab-id={tab.id}
                  draggable={canDrag}
                  onClick={() => {
                    if (!isClosing) onSelectTab(tab.id)
                  }}
                  onDragStart={(event) => {
                    if (!canDrag) {
                      event.preventDefault()
                      return
                    }
                    event.stopPropagation()
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData(DRAWER_TAB_DRAG_MIME, tab.id)
                    setTabContextMenu(null)
                    setDraggingTabId(tab.id)
                    setTabDropIndicator(null)
                  }}
                  onDragEnd={() => {
                    setDraggingTabId(null)
                    setTabDropIndicator(null)
                  }}
                  onDragOver={(event) => {
                    if (!draggingTabId || draggingTabId === tab.id || isClosing) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    const rect = event.currentTarget.getBoundingClientRect()
                    const position: DrawerTabDropPosition =
                      event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
                    setTabDropIndicator((previous) =>
                      previous?.tabId === tab.id && previous.position === position
                        ? previous
                        : { tabId: tab.id, position }
                    )
                  }}
                  onDragLeave={(event) => {
                    const related = event.relatedTarget
                    if (related instanceof Node && event.currentTarget.contains(related)) return
                    setTabDropIndicator((previous) =>
                      previous?.tabId === tab.id ? null : previous
                    )
                  }}
                  onDrop={(event) => {
                    if (!draggingTabId || draggingTabId === tab.id || isClosing) {
                      setDraggingTabId(null)
                      setTabDropIndicator(null)
                      return
                    }
                    event.preventDefault()
                    event.stopPropagation()
                    const rect = event.currentTarget.getBoundingClientRect()
                    const position: DrawerTabDropPosition =
                      event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
                    const draggedId = draggingTabId
                    setDraggingTabId(null)
                    setTabDropIndicator(null)
                    onReorderTab(draggedId, tab.id, position)
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setTabContextMenu({ tab, anchor: event.currentTarget, x: event.clientX, y: event.clientY })
                  }}
                  style={{
                    width: isClosing ? 0 : computedTabWidth,
                    flex: '0 0 auto',
                    marginRight: isClosing ? -TAB_GAP : 0,
                    paddingLeft: isClosing ? 0 : undefined,
                    paddingRight: isClosing ? 0 : undefined,
                    opacity: isClosing ? 0 : isDragging ? 0.45 : 1,
                    pointerEvents: isClosing ? 'none' : undefined,
                    zIndex: isDragging ? 1 : undefined,
                    transition:
                      'width 180ms cubic-bezier(0.22, 1, 0.36, 1), margin-right 180ms cubic-bezier(0.22, 1, 0.36, 1), padding 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 130ms ease, background-color 150ms ease, color 150ms ease'
                  }}
                  className={`app-no-drag group relative flex cursor-pointer items-center gap-1 overflow-hidden rounded-lg px-2 py-1 ui-tab-label outline-none transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--accent)]/40 ${
                    isSelected
                      ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {dropPosition && (
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-y-1 z-10 w-0.5 rounded-full bg-[var(--accent)] ${
                        dropPosition === 'before' ? 'left-0' : 'right-0'
                      }`}
                    />
                  )}
                  <div
                    role="tab"
                    tabIndex={isClosing ? -1 : 0}
                    aria-selected={isSelected}
                    aria-disabled={isClosing}
                    aria-haspopup="menu"
                    onKeyDown={(event) => {
                      if (isClosing) return
                      handleTabKey(event, () => onSelectTab(tab.id), (x, y) => {
                        setTabContextMenu({ tab, anchor: event.currentTarget, x, y })
                      })
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left outline-none"
                  >
                    {tab.kind === 'new-tab' && <PlusIcon size={12} />}
                    {tab.kind === 'subagents' && (
                      <SubAgentTreeIcon
                        size={12}
                        className={DRAWER_TOOL_ICON_CLASS.subagents}
                      />
                    )}
                    {tab.kind === 'browser' && (
                      <BrowserTabFavicon
                        url={tab.faviconUrl}
                        agentControlled={agentBrowserTabIds.has(tab.id)}
                      />
                    )}
                    {tab.kind === 'terminal' && (
                      <TerminalPromptIcon
                        size={11}
                        className={DRAWER_TOOL_ICON_CLASS.terminal}
                      />
                    )}
                    {tab.kind === 'port-forward' && (
                      <PortForwardIcon
                        size={12}
                        className={DRAWER_TOOL_ICON_CLASS['port-forward']}
                      />
                    )}
                    {tab.kind === 'background-tasks' && (
                      <BackgroundTasksIcon
                        size={11}
                        className={DRAWER_TOOL_ICON_CLASS['background-tasks']}
                      />
                    )}
                    <HoverScrollText
                      text={tab.title}
                      title={tab.title}
                      wheelScroll={false}
                      className="min-w-0 flex-1"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isClosing}
                    onClick={(event) => {
                      event.stopPropagation()
                      requestCloseTabs(
                        [tab.id],
                        () => onCloseTab(tab.id),
                        event.currentTarget
                      )
                    }}
                    aria-label={translate("关闭 {0}", { 0: tab.title })}
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <CloseIcon size={10} />
                  </button>
                </div>
              )
            })}
          </HoverAutoScroll>

          <IconButton
            onClick={onAddNewTab}
            aria-label={translate("新标签页")}
            title={translate("新标签页")}
            className="app-no-drag"
          >
            <PlusIcon size={13} />
          </IconButton>
        </div>
        )}

        <div className="app-no-drag flex shrink-0 items-center gap-0.5">
          {isFullscreen ? (
            <Button
              compact
              variant="subtle"
              onClick={onToggleFullscreen}
              aria-label={translate("退出全屏视图")}
              title={translate("退出全屏视图")}
            >
              <Minimize2 size={14} strokeWidth={1.9} />
              <span>{translate("退出全屏视图")}</span>
            </Button>
          ) : (
            <IconButton
              onClick={onToggleFullscreen}
              aria-label={translate("全屏")}
              title={translate("全屏")}
            >
              <ExpandIcon size={13} />
            </IconButton>
          )}
          {!isFullscreen && (
            <IconButton
              onClick={onCollapseDrawer}
              aria-label={translate("收起右侧面板")}
              title={translate("收起")}
            >
              <DrawerToggleIcon size={14} />
            </IconButton>
          )}
        </div>
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {exitingSubagentPane && (
          <div
            aria-hidden="true"
            inert
            className={`pointer-events-none absolute inset-0 z-30 h-full min-h-0 overflow-y-auto bg-[var(--bg-canvas)] ${
              subagentViewMotion === 'back'
                ? 'subagent-pane-exit-forward'
                : 'subagent-pane-exit-back'
            }`}
          >
            {exitingSubagentPane.kind === 'list' ? (
              <SubAgentRunList runs={subAgents} onOpenRun={() => {}} />
            ) : (
              <SubAgentRunDetail
                run={exitingSubagentPane.run}
                onTogglePause={async () => null}
                onOpenAuditDrawer={() => {}}
                onOpenExecSessionView={() => {}}
              />
            )}
          </div>
        )}
        {focusedSubAgent && (
          <div
            data-subagent-detail-scroll
            className={`subagent-detail-scroll relative z-20 h-full min-h-0 overflow-y-auto overscroll-y-contain bg-[var(--bg-canvas)] ${
              subagentViewMotion === 'forward' ? 'subagent-pane-enter-forward' : ''
            }`}
          >
            <SubAgentRunDetail
              key={focusedSubAgent.id}
              run={focusedSubAgent}
              onTogglePause={onToggleSubAgentPause}
              onOpenAuditDrawer={() => {
                onCloseSubAgentConversation?.()
                onOpenToolInTab('audit')
              }}
              onOpenExecSessionView={(sessionId) => {
                onCloseSubAgentConversation?.()
                openTerminalRequest({
                  terminalMode: 'readonly',
                  execSessionId: sessionId
                })
              }}
            />
          </div>
        )}
        {displayedBackgroundTask && (
          <div
            key={displayedBackgroundTask.sessionId}
            data-background-task-detail={displayedBackgroundTask.sessionId}
            aria-hidden={!focusedBackgroundTask}
            inert={!focusedBackgroundTask}
            className={`absolute inset-0 z-20 h-full min-h-0 overflow-hidden bg-[var(--bg-canvas)] ${
              focusedBackgroundTask
                ? backgroundTaskViewMotion === 'forward'
                  ? 'subagent-pane-enter-forward'
                  : ''
                : backgroundTaskViewMotion === 'back'
                  ? 'subagent-pane-exit-back pointer-events-none'
                  : 'subagent-pane-exit-forward pointer-events-none'
            }`}
          >
            <BackgroundTaskDetail task={displayedBackgroundTask} />
          </div>
        )}
        {!focusedSubAgent && orderedBrowserTabs.length > 0 && (
          <Suspense fallback={<div className="h-full bg-[var(--bg-canvas)]" />}>
            {orderedBrowserTabs.map((entry) => {
              const isVisibleBrowser =
                isOpen &&
                !focusedSubAgent &&
                contextMode === 'session' &&
                entry.sessionKey === sessionKey &&
                activeTab?.kind === 'browser' &&
                activeTab.id === entry.tab.id
              return (
                <div
                  key={entry.tab.id}
                  aria-hidden={!isVisibleBrowser}
                  inert={!isVisibleBrowser}
                  className={
                    isVisibleBrowser
                      ? `absolute inset-0 z-10 h-full w-full ${
                          drawerTabAnimating ? 'drawer-tab-pane-enter' : ''
                        }`
                      : 'pointer-events-none absolute inset-0 z-0 h-full w-full opacity-0'
                  }
                >
                  <BrowserPane
                    tabId={entry.tab.id}
                    sessionKey={entry.sessionKey}
                    url={entry.tab.url}
                    isActive={isVisibleBrowser}
                    agentControlled={agentBrowserTabIds.has(entry.tab.id)}
                    onAgentControlSync={(locked) =>
                      onSyncAgentBrowserControl?.(entry.tab.id, locked)
                    }
                    recentUrls={recentBrowserUrls}
                    browserHistory={browserHistory}
                    browserFavorites={browserFavorites}
                    browserDownloads={browserDownloads}
                    browserPasswordDisabledOrigins={browserPasswordDisabledOrigins}
                    onToggleFavorite={onToggleBrowserFavorite}
                    onClearHistory={onClearBrowserHistory}
                    onBeforeSideEffect={
                      contextMode === 'session' ? onBeforeSideEffect : undefined
                    }
                    onNavigate={(nextUrl, nextTitle) =>
                      onUpdateTabUrl(entry.tab.id, nextUrl, nextTitle, entry.sessionKey)
                    }
                    onFaviconChange={(faviconUrl) =>
                      onUpdateTabFavicon(entry.tab.id, faviconUrl, entry.sessionKey)
                    }
                  />
                </div>
              )
            })}
          </Suspense>
        )}

        {!focusedSubAgent && activeTab?.kind !== 'browser' && (
          <div
            ref={drawerScrollRef}
            className={`drawer-tab-scroll relative z-10 h-full min-h-0 bg-[var(--bg-canvas)] ${
              activeTab?.kind === 'audit'
                ? 'overflow-clip'
                : 'overflow-y-auto'
            } ${
              drawerTabAnimating &&
              !focusedSubAgentId &&
              subagentViewMotion !== 'back'
                ? 'drawer-tab-pane-enter'
                : ''
            }`}
          >
        {activeTab?.kind === 'subagents' && (
          <div
            className={
              subagentViewMotion === 'back' ? 'subagent-pane-enter-back' : undefined
            }
          >
            <SubAgentRunList
              runs={subAgents}
              onOpenRun={(runId) => onOpenSubAgentConversation?.(runId)}
            />
          </div>
        )}
        {activeTab?.kind === 'new-tab' && (
          <DrawerLauncher
            contextMode={contextMode}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            resourceDirs={resourceDirs}
            resourceFiles={resourceFiles}
            resourceHosts={resourceHosts}
            subAgents={subAgents}
            mergedDrawerAuditLogs={mergedDrawerAuditLogs}
            tileCounts={tileCounts}
            onOpenToolInTab={onOpenToolInTab}
            onOpenSubAgentConversation={onOpenSubAgentConversation}
            onOpenTerminal={(host) => openTerminalRequest({
              terminalMode: 'remote',
              hostId: host.id,
              title: host.alias
            })}
            onOpenAudit={(id) => {
              setAuditHostFilter('all')
              setAuditCategoryFilter('all')
              setExpandedAuditIds((prev) => ({ ...prev, [id]: true }))
              onOpenToolInTab('audit')
            }}
          />
        )}

        {activeTab?.kind === 'terminal' && (
          <TerminalPanel
            workspaceKey={getTerminalWorkspaceKey(contextMode, activeTab.id)}
            tab={activeTab}
            isOpen={isOpen}
            hosts={allHosts}
            allHosts={allHosts}
            folders={folders}
            sessionLocalDirs={sessionLocalDirs}
            preferredHostIds={
              contextMode === 'asset'
                ? selectedAssetHost
                  ? [selectedAssetHost.id]
                  : []
                : scopedHosts.map((host) => host.id)
            }
            threadId={
              contextMode === 'session' && !sessionKey.startsWith('draft:')
                ? sessionKey
                : undefined
            }
            projectId={projectId}
            projectHostIds={projectHostIds}
            onAddHostToProject={onAddHostToProject}
            onBeforeSideEffect={
              contextMode === 'session' ? onBeforeSideEffect : undefined
            }
            onSelectedTitleChange={handleTerminalSelectedTitleChange}
          />
        )}

        {activeTab?.kind === 'files' && (
          <LocalFileTree
            dirs={resourceDirs}
            files={resourceFiles}
            resourceAuthorizations={
              contextMode === 'session' ? activeResourceAuthorizations : undefined
            }
            hosts={contextMode === 'session' ? allHosts : undefined}
            now={now}
            onOpenHostShell={(hostId, title) =>
              openTerminalRequest({
                terminalMode: 'remote',
                hostId,
                title
              })
            }
            onAddHosts={onOpenHostPicker}
            onAddDir={onAddLocalDir}
            onAddFiles={onAddLocalFiles}
            onRemoveDir={onRemoveLocalDir}
            onRemoveFile={onRemoveLocalFile}
          />
        )}

        {activeTab?.kind === 'port-forward' && (
          <PortForwardPanel
            hosts={allHosts}
            folders={folders}
            preferredHostIds={portForwardPreferredHostIds}
            defaultHostId={defaultPortForwardHostId}
            forwards={portForwards}
            loading={portForwardsLoading}
            error={portForwardsError}
            onCreate={handleCreatePortForward}
            onSetEnabled={handleSetPortForwardEnabled}
            onCloseForward={handleClosePortForward}
            onRenameForward={handleRenamePortForward}
            onRefresh={refreshPortForwards}
          />
        )}

        {activeTab?.kind === 'background-tasks' && contextMode === 'session' && (
          <div
            aria-hidden={backgroundTaskListHidden}
            inert={backgroundTaskListHidden}
            className={
              focusedBackgroundTask
                ? backgroundTaskViewMotion === 'forward'
                  ? 'subagent-pane-exit-forward'
                  : ''
                : backgroundTaskViewMotion === 'back' && exitingBackgroundTask
                  ? 'subagent-pane-enter-back'
                  : ''
            }
          >
            <BackgroundTasksPanel
              tasks={backgroundTasks}
              onOpenTask={handleOpenBackgroundTask}
            />
          </div>
        )}

        {activeTab?.kind === 'audit' && (
          <div className="flex h-full min-h-0 flex-col">
            {contextMode === 'session' && (
              <div className="flex items-center gap-1.5 border-b border-[var(--border-panel)] px-3 py-2">
                <Select
                  id="audit-host-filter"
                  ariaLabel={translate("按主机筛选")}
                  value={auditHostFilter}
                  options={[
                    {
                      value: 'all',
                      label: translate("全部 ({0})", { 0: Math.max(drawerAuditTotal, filteredAudits.length) })
                    },
                    ...auditHostOptions.map((host) => ({
                      value: host.id,
                      label: host.alias
                    }))
                  ]}
                  onChange={setAuditHostFilter}
                  size="xs"
                  variant="canvas"
                  className="h-7 min-w-0 flex-1 rounded-md"
                  minMenuWidth={160}
                />
              </div>
            )}

            <div data-density="dense" className="flex items-center gap-1.5 border-b border-[var(--border-panel)] px-3 py-2">
              <SettingChoices
                label={translate("Agent 命令记录")}
                value={auditCategoryFilter}
                options={[
                  { value: 'all', label: translate("全部") },
                  { value: 'readonly', label: translate("只读") },
                  { value: 'mutation', label: translate("变更") }
                ] as const}
                onChange={({ value }) => setAuditCategoryFilter(value)}
              />
            </div>

            <div
              onScroll={handleDrawerAuditScroll}
              className="min-h-0 flex-1 overflow-y-auto"
            >
            {drawerAuditError && (
              <div className="mx-3 mt-3 flex items-center justify-between gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 ui-feedback text-[var(--status-err-ink)]">
                <span className="min-w-0 [overflow-wrap:anywhere]">{translate("读取命令记录失败：")}{drawerAuditError}</span>
                <Button
                  compact
                  variant="danger"
                  onClick={() => setDrawerAuditReloadNonce((value) => value + 1)}
                >
                  {translate("重试")}
                </Button>
              </div>
            )}
            {drawerAuditLoading && filteredAudits.length === 0 ? (
              <div className="flex items-center justify-center gap-2 p-8 ui-status-label text-[var(--ink-secondary)]">
                <ActivityRingIcon size={11} />
                <span>{translate("正在加载 Agent 命令记录…")}</span>
              </div>
            ) : filteredAudits.length === 0 ? (
              <div className="p-8 text-center ui-help-text text-[var(--ink-secondary)]">
                {drawerAuditError ? translate("暂时无法读取 Agent 命令记录") : translate("暂无 Agent 命令记录")}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {filteredAudits.map((entry) => (
                  <DrawerAuditRow
                    key={entry.id}
                    entry={entry}
                    expanded={Boolean(expandedAuditIds[entry.id])}
                    outputState={auditOutputs[entry.id]}
                    onExpand={(expanded) => {
                      setExpandedAuditIds((prev) => ({ ...prev, [entry.id]: expanded }))
                      if (expanded && entry.status !== 'pending') void loadAuditOutput(entry)
                    }}
                    onViewTerminal={(execSessionId) => openTerminalRequest({ terminalMode: 'readonly', execSessionId })}
                  />
                ))}
              </div>
            )}
            {drawerAuditHasMore && (
              <div className="flex justify-center px-3 py-3">
                <Button
                  compact
                  variant="outline"
                  onClick={() => void loadMoreDrawerAuditLogs()}
                  loading={drawerAuditLoadingMore}
                  className="max-w-full"
                >
                  <span>
                    {drawerAuditLoadingMore
                      ? translate("正在加载…")
                      : translate("加载更多（已加载 {0} / 共 {1} 条）", { 0: filteredAudits.length, 1: Math.max(
                          drawerAuditTotal,
                          filteredAudits.length
                        ) })}
                  </span>
                </Button>
              </div>
            )}
            </div>
          </div>
        )}

        {activeTab?.kind === 'metrics' && (
          <MetricsPanel
            isOpen={isOpen}
            resetKey={`${contextMode}:${sessionKey}`}
            metricHosts={metricHosts}
            folders={folders}
            visibleMetricHosts={visibleMetricHosts}
            selectedMetricHostIds={selectedMetricHostIds}
            updateMetricSelection={updateMetricSelection}
            metricsByHost={metricsByHost}
            samplingHostIds={metricSamplingHostIds}
            errorsByHost={metricErrorsByHost}
            metricHostRevealRequest={metricHostRevealRequest}
            scrollContainerRef={drawerScrollRef}
            onSampleHostMetrics={onSampleHostMetrics}
            onClearHostMetrics={onClearHostMetrics}
          />
        )}
          </div>
        )}
      </div>
      <DrawerTabContextMenu
        state={tabContextMenu}
        tabs={tabs}
        onClose={() => setTabContextMenu(null)}
        onCloseTab={(tabId) => requestCloseTabs([tabId], () => onCloseTab(tabId))}
        onCloseOtherTabs={(tabId) =>
          requestCloseTabs(
            tabs.filter((tab) => tab.id !== tabId).map((tab) => tab.id),
            () => onCloseOtherTabs(tabId)
          )
        }
        onCloseTabsToRight={(tabId) => {
          const index = tabs.findIndex((tab) => tab.id === tabId)
          if (index < 0) return
          requestCloseTabs(
            tabs.slice(index + 1).map((tab) => tab.id),
            () => onCloseTabsToRight(tabId)
          )
        }}
        onCloseAllTabs={() =>
          requestCloseTabs(
            tabs.map((tab) => tab.id),
            () => onCloseAllTabs()
          )
        }
        onDuplicateTab={onDuplicateTab}
      />
      <AnchoredConfirmBubble
        anchor={pendingLocalShellClose?.anchor ?? null}
        title={
          pendingLocalShellClose?.localShellCount === 1
            ? translate("关闭本地终端？")
            : translate("关闭 {0} 个本地终端？", { 0: pendingLocalShellClose?.localShellCount ?? 0 })
        }
        description={translate("关闭后将终止正在运行的本地终端会话，其中未完成的命令可能会被中断。")}
        confirmLabel={translate("关闭终端")}
        onCancel={() => setPendingLocalShellClose(null)}
        onConfirm={confirmLocalShellClose}
      />
      <ConfirmDialog
        open={
          pendingLocalShellClose !== null &&
          !pendingLocalShellClose.anchor
        }
        title={
          pendingLocalShellClose?.localShellCount === 1
            ? translate("关闭本地终端？")
            : translate("关闭 {0} 个本地终端？", { 0: pendingLocalShellClose?.localShellCount ?? 0 })
        }
        description={translate("关闭后将终止正在运行的本地终端会话，其中未完成的命令可能会被中断。")}
        confirmLabel={translate("关闭终端")}
        tone="danger"
        onCancel={() => setPendingLocalShellClose(null)}
        onConfirm={confirmLocalShellClose}
      />
    </aside>
  )
}
