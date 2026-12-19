import type {
  ApprovalDecisionInput,
  BrowserOpenRequestEvent,
  BrowserRegisterViewInput,
  ContextUsageProfile,
  CreateFolderInput,
  CreateHostInput,
  CreateProjectInput,
  DataChangedScope,
  EditAndResendMessageInput,
  EditAction,
  GGTermBridgeAPI,
  LocalOpenRequestEvent,
  ReadRemoteFileInput,
  RunAgentInput,
  SendMessageInput,
  ShellLocalStartInput,
  ShellResizeInput,
  ShellRemoteStartInput,
  ShellSessionInput,
  ShellWriteInput,
  TestHostConnectionInput,
  TestHostConnectionResult,
  UpdateThreadPatch
} from '@shared/ipc'
import { formatFallbackUrlTitle, parseStandaloneUrl } from '@shared/composer-directives'
import { runSimulatedConnectionTest } from '@shared/connection-test-sim'
import { createEmptyBootstrapPayload } from '@shared/bootstrap'
import { discoverAvailableModels } from '@shared/model-discovery'
import { DEFAULT_CONTEXT_WINDOW, resolveModelContextWindow } from '@shared/context-window'
import { normalizeReasoningEffort, resolveReasoningEffortForModel } from '@shared/reasoning-effort'
import {
  mergeResourceScopes,
  removeExclusiveResources,
  resourceScopesEqual
} from '@shared/resource-scope'
import {
  listPickedDirectory,
  readPickedLocalFile,
  registerPickedDirectory,
  writePickedLocalFile,
  type BrowserDirectoryHandle
} from './browser-picked-directories'
import type {
  AppSettings,
  AuditLogEntry,
  BootstrapPayload,
  ChatMessage,
  DiscoverModelsInput,
  HostFolder,
  HostRecord,
  McpServerConfig,
  MessagePart,
  ProjectRecord,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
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
  contextWindow: DEFAULT_CONTEXT_WINDOW,
  contextWindowSource: 'default',
  reasoningEffort: 'default',
  apiBaseURL: 'https://api.deepseek.com/v1',
  apiKeyConfigured: false,
  discoveredModels: [],
  sendShortcut: 'enter',
  spellCheck: true,
  showContextUsage: true,
  autoArchiveInactiveDays: 0,
  mcpClients: [],
  mcpGateway: {
    enabled: false,
    host: '127.0.0.1',
    port: 3927,
    authToken: ''
  },
  skills: [],
  skillDirectories: []
}

