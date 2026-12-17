import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell } from 'electron'
import {
  IPC_CHANNELS,
  type ApprovalDecisionInput,
  type ApprovalDecisionResult,
  type CreateFolderInput,
  type CreateHostInput,
  type CreateProjectInput,
  type EditAction,
  type ListLocalDirectoryResult,
  type LocalFileEntry,
  type OpenLocalPathResult,
  type ReadLocalFileResult,
  type RunAgentInput,
  type SendMessageInput,
  type SendMessageResult,
  type TestHostConnectionInput,
  type UpdateThreadPatch,
  type WriteLocalFileResult
} from '@shared/ipc'
import { getLocalFileMediaFormat } from '@shared/local-file-format'
import { discoverAvailableModels } from '@shared/model-discovery'
import {
  normalizeReasoningEffort,
  resolveReasoningEffortForModel
} from '@shared/reasoning-effort'
import type {
  AppSettings,
  AuditLogEntry,
  BootstrapPayload,
  ChatMessage,
  DiscoverModelsInput,
  HostFolder,
  HostRecord,
  MessagePart,
  ModelDiscoveryResult,
  ProjectRecord,
  ReasoningEffort,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
  ThemeMode,
  ThreadRecord
} from '@shared/types'
import type { AgentRuntime } from '../agent/runtime'
import type { SubAgentManager } from '../agent/subagent-manager'
import type { GGTermDatabase } from '../db/database'
import type { SshManager } from '../ssh/ssh-manager'
import { IpcDeltaCoalescer } from './delta-coalescer'

const MAX_DIRECTORY_ENTRIES = 500
const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024
const MAX_MEDIA_FILE_BYTES = 80 * 1024 * 1024
const MAX_MEDIA_FILE_MEGABYTES = Math.floor(MAX_MEDIA_FILE_BYTES / (1024 * 1024))

function formatFileError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  switch (code) {
    case 'ENOENT':
      return '路径不存在'
    case 'EACCES':
    case 'EPERM':
      return '没有访问该路径的权限'
    case 'ENOTDIR':
      return '目标不是目录'
    case 'EISDIR':
      return '目标是目录，无法按文件处理'
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'ELOOP':
      return '符号链接层级过多'
    default:
      return error instanceof Error && error.message ? error.message : '文件操作失败'
  }
}

function expandHomePath(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2))
  }
  return input
}

function resolveLocalPath(rawPath: string, baseDir?: string): string {
  const cleaned = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (!cleaned) {
    throw Object.assign(new Error('路径不能为空'), { code: 'EINVAL' })
  }

  let target = expandHomePath(cleaned)
  if (!path.isAbsolute(target)) {
    const expandedBase = typeof baseDir === 'string' && baseDir.trim() ? expandHomePath(baseDir.trim()) : ''
    target =
      expandedBase && path.isAbsolute(expandedBase)
        ? path.resolve(expandedBase, target)
        : path.resolve(target)
  }
  return path.normalize(target)
}

function decodeTextBuffer(buffer: Buffer): { content: string; binary: boolean } {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { content: buffer.subarray(2).toString('utf16le'), binary: false }
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const payload = buffer.subarray(2)
    const swapped = Buffer.alloc(payload.length - (payload.length % 2))
    for (let i = 0; i + 1 < payload.length; i += 2) {
      swapped[i] = payload[i + 1]!
      swapped[i + 1] = payload[i]!
    }
    return { content: swapped.toString('utf16le'), binary: false }
  }

  const payload =
    buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
      ? buffer.subarray(3)
      : buffer
  const sniffLength = Math.min(payload.length, 8192)
  for (let i = 0; i < sniffLength; i += 1) {
    if (payload[i] === 0) {
      return { content: '', binary: true }
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    return { content: decoder.decode(payload), binary: false }
  } catch {
    return { content: '', binary: true }
  }
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer
}

