import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { setLanguage, translate } from '@shared/i18n'
import type { GGTermBridgeAPI, WorkspaceChanges } from '@shared/ipc'
import { WorkspaceBatch } from '@shared/workspace-changes'
import type {
  AppSettings, BootstrapPayload, HostFolder, HostRecord, ModelPreset, ProjectRecord,
  SessionResourceAuthorization, ThreadRecord, ViewLoadState
} from '@shared/types'
import { useThreadEvents } from './useThreadEvents'

function initialSettings() {
  const base = structuredClone(DEFAULT_APP_SETTINGS)
  const initial = (window as Window & {
    __GGTERM_INITIAL_APPEARANCE__?: Partial<Pick<AppSettings, 'theme' | 'themePreset' | 'language'>>
  }).__GGTERM_INITIAL_APPEARANCE__
  if (initial?.theme === 'light' || initial?.theme === 'dark' || initial?.theme === 'system') {
    base.theme = initial.theme
  }
  if (initial?.themePreset) base.themePreset = initial.themePreset
  if (initial?.language) base.language = initial.language
  return base
}

function mergeThreads(current: ThreadRecord[], updated: ThreadRecord[]) {
  const replacements = new Map(updated.map(thread => [thread.id, thread]))
  const next = current.map(thread => {
    const value = replacements.get(thread.id)
    replacements.delete(thread.id)
    return value ?? thread
  })
  next.push(...replacements.values())
  return next.sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt)
}

function mergeHistory(
  current: BootstrapPayload['messagesByThread'],
  incoming: BootstrapPayload['messagesByThread'],
  partial = false
) {
  if (partial) {
    const next = { ...current }
    for (const [id, messages] of Object.entries(incoming)) {
      if (!current[id]?.some(message => message.isStreaming)) next[id] = messages
    }
    return next
  }
  const next = { ...incoming }
  for (const [id, messages] of Object.entries(current)) {
    if (messages.some(message => message.isStreaming)) next[id] = messages
  }
  return next
}

