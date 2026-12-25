import { translate } from '@shared/i18n'
import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { TextDecoder } from 'node:util'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, safeStorage } from 'electron'
import { rejectionSummary } from '@shared/approval-policy'
import { getApiKeyValidationError } from '@shared/api-key'
import { normalizeBrowserPasswordDisabledOrigins } from '@shared/browser-credentials'
import { normalizeCommandBlacklist } from '@shared/command-blacklist'
import { errorMessage } from '@shared/error-message'
import {
  IPC_CHANNELS,
  type AbortAgentInput,
  type AgentAbortResult,
  type ApprovalDecisionInput,
  type ApprovalDecisionResult,
  type AuditLogListQuery,
  type AuditLogListResult,
  type AuditLogOutputResult,
  type AuditLogOutputSearchInput,
  type AuditLogOutputSearchResult,
  type BrowserCredentialDeleteResult,
  type BrowserCredentialMutationResult,
  type BrowserClearCacheResult,
  type BrowserRegisterViewInput,
  type CreateFolderInput,
  type CreatePortForwardInput,
  type CreateHostInput,
  type CreateProjectInput,
  type CreateThreadInput,
  type ComposerPredictCancelInput,
  type ComposerPredictInput,
  type ComposerPredictResult,
  type ContextUsageQuery,
  type DataChangedScope,
  type EditAndResendMessageInput,
  type EditAndResendMessageResult,
  type EditAction,
  type ExecSessionViewResult,
  type FetchUrlTitleResult,
  type HostAssetsEncryptedImportInput,
  type HostAssetsEncryptedImportResult,
  type HostAssetsExportInput,
  type HostAssetsExportResult,
  type HostAssetsPickEncryptedResult,
  type HostMetricsSampleInput,
  type LocalOpenRequestEvent,
  type MoveHostsToFolderInput,
  type PortForwardCloseResult,
  type PortForwardCreateResult,
  type MoveThreadsToProjectInput,
  type ReadRemoteFileInput,
  type ReadRemoteFileResult,
  type SaveBrowserCredentialInput,
  type SecretResponseInput,
  type SecretResponseResult,
  type TurnUpdate,
  type SendMessageInput,
  type SendMessageResult,
  type ShellLocalStartInput,
  type ShellLatencyResult,
  type ShellResizeInput,
  type ShellRemoteStartInput,
  type ShellSessionInput,
  type ShellSessionResult,
  type ShellStartResult,
  type ShellWriteInput,
  type SubAgentUserMessageInput,
  type SubAgentUserMessageResult,
  type TestHostConnectionInput,
  type ThreadExportResult,
  type UpdateAgentApprovalPolicyInput,
  type UpdateThreadPatch,
  type UserChoiceResponseInput,
  type UserChoiceResponseResult
} from '@shared/ipc'
import {
  buildTurnDirectiveLines,
  formatFallbackUrlTitle,
  parseComposerInput,
  parseStandaloneUrl,
  sanitizeUrlMentionTitle,
  validateProjectCustomCommands
} from '@shared/composer-directives'
import {
  createFolderRecord,
  createHostRecord,
  createProjectRecord,
  createThreadRecord
} from '@shared/records'
import { resolveModelPreset } from '@shared/model-selection'
import { resolveModelContextWindow } from '@shared/context-window'
import { getHostIdsWithJumpDependencies } from '@shared/host-utils'
import { getLocalFileMediaFormat } from '@shared/local-file-format'
import { discoverAvailableModels } from '@shared/model-discovery'
import { getSshFailure } from '@shared/ssh-errors'
import {
  normalizeReasoningEffort,
  resolveFastReasoningEffortForModel,
  resolveReasoningEffortForModel
} from '@shared/reasoning-effort'
import { isUserStoppedAssistantMessage } from '@shared/streaming'
import { getNextScheduledRunAt } from '@shared/scheduled-tasks'
import type { AppUpdateCheckOptions } from '@shared/update'
import type {
  AppSettings,
  AuditLogEntry,
  BootstrapPayload,
  ChatMessage,
  DiscoverModelsInput,
  HostFolder,
  HostRecord,
  ImageAttachmentInput,
  InteractiveShellSessionSummary,
  McpServerConfig,
  MessagePart,
  PendingMessageAction,
  ModelDiscoveryResult,
  ProjectRecord,
  ReasoningEffort,
  SessionResourceAuthorization,
  ScheduledTask,
  SkillCreateInput,
  SkillUpdateInput,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
  SubAgentRun,
  ThemeMode,
  ThreadRecord
} from '@shared/types'
import type { AgentRuntime } from '../agent/runtime'
import { aiDebugStore } from '../agent/ai-debug-store'
import { ThreadTurns } from '../agent/thread-turns'
import { installMacApplicationMenu } from '../application-menu'
import { setLanguage } from '@shared/i18n'
import {
  findFastPredictionModelPreset,
  predictNextUserMessage,
  selectComposerPredictionText
} from '../agent/composer-prediction'
import {
  deriveFallbackThreadTitle,
  isSlashCommandThreadTitle,
  isThreadTitleGenerationFailure,
  summarizeThreadTitle
} from '../agent/thread-title'
import type { SubAgentManager, SubAgentParentContext } from '../agent/subagent-manager'
import {
  browserOwnerKeyForThread,
  type BrowserController
} from '../browser/browser-controller'
import { BrowserCredentialStore } from '../browser/browser-credentials'
import { clearBrowserCache, type BrowserDownloadTracker } from '../browser/browser-session'
import type { GGTermDatabase } from '../db/database'
import { getSessionTempDir, removeSessionTempDir } from '../local/default-workspace'
import {
  buildThreadExportBundle,
  buildThreadExportFileName
} from '../thread-export'
import {
  createEncryptedHostAssetsFile,
  HOST_ASSETS_EXPORT_VERSION
} from '../local/host-assets-export'
import {
  HOST_ASSETS_IMPORT_EXTENSION,
  hostAssetsImportFileKey,
  readEncryptedHostAssetsFile
} from '../local/host-assets-import'
import type { ManagedShellSession, ShellSessionOutput } from '../shell/types'
import { sanitizeTerminalOutput } from '../shell/session-buffer'
import { collectBackgroundTasks } from '../shell/background-tasks'
import {
  inspectLocalPaths,
  listLocalDirectory,
  openLocalPathExternal,
  readLocalFile,
  revealLocalPath,
  toArrayBuffer,
  writeLocalFile
} from '../local/local-files'
import type { LocalShellManager } from '../local/local-shell-manager'
import { testMcpServerConnection, type McpClientManager } from '../plugins/mcp-client-manager'
import type { McpGatewayServer } from '../plugins/mcp-gateway'
import {
  createManagedSkill,
  normalizeSkillReferencesForStorage,
  readManagedSkill,
  scanSkills,
  updateManagedSkill
} from '../plugins/skills'
import { HostMetricsCollector } from '../ssh/host-metrics'
import type { SshManager, SshSftpReadResult } from '../ssh/ssh-manager'
import type { PortForwardManager } from '../ssh/port-forward-manager'
import {
  checkForAppUpdate,
  downloadAppUpdate,
  getAppUpdateState,
  installAppUpdate,
  subscribeAppUpdateState
} from '../update/app-updater'
import { IpcDeltaCoalescer } from './delta-coalescer'

const MAX_URL_TITLE_BYTES = 65_536
const URL_TITLE_TIMEOUT_MS = 4_000
const MAX_MESSAGE_IMAGE_COUNT = 6
const MAX_MESSAGE_IMAGE_BASE64_CHARS = 16 * 1024 * 1024
const MAX_REMOTE_PREVIEW_BYTES = 4 * 1024 * 1024
const ALLOWED_MESSAGE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp'
])

function createUserImageParts(
  images: readonly ImageAttachmentInput[] | undefined
): Array<Extract<MessagePart, { type: 'image' }>> {
  if (!Array.isArray(images)) return []
  return images
    .filter(
      (image) =>
        image &&
        typeof image.data === 'string' &&
        image.data.length > 0 &&
        image.data.length <= MAX_MESSAGE_IMAGE_BASE64_CHARS &&
        typeof image.mediaType === 'string' &&
        ALLOWED_MESSAGE_IMAGE_TYPES.has(image.mediaType.toLowerCase())
    )
    .slice(0, MAX_MESSAGE_IMAGE_COUNT)
    .map((image) => ({
      id: `part-${randomUUID().slice(0, 8)}`,
      type: 'image',
      data: image.data,
      mediaType: image.mediaType.toLowerCase(),
      ...(typeof image.name === 'string' && image.name.trim()
        ? { name: image.name.trim().slice(0, 120) }
        : {})
    }))
}

function getMessageTextContent(message: ChatMessage): string {
  return message.parts
    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim()
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
}

function extractHtmlTitle(html: string): string | null {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch?.[1]) {
    const decoded = decodeHtmlEntities(titleMatch[1]).trim()
    if (decoded) return decoded
  }
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)
  if (ogMatch?.[1]) {
    const decoded = decodeHtmlEntities(ogMatch[1]).trim()
    if (decoded) return decoded
  }
  return null
}

async function fetchUrlPageTitle(rawUrl: string): Promise<FetchUrlTitleResult> {
  const normalized = parseStandaloneUrl(rawUrl)
  if (!normalized) {
    return { ok: false, url: rawUrl, title: formatFallbackUrlTitle(rawUrl) }
  }
  const fallback = formatFallbackUrlTitle(normalized)
  try {
    const response = await fetch(normalized, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(URL_TITLE_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 GGTerm/2.0',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'
      }
    })
    if (!response.ok) {
      return { ok: false, url: normalized, title: fallback }
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
      return { ok: false, url: normalized, title: fallback }
    }

    const reader = response.body?.getReader()
    if (!reader) {
      return { ok: false, url: normalized, title: fallback }
    }

    const decoder = new TextDecoder('utf-8', { fatal: false })
    let html = ''
    let totalBytes = 0
    while (totalBytes < MAX_URL_TITLE_BYTES) {
      const { value, done } = await reader.read()
      if (done || !value) break
      totalBytes += value.byteLength
      html += decoder.decode(value, { stream: true })
      if (/<\/title>/i.test(html) || /<\/head>/i.test(html)) {
        void reader.cancel().catch(() => {})
        break
      }
    }
    html += decoder.decode()
    const rawTitle = extractHtmlTitle(html)
    if (!rawTitle) {
      return { ok: false, url: normalized, title: fallback }
    }
    return {
      ok: true,
      url: normalized,
      title: sanitizeUrlMentionTitle(rawTitle, normalized)
    }
  } catch {
    return { ok: false, url: normalized, title: fallback }
  }
}

