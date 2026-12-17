import type {
  ApprovalDecisionInput,
  CreateFolderInput,
  CreateHostInput,
  CreateProjectInput,
  EditAction,
  GGTermBridgeAPI,
  SendMessageInput,
  TestHostConnectionInput,
  TestHostConnectionResult,
  UpdateThreadPatch
} from '@shared/ipc'
import { runSimulatedConnectionTest } from '@shared/connection-test-sim'
import { createSampleBootstrapPayload } from '@shared/sample-data'
import { getApprovalPolicyLabel } from '@shared/approval-policy'
import { discoverAvailableModels } from '@shared/model-discovery'
import {
  listDemoDirectory,
  openDemoLocalPathExternal,
  readDemoLocalFile,
  revealDemoLocalPath,
  writeDemoLocalFile
} from './demo-file-system'
import {
  listPickedDirectory,
  readPickedLocalFile,
  registerPickedDirectory,
  writePickedLocalFile,
  type BrowserDirectoryHandle
} from './browser-picked-directories'
import type {
  AppSettings,
  BootstrapPayload,
  ChatMessage,
  DiscoverModelsInput,
  HostFolder,
  HostRecord,
  ProjectRecord,
  StreamCoalescedChunk,
  SubAgentRun,
  ThemeMode,
  ThreadRecord
} from '@shared/types'