export function useWorkspaceData(
  bridge: GGTermBridgeAPI,
  viewedThreadId: string | null,
  replaceMetricSnapshots: (data: BootstrapPayload['metricsByHost']) => void
) {
  const events = useThreadEvents(bridge, viewedThreadId)
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [hosts, setHosts] = useState<HostRecord[]>([])
  const [folders, setFolders] = useState<HostFolder[]>([])
  const [settings, setSettings] = useState(initialSettings)
  const [selectedAssetHostId, setSelectedAssetHostId] = useState<string | null>(null)
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([])
  const [baseModels, setBaseModels] = useState<ModelPreset[]>([])
  const [resourceAuthorizations, setResourceAuthorizations] = useState<SessionResourceAuthorization[]>([])
  const [loadState, setLoadState] = useState<ViewLoadState>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(n => n + 1), [])

  const apply = useEffectEvent((data: BootstrapPayload | WorkspaceChanges, initial: boolean) => {
    if (data.projects) setProjects(data.projects)
    if (data.folders) setFolders(data.folders)
    if (data.hosts) {
      const hosts = data.hosts
      const available = new Set(hosts.map(host => host.id))
      setHosts(hosts)
      setSelectedAssetHostId(id => id && available.has(id) ? id : hosts[0]?.id ?? null)
      setSelectedHostIds(ids => ids.every(id => available.has(id)) ? ids : ids.filter(id => available.has(id)))
    }
    if (data.threads) events.setThreads(data.threads)
    if (data.resourceAuthorizations) setResourceAuthorizations(data.resourceAuthorizations)
    if ('threadPatch' in data && data.threadPatch?.threads.length) {
      const { threads, resourceAuthorizations: grants } = data.threadPatch
      events.setThreads(prev => mergeThreads(prev, threads))
      if (grants) {
        const ids = new Set(threads.map(thread => thread.id))
        setResourceAuthorizations(prev => [...prev.filter(entry => !ids.has(entry.threadId)), ...grants])
      }
    }
    if ('changedHistories' in data && data.changedHistories) {
      const histories = data.changedHistories
      events.setMessagesByThread(prev => mergeHistory(prev, histories, true))
    }
    if ('messagesByThread' in data) {
      events.setMessagesByThread(prev => initial ? data.messagesByThread : mergeHistory(prev, data.messagesByThread))
      events.setSubAgents(data.subAgents)
      events.setAuditLogs(data.auditLogs)
      if (initial) {
        events.setPendingByThread(data.pendingByThread ?? {})
        replaceMetricSnapshots(data.metricsByHost)
        setBaseModels(data.models)
        const settings = { ...DEFAULT_APP_SETTINGS, ...data.settings, scheduledTasks: data.settings.scheduledTasks ?? [] }
        setLanguage(settings.language)
        setSettings(settings)
        setLoadState('ready')
        return
      }
    }
    const { scheduledTasks, mcpClients } = 'settings' in data ? data.settings : data
    if (!scheduledTasks && !mcpClients) return
    setSettings(prev => {
      const tasks = scheduledTasks && JSON.stringify(prev.scheduledTasks) !== JSON.stringify(scheduledTasks)
      const mcp = mcpClients && JSON.stringify(prev.mcpClients) !== JSON.stringify(mcpClients)
      if (!tasks && !mcp) return prev
      return { ...prev, ...(tasks ? { scheduledTasks } : {}), ...(mcp ? { mcpClients } : {}) }
    })
  })

  useEffect(() => {
    let disposed = false
    let loading = false
    let full = false
    let timer: number | undefined
    const pending = new WorkspaceBatch()

    // Serialize snapshots. Changes received during a read form the next batch.
    const schedule = () => {
      if (disposed || loading || timer !== undefined || (!full && !pending.size)) return
      timer = window.setTimeout(() => {
        timer = undefined
        void read(false)
      }, 120)
    }
    async function read(initial: boolean) {
      if (disposed) return
      loading = true
      const scopes = pending.drain()
      const bootstrap = initial || full
      full = false
      try {
        const data = await (bootstrap ? bridge.bootstrap() : bridge.getWorkspaceChanges(scopes))
        if (!disposed) apply(data, initial)
      } catch (error) {
        if (!disposed && initial) {
          setLoadError(error instanceof Error ? error.message : translate("初始化工作区失败"))
          setLoadState('error')
        }
      } finally {
        loading = false
        schedule()
      }
    }

    setLoadError(null)
    setLoadState('loading')
    const unsubscribe = bridge.onDataChanged(scope => {
      if (scope === 'all' || scope === 'threads') full = true
      else pending.add(scope)
      schedule()
    })
    // Allow a synchronous unmount (including StrictMode replay) to cancel startup.
    queueMicrotask(() => void read(true))
    return () => {
      disposed = true
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [attempt, bridge])

  return {
    ...events, projects, setProjects, hosts, setHosts, folders, setFolders, settings, setSettings,
    selectedAssetHostId, setSelectedAssetHostId, selectedHostIds, setSelectedHostIds,
    baseModels, resourceAuthorizations, loadState, loadError, retry
  }
}

export function useSessionTempDir(
  bridge: Pick<GGTermBridgeAPI, 'getSessionTempDir'>,
  threadId: string | null
) {
  const [directory, setDirectory] = useState<{ threadId: string; path: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    setDirectory(null)
    if (!threadId) return
    void bridge.getSessionTempDir(threadId).then(path => {
      if (!cancelled && path) setDirectory({ threadId, path })
    }).catch(() => {
      // The session may have been removed while switching threads.
    })
    return () => { cancelled = true }
  }, [bridge, threadId])
  // Even the first render after switching sessions must exclude the old path.
  return directory?.threadId === threadId ? directory.path : null
}
