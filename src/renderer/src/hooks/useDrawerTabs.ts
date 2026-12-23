import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DrawerTab, DrawerTabKind, PrimaryNavKey } from '@shared/types'
import {
  duplicateBrowserDrawerTab,
  moveDrawerTab,
  sanitizeTabFaviconUrl,
  type DrawerTabDropPosition
} from '../utils/drawer-tabs'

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
  metrics: '性能卡片',
  'port-forward': '端口转发'
}

interface DrawerTabState {
  tabs: DrawerTab[]
  activeTabId: string
  unseenTabIds?: string[]
}

const DEFAULT_SESSION_DRAWER: DrawerTabState = {
  tabs: [{ id: 'tab-initial', kind: 'new-tab', title: '新标签页' }],
  activeTabId: 'tab-initial',
  unseenTabIds: []
}

const DEFAULT_ASSET_DRAWER: DrawerTabState = {
  tabs: [{ id: 'asset-metrics', kind: 'metrics', title: '性能卡片' }],
  activeTabId: 'asset-metrics',
  unseenTabIds: []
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
}

export function useDrawerTabs({ activeNav, sessionKey }: UseDrawerTabsOptions) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerFullscreen, setDrawerFullscreen] = useState(false)
  const [sessionDrawerByKey, setSessionDrawerByKey] = useState<Record<string, DrawerTabState>>({})
  const [assetDrawer, setAssetDrawer] = useState<DrawerTabState>(DEFAULT_ASSET_DRAWER)

  const drawerOpenRef = useRef(drawerOpen)
  drawerOpenRef.current = drawerOpen
  const activeNavRef = useRef(activeNav)
  activeNavRef.current = activeNav
  const sessionKeyRef = useRef(sessionKey)
  sessionKeyRef.current = sessionKey

  const currentSessionDrawer = sessionDrawerByKey[sessionKey] ?? DEFAULT_SESSION_DRAWER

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
        const current = prevMap[sessionKey] ?? DEFAULT_SESSION_DRAWER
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
      options?: {
        tabId?: string
        hostId?: string
        subAgentId?: string
        title?: string
        url?: string
        forceNew?: boolean
        background?: boolean
      },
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
                        ...(options.url
                          ? {
                              url: options.url,
                              ...(options.url !== t.url ? { faviconUrl: undefined } : {})
                            }
                          : {})
                      }
                    : t
                )
              : prev.tabs
          return {
            tabs: updatedTabs,
            activeTabId: existing.id,
            unseenTabIds: isVisibleNow ? [] : prev.unseenTabIds
          }
        }

        const activeIsNewTab = prev.tabs.find((t) => t.id === prev.activeTabId)?.kind === 'new-tab'
        if (activeIsNewTab) {
          const nextId =
            options?.tabId ??
            `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${kind}${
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
            ),
            unseenTabIds: isVisibleNow ? [] : appendUnseenTabId(prev.unseenTabIds, nextId)
          }
        }

        const newTab: DrawerTab = {
          id:
            options?.tabId ??
            `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${kind}${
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
          activeTabId: options?.background ? prev.activeTabId : newTab.id,
          unseenTabIds: isVisibleNow ? [] : appendUnseenTabId(prev.unseenTabIds, newTab.id)
        }
      }

      if (stack === 'asset') {
        setAssetDrawer(applyTabOpen)
      } else {
        updateSessionDrawer(applyTabOpen)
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
      options: { url: string; title?: string },
      behavior?: { reveal?: boolean }
    ): string => {
      const nextId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-browser`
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
        const current = prevMap[targetSessionKey] ?? DEFAULT_SESSION_DRAWER
        const isVisibleNow =
          drawerOpenRef.current &&
          activeNavRef.current === 'chat' &&
          targetSessionKey === sessionKeyRef.current
        const nextUnseenTabIds = isVisibleNow
          ? []
          : appendUnseenTabId(current.unseenTabIds, nextId)
        const activeTab = current.tabs.find((tab) => tab.id === current.activeTabId)
        if (activeTab?.kind === 'new-tab') {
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
              ),
              unseenTabIds: nextUnseenTabIds
            }
          }
        }
        const newTab: DrawerTab = {
          id: nextId,
          kind: 'browser',
          title: options.title ?? TAB_TITLES.browser,
          url: options.url
        }
        return {
          ...prevMap,
          [targetSessionKey]: {
            tabs: [...current.tabs, newTab],
            activeTabId: current.activeTabId,
            unseenTabIds: nextUnseenTabIds
          }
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
    const newTab: DrawerTab = {
      id: `tab-${Date.now()}`,
      kind: 'new-tab',
      title: '新标签页'
    }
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
      const currentTabs = activeNav === 'hosts' ? assetDrawer.tabs : currentSessionDrawer.tabs
      if (!currentTabs.some((t) => t.id === tabId)) return

      if (currentTabs.length <= 1) {
        const blankTab = createBlankTab()
        updateActiveDrawer(() => ({
          tabs: [blankTab],
          activeTabId: blankTab.id,
          unseenTabIds: []
        }))
        setDrawerOpen(false)
        return
      }

      updateActiveDrawer((prev) => {
        const idx = prev.tabs.findIndex((t) => t.id === tabId)
        if (idx < 0) return prev
        const next = prev.tabs.filter((t) => t.id !== tabId)
        const nextActive =
          prev.activeTabId === tabId
            ? (next[Math.max(0, idx - 1)] ?? next[0])?.id ?? prev.activeTabId
            : prev.activeTabId
        return {
          tabs: next,
          activeTabId: nextActive,
          unseenTabIds: pruneUnseenTabIds(prev.unseenTabIds, next)
        }
      })
    },
    [activeNav, assetDrawer.tabs, currentSessionDrawer.tabs, updateActiveDrawer]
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
    setDrawerOpen(false)
  }, [updateActiveDrawer])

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
        const newId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-browser`
        const duplicated = duplicateBrowserDrawerTab(prev.tabs, tabId, newId)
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

  const updateTabFavicon = useCallback(
    (tabId: string, faviconUrl?: string, ownerSessionKey?: string) => {
      const normalized = sanitizeTabFaviconUrl(faviconUrl)
      setSessionDrawerByKey((prevMap) => {
        const targetKey =
          ownerSessionKey && prevMap[ownerSessionKey]?.tabs.some((tab) => tab.id === tabId)
            ? ownerSessionKey
            : Object.keys(prevMap).find((key) =>
                prevMap[key]?.tabs.some((tab) => tab.id === tabId)
              )
        if (!targetKey) return prevMap
        const state = prevMap[targetKey]!
        const existing = state.tabs.find((tab) => tab.id === tabId)
        if (!existing || existing.faviconUrl === normalized) return prevMap
        return {
          ...prevMap,
          [targetKey]: {
            ...state,
            tabs: state.tabs.map((tab) => {
              if (tab.id !== tabId) return tab
              if (normalized) return { ...tab, faviconUrl: normalized }
              const { faviconUrl: _removed, ...rest } = tab
              return rest
            })
          }
        }
      })
    },
    []
  )

  const bindRemoteShellTab = useCallback(
    (fromTabId: string, hostId: string, title: string) => {
      updateActiveDrawer((prev) => {
        const existing = prev.tabs.find(
          (tab) =>
            tab.id !== fromTabId &&
            tab.kind === 'remote-shell' &&
            tab.hostId === hostId
        )
        if (existing) {
          const nextTabs = prev.tabs.filter((tab) => tab.id !== fromTabId)
          const resolvedTabs = nextTabs.length > 0 ? nextTabs : prev.tabs
          return {
            tabs: resolvedTabs,
            activeTabId: existing.id,
            unseenTabIds: pruneUnseenTabIds(prev.unseenTabIds, resolvedTabs)
          }
        }
        return {
          ...prev,
          tabs: prev.tabs.map((tab) =>
            tab.id === fromTabId ? { ...tab, hostId, title } : tab
          ),
          activeTabId: activeNav === 'hosts' ? prev.activeTabId : fromTabId
        }
      })
    },
    [activeNav, updateActiveDrawer]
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
    bindRemoteShellTab,
    migrateSessionDrawer,
    resetSessionDrawer
  }
}