const DEFAULT_WEB_SETTINGS: AppSettings = {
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

function createWebFallbackBridge(): GGTermBridgeAPI {
  let state: BootstrapPayload = createSampleBootstrapPayload(DEFAULT_WEB_SETTINGS)
  let savedApiKey = ''
  const streamListeners = new Set<(chunk: StreamCoalescedChunk) => void>()
  const subAgentListeners = new Set<(run: SubAgentRun) => void>()

  const applyAutoArchive = () => {
    const days = state.settings.autoArchiveInactiveDays
    if (days <= 0) return
    const cutoff = Date.now() - days * 86_400_000
    let changed = false
    const threads = state.threads.map((thread) => {
      if (!thread.isArchived && !thread.isPinned && thread.updatedAt < cutoff) {
        changed = true
        return { ...thread, isArchived: true, isPinned: false }
      }
      return thread
    })
    if (changed) {
      state = { ...state, threads }
    }
  }

  return {
    bootstrap: async () => {
      applyAutoArchive()
      return structuredClone(state)
    },
    updateSettings: async (patch) => {
      const { apiKey, ...rest } = patch
      if (apiKey !== undefined) {
        savedApiKey = apiKey.trim()
      }
      const endpointChanged =
        rest.apiBaseURL !== undefined && rest.apiBaseURL !== state.settings.apiBaseURL
      state = {
        ...state,
        settings: {
          ...state.settings,
          ...rest,
          ...(endpointChanged && rest.discoveredModels === undefined
            ? { discoveredModels: [] }
            : {}),
          ...(apiKey !== undefined ? { apiKeyConfigured: savedApiKey.length > 0 } : {})
        }
      }
      applyAutoArchive()
      return { ...state.settings }
    },
    discoverModels: async (input: DiscoverModelsInput) =>
      discoverAvailableModels({
        apiBaseURL: input.apiBaseURL,
        apiKey: input.apiKey?.trim() || savedApiKey
      }),
    createProject: async (input: CreateProjectInput) => {
      const now = Date.now()
      const project: ProjectRecord = {
        id: `proj-${Math.random().toString(36).slice(2, 10)}`,
        name: input.name.trim(),
        localDirs: input.localDirs,
        hostIds: input.hostIds,
        hostAccountScope: input.hostAccountScope,
        isPinned: false,
        isSample: false,
        activeSubAgentCount: 0,
        createdAt: now,
        updatedAt: now
      }
      state = { ...state, projects: [project, ...state.projects] }
      return project
    },
    updateProject: async (projectId: string, patch: Partial<CreateProjectInput>) => {
      let target: ProjectRecord | null = null
      state = {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== projectId) return p
          target = { ...p, ...patch, updatedAt: Date.now() }
          return target
        })
      }
      return target
    },
    deleteProject: async (projectId: string) => {
      state = {
        ...state,
        projects: state.projects.filter((p) => p.id !== projectId),
        threads: state.threads.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t))
      }
      return { deleted: true }
    },
    toggleProjectPin: async (projectId: string) => {
      let target: ProjectRecord | null = null
      state = {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== projectId) return p
          target = { ...p, isPinned: !p.isPinned, updatedAt: Date.now() }
          return target
        })
      }
      return target
    },
    setProjectArchived: async (projectId: string, archived: boolean) => {
      let target: ProjectRecord | null = null
      const archivedThreadIds: string[] = []
      const now = Date.now()
      state = {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== projectId) return p
          target = {
            ...p,
            isArchived: archived,
            ...(archived ? { isPinned: false } : {}),
            updatedAt: now
          }
          return target
        }),
        threads: archived
          ? state.threads.map((t) => {
              if (t.projectId !== projectId) return t
              if (!t.isArchived) archivedThreadIds.push(t.id)
              return { ...t, isArchived: true, isPinned: false }
            })
          : state.threads
      }
      return { project: target, archivedThreadIds }
    },
    pickLocalDirectory: async () => {
      const picker = (
        window as unknown as {
          showDirectoryPicker?: (options?: {
            mode?: 'read' | 'readwrite'
          }) => Promise<BrowserDirectoryHandle>
        }
      ).showDirectoryPicker
      if (typeof picker === 'function') {
        try {
          const handle = await picker({ mode: 'readwrite' })
          return handle?.name ? await registerPickedDirectory(handle) : null
        } catch {
          return null
        }
      }
      return null
    },
    createHost: async (input: CreateHostInput) => {
      const now = Date.now()
      const host: HostRecord = {
        id: `host-${Math.random().toString(36).slice(2, 10)}`,
        alias: input.alias.trim(),
        hostname: input.hostname.trim(),
        port: input.port || 22,
        username: input.username.trim() || 'root',
        groupName: input.groupName.trim() || '未分组',
        folderId: input.folderId ?? null,
        authMethod: input.authMethod,
        accounts: input.accounts,
        addresses: input.addresses,
        jumpChains: input.jumpChains,
        isPinned: false,
        isSample: false,
        activeSubAgentCount: 0,
        lastUsedAt: now,
        createdAt: now,
        updatedAt: now
      }
      state = { ...state, hosts: [host, ...state.hosts] }
      return host
    },
    updateHost: async (hostId: string, patch: Partial<CreateHostInput>) => {
      let target: HostRecord | null = null
      const now = Date.now()
      state = {
        ...state,
        hosts: state.hosts.map((h) => {
          if (h.id !== hostId) return h
          target = {
            ...h,
            ...(patch.alias !== undefined ? { alias: patch.alias.trim() } : {}),
            ...(patch.hostname !== undefined ? { hostname: patch.hostname.trim() } : {}),
            ...(patch.port !== undefined ? { port: patch.port } : {}),
            ...(patch.username !== undefined ? { username: patch.username.trim() } : {}),
            ...(patch.groupName !== undefined ? { groupName: patch.groupName.trim() } : {}),
            ...(patch.folderId !== undefined ? { folderId: patch.folderId } : {}),
            ...(patch.authMethod !== undefined ? { authMethod: patch.authMethod } : {}),
            ...(patch.accounts !== undefined ? { accounts: patch.accounts } : {}),
            ...(patch.addresses !== undefined ? { addresses: patch.addresses } : {}),
            ...(patch.jumpChains !== undefined ? { jumpChains: patch.jumpChains } : {}),
            updatedAt: now
          }
          return target
        })
      }
      return target
    },
    deleteHost: async (hostId: string) => {
      state = { ...state, hosts: state.hosts.filter((h) => h.id !== hostId) }
      return { deleted: true }
    },
    toggleHostPin: async (hostId: string) => {
      let target: HostRecord | null = null
      state = {
        ...state,
        hosts: state.hosts.map((h) => {
          if (h.id !== hostId) return h
          target = { ...h, isPinned: !h.isPinned, updatedAt: Date.now() }
          return target
        })
      }
      return target
    },
    touchHost: async (hostId: string) => {
      let target: HostRecord | null = null
      const now = Date.now()
      state = {
        ...state,
        hosts: state.hosts.map((h) => {
          if (h.id !== hostId) return h
          target = { ...h, lastUsedAt: now, updatedAt: now }
          return target
        })
      }
      return target
    },
    moveHostFolder: async (hostId: string, folderId: string | null) => {
      let target: HostRecord | null = null
      state = {
        ...state,
        hosts: state.hosts.map((h) => {
          if (h.id !== hostId) return h
          target = { ...h, folderId, updatedAt: Date.now() }
          return target
        })
      }
      return target
    },
    testHostConnection: async (input: TestHostConnectionInput): Promise<TestHostConnectionResult> =>
      runSimulatedConnectionTest(input),
    createFolder: async (input: CreateFolderInput) => {
      const now = Date.now()
      const folder: HostFolder = {
        id: `folder-${Math.random().toString(36).slice(2, 10)}`,
        name: input.name.trim(),
        parentId: input.parentId,
        createdAt: now,
        updatedAt: now
      }
      state = { ...state, folders: [...state.folders, folder] }
      return folder
    },
    deleteFolder: async (folderId: string) => {
      const removed = new Set<string>([folderId])
      let added = true
      while (added) {
        added = false
        for (const f of state.folders) {
          if (f.parentId && removed.has(f.parentId) && !removed.has(f.id)) {
            removed.add(f.id)
            added = true
          }
        }
      }
      state = {
        ...state,
        folders: state.folders.filter((f) => !removed.has(f.id)),
        hosts: state.hosts.map((h) => (h.folderId && removed.has(h.folderId) ? { ...h, folderId: null } : h))
      }
      return { deleted: true }
    },
    createThread: async (options) => {
      const now = Date.now()
      const thread: ThreadRecord = {
        id: `thread-${Math.random().toString(36).slice(2, 10)}`,
        title: options.title?.trim() || '临时对话',
        projectId: options.projectId ?? null,
        localDirs: options.localDirs ?? [],
        hostIds: options.hostIds ?? [],
        isPinned: false,
        isSample: false,
        activeSubAgentCount: 0,
        createdAt: now,
        updatedAt: now
      }
      state = {
        ...state,
        threads: [thread, ...state.threads],
        messagesByThread: { ...state.messagesByThread, [thread.id]: [] }
      }
      return thread
    },
    updateThread: async (threadId: string, patch: UpdateThreadPatch) => {
      let target: ThreadRecord | null = null
      state = {
        ...state,
        threads: state.threads.map((t) => {
          if (t.id !== threadId) return t
          const shouldTouchTime = patch.title !== undefined || patch.projectId !== undefined
          target = {
            ...t,
            ...(patch.title !== undefined ? { title: patch.title.trim() || t.title } : {}),
            ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
            ...(patch.isPinned !== undefined ? { isPinned: patch.isPinned } : {}),
            ...(patch.isUnread !== undefined ? { isUnread: patch.isUnread } : {}),
            ...(patch.isArchived !== undefined ? { isArchived: patch.isArchived } : {}),
            updatedAt: shouldTouchTime ? Date.now() : t.updatedAt
          }
          return target
        })
      }
      return target
    },
    forkThread: async (threadId: string) => {
      const source = state.threads.find((t) => t.id === threadId)
      if (!source) return null
      const now = Date.now()
      const forkedThread: ThreadRecord = {
        ...source,
        id: `thread-${Math.random().toString(36).slice(2, 10)}`,
        title: `${source.title} (分支)`,
        isPinned: false,
        isUnread: false,
        isArchived: false,
        isSample: false,
        activeSubAgentCount: 0,
        createdAt: now,
        updatedAt: now
      }
      const sourceMsgs = state.messagesByThread[threadId] ?? []
      const forkedMsgs: ChatMessage[] = sourceMsgs.map((msg, idx) => ({
        ...msg,
        id: `msg-${Math.random().toString(36).slice(2, 10)}`,
        threadId: forkedThread.id,
        createdAt: now + idx + 1
      }))
      state = {
        ...state,
        threads: [forkedThread, ...state.threads],
        messagesByThread: { ...state.messagesByThread, [forkedThread.id]: forkedMsgs }
      }
      return { thread: forkedThread, messages: forkedMsgs }
    },
    deleteThread: async (threadId: string) => {
      const nextMsgs = { ...state.messagesByThread }
      delete nextMsgs[threadId]
      state = {
        ...state,
        threads: state.threads.filter((t) => t.id !== threadId),
        messagesByThread: nextMsgs
      }
      return { deleted: true }
    },
    sendMessage: async (input: SendMessageInput) => {
      const now = Date.now()
      const userMessage: ChatMessage = {
        id: `msg-${Math.random().toString(36).slice(2, 10)}`,
        threadId: input.threadId,
        role: 'user',
        createdAt: now,
        parts: [{ id: `p-${now}-u`, type: 'text', text: input.content }]
      }
      const hostNames = state.hosts
        .filter((h) => input.hostIds.includes(h.id))
        .map((h) => h.alias)
      const dirScope =
        input.localDirs.length > 0 ? `本地目录：${input.localDirs.join(', ')}` : '未挂载本地目录'
      const hostScope = hostNames.length > 0 ? `远程主机：${hostNames.join(', ')}` : '未绑定远程主机'
      const reply = state.settings.apiKeyConfigured
        ? `已收到请求（${dirScope}；${hostScope}；策略：${getApprovalPolicyLabel(input.approvalPolicy)}）。当前处于阶段 1 交互外壳，阶段 2 将接入真实 SSH / SFTP 与流式诊断。`
        : `已记录你的请求（${dirScope}；${hostScope}）。当前尚未配置模型 API Key，请点击左下角「设置」配置 OpenAI 兼容接口，或在阶段 2 接入真实 SSH 主机后执行本地部署与远程排查。`

      const partId = `p-${now}-a`
      const assistantMessage: ChatMessage = {
        id: `msg-${Math.random().toString(36).slice(2, 10)}`,
        threadId: input.threadId,
        role: 'assistant',
        createdAt: now + 1,
        parts: [{ id: partId, type: 'text', text: '' }],
        isStreaming: true
      }

      const prevList = state.messagesByThread[input.threadId] ?? []
      state = {
        ...state,
        messagesByThread: {
          ...state.messagesByThread,
          [input.threadId]: [...prevList, userMessage, { ...assistantMessage, parts: [{ id: partId, type: 'text', text: reply }], isStreaming: false }]
        }
      }

      // Emit coalesced chunks asynchronously to exercise structural sharing in the UI.
      const chunks = reply.match(/.{1,14}/g) ?? [reply]
      chunks.forEach((delta, idx) => {
        setTimeout(() => {
          for (const listener of streamListeners) {
            listener({
              threadId: input.threadId,
              messageId: assistantMessage.id,
              partId,
              kind: 'text-delta',
              delta
            })
          }
        }, 18 * (idx + 1))
      })

      return { userMessage, assistantMessage }
    },
    decideApproval: async (input: ApprovalDecisionInput) => {
      const status = input.decision === 'approve' ? 'executed' : 'rejected'
      const summary =
        status === 'executed'
          ? '服务重载已完成（示例流程），502 报错归零，worker 内存占用已回落至平稳区间。'
          : '已拒绝执行该变更命令，未对目标主机进行任何修改。'
      return { status, summary }
    },
    toggleSubAgentPause: async (runId: string) => {
      let updated: SubAgentRun | null = null
      state = {
        ...state,
        subAgents: state.subAgents.map((item) => {
          if (item.id !== runId) return item
          const nextStatus: SubAgentRun['status'] =
            item.status === 'paused' ? 'running' : item.status === 'running' ? 'paused' : item.status
          updated = { ...item, status: nextStatus, updatedAt: Date.now() }
          return updated
        })
      }
      if (updated) {
        for (const listener of subAgentListeners) listener(updated)
      }
      return updated
    },
    onStreamDelta: (listener) => {
      streamListeners.add(listener)
      return () => streamListeners.delete(listener)
    },
    onSubAgentUpdate: (listener) => {
      subAgentListeners.add(listener)
      return () => subAgentListeners.delete(listener)
    },
    windowMinimize: () => {},
    windowToggleMaximize: () => {},
    windowClose: () => {},
    windowToggleFullscreen: () => {},
    windowIsMaximized: async () => false,
    onWindowMaximizedChange: () => () => {},
    quitApp: () => {},
    editAction: (action: EditAction) => {
      const command = action === 'select-all' ? 'selectAll' : action
      if (typeof document !== 'undefined') document.execCommand(command)
    },
    listLocalDirectory: async (path, baseDir) =>
      (await listPickedDirectory(path, baseDir)) ?? listDemoDirectory(path, baseDir),
    readLocalFile: async (path, baseDir) =>
      (await readPickedLocalFile(path, baseDir)) ?? readDemoLocalFile(path, baseDir),
    writeLocalFile: async (path, content, baseDir) =>
      (await writePickedLocalFile(path, content, baseDir)) ??
      writeDemoLocalFile(path, content, baseDir),
    openLocalPathExternal: async () => openDemoLocalPathExternal(),
    revealLocalPath: async () => revealDemoLocalPath(),
    getPlatform: () => 'web',
    setNativeTheme: (_mode: ThemeMode) => {}
  }
}

let cachedBridge: GGTermBridgeAPI | null = null

export function getBridge(): GGTermBridgeAPI {
  if (typeof window !== 'undefined' && window.ggterm) {
    return window.ggterm
  }
  if (!cachedBridge) {
    cachedBridge = createWebFallbackBridge()
  }
  return cachedBridge
}