export function registerIpcHandlers(
  db: GGTermDatabase,
  runtime: AgentRuntime,
  subAgentManager: SubAgentManager,
  sshManager: SshManager,
  localShellManager: LocalShellManager,
  browserController: BrowserController,
  browserDownloads: BrowserDownloadTracker,
  getWindow: () => BrowserWindow | null,
  mcpClientManager: McpClientManager,
  mcpGateway: McpGatewayServer,
  portForwardManager: PortForwardManager
): void {
  const API_KEY_SECRET = 'model_api_key'
  const metricsCollector = new HostMetricsCollector()
  const browserCredentials = new BrowserCredentialStore(db)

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
    const validationError = getApiKeyValidationError(normalized)
    if (validationError) throw new Error(validationError)
    const stored = safeStorage.isEncryptionAvailable()
      ? `safe:${safeStorage.encryptString(normalized).toString('base64')}`
      : `plain:${Buffer.from(normalized, 'utf8').toString('base64')}`
    db.saveSecret(API_KEY_SECRET, stored)
  }

  const sendToWindow = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(channel, payload)
  }

  subscribeAppUpdateState((state) => {
    sendToWindow(IPC_CHANNELS.APP_UPDATE_STATE, state)
  })

  ipcMain.handle(IPC_CHANNELS.APP_UPDATE_GET_STATE, () => getAppUpdateState())
  ipcMain.handle(
    IPC_CHANNELS.APP_UPDATE_CHECK,
    (_event, options?: AppUpdateCheckOptions) => {
      const silent = Boolean(options && typeof options === 'object' && options.silent)
      return checkForAppUpdate(silent ? { silent: true } : {})
    }
  )
  ipcMain.handle(IPC_CHANNELS.APP_UPDATE_DOWNLOAD, () => downloadAppUpdate())
  ipcMain.handle(IPC_CHANNELS.APP_UPDATE_INSTALL, () => installAppUpdate())

  const coalescer = new IpcDeltaCoalescer((chunks: StreamCoalescedChunk[]) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    for (const chunk of chunks) {
      win.webContents.send(IPC_CHANNELS.STREAM_DELTA, chunk)
    }
  })

  const sendPartUpdate = (update: StreamPartUpdate): void =>
    sendToWindow(IPC_CHANNELS.STREAM_PART_UPDATE, update)

  const scheduledThreadToTask = new Map<string, string>()

  const patchScheduledTask = (taskId: string, patch: Partial<ScheduledTask>): ScheduledTask | null => {
    const settings = db.getSettings()
    const current = settings.scheduledTasks.find((item) => item.id === taskId)
    if (!current) return null
    const updated: ScheduledTask = { ...current, ...patch, updatedAt: Date.now() }
    db.saveSettings({
      scheduledTasks: settings.scheduledTasks.map((item) => item.id === taskId ? updated : item)
    })
    sendDataChanged('all')
    return updated
  }

  const notifyScheduledTaskResult = (
    task: ScheduledTask,
    status: 'completed' | 'failed',
    error?: string
  ): void => {
    if (task.notification === 'never') return
    if (task.notification === 'important' && status === 'completed') return
    if (!Notification.isSupported()) return
    const title = status === 'completed' ? translate("计划任务已完成") : translate("计划任务执行失败")
    const body = status === 'completed'
      ? task.name
      : task.name + (error ? translate("：{0}", { 0: error }) : '')
    new Notification({ title: 'GGTerm2 · ' + title, body }).show()
  }

  const sendStreamDone = (event: StreamDoneEvent): void => {
    sendToWindow(IPC_CHANNELS.STREAM_DONE, event)
    const taskId = scheduledThreadToTask.get(event.threadId)
    if (!taskId) return
    scheduledThreadToTask.delete(event.threadId)
    const task = db.getSettings().scheduledTasks.find((item) => item.id === taskId)
    patchScheduledTask(taskId, {
      lastRunStatus: 'completed',
      lastRunError: undefined
    })
    if (task) notifyScheduledTaskResult(task, 'completed')
  }

  const toUiAuditLogEntry = (entry: AuditLogEntry): AuditLogEntry => {
    const { output: _output, outputCompressed: _outputCompressed, ...rest } = entry
    return rest
  }

  const sendAuditUpdate = (entry: AuditLogEntry): void =>
    sendToWindow(IPC_CHANNELS.AUDIT_LOG_UPDATE, toUiAuditLogEntry(entry))

  const sendDataChanged = (scope: DataChangedScope): void =>
    sendToWindow(IPC_CHANNELS.DATA_CHANGED, scope)

  const allowedEncryptedHostAssetFiles = new Set<string>()
  const acceptEncryptedHostAssetFile = (
    filePath: string
  ): HostAssetsPickEncryptedResult => {
    const resolvedPath = resolve(filePath)
    if (extname(resolvedPath).toLowerCase() !== HOST_ASSETS_IMPORT_EXTENSION) {
      return { ok: false, error: translate("仅支持 .ggterm 加密资产文件") }
    }
    try {
      if (!statSync(resolvedPath).isFile()) {
        return { ok: false, error: translate("加密资产文件路径不是文件") }
      }
    } catch {
      return { ok: false, error: translate("无法读取加密资产文件") }
    }
    allowedEncryptedHostAssetFiles.add(hostAssetsImportFileKey(resolvedPath))
    return { ok: true, filePath: resolvedPath }
  }

  const sendThreadTitleUpdated = (thread: ThreadRecord): void =>
    sendToWindow(IPC_CHANNELS.THREAD_TITLE_UPDATED, thread)

  const sendLocalOpenRequest = (request: LocalOpenRequestEvent): void =>
    sendToWindow(IPC_CHANNELS.LOCAL_OPEN_REQUEST, request)

  const publishTurn = (threadId: string, started?: ChatMessage[]): void =>
    sendToWindow(IPC_CHANNELS.THREAD_TURN_UPDATE, {
      threadId, pending: turns.pending(threadId), started
    } satisfies TurnUpdate)
  const turns = new ThreadTurns(publishTurn)

  const getManagedShellSession = (sessionId: string) =>
    localShellManager.getShellSession(sessionId) ?? sshManager.getShellSession(sessionId)

  const clampShellWait = (value: number | undefined, fallback: number, max = 15_000): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    return Math.max(0, Math.min(max, Math.round(value)))
  }

  const clampShellMaxChars = (value: number | undefined, fallback = 120_000): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
    return Math.max(200, Math.min(250_000, Math.round(value)))
  }

  const resolveRuntimeModel = (
    settings: AppSettings,
    requestedModelId: string
  ): {
    baseURL: string
    modelId: string
    modelLabel?: string
    providerName?: string
    contextWindow: number
    reasoningEfforts?: ReasoningEffort[]
  } => {
    const target = resolveModelPreset(settings.discoveredModels, requestedModelId, settings.selectedModelId)

    if (target) {
      const context = resolveModelContextWindow(target)
      return {
        baseURL: target.baseURL || settings.apiBaseURL,
        modelId: target.modelId,
        modelLabel: target.label,
        providerName: target.providerName,
        contextWindow: context.contextWindow,
        ...(target.reasoningEfforts?.length
          ? { reasoningEfforts: target.reasoningEfforts }
          : {})
      }
    }

    const context = resolveModelContextWindow({
      contextWindow: settings.contextWindow,
      contextWindowSource: settings.contextWindowSource
    })
    const fallbackModelId = (requestedModelId || settings.selectedModelId || '').replace(
      /^remote:/,
      ''
    )
    return {
      baseURL: settings.apiBaseURL,
      modelId: fallbackModelId,
      contextWindow: context.contextWindow
    }
  }

  const buildSubAgentFallbackParentCtx = (
    run: SubAgentRun
  ): SubAgentParentContext | null => {
    const thread = db.listThreads().find((item) => item.id === run.threadId)
    if (!thread) return null
    const settings = db.getSettings()
    const apiKey = readStoredApiKey().trim()
    if (!apiKey || !settings.apiBaseURL.trim()) return null
    const runtimeModel = resolveRuntimeModel(settings, thread.modelId || settings.selectedModelId)
    if (!runtimeModel.modelId) return null
    const reasoningEffort = resolveReasoningEffortForModel(
      runtimeModel,
      normalizeReasoningEffort(thread.reasoningEffort ?? settings.reasoningEffort)
    )
    const allHosts = db.listHosts()
    const hostsById = new Map(allHosts.map((host) => [host.id, host]))
    const temporaryHostIds = runtime.approvalGate.getTemporarilyAuthorizedHostIds(run.threadId)
    const hostIds = Array.from(
      new Set([
        ...(thread.hostIds.length > 0 ? thread.hostIds : run.hostId ? [run.hostId] : []),
        ...temporaryHostIds
      ])
    )
    const hosts = getHostIdsWithJumpDependencies(allHosts, hostIds)
      .map((id) => hostsById.get(id))
      .filter((host): host is HostRecord => Boolean(host))
    const temporaryLocalDirs = runtime.approvalGate.getTemporarilyAuthorizedLocalDirs(
      run.threadId
    )
    const temporaryLocalFiles = runtime.approvalGate.getTemporarilyAuthorizedLocalFiles(
      run.threadId
    )
    const baseLocalDirs =
      thread.localDirs.length > 0 ? thread.localDirs : [getSessionTempDir(run.threadId)]
    const localDirs = Array.from(new Set([...baseLocalDirs, ...temporaryLocalDirs]))
    const localFiles = Array.from(new Set([...thread.localFiles, ...temporaryLocalFiles]))
    const parentMessage = db.listMessagesByThread(run.threadId).find((message) =>
      message.parts.some(
        (part) => part.type === 'subagent-summary' && part.runIds.includes(run.id)
      )
    )
    const parentMessageId = parentMessage?.id ?? ''
    const discovered = settings.discoveredModels?.find(
      (model) => model.modelId === runtimeModel.modelId || model.id === runtimeModel.modelId
    )

    return {
      threadId: run.threadId,
      messageId: parentMessageId,
      approvalGate: runtime.approvalGate,
      sshManager,
      localShellManager,
      browserController,
      approvalPolicy: settings.defaultApprovalPolicy,
      localDirs,
      localFiles,
      hosts,
      ...(thread.hostAccountScope ? { hostAccountScope: thread.hostAccountScope } : {}),
      modelDefaults: {
        baseURL: runtimeModel.baseURL,
        apiKey,
        modelId: runtimeModel.modelId,
        ...(discovered?.label ? { label: discovered.label } : {}),
        ...(runtimeModel.providerName ? { providerName: runtimeModel.providerName } : {}),
        reasoningEffort
      },
      upsertParentPart: (part) => {
        if (!parentMessageId) return
        const current = db
          .listMessagesByThread(run.threadId)
          .find((message) => message.id === parentMessageId)
        if (!current) return
        const index = current.parts.findIndex((item) => item.id === part.id)
        const nextParts =
          index === -1
            ? [...current.parts, part]
            : current.parts.map((item, idx) => (idx === index ? part : item))
        db.upsertMessage({ ...current, parts: nextParts })
        sendPartUpdate({ threadId: run.threadId, messageId: parentMessageId, part })
      },
      onAuditUpdate: (entry) => {
        db.insertAuditLog(entry)
        sendAuditUpdate(entry)
      },
      onDataChanged: sendDataChanged,
      onOpenLocalPathRequest: sendLocalOpenRequest
    }
  }

  const autoTitleInFlight = new Set<string>()

  const projectCustomCommands = (projectId: string | null | undefined) =>
    projectId
      ? db.listProjects().find((project) => project.id === projectId)?.customCommands ?? []
      : []
  const threadProjectCustomCommands = (threadId: string) => {
    const thread = db.listThreads().find((item) => item.id === threadId)
    return projectCustomCommands(thread?.projectId)
  }
  let titleBackfillStarted = false

  const maybeAutoSummarizeThreadTitle = async (threadId: string): Promise<void> => {
    if (autoTitleInFlight.has(threadId)) return
    const thread = db.listThreads().find((item) => item.id === threadId)
    if (!thread) return
    const projectCommands = projectCustomCommands(thread.projectId)
    const rawMessages = db.listMessagesByThread(threadId)
    const roundCount = rawMessages.filter((message) => message.role === 'user').length
    if (roundCount === 0) return
    const messages = rawMessages
      .map((message) => ({
        role: message.role,
        content: message.parts
          .filter(
            (part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text'
          )
          .map((part) => part.text)
          .join('\n')
          .trim()
      }))
      .filter((message) => message.content.length > 0)
    if (messages.length === 0) return

    if (isThreadTitleGenerationFailure(thread.title)) {
      const fallbackTitle = deriveFallbackThreadTitle(messages, projectCommands)
      if (!fallbackTitle) return
      if (thread.title === fallbackTitle) {
        db.markThreadTitleAutoRound(threadId, roundCount)
        return
      }
      const updated = db.setThreadAutoTitle(threadId, fallbackTitle, roundCount)
      if (updated) sendThreadTitleUpdated(updated)
      return
    }

    const lastMessage = rawMessages[rawMessages.length - 1]
    if (
      lastMessage?.role === 'assistant' &&
      !lastMessage.isStreaming &&
      lastMessage.parts.some(
        (part) =>
          (part.type === 'execution-badge' && part.status === 'failed') ||
          (part.type === 'approval-request' && part.status === 'rejected')
      )
    ) return
    const lastAutoRound = db.getThreadTitleAutoRound(threadId)
    const refreshCommandTitle = isSlashCommandThreadTitle(thread.title, projectCommands)
    const shouldSummarize =
      refreshCommandTitle ||
      roundCount === 1 ||
      (roundCount > 0 && roundCount % 10 === 0) ||
      lastAutoRound === 0
    if (!shouldSummarize) return
    if (lastAutoRound >= roundCount && !refreshCommandTitle) return

    autoTitleInFlight.add(threadId)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const settings = db.getSettings()
      const apiKey = readStoredApiKey().trim()
      if (!apiKey || !settings.apiBaseURL.trim()) return
      const runtimeModel = resolveRuntimeModel(settings, thread.modelId || settings.selectedModelId)
      if (!runtimeModel.modelId) return
      const reasoningEffort = resolveReasoningEffortForModel(runtimeModel, 'none')

      const controller = new AbortController()
      timer = setTimeout(() => controller.abort(), 15_000)
      const title =
        (await summarizeThreadTitle({
          messages,
          projectCommands,
          currentTitle: thread.title,
          config: {
            baseURL: runtimeModel.baseURL,
            apiKey,
            modelId: runtimeModel.modelId,
            ...(runtimeModel.providerName ? { providerName: runtimeModel.providerName } : {}),
            reasoningEffort
          },
          abortSignal: controller.signal
        })) ??
        deriveFallbackThreadTitle(messages, projectCommands)
      if (!title) return

      const currentThread = db.listThreads().find((item) => item.id === threadId)
      if (!currentThread) return
      const currentRoundCount = db
        .listMessagesByThread(threadId)
        .filter((message) => message.role === 'user').length
      if (currentRoundCount < roundCount) return
      if (currentThread.title === title) {
        db.markThreadTitleAutoRound(threadId, roundCount)
        return
      }
      const updated = db.setThreadAutoTitle(threadId, title, roundCount)
      if (updated) sendThreadTitleUpdated(updated)
    } catch {
      // Keep the existing title when automatic summarization fails.
    } finally {
      if (timer) clearTimeout(timer)
      autoTitleInFlight.delete(threadId)
    }
  }

  subAgentManager.subscribe((run) => sendToWindow(IPC_CHANNELS.SUBAGENT_UPDATE, run))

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
      const rawMessages = db.listMessagesByThread(thread.id)
      if (turns.has(thread.id)) {
        messagesByThread[thread.id] = rawMessages
        continue
      }
      const reconciled = rawMessages.map((msg) => {
        let changed = false
        const nextParts = msg.parts.map((part) => {
          if (part.type === 'context-compaction' && part.status === 'running') {
            changed = true
            return { ...part, status: 'stopped' as const }
          }
          if (
            part.type === 'approval-request' &&
            (part.status === 'pending' || part.status === 'approved') &&
            !runtime.approvalGate.isActive(part.toolCallId)
          ) {
            changed = true
            return {
              ...part,
              status: 'rejected' as const,
              resultSummary: translate("会话已中断，该审批已失效")
            }
          }
          if (
            part.type === 'user-choice-request' &&
            part.status === 'pending' &&
            !runtime.userChoiceGate.isActive(part.toolCallId)
          ) {
            changed = true
            return {
              ...part,
              status: 'cancelled' as const
            }
          }
          if (
            part.type === 'secret-request' &&
            part.status === 'pending' &&
            !runtime.secretGate.isActive(part.toolCallId)
          ) {
            changed = true
            return {
              ...part,
              status: 'expired' as const,
              settledAt: Date.now()
            }
          }
          if (
            part.type === 'execution-badge' &&
            part.status === 'running' &&
            (!part.toolCallId || !runtime.approvalGate.isActive(part.toolCallId))
          ) {
            changed = true
            return {
              ...part,
              status: 'failed' as const,
              resultSummary: translate("会话已中断，命令可能未完成")
            }
          }
          return part
        })
        const hasLivePending = nextParts.some(
          (part) =>
            (part.type === 'approval-request' &&
              (part.status === 'pending' || part.status === 'approved') &&
              runtime.approvalGate.isActive(part.toolCallId)) ||
            (part.type === 'execution-badge' &&
              part.status === 'running' &&
              Boolean(part.toolCallId) &&
              runtime.approvalGate.isActive(part.toolCallId!)) ||
            (part.type === 'user-choice-request' &&
              part.status === 'pending' &&
              runtime.userChoiceGate.isActive(part.toolCallId)) ||
            (part.type === 'secret-request' &&
              part.status === 'pending' &&
              runtime.secretGate.isActive(part.toolCallId))
        )
        const nextIsStreaming = hasLivePending ? Boolean(msg.isStreaming) : false
        const nextCompletedAt =
          !nextIsStreaming && msg.isStreaming && msg.completedAt === undefined
            ? Date.now()
            : msg.completedAt
        if (nextIsStreaming !== Boolean(msg.isStreaming)) {
          changed = true
        }
        if (nextCompletedAt !== msg.completedAt) {
          changed = true
        }
        if (!changed) return msg
        const updated: ChatMessage = {
          ...msg,
          parts: nextParts,
          isStreaming: nextIsStreaming,
          ...(nextCompletedAt !== undefined ? { completedAt: nextCompletedAt } : {})
        }
        db.upsertMessage(updated)
        return updated
      })
      messagesByThread[thread.id] = reconciled
    }

    const auditLogs = db.listAuditLogs().map((entry) => {
      const hasLiveExecSession =
        entry.status === 'running' &&
        Boolean(
          entry.sessionId &&
            (sshManager.getExecSession(entry.sessionId) ??
              localShellManager.getExecSession(entry.sessionId))
        )
      if (
        !hasLiveExecSession &&
        (entry.status === 'pending' || entry.status === 'running') &&
        (!entry.toolCallId || !runtime.approvalGate.isActive(entry.toolCallId))
      ) {
        const wasPending = entry.status === 'pending'
        const updated: AuditLogEntry = {
          ...entry,
          status: wasPending ? 'rejected' : 'failed',
          outputPreview: wasPending
            ? translate("会话已中断，该审批已失效")
            : translate("会话已中断，命令可能未完成")
        }
        db.insertAuditLog(updated)
        return updated
      }
      return entry
    })

    if (!titleBackfillStarted) {
      titleBackfillStarted = true
      const titleCandidates = threads
        .filter((thread) => {
          if (thread.isArchived) return false
          const projectCommands = projectCustomCommands(thread.projectId)
          return (
            db.getThreadTitleAutoRound(thread.id) === 0 ||
            isThreadTitleGenerationFailure(thread.title) ||
            isSlashCommandThreadTitle(thread.title, projectCommands)
          )
        })
        .slice(0, 20)
      if (titleCandidates.length > 0) {
        setTimeout(() => {
          void (async () => {
            for (const candidate of titleCandidates) {
              await maybeAutoSummarizeThreadTitle(candidate.id)
            }
          })()
        }, 900)
      }
    }

    const resourceAuthorizations: SessionResourceAuthorization[] = []
    const seenAuthorizations = new Set<string>()
    const addAuthorization = (
      threadId: string,
      kind: SessionResourceAuthorization['kind'],
      resourceId: string,
      source: SessionResourceAuthorization['source'],
      expiresAt?: number
    ) => {
      const key = `${threadId}\u0000${kind}\u0000${resourceId}`
      if (seenAuthorizations.has(key)) return
      seenAuthorizations.add(key)
      resourceAuthorizations.push({
        threadId,
        kind,
        resourceId,
        source,
        ...(expiresAt !== undefined ? { expiresAt } : {})
      })
    }

    for (const thread of threads) {
      const primaryHostIds = new Set(thread.hostIds)
      const longTermHostIds = getHostIdsWithJumpDependencies(existingHosts, primaryHostIds)
      const longTermHostIdSet = new Set(longTermHostIds)
      for (const hostId of longTermHostIds) {
        addAuthorization(
          thread.id,
          'host',
          hostId,
          primaryHostIds.has(hostId) ? 'granted' : 'jump-dependency'
        )
      }
      for (const grant of runtime.approvalGate.listTemporaryGrants(thread.id)) {
        if (grant.kind === 'host' && longTermHostIdSet.has(grant.resourceId)) continue
        if (grant.kind === 'directory' && thread.localDirs.includes(grant.resourceId)) continue
        if (grant.kind === 'file' && thread.localFiles.includes(grant.resourceId)) continue
        addAuthorization(thread.id, grant.kind, grant.resourceId, 'temporary', grant.expiresAt)
      }
      for (const dir of thread.localDirs) {
        addAuthorization(thread.id, 'directory', dir, 'granted')
      }
      for (const file of thread.localFiles) {
        addAuthorization(thread.id, 'file', file, 'granted')
      }
    }

    return {
      projects: db.listProjects(),
      hosts: existingHosts,
      folders: db.listFolders(),
      threads,
      messagesByThread,
      pendingByThread: Object.fromEntries(threads.map(t => [t.id, turns.pending(t.id)])),
      subAgents: subAgentManager.reconcileInterruptedRuns(),
      auditLogs,
      resourceAuthorizations,
      metricsByHost: metricsCollector.getCachedSnapshots(),
      settings,
      models: []
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.CONTEXT_USAGE_GET,
    (_event, query: ContextUsageQuery = {}) => runtime.getContextUsageProfile(query)
  )

  ipcMain.handle(
    IPC_CHANNELS.AUDIT_LOGS_LIST,
    (_event, query: AuditLogListQuery = {}): AuditLogListResult => {
      try {
        const page = db.listAuditLogsPage(query)
        return { ok: true, entries: page.entries, total: page.total }
      } catch (error) {
        return {
          ok: false,
          entries: [],
          total: 0,
          error: errorMessage(error) || translate("读取操作审计失败")
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AUDIT_LOG_OUTPUT_GET,
    (_event, entryId: string, maxChars?: number): AuditLogOutputResult => {
      if (typeof entryId !== 'string' || !entryId) {
        return { ok: false, error: translate("无效的 Agent 命令记录 ID") }
      }
      const output = db.getAuditLogOutput(entryId)
      if (output === null) {
        return { ok: false, error: translate("该 Agent 命令记录没有可读取的输出") }
      }
      const sanitized = sanitizeTerminalOutput(output)
      if (typeof maxChars === 'number' && Number.isFinite(maxChars)) {
        const limit = Math.max(1, Math.floor(maxChars))
        if (sanitized.length > limit) {
          return { ok: true, output: sanitized.slice(0, limit), truncated: true }
        }
      }
      return { ok: true, output: sanitized, truncated: false }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AUDIT_LOG_OUTPUT_SEARCH,
    (_event, input: AuditLogOutputSearchInput): AuditLogOutputSearchResult => {
      const query = typeof input?.query === 'string' ? input.query.trim().toLowerCase() : ''
      if (!query) return { ok: true, ids: [] }
      const scopeIds =
        Array.isArray(input.entryIds) && input.entryIds.length > 0
          ? new Set(input.entryIds.filter((id): id is string => typeof id === 'string'))
          : null
      const ids = db
        .searchAuditLogOutputs(query, {
          hostId: typeof input.hostId === 'string' ? input.hostId : undefined,
          threadId: typeof input.threadId === 'string' ? input.threadId : undefined,
          category: input.category
        })
        .filter((id) => !scopeIds || scopeIds.has(id))
      return { ok: true, ids }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AI_DEBUG_LIST,
    (_event, threadId?: string | null) =>
      aiDebugStore.listSummaries(typeof threadId === 'string' && threadId ? threadId : null)
  )
  ipcMain.handle(
    IPC_CHANNELS.AI_DEBUG_GET,
    (_event, roundId: string) =>
      typeof roundId === 'string' && roundId ? aiDebugStore.getRound(roundId) : null
  )
  ipcMain.handle(
    IPC_CHANNELS.AI_DEBUG_CLEAR,
    (_event, threadId?: string | null) => {
      aiDebugStore.clear(typeof threadId === 'string' && threadId ? threadId : null)
      return { ok: true }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_GET_API_KEY,
    () => {
      const apiKey = readStoredApiKey().trim()
      if (!apiKey) {
        return {
          ok: false,
          error: translate("未读取到已保存的 API Key，请重新输入并保存")
        }
      }
      const validationError = getApiKeyValidationError(apiKey)
      if (validationError) return { ok: false, error: validationError }
      return { ok: true, apiKey }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_UPDATE,
    async (_event, patch: Partial<AppSettings> & { apiKey?: string }): Promise<AppSettings> => {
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
      if (rest.skills !== undefined) {
        nextPatch.skills = await normalizeSkillReferencesForStorage({
          ...currentSettings,
          skills: rest.skills
        })
      }
      if (rest.commandBlacklist !== undefined) {
        nextPatch.commandBlacklist = normalizeCommandBlacklist(
          rest.commandBlacklist
        )
      }
      if (rest.browserPasswordDisabledOrigins !== undefined) {
        nextPatch.browserPasswordDisabledOrigins = normalizeBrowserPasswordDisabledOrigins(
          rest.browserPasswordDisabledOrigins
        )
      }
      if (rest.theme) {
        nativeTheme.themeSource = rest.theme
      }
      const saved = db.saveSettings(nextPatch)
      if (rest.language) {
        setLanguage(saved.language)
      }
      if (rest.language && process.platform === 'darwin') {
        installMacApplicationMenu((action) => {
          const window = getWindow()
          if (window && !window.isDestroyed()) {
            window.webContents.send(IPC_CHANNELS.APP_MENU_ACTION, action)
          }
        })
      }
      if (rest.mcpClients !== undefined) {
        mcpClientManager.syncConfigs(saved.mcpClients)
      }
      if (rest.mcpGateway !== undefined) {
        await mcpGateway.restart(saved.mcpGateway)
      }
      return saved
    }
  )

  ipcMain.handle(IPC_CHANNELS.SCHEDULED_TASKS_UPDATE, (_event, tasks: ScheduledTask[]) => {
    const current = db.getSettings().scheduledTasks
    const now = Date.now()
    const normalized = Array.isArray(tasks)
      ? tasks
          .filter((task): task is ScheduledTask => Boolean(task && typeof task.id === 'string'))
          .map((task) => ({
            ...task,
            name: task.name.trim(),
            prompt: task.prompt.trim(),
            hostIds: Array.isArray(task.hostIds) ? task.hostIds : [],
            localDirs: Array.isArray(task.localDirs) ? task.localDirs : [],
            localFiles: Array.isArray(task.localFiles) ? task.localFiles : [],
            updatedAt: now,
            createdAt: task.createdAt || now,
            lastRunAt: task.lastRunAt ?? null,
            lastRunThreadId: task.lastRunThreadId ?? null,
            lastRunStatus: task.lastRunStatus ?? 'idle',
            nextRunAt: task.enabled
              ? task.nextRunAt ?? getNextScheduledRunAt(task.schedule, now)
              : null
          }))
      : current
    const saved = db.saveSettings({ scheduledTasks: normalized })
    sendDataChanged('all')
    return saved
  })

  ipcMain.handle(IPC_CHANNELS.SCHEDULED_TASK_RUN, (_event, taskId: string) => {
    return runScheduledTask(taskId)
  })

  const scheduledTaskTimer = setInterval(() => {
    const now = Date.now()
    for (const task of db.getSettings().scheduledTasks) {
      if (!task.enabled || !task.nextRunAt || task.nextRunAt > now) continue
      if (task.lastRunStatus === 'running') continue
      try {
        runScheduledTask(task.id)
      } catch (error) {
        const message = errorMessage(error)
        patchScheduledTask(task.id, {
          lastRunStatus: 'failed',
          lastRunError: message,
          nextRunAt: getNextScheduledRunAt(task.schedule, now)
        })
        notifyScheduledTaskResult(task, 'failed', message)
      }
    }
  }, 15_000)
  scheduledTaskTimer.unref?.()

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

  ipcMain.handle(IPC_CHANNELS.SKILLS_SCAN, () => scanSkills(db.getSettings()))

  ipcMain.handle(
    IPC_CHANNELS.SKILL_CREATE,
    (_event, input: SkillCreateInput) => createManagedSkill(input)
  )

  ipcMain.handle(
    IPC_CHANNELS.SKILL_UPDATE,
    (_event, input: SkillUpdateInput) => updateManagedSkill(input)
  )

  ipcMain.handle(IPC_CHANNELS.SKILL_READ, (_event, skillPath: string) =>
    readManagedSkill(skillPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.MCP_SERVER_TEST,
    (_event, config: McpServerConfig) => testMcpServerConnection(config)
  )

  ipcMain.handle(IPC_CHANNELS.MCP_GATEWAY_STATUS, () => mcpGateway.getStatus())

  ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, (_event, input: CreateProjectInput): ProjectRecord => {
    const commandError = validateProjectCustomCommands(input.customCommands ?? [])
    if (commandError) throw new Error(commandError)
    const record = createProjectRecord(`proj-${randomUUID().slice(0, 8)}`, input)
    const created = db.insertProject(record)
    sendDataChanged('projects')
    return created
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_UPDATE,
    (_event, projectId: string, patch: Partial<CreateProjectInput>) => {
      if (patch.customCommands !== undefined) {
        const commandError = validateProjectCustomCommands(patch.customCommands)
        if (commandError) throw new Error(commandError)
      }
      const updated = db.updateProject(projectId, patch)
      if (updated) sendDataChanged('projects')
      return updated
    }
  )

  ipcMain.handle(IPC_CHANNELS.PROJECT_DELETE, (_event, projectId: string) => {
    const result = db.deleteProject(projectId)
    if (result.deleted) sendDataChanged('all')
    return result
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_TOGGLE_PIN, (_event, projectId: string) => {
    const updated = db.toggleProjectPin(projectId)
    if (updated) sendDataChanged('projects')
    return updated
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_SET_ARCHIVED,
    (_event, projectId: string, archived: boolean) => {
      const result = db.setProjectArchived(projectId, archived)
      sendDataChanged('all')
      return result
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

  ipcMain.handle(IPC_CHANNELS.DIALOG_PICK_FILES, async () => {
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections']
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return []
    return result.filePaths
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_ASSETS_PICK_ENCRYPTED,
    async (): Promise<HostAssetsPickEncryptedResult> => {
      const win = getWindow()
      const options: Electron.OpenDialogOptions = {
        title: translate("选择加密资产文件"),
        properties: ['openFile'],
        filters: [{ name: translate("GGTerm2 加密资产 (*.ggterm)"), extensions: ['ggterm'] }]
      }
      const selected = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      const filePath = selected.filePaths[0]
      if (selected.canceled || !filePath) return { ok: false, canceled: true }
      return acceptEncryptedHostAssetFile(filePath)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_ASSETS_ACCEPT_DROPPED,
    (_event, file: unknown): HostAssetsPickEncryptedResult => {
      if (typeof file !== 'string' || !file.trim()) {
        return { ok: false, error: translate("无法读取拖入文件的本机路径，请改用“选择文件”") }
      }
      return acceptEncryptedHostAssetFile(file)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_ASSETS_IMPORT_ENCRYPTED,
    async (
      _event,
      input: HostAssetsEncryptedImportInput
    ): Promise<HostAssetsEncryptedImportResult> => {
      const filePath = typeof input?.filePath === 'string' ? input.filePath : ''
      const password = typeof input?.password === 'string' ? input.password : ''
      if (!filePath.trim()) return { ok: false, error: translate("请先选择加密资产文件") }
      if (!password) return { ok: false, error: translate("请输入文件密码") }
      const resolvedPath = resolve(filePath)
      if (!allowedEncryptedHostAssetFiles.has(hostAssetsImportFileKey(resolvedPath))) {
        return { ok: false, error: translate("请先通过文件选择器选择或拖入 .ggterm 加密资产文件") }
      }
      try {
        const parsed = readEncryptedHostAssetsFile(resolvedPath, password)
        const result = db.importEncryptedHostAssets(parsed.payload)
        sendDataChanged('all')
        return { ...result, warnings: [...parsed.warnings, ...result.warnings] }
      } catch (error) {
        return { ok: false, error: errorMessage(error) || translate("导入加密资产文件失败") }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_LIST_DIRECTORY,
    (_event, targetPath: string, baseDir?: string) => listLocalDirectory(targetPath, baseDir)
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_INSPECT_PATHS,
    (_event, paths: string[]) => inspectLocalPaths(Array.isArray(paths) ? paths : [])
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_READ,
    (_event, targetPath: string, baseDir?: string) => readLocalFile(targetPath, baseDir)
  )

  ipcMain.handle(
    IPC_CHANNELS.FILE_READ_REMOTE,
    async (_event, input: ReadRemoteFileInput): Promise<ReadRemoteFileResult> => {
      const hostId = typeof input?.hostId === 'string' ? input.hostId.trim() : ''
      const remotePath = typeof input?.path === 'string' ? input.path.trim() : ''
      if (!hostId || !remotePath) {
        return {
          ok: false,
          hostId: hostId || undefined,
          path: remotePath || undefined,
          error: translate("主机和远程路径不能为空")
        }
      }

      const allHosts = db.listHosts()
      const host = allHosts.find((item) => item.id === hostId)
      if (!host) {
        return {
          ok: false,
          hostId,
          path: remotePath,
          error: translate("主机不存在：{0}", { 0: hostId })
        }
      }

      let result: SshSftpReadResult
      try {
        result = await sshManager.readFile(host, remotePath, 'auto', {
          allHosts,
          maxBytes: MAX_REMOTE_PREVIEW_BYTES
        })
      } catch (error) {
        return {
          ok: false,
          hostId: host.id,
          hostAlias: host.alias,
          path: remotePath,
          error: error instanceof Error ? error.message : translate("读取远程文件失败")
        }
      }

      const base = {
        hostId: host.id,
        hostAlias: host.alias,
        path: result.path || remotePath
      }
      if (!result.ok) {
        if (result.errorCode === 'directory') {
          return { ...base, ok: true, kind: 'directory' }
        }
        if (result.errorCode === 'too-large') {
          return { ...base, ok: true, kind: 'too-large', error: result.error }
        }
        return {
          ...base,
          ok: false,
          error: result.error ?? translate("读取远程文件失败")
        }
      }

      const mediaFormat = getLocalFileMediaFormat(remotePath)
      if (mediaFormat) {
        const buffer =
          result.encoding === 'base64'
            ? Buffer.from(result.content ?? '', 'base64')
            : Buffer.from(result.content ?? '', 'utf8')
        return {
          ...base,
          ok: true,
          kind: mediaFormat.kind,
          data: toArrayBuffer(buffer),
          mimeType: mediaFormat.mimeType,
          size: buffer.length
        }
      }
      if (result.binary) {
        return {
          ...base,
          ok: true,
          kind: 'binary',
          size: result.size
        }
      }
      return {
        ...base,
        ok: true,
        kind: 'text',
        content: result.content ?? '',
        size: result.size
      }
    }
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

  ipcMain.handle(IPC_CHANNELS.FILE_SESSION_TEMP_DIR, (_event, threadId: string) =>
    getSessionTempDir(typeof threadId === 'string' ? threadId : 'session')
  )

  ipcMain.handle(IPC_CHANNELS.URL_FETCH_TITLE, (_event, rawUrl: string) =>
    fetchUrlPageTitle(typeof rawUrl === 'string' ? rawUrl : '')
  )

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_REGISTER_VIEW,
    (_event, input: BrowserRegisterViewInput) => browserController.registerView(input)
  )

  ipcMain.on(IPC_CHANNELS.BROWSER_UNREGISTER_VIEW, (_event, tabId: string) => {
    browserController.unregisterView(tabId)
  })

  ipcMain.on(IPC_CHANNELS.BROWSER_ACTIVATE_VIEW, (_event, tabId: string) => {
    browserController.activateView(tabId)
  })

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_RELEASE_AGENT_CONTROL,
    (_event, tabId: string): boolean => {
      if (typeof tabId !== 'string' || !tabId) return false
      return browserController.releaseAgentControlForTab(tabId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_ALLOW_CERTIFICATE,
    (_event, tabId: string, url: string) => browserController.allowCertificate(tabId, url)
  )

  ipcMain.handle(IPC_CHANNELS.BROWSER_DOWNLOADS_LIST, () => browserDownloads.list())

  browserDownloads.onUpdate((entry) => sendToWindow(IPC_CHANNELS.BROWSER_DOWNLOAD_UPDATE, entry))

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_CREDENTIALS_LIST,
    (_event, origin?: string) =>
      browserCredentials.list(typeof origin === 'string' ? origin : undefined)
  )

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_CREDENTIALS_SAVE,
    (_event, input: SaveBrowserCredentialInput): BrowserCredentialMutationResult =>
      browserCredentials.save(input)
  )

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_CREDENTIALS_DELETE,
    (_event, id: string): BrowserCredentialDeleteResult => browserCredentials.delete(id)
  )

  ipcMain.handle(
    IPC_CHANNELS.BROWSER_CLEAR_CACHE,
    async (): Promise<BrowserClearCacheResult> => {
      try {
        await clearBrowserCache()
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorMessage(error) || translate("清除缓存失败") }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_REMOTE_START,
    async (event, input: ShellRemoteStartInput): Promise<ShellStartResult> => {
      const allHosts = db.listHosts()
      const host = allHosts.find((item) => item.id === input.hostId)
      if (!host) {
        return { ok: false, error: translate("主机不存在：{0}", { 0: input.hostId }) }
      }
      const attemptId = typeof input.attemptId === 'string' ? input.attemptId.trim() : ''

      try {
        const session = await sshManager.startShellSession(host, {
          addressId: input.addressId,
          accountId: input.accountId,
          jumpChainId: input.jumpChainId,
          direct: input.direct,
          allHosts,
          cols: input.cols,
          rows: input.rows,
          term: input.term,
          onConnectRetry: (attempt, totalAttempts) => {
            if (!attemptId || event.sender.isDestroyed()) return
            event.sender.send(IPC_CHANNELS.SHELL_REMOTE_PROGRESS, {
              attemptId,
              hostId: host.id,
              attempt,
              totalAttempts
            })
          }
        })
        return { ok: true, sessionId: session.id, label: session.label }
      } catch (error) {
        const failure = getSshFailure(error)
        return {
          ok: false,
          error: errorMessage(error),
          ...(failure ? { failure } : {})
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_LOCAL_START,
    (_event, input: ShellLocalStartInput): ShellStartResult => {
      try {
        const session = localShellManager.startShellSession({
          cwd: input.cwd,
          shell: input.shell,
          cols: input.cols,
          rows: input.rows
        })
        return { ok: true, sessionId: session.id, label: session.label }
      } catch (error) {
        return {
          ok: false,
          error: errorMessage(error)
        }
      }
    }
  )

  const withShellSession = async (
    sessionId: string,
    action: (session: ManagedShellSession) => ShellSessionOutput | Promise<ShellSessionOutput>
  ): Promise<ShellSessionResult> => {
    const session = getManagedShellSession(sessionId)
    if (!session) return { ok: false, sessionId, error: translate("Shell 会话不存在或已关闭") }
    try {
      const result = await action(session)
      return { ok: true, sessionId: session.id, ...result }
    } catch (error) {
      return { ok: false, sessionId: session.id, error: errorMessage(error) }
    }
  }

  ipcMain.handle(IPC_CHANNELS.SHELL_WRITE, (_event, input: ShellWriteInput) =>
    withShellSession(input.sessionId, async (session) => {
      await session.writeInput(input.data)
      return { output: '', closed: session.isClosed() }
    })
  )

  ipcMain.handle(IPC_CHANNELS.SHELL_READ, (_event, input: ShellSessionInput) =>
    withShellSession(input.sessionId, (session) =>
      session.readRaw(clampShellWait(input.waitMs, 0), clampShellMaxChars(input.maxChars))
    )
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_LATENCY,
    async (_event, sessionId: string): Promise<ShellLatencyResult> => {
      const session = getManagedShellSession(sessionId)
      if (!session) return { ok: false, error: translate("Shell 会话不存在或已关闭") }
      if (!session.measureLatency) {
        return { ok: false, error: translate("当前 Shell 会话不支持延时测量") }
      }
      if (session.isClosed()) return { ok: false, error: translate("Shell 会话已断开") }
      try {
        return { ok: true, latencyMs: await session.measureLatency() }
      } catch (error) {
        return { ok: false, error: errorMessage(error) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_CLOSE,
    (_event, sessionId: string): { ok: boolean; error?: string } => {
      const closed =
        localShellManager.closeShellSession(sessionId) ||
        sshManager.closeShellSession(sessionId)
      return closed ? { ok: true } : { ok: false, error: translate("Shell 会话不存在或已关闭") }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.EXEC_SESSION_VIEW_GET,
    (_event, sessionId: string, after?: number): ExecSessionViewResult => {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: translate("无效的 Shell 会话 ID") }
      }
      const view =
        localShellManager.getExecSessionView(sessionId, after) ??
        sshManager.getExecSessionView(sessionId, after)
      if (view) {
        return { ok: true, ...view }
      }
      const stored = db.getExecSessionSnapshot(sessionId)
      if (stored) {
        return {
          ok: true,
          sessionId: stored.sessionId,
          ...(stored.threadId ? { threadId: stored.threadId } : {}),
          kind: stored.kind,
          hostId: stored.hostId,
          hostAlias: stored.hostAlias,
          command: stored.command,
          cwd: stored.cwd,
          tty: stored.tty,
          backgroundTask: Boolean(stored.backgroundTask),
          // A persisted snapshot without a live process cannot produce further output.
          running: false,
          exitCode: stored.exitCode,
          createdAt: stored.createdAt,
          lastActivityAt: stored.lastActivityAt,
          transcript: stored.transcript
        }
      }
      return { ok: false, sessionId, error: translate("终端会话已过期或不存在") }
    }
  )

  const listBackgroundTasks = () =>
    collectBackgroundTasks(
      [...sshManager.listExecSessions(), ...localShellManager.listExecSessions()],
      db.listBackgroundTaskSnapshots()
    )

  const listInteractiveSessions = (threadId?: string): InteractiveShellSessionSummary[] => {
    const scopedThreadId = typeof threadId === 'string' && threadId.trim() ? threadId : undefined
    const live = [
      ...sshManager.listInteractiveExecSessions(scopedThreadId),
      ...localShellManager.listInteractiveExecSessions(scopedThreadId)
    ]
    const byId = new Map<string, InteractiveShellSessionSummary>()
    for (const view of live) {
      byId.set(view.sessionId, {
        sessionId: view.sessionId,
        ...(view.ownerThreadId ? { threadId: view.ownerThreadId } : {}),
        kind: view.kind,
        ...(view.kind === 'remote' ? { hostId: view.hostId } : {}),
        hostAlias: view.hostAlias,
        command: view.command,
        ...(view.cwd ? { cwd: view.cwd } : {}),
        ...(view.label ? { label: view.label } : {}),
        tty: view.tty,
        running: view.running,
        exitCode: view.exitCode,
        createdAt: view.createdAt,
        lastActivityAt: view.lastActivityAt
      })
    }
    for (const stored of db.listInteractiveExecSessionSnapshots(scopedThreadId)) {
      if (byId.has(stored.sessionId)) continue
      byId.set(stored.sessionId, {
        sessionId: stored.sessionId,
        ...(stored.threadId ? { threadId: stored.threadId } : {}),
        kind: stored.kind,
        ...(stored.kind === 'remote' ? { hostId: stored.hostId } : {}),
        hostAlias: stored.hostAlias,
        command: stored.command,
        ...(stored.cwd ? { cwd: stored.cwd } : {}),
        tty: stored.tty,
        running: stored.running,
        exitCode: stored.exitCode,
        createdAt: stored.createdAt,
        lastActivityAt: stored.lastActivityAt
      })
    }
    return Array.from(byId.values()).sort((left, right) => right.createdAt - left.createdAt)
  }

  ipcMain.handle(IPC_CHANNELS.BACKGROUND_TASKS_LIST, () => listBackgroundTasks())
  ipcMain.handle(IPC_CHANNELS.INTERACTIVE_SESSIONS_LIST, (_event, threadId?: string) =>
    listInteractiveSessions(threadId)
  )

  ipcMain.handle(
    IPC_CHANNELS.BACKGROUND_TASKS_STOP,
    (_event, sessionId: string): { ok: boolean; error?: string } => {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: translate("无效的后台任务会话 ID") }
      }
      const session =
        localShellManager.getExecSession(sessionId) ??
        sshManager.getExecSession(sessionId)
      if (!session?.backgroundTask || !session.running) {
        return { ok: false, error: translate("后台任务不存在或已经结束") }
      }
      const closed =
        session.kind === 'local'
          ? localShellManager.closeExecSession(sessionId)
          : sshManager.closeExecSession(sessionId)
      return closed ? { ok: true } : { ok: false, error: translate("停止后台任务失败") }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_RESIZE,
    (_event, input: ShellResizeInput): { ok: boolean; error?: string } => {
      const session = getManagedShellSession(input.sessionId)
      if (!session) {
        return { ok: false, error: translate("Shell 会话不存在或已关闭") }
      }
      session.resize(
        Math.max(20, Math.min(240, Math.round(input.cols))),
        Math.max(5, Math.min(80, Math.round(input.rows)))
      )
      return { ok: true }
    }
  )

  ipcMain.handle(IPC_CHANNELS.HOST_CREATE, (_event, input: CreateHostInput): HostRecord => {
    const record = createHostRecord(`host-${randomUUID().slice(0, 8)}`, input)
    const created = db.insertHost(record)
    sendDataChanged('hosts')
    return created
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_UPDATE,
    (_event, hostId: string, patch: Partial<CreateHostInput>) => {
      const updated = db.updateHost(hostId, patch)
      if (updated) sendDataChanged('hosts')
      return updated
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_MOVE_TO_FOLDER,
    (_event, input: MoveHostsToFolderInput) => {
      if (!input || typeof input !== 'object' || !Array.isArray(input.hostIds)) return null
      if (input.folderId !== null && typeof input.folderId !== 'string') return null
      if (input.hostIds.some((id) => typeof id !== 'string')) return null
      const result = db.moveHostsToFolder(input.hostIds, input.folderId)
      if (result) sendDataChanged('hosts')
      return result
    }
  )

  ipcMain.handle(IPC_CHANNELS.HOST_DELETE, (_event, hostId: string) => {
    portForwardManager.closeForHost(hostId)
    const deleted = db.deleteHost(hostId)
    metricsCollector.clearHost(hostId)
    if (deleted) {
      sshManager.closeShellSessionsForHost(hostId)
      sendDataChanged('all')
    }
    return { deleted }
  })

  ipcMain.handle(IPC_CHANNELS.HOST_TOGGLE_PIN, (_event, hostId: string) => {
    const updated = db.toggleHostPin(hostId)
    if (updated) sendDataChanged('hosts')
    return updated
  })

  ipcMain.handle(IPC_CHANNELS.HOST_TOUCH, (_event, hostId: string) => {
    const updated = db.touchHost(hostId)
    if (updated) sendDataChanged('hosts')
    return updated
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_ASSETS_EXPORT,
    async (_event, input: HostAssetsExportInput): Promise<HostAssetsExportResult> => {
      const password = typeof input?.password === 'string' ? input.password : ''
      if (!password) {
        return { ok: false, error: translate("请输入导出密码") }
      }
      const folders = db.listFolders()
      const hosts = db.listHosts()
      const projects = db.listProjects()
      let encrypted: ReturnType<typeof createEncryptedHostAssetsFile>
      try {
        encrypted = createEncryptedHostAssetsFile(
          {
            formatVersion: HOST_ASSETS_EXPORT_VERSION,
            exportedAt: new Date().toISOString(),
            appVersion: app.getVersion(),
            folders,
            hosts,
            projects
          },
          password
        )
      } catch (error) {
        return { ok: false, error: errorMessage(error) || translate("加密主机资产失败") }
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const options: Electron.SaveDialogOptions = {
        title: translate("导出加密主机资产"),
        defaultPath: join(app.getPath('documents'), `GGTerm2-hosts-${stamp}.ggterm`),
        filters: [{ name: translate("GGTerm2 加密资产"), extensions: ['ggterm'] }]
      }
      const win = getWindow()
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true }
      }
      try {
        await writeFile(result.filePath, JSON.stringify(encrypted, null, 2), 'utf8')
        return {
          ok: true,
          filePath: result.filePath,
          hosts: hosts.length,
          folders: folders.length,
          projects: projects.length
        }
      } catch (error) {
        return {
          ok: false,
          error: translate("写入导出文件失败：{0}", { 0: errorMessage(error) })
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_TEST_CONNECTION,
    (_event, input: TestHostConnectionInput) => {
      return sshManager.testConnection(input)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_METRICS_SAMPLE,
    async (_event, hostId: string, options?: HostMetricsSampleInput) => {
      const allHosts = db.listHosts()
      const host = allHosts.find((item) => item.id === hostId)
      if (!host) {
        return { ok: false, error: translate("主机不存在：{0}", { 0: hostId }) }
      }
      return metricsCollector.sampleHost(
        sshManager,
        host,
        { allHosts },
        { compact: options?.compact === true }
      )
    }
  )

  ipcMain.handle(IPC_CHANNELS.HOST_METRICS_CLEAR, (_event, hostId: string) => {
    if (typeof hostId === 'string' && hostId) {
      metricsCollector.clearHost(hostId)
    }
  })

  ipcMain.handle(IPC_CHANNELS.PORT_FORWARD_LIST, () => portForwardManager.list())

  ipcMain.handle(
    IPC_CHANNELS.PORT_FORWARD_CREATE,
    async (_event, input: CreatePortForwardInput): Promise<PortForwardCreateResult> => {
      const allHosts = db.listHosts()
      const hostId = typeof input?.hostId === 'string' ? input.hostId.trim() : ''
      const host = allHosts.find((item) => item.id === hostId)
      if (!host) {
        return { ok: false, error: hostId ? translate("主机不存在：{0}", { 0: hostId }) : translate("请选择 SSH 主机") }
      }
      return portForwardManager.create(host, input, allHosts)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PORT_FORWARD_SET_ENABLED,
    async (
      _event,
      forwardId: string,
      enabled: boolean
    ): Promise<PortForwardCreateResult> => {
      if (typeof forwardId !== 'string' || !forwardId.trim()) {
        return { ok: false, error: translate("映射 ID 无效") }
      }
      if (typeof enabled !== 'boolean') {
        return { ok: false, error: translate("启用状态无效") }
      }
      if (!enabled) {
        return portForwardManager.setEnabled(forwardId, false)
      }
      const forward = portForwardManager.get(forwardId)
      if (!forward) {
        return { ok: false, error: translate("端口映射不存在") }
      }
      const allHosts = db.listHosts()
      const host = allHosts.find((item) => item.id === forward.hostId)
      if (!host) {
        return { ok: false, error: translate("主机不存在：{0}", { 0: forward.hostId }) }
      }
      return portForwardManager.setEnabled(forwardId, true, host, allHosts)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PORT_FORWARD_CLOSE,
    (_event, forwardId: string): PortForwardCloseResult => {
      if (typeof forwardId !== 'string' || !forwardId.trim()) {
        return { ok: false, error: translate("映射 ID 无效") }
      }
      return portForwardManager.close(forwardId)
        ? { ok: true }
        : { ok: false, error: translate("端口映射不存在或已停止") }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PORT_FORWARD_RENAME,
    (_event, forwardId: string, name: string): PortForwardCreateResult => {
      if (typeof forwardId !== 'string' || !forwardId.trim()) {
        return { ok: false, error: translate("映射 ID 无效") }
      }
      if (typeof name !== 'string') {
        return { ok: false, error: translate("端口映射名称无效") }
      }
      return portForwardManager.rename(forwardId, name)
    }
  )

  ipcMain.handle(IPC_CHANNELS.FOLDER_CREATE, (_event, input: CreateFolderInput): HostFolder => {
    const folder = createFolderRecord(`folder-${randomUUID().slice(0, 8)}`, input)
    const created = db.insertFolder(folder)
    sendDataChanged('folders')
    return created
  })

  ipcMain.handle(IPC_CHANNELS.FOLDER_DELETE, (_event, folderId: string) => {
    const deleted = db.deleteFolder(folderId)
    if (deleted) sendDataChanged('folders')
    return { deleted }
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_CREATE,
    (_event, options: CreateThreadInput): ThreadRecord => {
      const thread = createThreadRecord(
        `thread-${randomUUID().slice(0, 8)}`,
        options,
        db.getSettings()
      )
      const created = db.insertThread(thread)
      sendDataChanged(created.projectId ? 'all' : 'threads')
      return created
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_UPDATE,
    (_event, threadId: string, patch: UpdateThreadPatch) => {
      const updated = db.updateThread(threadId, patch)
      if (updated) sendDataChanged(patch.projectId !== undefined ? 'all' : 'threads')
      return updated
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_MOVE_TO_PROJECT,
    (_event, input: MoveThreadsToProjectInput) => {
      if (!input || !Array.isArray(input.threadIds)) return null
      const result = db.moveThreadsToProject(
        input.threadIds.filter((id): id is string => typeof id === 'string'),
        typeof input.projectId === 'string' ? input.projectId : null
      )
      if (result) sendDataChanged('all')
      return result
    }
  )

  ipcMain.handle(IPC_CHANNELS.THREAD_FORK, (_event, threadId: string) => {
    const forked = db.forkThread(threadId)
    if (!forked) return null
    sendDataChanged('threads')
    return forked
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_EXPORT,
    async (_event, threadId: string): Promise<ThreadExportResult> => {
      const normalizedId = typeof threadId === 'string' ? threadId.trim() : ''
      const thread = normalizedId
        ? db.listThreads().find((item) => item.id === normalizedId)
        : null
      if (!thread) {
        return {
          ok: false,
          error: translate("会话不存在：{0}", { 0: normalizedId || 'unknown' })
        }
      }

      const options: Electron.SaveDialogOptions = {
        title: translate("导出会话"),
        defaultPath: join(
          app.getPath('documents'),
          buildThreadExportFileName(thread.title, thread.id)
        ),
        filters: [{ name: 'JSON', extensions: ['json'] }]
      }
      const win = getWindow()
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true }
      }

      const bundle = buildThreadExportBundle(
        db,
        normalizedId,
        {
          appVersion: app.getVersion(),
          platform: process.platform,
          arch: process.arch,
          electronVersion: process.versions.electron,
          nodeVersion: process.versions.node
        },
        { pendingMessages: turns.pending(normalizedId) }
      )
      if (!bundle) {
        return {
          ok: false,
          error: translate("会话不存在：{0}", { 0: normalizedId })
        }
      }

      try {
        const json = JSON.stringify(bundle, null, 2)
        await writeFile(result.filePath, json, 'utf8')
        if (Notification.isSupported()) {
          new Notification({
            title: `GGTerm2 · ${translate("会话已导出")}`,
            body: result.filePath
          }).show()
        }
        return {
          ok: true,
          filePath: result.filePath,
          bytes: Buffer.byteLength(json, 'utf8'),
          messageCount: bundle.messages.length,
          auditLogCount: bundle.auditLogs.length,
          subAgentCount: bundle.subAgents.length,
          aiDebugRoundCount: bundle.aiDebugRounds.length
        }
      } catch (error) {
        const message = translate("写入导出文件失败：{0}", {
          0: errorMessage(error)
        })
        if (win && !win.isDestroyed()) {
          await dialog.showMessageBox(win, {
            type: 'error',
            title: translate("导出会话失败"),
            message
          })
        }
        return { ok: false, error: message }
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.THREAD_DELETE, (_event, threadId: string) => {
    const deleted = db.deleteThread(threadId)
    if (deleted) {
      turns.clear(threadId)
      sshManager.closeShellSessionsForThread(threadId)
      localShellManager.closeShellSessionsForThread(threadId)
      runtime.approvalGate.clearThread(threadId)
      runtime.userChoiceGate.clearThread(threadId)
      runtime.secretGate.clearThread(threadId)
      removeSessionTempDir(threadId)
      aiDebugStore.clear(threadId)
      db.reclaimSpace()
      sendDataChanged('threads')
    }
    return { deleted }
  })

  // Accept and reserve a turn synchronously, before another IPC send can arrive.
  function sendMessage(input: SendMessageInput): SendMessageResult {
    const now = Date.now()
    const settings = db.getSettings()
    const apiKey = readStoredApiKey().trim()
    const shouldRun = Boolean(apiKey && settings.apiBaseURL.trim())
    const createAssistantMessage = (
      streaming: boolean,
      fallbackText = translate("当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。")
    ): ChatMessage => ({
      id: `msg-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      role: 'assistant',
      createdAt: now + 1,
      parts: streaming
        ? []
        : [
            {
              id: `part-${randomUUID().slice(0, 8)}`,
              type: 'text',
              text: fallbackText
            }
          ],
      isStreaming: streaming,
      ...(streaming ? {} : { completedAt: now + 1 })
    })

    if (input.resume) {
      const existingMessages = db.listMessagesByThread(input.threadId)
      const lastMessage = existingMessages[existingMessages.length - 1]
      const lastUserMessage = [...existingMessages]
        .reverse()
        .find((message) => message.role === 'user')
      if (!lastUserMessage || !isUserStoppedAssistantMessage(lastMessage)) {
        const assistantMessage = createAssistantMessage(
          false,
          translate("无法继续：当前没有可恢复的已停止指令。")
        )
        db.upsertMessage(assistantMessage)
        const fallbackUserMessage: ChatMessage = lastUserMessage ?? {
          id: `msg-${randomUUID().slice(0, 8)}`,
          threadId: input.threadId,
          role: 'user',
          createdAt: now,
          parts: [
            {
              id: `part-${randomUUID().slice(0, 8)}`,
              type: 'text',
              text: input.content
            }
          ]
        }
        return {
          userMessage: fallbackUserMessage,
          assistantMessage,
          resumed: true
        }
      }
      const assistantMessage = createAssistantMessage(shouldRun)
      db.upsertMessage(assistantMessage)
      if (shouldRun) startAgentRun(input, assistantMessage)
      return {
        userMessage: lastUserMessage,
        assistantMessage,
        resumed: true
      }
    }

    const userMessage: ChatMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      role: 'user',
      createdAt: now,
      parts: [
        { id: `part-${randomUUID().slice(0, 8)}`, type: 'text', text: input.content },
        ...createUserImageParts(input.images)
      ]
    }
    db.upsertMessage(userMessage)

    const assistantMessage = createAssistantMessage(shouldRun)
    db.upsertMessage(assistantMessage)
    void maybeAutoSummarizeThreadTitle(input.threadId)

    if (shouldRun) startAgentRun(input, assistantMessage)
    return { userMessage, assistantMessage }
  }

  const runScheduledTask = (taskId: string): { ok: boolean; error?: string; threadId?: string } => {
    const task = db.getSettings().scheduledTasks.find((item) => item.id === taskId)
    if (!task) return { ok: false, error: translate("计划任务不存在") }
    if (!task.prompt.trim()) return { ok: false, error: translate("计划任务内容不能为空") }
    const settings = db.getSettings()
    const now = Date.now()
    const existingThread = !task.newThreadEachRun && task.lastRunThreadId
      ? db.listThreads().find((item) => item.id === task.lastRunThreadId) ?? null
      : null
    const localDirs = task.runOnThisComputer ? task.localDirs : []
    const localFiles = task.runOnThisComputer ? task.localFiles : []
    const thread = existingThread
      ? db.updateThread(existingThread.id, {
          title: translate("计划任务：{0}", { 0: task.name }),
          projectId: task.projectId,
          hostIds: task.hostIds,
          localDirs,
          localFiles,
          modelId: task.modelId || settings.selectedModelId,
          reasoningEffort: task.reasoningEffort
        }) ?? existingThread
      : createThreadRecord(
          `thread-${randomUUID().slice(0, 8)}`,
          {
            title: translate("计划任务：{0}", { 0: task.name }),
            projectId: task.projectId,
            hostIds: task.hostIds,
            localDirs,
            localFiles,
            modelId: task.modelId || settings.selectedModelId,
            reasoningEffort: task.reasoningEffort
          },
          settings
        )
    if (!existingThread) db.insertThread(thread)
    scheduledThreadToTask.set(thread.id, task.id)
    const nextRunAt = getNextScheduledRunAt(task.schedule, now)
    patchScheduledTask(task.id, {
      enabled: task.schedule.kind === 'once' ? false : task.enabled,
      lastRunAt: now,
      lastRunThreadId: thread.id,
      lastRunStatus: 'running',
      lastRunError: undefined,
      nextRunAt
    })
    sendDataChanged('threads')
    const result = sendMessage({
      threadId: thread.id,
      content: task.prompt,
      approvalPolicy: task.approvalPolicy,
      modelId: thread.modelId ?? settings.selectedModelId,
      reasoningEffort: thread.reasoningEffort ?? settings.reasoningEffort,
      hostIds: task.hostIds,
      localDirs,
      localFiles
    })
    if (!result.assistantMessage.isStreaming) {
      scheduledThreadToTask.delete(thread.id)
      const latestTask = db.getSettings().scheduledTasks.find((item) => item.id === task.id)
      patchScheduledTask(task.id, {
        lastRunStatus: 'failed',
        lastRunError: translate("当前未配置可用的模型接口"),
        nextRunAt: getNextScheduledRunAt(task.schedule, now)
      })
      if (latestTask) notifyScheduledTaskResult(latestTask, 'failed', translate("当前未配置可用的模型接口"))
    }
    return { ok: true, threadId: thread.id }
  }

  function startWaiting(input: SendMessageInput) {
    const thread = db.listThreads().find(t => t.id === input.threadId)
    if (!thread) return
    const result = sendMessage({
      ...input,
      modelId: thread.modelId ?? input.modelId,
      reasoningEffort: thread.reasoningEffort ?? input.reasoningEffort
    })
    if (!result.assistantMessage.isStreaming) turns.pause(input.threadId)
    publishTurn(input.threadId, [result.userMessage, result.assistantMessage])
  }

  ipcMain.handle(IPC_CHANNELS.THREAD_SEND_MESSAGE, (_event, input: SendMessageInput) => {
    if (!turns.has(input.threadId)) return sendMessage(input)
    if (input.resume) return { pending: true }
    const hosts = db.listHosts()
    const parsed = parseComposerInput(
      input.content,
      hosts,
      input.localDirs,
      input.activeModes,
      [],
      input.localFiles,
      threadProjectCustomCommands(input.threadId)
    )
    const directives = buildTurnDirectiveLines(parsed, new Map(hosts.map(host => [host.id, host])))
    const prompt = [...directives, input.content].join('\n')
    // /compact must run during history preparation, before a fresh turn.
    turns.defer({
      ...input,
      mode: parsed.slashCommand?.forceCompaction || input.mode === 'queue' ? 'queue' : 'steer',
      images: createUserImageParts(input.images)
    }, prompt)
    return { pending: true }
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_PENDING_ACTION,
    (_event, threadId: string, id: string, action: PendingMessageAction, content?: string) => {
      if (action === 'remove') {
        turns.remove(threadId, id, false)
        return
      }
      if (action === 'resend' || action === 'send-now') {
        const next = turns.sendNow(threadId, id)
        if (next) startWaiting(next)
        return
      }
      if (action === 'edit') {
        const trimmed = typeof content === 'string' ? content.trim() : ''
        if (!trimmed) return
        const current = turns.input(threadId, id)
        if (!current) return
        const hosts = db.listHosts()
        const parsed = parseComposerInput(
          trimmed,
          hosts,
          current.localDirs,
          current.activeModes,
          [],
          current.localFiles,
          threadProjectCustomCommands(threadId)
        )
        const directives = buildTurnDirectiveLines(
          parsed,
          new Map(hosts.map((host) => [host.id, host]))
        )
        const prompt = [...directives, trimmed].join('\n')
        turns.edit(threadId, id, { ...current, content: trimmed }, prompt)
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_EDIT_AND_RESEND,
    (
      _event,
      input: EditAndResendMessageInput
    ): EditAndResendMessageResult => {
      const sourceThread = db.listThreads().find((thread) => thread.id === input.threadId)
      if (!sourceThread) {
        throw new Error(translate("会话不存在"))
      }
      if (turns.has(input.threadId)) {
        throw new Error(translate("当前任务仍在执行，请先停止后再编辑"))
      }

      const existingMessages = db.listMessagesByThread(input.threadId)
      const targetIndex = existingMessages.findIndex(
        (message) => message.id === input.messageId
      )
      if (
        targetIndex === -1 ||
        existingMessages[targetIndex]?.role !== 'user'
      ) {
        throw new Error(translate("只能编辑用户消息"))
      }
      const lastUserIndex = existingMessages.reduce(
        (latest, message, index) => (message.role === 'user' ? index : latest),
        -1
      )
      if (targetIndex !== lastUserIndex) {
        throw new Error(translate("仅支持编辑最近一条用户消息"))
      }

      const now = Date.now()
      const imageParts = createUserImageParts(input.images)
      if (!input.content.trim() && imageParts.length === 0) {
        throw new Error(translate("消息内容不能为空"))
      }

      const settings = db.getSettings()
      const apiKey = readStoredApiKey().trim()
      const shouldRun = Boolean(apiKey && settings.apiBaseURL.trim())
      const userMessage: ChatMessage = {
        id: `msg-${randomUUID().slice(0, 8)}`,
        threadId: input.threadId,
        role: 'user',
        createdAt: now,
        parts: [
          {
            id: `part-${randomUUID().slice(0, 8)}`,
            type: 'text',
            text: input.content
          },
          ...imageParts
        ]
      }
      const assistantMessage: ChatMessage = {
        id: `msg-${randomUUID().slice(0, 8)}`,
        threadId: input.threadId,
        role: 'assistant',
        createdAt: now + 1,
        parts: shouldRun
          ? []
          : [
              {
                id: `part-${randomUUID().slice(0, 8)}`,
                type: 'text',
                text: translate("当前尚未配置模型 API Key。请先在「设置 → 模型与接口」中填写接口地址与 API Key，再重新发送消息。")
              }
            ],
        isStreaming: shouldRun,
        ...(shouldRun ? {} : { completedAt: now + 1 })
      }

      const edited = db.replaceLastUserMessageForEdit(input.threadId, input.messageId, [
        userMessage,
        assistantMessage
      ])
      if (!edited) {
        throw new Error(translate("无法更新上一条消息"))
      }

      const persistedUserMessage =
        edited.messages.find((message) => message.id === userMessage.id) ?? userMessage
      const persistedAssistantMessage =
        edited.messages.find((message) => message.id === assistantMessage.id) ??
        assistantMessage

      if (shouldRun) startAgentRun(input, persistedAssistantMessage)
      sendDataChanged('threads')
      void maybeAutoSummarizeThreadTitle(edited.thread.id)
      return {
        thread: edited.thread,
        messages: edited.messages,
        userMessage: persistedUserMessage,
        assistantMessage: persistedAssistantMessage
      }
    }
  )

  function startAgentRun(input: SendMessageInput, assistantMessage: ChatMessage) {
    const thread = db.listThreads().find((item) => item.id === input.threadId)
    if (!thread) throw new Error(translate("会话不存在"))

    const finishWithError = (message: string) => {
      const current = db
        .listMessagesByThread(input.threadId)
        .find((msg) => msg.id === assistantMessage.id) ?? assistantMessage
      const errorPart: MessagePart = {
        id: `part-error-${randomUUID().slice(0, 8)}`,
        type: 'text',
        text: translate("> Agent 执行失败：{0}", { 0: message })
      }
      const hasSameError = current.parts.some(
        (part) => part.type === 'text' && part.text === errorPart.text
      )
      const nextParts = hasSameError ? current.parts : [...current.parts, errorPart]
      const completedAt = Date.now()
      // Preflight errors can precede the IPC response, so return the settled message too.
      Object.assign(assistantMessage, {
        parts: nextParts,
        isStreaming: false,
        completedAt,
        status: 'failed' as const
      })
      db.upsertMessage(assistantMessage)
      if (!hasSameError) {
        sendPartUpdate({
          threadId: input.threadId,
          messageId: assistantMessage.id,
          part: errorPart
        })
      }
      sendStreamDone({
        threadId: input.threadId,
        messageId: assistantMessage.id,
        completedAt
      })
      void maybeAutoSummarizeThreadTitle(input.threadId)
    }

    const settings = db.getSettings()
    const apiKey = readStoredApiKey().trim()
    if (!apiKey || !settings.apiBaseURL.trim()) {
      finishWithError(translate("尚未配置模型接口地址或 API Key"))
      return
    }

    const runtimeModel = resolveRuntimeModel(
      settings,
      input.modelId || thread.modelId || settings.selectedModelId
    )
    if (!runtimeModel.modelId) {
      finishWithError(translate("当前没有可用模型，请先在「设置 → 模型与接口」中扫描并选择模型"))
      return
    }

    const rawHistory = db.listMessagesByThread(input.threadId)
    const resumeTargetAssistant = input.resume
      ? [...rawHistory]
          .reverse()
          .find(
            (message) =>
              message.id !== assistantMessage.id && message.role === 'assistant'
          )
      : null
    const resumeOriginalUser = input.resume
      ? [...rawHistory]
          .reverse()
          .find(
            (message) => message.id !== assistantMessage.id && message.role === 'user'
          )
      : null
    if (
      input.resume &&
      (!resumeOriginalUser || !isUserStoppedAssistantMessage(resumeTargetAssistant))
    ) {
      finishWithError(translate("当前没有可继续的已停止指令"))
      return
    }
    const resumeOriginalContent = resumeOriginalUser
      ? getMessageTextContent(resumeOriginalUser)
      : ''
    const effectiveContent = input.resume ? resumeOriginalContent : input.content

    const allHosts = db.listHosts()
    const hostsById = new Map(allHosts.map((host) => [host.id, host]))
    const projectCommands = projectCustomCommands(thread.projectId)
    const parsedDirective = parseComposerInput(
      effectiveContent,
      allHosts,
      input.localDirs,
      input.activeModes ?? [],
      [],
      input.localFiles,
      projectCommands
    )
    const effectiveHostIds = getHostIdsWithJumpDependencies(
      allHosts,
      new Set([...input.hostIds, ...parsedDirective.mentionedHostIds])
    )
    const scopedHosts = effectiveHostIds
      .map((hostId) => hostsById.get(hostId))
      .filter((host): host is HostRecord => Boolean(host))
    const temporaryHostIds = runtime.approvalGate.getTemporarilyAuthorizedHostIds(
      input.threadId
    )
    const temporaryLocalDirs = runtime.approvalGate.getTemporarilyAuthorizedLocalDirs(
      input.threadId
    )
    const temporaryLocalFiles = runtime.approvalGate.getTemporarilyAuthorizedLocalFiles(
      input.threadId
    )
    const baseLocalDirs =
      input.localDirs.length > 0 ? input.localDirs : [getSessionTempDir(input.threadId)]
    const effectiveLocalDirs = Array.from(
      new Set([...baseLocalDirs, ...temporaryLocalDirs])
    )
    const effectiveLocalFiles = Array.from(
      new Set([...input.localFiles, ...temporaryLocalFiles])
    )
    const contextHostIds =
      temporaryHostIds.length > 0
        ? getHostIdsWithJumpDependencies(
            allHosts,
            new Set([...effectiveHostIds, ...temporaryHostIds])
          )
        : effectiveHostIds
    const contextHosts = contextHostIds
      .map((hostId) => hostsById.get(hostId))
      .filter((host): host is HostRecord => Boolean(host))
    const continuationMessage: ChatMessage = {
      id: `msg-resume-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      role: 'user',
      createdAt: Date.now(),
      parts: [
        {
          id: `part-resume-${randomUUID().slice(0, 8)}`,
          type: 'text',
          text: translate("[续跑请求] 用户主动停止了上一轮执行。请继续完成上一条用户指令，结合已有进度和工具结果继续推进，不要重复已完成的工作。")
        }
      ]
    }
    const history = input.resume
      ? [
          ...rawHistory.filter((message) => message.id !== assistantMessage.id),
          continuationMessage
        ]
      : rawHistory
    const contextSummary = db.getContextSummary(input.threadId)
    const requestedReasoningEffort = normalizeReasoningEffort(
      input.reasoningEffort ?? thread.reasoningEffort ?? settings.reasoningEffort
    )
    const reasoningEffort = resolveReasoningEffortForModel(
      runtimeModel,
      requestedReasoningEffort
    )

    const { controller: abortController, steering } = turns.begin(input.threadId)
    const modelTranscriptsByMessageId = db.getModelTranscriptsByThread(input.threadId)
    setImmediate(() => {
      void (async () => {
        let failed = false
        try {
          const { parts, modelTranscript } = await runtime.run({
            threadId: input.threadId,
            messageId: assistantMessage.id,
            config: {
              baseURL: runtimeModel.baseURL,
              apiKey,
              modelId: runtimeModel.modelId,
              modelLabel: runtimeModel.modelLabel,
              providerName: runtimeModel.providerName
            },
            contextWindow: runtimeModel.contextWindow,
            reasoningEffort,
            approvalPolicy: input.approvalPolicy,
            localDirs: effectiveLocalDirs,
            localFiles: effectiveLocalFiles,
            hosts: scopedHosts,
            scopeHosts: contextHosts,
            browserPages: browserController.listOpenPages(browserOwnerKeyForThread(input.threadId)),
            hostAccountScope: input.hostAccountScope ?? thread.hostAccountScope,
            parsedDirective,
            projectCommands,
            history,
            modelTranscriptsByMessageId,
            contextSummary,
            ...(input.resume ? { userGoalOverride: resumeOriginalContent } : {}),
            abortSignal: abortController.signal,
            steering,
            acceptSteering: id => turns.accept(input.threadId, id),
            onFailure: () => { failed = true },
            onDelta: (kind, partId, delta) => {
              coalescer.push({
                threadId: input.threadId,
                messageId: assistantMessage.id,
                partId,
                kind,
                delta
              })
            },
            onPartUpdate: (part, snapshot) => {
              coalescer.flush()
              const current = db
                .listMessagesByThread(input.threadId)
                .find((msg) => msg.id === assistantMessage.id)
              db.upsertMessage({
                ...(current ?? assistantMessage),
                parts: [...snapshot],
                isStreaming: true
              })
              sendPartUpdate({
                threadId: input.threadId,
                messageId: assistantMessage.id,
                part
              })
            },
            onAuditUpdate: (entry) => {
              db.insertAuditLog(entry)
              sendAuditUpdate(entry)
            },
            onContextSummary: (summary) => {
              db.saveContextSummary(
                input.threadId,
                summary.prefixHash,
                summary.summaryText,
                summary.compactedMessageCount,
                summary.estimatedTokens
              )
            },
            onDataChanged: sendDataChanged,
            onOpenLocalPathRequest: sendLocalOpenRequest
          })

          coalescer.flush()
          const completedAt = Date.now()
          db.upsertMessage({
            ...assistantMessage,
            parts,
            isStreaming: false,
            completedAt,
            status: failed ? 'failed' : 'completed'
          })
          if (modelTranscript && modelTranscript.length > 0) {
            try {
              db.saveMessageModelTranscript(
                assistantMessage.id,
                input.threadId,
                modelTranscript
              )
            } catch {}
          }
          sendStreamDone({
            threadId: input.threadId,
            messageId: assistantMessage.id,
            completedAt
          })
          if (!abortController.signal.aborted) {
            void maybeAutoSummarizeThreadTitle(input.threadId)
          }
        } catch (error) {
          failed = true
          coalescer.flush()
          finishWithError(error instanceof Error ? error.message : translate("未知错误"))
        } finally {
          const next = turns.finish(input.threadId, failed)
          browserController.releaseAgentControlForThread(input.threadId)
          if (next) startWaiting(next)
        }
      })()
    })
  }

  ipcMain.handle(
    IPC_CHANNELS.APPROVAL_DECIDE,
    (_event, input: ApprovalDecisionInput): ApprovalDecisionResult => {
      const decision = input.decision === 'approve' ? 'approved' : 'rejected'
      const context = runtime.approvalGate.decide(
        input.toolCallId, decision, input, input.rejectionReason
      )
      if (!context) {
        const cachedDecision = runtime.approvalGate.getCachedDecision(input.toolCallId)
        if (cachedDecision) {
          return {
            accepted: true,
            status: cachedDecision,
            summary:
              cachedDecision === 'approved'
                ? translate("已批准，正在后台执行")
                : translate("已拒绝本次操作")
          }
        }
        // Settle any orphaned pending/approved approval persisted from an interrupted run so the UI never stays stuck.
        const staleSummary = translate("原会话已中断，该审批已失效")
        const targetMessage = db
          .listMessagesByThread(input.threadId)
          .find((msg) => msg.id === input.messageId)
        if (targetMessage) {
          const settledParts: MessagePart[] = []
          const nextParts = targetMessage.parts.map((part) => {
            if (
              part.type === 'approval-request' &&
              part.toolCallId === input.toolCallId &&
              (part.status === 'pending' || part.status === 'approved')
            ) {
              const settled: MessagePart = {
                ...part,
                status: 'rejected',
                resultSummary: staleSummary
              }
              settledParts.push(settled)
              return settled
            }
            if (
              part.type === 'execution-badge' &&
              part.toolCallId === input.toolCallId &&
              part.status === 'running'
            ) {
              const settled: MessagePart = {
                ...part,
                status: 'failed',
                resultSummary: translate("原会话已中断，命令可能未完成")
              }
              settledParts.push(settled)
              return settled
            }
            return part
          })
          if (settledParts.length > 0) {
            const completedAt = targetMessage.completedAt ?? Date.now()
            db.upsertMessage({
              ...targetMessage,
              parts: nextParts,
              isStreaming: false,
              completedAt
            })
            for (const part of settledParts) {
              sendPartUpdate({
                threadId: input.threadId,
                messageId: input.messageId,
                part
              })
            }
            sendStreamDone({
              threadId: input.threadId,
              messageId: input.messageId,
              completedAt
            })
          }
        }

        const staleAudit = db
          .listAuditLogs()
          .find(
            (entry) =>
              entry.status === 'pending' &&
              entry.toolCallId === input.toolCallId &&
              entry.threadId === input.threadId
          )
        if (staleAudit) {
          const updatedAudit: AuditLogEntry = {
            ...staleAudit,
            status: 'rejected',
            outputPreview: staleSummary
          }
          db.insertAuditLog(updatedAudit)
          sendAuditUpdate(updatedAudit)
        }

        return {
          accepted: false,
          status: 'rejected',
          summary: staleSummary
        }
      }
      return {
        accepted: true,
        status: decision,
        summary: decision === 'approved' ? translate("已批准，正在后台执行") : rejectionSummary(input.rejectionReason)
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.USER_CHOICE_RESPOND,
    (_event, input: UserChoiceResponseInput): UserChoiceResponseResult => {
      const result = runtime.userChoiceGate.respond(input)
      if (result.accepted || runtime.userChoiceGate.isActive(input.toolCallId)) {
        return result
      }

      const targetMessage = db
        .listMessagesByThread(input.threadId)
        .find((message) => message.id === input.messageId)
      if (!targetMessage) return result
      const stalePart = targetMessage.parts.find(
        (part) =>
          part.type === 'user-choice-request' &&
          part.toolCallId === input.toolCallId &&
          part.status === 'pending'
      )
      if (!stalePart || stalePart.type !== 'user-choice-request') return result

      const settledPart: MessagePart = {
        ...stalePart,
        status: 'cancelled'
      }
      const nextParts = targetMessage.parts.map((part) =>
        part.id === settledPart.id ? settledPart : part
      )
      const hasLivePending = nextParts.some(
        (part) =>
          (part.type === 'approval-request' &&
            (part.status === 'pending' || part.status === 'approved') &&
            runtime.approvalGate.isActive(part.toolCallId)) ||
          (part.type === 'execution-badge' &&
            part.status === 'running' &&
            Boolean(part.toolCallId) &&
            runtime.approvalGate.isActive(part.toolCallId!)) ||
          (part.type === 'user-choice-request' &&
            part.status === 'pending' &&
            runtime.userChoiceGate.isActive(part.toolCallId)) ||
          (part.type === 'secret-request' &&
            part.status === 'pending' &&
            runtime.secretGate.isActive(part.toolCallId))
      )
      const nextIsStreaming = Boolean(targetMessage.isStreaming && hasLivePending)
      const completedAt =
        !nextIsStreaming && targetMessage.completedAt === undefined
          ? Date.now()
          : targetMessage.completedAt
      db.upsertMessage({
        ...targetMessage,
        parts: nextParts,
        isStreaming: nextIsStreaming,
        ...(completedAt !== undefined ? { completedAt } : {})
      })
      sendPartUpdate({
        threadId: input.threadId,
        messageId: input.messageId,
        part: settledPart
      })
      if (!nextIsStreaming) {
        sendStreamDone({
          threadId: input.threadId,
          messageId: input.messageId,
          completedAt
        })
      }
      return result
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SECRET_RESPOND,
    (_event, input: SecretResponseInput): SecretResponseResult => {
      const result = runtime.secretGate.respond(input)
      if (result.accepted || runtime.secretGate.isActive(input.toolCallId)) {
        return result
      }

      const targetMessage = db
        .listMessagesByThread(input.threadId)
        .find((message) => message.id === input.messageId)
      if (!targetMessage) return result
      const stalePart = targetMessage.parts.find(
        (part) =>
          part.type === 'secret-request' &&
          part.toolCallId === input.toolCallId &&
          part.status === 'pending'
      )
      if (!stalePart || stalePart.type !== 'secret-request') return result

      const settledPart: MessagePart = {
        ...stalePart,
        status: 'expired',
        settledAt: Date.now()
      }
      const nextParts = targetMessage.parts.map((part) =>
        part.id === settledPart.id ? settledPart : part
      )
      const hasLivePending = nextParts.some(
        (part) =>
          (part.type === 'approval-request' &&
            (part.status === 'pending' || part.status === 'approved') &&
            runtime.approvalGate.isActive(part.toolCallId)) ||
          (part.type === 'execution-badge' &&
            part.status === 'running' &&
            Boolean(part.toolCallId) &&
            runtime.approvalGate.isActive(part.toolCallId!)) ||
          (part.type === 'user-choice-request' &&
            part.status === 'pending' &&
            runtime.userChoiceGate.isActive(part.toolCallId)) ||
          (part.type === 'secret-request' &&
            part.status === 'pending' &&
            runtime.secretGate.isActive(part.toolCallId))
      )
      const nextIsStreaming = Boolean(targetMessage.isStreaming && hasLivePending)
      const completedAt =
        !nextIsStreaming && targetMessage.completedAt === undefined
          ? Date.now()
          : targetMessage.completedAt
      db.upsertMessage({
        ...targetMessage,
        parts: nextParts,
        isStreaming: nextIsStreaming,
        ...(completedAt !== undefined ? { completedAt } : {})
      })
      sendPartUpdate({
        threadId: input.threadId,
        messageId: input.messageId,
        part: settledPart
      })
      if (!nextIsStreaming) {
        sendStreamDone({
          threadId: input.threadId,
          messageId: input.messageId,
          completedAt
        })
      }
      return {
        accepted: false,
        error: result.error ?? translate("该密码请求已失效，请等待 Agent 重新发起。")
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AGENT_APPROVAL_POLICY_UPDATE,
    (_event, input: UpdateAgentApprovalPolicyInput) => {
      if (
        !input ||
        (input.approvalPolicy !== 'readonly-auto' &&
          input.approvalPolicy !== 'confirm-all' &&
          input.approvalPolicy !== 'full-auto')
      ) {
        return { ok: false }
      }
      turns.updateApprovalPolicy(input.approvalPolicy)
      runtime.updateApprovalPolicy(input.approvalPolicy)
      return { ok: true }
    }
  )

  ipcMain.handle(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, (_event, runId: string) => {
    return subAgentManager.togglePause(runId)
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_STOP_AGENT,
    (_event, input: AbortAgentInput): AgentAbortResult => {
      if (!turns.stop(input.threadId)) {
        return { ok: false, error: translate("当前会话没有正在执行的任务") }
      }
      runtime.secretGate.clearThread(input.threadId)
      sshManager.closeShellSessionsForThread(input.threadId, {
        includeBackgroundTasks: false
      })
      localShellManager.closeShellSessionsForThread(input.threadId, {
        includeBackgroundTasks: false
      })
      browserController.releaseAgentControlForThread(input.threadId)
      return { ok: true }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SUBAGENT_SEND_MESSAGE,
    async (_event, input: SubAgentUserMessageInput): Promise<SubAgentUserMessageResult> => {
      try {
        const result = await subAgentManager.sendUserMessageToSubAgent(
          input.runId,
          input.message,
          buildSubAgentFallbackParentCtx
        )
        if (!result.ok) {
          return { ok: false, error: result.error ?? translate("发送消息失败") }
        }
        const run = subAgentManager.getRun(input.runId)
        return { ok: true, ...(run ? { run } : {}) }
      } catch (error) {
        return {
          ok: false,
          error: errorMessage(error)
        }
      }
    }
  )

  const PREDICTION_CACHE_TTL_MS = 5 * 60_000
  const PREDICTION_TIMEOUT_MS = 6_000
  const predictionCache = new Map<string, { suggestion: string; expiresAt: number }>()
  const predictionInFlight = new Map<string, Promise<string | null>>()
  const predictionControllers = new Map<string, AbortController>()
  const predictionScopeKeys = new Map<string, string>()
  const predictionRequestKeys = new Map<string, string>()

  const isLocalAssistantNotice = (text: string): boolean =>
    /^(?:当前尚未配置模型 API Key|模型接口认证失败|模型接口或模型不存在|模型接口触发限流|模型服务暂时不可用|模型接口请求失败|无法连接模型接口|Agent 执行(?:失败|已中止))/i.test(
      text.trim()
    )

  const extractPredictionContent = (message: ChatMessage): string =>
    selectComposerPredictionText(
      message.role,
      message.parts
        .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
    )

  const buildThreadPredictionHistory = (
    rawMessages: readonly ChatMessage[]
  ): Array<{ role: 'user' | 'assistant'; content: string }> =>
    rawMessages.flatMap((message) => {
      if (message.isStreaming || message.status === 'failed') return []
      const content = extractPredictionContent(message)
      if (!content) return []
      if (
        message.role === 'assistant' &&
        message.status !== 'completed' &&
        isLocalAssistantNotice(content)
      ) {
        return []
      }
      return [{ role: message.role, content }]
    })

  const predictionHistoryKey = (
    messages: readonly { role: 'user' | 'assistant'; content: string }[]
  ): string =>
    createHash('sha256')
      .update(messages.map((message) => `${message.role}:${message.content}`).join('\n'))
      .digest('hex')
      .slice(0, 16)

  const runComposerPrediction = async (
    key: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    contextLabel: string,
    modelSeed: string,
    scope: string,
    requestId?: string
  ): Promise<string | null> => {
    const settings = db.getSettings()
    const apiKey = readStoredApiKey().trim()
    if (!apiKey || !settings.apiBaseURL.trim()) return null
    const currentRuntimeModel = resolveRuntimeModel(
      settings,
      modelSeed || settings.selectedModelId
    )
    if (!currentRuntimeModel.modelId) return null
    const fastPreset = findFastPredictionModelPreset(
      settings.discoveredModels,
      currentRuntimeModel,
      settings.apiBaseURL
    )
    const runtimeModel = fastPreset
      ? resolveRuntimeModel(settings, fastPreset.id)
      : currentRuntimeModel
    if (!runtimeModel.modelId) return null
    const reasoningEffort = resolveFastReasoningEffortForModel(runtimeModel)
    const finalKey = `${key}:${runtimeModel.baseURL}:${runtimeModel.modelId}:${reasoningEffort}`
    const cached = predictionCache.get(finalKey)
    if (cached && cached.expiresAt > Date.now()) return cached.suggestion
    if (cached) predictionCache.delete(finalKey)
    const inFlight = predictionInFlight.get(finalKey)
    const inFlightController = predictionControllers.get(finalKey)
    if (inFlight && inFlightController && !inFlightController.signal.aborted) {
      if (requestId) predictionRequestKeys.set(requestId, finalKey)
      return inFlight
    }
    const previousScopeKey = predictionScopeKeys.get(scope)
    if (previousScopeKey && previousScopeKey !== finalKey) {
      predictionControllers.get(previousScopeKey)?.abort()
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PREDICTION_TIMEOUT_MS)
    const task = predictNextUserMessage({
      messages: history,
      contextLabel,
      config: {
        baseURL: runtimeModel.baseURL,
        apiKey,
        modelId: runtimeModel.modelId,
        ...(runtimeModel.providerName ? { providerName: runtimeModel.providerName } : {}),
        reasoningEffort
      },
      abortSignal: controller.signal
    })
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer)
        if (predictionControllers.get(finalKey) === controller) {
          predictionInFlight.delete(finalKey)
          predictionControllers.delete(finalKey)
          if (predictionScopeKeys.get(scope) === finalKey) predictionScopeKeys.delete(scope)
          for (const [registeredRequestId, registeredKey] of predictionRequestKeys) {
            if (registeredKey === finalKey) predictionRequestKeys.delete(registeredRequestId)
          }
        }
      })
    predictionInFlight.set(finalKey, task)
    predictionControllers.set(finalKey, controller)
    predictionScopeKeys.set(scope, finalKey)
    if (requestId) predictionRequestKeys.set(requestId, finalKey)
    const suggestion = await task
    if (suggestion) {
      if (predictionCache.size >= 120) {
        const oldest = predictionCache.keys().next().value
        if (oldest !== undefined) predictionCache.delete(oldest)
      }
      predictionCache.set(finalKey, {
        suggestion,
        expiresAt: Date.now() + PREDICTION_CACHE_TTL_MS
      })
    }
    return suggestion
  }

  ipcMain.handle(
    IPC_CHANNELS.COMPOSER_PREDICT_CANCEL,
    (_event, input: ComposerPredictCancelInput) => {
      const requestId = input?.requestId?.trim()
      if (!requestId) return { ok: false }
      const key = predictionRequestKeys.get(requestId)
      if (!key) return { ok: true }
      predictionRequestKeys.delete(requestId)
      predictionControllers.get(key)?.abort()
      return { ok: true }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.COMPOSER_PREDICT,
    async (_event, input: ComposerPredictInput): Promise<ComposerPredictResult> => {
      try {
        if (input.subagentRunId) {
          const run = subAgentManager.getRun(input.subagentRunId)
          if (!run) return { ok: false, error: translate("子代理不存在") }
          const rawMessages = run.messages ?? []
          const last = rawMessages[rawMessages.length - 1]
          if (!last || last.from !== 'subagent') return { ok: true }
          const history = rawMessages.map((message) => ({
            role: message.from === 'subagent' ? ('assistant' as const) : ('user' as const),
            content: message.content
          }))
          const key = `sub:${run.id}:${last.id}:${predictionHistoryKey(history)}`
          const suggestion = await runComposerPrediction(
            key,
            history,
            `${run.title} · ${run.hostAlias}`,
            run.modelId ?? '',
            `sub:${run.id}`,
            input.requestId
          )
          const refreshedRun = subAgentManager.getRun(input.subagentRunId)
          const refreshedMessages = refreshedRun?.messages ?? []
          const refreshedLast = refreshedMessages[refreshedMessages.length - 1]
          if (
            !refreshedRun ||
            !refreshedLast ||
            refreshedLast.from !== 'subagent' ||
            refreshedLast.id !== last.id ||
            refreshedLast.content.length !== last.content.length
          ) {
            return { ok: true }
          }
          return suggestion ? { ok: true, suggestion } : { ok: true }
        }

        if (input.threadId) {
          const thread = db.listThreads().find((item) => item.id === input.threadId)
          if (!thread) return { ok: false, error: translate("会话不存在") }
          const rawMessages = db.listMessagesByThread(thread.id)
          const history = buildThreadPredictionHistory(rawMessages)
          const lastMessage = [...rawMessages]
            .reverse()
            .find((message) =>
              message.parts.some((part) => part.type === 'text' && part.text.trim())
            )
          if (!lastMessage || lastMessage.role !== 'assistant' || lastMessage.isStreaming) {
            return { ok: true }
          }
          const lastMessageText = extractPredictionContent(lastMessage)
          if (
            !lastMessageText ||
            lastMessage.status === 'failed' ||
            (lastMessage.status !== 'completed' && isLocalAssistantNotice(lastMessageText))
          ) {
            return { ok: true }
          }
          const lastHistory = history[history.length - 1]
          if (
            !lastHistory ||
            lastHistory.role !== 'assistant' ||
            lastHistory.content !== lastMessageText
          ) {
            return { ok: true }
          }
          const key = `thread:${thread.id}:${lastMessage.id}:${predictionHistoryKey(history)}`
          const suggestion = await runComposerPrediction(
            key,
            history,
            thread.title || translate("当前会话"),
            thread.modelId ?? '',
            `thread:${thread.id}`,
            input.requestId
          )
          const refreshedMessages = db.listMessagesByThread(thread.id)
          const refreshedLast = [...refreshedMessages]
            .reverse()
            .find((message) =>
              message.parts.some((part) => part.type === 'text' && part.text.trim())
            )
          if (
            !refreshedLast ||
            refreshedLast.id !== lastMessage.id ||
            refreshedLast.isStreaming ||
            refreshedLast.status === 'failed' ||
            extractPredictionContent(refreshedLast) !== lastMessageText
          ) {
            return { ok: true }
          }
          return suggestion ? { ok: true, suggestion } : { ok: true }
        }
        return { ok: false, error: translate("缺少会话上下文") }
      } catch (error) {
        return {
          ok: false,
          error: errorMessage(error)
        }
      }
    }
  )

  ipcMain.on(IPC_CHANNELS.THEME_NATIVE, (_event, mode: ThemeMode) => {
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

  ipcMain.on(IPC_CHANNELS.WINDOW_OPEN_DEVTOOLS, (event) => {
    const contents = event.sender
    if (contents.isDevToolsOpened()) {
      contents.devToolsWebContents?.focus()
      return
    }
    contents.openDevTools({ mode: 'detach' })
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
