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
import { SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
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
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CommandTraceIcon,
  CopyIcon,
  DrawerToggleIcon,
  ExpandIcon,
  FolderIcon,
  GlobeIcon,
  MetricsPulseIcon,
  PlusIcon,
  PortForwardIcon,
  SearchIcon,
  SubAgentGlyph,
  SubAgentTreeIcon,
  TerminalPromptIcon,
  VirtualCursorIcon
} from './Icons'
import { HoverAutoScroll, HoverScrollText } from './HoverScroll'
import { Collapse } from './Collapse'
import {
  DrawerTabContextMenu,
  type DrawerTabContextMenuState
} from './DrawerTabContextMenu'
import { formatBrowserTabTitle, normalizeBrowserUrl } from '@shared/browser-url'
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
import { AuditStatusIcon, getAuditStatusMeta } from './AuditStatusMarker'
import { formatCommandDuration } from '../utils/format-duration'
import { formatHostAlias } from '../utils/host-alias'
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

const BrowserPane = lazy(() =>
  import('./BrowserPane').then((m) => ({ default: m.BrowserPane }))
)
interface AuditOutputState {
  key: string
  status: 'loading' | 'ready' | 'error'
  content?: string
  error?: string
}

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

function getAuditOutputKey(entry: AuditLogEntry): string {
  return `${entry.status}:${entry.sessionId ?? ''}:${entry.durationMs ?? ''}:${entry.outputSize ?? ''}`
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

function createSessionTiles(): Array<{
  kind: Exclude<DrawerTabKind, 'new-tab'>
  title: string
  Icon: typeof TerminalPromptIcon
}> {
  return [
    { kind: 'terminal', title: translate("终端"), Icon: TerminalPromptIcon },
    { kind: 'background-tasks', title: translate("后台任务"), Icon: BackgroundTasksIcon },
    { kind: 'subagents', title: translate("子代理"), Icon: SubAgentTreeIcon },
    { kind: 'files', title: translate("资源目录"), Icon: FolderIcon },
    { kind: 'browser', title: translate("网页"), Icon: GlobeIcon },
    { kind: 'port-forward', title: translate("端口转发"), Icon: PortForwardIcon },
    { kind: 'metrics', title: translate("性能卡片"), Icon: MetricsPulseIcon }
  ]
}

function createAssetTiles(): Array<{
  kind: Exclude<DrawerTabKind, 'new-tab'>
  title: string
  Icon: typeof TerminalPromptIcon
}> {
  return [
    { kind: 'terminal', title: translate("终端"), Icon: TerminalPromptIcon },
    { kind: 'port-forward', title: translate("端口转发"), Icon: PortForwardIcon },
    { kind: 'metrics', title: translate("性能卡片"), Icon: MetricsPulseIcon },
    { kind: 'audit', title: translate("Agent 命令记录"), Icon: CommandTraceIcon }
  ]
}

const DRAWER_TOOL_ICON_CLASS: Record<Exclude<DrawerTabKind, 'new-tab'>, string> = {
  subagents: 'text-[var(--icon-subagent)]',
  terminal: 'text-[var(--icon-remote-shell)]',
  files: 'text-[var(--icon-folder)]',
  browser: 'text-[var(--icon-browser)]',
  'port-forward': 'text-[var(--icon-port-forward)]',
  metrics: 'text-[var(--icon-metrics)]',
  audit: 'text-[var(--icon-audit)]',
  'background-tasks': 'text-[var(--accent)]'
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
  const [copiedAuditId, setCopiedAuditId] = useState<string | null>(null)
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
  const copiedAuditResetTimerRef = useRef<number | null>(null)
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
      if (copiedAuditResetTimerRef.current !== null) {
        window.clearTimeout(copiedAuditResetTimerRef.current)
      }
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
  }, [])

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

  const handleCopyAuditCommand = (id: string, command: string) => {
    void navigator.clipboard?.writeText(command)
    setCopiedAuditId(id)
    if (copiedAuditResetTimerRef.current !== null) {
      window.clearTimeout(copiedAuditResetTimerRef.current)
    }
    copiedAuditResetTimerRef.current = window.setTimeout(() => {
      copiedAuditResetTimerRef.current = null
      setCopiedAuditId((prev) => (prev === id ? null : prev))
    }, 1500)
  }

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

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return null
    return {
      dirs: resourceDirs.filter((dir) => dir.toLowerCase().includes(q)),
      files: resourceFiles.filter((file) => file.toLowerCase().includes(q)),
      hosts: resourceHosts.filter(
        (h) => h.alias.toLowerCase().includes(q) || h.hostname.toLowerCase().includes(q)
      ),
      subAgents: subAgents.filter(
        (s) => s.title.toLowerCase().includes(q) || s.hostAlias.toLowerCase().includes(q)
      ),
      audits: mergedDrawerAuditLogs.filter(
        (a) =>
          a.command.toLowerCase().includes(q) ||
          a.summary.toLowerCase().includes(q) ||
          a.hostAlias.toLowerCase().includes(q)
      )
    }
  }, [
    searchQuery,
    contextMode,
    resourceDirs,
    resourceFiles,
    resourceHosts,
    subAgents,
    mergedDrawerAuditLogs
  ])

  const launcherTiles = contextMode === 'asset' ? createAssetTiles() : createSessionTiles()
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
        {focusedSubAgent ? (
          <div className="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              onClick={() => onCloseSubAgentConversation?.()}
              aria-label={translate("返回之前的标签页")}
              title={translate("返回")}
              className="app-no-drag inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ChevronLeftIcon size={13} />
              <span>{translate("返回")}</span>
            </button>
          </div>
        ) : focusedBackgroundTask ? (
          <div className="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              onClick={handleCloseBackgroundTask}
              aria-label={translate("返回后台任务")}
              title={translate("返回后台任务")}
              className="app-no-drag inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ChevronLeftIcon size={13} />
              <span>{translate("返回")}</span>
            </button>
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
                  role="tab"
                  tabIndex={isClosing ? -1 : 0}
                  aria-selected={isSelected}
                  draggable={canDrag}
                  onClick={() => {
                    if (!isClosing) onSelectTab(tab.id)
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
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
                    setTabContextMenu({ tab, x: event.clientX, y: event.clientY })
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
                  className={`app-no-drag group relative flex cursor-pointer items-center gap-1 overflow-hidden rounded-lg px-2 py-1 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent)]/40 ${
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
                  <div className="flex min-w-0 flex-1 items-center gap-1 text-left">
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

          <button
            type="button"
            onClick={onAddNewTab}
            aria-label={translate("新标签页")}
            title={translate("新标签页")}
            className="app-no-drag inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <PlusIcon size={13} />
          </button>
        </div>
        )}

        <div className="app-no-drag flex shrink-0 items-center gap-0.5">
          {isFullscreen ? (
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={translate("退出全屏视图")}
              title={translate("退出全屏视图")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Minimize2 size={14} strokeWidth={1.9} />
              <span>{translate("退出全屏视图")}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={translate("全屏")}
              title={translate("全屏")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ExpandIcon size={13} />
            </button>
          )}
          {!isFullscreen && (
            <button
              type="button"
              onClick={onCollapseDrawer}
              aria-label={translate("收起右侧面板")}
              title={translate("收起")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <DrawerToggleIcon size={14} />
            </button>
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
          <div className="mx-auto flex h-full max-w-[380px] flex-col justify-center px-5 pb-12">
            <form
              className="relative"
              onSubmit={(e) => {
                e.preventDefault()
                if (contextMode !== 'session') return
                const normalized = normalizeBrowserUrl(searchQuery)
                if (normalized) {
                  setSearchQuery('')
                  onOpenToolInTab('browser', {
                    url: normalized,
                    title: formatBrowserTabTitle(normalized)
                  })
                }
              }}
            >
              <label htmlFor="drawer-quick-search" className="sr-only">
                {contextMode === 'session' ? translate("搜索或输入网址") : translate("搜索")}
              </label>
              <SearchIcon
                size={14}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
              />
              <input
                id="drawer-quick-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={contextMode === 'session' ? translate("搜索或输入网址") : translate("搜索")}
                className="w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2 pl-9 pr-3.5 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
              />
            </form>

            {searchResults ? (
              <div className="mt-4 divide-y divide-[var(--border-hairline)]">
                {searchResults.dirs.length === 0 &&
                searchResults.files.length === 0 &&
                searchResults.hosts.length === 0 &&
                searchResults.subAgents.length === 0 &&
                searchResults.audits.length === 0 ? (
                  <p className="py-4 text-center text-[13.5px] text-[var(--ink-secondary)]">{translate("无匹配结果")}</p>
                ) : (
                  <>
                    {searchResults.dirs.map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        onClick={() => onOpenToolInTab('files')}
                        className="flex w-full items-center justify-between py-2 text-left text-[13.5px]"
                      >
                        <span className="truncate font-mono text-[var(--ink-primary)]">{dir}</span>
                        <span className="shrink-0 text-[var(--ink-secondary)]">{translate("目录")}</span>
                      </button>
                    ))}
                    {searchResults.files.map((file) => (
                      <button
                        key={file}
                        type="button"
                        onClick={() => onOpenToolInTab('files')}
                        className="flex w-full items-center justify-between py-2 text-left text-[13.5px]"
                      >
                        <span className="truncate font-mono text-[var(--ink-primary)]">{file}</span>
                        <span className="shrink-0 text-[var(--ink-secondary)]">{translate("文件")}</span>
                      </button>
                    ))}
                    {searchResults.hosts.map((host) => (
                      <button
                        key={host.id}
                        type="button"
                        onClick={() =>
                          openTerminalRequest({
                            terminalMode: 'remote',
                            hostId: host.id,
                            title: host.alias
                          })
                        }
                        className="flex w-full items-center justify-between py-2 text-left text-[13.5px]"
                      >
                        <span className="font-mono text-[var(--ink-primary)]">{host.alias}</span>
                        <span className="text-[var(--ink-secondary)]">Shell</span>
                      </button>
                    ))}
                    {searchResults.subAgents.map((run, idx) => (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => onOpenSubAgentConversation?.(run.id)}
                        className="flex w-full min-w-0 items-center justify-between gap-2 overflow-hidden py-2 text-left text-[13.5px]"
                      >
                        <span className="inline-flex min-w-0 flex-1 items-center gap-2 text-[var(--ink-primary)]">
                          <SubAgentGlyph variant={idx} size={13} />
                          <span className="truncate">{run.title}</span>
                        </span>
                        <span className="shrink-0 text-[var(--ink-secondary)]">
                          {translate(SUB_AGENT_STATUS_LABELS[run.status])}
                        </span>
                      </button>
                    ))}
                    {searchResults.audits.slice(0, 4).map((audit) => (
                      <button
                        key={audit.id}
                        type="button"
                        onClick={() => {
                          setAuditHostFilter('all')
                          setExpandedAuditIds((prev) => ({ ...prev, [audit.id]: true }))
                          onOpenToolInTab('audit')
                        }}
                        className="block w-full py-2 text-left"
                      >
                        <div className="truncate font-mono text-[13px] text-[var(--ink-primary)]">
                          {audit.command}
                        </div>
                        <div className="text-[12.5px] text-[var(--ink-secondary)]">
                          {formatHostAlias(audit.hostAlias)} · {audit.summary}
                        </div>
                      </button>
                    ))}
                  </>
                )}
              </div>
            ) : (
              <div className="mt-5">
                <div
                  className={`grid gap-2 ${
                    contextMode === 'asset'
                      ? launcherTiles.length > 3
                        ? 'grid-cols-2'
                        : 'grid-cols-3'
                      : 'grid-cols-2'
                  }`}
                >
                  {launcherTiles.map(({ kind, title, Icon }) => {
                    const count = tileCounts[kind]
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => onOpenToolInTab(kind)}
                        className="flex flex-col items-start gap-2.5 rounded-2xl bg-[var(--bg-subtle)] p-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <div className="flex w-full items-center justify-between">
                          <Icon
                            size={15}
                            className={DRAWER_TOOL_ICON_CLASS[kind]}
                          />
                          {count !== undefined && (
                            <span
                              className={`font-mono text-[12px] tabular-nums ${
                                count === 0
                                  ? 'text-[var(--ink-secondary)]'
                                  : 'font-semibold text-[var(--accent)]'
                              }`}
                            >
                              {count}
                            </span>
                          )}
                        </div>
                        <span className="whitespace-nowrap text-[13.5px] font-medium text-[var(--ink-primary)]">
                          {title}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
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
                  className="h-7 min-w-0 flex-1 rounded-md text-[12.5px]"
                  minMenuWidth={160}
                />
              </div>
            )}

            <div className="flex items-center gap-1.5 border-b border-[var(--border-panel)] px-3 py-2">
              <div className="inline-flex shrink-0 rounded-md bg-[var(--bg-subtle)] p-0.5 text-[12.5px]">
                {(
                  [
                    ['all', translate("全部")],
                    ['readonly', translate("只读")],
                    ['mutation', translate("变更")]
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setAuditCategoryFilter(val)}
                    aria-pressed={auditCategoryFilter === val}
                    className={`whitespace-nowrap rounded px-2 py-0.5 transition-colors ${
                      auditCategoryFilter === val
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div
              onScroll={handleDrawerAuditScroll}
              className="min-h-0 flex-1 overflow-y-auto"
            >
            {drawerAuditError && (
              <div className="mx-3 mt-3 flex items-center justify-between gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 text-[12px] text-[var(--status-err-ink)]">
                <span>{translate("读取命令记录失败：")}{drawerAuditError}</span>
                <button
                  type="button"
                  onClick={() => setDrawerAuditReloadNonce((value) => value + 1)}
                  className="shrink-0 font-medium"
                >{translate("重试")}</button>
              </div>
            )}
            {drawerAuditLoading && filteredAudits.length === 0 ? (
              <div className="flex items-center justify-center gap-2 p-8 text-[13px] text-[var(--ink-secondary)]">
                <ActivityRingIcon size={11} />
                <span>{translate("正在加载 Agent 命令记录…")}</span>
              </div>
            ) : filteredAudits.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                {drawerAuditError ? translate("暂时无法读取 Agent 命令记录") : translate("暂无 Agent 命令记录")}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {filteredAudits.map((entry) => {
                  const isPending = entry.status === 'pending'
                  const isRunning = entry.status === 'running'
                  const isExpanded = isPending || Boolean(expandedAuditIds[entry.id])
                  const outputKey = getAuditOutputKey(entry)
                  const outputState = auditOutputs[entry.id]
                  const hasCurrentOutput = outputState?.key === outputKey
                  const fullOutput =
                    hasCurrentOutput && outputState?.status === 'ready'
                      ? outputState.content ?? ''
                      : undefined
                  const isLoadingOutput =
                    !isPending &&
                    !isRunning &&
                    (!hasCurrentOutput || outputState?.status === 'loading')
                  const outputError =
                    !isPending &&
                    !isRunning &&
                    hasCurrentOutput &&
                    outputState?.status === 'error'
                      ? outputState.error ?? translate("无法读取完整输出")
                      : null
                  const displayOutput =
                    fullOutput !== undefined ? fullOutput || entry.outputPreview : entry.outputPreview
                  const backgroundSessionId = entry.sessionId
                  const isBackgroundSession = backgroundSessionId !== undefined
                  const statusMeta = getAuditStatusMeta(entry)

                  return (
                    <div
                      key={entry.id}
                      data-audit-entry-id={entry.id}
                      className="px-3.5 py-2.5"
                    >
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => {
                          const nextExpanded = !isExpanded
                          setExpandedAuditIds((prev) => ({
                            ...prev,
                            [entry.id]: nextExpanded
                          }))
                          if (nextExpanded && !isPending) void loadAuditOutput(entry)
                        }}
                        className="flex w-full items-start justify-between gap-2 text-left"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-1.5">
                          <ChevronRightIcon
                            size={12}
                            className={`mt-1 shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                              isExpanded ? 'rotate-90' : ''
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                              {entry.summary}
                            </div>
                            <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
                              <span className="shrink-0 whitespace-nowrap tabular-nums">
                                {entry.timestamp}
                              </span>
                              <span
                                className="min-w-0 flex-1 truncate font-mono"
                                title={formatHostAlias(entry.hostAlias)}
                              >
                                {formatHostAlias(entry.hostAlias)}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span
                            className="inline-flex items-center gap-1 whitespace-nowrap text-[12.5px]"
                            style={{ color: statusMeta.color }}
                            title={statusMeta.label}
                          >
                            <AuditStatusIcon entry={entry} size={15} />
                            <span>{statusMeta.label}</span>
                          </span>
                          {entry.durationMs !== undefined && entry.durationMs > 0 && (
                            <span className="whitespace-nowrap text-[12.5px] tabular-nums text-[var(--ink-secondary)]">
                              {isBackgroundSession ? (translate("等待") + " ") : ''}
                              {formatCommandDuration(entry.durationMs)}
                            </span>
                          )}
                        </div>
                      </button>

                      <Collapse open={isExpanded}>
                        <div className="ml-4 mt-2 space-y-2 rounded-lg bg-[var(--bg-subtle)] p-2.5 text-[12.5px]">
                          <div className="flex min-w-0 items-start justify-between gap-2">
                            <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[var(--ink-primary)]">
                              $ {entry.command}
                            </code>
                            <button
                              type="button"
                              onClick={() => handleCopyAuditCommand(entry.id, entry.command)}
                              aria-label={translate("复制命令")}
                              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              {copiedAuditId === entry.id ? (
                                <CheckIcon size={11} />
                              ) : (
                                <CopyIcon size={11} />
                              )}
                            </button>
                          </div>
                          {isLoadingOutput && (
                            <div className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-secondary)]">
                              <ActivityRingIcon size={9} />
                              <span>{translate("正在加载完整输出...")}</span>
                            </div>
                          )}
                          {outputError && (
                            <div className="text-[11.5px] text-[var(--status-err-ink)]">{translate("完整输出读取失败：")}{outputError}
                            </div>
                          )}
                          {displayOutput && (
                            <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg-canvas)] px-2 py-1.5 font-mono text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                              {displayOutput}
                            </pre>
                          )}
                          {isPending && (
                            <div className="pt-1 text-[12px] text-[var(--status-warn-text)]">{translate("请在输入框上方的审批卡中处理")}</div>
                          )}
                          {isRunning && (
                            <div className="inline-flex items-center gap-1 pt-1 text-[11.5px] text-[var(--ink-secondary)]">
                              <ActivityRingIcon size={9} />
                              <span>{translate("命令正在执行中...")}</span>
                            </div>
                          )}
                          {backgroundSessionId && (
                            <button
                              type="button"
                              onClick={() =>
                                openTerminalRequest({
                                  terminalMode: 'readonly',
                                  execSessionId: backgroundSessionId
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-[var(--accent-link)] transition-colors hover:bg-[var(--accent-soft-bg)]"
                            >
                              <TerminalPromptIcon size={11} />
                              <span>{translate("在终端查看")}</span>
                            </button>
                          )}
                        </div>
                      </Collapse>
                    </div>
                  )
                })}
              </div>
            )}
            {drawerAuditHasMore && (
              <div className="flex justify-center px-3 py-3">
                <button
                  type="button"
                  onClick={() => void loadMoreDrawerAuditLogs()}
                  disabled={drawerAuditLoadingMore}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {drawerAuditLoadingMore && <ActivityRingIcon size={9} />}
                  <span>
                    {drawerAuditLoadingMore
                      ? translate("正在加载…")
                      : translate("加载更多（已加载 {0} / 共 {1} 条）", { 0: filteredAudits.length, 1: Math.max(
                          drawerAuditTotal,
                          filteredAudits.length
                        ) })}
                  </span>
                </button>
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