function createWebFallbackBridge(): GGTermBridgeAPI {
  let state: BootstrapPayload = createEmptyBootstrapPayload(DEFAULT_WEB_SETTINGS)
  let savedApiKey = ''
  const streamListeners = new Set<(chunk: StreamCoalescedChunk) => void>()
  const streamPartListeners = new Set<(event: StreamPartUpdate) => void>()
  const streamDoneListeners = new Set<(event: StreamDoneEvent) => void>()
  const auditLogListeners = new Set<(entry: AuditLogEntry) => void>()
  const subAgentListeners = new Set<(run: SubAgentRun) => void>()

  const emitPartUpdate = (event: StreamPartUpdate) => {
    for (const listener of streamPartListeners) listener(event)
  }
  const emitStreamDone = (event: StreamDoneEvent) => {
    for (const listener of streamDoneListeners) listener(event)
  }
  const emitAuditLogUpdate = (entry: AuditLogEntry) => {
    for (const listener of auditLogListeners) listener(entry)
  }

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

  const scopeOf = (record: ProjectRecord | ThreadRecord) => ({
    localDirs: record.localDirs,
    localFiles: record.localFiles,
    hostIds: record.hostIds,
    hostAccountScope: record.hostAccountScope
  })

  const applyThreadPatch = (thread: ThreadRecord, patch: UpdateThreadPatch): ThreadRecord => {
    const shouldTouchTime = patch.title !== undefined || patch.projectId !== undefined
    return {
      ...thread,
      ...(patch.title !== undefined ? { title: patch.title.trim() || thread.title } : {}),
      ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
      ...(patch.localDirs !== undefined ? { localDirs: patch.localDirs } : {}),
      ...(patch.localFiles !== undefined ? { localFiles: patch.localFiles } : {}),
      ...(patch.hostIds !== undefined ? { hostIds: patch.hostIds } : {}),
      ...(patch.hostAccountScope !== undefined
        ? {
            hostAccountScope:
              patch.hostAccountScope && Object.keys(patch.hostAccountScope).length > 0
                ? patch.hostAccountScope
                : undefined
          }
        : {}),
      ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
      ...(patch.reasoningEffort !== undefined
        ? { reasoningEffort: normalizeReasoningEffort(patch.reasoningEffort) }
        : {}),
      ...(patch.isPinned !== undefined ? { isPinned: patch.isPinned } : {}),
      ...(patch.isUnread !== undefined ? { isUnread: patch.isUnread } : {}),
      ...(patch.isArchived !== undefined ? { isArchived: patch.isArchived } : {}),
      updatedAt: shouldTouchTime ? Date.now() : thread.updatedAt
    }
  }

  const moveThreadsToProjectInternal = (
    threadIds: readonly string[],
    targetProjectId: string | null,
    overrides?: ReadonlyMap<string, ThreadRecord>
  ): { threads: ThreadRecord[]; projects: ProjectRecord[] } | null => {
    const ids = new Set(threadIds)
    if (
      targetProjectId &&
      !state.projects.some((project) => project.id === targetProjectId)
    ) {
      return null
    }
    const selected = state.threads.filter((thread) => ids.has(thread.id))
    const moving = selected.filter((thread) => thread.projectId !== targetProjectId)
    if (moving.length === 0) return { threads: selected, projects: [] }

    const movingIds = new Set(moving.map((thread) => thread.id))
    const remainingThreads = state.threads.filter((thread) => !movingIds.has(thread.id))
    const changedProjects = new Map<string, ProjectRecord>()
    const now = Date.now()

    for (const sourceId of new Set(
      moving
        .map((thread) => thread.projectId)
        .filter((projectId): projectId is string => Boolean(projectId))
    )) {
      const source = state.projects.find((project) => project.id === sourceId)
      if (!source) continue
      const nextScope = removeExclusiveResources(
        scopeOf(source),
        moving
          .filter((thread) => thread.projectId === sourceId)
          .map((thread) => scopeOf(thread)),
        remainingThreads
          .filter((thread) => thread.projectId === sourceId)
          .map((thread) => scopeOf(thread))
      )
      if (!resourceScopesEqual(scopeOf(source), nextScope)) {
        changedProjects.set(source.id, {
          ...source,
          ...nextScope,
          hostAccountScope: nextScope.hostAccountScope,
          updatedAt: now
        })
      }
    }
    if (targetProjectId) {
      const target = state.projects.find((project) => project.id === targetProjectId)
      if (!target) return null
      const nextScope = mergeResourceScopes(
        scopeOf(target),
        moving.map((thread) => scopeOf(overrides?.get(thread.id) ?? thread))
      )
      if (!resourceScopesEqual(scopeOf(target), nextScope)) {
        changedProjects.set(target.id, {
          ...target,
          ...nextScope,
          hostAccountScope: nextScope.hostAccountScope,
          updatedAt: now
        })
      }
    }

    state = {
      ...state,
      projects: state.projects.map(
        (project) => changedProjects.get(project.id) ?? project
      ),
      threads: state.threads.map((thread) => {
        if (!movingIds.has(thread.id)) return thread
        return (
          overrides?.get(thread.id) ?? {
            ...thread,
            projectId: targetProjectId,
            updatedAt: now
          }
        )
      })
    }
    return {
      threads: state.threads.filter((thread) => ids.has(thread.id)),
      projects: Array.from(changedProjects.values())
    }
  }

  return {
    bootstrap: async () => {
      applyAutoArchive()
      return structuredClone(state)
    },
    onAppMenuAction: () => () => {},
    getContextUsageProfile: async (): Promise<ContextUsageProfile> => ({
      systemPromptTokens: 0,
      toolDefinitionTokens: 0,
      historySummaryTokens: 0,
      compactedMessageIds: []
    }),
    updateSettings: async (patch) => {
      const { apiKey, ...rest } = patch
      if (apiKey !== undefined) {
        savedApiKey = apiKey.trim()
      }
      const endpointChanged =
        rest.apiBaseURL !== undefined && rest.apiBaseURL !== state.settings.apiBaseURL
      const nextSettings: AppSettings = {
        ...state.settings,
        ...rest,
        ...(endpointChanged && rest.discoveredModels === undefined
          ? { discoveredModels: [] }
          : {}),
        ...(apiKey !== undefined ? { apiKeyConfigured: savedApiKey.length > 0 } : {})
      }
      const selectedModel = nextSettings.discoveredModels.find(
        (model) => model.id === nextSettings.selectedModelId
      )
      const resolvedContext = resolveModelContextWindow(selectedModel)
      nextSettings.contextWindow = resolvedContext.contextWindow
      nextSettings.contextWindowSource = resolvedContext.contextWindowSource
      state = {
        ...state,
        settings: nextSettings
      }
      applyAutoArchive()
      return { ...state.settings }
    },
    discoverModels: async (input: DiscoverModelsInput) =>
      discoverAvailableModels({
        apiBaseURL: input.apiBaseURL,
        apiKey: input.apiKey?.trim() || savedApiKey
      }),
    scanSkills: async () => ({
      ok: true,
      skills: [],
      roots: []
    }),
    createSkill: async () => ({
      ok: false,
      error: '浏览器预览模式无法写入本地技能目录，请使用桌面端'
    }),
    updateSkill: async () => ({
      ok: false,
      error: '浏览器预览模式无法写入本地技能目录，请使用桌面端'
    }),
    readSkill: async () => ({
      ok: false,
      error: '浏览器预览模式无法读取本地技能文件，请使用桌面端'
    }),
    testMcpServer: async (_config: McpServerConfig) => ({
      ok: false,
      error: '浏览器预览模式无法连接外部 MCP 服务，请使用桌面端'
    }),
    getMcpGatewayStatus: async () => ({
      running: false,
      host: '127.0.0.1',
      port: 3927
    }),
    createProject: async (input: CreateProjectInput) => {
      const now = Date.now()
      const project: ProjectRecord = {
        id: `proj-${Math.random().toString(36).slice(2, 10)}`,
        name: input.name.trim(),
        localDirs: input.localDirs,
        localFiles: input.localFiles ?? [],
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
      if (!state.projects.some((project) => project.id === projectId)) {
        return { deleted: false, reason: 'not-found' }
      }
      if (state.threads.some((thread) => thread.projectId === projectId)) {
        return { deleted: false, reason: 'not-empty' }
      }
      state = {
        ...state,
        projects: state.projects.filter((p) => p.id !== projectId)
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
    pickLocalFiles: async () => [],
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
      const requestedModelId = options.modelId?.trim() || state.settings.selectedModelId
      const selectedModel = state.settings.discoveredModels.find(
        (model) => model.id === requestedModelId || model.modelId === requestedModelId
      )
      const storedModelId = selectedModel?.id ?? requestedModelId
      const reasoningEffort = resolveReasoningEffortForModel(
        selectedModel,
        options.reasoningEffort ?? state.settings.reasoningEffort
      )
      const thread: ThreadRecord = {
        id: `thread-${Math.random().toString(36).slice(2, 10)}`,
        title: options.title?.trim() || '临时对话',
        projectId: options.projectId ?? null,
        localDirs: options.localDirs ?? [],
        localFiles: options.localFiles ?? [],
        hostIds: options.hostIds ?? [],
        ...(options.hostAccountScope ? { hostAccountScope: options.hostAccountScope } : {}),
        modelId: storedModelId,
        reasoningEffort,
        isPinned: false,
        isSample: false,
        activeSubAgentCount: 0,
        createdAt: now,
        updatedAt: now
      }
      const project = thread.projectId
        ? state.projects.find((item) => item.id === thread.projectId)
        : null
      const projects = project
        ? (() => {
            const nextScope = mergeResourceScopes(scopeOf(project), [scopeOf(thread)])
            if (resourceScopesEqual(scopeOf(project), nextScope)) return state.projects
            return state.projects.map((item) =>
              item.id === project.id
                ? {
                    ...item,
                    ...nextScope,
                    hostAccountScope: nextScope.hostAccountScope,
                    updatedAt: now
                  }
                : item
            )
          })()
        : state.projects
      state = {
        ...state,
        projects,
        threads: [thread, ...state.threads],
        messagesByThread: { ...state.messagesByThread, [thread.id]: [] }
      }
      return thread
    },
    updateThread: async (threadId: string, patch: UpdateThreadPatch) => {
      const existing = state.threads.find((thread) => thread.id === threadId)
      if (!existing) return null
      if (patch.projectId !== undefined && patch.projectId !== existing.projectId) {
        if (
          patch.projectId &&
          !state.projects.some((project) => project.id === patch.projectId)
        ) {
          return null
        }
        const nextThread = applyThreadPatch(existing, patch)
        const result = moveThreadsToProjectInternal(
          [threadId],
          patch.projectId ?? null,
          new Map([[threadId, nextThread]])
        )
        return result?.threads.find((thread) => thread.id === threadId) ?? null
      }
      let target: ThreadRecord | null = null
      state = {
        ...state,
        threads: state.threads.map((t) => {
          if (t.id !== threadId) return t
          target = applyThreadPatch(t, patch)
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
    moveThreadsToProject: async (input) => {
      return moveThreadsToProjectInternal(input.threadIds, input.projectId)
    },
    sendMessage: async (input: SendMessageInput) => {
      const now = Date.now()
      const userMessage: ChatMessage = {
        id: `msg-${Math.random().toString(36).slice(2, 10)}`,
        threadId: input.threadId,
        role: 'user',
        createdAt: now,
        parts: [
          { id: `p-${now}-u`, type: 'text', text: input.content },
          ...(input.images ?? [])
            .filter((image) => image.data.trim().length > 0 && image.mediaType.startsWith('image/'))
            .slice(0, 6)
            .map((image, index) => ({
              id: `p-${now}-image-${index}`,
              type: 'image' as const,
              data: image.data,
              mediaType: image.mediaType,
              ...(image.name ? { name: image.name } : {})
            }))
        ]
      }
      const partId = `p-${now}-a`
      const hasModelConfig = Boolean(savedApiKey.trim() && state.settings.apiBaseURL.trim())
      const placeholder: ChatMessage = {
        id: `msg-${Math.random().toString(36).slice(2, 10)}`,
        threadId: input.threadId,
        role: 'assistant',
        createdAt: now + 1,
        parts: [],
        isStreaming: hasModelConfig
      }

      const prevList = state.messagesByThread[input.threadId] ?? []
      if (!hasModelConfig) {
        const assistantMessage: ChatMessage = {
          ...placeholder,
          isStreaming: false,
          completedAt: now + 1,
          parts: [
            {
              id: partId,
              type: 'text',
              text: '当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。'
            }
          ]
        }
        state = {
          ...state,
          messagesByThread: {
            ...state.messagesByThread,
            [input.threadId]: [...prevList, userMessage, assistantMessage]
          }
        }
        return { userMessage, assistantMessage, shouldRun: false }
      }

      const reply =
        '当前为浏览器预览模式，未连接 Electron 主进程，无法运行 ToolLoopAgent 或执行 SSH 工具。请使用桌面端启动应用后发送消息。'
      state = {
        ...state,
        messagesByThread: {
          ...state.messagesByThread,
          [input.threadId]: [...prevList, userMessage, placeholder]
        }
      }

      const chunks = reply.match(/.{1,12}/g) ?? [reply]
      chunks.forEach((delta, idx) => {
        setTimeout(() => {
          for (const listener of streamListeners) {
            listener({
              threadId: input.threadId,
              messageId: placeholder.id,
              partId,
              kind: 'text-delta',
              delta
            })
          }
          if (idx === chunks.length - 1) {
            const finalMessage: ChatMessage = {
              ...placeholder,
              isStreaming: false,
              parts: [{ id: partId, type: 'text', text: reply }]
            }
            state = {
              ...state,
              messagesByThread: {
                ...state.messagesByThread,
                [input.threadId]: (state.messagesByThread[input.threadId] ?? []).map((msg) =>
                  msg.id === placeholder.id ? finalMessage : msg
                )
              }
            }
            emitStreamDone({ threadId: input.threadId, messageId: placeholder.id })
          }
        }, 18 * (idx + 1))
      })

      return { userMessage, assistantMessage: placeholder, shouldRun: false }
    },
    editAndResendMessage: async (input: EditAndResendMessageInput) => {
      const source = state.threads.find((thread) => thread.id === input.threadId)
      if (!source) throw new Error('会话不存在')

      const sourceMessages = state.messagesByThread[input.threadId] ?? []
      const targetIndex = sourceMessages.findIndex((message) => message.id === input.messageId)
      if (targetIndex === -1 || sourceMessages[targetIndex]?.role !== 'user') {
        throw new Error('只能编辑用户消息')
      }
      const lastUserIndex = sourceMessages.reduce(
        (latest, message, index) => (message.role === 'user' ? index : latest),
        -1
      )
      if (targetIndex !== lastUserIndex) {
        throw new Error('仅支持编辑最近一条用户消息')
      }

      const imageInputs = (input.images ?? []).filter(
        (image) => image.data.trim().length > 0 && image.mediaType.startsWith('image/')
      )
      if (!input.content.trim() && imageInputs.length === 0) {
        throw new Error('消息内容不能为空')
      }

      const now = Date.now()
      const updatedThread: ThreadRecord = {
        ...source,
        updatedAt: now
      }
      const retainedMessages = sourceMessages.slice(0, targetIndex)
      const latestRetainedTimestamp = retainedMessages.reduce(
        (latest, message) => Math.max(latest, message.createdAt),
        0
      )
      const baseTime = Math.max(now, latestRetainedTimestamp + 1)
      const userMessage: ChatMessage = {
        id: `msg-${Math.random().toString(36).slice(2, 10)}`,
        threadId: source.id,
        role: 'user',
        createdAt: baseTime,
        parts: [
          { id: `p-${now}-edit-u`, type: 'text', text: input.content },
          ...imageInputs.slice(0, 6).map((image, index) => ({
            id: `p-${now}-edit-image-${index}`,
            type: 'image' as const,
            data: image.data,
            mediaType: image.mediaType,
            ...(image.name ? { name: image.name } : {})
          }))
        ]
      }
      const partId = `p-${now}-edit-a`
      const hasModelConfig = Boolean(savedApiKey.trim() && state.settings.apiBaseURL.trim())
      const assistantMessage: ChatMessage = hasModelConfig
        ? {
            id: `msg-${Math.random().toString(36).slice(2, 10)}`,
            threadId: source.id,
            role: 'assistant',
            createdAt: baseTime + 1,
            parts: [],
            isStreaming: true
          }
        : {
            id: `msg-${Math.random().toString(36).slice(2, 10)}`,
            threadId: source.id,
            role: 'assistant',
            createdAt: baseTime + 1,
            completedAt: baseTime + 1,
            parts: [
              {
                id: partId,
                type: 'text',
                text: '当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。'
              }
            ],
            isStreaming: false
          }
      const messages = [...retainedMessages, userMessage, assistantMessage]
      state = {
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === source.id ? updatedThread : thread
        ),
        messagesByThread: { ...state.messagesByThread, [source.id]: messages }
      }

      if (hasModelConfig) {
        const reply =
          '当前为浏览器预览模式，未连接 Electron 主进程，无法运行 ToolLoopAgent 或执行 SSH 工具。请使用桌面端启动应用后发送消息。'
        const chunks = reply.match(/.{1,12}/g) ?? [reply]
        chunks.forEach((delta, idx) => {
          setTimeout(() => {
            for (const listener of streamListeners) {
              listener({
                threadId: source.id,
                messageId: assistantMessage.id,
                partId,
                kind: 'text-delta',
                delta
              })
            }
            if (idx === chunks.length - 1) {
              const finalMessage: ChatMessage = {
                ...assistantMessage,
                isStreaming: false,
                completedAt: Date.now(),
                parts: [{ id: partId, type: 'text', text: reply }]
              }
              state = {
                ...state,
                messagesByThread: {
                  ...state.messagesByThread,
                  [source.id]: (
                    state.messagesByThread[source.id] ?? []
                  ).map((message) =>
                    message.id === assistantMessage.id ? finalMessage : message
                  )
                }
              }
              emitStreamDone({ threadId: source.id, messageId: assistantMessage.id })
            }
          }, 18 * (idx + 1))
        })
      }

      return {
        thread: updatedThread,
        messages,
        userMessage,
        assistantMessage,
        shouldRun: false
      }
    },
    runAgent: async (_input: RunAgentInput) => {
      return {
        started: false,
        error: '当前处于浏览器预览模式，真实 Agent 运行时仅在 Electron 桌面端可用'
      }
    },
    stopAgent: async () => ({
      ok: false,
      error: '当前处于浏览器预览模式，无法停止 Agent'
    }),
    decideApproval: async (input: ApprovalDecisionInput) => {
      const decisionStatus = input.decision === 'approve' ? 'approved' : 'rejected'
      const status = input.decision === 'approve' ? 'executed' : 'rejected'
      const summary =
        status === 'executed'
          ? '浏览器预览模式下已记录批准（未执行真实 SSH）'
          : '已拒绝执行该变更命令'
      const list = state.messagesByThread[input.threadId] ?? []
      let updatedPart: MessagePart | null = null
      const nextMessage = list.find((msg) => msg.id === input.messageId)
      const targetPart = nextMessage?.parts.find(
        (part) => part.type === 'approval-request' && part.toolCallId === input.toolCallId
      )
      if (targetPart && targetPart.type === 'approval-request') {
        updatedPart = { ...targetPart, status, resultSummary: summary }
      }
      if (updatedPart) {
        state = {
          ...state,
          messagesByThread: {
            ...state.messagesByThread,
            [input.threadId]: list.map((msg) =>
              msg.id !== input.messageId
                ? msg
                : {
                    ...msg,
                    parts: msg.parts.map((part) =>
                      part.id === updatedPart!.id ? updatedPart! : part
                    )
                  }
            )
          }
        }
        emitPartUpdate({
          threadId: input.threadId,
          messageId: input.messageId,
          part: updatedPart
        })
      }

      const existingAudit = state.auditLogs.find(
        (entry) =>
          entry.toolCallId === input.toolCallId ||
          (entry.threadId === input.threadId && entry.status === 'pending')
      )
      if (existingAudit) {
        const updatedAudit: AuditLogEntry = {
          ...existingAudit,
          timestamp: new Date().toTimeString().slice(0, 5),
          status: status === 'executed' ? 'completed' : 'rejected',
          outputPreview: summary
        }
        state = {
          ...state,
          auditLogs: state.auditLogs.map((entry) =>
            entry.id === existingAudit.id ? updatedAudit : entry
          )
        }
        emitAuditLogUpdate(updatedAudit)
      }

      return {
        accepted: Boolean(updatedPart),
        status: decisionStatus,
        summary
      }
    },
    updateApprovalPolicy: async () => ({ ok: true }),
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
    sendSubAgentMessage: async ({ runId, message }) => {
      const trimmed = message.trim()
      if (!trimmed) return { ok: false, error: '消息不能为空' }
      const target = state.subAgents.find((item) => item.id === runId)
      if (!target) return { ok: false, error: '子代理不存在或已结束' }
      const updated: SubAgentRun = {
        ...target,
        messages: [
          ...(target.messages ?? []),
          {
            id: `smsg-user-${Date.now()}`,
            from: 'user',
            kind: 'instruction',
            content: trimmed,
            createdAt: Date.now()
          }
        ],
        updatedAt: Date.now()
      }
      state = {
        ...state,
        subAgents: state.subAgents.map((item) => (item.id === runId ? updated : item))
      }
      for (const listener of subAgentListeners) listener(updated)
      return { ok: true, run: updated }
    },
    predictComposer: async () => ({ ok: false }),
    onStreamDelta: (listener) => {
      streamListeners.add(listener)
      return () => streamListeners.delete(listener)
    },
    onStreamPartUpdate: (listener) => {
      streamPartListeners.add(listener)
      return () => streamPartListeners.delete(listener)
    },
    onStreamDone: (listener) => {
      streamDoneListeners.add(listener)
      return () => streamDoneListeners.delete(listener)
    },
    onAuditLogUpdate: (listener) => {
      auditLogListeners.add(listener)
      return () => auditLogListeners.delete(listener)
    },
    getAuditLogOutput: async (entryId: string, maxChars?: number) => {
      const entry = state.auditLogs.find((item) => item.id === entryId)
      if (!entry) return { ok: false, error: 'Agent 命令记录不存在' }
      const output = entry.output ?? entry.outputPreview ?? ''
      if (maxChars !== undefined && output.length > maxChars) {
        return { ok: true, output: output.slice(0, maxChars), truncated: true }
      }
      return { ok: true, output, truncated: false }
    },
    searchAuditLogOutputs: async (input) => {
      const query = input.query.trim().toLowerCase()
      if (!query) return { ok: true, ids: [] }
      const scope = input.entryIds?.length ? new Set(input.entryIds) : null
      return {
        ok: true,
        ids: state.auditLogs
          .filter(
            (entry) =>
              (!scope || scope.has(entry.id)) &&
              (entry.output ?? entry.outputPreview ?? '').toLowerCase().includes(query)
          )
          .map((entry) => entry.id)
      }
    },
    onSubAgentUpdate: (listener) => {
      subAgentListeners.add(listener)
      return () => subAgentListeners.delete(listener)
    },
    registerBrowserView: async (_input: BrowserRegisterViewInput) => ({
      ok: false,
      error: '浏览器预览模式不使用 Electron webview'
    }),
    unregisterBrowserView: (_tabId: string) => {},
    activateBrowserView: (_tabId: string) => {},
    onBrowserOpenRequest: (_listener: (event: BrowserOpenRequestEvent) => void) => () => {},
    onBrowserAgentControl: (_listener) => () => {},
    releaseBrowserAgentControl: async () => false,
    allowBrowserCertificate: async () => false,
    listBrowserDownloads: async () => [],
    onBrowserDownloadUpdate: () => () => {},
    onDataChanged: (_listener: (scope: DataChangedScope) => void) => () => {},
    onThreadTitleUpdated: (_listener: (thread: ThreadRecord) => void) => () => {},
    onOpenLocalPathRequest: (_listener: (event: LocalOpenRequestEvent) => void) => () => {},
    startRemoteShell: async (_input: ShellRemoteStartInput) => ({
      ok: false,
      error: '浏览器预览模式无法启动远程 Shell，请使用桌面端'
    }),
    startLocalShell: async (_input: ShellLocalStartInput) => ({
      ok: false,
      error: '浏览器预览模式无法启动本地 Shell，请使用桌面端'
    }),
    writeShellSession: async (input: ShellWriteInput) => ({
      ok: false,
      sessionId: input.sessionId,
      error: '浏览器预览模式无法写入 Shell 会话'
    }),
    readShellSession: async (input: ShellSessionInput) => ({
      ok: false,
      sessionId: input.sessionId,
      error: '浏览器预览模式无法读取 Shell 会话'
    }),
    closeShellSession: async (_sessionId: string) => ({
      ok: false,
      error: '浏览器预览模式无法关闭 Shell 会话'
    }),
    getExecSessionView: async (sessionId: string) => ({
      ok: false,
      sessionId,
      error: '浏览器预览模式无法查看真实 Shell 会话'
    }),
    resizeShellSession: async (_input: ShellResizeInput) => ({
      ok: false,
      error: '浏览器预览模式无法调整 Shell 会话尺寸'
    }),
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
      (await listPickedDirectory(path, baseDir)) ?? {
        ok: false,
        path,
        error: '浏览器预览仅支持访问已授权的本地目录，请在桌面端查看真实文件系统'
      },
    readLocalFile: async (path, baseDir) =>
      (await readPickedLocalFile(path, baseDir)) ?? {
        ok: false,
        path,
        error: '浏览器预览仅支持访问已授权的本地文件，请在桌面端查看真实文件'
      },
    readRemoteFile: async (input: ReadRemoteFileInput) => ({
      ok: false,
      hostId: input.hostId,
      path: input.path,
      error: '浏览器预览模式无法通过 SFTP 读取远程文件，请使用桌面端'
    }),
    writeLocalFile: async (path, content, baseDir) =>
      (await writePickedLocalFile(path, content, baseDir)) ?? {
        ok: false,
        path,
        error: '浏览器预览仅支持保存已授权的本地文件，请在桌面端编辑真实文件'
      },
    openLocalPathExternal: async (path) => ({
      ok: false,
      path,
      error: '浏览器预览模式无法调用系统程序打开文件'
    }),
    revealLocalPath: async (path) => ({
      ok: false,
      path,
      error: '浏览器预览模式无法打开文件管理器'
    }),
    getSessionTempDir: async (threadId) =>
      `/tmp/GGTerm2.0/${threadId.replace(/[^A-Za-z0-9._-]/g, '_')}`,
    fetchUrlTitle: async (rawUrl) => {
      const normalized = parseStandaloneUrl(rawUrl) ?? rawUrl
      return {
        ok: false,
        url: normalized,
        title: formatFallbackUrlTitle(normalized)
      }
    },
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
