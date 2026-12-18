import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Minimize2 } from 'lucide-react'
import { getHostAccounts, getHostAddresses, getHostJumpChains } from '@shared/host-utils'
import type {
  AuditLogEntry,
  DrawerTab,
  DrawerTabKind,
  HostMetricSnapshot,
  HostRecord,
  SubAgentRun
} from '@shared/types'
import {
  ActivityRingIcon,
  ArrowUpIcon,
  CheckIcon,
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
  SearchIcon,
  SubAgentGlyph,
  SubAgentTreeIcon,
  TerminalPromptIcon
} from './Icons'
import { HoverAutoScroll, HoverScrollText } from './HoverScroll'
import { Collapse } from './Collapse'
import {
  DrawerTabContextMenu,
  type DrawerTabContextMenuState
} from './DrawerTabContextMenu'
import { formatBrowserTabTitle, normalizeBrowserUrl } from '../utils/browser-url'
import { Select } from './Select'
import type { PersistedBrowserTabEntry } from '../hooks/useDrawerTabs'
import { isReducedMotion } from '../utils/motion'
import { LocalFileTree } from './LocalFileTree'
import { closeShellPane } from '../state/shell-sessions'

const BrowserPane = lazy(() =>
  import('./BrowserPane').then((m) => ({ default: m.BrowserPane }))
)
const ShellPane = lazy(() =>
  import('./ShellPane').then((m) => ({ default: m.ShellPane }))
)

interface RightDrawerProps {
  contextMode: 'session' | 'asset'
  sessionKey: string
  tabs: DrawerTab[]
  activeTabId: string
  allBrowserTabs: PersistedBrowserTabEntry[]
  isFullscreen: boolean
  sessionLocalDirs: string[]
  sessionLocalFiles: string[]
  scopedHosts: HostRecord[]
  allHosts: HostRecord[]
  hostAccountScope?: Record<string, string[]>
  selectedAssetHost: HostRecord | null
  metricsByHost: Record<string, HostMetricSnapshot>
  subAgents: SubAgentRun[]
  auditLogs: AuditLogEntry[]
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onCloseOtherTabs: (tabId: string) => void
  onCloseTabsToRight: (tabId: string) => void
  onCloseAllTabs: () => void
  onAddNewTab: () => void
  onOpenToolInTab: (
    kind: Exclude<DrawerTabKind, 'new-tab'>,
    options?: { hostId?: string; subAgentId?: string; title?: string; url?: string }
  ) => void
  onUpdateTabUrl: (tabId: string, url: string, title: string, ownerSessionKey?: string) => void
  onToggleFullscreen: () => void
  onCollapseDrawer: () => void
  onToggleSubAgentPause: (runId: string) => void
  onAddLocalDir: () => void
  onAddLocalFiles: () => void
  onRemoveLocalDir: (dirPath: string) => void
  onRemoveLocalFile: (filePath: string) => void
  onOpenHostPicker: () => void
  onDecideAuditApproval: (entry: AuditLogEntry, decision: 'approve' | 'reject') => void
}

const SESSION_TILES: Array<{
  kind: Exclude<DrawerTabKind, 'new-tab'>
  title: string
  Icon: typeof TerminalPromptIcon
}> = [
  { kind: 'remote-shell', title: '远程 Shell', Icon: HostNodeIcon },
  { kind: 'local-shell', title: '本地 Shell', Icon: TerminalPromptIcon },
  { kind: 'files', title: '文件目录', Icon: FolderIcon },
  { kind: 'browser', title: '网页', Icon: GlobeIcon },
  { kind: 'audit', title: '命令记录', Icon: CommandTraceIcon }
]

const ASSET_TILES: Array<{
  kind: Exclude<DrawerTabKind, 'new-tab'>
  title: string
  Icon: typeof TerminalPromptIcon
}> = [
  { kind: 'remote-shell', title: '远程 Shell', Icon: TerminalPromptIcon },
  { kind: 'metrics', title: '性能卡片', Icon: MetricsPulseIcon },
  { kind: 'audit', title: '命令记录', Icon: CommandTraceIcon }
]

const TAB_DEFAULT_WIDTH = 152
const TAB_MIN_WIDTH = 96
const TAB_GAP = 2
const TAB_CLOSE_ANIMATION_MS = 180

