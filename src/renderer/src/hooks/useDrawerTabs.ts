import { translate } from '@shared/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DrawerTab, DrawerTabKind, PrimaryNavKey } from '@shared/types'
import {
  closeDrawerTabState,
  duplicateBrowserDrawerTab,
  moveDrawerTab,
  sanitizeTabFaviconUrl,
  type DrawerTabDropPosition
} from '../utils/drawer-tabs'

export interface PersistedBrowserTabEntry {
  sessionKey: string
  tab: DrawerTab
}

function getTabTitle(kind: DrawerTabKind): string {
  switch (kind) {
    case 'new-tab':
      return translate("新标签页")
    case 'browser':
      return translate("网页")
    case 'subagents':
      return translate("子代理")
    case 'terminal':
      return translate("终端")
    case 'files':
      return translate("资源目录")
    case 'audit':
      return translate("Agent 命令记录")
    case 'metrics':
      return translate("性能卡片")
    case 'port-forward':
      return translate("端口转发")
    case 'background-tasks':
      return translate("后台任务")
  }
}

interface DrawerTabState {
  tabs: DrawerTab[]
  activeTabId: string
  unseenTabIds?: string[]
}

interface OpenDrawerTabOptions {
  tabId?: string
  hostId?: string
  subAgentId?: string
  title?: string
  url?: string
  terminalMode?: 'local' | 'remote' | 'readonly'
  execSessionId?: string
  requestId?: string
  forceNew?: boolean
  background?: boolean
}

function createDefaultSessionDrawer(): DrawerTabState {
  return {
    tabs: [{ id: 'tab-initial', kind: 'new-tab', title: getTabTitle('new-tab') }],
    activeTabId: 'tab-initial',
    unseenTabIds: []
  }
}

function createDefaultAssetDrawer(): DrawerTabState {
  return {
    tabs: [{ id: 'asset-metrics', kind: 'metrics', title: getTabTitle('metrics') }],
    activeTabId: 'asset-metrics',
    unseenTabIds: []
  }
}

function pruneUnseenTabIds(unseenTabIds: string[] | undefined, nextTabs: DrawerTab[]): string[] {
  if (!unseenTabIds?.length) return []
  const validIds = new Set(nextTabs.map((tab) => tab.id))
  return unseenTabIds.filter((id) => validIds.has(id))
}

function appendUnseenTabId(unseenTabIds: string[] | undefined, tabId: string): string[] {
  if (!unseenTabIds?.length) return [tabId]
  return unseenTabIds.includes(tabId) ? unseenTabIds : [...unseenTabIds, tabId]
}

