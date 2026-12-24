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
  type ReactNode,
  type UIEvent
} from 'react'
import { Minimize2 } from 'lucide-react'
import { SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
import { getHostAccounts, getHostAddresses, getHostJumpChains } from '@shared/host-utils'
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
  ArrowUpIcon,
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
  HostNodeIcon,
  MetricsPulseIcon,
  PlusIcon,
  PortForwardIcon,
  RefreshIcon,
  SearchIcon,
  SubAgentGlyph,
  SubAgentTreeIcon,
  TerminalPromptIcon,
  TrashIcon,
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
import { HostPickerModal } from './HostPickerModal'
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
  ensureMetricHostSelected,
  getDefaultMetricHostIds,
  METRICS_CARD_SELECTION_STORAGE_KEY,
  METRICS_DASHBOARD_SELECTION_KEY,
  parseMetricsSelectionStore,
  resolveVisibleMetricHosts,
  serializeMetricsSelectionStore
} from '../utils/metrics-card-selection'
import {
  canAttemptHostMetricsSample,
  HOST_METRICS_POLL_INTERVAL_MS,
  recordHostMetricsFailure,
  type HostMetricsBackoffState
} from '../utils/metrics-poll-backoff'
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
  metricHostRevealRequest?: MetricHostRevealRequest | null
  onMetricHostRevealRequestHandled?: (nonce: number) => void
  onSampleHostMetrics?: (hostId: string) => Promise<{ ok: boolean; error?: string }>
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

const SESSION_TILES: Array<{
  kind: Exclude<DrawerTabKind, 'new-tab'>
  title: string
  Icon: typeof TerminalPromptIcon
}> = [
  { kind: 'terminal', title: '终端', Icon: TerminalPromptIcon },
  { kind: 'background-tasks', title: '后台任务', Icon: BackgroundTasksIcon },
  { kind: 'subagents', title: '子代理', Icon: SubAgentTreeIcon },
  { kind: 'files', title: '资源目录', Icon: FolderIcon },
  { kind: 'browser', title: '网页', Icon: GlobeIcon },
  { kind: 'port-forward', title: '端口转发', Icon: PortForwardIcon },
  { kind: 'metrics', title: '性能卡片', Icon: MetricsPulseIcon }
]

const ASSET_TILES: Array<{
  kind: Exclude<DrawerTabKind, 'new-tab'>
  title: string
  Icon: typeof TerminalPromptIcon
}> = [
  { kind: 'terminal', title: '终端', Icon: TerminalPromptIcon },
  { kind: 'port-forward', title: '端口转发', Icon: PortForwardIcon },
  { kind: 'metrics', title: '性能卡片', Icon: MetricsPulseIcon },
  { kind: 'audit', title: 'Agent 命令记录', Icon: CommandTraceIcon }
]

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
const METRIC_CARD_REMOVE_ANIMATION_MS = 220

const METRIC_TREND_SLOTS = 180
const EMPTY_METRIC_HOST_SELECTION: string[] = []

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

function loadMetricSelectionStore(): Record<string, string[]> {
  try {
    return parseMetricsSelectionStore(
      window.localStorage.getItem(METRICS_CARD_SELECTION_STORAGE_KEY)
    )
  } catch {
    return {}
  }
}

function persistMetricSelectionStore(store: Readonly<Record<string, readonly string[]>>): void {
  try {
    window.localStorage.setItem(
      METRICS_CARD_SELECTION_STORAGE_KEY,
      serializeMetricsSelectionStore(store)
    )
  } catch {}
}

function buildSparkPoints(
  values: number[],
  width: number,
  height: number,
  maxValue = 100,
  totalSlots?: number
): Array<{ x: number; y: number }> {
  if (values.length === 0) return []
  const padY = 4
  const usableHeight = height - padY * 2
  const scaleMax = Math.max(0.0001, maxValue)
  const toY = (v: number) => {
    const clamped = Math.max(0, Math.min(scaleMax, v))
    return height - padY - (clamped / scaleMax) * usableHeight
  }
  if (totalSlots && totalSlots > 1) {
    const visible = values.slice(-totalSlots)
    const offset = totalSlots - visible.length
    if (visible.length === 1) {
      const y = toY(visible[0]!)
      return [
        { x: Math.max(0, width - width / (totalSlots - 1)), y },
        { x: width, y }
      ]
    }
    return visible.map((v, i) => ({
      x: ((offset + i) / (totalSlots - 1)) * width,
      y: toY(v)
    }))
  }
  if (values.length === 1) {
    const y = toY(values[0]!)
    return [
      { x: 0, y },
      { x: width, y }
    ]
  }
  return values.map((v, i) => ({
    x: (i / (values.length - 1)) * width,
    y: toY(v)
  }))
}

function buildSparkPath(
  values: number[],
  width: number,
  height: number,
  maxValue = 100,
  totalSlots?: number
): string {
  const pts = buildSparkPoints(values, width, height, maxValue, totalSlots)
  if (pts.length === 0) return ''
  return pts
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(' ')
}

function buildSparkAreaPath(
  values: number[],
  width: number,
  height: number,
  maxValue = 100,
  totalSlots?: number
): string {
  const pts = buildSparkPoints(values, width, height, maxValue, totalSlots)
  if (pts.length === 0) return ''
  const line = pts
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(' ')
  const firstX = pts[0]!.x.toFixed(1)
  const lastX = pts[pts.length - 1]!.x.toFixed(1)
  return `${line} L${lastX},${height} L${firstX},${height} Z`
}

interface VisibleTrendPeak {
  x: number
  y: number
  value: number
  color: string
}

function findVisibleTrendPeak(
  seriesList: ReadonlyArray<{ values: number[]; color: string }>,
  maxValue: number,
  totalSlots: number,
  width: number,
  height: number
): VisibleTrendPeak | null {
  const padY = 4
  const usableHeight = height - padY * 2
  const scaleMax = Math.max(0.0001, maxValue)
  let peak: VisibleTrendPeak | null = null

  for (const series of seriesList) {
    const visible = series.values.slice(-totalSlots)
    const offset = totalSlots - visible.length
    visible.forEach((value, index) => {
      if (!Number.isFinite(value) || (peak !== null && value <= peak.value)) return
      const clamped = Math.max(0, Math.min(scaleMax, value))
      const slot = Math.max(0, Math.min(totalSlots - 1, offset + index))
      peak = {
        x: (slot / Math.max(1, totalSlots - 1)) * width,
        y: height - padY - (clamped / scaleMax) * usableHeight,
        value,
        color: series.color
      }
    })
  }

  return peak
}

function formatThroughput(mbps?: number): string {
  if (mbps === undefined || !Number.isFinite(mbps)) return '--'
  if (mbps <= 0) return '0 B/s'
  if (mbps < 1) {
    const kbps = mbps * 1024
    return `${kbps >= 100 ? Math.round(kbps) : kbps.toFixed(kbps >= 10 ? 0 : 1)} KB/s`
  }
  return `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(2).replace(/\.?0+$/, '')} MB/s`
}

const METRIC_GREEN = '#10b981'
const METRIC_RED = '#f43f5e'
const METRIC_BLUE = '#3b82f6'
const METRIC_AMBER = '#f59e0b'
const METRIC_VIOLET = '#8b5cf6'

function formatMemSize(mb?: number): string {
  if (mb === undefined || !Number.isFinite(mb)) return '--'
  if (mb >= 1024) {
    const gb = mb / 1024
    return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1).replace(/\.0$/, '')}G`
  }
  return `${Math.round(mb)}M`
}

function formatDiskGB(gb: number): string {
  if (!Number.isFinite(gb)) return '--'
  if (gb >= 1024) return `${(gb / 1024).toFixed(1).replace(/\.0$/, '')}T`
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1).replace(/\.0$/, '')}G`
}

function getRingColor(percent: number, baseColor: string): string {
  if (percent >= 92) return '#ef4444'
  if (percent >= 80 && baseColor !== METRIC_RED) return METRIC_AMBER
  return baseColor
}

type MetricTrendMode = 'performance' | 'network' | 'disk'

const METRIC_TREND_OPTIONS: Array<{
  id: MetricTrendMode
  label: string
  title: string
}> = [
  { id: 'performance', label: '性能', title: 'CPU 与内存使用率' },
  { id: 'network', label: '网络', title: '网络上下行速率' },
  { id: 'disk', label: '磁盘', title: '磁盘读写速率' }
]

