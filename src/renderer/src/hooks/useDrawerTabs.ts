import { useCallback, useMemo, useState } from 'react'
import type { DrawerTab, DrawerTabKind, PrimaryNavKey } from '@shared/types'

export interface PersistedBrowserTabEntry {
  sessionKey: string
  tab: DrawerTab
}

const TAB_TITLES: Record<DrawerTabKind, string> = {
  'new-tab': '新标签页',
  browser: '网页',
  'remote-shell': '远程 Shell',
  'local-shell': '本地 Shell',
  files: '资源目录',
  audit: 'Agent 命令记录',
  subagents: '子 Agent',
  metrics: '性能卡片'
}

interface DrawerTabState {
  tabs: DrawerTab[]
  activeTabId: string
}

const DEFAULT_SESSION_DRAWER: DrawerTabState = {
  tabs: [{ id: 'tab-initial', kind: 'new-tab', title: '新标签页' }],
  activeTabId: 'tab-initial'
}

export function getShellPaneKey(
  contextMode: 'session' | 'asset',
  tab: Pick<DrawerTab, 'id' | 'kind'>
): string {
  return `${contextMode}:${tab.id}:${tab.kind}`
}

function createBlankTab(): DrawerTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: 'new-tab',
    title: '新标签页'
  }
}

interface UseDrawerTabsOptions {
  activeNav: PrimaryNavKey
  sessionKey: string
  onBeforeOpenDrawer?: () => void
}

