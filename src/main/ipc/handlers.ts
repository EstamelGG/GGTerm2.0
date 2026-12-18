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
  type BrowserRegisterViewInput,
  type CreateFolderInput,
  type CreateHostInput,
  type CreateProjectInput,
  type ComposerPredictInput,
  type ComposerPredictResult,
  type DataChangedScope,
  type EditAction,
  type FetchUrlTitleResult,
  type ListLocalDirectoryResult,
  type LocalFileEntry,
  type LocalOpenRequestEvent,
  type OpenLocalPathResult,
  type ReadLocalFileResult,
  type RunAgentInput,
  type SendMessageInput,
  type SendMessageResult,
  type ShellLocalStartInput,
  type ShellResizeInput,
  type ShellRemoteStartInput,
  type ShellSessionInput,
  type ShellSessionResult,
  type ShellStartResult,
  type ShellWriteInput,
  type SubAgentUserMessageInput,
  type SubAgentUserMessageResult,
  type TestHostConnectionInput,
  type UpdateThreadPatch,
  type WriteLocalFileResult
} from '@shared/ipc'
import {
  formatFallbackUrlTitle,
  parseComposerInput,
  parseStandaloneUrl,
  sanitizeUrlMentionTitle
} from '@shared/composer-directives'
import { resolveModelContextWindow } from '@shared/context-window'
import { getAllowedHostAccounts } from '@shared/host-utils'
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
  ImageAttachmentInput,
  MessagePart,
  ModelDiscoveryResult,
  ProjectRecord,
  ReasoningEffort,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
  SubAgentRun,
  ThemeMode,
  ThreadRecord
} from '@shared/types'
import type { AgentRuntime } from '../agent/runtime'
import { predictNextUserMessage } from '../agent/composer-prediction'
import type { SubAgentManager, SubAgentParentContext } from '../agent/subagent-manager'
import type { BrowserController } from '../browser/browser-controller'
import type { GGTermDatabase } from '../db/database'
import { getSessionTempDir, removeSessionTempDir } from '../local/default-workspace'
import type { LocalShellManager } from '../local/local-shell-manager'
import type { SshManager } from '../ssh/ssh-manager'
import { IpcDeltaCoalescer } from './delta-coalescer'