function MetricTrendChart({
  hostId,
  hostAlias,
  snapshot
}: {
  hostId: string
  hostAlias: string
  snapshot: HostMetricSnapshot
}) {
  const [mode, setMode] = useState<MetricTrendMode>('performance')
  const networkRx = snapshot.networkRxMBps ?? snapshot.networkMBps
  const networkTx = snapshot.networkTxMBps
  const netRxSeries =
    snapshot.networkRxSeries ?? (networkRx !== undefined ? [networkRx] : [])
  const netTxSeries =
    snapshot.networkTxSeries ?? (networkTx !== undefined ? [networkTx] : [])
  const diskReadSeries =
    snapshot.diskReadSeries ??
    (snapshot.diskReadMBps !== undefined ? [snapshot.diskReadMBps] : [])
  const diskWriteSeries =
    snapshot.diskWriteSeries ??
    (snapshot.diskWriteMBps !== undefined ? [snapshot.diskWriteMBps] : [])

  const primarySeries =
    mode === 'performance'
      ? snapshot.cpuSeries
      : mode === 'network'
        ? netRxSeries
        : diskReadSeries
  const secondarySeries =
    mode === 'performance'
      ? snapshot.memorySeries
      : mode === 'network'
        ? netTxSeries
        : diskWriteSeries
  const hasData = primarySeries.length > 0 || secondarySeries.length > 0
  const visiblePrimarySeries = primarySeries.slice(-METRIC_TREND_SLOTS)
  const visibleSecondarySeries = secondarySeries.slice(-METRIC_TREND_SLOTS)
  const rawPeak = Math.max(0, ...visiblePrimarySeries, ...visibleSecondarySeries)
  const scaleMax =
    mode === 'performance' ? 100 : Math.max(0.05, rawPeak * 1.15)
  const peak = findVisibleTrendPeak(
    [
      { values: primarySeries, color: METRIC_GREEN },
      { values: secondarySeries, color: METRIC_RED }
    ],
    scaleMax,
    METRIC_TREND_SLOTS,
    280,
    58
  )
  const peakValueLabel = peak
    ? mode === 'performance'
      ? `${Math.round(peak.value)}%`
      : formatThroughput(peak.value)
    : ''
  const ariaLabel =
    mode === 'performance'
      ? `${hostAlias} CPU 与内存使用率趋势图`
      : mode === 'network'
        ? `${hostAlias} 网络上下行速率趋势图`
        : `${hostAlias} 磁盘读写速率趋势图`
  const chartAriaLabel = peak
    ? `${ariaLabel}，15 分钟内峰值 ${peakValueLabel}`
    : ariaLabel

  const safeHostKey = hostId.replace(/[^a-zA-Z0-9_-]/g, '')
  const primaryGradientId = `metric-primary-${safeHostKey}-${mode}`
  const secondaryGradientId = `metric-secondary-${safeHostKey}-${mode}`
  const primaryLegend =
    mode === 'performance'
      ? { label: 'CPU', value: `${snapshot.cpuPercent}%` }
      : mode === 'network'
        ? { label: '下行', value: formatThroughput(networkRx) }
        : { label: '读', value: formatThroughput(snapshot.diskReadMBps) }
  const secondaryLegend =
    mode === 'performance'
      ? { label: '内存', value: `${snapshot.memoryPercent}%` }
      : mode === 'network'
        ? { label: '上行', value: formatThroughput(networkTx) }
        : { label: '写', value: formatThroughput(snapshot.diskWriteMBps) }

  return (
    <div className="metric-inset mt-1.5 overflow-hidden rounded-lg px-2 pb-1 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--ink-secondary)]">
        <div className="flex items-center gap-2.5">
          {mode === 'network' ? (
            <>
              <span className="inline-flex items-center gap-1">
                <ArrowUpIcon
                  size={9}
                  className="rotate-180"
                  style={{ color: METRIC_GREEN }}
                />
                <span>{primaryLegend.label}</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                  {primaryLegend.value}
                </span>
              </span>
              <span className="inline-flex items-center gap-1">
                <ArrowUpIcon size={9} style={{ color: METRIC_RED }} />
                <span>{secondaryLegend.label}</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                  {secondaryLegend.value}
                </span>
              </span>
            </>
          ) : (
            [
              { ...primaryLegend, color: METRIC_GREEN },
              { ...secondaryLegend, color: METRIC_RED }
            ].map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="h-[2px] w-2.5 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                <span>{item.label}</span>
                <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                  {item.value}
                </span>
              </span>
            ))
          )}
        </div>
        <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-75">
          15m
        </span>
      </div>

      <div className="mt-0.5 flex items-stretch gap-2">
        <div
          key={`${safeHostKey}-${mode}`}
          className="metric-trend-chart-enter relative min-w-0 flex-1"
        >
          {hasData ? (
            <svg
              viewBox="0 0 280 58"
              preserveAspectRatio="none"
              className="block h-[58px] w-full"
              role="img"
              aria-label={chartAriaLabel}
            >
              <defs>
                <linearGradient
                  id={primaryGradientId}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor={METRIC_GREEN} stopOpacity="0.22" />
                  <stop offset="100%" stopColor={METRIC_GREEN} stopOpacity="0" />
                </linearGradient>
                <linearGradient
                  id={secondaryGradientId}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor={METRIC_RED} stopOpacity="0.16" />
                  <stop offset="100%" stopColor={METRIC_RED} stopOpacity="0" />
                </linearGradient>
              </defs>
              {[14, 29, 44].map((y) => (
                <line
                  key={y}
                  x1="0"
                  y1={y}
                  x2="280"
                  y2={y}
                  stroke="var(--border-hairline)"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path
                d={buildSparkAreaPath(
                  secondarySeries,
                  280,
                  58,
                  scaleMax,
                  METRIC_TREND_SLOTS
                )}
                fill={`url(#${secondaryGradientId})`}
              />
              <path
                d={buildSparkAreaPath(
                  primarySeries,
                  280,
                  58,
                  scaleMax,
                  METRIC_TREND_SLOTS
                )}
                fill={`url(#${primaryGradientId})`}
              />
              <path
                d={buildSparkPath(
                  secondarySeries,
                  280,
                  58,
                  scaleMax,
                  METRIC_TREND_SLOTS
                )}
                fill="none"
                stroke={METRIC_RED}
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={buildSparkPath(
                  primarySeries,
                  280,
                  58,
                  scaleMax,
                  METRIC_TREND_SLOTS
                )}
                fill="none"
                stroke={METRIC_GREEN}
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              {peak && (
                <line
                  x1={peak.x}
                  y1="4"
                  x2={peak.x}
                  y2="54"
                  stroke={peak.color}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.72"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          ) : (
            <div className="flex h-[58px] items-center justify-center rounded-md border border-dashed border-[var(--border-hairline)] text-[10.5px] text-[var(--ink-secondary)]">
              暂无磁盘读写采样
            </div>
          )}
          {peak && (
            <>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute z-10 h-[5px] w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--bg-elevated)]"
                style={{
                  left: `${(peak.x / 280) * 100}%`,
                  top: `${(peak.y / 58) * 100}%`,
                  backgroundColor: peak.color
                }}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/95 px-1 py-[1px] font-mono text-[9px] font-medium leading-none tabular-nums shadow-[var(--shadow-inline-card)]"
                style={{
                  left:
                    peak.x > 280 * 0.55
                      ? `calc(${(peak.x / 280) * 100}% - 3px)`
                      : `calc(${(peak.x / 280) * 100}% + 3px)`,
                  transform:
                    peak.x > 280 * 0.55 ? 'translateX(-100%)' : undefined,
                  color: peak.color
                }}
              >
                峰值 {peakValueLabel}
              </span>
            </>
          )}
        </div>
        <div
          role="group"
          aria-label="趋势指标"
          className="flex shrink-0 flex-col justify-between gap-0.5 border-l border-[var(--border-hairline)] pl-1.5"
        >
          {METRIC_TREND_OPTIONS.map((option) => {
            const selected = mode === option.id
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                title={option.title}
                onClick={() => setMode(option.id)}
                className={`inline-flex h-[18px] w-10 items-center justify-center rounded-md border px-1 text-[10px] font-medium transition-[color,background-color,border-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  selected
                    ? 'border-[var(--accent)]/25 bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                    : 'border-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function MetricCopyButton({
  value,
  title,
  className = '',
  children
}: {
  value: string
  title: string
  className?: string
  children: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current)
      }
    }
  }, [])

  const handleCopy = () => {
    if (!value.trim()) return
    const clipboard = navigator.clipboard
    if (!clipboard) return
    void clipboard.writeText(value).then(
      () => {
        setCopied(true)
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current)
        }
        resetTimerRef.current = window.setTimeout(() => {
          resetTimerRef.current = null
          setCopied(false)
        }, 1_500)
      },
      () => {}
    )
  }

  return (
    <button
      type="button"
      disabled={!value.trim()}
      onClick={handleCopy}
      title={copied ? '已复制' : title}
      className={`group/copy min-w-0 text-left transition-colors disabled:cursor-default ${className}`}
    >
      {children}
      <span
        aria-hidden="true"
        className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center transition-opacity ${
          copied
            ? 'text-[var(--status-ok-ink)] opacity-100'
            : 'text-[var(--ink-secondary)] opacity-0 group-hover/copy:opacity-75 group-focus-visible/copy:opacity-100'
        }`}
      >
        {copied ? <CheckIcon size={10} /> : <CopyIcon size={10} />}
      </span>
    </button>
  )
}

function MetricRingGauge({
  label,
  percent,
  color,
  segments,
  headerMeta,
  legend,
  className = '',
  title
}: {
  label: string
  percent: number
  color: string
  segments?: Array<{ percent: number; color: string }>
  headerMeta?: string
  legend: Array<{ label: string; value: string; color: string }>
  className?: string
  title?: string
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  const radius = 16.5
  const strokeWidth = 4.5
  const circumference = 2 * Math.PI * radius
  const activeSegments = (
    segments && segments.length > 0
      ? segments
      : [{ percent: clamped, color: getRingColor(clamped, color) }]
  ).filter((seg) => seg.percent > 0)

  const usedTotal = activeSegments.reduce((sum, seg) => sum + seg.percent, 0)
  const remainingPct = Math.max(0, 100 - usedTotal)
  const allSegments =
    remainingPct > 0
      ? [...activeSegments, { percent: remainingPct, color: 'var(--border-hairline)' }]
      : activeSegments

  const isMulti = allSegments.length > 1
  const visualGap = 2.5
  const minSlot = strokeWidth + visualGap

  // Allocate exact slot lengths summing to circumference, guaranteeing >= minSlot per segment
  // so round linecaps have an identical `visualGap` on both sides even for tiny percentages (e.g. 1%-5%).
  const rawSlots = allSegments.map((seg) => (seg.percent / 100) * circumference)
  const slotLengths = [...rawSlots]
  if (isMulti) {
    let deficit = 0
    for (let i = 0; i < slotLengths.length; i += 1) {
      if (slotLengths[i]! < minSlot) {
        deficit += minSlot - slotLengths[i]!
        slotLengths[i] = minSlot
      }
    }
    if (deficit > 0) {
      const totalSlack = slotLengths.reduce((sum, len) => sum + Math.max(0, len - minSlot), 0)
      if (totalSlack > 0) {
        for (let i = 0; i < slotLengths.length; i += 1) {
          const slack = Math.max(0, slotLengths[i]! - minSlot)
          if (slack > 0) {
            slotLengths[i] = slotLengths[i]! - (deficit * slack) / totalSlack
          }
        }
      }
    }
  }

  let cursorLen = 0
  const placedSegments = allSegments.map((seg, idx) => {
    const slotLen = slotLengths[idx] ?? 0
    const startLen = cursorLen
    cursorLen += slotLen
    return { startLen, slotLen, color: seg.color }
  })

  return (
    <div
      title={title}
      className={`metric-inset flex items-center gap-2 rounded-lg px-2 py-1.5 ${className}`}
    >
      <div className="relative h-[42px] w-[42px] shrink-0">
        <svg viewBox="0 0 44 44" className="h-full w-full -rotate-90" aria-hidden="true">
          {placedSegments.map((seg, idx) => {
            if (seg.slotLen <= 0) return null
            const dashLength = isMulti ? Math.max(0.01, seg.slotLen - minSlot) : seg.slotLen
            const dashOffset = isMulti ? -(seg.startLen + minSlot / 2) : 0
            return (
              <circle
                key={idx}
                cx="22"
                cy="22"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={`${dashLength} ${circumference}`}
                strokeDashoffset={dashOffset}
                className="transition-[stroke-dasharray,stroke-dashoffset,stroke] duration-500 ease-out"
              />
            )
          })}
        </svg>
        <div className="absolute inset-0 flex items-center justify-center font-mono text-[10.5px] font-semibold tabular-nums text-[var(--ink-primary)]">
          {clamped}%
        </div>
      </div>
      <div className="min-w-0 max-w-[116px] flex-1">
        <div className="flex items-baseline justify-between gap-1">
          <span className="text-[11px] font-medium leading-tight text-[var(--ink-primary)]">
            {label}
          </span>
          {headerMeta && (
            <span className="truncate font-mono text-[9.5px] leading-tight tabular-nums text-[var(--ink-secondary)]">
              {headerMeta}
            </span>
          )}
        </div>
        <div className="mt-1 space-y-0.5">
          {legend.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-1 text-[9.5px] leading-tight"
            >
              <span className="inline-flex min-w-0 items-center gap-1 text-[var(--ink-secondary)]">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                <span className="truncate">{item.label}</span>
              </span>
              <span className="shrink-0 font-mono tabular-nums text-[var(--ink-primary)]">
                {item.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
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
  metricHostRevealRequest,
  onMetricHostRevealRequestHandled,
  onSampleHostMetrics,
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
      setPortForwardsError('读取端口映射失败')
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

  useEffect(() => {
    let active = true
    setPortForwardsLoading(true)
    void getBridge()
      .listPortForwards()
      .then((list) => {
        if (active) setPortForwards(list)
      })
      .catch(() => {
        if (active) setPortForwardsError('读取端口映射失败')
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
        if (!result.ok) throw new Error(result.error || '读取 Agent 命令记录失败')
        drawerAuditLoadedOffsetRef.current = result.entries.length
        setDrawerAuditEntries(result.entries)
        setDrawerAuditTotal(result.total)
        setDrawerAuditHasMore(result.entries.length < result.total)
      })
      .catch((error) => {
        if (cancelled || seq !== drawerAuditRequestSeqRef.current) return
        setDrawerAuditError(error instanceof Error ? error.message : '读取 Agent 命令记录失败')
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
      if (!result.ok) throw new Error(result.error || '读取 Agent 命令记录失败')
      drawerAuditLoadedOffsetRef.current += result.entries.length
      setDrawerAuditEntries((current) => {
        const existingIds = new Set(current.map((entry) => entry.id))
        return [...current, ...result.entries.filter((entry) => !existingIds.has(entry.id))]
      })
      setDrawerAuditTotal(result.total)
      setDrawerAuditHasMore(drawerAuditLoadedOffsetRef.current < result.total)
    } catch (error) {
      if (seq === drawerAuditRequestSeqRef.current) {
        setDrawerAuditError(error instanceof Error ? error.message : '读取 Agent 命令记录失败')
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
      for (const timer of metricRemovalTimersRef.current.values()) window.clearTimeout(timer)
      metricRemovalTimersRef.current.clear()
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
    setRemovingMetricHostIds(new Set())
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

  const [samplingHostIds, setSamplingHostIds] = useState<Set<string>>(() => new Set())
  const [metricErrorsByHost, setMetricErrorsByHost] = useState<Record<string, string>>({})
  const [metricsPaused, setMetricsPaused] = useState(false)
  const [metricSelectionsBySession, setMetricSelectionsBySession] = useState<
    Record<string, string[]>
  >(() => loadMetricSelectionStore())
  const [metricHostPickerOpen, setMetricHostPickerOpen] = useState(false)
  const [metricCardRowSpans, setMetricCardRowSpans] = useState<Record<string, number>>({})
  const [visibleSamplingMetricHostIds, setVisibleSamplingMetricHostIds] = useState<Set<string>>(
    () => new Set()
  )
  const [removingMetricHostIds, setRemovingMetricHostIds] = useState<Set<string>>(
    () => new Set()
  )
  const samplingHostIdsRef = useRef<Set<string>>(new Set())
  const metricBackoffRef = useRef<Map<string, HostMetricsBackoffState>>(new Map())
  const metricCardsGridRef = useRef<HTMLDivElement>(null)
  const metricRemovalTimersRef = useRef<Map<string, number>>(new Map())
  const lastMetricSampleAtRef = useRef<Map<string, number>>(new Map())

  const metricSelectionKey = METRICS_DASHBOARD_SELECTION_KEY
  const defaultMetricHostIds = useMemo(
    () => getDefaultMetricHostIds(allHosts, selectedAssetHost?.id),
    [allHosts, selectedAssetHost?.id]
  )
  const selectedMetricHostIds =
    metricSelectionsBySession[metricSelectionKey] ??
    metricSelectionsBySession['asset:dashboard'] ??
    defaultMetricHostIds
  const visibleMetricHosts = useMemo(
    () => resolveVisibleMetricHosts(metricHosts, selectedMetricHostIds),
    [metricHosts, selectedMetricHostIds]
  )
  const visibleMetricHostIds = useMemo(
    () => visibleMetricHosts.map((host) => host.id),
    [visibleMetricHosts]
  )
  const visibleMetricHostIdsKey = visibleMetricHostIds.join(',')
  const sampledViewportMetricHosts = useMemo(
    () => visibleMetricHosts.filter((host) => visibleSamplingMetricHostIds.has(host.id)),
    [visibleMetricHosts, visibleSamplingMetricHostIds]
  )
  const sampledViewportMetricHostIdsKey = sampledViewportMetricHosts
    .map((host) => host.id)
    .join(',')
  const hasVisibleMetricFailure = visibleMetricHosts.some((host) =>
    Boolean(metricErrorsByHost[host.id])
  )
  const metricStatusText =
    visibleMetricHosts.length === 0
      ? '未添加监控项'
      : metricsPaused
        ? '采样已暂停'
        : hasVisibleMetricFailure
          ? '实时采样 · 5s（失败降为 30s）'
          : '实时采样 · 5s'

  useEffect(() => {
    persistMetricSelectionStore(metricSelectionsBySession)
  }, [metricSelectionsBySession])

  useEffect(() => {
    setMetricHostPickerOpen(false)
  }, [sessionKey, contextMode])

  useEffect(() => {
    if (!isOpen || activeTab?.kind !== 'metrics') setMetricHostPickerOpen(false)
  }, [activeTab?.kind, isOpen])

  useLayoutEffect(() => {
    if (!isOpen || activeTab?.kind !== 'metrics') return
    const grid = metricCardsGridRef.current
    if (!grid || visibleMetricHostIds.length === 0) {
      setMetricCardRowSpans((prev) => (Object.keys(prev).length === 0 ? prev : {}))
      return
    }

    const updateRowSpans = () => {
      const cards = grid.querySelectorAll<HTMLElement>('[data-metric-host-id]')
      const next: Record<string, number> = {}
      for (const card of cards) {
        const hostId = card.dataset.metricHostId
        if (!hostId) continue
        const marginBottom =
          Number.parseFloat(window.getComputedStyle(card).marginBottom) || 0
        const occupiedHeight = card.offsetHeight + marginBottom
        next[hostId] = Math.max(1, Math.ceil(occupiedHeight))
      }
      setMetricCardRowSpans((prev) => {
        const nextEntries = Object.entries(next)
        if (
          nextEntries.length === Object.keys(prev).length &&
          nextEntries.every(([hostId, span]) => prev[hostId] === span)
        ) {
          return prev
        }
        return next
      })
    }

    updateRowSpans()
    const observer = new ResizeObserver(updateRowSpans)
    grid
      .querySelectorAll<HTMLElement>('[data-metric-host-id]')
      .forEach((card) => observer.observe(card))
    return () => observer.disconnect()
  }, [
    activeTab?.kind,
    contextMode,
    isOpen,
    metricSelectionKey,
    visibleMetricHostIds.length,
    visibleMetricHostIdsKey
  ])

  const updateMetricSelection = useCallback(
    (updater: (current: string[]) => string[]) => {
      setMetricSelectionsBySession((prev) => {
        const hasStoredSelection = Object.prototype.hasOwnProperty.call(
          prev,
          metricSelectionKey
        )
        const current = hasStoredSelection
          ? prev[metricSelectionKey] ?? EMPTY_METRIC_HOST_SELECTION
          : [...selectedMetricHostIds]
        const next = updater(current)
        if (
          hasStoredSelection &&
          next.length === current.length &&
          next.every((id, index) => id === current[index])
        ) {
          return prev
        }
        return { ...prev, [metricSelectionKey]: next }
      })
    },
    [metricSelectionKey, selectedMetricHostIds]
  )

  const availableMetricHostIdSet = useMemo(
    () => new Set(metricHosts.map((host) => host.id)),
    [metricHosts]
  )

  useEffect(() => {
    if (!metricHostRevealRequest) return
    const { hostIds, nonce } = metricHostRevealRequest
    const validHostIds = Array.from(
      new Set(hostIds.filter((hostId) => availableMetricHostIdSet.has(hostId)))
    )
    if (validHostIds.length === 0) {
      onMetricHostRevealRequestHandled?.(nonce)
      return
    }
    let clearedPendingRemoval = false
    for (const hostId of validHostIds) {
      const pendingRemoval = metricRemovalTimersRef.current.get(hostId)
      if (pendingRemoval !== undefined) {
        window.clearTimeout(pendingRemoval)
        metricRemovalTimersRef.current.delete(hostId)
        clearedPendingRemoval = true
      }
    }
    if (clearedPendingRemoval) {
      setRemovingMetricHostIds((prev) => {
        if (!validHostIds.some((hostId) => prev.has(hostId))) return prev
        const next = new Set(prev)
        for (const hostId of validHostIds) next.delete(hostId)
        return next
      })
    }
    updateMetricSelection((current) =>
      validHostIds.reduce((next, hostId) => ensureMetricHostSelected(next, hostId), current)
    )
    onMetricHostRevealRequestHandled?.(nonce)
  }, [
    availableMetricHostIdSet,
    metricHostRevealRequest,
    onMetricHostRevealRequestHandled,
    updateMetricSelection
  ])

  const removeMetricHost = useCallback(
    (hostId: string) => {
      updateMetricSelection((current) =>
        current.filter((id) => availableMetricHostIdSet.has(id) && id !== hostId)
      )
    },
    [availableMetricHostIdSet, updateMetricSelection]
  )

  const handleHideMetricHost = useCallback(
    (hostId: string) => {
      if (metricRemovalTimersRef.current.has(hostId)) return
      if (isReducedMotion()) {
        removeMetricHost(hostId)
        return
      }
      setRemovingMetricHostIds((prev) => {
        const next = new Set(prev)
        next.add(hostId)
        return next
      })
      const timer = window.setTimeout(() => {
        metricRemovalTimersRef.current.delete(hostId)
        removeMetricHost(hostId)
        setRemovingMetricHostIds((prev) => {
          if (!prev.has(hostId)) return prev
          const next = new Set(prev)
          next.delete(hostId)
          return next
        })
      }, METRIC_CARD_REMOVE_ANIMATION_MS)
      metricRemovalTimersRef.current.set(hostId, timer)
    },
    [removeMetricHost]
  )

  const handleApplyMetricHosts = useCallback(
    (hostIds: string[]) => {
      const selectedIds = new Set(hostIds)
      updateMetricSelection(() =>
        metricHosts.filter((host) => selectedIds.has(host.id)).map((host) => host.id)
      )
      setMetricHostPickerOpen(false)
    },
    [metricHosts, updateMetricSelection]
  )

  const handleOpenMetricHostPicker = useCallback(() => {
    setMetricHostPickerOpen(true)
  }, [])

  const sampleHostMetric = useCallback(
    async (hostId: string, options: { manual?: boolean } = {}) => {
      if (!onSampleHostMetrics || samplingHostIdsRef.current.has(hostId)) return
      if (
        !canAttemptHostMetricsSample(metricBackoffRef.current.get(hostId), Date.now(), options)
      ) {
        return
      }
      lastMetricSampleAtRef.current.set(hostId, Date.now())
      samplingHostIdsRef.current.add(hostId)
      setSamplingHostIds(new Set(samplingHostIdsRef.current))
      try {
        const result = await onSampleHostMetrics(hostId)
        if (result.ok) {
          metricBackoffRef.current.delete(hostId)
        } else {
          metricBackoffRef.current.set(
            hostId,
            recordHostMetricsFailure(metricBackoffRef.current.get(hostId), Date.now())
          )
        }
        setMetricErrorsByHost((prev) => {
          if (result.ok) {
            if (!(hostId in prev)) return prev
            const next = { ...prev }
            delete next[hostId]
            return next
          }
          return { ...prev, [hostId]: result.error || '采样失败' }
        })
      } catch (error) {
        metricBackoffRef.current.set(
          hostId,
          recordHostMetricsFailure(metricBackoffRef.current.get(hostId), Date.now())
        )
        setMetricErrorsByHost((prev) => ({
          ...prev,
          [hostId]: error instanceof Error ? error.message : '采样失败'
        }))
      } finally {
        samplingHostIdsRef.current.delete(hostId)
        setSamplingHostIds(new Set(samplingHostIdsRef.current))
      }
    },
    [onSampleHostMetrics]
  )

  useEffect(() => {
    if (
      !isOpen ||
      activeTab?.kind !== 'metrics' ||
      visibleMetricHostIds.length === 0
    ) {
      setVisibleSamplingMetricHostIds((prev) => (prev.size === 0 ? prev : new Set()))
      return
    }
    const root = drawerScrollRef.current
    if (!root || typeof IntersectionObserver === 'undefined') {
      setVisibleSamplingMetricHostIds(new Set(visibleMetricHostIds))
      return
    }

    const intersecting = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const hostId = (entry.target as HTMLElement).dataset.metricHostId
          if (!hostId) continue
          if (entry.isIntersecting) intersecting.add(hostId)
          else intersecting.delete(hostId)
        }
        setVisibleSamplingMetricHostIds((prev) => {
          if (
            prev.size === intersecting.size &&
            Array.from(intersecting).every((hostId) => prev.has(hostId))
          ) {
            return prev
          }
          return new Set(intersecting)
        })
      },
      { root, threshold: 0.01 }
    )
    root
      .querySelectorAll<HTMLElement>('[data-metric-host-id]')
      .forEach((card) => observer.observe(card))
    return () => observer.disconnect()
  }, [
    activeTab?.kind,
    contextMode,
    isOpen,
    metricSelectionKey,
    visibleMetricHostIds.length,
    visibleMetricHostIdsKey
  ])

  useEffect(() => {
    if (
      !isOpen ||
      activeTab?.kind !== 'metrics' ||
      !onSampleHostMetrics ||
      sampledViewportMetricHosts.length === 0 ||
      metricsPaused
    ) {
      return
    }
    const sampleViewportHosts = (force: boolean) => {
      if (document.hidden) return
      const now = Date.now()
      for (const host of sampledViewportMetricHosts) {
        const lastSampleAt = lastMetricSampleAtRef.current.get(host.id) ?? 0
        if (!force && now - lastSampleAt < HOST_METRICS_POLL_INTERVAL_MS - 250) continue
        void sampleHostMetric(host.id)
      }
    }
    sampleViewportHosts(false)
    const timer = window.setInterval(
      () => sampleViewportHosts(true),
      HOST_METRICS_POLL_INTERVAL_MS
    )
    return () => window.clearInterval(timer)
  }, [
    activeTab?.kind,
    isOpen,
    sampledViewportMetricHostIdsKey,
    metricsPaused,
    onSampleHostMetrics,
    sampleHostMetric
  ])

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
        throw new Error(result.error ?? '无法读取完整输出')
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
          error: error instanceof Error ? error.message : '无法读取完整输出'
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

  const launcherTiles = contextMode === 'asset' ? ASSET_TILES : SESSION_TILES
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
      aria-label={contextMode === 'asset' ? '右侧主机观察台' : '右侧会话观察台'}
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
              aria-label="返回之前的标签页"
              title="返回"
              className="app-no-drag inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ChevronLeftIcon size={13} />
              <span>返回</span>
            </button>
          </div>
        ) : focusedBackgroundTask ? (
          <div className="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              onClick={handleCloseBackgroundTask}
              aria-label="返回后台任务"
              title="返回后台任务"
              className="app-no-drag inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ChevronLeftIcon size={13} />
              <span>返回</span>
            </button>
          </div>
        ) : (
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <HoverAutoScroll
            scrollRef={tabsScrollRef}
            role="tablist"
            aria-label="观察台标签页"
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
                    aria-label={`关闭 ${tab.title}`}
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
            aria-label="新标签页"
            title="新标签页"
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
              aria-label="退出全屏视图"
              title="退出全屏视图"
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Minimize2 size={14} strokeWidth={1.9} />
              <span>退出全屏视图</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label="全屏"
              title="全屏"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ExpandIcon size={13} />
            </button>
          )}
          {!isFullscreen && (
            <button
              type="button"
              onClick={onCollapseDrawer}
              aria-label="收起右侧面板"
              title="收起"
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
                ? 'overflow-hidden'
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
                {contextMode === 'session' ? '搜索或输入网址' : '搜索'}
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
                placeholder={contextMode === 'session' ? '搜索或输入网址' : '搜索'}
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
                  <p className="py-4 text-center text-[13.5px] text-[var(--ink-secondary)]">
                    无匹配结果
                  </p>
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
                        <span className="shrink-0 text-[var(--ink-secondary)]">目录</span>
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
                        <span className="shrink-0 text-[var(--ink-secondary)]">文件</span>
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
                          {SUB_AGENT_STATUS_LABELS[run.status]}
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
                          {audit.hostAlias} · {audit.summary}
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
            contextMode={contextMode}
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
            preferredHostIds={portForwardPreferredHostIds}
            defaultHostId={defaultPortForwardHostId}
            forwards={portForwards}
            loading={portForwardsLoading}
            error={portForwardsError}
            onCreate={handleCreatePortForward}
            onSetEnabled={handleSetPortForwardEnabled}
            onCloseForward={handleClosePortForward}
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
                  ariaLabel="按主机筛选"
                  value={auditHostFilter}
                  options={[
                    {
                      value: 'all',
                      label: `全部 (${Math.max(drawerAuditTotal, filteredAudits.length)})`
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
                    ['all', '全部'],
                    ['readonly', '只读'],
                    ['mutation', '变更']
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
                <span>读取命令记录失败：{drawerAuditError}</span>
                <button
                  type="button"
                  onClick={() => setDrawerAuditReloadNonce((value) => value + 1)}
                  className="shrink-0 font-medium"
                >
                  重试
                </button>
              </div>
            )}
            {drawerAuditLoading && filteredAudits.length === 0 ? (
              <div className="flex items-center justify-center gap-2 p-8 text-[13px] text-[var(--ink-secondary)]">
                <ActivityRingIcon size={11} />
                <span>正在加载 Agent 命令记录…</span>
              </div>
            ) : filteredAudits.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                {drawerAuditError ? '暂时无法读取 Agent 命令记录' : '暂无 Agent 命令记录'}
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
                      ? outputState.error ?? '无法读取完整输出'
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
                                title={entry.hostAlias}
                              >
                                {entry.hostAlias}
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
                              {isBackgroundSession ? '等待 ' : ''}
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
                              aria-label="复制命令"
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
                              <span>正在加载完整输出...</span>
                            </div>
                          )}
                          {outputError && (
                            <div className="text-[11.5px] text-[var(--status-err-ink)]">
                              完整输出读取失败：{outputError}
                            </div>
                          )}
                          {displayOutput && (
                            <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg-canvas)] px-2 py-1.5 font-mono text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                              {displayOutput}
                            </pre>
                          )}
                          {isPending && (
                            <div className="pt-1 text-[12px] text-[var(--status-warn-text)]">
                              请在输入框上方的审批卡中处理
                            </div>
                          )}
                          {isRunning && (
                            <div className="inline-flex items-center gap-1 pt-1 text-[11.5px] text-[var(--ink-secondary)]">
                              <ActivityRingIcon size={9} />
                              <span>命令正在执行中...</span>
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
                              <span>在终端查看</span>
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
                      ? '正在加载…'
                      : `加载更多（已加载 ${filteredAudits.length} / 共 ${Math.max(
                          drawerAuditTotal,
                          filteredAudits.length
                        )} 条）`}
                  </span>
                </button>
              </div>
            )}
            </div>
          </div>
        )}

        {activeTab?.kind === 'metrics' && (
          <div className="@container p-2.5">
            {metricHosts.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-[13.5px] text-[var(--ink-secondary)]">
                  暂无可监控主机
                </p>
                <p className="mt-1 text-[11.5px] text-[var(--ink-secondary)]">
                  请先在主机资产中添加主机
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 text-[11.5px] text-[var(--ink-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        visibleMetricHosts.length === 0
                          ? 'bg-[var(--ink-secondary)]/40'
                          : metricsPaused
                            ? 'bg-[var(--ink-secondary)]/40'
                            : 'bg-[var(--status-ok-dot)]'
                      }`}
                    />
                    <span
                      title={
                        hasVisibleMetricFailure
                          ? '采样成功的主机每 5 秒刷新；连接失败后自动降频为每 30 秒重试，也可点击重试立即刷新。'
                          : undefined
                      }
                    >
                      <span key={metricStatusText} className="lightweight-text-enter">
                        {metricStatusText}
                      </span>
                    </span>
                  </span>
                  <div className="flex items-center gap-1">
                    {visibleMetricHosts.length > 0 && (
                      <>
                        <button
                          type="button"
                          disabled={metricHosts.length === 0}
                          onClick={handleOpenMetricHostPicker}
                          aria-haspopup="dialog"
                          aria-label="添加性能监控项"
                          title="从主机资产选择性能监控卡片"
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-45 disabled:hover:border-[var(--border-hairline)] disabled:hover:text-[var(--ink-secondary)]"
                        >
                          <PlusIcon size={11} />
                          <span>添加监控项</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setMetricsPaused((prev) => !prev)}
                          className="rounded px-1.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <span
                            key={metricsPaused ? 'resume' : 'pause'}
                            className="lightweight-text-enter"
                          >
                            {metricsPaused ? '继续' : '暂停'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            for (const host of sampledViewportMetricHosts) {
                              void sampleHostMetric(host.id, { manual: true })
                            }
                          }}
                          title="刷新当前可见卡片的性能指标"
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <RefreshIcon size={11} />
                          <span>刷新</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {visibleMetricHosts.length === 0 ? (
                  <div className="mx-auto flex max-w-[420px] flex-col items-center rounded-xl border border-dashed border-[var(--border-hairline)] px-4 py-8 text-center">
                    <MetricsPulseIcon size={20} className="text-[var(--ink-secondary)]" />
                    <p className="mt-2 text-[13px] text-[var(--ink-secondary)]">
                      还没有监控项
                    </p>
                    <p className="mt-1 text-[11px] text-[var(--ink-secondary)]/80">
                      添加主机后会在性能卡片页实时采样并展示
                    </p>
                    <button
                      type="button"
                      disabled={metricHosts.length === 0}
                      onClick={handleOpenMetricHostPicker}
                      aria-haspopup="dialog"
                      className="mt-3 inline-flex h-7 items-center gap-1 rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[12px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-default disabled:opacity-45"
                    >
                      <PlusIcon size={12} />
                      <span>添加监控项</span>
                    </button>
                  </div>
                ) : (
                  <div
                    ref={metricCardsGridRef}
                    className="grid grid-flow-row-dense auto-rows-[1px] grid-cols-1 items-start gap-x-1.5 @[540px]:grid-cols-2 @[900px]:grid-cols-3"
                  >
                    {visibleMetricHosts.map((host) => {
                  const snapshot = metricsByHost[host.id]
                  const isSampling = samplingHostIds.has(host.id)
                  const metricError = metricErrorsByHost[host.id]
                  const addrCount = getHostAddresses(host).length
                  const accCount = getHostAccounts(host).length
                  const jumpCount = getHostJumpChains(host).length
                  const extraMeta = [
                    addrCount > 1 ? `${addrCount} 地址` : null,
                    accCount > 1 ? `${accCount} 账号` : null,
                    jumpCount > 0 ? `${jumpCount} 跳板` : null
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const hasGpu = snapshot?.gpuPercent !== undefined
                  const gpuDevices = snapshot?.gpuDevices ?? []
                  const rootPart =
                    snapshot?.diskPartitions?.find((p) => p.mount === '/') ??
                    snapshot?.diskPartitions?.[0]
                  const memUsedPct = snapshot?.memoryUsedPercent ?? snapshot?.memoryPercent ?? 0
                  const memCachedPct = snapshot?.memoryCachedPercent ?? 0
                  const memSegments =
                    snapshot?.memoryCachedPercent !== undefined
                      ? [
                          { percent: memUsedPct, color: METRIC_RED },
                          { percent: memCachedPct, color: METRIC_AMBER }
                        ]
                      : undefined
                  const sysInfoRows = snapshot
                    ? [
                        snapshot.osName
                          ? {
                              label: '系统',
                              value: snapshot.arch
                                ? `${snapshot.osName} (${snapshot.arch})`
                                : snapshot.osName
                            }
                          : null,
                        snapshot.kernel ? { label: '内核', value: snapshot.kernel } : null,
                        snapshot.timezone ? { label: '时区', value: snapshot.timezone } : null,
                        snapshot.uptime ? { label: '开机', value: snapshot.uptime } : null
                      ].filter((item): item is { label: string; value: string } => Boolean(item))
                    : []
                  return (
                    <div
                      key={host.id}
                      data-metric-host-id={host.id}
                      style={{
                        gridRowEnd: `span ${metricCardRowSpans[host.id] ?? 1}`
                      }}
                      className={`metric-card-layout mb-1.5 ${
                        removingMetricHostIds.has(host.id)
                          ? 'metric-card-leave'
                          : 'metric-card-enter'
                      }`}
                    >
                    <section className="group @container rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 transition-colors duration-150 hover:border-[var(--accent)]/70">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <HostNodeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
                          <span className="truncate font-mono text-[12.5px] font-semibold text-[var(--ink-primary)]">
                            {host.alias}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={isSampling}
                            onClick={() => void sampleHostMetric(host.id, { manual: true })}
                            aria-label={`刷新 ${host.alias} 性能指标`}
                            title="立即采样"
                            className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                          >
                            <RefreshIcon
                              size={11}
                              className={isSampling ? 'activity-ring' : undefined}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleHideMetricHost(host.id)}
                            aria-label={`删除 ${host.alias} 性能监控卡片`}
                            title="删除监控卡片"
                            className="inline-flex h-5 w-5 items-center justify-center rounded bg-[var(--status-err-bg)] text-[var(--status-err-ink)] transition-colors duration-150 hover:bg-[var(--status-err-bg-hover)]"
                          >
                            <TrashIcon size={11} />
                          </button>
                        </div>
                      </div>
                      <div className="mt-0.5 flex items-start justify-between gap-2 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                        <span className="min-w-0 flex-1 truncate">
                          {host.username}@{host.hostname}:{host.port}
                          {extraMeta ? ` · ${extraMeta}` : ''}
                        </span>
                        <span className="shrink-0 whitespace-nowrap tabular-nums">
                          {snapshot ? snapshot.updatedAt : isSampling ? '采样中...' : '未采样'}
                        </span>
                      </div>

                      {sysInfoRows.length > 0 && (
                        <div className="metric-inset mt-1.5 grid grid-cols-2 gap-x-2.5 gap-y-0.5 rounded-lg px-2 py-1.5 text-[10.5px] leading-snug">
                          {sysInfoRows.map((row) => (
                            <MetricCopyButton
                              key={row.label}
                              value={row.value}
                              title={`点击复制${row.label}信息：${row.value}`}
                              className="-mx-1 flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                            >
                              <span className="w-7 shrink-0 text-[var(--ink-secondary)]">
                                {row.label}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-mono tabular-nums text-[var(--ink-primary)]">
                                {row.value}
                              </span>
                            </MetricCopyButton>
                          ))}
                        </div>
                      )}

                      {metricError && (
                        <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[var(--status-err-bg)] px-2 py-1 text-[11px] text-[var(--status-err-ink)]">
                          <span className="min-w-0 truncate" title={metricError}>
                            {metricError}
                          </span>
                          <button
                            type="button"
                            disabled={isSampling}
                            onClick={() => void sampleHostMetric(host.id, { manual: true })}
                            className="shrink-0 font-medium underline-offset-2 hover:underline disabled:opacity-50"
                          >
                            重试
                          </button>
                        </div>
                      )}

                      {!snapshot ? (
                        <div className="metric-inset mt-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                          {isSampling && <ActivityRingIcon size={12} />}
                          <span>{isSampling ? '正在连接主机并采样指标...' : '暂无采样'}</span>
                        </div>
                      ) : (
                        <div className="metric-details-expand">
                          <div>
                          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                            <MetricRingGauge
                              label="CPU"
                              percent={snapshot.cpuPercent}
                              color={METRIC_GREEN}
                              headerMeta={
                                snapshot.cpuCoreCount ? `${snapshot.cpuCoreCount} 核` : undefined
                              }
                              legend={[
                                {
                                  label: '已用',
                                  value: `${snapshot.cpuPercent}%`,
                                  color: getRingColor(snapshot.cpuPercent, METRIC_GREEN)
                                },
                                {
                                  label: '空闲',
                                  value: `${Math.max(0, 100 - snapshot.cpuPercent)}%`,
                                  color: 'var(--border-control)'
                                }
                              ]}
                            />
                            <MetricRingGauge
                              label="内存"
                              percent={snapshot.memoryPercent}
                              color={METRIC_RED}
                              segments={memSegments}
                              headerMeta={
                                snapshot.memoryTotalMB !== undefined
                                  ? formatMemSize(snapshot.memoryTotalMB)
                                  : undefined
                              }
                              legend={
                                snapshot.memoryTotalMB !== undefined
                                  ? [
                                      {
                                        label: '已用',
                                        value: formatMemSize(snapshot.memoryUsedMB),
                                        color: METRIC_RED
                                      },
                                      {
                                        label: '缓存',
                                        value: formatMemSize(snapshot.memoryCachedMB),
                                        color: METRIC_AMBER
                                      },
                                      {
                                        label: '空闲',
                                        value: formatMemSize(snapshot.memoryFreeMB),
                                        color: 'var(--border-control)'
                                      }
                                    ]
                                  : [
                                      {
                                        label: '已用',
                                        value: `${snapshot.memoryPercent}%`,
                                        color: METRIC_RED
                                      },
                                      {
                                        label: '空闲',
                                        value: `${Math.max(0, 100 - snapshot.memoryPercent)}%`,
                                        color: 'var(--border-control)'
                                      }
                                    ]
                              }
                            />
                            <MetricRingGauge
                              label="磁盘"
                              percent={snapshot.diskPercent}
                              color={METRIC_BLUE}
                              headerMeta={
                                rootPart ? formatDiskGB(rootPart.totalGB) : undefined
                              }
                              legend={
                                rootPart
                                  ? [
                                      {
                                        label: '已用',
                                        value: formatDiskGB(rootPart.usedGB),
                                        color: getRingColor(snapshot.diskPercent, METRIC_BLUE)
                                      },
                                      {
                                        label: '可用',
                                        value: formatDiskGB(
                                          Math.max(0, rootPart.totalGB - rootPart.usedGB)
                                        ),
                                        color: 'var(--border-control)'
                                      }
                                    ]
                                  : [
                                      {
                                        label: '已用',
                                        value: `${snapshot.diskPercent}%`,
                                        color: getRingColor(snapshot.diskPercent, METRIC_BLUE)
                                      },
                                      {
                                        label: '可用',
                                        value: `${Math.max(0, 100 - snapshot.diskPercent)}%`,
                                        color: 'var(--border-control)'
                                      }
                                    ]
                              }
                            />
                            {hasGpu && (
                              <MetricRingGauge
                                label={gpuDevices.length > 1 ? `GPU ×${gpuDevices.length}` : 'GPU'}
                                percent={snapshot.gpuPercent!}
                                color={METRIC_VIOLET}
                                headerMeta={
                                  snapshot.gpuTempC !== undefined
                                    ? `${snapshot.gpuTempC}°C`
                                    : undefined
                                }
                                title={snapshot.gpuName}
                                legend={[
                                  {
                                    label: '算力',
                                    value: `${snapshot.gpuPercent}%`,
                                    color: METRIC_VIOLET
                                  },
                                  {
                                    label: '显存',
                                    value:
                                      snapshot.gpuMemoryUsedMB !== undefined &&
                                      snapshot.gpuMemoryTotalMB !== undefined &&
                                      snapshot.gpuMemoryTotalMB > 0
                                        ? `${formatMemSize(snapshot.gpuMemoryUsedMB)}/${formatMemSize(snapshot.gpuMemoryTotalMB)}`
                                        : '无法采集',
                                    color: METRIC_BLUE
                                  }
                                ]}
                              />
                            )}
                          </div>

                          {snapshot.cpuCores && snapshot.cpuCores.length > 0 && (
                            <div className="metric-inset mt-1.5 rounded-lg px-2 py-1.5">
                              <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--ink-secondary)]">
                                <span>CPU 核心 ({snapshot.cpuCores.length})</span>
                                <span className="font-mono tabular-nums">
                                  峰值 {Math.max(...snapshot.cpuCores)}%
                                </span>
                              </div>
                              <div className="grid grid-cols-3 gap-1 @[250px]:grid-cols-4 @[360px]:grid-cols-5 @[480px]:grid-cols-6">
                                {snapshot.cpuCores.map((pct, idx) => (
                                  <div
                                    key={idx}
                                    title={`Core ${idx}: ${pct}%`}
                                    className="rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/90 px-1.5 py-0.5 transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)]"
                                  >
                                    <div className="flex items-center justify-between font-mono text-[9.5px] leading-tight tabular-nums">
                                      <span className="text-[var(--ink-secondary)]">C{idx}</span>
                                      <span className="text-[var(--ink-primary)]">{pct}%</span>
                                    </div>
                                    <div className="mt-0.5 h-[3px] overflow-hidden rounded-full bg-[var(--border-hairline)]">
                                      <div
                                        className="h-full rounded-full transition-[width] duration-300"
                                        style={{
                                          width: `${Math.max(pct > 0 ? 6 : 0, pct)}%`,
                                          backgroundColor: getRingColor(pct, METRIC_GREEN)
                                        }}
                                      />
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          <MetricTrendChart
                            hostId={host.id}
                            hostAlias={host.alias}
                            snapshot={snapshot}
                          />

                          {snapshot.networkInterfaces && snapshot.networkInterfaces.length > 0 && (
                            <div className="metric-inset mt-1.5 space-y-0.5 rounded-lg px-2 py-1.5">
                              <div className="text-[10px] text-[var(--ink-secondary)]">
                                网卡与 IP ({snapshot.networkInterfaces.length})
                              </div>
                              {snapshot.networkInterfaces.map((nic) => (
                                <div
                                  key={nic.name}
                                  className="flex w-full items-center gap-2 font-mono text-[10.5px] leading-snug tabular-nums"
                                >
                                  <span className="w-16 shrink-0 truncate text-left text-[var(--ink-secondary)]">
                                    {nic.name}
                                  </span>
                                  <MetricCopyButton
                                    value={nic.addresses.join('\n')}
                                    title={`点击复制 ${nic.name} 的 IP 地址：${nic.addresses.join(', ')}`}
                                    className="flex min-w-0 flex-1 items-center justify-end gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                                  >
                                    <span className="min-w-0 truncate text-right text-[var(--ink-primary)]">
                                      {nic.addresses.join(' · ')}
                                    </span>
                                  </MetricCopyButton>
                                </div>
                              ))}
                            </div>
                          )}

                          {hasGpu && (
                            <div className="metric-inset mt-1.5 space-y-1.5 rounded-lg px-2 py-1.5">
                              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--ink-secondary)]">
                                <span
                                  className="min-w-0 truncate font-medium text-[var(--ink-primary)]"
                                  title={snapshot.gpuName}
                                >
                                  {snapshot.gpuName ?? 'GPU'}
                                </span>
                                {snapshot.gpuMemoryUsedMB !== undefined &&
                                  snapshot.gpuMemoryTotalMB !== undefined &&
                                  snapshot.gpuMemoryTotalMB > 0 && (
                                    <span className="shrink-0 font-mono tabular-nums">
                                      显存{' '}
                                      <span className="text-[var(--ink-primary)]">
                                        {formatMemSize(snapshot.gpuMemoryUsedMB)}/
                                        {formatMemSize(snapshot.gpuMemoryTotalMB)}
                                      </span>
                                    </span>
                                  )}
                              </div>
                              {gpuDevices.map((device) => {
                                const utilPct = device.utilizationPercent
                                const utilWidth =
                                  utilPct === null
                                    ? 0
                                    : Math.max(utilPct > 0 ? 4 : 0, utilPct)
                                const memoryUsedMB = device.memoryUsedMB
                                const memoryTotalMB = device.memoryTotalMB
                                const hasMemory =
                                  memoryUsedMB !== null &&
                                  memoryTotalMB !== null &&
                                  memoryTotalMB > 0
                                const memPct = hasMemory
                                  ? (device.memoryPercent ??
                                    Math.round((memoryUsedMB / memoryTotalMB) * 100))
                                  : 0
                                const memWidth = Math.max(memPct > 0 ? 4 : 0, memPct)
                                const deviceMeta = [
                                  device.temperatureC !== undefined
                                    ? `${device.temperatureC}°C`
                                    : null,
                                  device.powerW !== undefined
                                    ? device.powerLimitW !== undefined
                                      ? `${device.powerW}/${device.powerLimitW}W`
                                      : `${device.powerW}W`
                                    : null,
                                  device.fanPercent !== undefined
                                    ? `风扇 ${device.fanPercent}%`
                                    : null
                                ].filter((item): item is string => Boolean(item))
                                const deviceTitle = [
                                  `#${device.index} ${device.name || 'GPU'}`,
                                  device.driver ? `驱动 ${device.driver}` : null,
                                  ...deviceMeta
                                ]
                                  .filter(Boolean)
                                  .join(' · ')
                                return (
                                  <div
                                    key={device.index}
                                    className={
                                      gpuDevices.length > 1
                                        ? 'space-y-1 border-t border-[var(--border-hairline)]/60 pt-1.5 first:border-t-0 first:pt-0'
                                        : 'space-y-1'
                                    }
                                  >
                                    <div className="flex items-center justify-between gap-2 text-[10px] leading-tight">
                                      <span
                                        className="min-w-0 truncate font-mono text-[var(--ink-secondary)]"
                                        title={deviceTitle}
                                      >
                                        {gpuDevices.length > 1
                                          ? `#${device.index} ${device.name || 'GPU'}`
                                          : device.driver
                                            ? `驱动 ${device.driver}`
                                            : `GPU #${device.index}`}
                                      </span>
                                      {deviceMeta.length > 0 && (
                                        <span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[var(--ink-secondary)]">
                                          {deviceMeta.map((item) => (
                                            <span key={item}>{item}</span>
                                          ))}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 font-mono text-[10px] leading-tight tabular-nums">
                                      <span className="w-7 shrink-0 font-sans text-[var(--ink-secondary)]">
                                        算力
                                      </span>
                                      <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                                        <div
                                          className="h-full rounded-full transition-[width] duration-300"
                                          style={{
                                            width: `${utilWidth}%`,
                                            backgroundColor: getRingColor(
                                              utilPct ?? 0,
                                              METRIC_VIOLET
                                            )
                                          }}
                                        />
                                      </div>
                                      <span className="w-9 shrink-0 text-right text-[var(--ink-primary)]">
                                        {utilPct === null ? '--' : `${utilPct}%`}
                                      </span>
                                    </div>
                                    {hasMemory ? (
                                      <div className="flex items-center gap-1.5 font-mono text-[10px] leading-tight tabular-nums">
                                        <span className="w-7 shrink-0 font-sans text-[var(--ink-secondary)]">
                                          显存
                                        </span>
                                        <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                                          <div
                                            className="h-full rounded-full transition-[width] duration-300"
                                            style={{
                                              width: `${memWidth}%`,
                                              backgroundColor: getRingColor(memPct, METRIC_BLUE)
                                            }}
                                          />
                                        </div>
                                        <span className="shrink-0 text-right text-[var(--ink-primary)]">
                                          {formatMemSize(memoryUsedMB)}/
                                          {formatMemSize(memoryTotalMB)}
                                        </span>
                                        <span className="w-7 shrink-0 text-right text-[var(--ink-secondary)]">
                                          {memPct}%
                                        </span>
                                      </div>
                                    ) : (
                                      <div
                                        title="nvidia-smi 未提供显存总量/占用量（部分统一内存设备如 GB10 不支持该字段）"
                                        className="flex items-center justify-between gap-2 text-[10px] leading-tight"
                                      >
                                        <span className="shrink-0 font-sans text-[var(--ink-secondary)]">
                                          显存
                                        </span>
                                        <span className="shrink-0 text-[9.5px] text-[var(--ink-secondary)]">
                                          无法采集
                                        </span>
                                      </div>
                                    )}
                                    {device.processes.length > 0 && (
                                      <div className="space-y-0.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/85 px-1.5 py-1">
                                        <div className="text-[9.5px] leading-tight text-[var(--ink-secondary)]">
                                          进程显存占用 Top {device.processes.length}
                                        </div>
                                        {device.processes.map((proc) => (
                                          <div
                                            key={`${device.index}:${proc.pid}`}
                                            title={`${proc.name} · PID ${proc.pid} · ${formatMemSize(proc.memoryMB)}`}
                                            className="-mx-1 flex items-baseline gap-1.5 rounded-md px-1 font-mono text-[10px] leading-snug tabular-nums transition-colors hover:bg-[var(--bg-hover)]"
                                          >
                                            <span className="min-w-0 flex-1 truncate text-[var(--ink-primary)]">
                                              {proc.name}
                                            </span>
                                            <span className="shrink-0 text-[9px] text-[var(--ink-secondary)]">
                                              {proc.pid}
                                            </span>
                                            <span className="w-10 shrink-0 text-right text-[var(--ink-primary)]">
                                              {formatMemSize(proc.memoryMB)}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}

                          {(snapshot.diskReadMBps !== undefined ||
                            snapshot.diskWriteMBps !== undefined ||
                            (snapshot.diskPartitions && snapshot.diskPartitions.length > 0)) && (
                            <div className="metric-inset mt-1.5 space-y-1 rounded-lg px-2 py-1.5">
                              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--ink-secondary)]">
                                <span>
                                  磁盘分区
                                  {snapshot.diskPartitions?.length
                                    ? ` (${snapshot.diskPartitions.length})`
                                    : ''}
                                </span>
                                {(snapshot.diskReadMBps !== undefined ||
                                  snapshot.diskWriteMBps !== undefined) && (
                                  <span className="flex items-center gap-2 font-mono tabular-nums text-[var(--ink-primary)]">
                                    <span>
                                      <span style={{ color: METRIC_GREEN }}>读 </span>
                                      {formatThroughput(snapshot.diskReadMBps)}
                                    </span>
                                    <span>
                                      <span style={{ color: METRIC_RED }}>写 </span>
                                      {formatThroughput(snapshot.diskWriteMBps)}
                                    </span>
                                  </span>
                                )}
                              </div>
                              {snapshot.diskPartitions?.map((part) => (
                                <div
                                  key={`${part.device ?? ''}:${part.mount}`}
                                  className="flex w-full items-center gap-1.5 font-mono text-[10.5px] leading-tight tabular-nums"
                                >
                                  <MetricCopyButton
                                    value={part.mount}
                                    title={`点击复制分区地址：${part.mount}${part.device ? `（${part.device}）` : ''}`}
                                    className="flex w-24 shrink-0 items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                                  >
                                    <span className="min-w-0 flex-1 truncate text-left text-[var(--ink-primary)]">
                                      {part.mount}
                                    </span>
                                  </MetricCopyButton>
                                  <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                                    <div
                                      className="h-full rounded-full"
                                      style={{
                                        width: `${Math.max(part.percent > 0 ? 4 : 0, part.percent)}%`,
                                        backgroundColor: getRingColor(part.percent, METRIC_BLUE)
                                      }}
                                    />
                                  </div>
                                  <span className="shrink-0 text-[10px] text-[var(--ink-secondary)]">
                                    {formatDiskGB(part.usedGB)}/{formatDiskGB(part.totalGB)}
                                  </span>
                                  <span className="w-7 shrink-0 text-right text-[var(--ink-primary)]">
                                    {part.percent}%
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                          </div>
                        </div>
                      )}
                    </section>
                    </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
            <HostPickerModal
              open={metricHostPickerOpen}
              hosts={metricHosts}
              folders={folders}
              initialSelectedHostIds={visibleMetricHostIds}
              title="添加监控项"
              onClose={() => setMetricHostPickerOpen(false)}
              onConfirm={handleApplyMetricHosts}
            />
          </div>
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
            ? '关闭本地终端？'
            : `关闭 ${pendingLocalShellClose?.localShellCount ?? 0} 个本地终端？`
        }
        description="关闭后将终止正在运行的本地终端会话，其中未完成的命令可能会被中断。"
        confirmLabel="关闭终端"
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
            ? '关闭本地终端？'
            : `关闭 ${pendingLocalShellClose?.localShellCount ?? 0} 个本地终端？`
        }
        description="关闭后将终止正在运行的本地终端会话，其中未完成的命令可能会被中断。"
        confirmLabel="关闭终端"
        tone="danger"
        onCancel={() => setPendingLocalShellClose(null)}
        onConfirm={confirmLocalShellClose}
      />
    </aside>
  )
}