async function listLocalDirectory(
  rawPath: string,
  baseDir?: string
): Promise<ListLocalDirectoryResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (!stats.isDirectory()) {
      return { ok: false, path: resolved, error: '目标不是目录' }
    }

    const dirents = await fs.readdir(resolved, { withFileTypes: true })
    const visible = dirents.slice(0, MAX_DIRECTORY_ENTRIES)
    const entries = await Promise.all(
      visible.map(async (dirent): Promise<LocalFileEntry> => {
        const childPath = path.join(resolved, dirent.name)
        try {
          const childStats = await fs.stat(childPath)
          const isDirectory = childStats.isDirectory()
          return {
            name: dirent.name,
            path: childPath,
            isDirectory,
            ...(isDirectory ? {} : { size: childStats.size }),
            modifiedAt: childStats.mtimeMs
          }
        } catch {
          return {
            name: dirent.name,
            path: childPath,
            isDirectory: dirent.isDirectory()
          }
        }
      })
    )
    entries.sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', {
        numeric: true,
        sensitivity: 'base'
      })
    })

    return {
      ok: true,
      path: resolved,
      entries,
      total: dirents.length,
      truncated: dirents.length > visible.length
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

async function readLocalFile(rawPath: string, baseDir?: string): Promise<ReadLocalFileResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      return {
        ok: true,
        path: resolved,
        kind: 'directory',
        modifiedAt: stats.mtimeMs
      }
    }

    const mediaFormat = getLocalFileMediaFormat(resolved)
    if (mediaFormat) {
      if (stats.size > MAX_MEDIA_FILE_BYTES) {
        return {
          ok: true,
          path: resolved,
          kind: 'too-large',
          size: stats.size,
          modifiedAt: stats.mtimeMs,
          error: `文件超过内置预览大小上限（${MAX_MEDIA_FILE_MEGABYTES} MB），请使用外部方式打开`
        }
      }

      const mediaBuffer = await fs.readFile(resolved)
      return {
        ok: true,
        path: resolved,
        kind: mediaFormat.kind,
        data: toArrayBuffer(mediaBuffer),
        mimeType: mediaFormat.mimeType,
        size: mediaBuffer.length,
        modifiedAt: stats.mtimeMs
      }
    }

    if (stats.size > MAX_EDITABLE_FILE_BYTES) {
      return {
        ok: true,
        path: resolved,
        kind: 'too-large',
        size: stats.size,
        modifiedAt: stats.mtimeMs,
        error: '文件超过内置文本查看大小上限（4 MB），请使用外部方式打开'
      }
    }

    const buffer = await fs.readFile(resolved)
    const { content, binary } = decodeTextBuffer(buffer)
    if (binary) {
      return {
        ok: true,
        path: resolved,
        kind: 'binary',
        size: buffer.length,
        modifiedAt: stats.mtimeMs
      }
    }
    return {
      ok: true,
      path: resolved,
      kind: 'text',
      content,
      size: buffer.length,
      modifiedAt: stats.mtimeMs
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

async function writeLocalFile(
  rawPath: string,
  content: string,
  baseDir?: string
): Promise<WriteLocalFileResult> {
  let resolved = ''
  try {
    if (typeof content !== 'string') {
      return { ok: false, error: '写入内容格式无效' }
    }
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      return { ok: false, path: resolved, error: '目标是目录，无法写入' }
    }
    await fs.writeFile(resolved, content, 'utf8')
    const nextStats = await fs.stat(resolved)
    return {
      ok: true,
      path: resolved,
      size: nextStats.size,
      modifiedAt: nextStats.mtimeMs
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

async function openLocalPathExternal(
  rawPath: string,
  baseDir?: string
): Promise<OpenLocalPathResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    await fs.access(resolved)
    const openError = await shell.openPath(resolved)
    if (openError) {
      return { ok: false, path: resolved, error: `无法调用系统应用打开：${openError}` }
    }
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

async function revealLocalPath(
  rawPath: string,
  baseDir?: string
): Promise<OpenLocalPathResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      const openError = await shell.openPath(resolved)
      if (openError) {
        return { ok: false, path: resolved, error: `无法调用系统文件管理器：${openError}` }
      }
      return { ok: true, path: resolved }
    }
    shell.showItemInFolder(resolved)
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export function registerIpcHandlers(
  db: GGTermDatabase,
  runtime: AgentRuntime,
  subAgentManager: SubAgentManager,
  sshManager: SshManager,
  getWindow: () => BrowserWindow | null
): void {
  const API_KEY_SECRET = 'model_api_key'

  const readStoredApiKey = (): string => {
    const stored = db.getSecret(API_KEY_SECRET)
    if (!stored) return ''
    try {
      if (stored.startsWith('safe:')) {
        if (!safeStorage.isEncryptionAvailable()) return ''
        return safeStorage.decryptString(Buffer.from(stored.slice(5), 'base64'))
      }
      if (stored.startsWith('plain:')) {
        return Buffer.from(stored.slice(6), 'base64').toString('utf8')
      }
    } catch {
      return ''
    }
    return ''
  }

  const saveStoredApiKey = (apiKey: string): void => {
    const normalized = apiKey.trim()
    if (!normalized) {
      db.saveSecret(API_KEY_SECRET, null)
      return
    }
    const stored = safeStorage.isEncryptionAvailable()
      ? `safe:${safeStorage.encryptString(normalized).toString('base64')}`
      : `plain:${Buffer.from(normalized, 'utf8').toString('base64')}`
    db.saveSecret(API_KEY_SECRET, stored)
  }

  const coalescer = new IpcDeltaCoalescer((chunks: StreamCoalescedChunk[]) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    for (const chunk of chunks) {
      win.webContents.send(IPC_CHANNELS.STREAM_DELTA, chunk)
    }
  })

  const sendPartUpdate = (update: StreamPartUpdate): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.STREAM_PART_UPDATE, update)
  }

  const sendStreamDone = (event: StreamDoneEvent): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.STREAM_DONE, event)
  }

  const sendAuditUpdate = (entry: AuditLogEntry): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.AUDIT_LOG_UPDATE, entry)
  }

  const resolveRuntimeModel = (
    settings: AppSettings,
    requestedModelId: string
  ): {
    baseURL: string
    modelId: string
    providerName?: string
    reasoningEfforts?: ReasoningEffort[]
  } => {
    const discovered = settings.discoveredModels ?? []
    const findModel = (id: string) =>
      discovered.find((model) => model.id === id) ??
      discovered.find((model) => model.modelId === id)
    const target =
      findModel(requestedModelId) ??
      findModel(settings.selectedModelId) ??
      discovered[0]

    if (target) {
      return {
        baseURL: target.baseURL || settings.apiBaseURL,
        modelId: target.modelId,
        providerName: target.providerName,
        ...(target.reasoningEfforts?.length
          ? { reasoningEfforts: target.reasoningEfforts }
          : {})
      }
    }

    const fallbackModelId = (requestedModelId || settings.selectedModelId || '').replace(
      /^remote:/,
      ''
    )
    return {
      baseURL: settings.apiBaseURL,
      modelId: fallbackModelId
    }
  }

  subAgentManager.subscribe((run) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.SUBAGENT_UPDATE, run)
    }
  })

  ipcMain.handle(IPC_CHANNELS.APP_BOOTSTRAP, (): BootstrapPayload => {
    const settings: AppSettings = {
      ...db.getSettings(),
      apiKeyConfigured: Boolean(readStoredApiKey())
    }
    const existingHosts = db.listHosts()

    if (settings.autoArchiveInactiveDays > 0) {
      const cutoff = Date.now() - settings.autoArchiveInactiveDays * 86_400_000
      db.archiveInactiveThreads(cutoff)
    }

    const threads = db.listThreads()
    const messagesByThread: Record<string, ChatMessage[]> = {}
    for (const thread of threads) {
      messagesByThread[thread.id] = db.listMessagesByThread(thread.id)
    }

    return {
      projects: db.listProjects(),
      hosts: existingHosts,
      folders: db.listFolders(),
      threads,
      messagesByThread,
      subAgents: db.listSubAgents(),
      auditLogs: db.listAuditLogs(),
      metricsByHost: {},
      settings,
      models: []
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_UPDATE,
    (_event, patch: Partial<AppSettings> & { apiKey?: string }): AppSettings => {
      const { apiKey, ...rest } = patch
      const currentSettings = db.getSettings()
      const normalizedKey = apiKey?.trim() ?? ''
      if (apiKey !== undefined) {
        saveStoredApiKey(normalizedKey)
      }
      const endpointChanged =
        rest.apiBaseURL !== undefined && rest.apiBaseURL !== currentSettings.apiBaseURL
      const nextPatch: Partial<AppSettings> = {
        ...rest,
        ...(endpointChanged && rest.discoveredModels === undefined
          ? { discoveredModels: [] }
          : {}),
        apiKeyConfigured:
          apiKey !== undefined ? normalizedKey.length > 0 : Boolean(readStoredApiKey())
      }
      if (rest.theme) {
        nativeTheme.themeSource = rest.theme
      }
      return db.saveSettings(nextPatch)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.MODELS_DISCOVER,
    async (_event, input: DiscoverModelsInput): Promise<ModelDiscoveryResult> => {
      const providedKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : ''
      return discoverAvailableModels({
        apiBaseURL: typeof input?.apiBaseURL === 'string' ? input.apiBaseURL : '',
        apiKey: providedKey || readStoredApiKey()
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, (_event, input: CreateProjectInput): ProjectRecord => {
    const now = Date.now()
    const record: ProjectRecord = {
      id: `proj-${randomUUID().slice(0, 8)}`,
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
    return db.insertProject(record)
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_UPDATE,
    (_event, projectId: string, patch: Partial<CreateProjectInput>) => {
      return db.updateProject(projectId, patch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.PROJECT_DELETE, (_event, projectId: string) => {
    return { deleted: db.deleteProject(projectId) }
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_TOGGLE_PIN, (_event, projectId: string) => {
    return db.toggleProjectPin(projectId)
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_SET_ARCHIVED,
    (_event, projectId: string, archived: boolean) => {
      return db.setProjectArchived(projectId, archived)
    }
  )

  ipcMain.handle(IPC_CHANNELS.DIALOG_PICK_DIRECTORY, async () => {
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0] ?? null
  })

  ipcMain.handle(
    IPC_CHANNELS.FILE_LIST_DIRECTORY,
    (_event, targetPath: string, baseDir?: string) => listLocalDirectory(targetPath, baseDir)
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_READ,
    (_event, targetPath: string, baseDir?: string) => readLocalFile(targetPath, baseDir)
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_WRITE,
    (_event, targetPath: string, content: string, baseDir?: string) =>
      writeLocalFile(targetPath, content, baseDir)
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_OPEN_EXTERNAL,
    (_event, targetPath: string, baseDir?: string) =>
      openLocalPathExternal(targetPath, baseDir)
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_REVEAL,
    (_event, targetPath: string, baseDir?: string) => revealLocalPath(targetPath, baseDir)
  )

  ipcMain.handle(IPC_CHANNELS.HOST_CREATE, (_event, input: CreateHostInput): HostRecord => {
    const now = Date.now()
    const record: HostRecord = {
      id: `host-${randomUUID().slice(0, 8)}`,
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
    return db.insertHost(record)
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_UPDATE,
    (_event, hostId: string, patch: Partial<CreateHostInput>) => {
      return db.updateHost(hostId, patch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.HOST_DELETE, (_event, hostId: string) => {
    return { deleted: db.deleteHost(hostId) }
  })

  ipcMain.handle(IPC_CHANNELS.HOST_TOGGLE_PIN, (_event, hostId: string) => {
    return db.toggleHostPin(hostId)
  })

  ipcMain.handle(IPC_CHANNELS.HOST_TOUCH, (_event, hostId: string) => {
    return db.touchHost(hostId)
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_MOVE_FOLDER,
    (_event, hostId: string, folderId: string | null) => {
      return db.moveHostFolder(hostId, folderId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_TEST_CONNECTION,
    (_event, input: TestHostConnectionInput) => {
      return sshManager.testConnection(input)
    }
  )

  ipcMain.handle(IPC_CHANNELS.FOLDER_CREATE, (_event, input: CreateFolderInput): HostFolder => {
    const now = Date.now()
    const folder: HostFolder = {
      id: `folder-${randomUUID().slice(0, 8)}`,
      name: input.name.trim(),
      parentId: input.parentId,
      createdAt: now,
      updatedAt: now
    }
    return db.insertFolder(folder)
  })

  ipcMain.handle(IPC_CHANNELS.FOLDER_DELETE, (_event, folderId: string) => {
    return { deleted: db.deleteFolder(folderId) }
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_CREATE,
    (
      _event,
      options: {
        projectId?: string | null
        localDirs: string[]
        hostIds: string[]
        title?: string
        modelId?: string
        reasoningEffort?: ReasoningEffort
      }
    ): ThreadRecord => {
      const now = Date.now()
      const settings = db.getSettings()
      const requestedModelId = options.modelId?.trim() || settings.selectedModelId
      const selectedModel = settings.discoveredModels.find(
        (model) => model.id === requestedModelId || model.modelId === requestedModelId
      )
      const storedModelId = selectedModel?.id ?? requestedModelId
      const reasoningEffort = resolveReasoningEffortForModel(
        selectedModel,
        options.reasoningEffort ?? settings.reasoningEffort
      )
      const thread: ThreadRecord = {
        id: `thread-${randomUUID().slice(0, 8)}`,
        title: options.title?.trim() || '临时对话',
        projectId: options.projectId ?? null,
        localDirs: options.localDirs ?? [],
        hostIds: options.hostIds ?? [],
        modelId: storedModelId,
        reasoningEffort,
        isPinned: false,
        isSample: false,
        activeSubAgentCount: 0,
        createdAt: now,
        updatedAt: now
      }
      return db.insertThread(thread)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_UPDATE,
    (_event, threadId: string, patch: UpdateThreadPatch) => {
      return db.updateThread(threadId, patch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.THREAD_FORK, (_event, threadId: string) => {
    const source = db.listThreads().find((t) => t.id === threadId)
    if (!source) return null
    const now = Date.now()
    const forkedThread: ThreadRecord = {
      ...source,
      id: `thread-${randomUUID().slice(0, 8)}`,
      title: `${source.title} (分支)`,
      isPinned: false,
      isUnread: false,
      isArchived: false,
      isSample: false,
      activeSubAgentCount: 0,
      createdAt: now,
      updatedAt: now
    }
    db.insertThread(forkedThread)
    const sourceMessages = db.listMessagesByThread(threadId)
    const forkedMessages: ChatMessage[] = sourceMessages.map((msg, idx) => {
      const cloned: ChatMessage = {
        ...msg,
        id: `msg-${randomUUID().slice(0, 8)}`,
        threadId: forkedThread.id,
        createdAt: now + idx + 1
      }
      db.upsertMessage(cloned)
      return cloned
    })
    return { thread: forkedThread, messages: forkedMessages }
  })

  ipcMain.handle(IPC_CHANNELS.THREAD_DELETE, (_event, threadId: string) => {
    return { deleted: db.deleteThread(threadId) }
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_SEND_MESSAGE,
    (_event, input: SendMessageInput): SendMessageResult => {
      const now = Date.now()
      const userMessage: ChatMessage = {
        id: `msg-${randomUUID().slice(0, 8)}`,
        threadId: input.threadId,
        role: 'user',
        createdAt: now,
        parts: [{ id: `part-${randomUUID().slice(0, 8)}`, type: 'text', text: input.content }]
      }
      db.upsertMessage(userMessage)

      const settings = db.getSettings()
      const apiKey = readStoredApiKey().trim()
      const shouldRun = Boolean(apiKey && settings.apiBaseURL.trim())

      const partId = `part-${randomUUID().slice(0, 8)}`
      const assistantMessage: ChatMessage = shouldRun
        ? {
            id: `msg-${randomUUID().slice(0, 8)}`,
            threadId: input.threadId,
            role: 'assistant',
            createdAt: now + 1,
            parts: [],
            isStreaming: true
          }
        : {
            id: `msg-${randomUUID().slice(0, 8)}`,
            threadId: input.threadId,
            role: 'assistant',
            createdAt: now + 1,
            isStreaming: false,
            parts: [
              {
                id: partId,
                type: 'text',
                text: '当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。'
              }
            ]
          }
      db.upsertMessage(assistantMessage)

      return { userMessage, assistantMessage, shouldRun }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_RUN_AGENT,
    (_event, input: RunAgentInput): { started: boolean; error?: string } => {
      const thread = db.listThreads().find((item) => item.id === input.threadId)
      if (!thread) {
        return { started: false, error: '会话不存在' }
      }

      const existingMessages = db.listMessagesByThread(input.threadId)
      const assistantMessage = existingMessages.find((msg) => msg.id === input.assistantMessageId)
      if (!assistantMessage || assistantMessage.role !== 'assistant') {
        return { started: false, error: '目标助手消息不存在' }
      }

      const finishWithError = (message: string) => {
        const current = db
          .listMessagesByThread(input.threadId)
          .find((msg) => msg.id === input.assistantMessageId) ?? assistantMessage
        const errorPart: MessagePart = {
          id: `part-error-${randomUUID().slice(0, 8)}`,
          type: 'text',
          text: `> Agent 执行失败：${message}`
        }
        const hasSameError = current.parts.some(
          (part) => part.type === 'text' && part.text === errorPart.text
        )
        const nextParts = hasSameError ? current.parts : [...current.parts, errorPart]
        db.upsertMessage({ ...current, parts: nextParts, isStreaming: false })
        if (!hasSameError) {
          sendPartUpdate({
            threadId: input.threadId,
            messageId: assistantMessage.id,
            part: errorPart
          })
        }
        sendStreamDone({ threadId: input.threadId, messageId: assistantMessage.id })
      }

      const settings = db.getSettings()
      const apiKey = readStoredApiKey().trim()
      if (!apiKey || !settings.apiBaseURL.trim()) {
        finishWithError('尚未配置模型接口地址或 API Key')
        return { started: false, error: '尚未配置模型接口地址或 API Key' }
      }

      const runtimeModel = resolveRuntimeModel(
        settings,
        input.modelId || thread.modelId || settings.selectedModelId
      )
      if (!runtimeModel.modelId) {
        finishWithError('当前没有可用模型，请先在「设置 → 模型与接口」中扫描并选择模型')
        return { started: false, error: '当前没有可用模型' }
      }

      const hostsById = new Map(db.listHosts().map((host) => [host.id, host]))
      const scopedHosts = input.hostIds
        .map((hostId) => hostsById.get(hostId))
        .filter((host): host is HostRecord => Boolean(host))
      const history = db.listMessagesByThread(input.threadId)
      const requestedReasoningEffort = normalizeReasoningEffort(
        input.reasoningEffort ?? thread.reasoningEffort ?? settings.reasoningEffort
      )
      const reasoningEffort = resolveReasoningEffortForModel(
        runtimeModel,
        requestedReasoningEffort
      )

      setImmediate(() => {
        void (async () => {
          try {
            const parts = await runtime.run({
              threadId: input.threadId,
              messageId: input.assistantMessageId,
              config: {
                baseURL: runtimeModel.baseURL,
                apiKey,
                modelId: runtimeModel.modelId,
                providerName: runtimeModel.providerName
              },
              reasoningEffort,
              approvalPolicy: input.approvalPolicy,
              localDirs: input.localDirs,
              hosts: scopedHosts,
              history,
              onDelta: (kind, partId, delta) => {
                coalescer.push({
                  threadId: input.threadId,
                  messageId: input.assistantMessageId,
                  partId,
                  kind,
                  delta
                })
              },
              onPartUpdate: (part, snapshot) => {
                coalescer.flush()
                const current = db
                  .listMessagesByThread(input.threadId)
                  .find((msg) => msg.id === input.assistantMessageId)
                db.upsertMessage({
                  ...(current ?? assistantMessage),
                  parts: [...snapshot],
                  isStreaming: true
                })
                sendPartUpdate({
                  threadId: input.threadId,
                  messageId: input.assistantMessageId,
                  part
                })
              },
              onAuditUpdate: (entry) => {
                db.insertAuditLog(entry)
                sendAuditUpdate(entry)
              }
            })

            coalescer.flush()
            db.upsertMessage({
              ...assistantMessage,
              parts,
              isStreaming: false
            })
            sendStreamDone({
              threadId: input.threadId,
              messageId: input.assistantMessageId
            })
          } catch (error) {
            coalescer.flush()
            finishWithError(error instanceof Error ? error.message : '未知错误')
          }
        })()
      })

      return { started: true }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.APPROVAL_DECIDE,
    (_event, input: ApprovalDecisionInput): ApprovalDecisionResult => {
      const decision = input.decision === 'approve' ? 'approved' : 'rejected'
      const context = runtime.decideApproval(input.toolCallId, decision, {
        threadId: input.threadId,
        messageId: input.messageId
      })
      if (!context) {
        return {
          accepted: false,
          status: decision,
          summary: '审批请求不存在或已处理'
        }
      }
      return {
        accepted: true,
        status: decision,
        summary: decision === 'approved' ? '已批准，正在后台执行' : '已拒绝本次操作'
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, (_event, runId: string) => {
    return subAgentManager.togglePause(runId)
  })

  ipcMain.on('ggterm:theme:native', (_event, mode: ThemeMode) => {
    nativeTheme.themeSource = mode
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_MINIMIZE, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_CLOSE, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_TOGGLE_FULLSCREEN, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    win.setFullScreen(!win.isFullScreen())
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_IS_MAXIMIZED, (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
  })

  ipcMain.on(IPC_CHANNELS.APP_QUIT, () => {
    app.quit()
  })

  ipcMain.on(IPC_CHANNELS.EDIT_ACTION, (event, action: EditAction) => {
    const contents = event.sender
    switch (action) {
      case 'undo':
        contents.undo()
        break
      case 'redo':
        contents.redo()
        break
      case 'cut':
        contents.cut()
        break
      case 'copy':
        contents.copy()
        break
      case 'paste':
        contents.paste()
        break
      case 'select-all':
        contents.selectAll()
        break
    }
  })
}