function buildSparkPath(values: number[], width: number, height: number): string {
  if (values.length === 0) return ''
  const padY = 6
  const usableHeight = height - padY * 2
  return values
    .map((v, i) => {
      const x = values.length === 1 ? 0 : (i / (values.length - 1)) * width
      const clamped = Math.max(0, Math.min(100, v))
      const y = height - padY - (clamped / 100) * usableHeight
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

function getSubAgentStatusLabel(status: SubAgentRun['status']): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'waiting-approval':
      return '待确认'
    case 'completed':
      return '已完成'
    case 'paused':
      return '已暂停'
    case 'failed':
      return '异常'
  }
}

export function RightDrawer({
  contextMode,
  sessionKey,
  tabs,
  activeTabId,
  allBrowserTabs,
  isFullscreen,
  sessionLocalDirs,
  sessionLocalFiles,
  scopedHosts,
  allHosts,
  hostAccountScope,
  selectedAssetHost,
  metricsByHost,
  subAgents,
  auditLogs,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onAddNewTab,
  onOpenToolInTab,
  onUpdateTabUrl,
  onToggleFullscreen,
  onCollapseDrawer,
  onToggleSubAgentPause,
  onAddLocalDir,
  onAddLocalFiles,
  onRemoveLocalDir,
  onRemoveLocalFile,
  onOpenHostPicker,
  onDecideAuditApproval
}: RightDrawerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [auditHostFilter, setAuditHostFilter] = useState<string>('all')
  const tabsScrollRef = useRef<HTMLDivElement>(null)
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<'all' | 'readonly' | 'mutation'>(
    'all'
  )
  const [expandedAuditIds, setExpandedAuditIds] = useState<Record<string, boolean>>({})
  const [expandedSubAgentIds, setExpandedSubAgentIds] = useState<Record<string, boolean>>({})
  const [copiedAuditId, setCopiedAuditId] = useState<string | null>(null)
  const [remoteShellHostId, setRemoteShellHostId] = useState<string | null>(null)
  const [tabContextMenu, setTabContextMenu] = useState<DrawerTabContextMenuState | null>(null)
  const [tabsViewportWidth, setTabsViewportWidth] = useState(0)
  const [closingTabIds, setClosingTabIds] = useState<Set<string>>(() => new Set())
  const closeTimersRef = useRef<number[]>([])
  const previousTabsRef = useRef(tabs)
  const previousActiveTabIdRef = useRef(activeTabId)
  const previousContextKeyRef = useRef(`${contextMode}:${sessionKey}`)

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]
  const shellPaneKeyForTab = (tab: DrawerTab) =>
    `${contextMode}:${sessionKey}:${tab.id}:${tab.kind}`

  useEffect(() => {
    setSearchQuery('')
    setAuditHostFilter('all')
    setAuditCategoryFilter('all')
    setExpandedAuditIds({})
    setRemoteShellHostId(null)
    setTabContextMenu(null)
    for (const timer of closeTimersRef.current) window.clearTimeout(timer)
    closeTimersRef.current = []
    setClosingTabIds(new Set())
  }, [sessionKey, contextMode])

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
  }, [])

  useEffect(() => {
    if (tabContextMenu && !tabs.some((tab) => tab.id === tabContextMenu.tab.id)) {
      setTabContextMenu(null)
    }
  }, [tabs, tabContextMenu])

  useEffect(() => {
    const contextKey = `${contextMode}:${sessionKey}`
    const contextChanged = previousContextKeyRef.current !== contextKey
    previousContextKeyRef.current = contextKey

    const previousTabs = previousTabsRef.current
    previousTabsRef.current = tabs
    const activeTabChanged = previousActiveTabIdRef.current !== activeTabId
    previousActiveTabIdRef.current = activeTabId

    const activeButton = tabsScrollRef.current?.querySelector<HTMLElement>(
      `[data-drawer-tab-id="${activeTabId}"]`
    )
    if (!activeButton) return

    const activeTab = tabs.find((tab) => tab.id === activeTabId)
    const previousActiveTab = previousTabs.find((tab) => tab.id === activeTabId)
    const openedByAddTab =
      !previousTabs.some((tab) => tab.id === activeTabId) && tabs.length > previousTabs.length
    const openedByReplacingBlankTab =
      previousActiveTab?.kind === 'new-tab' && activeTab?.kind !== undefined && activeTab.kind !== 'new-tab'
    const shouldFocusNewTab =
      !contextChanged &&
      activeTab !== undefined &&
      (openedByAddTab || openedByReplacingBlankTab)
    const shouldRevealActiveTab =
      contextChanged || activeTabChanged || openedByAddTab || openedByReplacingBlankTab

    if (!shouldRevealActiveTab) return

    const revealActiveTab = () => {
      activeButton.scrollIntoView({
        behavior: 'smooth',
        inline: 'nearest',
        block: 'nearest'
      })
    }

    const frame = requestAnimationFrame(revealActiveTab)
    const settleTimer = window.setTimeout(revealActiveTab, 240)

    if (shouldFocusNewTab) {
      activeButton.focus({ preventScroll: true })
    }

    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(settleTimer)
    }
  }, [tabs, activeTabId, contextMode, sessionKey])

  useEffect(() => {
    if (activeTab?.kind === 'subagents' && activeTab.subAgentId) {
      setExpandedSubAgentIds((prev) => ({ ...prev, [activeTab.subAgentId!]: true }))
    }
    if (activeTab?.kind === 'remote-shell' && activeTab.hostId) {
      setRemoteShellHostId(activeTab.hostId)
    }
  }, [activeTab?.kind, activeTab?.subAgentId, activeTab?.hostId])

  useEffect(() => {
    if (auditHostFilter !== 'all' && !scopedHosts.some((h) => h.id === auditHostFilter)) {
      setAuditHostFilter('all')
    }
  }, [scopedHosts, auditHostFilter])

  const handleCopyAuditCommand = (id: string, command: string) => {
    void navigator.clipboard?.writeText(command)
    setCopiedAuditId(id)
    setTimeout(() => setCopiedAuditId((prev) => (prev === id ? null : prev)), 1500)
  }

  const metricHosts = useMemo(() => {
    if (contextMode === 'asset') {
      return selectedAssetHost ? [selectedAssetHost] : []
    }
    return scopedHosts
  }, [contextMode, selectedAssetHost, scopedHosts])

  const auditHostOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const host of scopedHosts) {
      map.set(host.id, host.alias)
    }
    for (const entry of auditLogs) {
      if (!map.has(entry.hostId)) {
        map.set(entry.hostId, entry.hostAlias)
      }
    }
    return Array.from(map.entries()).map(([id, alias]) => ({ id, alias }))
  }, [scopedHosts, auditLogs])

  const filteredAudits = useMemo(() => {
    return auditLogs.filter((entry) => {
      if (auditHostFilter !== 'all' && entry.hostId !== auditHostFilter) return false
      if (auditCategoryFilter !== 'all' && entry.category !== auditCategoryFilter) return false
      return true
    })
  }, [auditLogs, auditHostFilter, auditCategoryFilter])

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return null
    return {
      dirs: contextMode === 'session' ? sessionLocalDirs.filter((d) => d.toLowerCase().includes(q)) : [],
      files:
        contextMode === 'session'
          ? sessionLocalFiles.filter((file) => file.toLowerCase().includes(q))
          : [],
      hosts: scopedHosts.filter(
        (h) => h.alias.toLowerCase().includes(q) || h.hostname.toLowerCase().includes(q)
      ),
      subAgents: subAgents.filter(
        (s) => s.title.toLowerCase().includes(q) || s.hostAlias.toLowerCase().includes(q)
      ),
      audits: auditLogs.filter(
        (a) =>
          a.command.toLowerCase().includes(q) ||
          a.summary.toLowerCase().includes(q) ||
          a.hostAlias.toLowerCase().includes(q)
      )
    }
  }, [
    searchQuery,
    contextMode,
    sessionLocalDirs,
    sessionLocalFiles,
    scopedHosts,
    subAgents,
    auditLogs
  ])

  const launcherTiles =
    contextMode === 'asset'
      ? subAgents.length > 0
        ? [
            ...ASSET_TILES,
            { kind: 'subagents' as const, title: 'Agent 会话', Icon: SubAgentTreeIcon }
          ]
        : ASSET_TILES
      : subAgents.length > 0
        ? [
            ...SESSION_TILES,
            { kind: 'subagents' as const, title: '子 Agent', Icon: SubAgentTreeIcon }
          ]
        : SESSION_TILES

  const tileCounts: Partial<Record<Exclude<DrawerTabKind, 'new-tab'>, number>> = {
    files: sessionLocalDirs.length + sessionLocalFiles.length,
    audit: auditLogs.length,
    subagents: subAgents.length,
    metrics: metricHosts.length
  }

  const effectiveRemoteHostId =
    activeTab?.kind === 'remote-shell'
      ? (activeTab.hostId ?? remoteShellHostId ?? selectedAssetHost?.id ?? scopedHosts[0]?.id ?? null)
      : null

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

  const requestCloseTabs = (tabIds: string[], commit: () => void) => {
    const uniqueIds = Array.from(new Set(tabIds)).filter((id) => !closingTabIds.has(id))
    if (uniqueIds.length === 0) return
    const closeShellSessions = () => {
      for (const tabId of uniqueIds) {
        const tab = tabs.find((item) => item.id === tabId)
        if (tab && (tab.kind === 'remote-shell' || tab.kind === 'local-shell')) {
          void closeShellPane(shellPaneKeyForTab(tab))
        }
      }
    }
    if (isReducedMotion()) {
      closeShellSessions()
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
      closeShellSessions()
      commit()
      setClosingTabIds((prev) => {
        const next = new Set(prev)
        for (const id of uniqueIds) next.delete(id)
        return next
      })
    }, TAB_CLOSE_ANIMATION_MS)
    closeTimersRef.current.push(timer)
  }

  return (
    <aside
      aria-label={contextMode === 'asset' ? '右侧主机观察台' : '右侧会话观察台'}
      className="flex h-full w-full flex-col border-l border-[var(--border-panel)] bg-[var(--bg-canvas)]"
    >
      <div className="app-drag-region flex h-11 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-panel)] px-2">
        <div className="app-no-drag flex min-w-0 flex-1 items-center gap-0.5">
          <HoverAutoScroll
            scrollRef={tabsScrollRef}
            role="tablist"
            aria-label="观察台标签页"
            className="flex min-w-0 flex-1 items-center gap-0.5"
          >
            {tabs.map((tab) => {
              const isSelected = tab.id === activeTab?.id
              const isClosing = closingTabIds.has(tab.id)
              return (
                <div
                  key={tab.id}
                  data-drawer-tab-item={tab.id}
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
                    opacity: isClosing ? 0 : 1,
                    pointerEvents: isClosing ? 'none' : undefined,
                    transition:
                      'width 180ms cubic-bezier(0.22, 1, 0.36, 1), margin-right 180ms cubic-bezier(0.22, 1, 0.36, 1), padding 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 130ms ease, background-color 150ms ease, color 150ms ease'
                  }}
                  className={`group flex items-center gap-1 overflow-hidden rounded-lg px-2 py-1 text-[13px] transition-colors ${
                    isSelected
                      ? 'bg-[var(--bg-subtle)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <button
                    data-drawer-tab-id={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => onSelectTab(tab.id)}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left"
                  >
                    {tab.kind === 'new-tab' && <PlusIcon size={12} />}
                    {tab.kind === 'browser' && <GlobeIcon size={11} />}
                    {tab.kind === 'remote-shell' && <TerminalPromptIcon size={11} />}
                    <HoverScrollText
                      text={tab.title}
                      title={tab.title}
                      wheelScroll={false}
                      className="min-w-0 flex-1"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      requestCloseTabs([tab.id], () => onCloseTab(tab.id))
                    }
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
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <PlusIcon size={13} />
          </button>
        </div>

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
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {allBrowserTabs.length > 0 && (
          <Suspense fallback={<div className="h-full bg-[var(--bg-canvas)]" />}>
            {allBrowserTabs.map((entry) => {
              const isVisibleBrowser =
                contextMode === 'session' &&
                entry.sessionKey === sessionKey &&
                activeTab?.kind === 'browser' &&
                activeTab.id === entry.tab.id
              return (
                <div
                  key={entry.tab.id}
                  aria-hidden={!isVisibleBrowser}
                  className={
                    isVisibleBrowser
                      ? 'absolute inset-0 z-10 h-full w-full'
                      : 'pointer-events-none invisible absolute inset-0 z-0 h-full w-full'
                  }
                >
                  <BrowserPane
                    tabId={entry.tab.id}
                    url={entry.tab.url}
                    isActive={isVisibleBrowser}
                    sessionHosts={scopedHosts}
                    onNavigate={(nextUrl, nextTitle) =>
                      onUpdateTabUrl(entry.tab.id, nextUrl, nextTitle, entry.sessionKey)
                    }
                  />
                </div>
              )
            })}
          </Suspense>
        )}

        {activeTab?.kind !== 'browser' && (
          <div className="relative z-10 h-full min-h-0 overflow-y-auto bg-[var(--bg-canvas)]">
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
                          onOpenToolInTab('remote-shell', { hostId: host.id, title: host.alias })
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
                        onClick={() => onOpenToolInTab('subagents', { subAgentId: run.id })}
                        className="flex w-full items-center justify-between py-2 text-left text-[13.5px]"
                      >
                        <span className="inline-flex items-center gap-2 text-[var(--ink-primary)]">
                          <SubAgentGlyph variant={idx} size={13} />
                          <span>{run.title}</span>
                        </span>
                        <span className="text-[var(--ink-secondary)]">
                          {getSubAgentStatusLabel(run.status)}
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
                        onClick={() => {
                          if (kind === 'remote-shell' && contextMode === 'asset' && selectedAssetHost) {
                            onOpenToolInTab('remote-shell', {
                              hostId: selectedAssetHost.id,
                              title: selectedAssetHost.alias
                            })
                          } else {
                            onOpenToolInTab(kind)
                          }
                        }}
                        className="flex flex-col items-start gap-2.5 rounded-2xl bg-[var(--bg-subtle)] p-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <div className="flex w-full items-center justify-between">
                          <Icon size={15} className="text-[var(--ink-primary)]" />
                          {count !== undefined && (
                            <span className="font-mono text-[12px] tabular-nums text-[var(--ink-secondary)]">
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

        {activeTab?.kind === 'remote-shell' && (
          <Suspense fallback={<div className="h-full bg-[var(--term-bg)]" />}>
            <ShellPane
              key={shellPaneKeyForTab(activeTab)}
              paneKey={shellPaneKeyForTab(activeTab)}
              mode="remote"
              hosts={contextMode === 'asset' && selectedAssetHost ? [selectedAssetHost] : scopedHosts}
              allHosts={allHosts}
              activeHostId={effectiveRemoteHostId}
              hostAccountScope={contextMode === 'session' ? hostAccountScope : undefined}
              onSelectHost={
                contextMode === 'session' ? (id) => setRemoteShellHostId(id) : undefined
              }
              onOpenHostPicker={contextMode === 'session' ? onOpenHostPicker : undefined}
            />
          </Suspense>
        )}

        {activeTab?.kind === 'local-shell' && (
          <Suspense fallback={<div className="h-full bg-[var(--term-bg)]" />}>
            <ShellPane
              key={shellPaneKeyForTab(activeTab)}
              paneKey={shellPaneKeyForTab(activeTab)}
              mode="local"
              localDirs={sessionLocalDirs}
            />
          </Suspense>
        )}

        {activeTab?.kind === 'files' && (
          <LocalFileTree
            dirs={sessionLocalDirs}
            files={sessionLocalFiles}
            onAddDir={onAddLocalDir}
            onAddFiles={onAddLocalFiles}
            onRemoveDir={onRemoveLocalDir}
            onRemoveFile={onRemoveLocalFile}
          />
        )}

        {activeTab?.kind === 'subagents' && (
          <div className="divide-y divide-[var(--border-hairline)]">
            {subAgents.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                {contextMode === 'asset' ? '该主机暂无 Agent 会话' : '暂无子 Agent'}
              </div>
            ) : (
              subAgents.map((run, idx) => {
                const isExpanded = Boolean(expandedSubAgentIds[run.id])
                const canPauseToggle = run.status === 'running' || run.status === 'paused'
                return (
                  <section key={run.id} className="px-3.5 py-2.5">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedSubAgentIds((prev) => ({ ...prev, [run.id]: !prev[run.id] }))
                      }
                      className="flex w-full items-center justify-between gap-2 py-0.5 text-left"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <SubAgentGlyph variant={idx} size={14} />
                        <span className="truncate text-[14px] font-medium text-[var(--ink-primary)]">
                          {run.title}
                        </span>
                        {contextMode === 'session' && (
                          <span className="shrink-0 font-mono text-[12.5px] text-[var(--ink-secondary)]">
                            {run.hostAlias}
                          </span>
                        )}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-[13px] text-[var(--ink-secondary)]">
                        {run.status === 'running' && <ActivityRingIcon size={12} />}
                        <span>{getSubAgentStatusLabel(run.status)}</span>
                      </span>
                    </button>

                    <Collapse open={isExpanded}>
                      <div className="mt-2 pl-6">
                        <ul className="space-y-1">
                          {run.steps.map((step) => (
                            <li
                              key={step.id}
                              className="flex items-start gap-2 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
                            >
                              <span className="mt-0.5 shrink-0">
                                {step.status === 'done' ? (
                                  <CheckIcon size={12} className="text-[var(--status-ok-dot)]" />
                                ) : step.status === 'running' ? (
                                  <ActivityRingIcon size={12} />
                                ) : (
                                  <span
                                    aria-hidden="true"
                                    className="mt-1 block h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                                  />
                                )}
                              </span>
                              <span className="text-[var(--ink-primary)]">{step.label}</span>
                            </li>
                          ))}
                        </ul>

                        <div className="mt-2.5 flex items-center gap-3 text-[13px]">
                          {canPauseToggle && (
                            <button
                              type="button"
                              onClick={() => onToggleSubAgentPause(run.id)}
                              className="text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                            >
                              {run.status === 'paused' ? '恢复' : '暂停'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setAuditHostFilter('all')
                              onOpenToolInTab('audit')
                            }}
                            className="text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                          >
                            命令
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onOpenToolInTab('remote-shell', {
                                hostId: run.hostId,
                                title: run.hostAlias
                              })
                            }
                            className="text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                          >
                            Shell
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenToolInTab('metrics', { hostId: run.hostId })}
                            className="text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                          >
                            性能
                          </button>
                        </div>
                      </div>
                    </Collapse>
                  </section>
                )
              })
            )}
          </div>
        )}

        {activeTab?.kind === 'audit' && (
          <div>
            <div className="flex items-center gap-1.5 border-b border-[var(--border-panel)] px-3 py-2">
              {contextMode === 'session' && (
                <Select
                  id="audit-host-filter"
                  ariaLabel="按主机筛选"
                  value={auditHostFilter}
                  options={[
                    { value: 'all', label: `全部 (${auditLogs.length})` },
                    ...auditHostOptions.map((host) => ({
                      value: host.id,
                      label: host.alias
                    }))
                  ]}
                  onChange={setAuditHostFilter}
                  size="xs"
                  variant="canvas"
                  className="h-7 min-w-0 flex-1 rounded-md text-[13px]"
                  minMenuWidth={160}
                />
              )}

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
                        ? 'bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredAudits.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                暂无命令记录
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {filteredAudits.map((entry) => {
                  const isPending = entry.status === 'pending'
                  const isExpanded = isPending || Boolean(expandedAuditIds[entry.id])
                  const statusText =
                    entry.status === 'completed' && entry.category === 'mutation'
                      ? '已完成'
                      : isPending
                        ? '待确认'
                        : entry.status === 'rejected'
                          ? '已拒绝'
                          : '只读'

                  return (
                    <div key={entry.id} className="px-3.5 py-2.5">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedAuditIds((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                        }
                        className="flex w-full items-start justify-between gap-2 text-left"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-1.5">
                          <ChevronRightIcon
                            size={12}
                            className={`mt-1 shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                              isExpanded ? 'rotate-90' : ''
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                              {entry.summary}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
                              <span className="tabular-nums">{entry.timestamp}</span>
                              <span className="font-mono">{entry.hostAlias}</span>
                              {entry.durationMs !== undefined && entry.durationMs > 0 && (
                                <span className="tabular-nums">{entry.durationMs}ms</span>
                              )}
                            </div>
                          </div>
                        </div>
                        <span
                          className="shrink-0 whitespace-nowrap text-[12.5px]"
                          style={{
                            color: isPending
                              ? 'var(--status-warn-text)'
                              : entry.category === 'mutation' && entry.status === 'completed'
                                ? 'var(--status-ok-ink)'
                                : 'var(--ink-secondary)'
                          }}
                        >
                          {statusText}
                        </span>
                      </button>

                      <Collapse open={isExpanded}>
                        <div className="ml-4 mt-2 space-y-2 rounded-lg bg-[var(--bg-subtle)] p-2.5 text-[12.5px]">
                          <div className="flex items-start justify-between gap-2">
                            <code className="overflow-x-auto font-mono text-[var(--ink-primary)]">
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
                          {entry.outputPreview && (
                            <p className="font-mono leading-relaxed text-[var(--ink-secondary)]">
                              {entry.outputPreview}
                            </p>
                          )}
                          {isPending && (
                            <div className="flex items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                onClick={() => onDecideAuditApproval(entry, 'approve')}
                                className="inline-flex h-7 items-center whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                              >
                                批准
                              </button>
                              <button
                                type="button"
                                onClick={() => onDecideAuditApproval(entry, 'reject')}
                                className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                              >
                                拒绝
                              </button>
                            </div>
                          )}
                        </div>
                      </Collapse>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {activeTab?.kind === 'metrics' && (
          <div className="p-3">
            {metricHosts.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-[13.5px] text-[var(--ink-secondary)]">
                  {contextMode === 'asset' ? '点击左侧主机查看性能' : '暂无主机'}
                </p>
                {contextMode === 'session' && (
                  <button
                    type="button"
                    onClick={onOpenHostPicker}
                    className="mt-2.5 inline-flex h-7 items-center gap-1 rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                  >
                    <PlusIcon size={12} />
                    <span>选择主机</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {metricHosts.map((host) => {
                  const snapshot = metricsByHost[host.id]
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
                  const networkRx = snapshot?.networkRxMBps ?? snapshot?.networkMBps ?? 0
                  const networkTx = snapshot?.networkTxMBps ?? 0
                  return (
                    <section
                      key={host.id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-mono text-[14px] font-semibold text-[var(--ink-primary)]">
                            <HostNodeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
                            <span className="truncate">{host.alias}</span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[12px] text-[var(--ink-secondary)]">
                            {host.username}@{host.hostname}:{host.port}
                            {extraMeta ? ` · ${extraMeta}` : ''}
                          </div>
                        </div>
                        <span className="shrink-0 whitespace-nowrap text-[12px] text-[var(--ink-secondary)]">
                          {snapshot ? snapshot.updatedAt : '未采样'}
                        </span>
                      </div>

                      {!snapshot ? (
                        <div className="mt-2.5 rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 text-[12.5px] text-[var(--ink-secondary)]">
                          暂无采样
                        </div>
                      ) : (
                        <>
                          <div className="mt-2 flex items-center gap-3 text-[12px] text-[var(--ink-secondary)]">
                            <span className="inline-flex items-center gap-1">
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                              />
                              <span>CPU</span>
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-[var(--chart-secondary)]"
                              />
                              <span>内存</span>
                            </span>
                          </div>

                          <svg
                            viewBox="0 0 280 68"
                            className="mt-1 h-[68px] w-full"
                            role="img"
                            aria-label={`${host.alias} CPU 与内存趋势图`}
                          >
                            <line
                              x1="0"
                              y1="18"
                              x2="280"
                              y2="18"
                              stroke="var(--border-hairline)"
                              strokeWidth="1"
                            />
                            <line
                              x1="0"
                              y1="38"
                              x2="280"
                              y2="38"
                              stroke="var(--border-hairline)"
                              strokeWidth="1"
                            />
                            <line
                              x1="0"
                              y1="58"
                              x2="280"
                              y2="58"
                              stroke="var(--border-hairline)"
                              strokeWidth="1"
                            />
                            <path
                              d={buildSparkPath(snapshot.memorySeries, 280, 68)}
                              fill="none"
                              stroke="var(--chart-secondary)"
                              strokeWidth="1.5"
                            />
                            <path
                              d={buildSparkPath(snapshot.cpuSeries, 280, 68)}
                              fill="none"
                              stroke="var(--accent)"
                              strokeWidth="1.75"
                            />
                          </svg>

                          <div className="mt-2.5 space-y-1.5">
                            {(
                              [
                                {
                                  label: 'CPU',
                                  valueText: `${snapshot.cpuPercent}%`,
                                  percent: snapshot.cpuPercent,
                                  color: 'var(--accent)'
                                },
                                {
                                  label: '内存',
                                  valueText: `${snapshot.memoryPercent}%`,
                                  percent: snapshot.memoryPercent,
                                  color: 'var(--chart-secondary)'
                                },
                                {
                                  label: '磁盘',
                                  valueText: `${snapshot.diskPercent}%`,
                                  percent: snapshot.diskPercent,
                                  color: 'var(--chart-secondary)'
                                },
                                {
                                  label: 'GPU',
                                  valueText:
                                    snapshot.gpuPercent !== undefined
                                      ? `${snapshot.gpuPercent}%`
                                      : '未检测',
                                  percent: snapshot.gpuPercent ?? 0,
                                  color: 'var(--accent)'
                                }
                              ] as const
                            ).map((row) => (
                              <div key={row.label} className="flex items-center gap-2 text-[12.5px]">
                                <span className="w-8 shrink-0 text-[var(--ink-secondary)]">
                                  {row.label}
                                </span>
                                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                  <div
                                    className="h-full rounded-full"
                                    style={{ width: `${row.percent}%`, backgroundColor: row.color }}
                                  />
                                </div>
                                <span className="w-14 shrink-0 text-right font-mono tabular-nums text-[var(--ink-primary)]">
                                  {row.valueText}
                                </span>
                              </div>
                            ))}
                          </div>

                          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                            <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2">
                              <div className="flex items-center gap-1 text-[11.5px] text-[var(--ink-secondary)]">
                                <ArrowUpIcon size={10} className="rotate-180" />
                                <span>网络下行</span>
                              </div>
                              <div className="mt-1 font-mono text-[13px] font-medium tabular-nums text-[var(--ink-primary)]">
                                {networkRx} MB/s
                              </div>
                            </div>
                            <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2">
                              <div className="flex items-center gap-1 text-[11.5px] text-[var(--ink-secondary)]">
                                <ArrowUpIcon size={10} />
                                <span>网络上行</span>
                              </div>
                              <div className="mt-1 font-mono text-[13px] font-medium tabular-nums text-[var(--ink-primary)]">
                                {networkTx} MB/s
                              </div>
                            </div>
                            <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2">
                              <div className="text-[11.5px] text-[var(--ink-secondary)]">
                                磁盘读
                              </div>
                              <div className="mt-1 font-mono text-[13px] font-medium tabular-nums text-[var(--ink-primary)]">
                                {snapshot.diskReadMBps !== undefined
                                  ? `${snapshot.diskReadMBps} MB/s`
                                  : '--'}
                              </div>
                            </div>
                            <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2">
                              <div className="text-[11.5px] text-[var(--ink-secondary)]">
                                磁盘写
                              </div>
                              <div className="mt-1 font-mono text-[13px] font-medium tabular-nums text-[var(--ink-primary)]">
                                {snapshot.diskWriteMBps !== undefined
                                  ? `${snapshot.diskWriteMBps} MB/s`
                                  : '--'}
                              </div>
                            </div>
                            {snapshot.gpuMemoryPercent !== undefined && (
                              <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2">
                                <div className="text-[11.5px] text-[var(--ink-secondary)]">
                                  GPU 显存
                                </div>
                                <div className="mt-1 font-mono text-[13px] font-medium tabular-nums text-[var(--ink-primary)]">
                                  {snapshot.gpuMemoryPercent}%
                                </div>
                              </div>
                            )}
                            {snapshot.gpuTempC !== undefined && (
                              <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2">
                                <div className="text-[11.5px] text-[var(--ink-secondary)]">
                                  GPU 温度
                                </div>
                                <div className="mt-1 font-mono text-[13px] font-medium tabular-nums text-[var(--ink-primary)]">
                                  {snapshot.gpuTempC}°C
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="mt-2.5 flex items-start justify-between gap-3 border-t border-[var(--border-hairline)] pt-2.5 text-[12px]">
                            <div className="min-w-0">
                              <div className="text-[var(--ink-secondary)]">系统负载</div>
                              <div className="mt-0.5 truncate font-mono tabular-nums text-[var(--ink-primary)]">
                                {snapshot.loadAverage
                                  ? snapshot.loadAverage.map((n) => n.toFixed(2)).join(' / ')
                                  : '--'}
                              </div>
                            </div>
                            <div className="min-w-0 text-right">
                              <div className="text-[var(--ink-secondary)]">运行时长</div>
                              <div className="mt-0.5 truncate font-mono tabular-nums text-[var(--ink-primary)]">
                                {snapshot.uptime ?? '--'}
                              </div>
                            </div>
                          </div>
                        </>
                      )}
                    </section>
                  )
                })}
              </div>
            )}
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
      />
    </aside>
  )
}