export function useDrawerTabs({
  activeNav,
  sessionKey,
  onBeforeOpenDrawer
}: UseDrawerTabsOptions) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerFullscreen, setDrawerFullscreen] = useState(false)
  const [sessionDrawerByKey, setSessionDrawerByKey] = useState<Record<string, DrawerTabState>>({})
  const [assetDrawerTabs, setAssetDrawerTabs] = useState<DrawerTab[]>([
    { id: 'asset-metrics', kind: 'metrics', title: '性能卡片' }
  ])
  const [activeAssetTabId, setActiveAssetTabId] = useState('asset-metrics')

  const currentSessionDrawer = sessionDrawerByKey[sessionKey] ?? DEFAULT_SESSION_DRAWER

  const updateSessionDrawer = useCallback(
    (updater: (prev: DrawerTabState) => DrawerTabState) => {
      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[sessionKey] ?? DEFAULT_SESSION_DRAWER
        return { ...prevMap, [sessionKey]: updater(current) }
      })
    },
    [sessionKey]
  )

  const openTabInStack = useCallback(
    (
      stack: 'session' | 'asset',
      kind: Exclude<DrawerTabKind, 'new-tab'>,
      options?: {
        hostId?: string
        subAgentId?: string
        title?: string
        url?: string
        forceNew?: boolean
        background?: boolean
      },
      behavior?: { revealDrawer?: boolean }
    ) => {
      if (behavior?.revealDrawer !== false) {
        onBeforeOpenDrawer?.()
        setDrawerOpen(true)
      }

      const applyTabOpen = (prev: DrawerTabState): DrawerTabState => {
        const existing =
          kind === 'remote-shell'
            ? options?.hostId
              ? prev.tabs.find((t) => t.kind === 'remote-shell' && t.hostId === options.hostId)
              : prev.tabs.find((t) => t.kind === 'remote-shell' && !t.hostId)
            : kind === 'browser'
              ? !options?.forceNew && options?.url
                ? prev.tabs.find((t) => t.kind === 'browser' && t.url === options.url)
                : undefined
              : prev.tabs.find((t) => t.kind === kind)

        if (existing) {
          const updatedTabs =
            options?.hostId || options?.subAgentId || options?.title || options?.url
              ? prev.tabs.map((t) =>
                  t.id === existing.id
                    ? {
                        ...t,
                        ...(options.title ? { title: options.title } : {}),
                        ...(options.hostId ? { hostId: options.hostId } : {}),
                        ...(options.subAgentId ? { subAgentId: options.subAgentId } : {}),
                        ...(options.url ? { url: options.url } : {})
                      }
                    : t
                )
              : prev.tabs
          return { tabs: updatedTabs, activeTabId: existing.id }
        }

        const activeIsNewTab = prev.tabs.find((t) => t.id === prev.activeTabId)?.kind === 'new-tab'
        if (activeIsNewTab) {
          const nextId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${kind}${
            options?.hostId ? `-${options.hostId}` : ''
          }`
          return {
            activeTabId: nextId,
            tabs: prev.tabs.map((t) =>
              t.id === prev.activeTabId
                ? {
                    ...t,
                    id: nextId,
                    kind,
                    title: options?.title ?? TAB_TITLES[kind],
                    hostId: options?.hostId,
                    subAgentId: options?.subAgentId,
                    url: options?.url
                  }
                : t
            )
          }
        }

        const newTab: DrawerTab = {
          id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${kind}${
            options?.hostId ? `-${options.hostId}` : ''
          }`,
          kind,
          title: options?.title ?? TAB_TITLES[kind],
          hostId: options?.hostId,
          subAgentId: options?.subAgentId,
          url: options?.url
        }
        return {
          tabs: [...prev.tabs, newTab],
          activeTabId: options?.background ? prev.activeTabId : newTab.id
        }
      }

      if (stack === 'asset') {
        setAssetDrawerTabs((prevTabs) => {
          const res = applyTabOpen({ tabs: prevTabs, activeTabId: activeAssetTabId })
          setActiveAssetTabId(res.activeTabId)
          return res.tabs
        })
      } else {
        updateSessionDrawer(applyTabOpen)
      }
    },
    [activeAssetTabId, onBeforeOpenDrawer, updateSessionDrawer]
  )

  const openDrawerTab = useCallback(
    (
      kind: Exclude<DrawerTabKind, 'new-tab'>,
      options?: {
        hostId?: string
        subAgentId?: string
        title?: string
        url?: string
        forceNew?: boolean
        background?: boolean
      }
    ) => {
      const stack = activeNav === 'hosts' ? 'asset' : 'session'
      const resolvedOptions =
        stack === 'asset' && kind === 'subagents' && !options?.title
          ? { ...options, title: 'Agent 会话' }
          : options
      openTabInStack(stack, kind, resolvedOptions)
    },
    [activeNav, openTabInStack]
  )

  const openAgentBrowserTab = useCallback(
    (
      targetSessionKey: string,
      options: { url: string; title?: string },
      behavior?: { reveal?: boolean }
    ) => {
      if (behavior?.reveal && targetSessionKey === sessionKey) {
        openTabInStack('session', 'browser', {
          url: options.url,
          title: options.title,
          forceNew: true,
          background: true
        })
        return
      }
      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[targetSessionKey] ?? DEFAULT_SESSION_DRAWER
        const activeTab = current.tabs.find((tab) => tab.id === current.activeTabId)
        if (activeTab?.kind === 'new-tab') {
          const nextId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-browser`
          return {
            ...prevMap,
            [targetSessionKey]: {
              activeTabId: nextId,
              tabs: current.tabs.map((tab) =>
                tab.id === current.activeTabId
                  ? {
                      ...tab,
                      id: nextId,
                      kind: 'browser',
                      title: options.title ?? TAB_TITLES.browser,
                      url: options.url
                    }
                  : tab
              )
            }
          }
        }
        const newTab: DrawerTab = {
          id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-browser`,
          kind: 'browser',
          title: options.title ?? TAB_TITLES.browser,
          url: options.url
        }
        return {
          ...prevMap,
          [targetSessionKey]: {
            tabs: [...current.tabs, newTab],
            activeTabId: current.activeTabId
          }
        }
      })
    },
    [openTabInStack, sessionKey]
  )

  const selectTab = useCallback(
    (tabId: string) => {
      if (activeNav === 'hosts') {
        setActiveAssetTabId(tabId)
      } else {
        updateSessionDrawer((prev) => ({ ...prev, activeTabId: tabId }))
      }
    },
    [activeNav, updateSessionDrawer]
  )

  const addNewTab = useCallback(() => {
    const newTab: DrawerTab = {
      id: `tab-${Date.now()}`,
      kind: 'new-tab',
      title: '新标签页'
    }
    if (activeNav === 'hosts') {
      setAssetDrawerTabs((prev) => [...prev, newTab])
      setActiveAssetTabId(newTab.id)
    } else {
      updateSessionDrawer((prev) => ({
        tabs: [...prev.tabs, newTab],
        activeTabId: newTab.id
      }))
    }
  }, [activeNav, updateSessionDrawer])

  const closeTab = useCallback(
    (tabId: string) => {
      const currentTabs = activeNav === 'hosts' ? assetDrawerTabs : currentSessionDrawer.tabs
      const targetTabsIndex = currentTabs.findIndex((t) => t.id === tabId)
      if (targetTabsIndex < 0) return

      if (currentTabs.length <= 1) {
        const blankTab = createBlankTab()
        if (activeNav === 'hosts') {
          setAssetDrawerTabs([blankTab])
          setActiveAssetTabId(blankTab.id)
        } else {
          updateSessionDrawer(() => ({ tabs: [blankTab], activeTabId: blankTab.id }))
        }
        setDrawerOpen(false)
        return
      }

      if (activeNav === 'hosts') {
        setAssetDrawerTabs((prev) => {
          const idx = prev.findIndex((t) => t.id === tabId)
          const next = prev.filter((t) => t.id !== tabId)
          if (activeAssetTabId === tabId) {
            const fallback = next[Math.max(0, idx - 1)] ?? next[0]
            if (fallback) setActiveAssetTabId(fallback.id)
          }
          return next
        })
        return
      }
      updateSessionDrawer((prev) => {
        const idx = prev.tabs.findIndex((t) => t.id === tabId)
        const next = prev.tabs.filter((t) => t.id !== tabId)
        const nextActive =
          prev.activeTabId === tabId
            ? (next[Math.max(0, idx - 1)] ?? next[0])?.id ?? prev.activeTabId
            : prev.activeTabId
        return { tabs: next, activeTabId: nextActive }
      })
    },
    [
      activeNav,
      activeAssetTabId,
      assetDrawerTabs,
      currentSessionDrawer.activeTabId,
      currentSessionDrawer.tabs,
      updateSessionDrawer
    ]
  )

  const closeOtherTabs = useCallback(
    (tabId: string) => {
      if (activeNav === 'hosts') {
        const target = assetDrawerTabs.find((t) => t.id === tabId)
        if (!target || assetDrawerTabs.length <= 1) return
        setAssetDrawerTabs([target])
        setActiveAssetTabId(target.id)
        return
      }

      updateSessionDrawer((prev) => {
        const target = prev.tabs.find((t) => t.id === tabId)
        if (!target || prev.tabs.length <= 1) return prev
        return { tabs: [target], activeTabId: target.id }
      })
    },
    [activeNav, assetDrawerTabs, updateSessionDrawer]
  )

  const closeTabsToRight = useCallback(
    (tabId: string) => {
      if (activeNav === 'hosts') {
        const idx = assetDrawerTabs.findIndex((t) => t.id === tabId)
        if (idx < 0 || idx >= assetDrawerTabs.length - 1) return
        const next = assetDrawerTabs.slice(0, idx + 1)
        setAssetDrawerTabs(next)
        if (!next.some((t) => t.id === activeAssetTabId)) {
          setActiveAssetTabId(tabId)
        }
        return
      }

      updateSessionDrawer((prev) => {
        const idx = prev.tabs.findIndex((t) => t.id === tabId)
        if (idx < 0 || idx >= prev.tabs.length - 1) return prev
        const next = prev.tabs.slice(0, idx + 1)
        const activeStillExists = next.some((t) => t.id === prev.activeTabId)
        return {
          tabs: next,
          activeTabId: activeStillExists ? prev.activeTabId : tabId
        }
      })
    },
    [activeNav, activeAssetTabId, assetDrawerTabs, updateSessionDrawer]
  )

  const closeAllTabs = useCallback(() => {
    const blankTab = createBlankTab()
    if (activeNav === 'hosts') {
      setAssetDrawerTabs([blankTab])
      setActiveAssetTabId(blankTab.id)
    } else {
      updateSessionDrawer(() => ({ tabs: [blankTab], activeTabId: blankTab.id }))
    }
    setDrawerOpen(false)
  }, [activeNav, updateSessionDrawer])

  const updateTabUrl = useCallback(
    (tabId: string, url: string, title: string, ownerSessionKey?: string) => {
      setSessionDrawerByKey((prevMap) => {
        const targetKey =
          ownerSessionKey && prevMap[ownerSessionKey]?.tabs.some((t) => t.id === tabId)
            ? ownerSessionKey
            : Object.keys(prevMap).find((key) =>
                prevMap[key]?.tabs.some((t) => t.id === tabId)
              )
        if (!targetKey) {
          const current = prevMap[sessionKey] ?? DEFAULT_SESSION_DRAWER
          if (!current.tabs.some((t) => t.id === tabId)) return prevMap
          return {
            ...prevMap,
            [sessionKey]: {
              ...current,
              tabs: current.tabs.map((t) => (t.id === tabId ? { ...t, url, title } : t))
            }
          }
        }
        const state = prevMap[targetKey]!
        const existing = state.tabs.find((t) => t.id === tabId)
        if (existing && existing.url === url && existing.title === title) return prevMap
        return {
          ...prevMap,
          [targetKey]: {
            ...state,
            tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, url, title } : t))
          }
        }
      })
    },
    [sessionKey]
  )

  const bindRemoteShellTab = useCallback(
    (fromTabId: string, hostId: string, title: string) => {
      if (activeNav === 'hosts') {
        setAssetDrawerTabs((prevTabs) => {
          const existing = prevTabs.find(
            (tab) =>
              tab.id !== fromTabId &&
              tab.kind === 'remote-shell' &&
              tab.hostId === hostId
          )
          if (existing) {
            setActiveAssetTabId(existing.id)
            return prevTabs.filter((tab) => tab.id !== fromTabId)
          }
          return prevTabs.map((tab) =>
            tab.id === fromTabId ? { ...tab, hostId, title } : tab
          )
        })
        return
      }

      setSessionDrawerByKey((prevMap) => {
        const current = prevMap[sessionKey] ?? DEFAULT_SESSION_DRAWER
        const existing = current.tabs.find(
          (tab) =>
            tab.id !== fromTabId &&
            tab.kind === 'remote-shell' &&
            tab.hostId === hostId
        )
        if (existing) {
          const nextTabs = current.tabs.filter((tab) => tab.id !== fromTabId)
          return {
            ...prevMap,
            [sessionKey]: {
              tabs: nextTabs.length > 0 ? nextTabs : current.tabs,
              activeTabId: existing.id
            }
          }
        }
        return {
          ...prevMap,
          [sessionKey]: {
            ...current,
            tabs: current.tabs.map((tab) =>
              tab.id === fromTabId ? { ...tab, hostId, title } : tab
            ),
            activeTabId: fromTabId
          }
        }
      })
    },
    [activeNav, sessionKey]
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

  return {
    drawerOpen,
    setDrawerOpen,
    drawerFullscreen,
    setDrawerFullscreen,
    tabs: isHostsView ? assetDrawerTabs : currentSessionDrawer.tabs,
    activeTabId: isHostsView ? activeAssetTabId : currentSessionDrawer.activeTabId,
    allBrowserTabs,
    openTabInStack,
    openDrawerTab,
    openAgentBrowserTab,
    selectTab,
    addNewTab,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    updateTabUrl,
    bindRemoteShellTab,
    migrateSessionDrawer,
    resetSessionDrawer
  }
}
