import { getLanguage, translate } from '@shared/i18n'
import { rejectionSummary } from '@shared/approval-policy'
import { getApiKeyValidationError } from '@shared/api-key'
import type {
  AiDebugRound,
  AiDebugRoundSummary,
  ApprovalDecisionInput,
  AuditLogListQuery,
  BrowserCredential,
  BrowserCredentialDeleteResult,
  BrowserCredentialMutationResult,
  BrowserClearCacheResult,
  BrowserOpenRequestEvent,
  BrowserRevealRequestEvent,
  BrowserRegisterViewInput,
  ContextUsageProfile,
  CreateFolderInput,
  CreateHostInput,
  CreatePortForwardInput,
  CreateProjectInput,
  DataChangedScope,
  EditAndResendMessageInput,
  EditAction,
  GGTermBridgeAPI,
  HostAssetsEncryptedImportInput,
  HostAssetsEncryptedImportResult,
  HostAssetsExportInput,
  HostAssetsExportResult,
  HostAssetsPickEncryptedResult,
  LocalOpenRequestEvent,
  MoveHostsToFolderInput,
  PortForwardCloseResult,
  PortForwardCreateResult,
  PortForwardUpdateEvent,
  ReadRemoteFileInput,
  SaveBrowserCredentialInput,
  SecretResponseInput,
  SecretResponseResult,
  SendMessageInput,
  ShellLocalStartInput,
  ShellLatencyResult,
  ShellResizeInput,
  ShellRemoteStartInput,
  ShellSessionInput,
  ShellWriteInput,
  TestHostConnectionInput,
  TestHostConnectionResult,
  ThreadExportResult,
  UpdateThreadPatch,
  UserChoiceResponseInput,
  UserChoiceResponseResult
} from '@shared/ipc'
import {
  formatFallbackUrlTitle,
  parseStandaloneUrl,
  validateProjectCustomCommands
} from '@shared/composer-directives'
import { runSimulatedConnectionTest } from '@shared/connection-test-sim'
import { createEmptyBootstrapPayload, DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { readWorkspaceChanges } from '@shared/workspace-changes'
import {
  createFolderRecord,
  createHostRecord,
  createProjectRecord,
  createThreadRecord,
  normalizeProjectCustomCommands,
  normalizeProjectPrompt
} from '@shared/records'
import {
  assertValidFolderParent,
  getDescendantFolderIds,
  getHostNotesValidationError,
  normalizeHostDefaultConnectionMode,
  normalizeHostNotes
} from '@shared/host-utils'
import { normalizeEntityNameKey } from '@shared/entity-names'
import type { AppUpdateState } from '@shared/update'
import { discoverAvailableModels } from '@shared/model-discovery'
import { resolveModelContextWindow } from '@shared/context-window'
import { modelChangesForEdit, recordModelChange } from '@shared/model-selection'
import { normalizeReasoningEffort } from '@shared/reasoning-effort'
import {
  normalizePortForwardInput,
  normalizePortForwardName
} from '@shared/port-forward'
import {
  getProjectScopeChanges,
  mergeResourceScopes,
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
  BackgroundTaskSummary,
  BootstrapPayload,
  ChatMessage,
  DiscoverModelsInput,
  HostFolder,
  HostRecord,
  MessagePart,
  ProjectRecord,
  PortForwardRecord,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
  SubAgentRun,
  ThemeMode,
  ThreadRecord
} from '@shared/types'

function createWebFallbackBridge(): GGTermBridgeAPI {
  const unavailableMcpServer = async () => ({
    ok: false,
    error: translate("浏览器预览模式无法连接外部 MCP 服务，请使用桌面端")
  })
  let state: BootstrapPayload = createEmptyBootstrapPayload({
    ...structuredClone(DEFAULT_APP_SETTINGS),
    language: getLanguage()
  })
  let savedApiKey = ''
  const streamListeners = new Set<(chunk: StreamCoalescedChunk) => void>()
  const streamPartListeners = new Set<(event: StreamPartUpdate) => void>()
  const streamDoneListeners = new Set<(event: StreamDoneEvent) => void>()
  const auditLogListeners = new Set<(entry: AuditLogEntry) => void>()
  const subAgentListeners = new Set<(run: SubAgentRun) => void>()
  const portForwardListeners = new Set<(event: PortForwardUpdateEvent) => void>()
  let webPortForwards: PortForwardRecord[] = []

  const emitPartUpdate = (event: StreamPartUpdate) => {
    for (const listener of streamPartListeners) listener(event)
  }
  const emitStreamDone = (event: StreamDoneEvent) => {
    for (const listener of streamDoneListeners) listener(event)
  }
  const emitAuditLogUpdate = (entry: AuditLogEntry) => {
    for (const listener of auditLogListeners) listener(entry)
  }
  const emitPortForwardUpdate = (event: PortForwardUpdateEvent) => {
    for (const listener of portForwardListeners) listener(event)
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

  const applyThreadPatch = (thread: ThreadRecord, patch: UpdateThreadPatch): ThreadRecord => {
    const modelChanges =
      patch.modelId !== undefined || patch.reasoningEffort !== undefined
        ? recordModelChange(
            thread,
            { ...thread, ...patch },
            state.settings,
            state.messagesByThread[thread.id]?.length ?? 0
          )
        : thread.modelChanges
    const shouldTouchTime = patch.title !== undefined || patch.projectId !== undefined
    return {
      ...thread,
      modelChanges,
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
    const changes = getProjectScopeChanges(
      state.projects,
      state.threads,
      moving,
      targetProjectId,
      overrides
    )
    const now = Date.now()
    const changedProjects = new Map<string, ProjectRecord>()
    for (const [id, scope] of changes) {
      const project = state.projects.find((item) => item.id === id)!
      changedProjects.set(id, {
        ...project,
        ...scope,
        hostAccountScope: scope.hostAccountScope,
        updatedAt: now
      })
    }

    state = {
      ...state,
      projects: state.projects.map((project) => changedProjects.get(project.id) ?? project),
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

  const moveHostsToFolderInternal = (
    hostIds: readonly string[],
    targetFolderId: string | null
  ): { hosts: HostRecord[]; folders: HostFolder[] } | null => {
    const ids = new Set(hostIds)
    if (
      targetFolderId !== null &&
      !state.folders.some((folder) => folder.id === targetFolderId)
    ) {
      return null
    }
    const selected = state.hosts.filter((host) => ids.has(host.id))
    const moving = selected.filter((host) => host.folderId !== targetFolderId)
    if (moving.length === 0) return { hosts: selected, folders: [] }

    const movingIds = new Set(moving.map((host) => host.id))
    const now = Date.now()
    state = {
      ...state,
      hosts: state.hosts.map((host) =>
        movingIds.has(host.id)
          ? { ...host, folderId: targetFolderId, updatedAt: now }
          : host
      )
    }
    return {
      hosts: state.hosts.filter((host) => ids.has(host.id)),
      folders: []
    }
  }

  return {
    bootstrap: async () => {
      applyAutoArchive()
      return structuredClone(state)
    },
    getWorkspaceChanges: async scopes => structuredClone(readWorkspaceChanges(scopes, {
      listHosts: () => state.hosts,
      listFolders: () => state.folders,
      listProjects: () => state.projects,
      listThreads: () => state.threads,
      listThreadsByIds: ids => {
        const selected = new Set(ids)
        return state.threads.filter(thread => selected.has(thread.id))
      },
      listMessagesByThread: id => state.messagesByThread[id] ?? [],
      getSettings: () => state.settings
    }, threads => {
      const ids = new Set(threads.map(thread => thread.id))
      return state.resourceAuthorizations.filter(entry => ids.has(entry.threadId))
    })),
    onAppMenuAction: () => () => {},
    getAppUpdateState: async (): Promise<AppUpdateState> => ({
      status: 'unsupported',
      currentVersion: '',
      error: translate("浏览器预览模式不支持自动更新")
    }),
    onAppUpdateState: () => () => {},
    checkForAppUpdate: async (): Promise<AppUpdateState> => ({
      status: 'unsupported',
      currentVersion: '',
      error: translate("浏览器预览模式不支持自动更新")
    }),
    downloadAppUpdate: async (): Promise<AppUpdateState> => ({
      status: 'unsupported',
      currentVersion: '',
      error: translate("浏览器预览模式不支持自动更新")
    }),
    installAppUpdate: async () => ({
      ok: false,
      error: translate("浏览器预览模式不支持自动更新")
    }),
    getContextUsageProfile: async (): Promise<ContextUsageProfile> => ({
      systemPromptTokens: 0,
      toolDefinitionTokens: 0,
      historySummaryTokens: 0,
      compactedMessageIds: []
    }),
    updateSettings: async (patch) => {
      const { apiKey, ...rest } = patch
      if (apiKey !== undefined) {
        const normalizedKey = apiKey.trim()
        const validationError = getApiKeyValidationError(normalizedKey)
        if (validationError) throw new Error(validationError)
        savedApiKey = normalizedKey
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
    getStoredApiKey: async () => {
      const apiKey = savedApiKey.trim()
      if (!apiKey) return { ok: false, error: translate("尚未保存 API Key") }
      const validationError = getApiKeyValidationError(apiKey)
      if (validationError) return { ok: false, error: validationError }
      return { ok: true, apiKey }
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
      error: translate("浏览器预览模式无法写入本地技能目录，请使用桌面端")
    }),
    updateSkill: async () => ({
      ok: false,
      error: translate("浏览器预览模式无法写入本地技能目录，请使用桌面端")
    }),
    readSkill: async () => ({
      ok: false,
      error: translate("浏览器预览模式无法读取本地技能文件，请使用桌面端")
    }),
    testMcpServer: unavailableMcpServer,
    getMcpServerTools: unavailableMcpServer,
    getMcpGatewayStatus: async () => ({
      running: false,
      host: '127.0.0.1',
      port: 3927
    }),
    createProject: async (input: CreateProjectInput) => {
      const commandError = validateProjectCustomCommands(input.customCommands ?? [])
      if (commandError) throw new Error(commandError)
      const project = createProjectRecord(`proj-${Math.random().toString(36).slice(2, 10)}`, input)
      state = { ...state, projects: [project, ...state.projects] }
      return project
    },
    updateProject: async (projectId: string, patch: Partial<CreateProjectInput>) => {
      if (patch.customCommands !== undefined) {
        const commandError = validateProjectCustomCommands(patch.customCommands)
        if (commandError) throw new Error(commandError)
      }
      let target: ProjectRecord | null = null
      state = {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== projectId) return p
          const nextPrompt =
            patch.prompt !== undefined ? normalizeProjectPrompt(patch.prompt) : p.prompt
          const nextCustomCommands =
            patch.customCommands !== undefined
              ? normalizeProjectCustomCommands(patch.customCommands)
              : p.customCommands
          const next: ProjectRecord = {
            ...p,
            ...patch,
            prompt: nextPrompt,
            customCommands: nextCustomCommands,
            updatedAt: Date.now()
          }
          if (next.prompt === undefined) delete next.prompt
          if (next.customCommands === undefined) delete next.customCommands
          target = next
          return next
        })
      }
      if (
        target &&
        (patch.localDirs !== undefined ||
          patch.localFiles !== undefined ||
          patch.hostIds !== undefined ||
          patch.hostAccountScope !== undefined)
      ) {
        const updatedProject = target as ProjectRecord
        state = {
          ...state,
          threads: state.threads.map((thread) =>
            thread.projectId === projectId
              ? {
                  ...thread,
                  localDirs: updatedProject.localDirs,
                  localFiles: updatedProject.localFiles,
                  hostIds: updatedProject.hostIds,
                  hostAccountScope: updatedProject.hostAccountScope
                }
              : thread
          )
        }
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
      const alias = input.alias.trim()
      if (!alias) throw new Error(translate("主机名称不能为空"))
      const aliasKey = normalizeEntityNameKey(alias)
      if (state.hosts.some((host) => normalizeEntityNameKey(host.alias) === aliasKey)) {
        throw new Error(translate("已存在同名主机「{0}」", { 0: alias }))
      }
      const host = createHostRecord(`host-${Math.random().toString(36).slice(2, 10)}`, input)
      state = { ...state, hosts: [host, ...state.hosts] }
      return host
    },
    updateHost: async (hostId: string, patch: Partial<CreateHostInput>) => {
      let target: HostRecord | null = null
      const now = Date.now()
      if (patch.alias !== undefined) {
        const nextAlias = patch.alias.trim()
        if (!nextAlias) throw new Error(translate("主机名称不能为空"))
        const nextAliasKey = normalizeEntityNameKey(nextAlias)
        const existing = state.hosts.find((host) => host.id === hostId)
        if (
          (!existing || nextAliasKey !== normalizeEntityNameKey(existing.alias)) &&
          state.hosts.some(
            (host) => host.id !== hostId && normalizeEntityNameKey(host.alias) === nextAliasKey
          )
        ) {
          throw new Error(translate("已存在同名主机「{0}」", { 0: nextAlias }))
        }
      }
      if (patch.notes !== undefined) {
        const notesError = getHostNotesValidationError(patch.notes)
        if (notesError) throw new Error(notesError)
      }
      state = {
        ...state,
        hosts: state.hosts.map((h) => {
          if (h.id !== hostId) return h
          const nextNotes =
            patch.notes !== undefined ? normalizeHostNotes(patch.notes) : undefined
          target = {
            ...h,
            ...(patch.alias !== undefined ? { alias: patch.alias.trim() } : {}),
            ...(patch.hostname !== undefined ? { hostname: patch.hostname.trim() } : {}),
            ...(patch.port !== undefined ? { port: patch.port } : {}),
            ...(patch.username !== undefined ? { username: patch.username.trim() } : {}),
            ...(patch.folderId !== undefined ? { folderId: patch.folderId } : {}),
            ...(patch.notes !== undefined ? { notes: nextNotes || undefined } : {}),
            ...(patch.authMethod !== undefined ? { authMethod: patch.authMethod } : {}),
            ...(patch.accounts !== undefined ? { accounts: patch.accounts } : {}),
            ...(patch.addresses !== undefined ? { addresses: patch.addresses } : {}),
            ...(patch.jumpChains !== undefined ? { jumpChains: patch.jumpChains } : {}),
            ...(patch.defaultConnectionMode !== undefined
              ? {
                  defaultConnectionMode: normalizeHostDefaultConnectionMode(
                    patch.defaultConnectionMode
                  )
                }
              : {}),
            updatedAt: now
          }
          return target
        })
      }
      return target
    },
    moveHostsToFolder: async (input: MoveHostsToFolderInput) => {
      return moveHostsToFolderInternal(input.hostIds, input.folderId)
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
    exportHostAssets: async (
      _input: HostAssetsExportInput
    ): Promise<HostAssetsExportResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持导出主机资产，请使用桌面端")
    }),
    pickEncryptedHostAssetsFile: async (): Promise<HostAssetsPickEncryptedResult> => ({
      ok: false,
      error: translate("浏览器预览模式无法选择加密资产文件，请使用桌面端")
    }),
    acceptDroppedEncryptedHostAssetsFile: async (): Promise<HostAssetsPickEncryptedResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持拖放加密资产文件，请使用桌面端")
    }),
    importEncryptedHostAssets: async (
      _input: HostAssetsEncryptedImportInput
    ): Promise<HostAssetsEncryptedImportResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持从加密文件导入主机资产，请使用桌面端")
    }),
    testHostConnection: async (input: TestHostConnectionInput): Promise<TestHostConnectionResult> =>
      runSimulatedConnectionTest(input),
    sampleHostMetrics: async () => ({
      ok: false,
      error: translate("浏览器预览模式不支持 SSH 实时采样")
    }),
    clearHostMetrics: async () => {},
    createFolder: async (input: CreateFolderInput) => {
      const name = input.name.trim()
      if (!name) throw new Error(translate("目录名称不能为空"))
      const nameKey = normalizeEntityNameKey(name)
      if (
        state.folders.some(
          (folder) =>
            folder.parentId === input.parentId && normalizeEntityNameKey(folder.name) === nameKey
        )
      ) {
        throw new Error(translate("同一父目录下已存在同名目录「{0}」", { 0: name }))
      }
      const folder = createFolderRecord(`folder-${Math.random().toString(36).slice(2, 10)}`, input)
      assertValidFolderParent(state.folders, folder.id, folder.parentId)
      state = { ...state, folders: [...state.folders, folder] }
      return folder
    },
    deleteFolder: async (folderId: string) => {
      const removed = getDescendantFolderIds(state.folders, folderId)
      state = {
        ...state,
        folders: state.folders.filter((f) => !removed.has(f.id)),
        hosts: state.hosts.map((h) => (h.folderId && removed.has(h.folderId) ? { ...h, folderId: null } : h))
      }
      return { deleted: true }
    },
    createThread: async (options) => {
      const thread = createThreadRecord(
        `thread-${Math.random().toString(36).slice(2, 10)}`,
        options,
        state.settings
      )
      const project = thread.projectId
        ? state.projects.find((item) => item.id === thread.projectId)
        : null
      let projects = state.projects
      if (project) {
        const scope = mergeResourceScopes(project, [thread])
        if (!resourceScopesEqual(project, scope)) {
          projects = projects.map((item) =>
            item.id === project.id
              ? { ...item, ...scope, hostAccountScope: scope.hostAccountScope, updatedAt: thread.createdAt }
              : item
          )
        }
      }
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
        title: translate("{0} (分支)", { 0: source.title }),
        isPinned: false,
        isUnread: false,
        isArchived: false,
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
    exportThread: async (): Promise<ThreadExportResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持导出会话，请使用桌面端")
    }),
    cancelThreadExport: async () => false,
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
              text: translate("当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。")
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
        return { userMessage, assistantMessage }
      }

      const reply =
        translate("当前为浏览器预览模式，未连接 Electron 主进程，无法运行 ToolLoopAgent 或执行 SSH 工具。请使用桌面端启动应用后发送消息。")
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

      return { userMessage, assistantMessage: placeholder }
    },
    editAndResendMessage: async (input: EditAndResendMessageInput) => {
      const source = state.threads.find((thread) => thread.id === input.threadId)
      if (!source) throw new Error(translate("会话不存在"))

      const sourceMessages = state.messagesByThread[input.threadId] ?? []
      const targetIndex = sourceMessages.findIndex((message) => message.id === input.messageId)
      if (targetIndex === -1 || sourceMessages[targetIndex]?.role !== 'user') {
        throw new Error(translate("只能编辑用户消息"))
      }
      const lastUserIndex = sourceMessages.reduce(
        (latest, message, index) => (message.role === 'user' ? index : latest),
        -1
      )
      if (targetIndex !== lastUserIndex) {
        throw new Error(translate("仅支持编辑最近一条用户消息"))
      }

      const imageInputs = (input.images ?? []).filter(
        (image) => image.data.trim().length > 0 && image.mediaType.startsWith('image/')
      )
      if (!input.content.trim() && imageInputs.length === 0) {
        throw new Error(translate("消息内容不能为空"))
      }

      const now = Date.now()
      const updatedThread: ThreadRecord = {
        ...source,
        modelChanges: modelChangesForEdit(source, targetIndex),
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
                text: translate("当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。")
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
          translate("当前为浏览器预览模式，未连接 Electron 主进程，无法运行 ToolLoopAgent 或执行 SSH 工具。请使用桌面端启动应用后发送消息。")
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
        assistantMessage
      }
    },
    pendingAction: async () => false,
    onTurnUpdate: () => () => {},
    stopAgent: async () => ({
      ok: false,
      error: translate("当前处于浏览器预览模式，无法停止 Agent")
    }),
    updateScheduledTasks: async (tasks) => {
      state = { ...state, settings: { ...state.settings, scheduledTasks: tasks } }
      return structuredClone(state.settings)
    },
    runScheduledTask: async () => ({ ok: false, error: translate("浏览器预览模式未启用计划任务执行") }),
    decideApproval: async (input: ApprovalDecisionInput) => {
      const decisionStatus = input.decision === 'approve' ? 'approved' : 'rejected'
      const status = input.decision === 'approve' ? 'executed' : 'rejected'
      const summary =
        status === 'executed'
          ? translate("浏览器预览模式下已记录批准（未执行真实 SSH）")
          : rejectionSummary(input.rejectionReason)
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
    respondUserChoice: async (
      input: UserChoiceResponseInput
    ): Promise<UserChoiceResponseResult> => {
      const list = state.messagesByThread[input.threadId] ?? []
      const message = list.find((item) => item.id === input.messageId)
      const part = message?.parts.find(
        (item) =>
          item.type === 'user-choice-request' &&
          item.toolCallId === input.toolCallId
      )
      if (!message || !part || part.type !== 'user-choice-request') {
        return { accepted: false, error: translate("该选择已失效。") }
      }
      if (part.status !== 'pending') {
        if (part.status === 'answered' && part.answer) {
          return {
            accepted: true,
            status: 'answered',
            answer: part.answer,
            isCustom: Boolean(part.isCustom),
            ...(part.selectedOptionId
              ? { selectedOptionId: part.selectedOptionId }
              : {})
          }
        }
        return { accepted: false, error: translate("该选择已失效。") }
      }

      const selectedOptionId = input.selectedOptionId?.trim() ?? ''
      const customText = input.customText?.trim() ?? ''
      if (selectedOptionId && customText) {
        return { accepted: false, error: translate("请选择一个选项，或输入其他答案，不要同时提交。") }
      }
      let answer = ''
      let isCustom = false
      if (customText) {
        if (!part.allowOther) {
          return { accepted: false, error: translate("当前问题不支持自由输入。") }
        }
        answer = customText
        isCustom = true
      } else if (selectedOptionId) {
        const option = part.options.find((item) => item.id === selectedOptionId)
        if (!option) return { accepted: false, error: translate("所选选项不存在或已失效。") }
        answer = option.label
      } else {
        return { accepted: false, error: translate("请先选择一个选项或输入自定义答案。") }
      }

      const updatedPart: MessagePart = {
        ...part,
        status: 'answered',
        answer,
        isCustom,
        answeredAt: Date.now(),
        ...(isCustom ? {} : { selectedOptionId })
      }
      state = {
        ...state,
        messagesByThread: {
          ...state.messagesByThread,
          [input.threadId]: list.map((item) =>
            item.id !== input.messageId
              ? item
              : {
                  ...item,
                  parts: item.parts.map((entry) =>
                    entry.id === updatedPart.id ? updatedPart : entry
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
      return {
        accepted: true,
        status: 'answered',
        answer,
        isCustom,
        ...(isCustom ? {} : { selectedOptionId })
      }
    },
    respondSecret: async (
      _input: SecretResponseInput
    ): Promise<SecretResponseResult> => ({
      accepted: false,
      error: translate("浏览器预览模式不支持安全密码输入，请在桌面端使用。")
    }),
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
      if (!trimmed) return { ok: false, error: translate("消息不能为空") }
      const target = state.subAgents.find((item) => item.id === runId)
      if (!target) return { ok: false, error: translate("子代理不存在或已结束") }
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
    cancelComposerPrediction: async () => ({ ok: false }),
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
    listAuditLogs: async (query: AuditLogListQuery = {}) => {
      const limit =
        typeof query.limit === 'number' && Number.isFinite(query.limit)
          ? Math.min(200, Math.max(1, Math.trunc(query.limit)))
          : 50
      const offset =
        typeof query.offset === 'number' && Number.isFinite(query.offset)
          ? Math.max(0, Math.trunc(query.offset))
          : 0
      const needle = query.query?.trim().toLowerCase() ?? ''
      const matched = state.auditLogs.filter((entry) => {
        if (query.hostId && entry.hostId !== query.hostId) return false
        if (query.threadId && entry.threadId !== query.threadId) return false
        if (query.category && entry.category !== query.category) return false
        if (!needle) return true
        return [entry.hostAlias, entry.command, entry.summary, entry.output ?? entry.outputPreview ?? '']
          .some((value) => value.toLowerCase().includes(needle))
      })
      return {
        ok: true,
        total: matched.length,
        entries: matched.slice(offset, offset + limit).map((entry) => {
          const { output: _output, outputCompressed: _outputCompressed, ...rest } = entry
          return rest
        })
      }
    },
    getAuditLogOutput: async (entryId: string, maxChars?: number) => {
      const entry = state.auditLogs.find((item) => item.id === entryId)
      if (!entry) return { ok: false, error: translate("Agent 命令记录不存在") }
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
              (!input.hostId || entry.hostId === input.hostId) &&
              (!input.threadId || entry.threadId === input.threadId) &&
              (!input.category || entry.category === input.category) &&
              (!scope || scope.has(entry.id)) &&
              (entry.output ?? entry.outputPreview ?? '').toLowerCase().includes(query)
          )
          .map((entry) => entry.id)
      }
    },
    listAiDebugRounds: async (_threadId?: string | null): Promise<AiDebugRoundSummary[]> => [],
    getAiDebugRound: async (_roundId: string): Promise<AiDebugRound | null> => null,
    clearAiDebugRounds: async (_threadId?: string | null) => ({ ok: true }),
    onSubAgentUpdate: (listener) => {
      subAgentListeners.add(listener)
      return () => subAgentListeners.delete(listener)
    },
    registerBrowserView: async (_input: BrowserRegisterViewInput) => ({
      ok: false,
      error: translate("浏览器预览模式不使用 Electron webview")
    }),
    unregisterBrowserView: (_tabId: string) => {},
    activateBrowserView: (_tabId: string) => {},
    onBrowserOpenRequest: (_listener: (event: BrowserOpenRequestEvent) => void) => () => {},
    onBrowserRevealRequest: (_listener: (event: BrowserRevealRequestEvent) => void) => () => {},
    onBrowserAgentControl: (_listener) => () => {},
    releaseBrowserAgentControl: async () => false,
    allowBrowserCertificate: async () => false,
    clearBrowserCache: async (): Promise<BrowserClearCacheResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持清除缓存，请在桌面端使用。")
    }),
    listBrowserDownloads: async () => [],
    onBrowserDownloadUpdate: () => () => {},
    onBrowserShortcut: () => () => {},
    listBrowserCredentials: async (): Promise<BrowserCredential[]> => [],
    saveBrowserCredential: async (
      _input: SaveBrowserCredentialInput
    ): Promise<BrowserCredentialMutationResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持保存网站账号，请在桌面端使用。")
    }),
    deleteBrowserCredential: async (
      _id: string
    ): Promise<BrowserCredentialDeleteResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持删除网站账号，请在桌面端使用。")
    }),
    onDataChanged: (_listener: (scope: DataChangedScope) => void) => () => {},
    onThreadTitleUpdated: (_listener: (thread: ThreadRecord) => void) => () => {},
    onOpenLocalPathRequest: (_listener: (event: LocalOpenRequestEvent) => void) => () => {},
    startRemoteShell: async (_input: ShellRemoteStartInput) => ({
      ok: false,
      error: translate("浏览器预览模式无法启动远程 Shell，请使用桌面端")
    }),
    onShellRemoteProgress: () => () => {},
    startLocalShell: async (_input: ShellLocalStartInput) => ({
      ok: false,
      error: translate("浏览器预览模式无法启动本地 Shell，请使用桌面端")
    }),
    writeShellSession: async (input: ShellWriteInput) => ({
      ok: false,
      sessionId: input.sessionId,
      error: translate("浏览器预览模式无法写入 Shell 会话")
    }),
    readShellSession: async (input: ShellSessionInput) => ({
      ok: false,
      sessionId: input.sessionId,
      error: translate("浏览器预览模式无法读取 Shell 会话")
    }),
    measureShellLatency: async (_sessionId: string): Promise<ShellLatencyResult> => ({
      ok: false,
      error: translate("浏览器预览模式不支持测量 Shell 延时")
    }),
    closeShellSession: async (_sessionId: string) => ({
      ok: false,
      error: translate("浏览器预览模式无法关闭 Shell 会话")
    }),
    listPortForwards: async () => structuredClone(webPortForwards),
    createPortForward: async (
      input: CreatePortForwardInput
    ): Promise<PortForwardCreateResult> => {
      const normalized = normalizePortForwardInput(input)
      if (!normalized.ok) return { ok: false, error: normalized.error }
      const host = state.hosts.find((item) => item.id === normalized.value.hostId)
      if (!host) return { ok: false, error: translate("主机不存在") }
      const value = normalized.value
      const duplicate = webPortForwards.find(
        (item) =>
          (item.status === 'active' || item.status === 'starting') &&
          item.direction === value.direction &&
          item.bindAddress === value.bindAddress &&
          item.bindPort === value.bindPort &&
          (value.direction === 'local' || item.hostId === host.id)
      )
      if (duplicate) {
        return {
          ok: false,
          error: translate("监听端点 {0}:{1} 已有活动映射", { 0: duplicate.bindAddress, 1: duplicate.bindPort })
        }
      }
      const now = Date.now()
      const name = normalizePortForwardName(input.name)
      const forward: PortForwardRecord = {
        id: `pf-${Math.random().toString(36).slice(2, 10)}`,
        ...(name ? { name } : {}),
        direction: value.direction,
        hostId: host.id,
        hostAlias: host.alias,
        bindAddress: value.bindAddress,
        bindPort: value.bindPort,
        targetHost: value.targetHost,
        targetPort: value.targetPort,
        status: 'active',
        createdAt: now,
        startedAt: now
      }
      webPortForwards = [...webPortForwards, forward]
      emitPortForwardUpdate({ type: 'upsert', forward: structuredClone(forward) })
      return { ok: true, forward: structuredClone(forward) }
    },
    setPortForwardEnabled: async (
      forwardId: string,
      enabled: boolean
    ): Promise<PortForwardCreateResult> => {
      const current = webPortForwards.find((item) => item.id === forwardId)
      if (!current) return { ok: false, error: translate("端口映射不存在") }
      if (!enabled) {
        const stopped: PortForwardRecord = {
          ...current,
          status: 'stopped',
          error: undefined
        }
        webPortForwards = webPortForwards.map((item) =>
          item.id === forwardId ? stopped : item
        )
        emitPortForwardUpdate({ type: 'upsert', forward: structuredClone(stopped) })
        return { ok: true, forward: structuredClone(stopped) }
      }
      const host = state.hosts.find((item) => item.id === current.hostId)
      if (!host) return { ok: false, error: translate("主机不存在：{0}", { 0: current.hostId }) }
      const duplicate = webPortForwards.find(
        (item) =>
          item.id !== forwardId &&
          (item.status === 'active' || item.status === 'starting') &&
          item.direction === current.direction &&
          item.bindAddress === current.bindAddress &&
          item.bindPort === current.bindPort &&
          (current.direction === 'local' || item.hostId === current.hostId)
      )
      if (duplicate) {
        return {
          ok: false,
          error: translate("监听端点 {0}:{1} 已有活动映射", { 0: duplicate.bindAddress, 1: duplicate.bindPort })
        }
      }
      const active: PortForwardRecord = {
        ...current,
        hostAlias: host.alias,
        status: 'active',
        error: undefined,
        startedAt: Date.now()
      }
      webPortForwards = webPortForwards.map((item) =>
        item.id === forwardId ? active : item
      )
      emitPortForwardUpdate({ type: 'upsert', forward: structuredClone(active) })
      return { ok: true, forward: structuredClone(active) }
    },
    closePortForward: async (forwardId: string): Promise<PortForwardCloseResult> => {
      if (!webPortForwards.some((item) => item.id === forwardId)) {
        return { ok: false, error: translate("端口映射不存在或已停止") }
      }
      webPortForwards = webPortForwards.filter((item) => item.id !== forwardId)
      emitPortForwardUpdate({ type: 'remove', id: forwardId })
      return { ok: true }
    },
    renamePortForward: async (
      forwardId: string,
      name: string
    ): Promise<PortForwardCreateResult> => {
      const current = webPortForwards.find((item) => item.id === forwardId)
      if (!current) return { ok: false, error: translate("端口映射不存在") }
      const normalized = normalizePortForwardName(name)
      let updated: PortForwardRecord
      if (normalized) {
        updated = { ...current, name: normalized }
      } else {
        const { name: _removed, ...rest } = current
        updated = rest
      }
      webPortForwards = webPortForwards.map((item) =>
        item.id === forwardId ? updated : item
      )
      emitPortForwardUpdate({ type: 'upsert', forward: structuredClone(updated) })
      return { ok: true, forward: structuredClone(updated) }
    },
    onPortForwardUpdate: (listener) => {
      portForwardListeners.add(listener)
      return () => portForwardListeners.delete(listener)
    },
    getExecSessionView: async (sessionId: string) => ({
      ok: false,
      sessionId,
      error: translate("浏览器预览模式无法查看真实 Shell 会话")
    }),
  listInteractiveSessions: async () => [],
    listBackgroundTasks: async (): Promise<BackgroundTaskSummary[]> => [],
    onBackgroundTasksUpdate: () => () => {},
    stopBackgroundTask: async () => ({
      ok: false,
      error: translate("浏览器预览模式不支持后台任务")
    }),
    resizeShellSession: async (_input: ShellResizeInput) => ({
      ok: false,
      error: translate("浏览器预览模式无法调整 Shell 会话尺寸")
    }),
    windowMinimize: () => {},
    windowToggleMaximize: () => {},
    windowClose: () => {},
    windowOpenDevTools: () => {},
    windowToggleFullscreen: () => {},
    windowIsMaximized: async () => false,
    onWindowMaximizedChange: () => () => {},
    quitApp: () => {},
    editAction: (action: EditAction) => {
      const command = action === 'select-all' ? 'selectAll' : action
      if (typeof document !== 'undefined') document.execCommand(command)
    },
    getPathForFile: (file) => {
      const candidate = file as { path?: unknown } | null
      return typeof candidate?.path === 'string' ? candidate.path : ''
    },
    inspectLocalPaths: async () => ({
      ok: false,
      entries: [],
      error: translate("浏览器预览模式无法读取本机拖放路径，请使用桌面端")
    }),
    listLocalDirectory: async (path, baseDir) =>
      (await listPickedDirectory(path, baseDir)) ?? {
        ok: false,
        path,
        error: translate("浏览器预览仅支持访问已授权的本地目录，请在桌面端查看真实文件系统")
      },
    readLocalFile: async (path, baseDir) =>
      (await readPickedLocalFile(path, baseDir)) ?? {
        ok: false,
        path,
        error: translate("浏览器预览仅支持访问已授权的本地文件，请在桌面端查看真实文件")
      },
    readRemoteFile: async (input: ReadRemoteFileInput) => ({
      ok: false,
      hostId: input.hostId,
      path: input.path,
      error: translate("浏览器预览模式无法通过 SFTP 读取远程文件，请使用桌面端")
    }),
    writeLocalFile: async (path, content, baseDir, textFormat) =>
      (await writePickedLocalFile(path, content, baseDir, textFormat)) ?? {
        ok: false,
        path,
        error: translate("浏览器预览仅支持保存已授权的本地文件，请在桌面端编辑真实文件")
      },
    openLocalPathExternal: async (path) => ({
      ok: false,
      path,
      error: translate("浏览器预览模式无法调用系统程序打开文件")
    }),
    revealLocalPath: async (path) => ({
      ok: false,
      path,
      error: translate("浏览器预览模式无法打开文件管理器")
    }),
    getSessionTempDir: async (threadId) =>
      `/tmp/GGTerm2.0/resource-library/sessions/${threadId.replace(/[^A-Za-z0-9._-]/g, '_')}`,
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