function createTabId(suffix?: string): string {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${
    suffix ? `-${suffix}` : ''
  }`
}

function findSessionDrawerTab(
  drawers: Readonly<Record<string, DrawerTabState>>,
  tabId: string,
  ownerSessionKey?: string
): { key: string; state: DrawerTabState; index: number } | null {
  if (ownerSessionKey) {
    const preferred = drawers[ownerSessionKey]
    if (preferred) {
      const preferredIndex = preferred.tabs.findIndex((tab) => tab.id === tabId)
      if (preferredIndex >= 0) {
        return { key: ownerSessionKey, state: preferred, index: preferredIndex }
      }
    }
  }
  for (const [key, state] of Object.entries(drawers)) {
    const index = state.tabs.findIndex((tab) => tab.id === tabId)
    if (index >= 0) return { key, state, index }
  }
  return null
}

function createBlankTab(): DrawerTab {
  return {
    id: createTabId(),
    kind: 'new-tab',
    title: getTabTitle('new-tab')
  }
}

function applyDrawerTabOpen(
  prev: DrawerTabState,
  kind: Exclude<DrawerTabKind, 'new-tab'>,
  options: OpenDrawerTabOptions | undefined,
  isVisibleNow: boolean
): DrawerTabState {
  const createId = () =>
    options?.tabId ??
    createTabId(`${kind}${options?.hostId ? `-${options.hostId}` : ''}`)
  const existing =
    kind === 'terminal'
      ? prev.tabs.find((tab) => tab.kind === 'terminal')
      : kind === 'browser'
        ? !options?.forceNew && options?.url
          ? prev.tabs.find((tab) => tab.kind === 'browser' && tab.url === options.url)
          : undefined
        : prev.tabs.find((tab) => tab.kind === kind)

  if (existing) {
    const updatedTabs =
      options?.hostId ||
      options?.subAgentId ||
      options?.title ||
      options?.url ||
      options?.terminalMode ||
      options?.execSessionId ||
      options?.requestId
        ? prev.tabs.map((tab) =>
            tab.id === existing.id
              ? {
                  ...tab,
                  ...(options.title ? { title: options.title } : {}),
                  ...(options.hostId ? { hostId: options.hostId } : {}),
                  ...(kind === 'terminal' && options.terminalMode === 'local'
                    ? { hostId: undefined, execSessionId: undefined }
                    : {}),
                  ...(kind === 'terminal' && options.terminalMode === 'readonly'
                    ? { hostId: undefined }
                    : {}),
                  ...(options.terminalMode ? { terminalMode: options.terminalMode } : {}),
                  ...(options.execSessionId
                    ? { execSessionId: options.execSessionId }
                    : {}),
                  ...(options.requestId ? { requestId: options.requestId } : {}),
                  ...(options.subAgentId ? { subAgentId: options.subAgentId } : {}),
                  ...(options.url
                    ? {
                        url: options.url,
                        ...(options.url !== tab.url ? { faviconUrl: undefined } : {})
                      }
                    : {})
                }
              : tab
          )
        : prev.tabs
    return {
      tabs: updatedTabs,
      activeTabId: existing.id,
      unseenTabIds: isVisibleNow ? [] : prev.unseenTabIds
    }
  }

  const activeIsNewTab = prev.tabs.find((tab) => tab.id === prev.activeTabId)?.kind === 'new-tab'
  if (activeIsNewTab && !options?.background) {
    const nextId = createId()
    return {
      activeTabId: nextId,
      tabs: prev.tabs.map((tab) =>
        tab.id === prev.activeTabId
          ? {
              ...tab,
              id: nextId,
              kind,
              title: options?.title ?? getTabTitle(kind),
              hostId: options?.hostId,
              subAgentId: options?.subAgentId,
              url: options?.url,
              ...(options?.terminalMode ? { terminalMode: options.terminalMode } : {}),
              ...(options?.execSessionId ? { execSessionId: options.execSessionId } : {}),
              ...(options?.requestId ? { requestId: options.requestId } : {})
            }
          : tab
      ),
      unseenTabIds: isVisibleNow ? [] : appendUnseenTabId(prev.unseenTabIds, nextId)
    }
  }

  const newTab: DrawerTab = {
    id: createId(),
    kind,
    title: options?.title ?? getTabTitle(kind),
    hostId: options?.hostId,
    subAgentId: options?.subAgentId,
    url: options?.url,
    ...(options?.terminalMode ? { terminalMode: options.terminalMode } : {}),
    ...(options?.execSessionId ? { execSessionId: options.execSessionId } : {}),
    ...(options?.requestId ? { requestId: options.requestId } : {})
  }
  return {
    tabs: [...prev.tabs, newTab],
    activeTabId: options?.background ? prev.activeTabId : newTab.id,
    unseenTabIds: isVisibleNow ? [] : appendUnseenTabId(prev.unseenTabIds, newTab.id)
  }
}

interface UseDrawerTabsOptions {
  activeNav: PrimaryNavKey
  sessionKey: string
}

export function useDrawerTabs({ activeNav, sessionKey }: UseDrawerTabsOptions) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerFullscreen, setDrawerFullscreen] = useState(false)
  const [sessionDrawerByKey, setSessionDrawerByKey] = useState<Record<string, DrawerTabState>>({})
  const [assetDrawer, setAssetDrawer] = useState<DrawerTabState>(() =>
    createDefaultAssetDrawer()
  )

  const drawerOpenRef = useRef(drawerOpen)
  drawerOpenRef.current = drawerOpen
  const activeNavRef = useRef(activeNav)
  activeNavRef.current = activeNav
  const sessionKeyRef = useRef(sessionKey)
  sessionKeyRef.current = sessionKey

  const currentSessionDrawer = sessionDrawerByKey[sessionKey] ?? createDefaultSessionDrawer()

  useEffect(() => {
    if (!drawerOpen) return
    if (activeNav === 'hosts') {
      setAssetDrawer((prev) =>
        prev.unseenTabIds?.length ? { ...prev, unseenTabIds: [] } : prev
      )
      return
    }
    if (activeNav === 'chat') {
      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[sessionKey]
        if (!current?.unseenTabIds?.length) return prevMap
        return {
          ...prevMap,
          [sessionKey]: { ...current, unseenTabIds: [] }
        }
      })
    }
  }, [activeNav, drawerOpen, sessionKey])

  const updateSessionDrawer = useCallback(
    (updater: (prev: DrawerTabState) => DrawerTabState) => {
      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[sessionKey] ?? createDefaultSessionDrawer()
        return { ...prevMap, [sessionKey]: updater(current) }
      })
    },
    [sessionKey]
  )

  const updateActiveDrawer = useCallback(
    (updater: (prev: DrawerTabState) => DrawerTabState) => {
      if (activeNav === 'hosts') {
        setAssetDrawer(updater)
      } else {
        updateSessionDrawer(updater)
      }
    },
    [activeNav, updateSessionDrawer]
  )

  const openTabInStack = useCallback(
    (
      stack: 'session' | 'asset',
      kind: Exclude<DrawerTabKind, 'new-tab'>,
      options?: OpenDrawerTabOptions,
      behavior?: { revealDrawer?: boolean }
    ) => {
      const willReveal = behavior?.revealDrawer !== false
      if (willReveal) {
        setDrawerOpen(true)
      }
      const isVisibleNow =
        willReveal ||
        (drawerOpenRef.current &&
          (stack === 'asset' ? activeNavRef.current === 'hosts' : activeNavRef.current === 'chat'))

      if (stack === 'asset') {
        setAssetDrawer((prev) => applyDrawerTabOpen(prev, kind, options, isVisibleNow))
      } else {
        updateSessionDrawer((prev) => applyDrawerTabOpen(prev, kind, options, isVisibleNow))
      }
    },
    [updateSessionDrawer]
  )

  const openDrawerTab = useCallback(
    (
      kind: Exclude<DrawerTabKind, 'new-tab'>,
      options?: {
        hostId?: string
        subAgentId?: string
        title?: string
        url?: string
        terminalMode?: 'local' | 'remote' | 'readonly'
        execSessionId?: string
        requestId?: string
        forceNew?: boolean
        background?: boolean
      }
    ) => {
      const stack = activeNav === 'hosts' ? 'asset' : 'session'
      openTabInStack(stack, kind, options)
    },
    [activeNav, openTabInStack]
  )

  const openAgentBrowserTab = useCallback(
    (
      targetSessionKey: string,
      options: { tabId: string; url: string; title?: string },
      behavior?: { reveal?: boolean }
    ): string => {
      const nextId = options.tabId
      if (behavior?.reveal && targetSessionKey === sessionKey) {
        openTabInStack('session', 'browser', {
          tabId: nextId,
          url: options.url,
          title: options.title,
          forceNew: true,
          background: false
        })
        return nextId
      }
      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[targetSessionKey] ?? createDefaultSessionDrawer()
        const isVisibleNow =
          drawerOpenRef.current &&
          activeNavRef.current === 'chat' &&
          targetSessionKey === sessionKeyRef.current
        return {
          ...prevMap,
          [targetSessionKey]: applyDrawerTabOpen(
            current,
            'browser',
            {
              tabId: nextId,
              url: options.url,
              title: options.title,
              forceNew: true,
              background: true
            },
            isVisibleNow
          )
        }
      })
      return nextId
    },
    [openTabInStack, sessionKey]
  )

  const revealSessionTab = useCallback(
    (tabId: string, targetSessionKey: string) => {
      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[targetSessionKey]
        if (!current || !current.tabs.some((tab) => tab.id === tabId)) return prevMap
        return {
          ...prevMap,
          [targetSessionKey]: {
            ...current,
            activeTabId: tabId,
            unseenTabIds:
              targetSessionKey === sessionKeyRef.current && activeNavRef.current === 'chat'
                ? []
                : current.unseenTabIds
          }
        }
      })
      if (targetSessionKey === sessionKeyRef.current && activeNavRef.current === 'chat') {
        setDrawerOpen(true)
      }
    },
    []
  )

  const selectTab = useCallback(
    (tabId: string) => {
      updateActiveDrawer((prev) => ({ ...prev, activeTabId: tabId }))
    },
    [updateActiveDrawer]
  )

  const addNewTab = useCallback(() => {
    const newTab = createBlankTab()
    const isVisibleNow =
      drawerOpenRef.current &&
      (activeNav === 'hosts' || activeNavRef.current === 'chat')
    updateActiveDrawer((prev) => ({
      tabs: [...prev.tabs, newTab],
      activeTabId: newTab.id,
      unseenTabIds: isVisibleNow ? [] : appendUnseenTabId(prev.unseenTabIds, newTab.id)
    }))
  }, [activeNav, updateActiveDrawer])

  const closeTab = useCallback(
    (tabId: string) => {
      const currentDrawer = activeNav === 'hosts' ? assetDrawer : currentSessionDrawer
      const homeTab = createBlankTab()
      const currentResult = closeDrawerTabState(
        currentDrawer.tabs,
        currentDrawer.activeTabId,
        currentDrawer.unseenTabIds,
        tabId,
        homeTab
      )
      if (!currentResult) return

      updateActiveDrawer((prev) => {
        const result = closeDrawerTabState(
          prev.tabs,
          prev.activeTabId,
          prev.unseenTabIds,
          tabId,
          homeTab
        )
        if (!result) return prev
        return {
          tabs: result.tabs,
          activeTabId: result.activeTabId,
          unseenTabIds: result.unseenTabIds
        }
      })
      if (currentResult.closeDrawer) {
        setDrawerOpen(false)
      }
    },
    [activeNav, assetDrawer, currentSessionDrawer, setDrawerOpen, updateActiveDrawer]
  )

  const closeOtherTabs = useCallback(
    (tabId: string) => {
      updateActiveDrawer((prev) => {
        const target = prev.tabs.find((t) => t.id === tabId)
        if (!target || prev.tabs.length <= 1) return prev
        const next = [target]
        return {
          tabs: next,
          activeTabId: target.id,
          unseenTabIds: pruneUnseenTabIds(prev.unseenTabIds, next)
        }
      })
    },
    [updateActiveDrawer]
  )

  const closeTabsToRight = useCallback(
    (tabId: string) => {
      updateActiveDrawer((prev) => {
        const idx = prev.tabs.findIndex((t) => t.id === tabId)
        if (idx < 0 || idx >= prev.tabs.length - 1) return prev
        const next = prev.tabs.slice(0, idx + 1)
        const activeStillExists = next.some((t) => t.id === prev.activeTabId)
        return {
          tabs: next,
          activeTabId: activeStillExists ? prev.activeTabId : tabId,
          unseenTabIds: pruneUnseenTabIds(prev.unseenTabIds, next)
        }
      })
    },
    [updateActiveDrawer]
  )

  const closeAllTabs = useCallback(() => {
    const blankTab = createBlankTab()
    updateActiveDrawer(() => ({
      tabs: [blankTab],
      activeTabId: blankTab.id,
      unseenTabIds: []
    }))
    setDrawerOpen(true)
  }, [setDrawerOpen, updateActiveDrawer])

  const reorderTab = useCallback(
    (
      draggedTabId: string,
      targetTabId: string,
      position: DrawerTabDropPosition
    ) => {
      updateActiveDrawer((prev) => {
        const tabs = moveDrawerTab(prev.tabs, draggedTabId, targetTabId, position)
        if (!tabs) return prev
        return { ...prev, tabs }
      })
    },
    [updateActiveDrawer]
  )

  const duplicateTab = useCallback(
    (tabId: string) => {
      updateActiveDrawer((prev) => {
        const duplicated = duplicateBrowserDrawerTab(
          prev.tabs,
          tabId,
          createTabId('browser')
        )
        if (!duplicated) return prev
        return {
          tabs: duplicated.tabs,
          activeTabId: duplicated.duplicated.id,
          unseenTabIds: pruneUnseenTabIds(prev.unseenTabIds, duplicated.tabs)
        }
      })
    },
    [updateActiveDrawer]
  )

  const updateTabUrl = useCallback(
    (tabId: string, url: string, title: string, ownerSessionKey?: string) => {
      setSessionDrawerByKey((prevMap) => {
        const location = findSessionDrawerTab(prevMap, tabId, ownerSessionKey)
        if (!location) return prevMap
        const existing = location.state.tabs[location.index]!
        if (existing.url === url && existing.title === title) return prevMap
        const tabs = [...location.state.tabs]
        tabs[location.index] = { ...existing, url, title }
        return {
          ...prevMap,
          [location.key]: { ...location.state, tabs }
        }
      })
    },
    []
  )

  const updateTabFavicon = useCallback(
    (tabId: string, faviconUrl?: string, ownerSessionKey?: string) => {
      const normalized = sanitizeTabFaviconUrl(faviconUrl)
      setSessionDrawerByKey((prevMap) => {
        const location = findSessionDrawerTab(prevMap, tabId, ownerSessionKey)
        if (!location) return prevMap
        const existing = location.state.tabs[location.index]!
        if (existing.faviconUrl === normalized) return prevMap
        const nextTab = { ...existing }
        if (normalized) nextTab.faviconUrl = normalized
        else delete nextTab.faviconUrl
        const tabs = [...location.state.tabs]
        tabs[location.index] = nextTab
        return {
          ...prevMap,
          [location.key]: { ...location.state, tabs }
        }
      })
    },
    []
  )

  const updateTabTitle = useCallback(
    (tabId: string, title: string) => {
      const nextTitle = title.trim()
      if (!nextTitle) return
      updateActiveDrawer((prev) => {
        const index = prev.tabs.findIndex((tab) => tab.id === tabId)
        if (index < 0) return prev
        const existing = prev.tabs[index]!
        if (existing.title === nextTitle) return prev
        const tabs = [...prev.tabs]
        tabs[index] = { ...existing, title: nextTitle }
        return { ...prev, tabs }
      })
    },
    [updateActiveDrawer]
  )

  const migrateSessionDrawer = useCallback((fromKey: string, toKey: string) => {
    if (!fromKey || !toKey || fromKey === toKey) return
    setSessionDrawerByKey((prevMap) => {
      const source = prevMap[fromKey]
      if (!source || prevMap[toKey]) return prevMap
      const next = { ...prevMap }
      next[toKey] = source
      delete next[fromKey]
      return next
    })
  }, [])

  const resetSessionDrawer = useCallback((key = sessionKey) => {
    setSessionDrawerByKey((prevMap) => {
      if (!(key in prevMap)) return prevMap
      const next = { ...prevMap }
      delete next[key]
      return next
    })
  }, [sessionKey])

  const allBrowserTabs = useMemo<PersistedBrowserTabEntry[]>(() => {
    const entries: PersistedBrowserTabEntry[] = []
    const seen = new Set<string>()
    for (const [key, drawerState] of Object.entries(sessionDrawerByKey)) {
      for (const tab of drawerState.tabs) {
        if (tab.kind === 'browser' && !seen.has(tab.id)) {
          seen.add(tab.id)
          entries.push({ sessionKey: key, tab })
        }
      }
    }
    return entries
  }, [sessionDrawerByKey])

  const isHostsView = activeNav === 'hosts'
  const hasUnseenTab =
    !drawerOpen &&
    (isHostsView
      ? (assetDrawer.unseenTabIds?.length ?? 0) > 0
      : (currentSessionDrawer.unseenTabIds?.length ?? 0) > 0)

  return {
    drawerOpen,
    setDrawerOpen,
    drawerFullscreen,
    setDrawerFullscreen,
    tabs: isHostsView ? assetDrawer.tabs : currentSessionDrawer.tabs,
    activeTabId: isHostsView ? assetDrawer.activeTabId : currentSessionDrawer.activeTabId,
    hasUnseenTab,
    allBrowserTabs,
    openTabInStack,
    openDrawerTab,
    openAgentBrowserTab,
    revealSessionTab,
    selectTab,
    addNewTab,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    reorderTab,
    duplicateTab,
    updateTabUrl,
    updateTabFavicon,
    updateTabTitle,
    migrateSessionDrawer,
    resetSessionDrawer
  }
}