const MAX_DIRECTORY_ENTRIES = 500
const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024
const MAX_MEDIA_FILE_BYTES = 80 * 1024 * 1024
const MAX_MEDIA_FILE_MEGABYTES = Math.floor(MAX_MEDIA_FILE_BYTES / (1024 * 1024))
const MAX_URL_TITLE_BYTES = 65_536
const URL_TITLE_TIMEOUT_MS = 4_000
const MAX_MESSAGE_IMAGE_COUNT = 6
const MAX_MESSAGE_IMAGE_BASE64_CHARS = 16 * 1024 * 1024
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
  localShellManager: LocalShellManager,
  browserController: BrowserController,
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

  const sendDataChanged = (scope: DataChangedScope): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.DATA_CHANGED, scope)
  }

  const sendLocalOpenRequest = (request: LocalOpenRequestEvent): void => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.LOCAL_OPEN_REQUEST, request)
  }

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
    const discovered = settings.discoveredModels ?? []
    const findModel = (id: string) =>
      discovered.find((model) => model.id === id) ??
      discovered.find((model) => model.modelId === id)
    const target =
      findModel(requestedModelId) ??
      findModel(settings.selectedModelId) ??
      discovered[0]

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
    const hostsById = new Map(db.listHosts().map((host) => [host.id, host]))
    const hostIds = thread.hostIds.length > 0 ? thread.hostIds : run.hostId ? [run.hostId] : []
    const hosts = hostIds
      .map((id) => hostsById.get(id))
      .filter((host): host is HostRecord => Boolean(host))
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
      localDirs:
        thread.localDirs.length > 0
          ? [...thread.localDirs]
          : [getSessionTempDir(run.threadId)],
      localFiles: [...thread.localFiles],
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
      const rawMessages = db.listMessagesByThread(thread.id)
      const reconciled = rawMessages.map((msg) => {
        let changed = false
        const nextParts = msg.parts.map((part) => {
          if (
            part.type === 'approval-request' &&
            (part.status === 'pending' || part.status === 'approved') &&
            !runtime.approvalGate.isActive(part.toolCallId)
          ) {
            changed = true
            return {
              ...part,
              status: 'rejected' as const,
              resultSummary: '会话已中断，该审批已失效'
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
              resultSummary: '会话已中断，命令可能未完成'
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
              runtime.approvalGate.isActive(part.toolCallId!))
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
      if (
        entry.status === 'pending' &&
        (!entry.toolCallId || !runtime.approvalGate.isActive(entry.toolCallId))
      ) {
        const updated: AuditLogEntry = {
          ...entry,
          status: 'rejected',
          outputPreview: '会话已中断，该审批已失效'
        }
        db.insertAuditLog(updated)
        return updated
      }
      return entry
    })

    return {
      projects: db.listProjects(),
      hosts: existingHosts,
      folders: db.listFolders(),
      threads,
      messagesByThread,
      subAgents: subAgentManager.reconcileInterruptedRuns(),
      auditLogs,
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
      localFiles: input.localFiles ?? [],
      hostIds: input.hostIds,
      hostAccountScope: input.hostAccountScope,
      isPinned: false,
      isSample: false,
      activeSubAgentCount: 0,
      createdAt: now,
      updatedAt: now
    }
    const created = db.insertProject(record)
    sendDataChanged('projects')
    return created
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_UPDATE,
    (_event, projectId: string, patch: Partial<CreateProjectInput>) => {
      const updated = db.updateProject(projectId, patch)
      if (updated) sendDataChanged('projects')
      return updated
    }
  )

  ipcMain.handle(IPC_CHANNELS.PROJECT_DELETE, (_event, projectId: string) => {
    const deleted = db.deleteProject(projectId)
    if (deleted) sendDataChanged('all')
    return { deleted }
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
    IPC_CHANNELS.SHELL_REMOTE_START,
    async (_event, input: ShellRemoteStartInput): Promise<ShellStartResult> => {
      const host = db.listHosts().find((item) => item.id === input.hostId)
      if (!host) {
        return { ok: false, error: `主机不存在：${input.hostId}` }
      }

      const allowedAccounts = input.hostAccountScope
        ? getAllowedHostAccounts(host, input.hostAccountScope)
        : host.accounts
      if (
        input.accountId &&
        allowedAccounts &&
        allowedAccounts.length > 0 &&
        !allowedAccounts.some((account) => account.id === input.accountId)
      ) {
        return { ok: false, error: '该登录账号不在当前项目授权范围内' }
      }

      const scopedHost =
        allowedAccounts && allowedAccounts.length > 0
          ? { ...host, accounts: allowedAccounts }
          : host
      try {
        const session = await sshManager.startShellSession(scopedHost, {
          addressId: input.addressId,
          accountId: input.accountId,
          jumpChainId: input.jumpChainId,
          allHosts: db.listHosts(),
          cols: input.cols,
          rows: input.rows,
          term: input.term
        })
        return { ok: true, sessionId: session.id, label: session.label }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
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
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_WRITE,
    async (_event, input: ShellWriteInput): Promise<ShellSessionResult> => {
      const session = getManagedShellSession(input.sessionId)
      if (!session) {
        return {
          ok: false,
          sessionId: input.sessionId,
          error: 'Shell 会话不存在或已关闭'
        }
      }
      try {
        session.writeInput(input.data)
        return {
          ok: true,
          sessionId: session.id,
          output: '',
          closed: session.isClosed()
        }
      } catch (error) {
        return {
          ok: false,
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_READ,
    async (_event, input: ShellSessionInput): Promise<ShellSessionResult> => {
      const session = getManagedShellSession(input.sessionId)
      if (!session) {
        return {
          ok: false,
          sessionId: input.sessionId,
          error: 'Shell 会话不存在或已关闭'
        }
      }
      try {
        const result = await session.readRaw(
          clampShellWait(input.waitMs, 0),
          clampShellMaxChars(input.maxChars)
        )
        return {
          ok: true,
          sessionId: session.id,
          output: result.output,
          closed: result.closed
        }
      } catch (error) {
        return {
          ok: false,
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_INTERRUPT,
    async (_event, input: ShellSessionInput): Promise<ShellSessionResult> => {
      const session = getManagedShellSession(input.sessionId)
      if (!session) {
        return {
          ok: false,
          sessionId: input.sessionId,
          error: 'Shell 会话不存在或已关闭'
        }
      }
      try {
        const result = await session.interrupt(
          clampShellWait(input.waitMs, 300, 10_000),
          clampShellMaxChars(input.maxChars)
        )
        return {
          ok: true,
          sessionId: session.id,
          output: result.output,
          closed: result.closed
        }
      } catch (error) {
        return {
          ok: false,
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_CLOSE,
    (_event, sessionId: string): { ok: boolean; error?: string } => {
      const closed =
        localShellManager.closeShellSession(sessionId) ||
        sshManager.closeShellSession(sessionId)
      return closed ? { ok: true } : { ok: false, error: 'Shell 会话不存在或已关闭' }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SHELL_RESIZE,
    (_event, input: ShellResizeInput): { ok: boolean; error?: string } => {
      const session = getManagedShellSession(input.sessionId)
      if (!session) {
        return { ok: false, error: 'Shell 会话不存在或已关闭' }
      }
      session.resize(
        Math.max(20, Math.min(240, Math.round(input.cols))),
        Math.max(5, Math.min(80, Math.round(input.rows)))
      )
      return { ok: true }
    }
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

  ipcMain.handle(IPC_CHANNELS.HOST_DELETE, (_event, hostId: string) => {
    const deleted = db.deleteHost(hostId)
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
    IPC_CHANNELS.HOST_MOVE_FOLDER,
    (_event, hostId: string, folderId: string | null) => {
      const updated = db.moveHostFolder(hostId, folderId)
      if (updated) sendDataChanged('hosts')
      return updated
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
    (
      _event,
      options: {
        projectId?: string | null
        localDirs: string[]
        localFiles: string[]
        hostIds: string[]
        hostAccountScope?: Record<string, string[]>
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
      const created = db.insertThread(thread)
      sendDataChanged('threads')
      return created
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_UPDATE,
    (_event, threadId: string, patch: UpdateThreadPatch) => {
      const updated = db.updateThread(threadId, patch)
      if (updated) sendDataChanged('threads')
      return updated
    }
  )

  ipcMain.handle(IPC_CHANNELS.THREAD_FORK, (_event, threadId: string) => {
    const forked = db.forkThread(threadId)
    if (!forked) return null
    sendDataChanged('threads')
    return forked
  })

  ipcMain.handle(IPC_CHANNELS.THREAD_DELETE, (_event, threadId: string) => {
    const deleted = db.deleteThread(threadId)
    if (deleted) {
      sshManager.closeShellSessionsForThread(threadId)
      localShellManager.closeShellSessionsForThread(threadId)
      removeSessionTempDir(threadId)
      sendDataChanged('threads')
    }
    return { deleted }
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
        parts: [
          { id: `part-${randomUUID().slice(0, 8)}`, type: 'text', text: input.content },
          ...createUserImageParts(input.images)
        ]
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
        const completedAt = Date.now()
        db.upsertMessage({
          ...current,
          parts: nextParts,
          isStreaming: false,
          completedAt
        })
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

      const allHosts = db.listHosts()
      const hostsById = new Map(allHosts.map((host) => [host.id, host]))
      const parsedDirective = parseComposerInput(
        input.content,
        allHosts,
        input.localDirs,
        input.activeModes ?? [],
        [],
        input.localFiles
      )
      const effectiveHostIds = Array.from(
        new Set([...input.hostIds, ...parsedDirective.mentionedHostIds])
      )
      const scopedHosts = effectiveHostIds
        .map((hostId) => hostsById.get(hostId))
        .filter((host): host is HostRecord => Boolean(host))
      const history = db.listMessagesByThread(input.threadId)
      const contextSummary = db.getContextSummary(input.threadId)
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
                modelLabel: runtimeModel.modelLabel,
                providerName: runtimeModel.providerName
              },
              contextWindow: runtimeModel.contextWindow,
              reasoningEffort,
              approvalPolicy: input.approvalPolicy,
              localDirs: input.localDirs,
              localFiles: input.localFiles,
              hosts: scopedHosts,
              hostAccountScope: input.hostAccountScope ?? thread.hostAccountScope,
              parsedDirective,
              history,
              contextSummary,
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
              completedAt
            })
            sendStreamDone({
              threadId: input.threadId,
              messageId: input.assistantMessageId,
              completedAt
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
        const cachedDecision = runtime.approvalGate.getCachedDecision(input.toolCallId)
        if (cachedDecision) {
          return {
            accepted: true,
            status: cachedDecision,
            summary:
              cachedDecision === 'approved'
                ? '已批准，正在后台执行'
                : '已拒绝本次操作'
          }
        }
        // Settle any orphaned pending/approved approval persisted from an interrupted run so the UI never stays stuck.
        const staleSummary = '原会话已中断，该审批已失效'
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
                resultSummary: '原会话已中断，命令可能未完成'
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
        summary: decision === 'approved' ? '已批准，正在后台执行' : '已拒绝本次操作'
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, (_event, runId: string) => {
    return subAgentManager.togglePause(runId)
  })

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
          return { ok: false, error: result.error ?? '发送消息失败' }
        }
        const run = subAgentManager.getRun(input.runId)
        return { ok: true, ...(run ? { run } : {}) }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  const predictionCache = new Map<string, string>()
  const predictionInFlight = new Map<string, Promise<string | null>>()

  const runComposerPrediction = async (
    key: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    contextLabel: string,
    modelSeed: string
  ): Promise<string | null> => {
    const cached = predictionCache.get(key)
    if (cached) return cached
    const inFlight = predictionInFlight.get(key)
    if (inFlight) return inFlight
    const settings = db.getSettings()
    const apiKey = readStoredApiKey().trim()
    if (!apiKey || !settings.apiBaseURL.trim()) return null
    const runtimeModel = resolveRuntimeModel(settings, modelSeed || settings.selectedModelId)
    if (!runtimeModel.modelId) return null
    const reasoningEffort = resolveReasoningEffortForModel(runtimeModel, 'low')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 9_000)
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
        predictionInFlight.delete(key)
      })
    predictionInFlight.set(key, task)
    const suggestion = await task
    if (suggestion) {
      if (predictionCache.size >= 120) {
        const oldest = predictionCache.keys().next().value
        if (oldest !== undefined) predictionCache.delete(oldest)
      }
      predictionCache.set(key, suggestion)
    }
    return suggestion
  }

  ipcMain.handle(
    IPC_CHANNELS.COMPOSER_PREDICT,
    async (_event, input: ComposerPredictInput): Promise<ComposerPredictResult> => {
      try {
        if (input.subagentRunId) {
          const run = subAgentManager.getRun(input.subagentRunId)
          if (!run) return { ok: false, error: '子代理不存在' }
          const rawMessages = run.messages ?? []
          const last = rawMessages[rawMessages.length - 1]
          if (!last || last.from !== 'subagent') return { ok: true }
          const history = rawMessages.map((message) => ({
            role: message.from === 'subagent' ? ('assistant' as const) : ('user' as const),
            content: message.content
          }))
          const key = `sub:${run.id}:${last.id}:${last.content.length}:${rawMessages.length}`
          const suggestion = await runComposerPrediction(
            key,
            history,
            `${run.title} · ${run.hostAlias}`,
            run.modelId ?? ''
          )
          return suggestion ? { ok: true, suggestion } : { ok: true }
        }

        if (input.threadId) {
          const thread = db.listThreads().find((item) => item.id === input.threadId)
          if (!thread) return { ok: false, error: '会话不存在' }
          const rawMessages = db.listMessagesByThread(thread.id)
          const history = rawMessages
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
          const lastMessage = [...rawMessages]
            .reverse()
            .find((message) =>
              message.parts.some((part) => part.type === 'text' && part.text.trim())
            )
          if (!lastMessage || lastMessage.role !== 'assistant' || lastMessage.isStreaming) {
            return { ok: true }
          }
          const lastHistory = history[history.length - 1]
          if (!lastHistory || lastHistory.content.startsWith('> Agent 执行失败')) {
            return { ok: true }
          }
          const key = `thread:${thread.id}:${lastMessage.id}:${lastHistory.content.length}:${lastMessage.parts.length}`
          const suggestion = await runComposerPrediction(
            key,
            history,
            thread.title || '当前会话',
            thread.modelId ?? ''
          )
          return suggestion ? { ok: true, suggestion } : { ok: true }
        }
        return { ok: false, error: '缺少会话上下文' }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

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
