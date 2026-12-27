import { randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { translate } from '@shared/i18n'
import type { ThreadExportMode } from '@shared/ipc'
import type { ChatMessage, PendingMessage } from '@shared/types'
import { aiDebugStore } from './agent/ai-debug-store'
import type { GGTermDatabase } from './db/database'

export const THREAD_EXPORT_FORMAT = 'ggterm2-thread-export'
export const THREAD_EXPORT_VERSION = 1
const SHARE_FORMAT = 'ggterm2-thread-share'
const MAX_BATCH_BYTES = 128 * 1024
const MAX_BATCH_ITEMS = 64

export interface ThreadExportEnvironment {
  appVersion: string
  platform: string
  arch: string
  electronVersion?: string
  nodeVersion?: string
}

export interface ThreadExportRuntimeState {
  pendingMessages?: PendingMessage[]
}

interface ExportOptions extends ThreadExportRuntimeState {
  threadId: string
  filePath: string
  mode: ThreadExportMode
  environment: ThreadExportEnvironment
  signal?: AbortSignal
  onBatch?: (bytes: number) => void
  beforePublish?: () => void
}

function diagnosticMetadata(db: GGTermDatabase, threadId: string, environment: ThreadExportEnvironment) {
  const thread = db.getThread(threadId)
  if (!thread) throw new Error(translate("会话不存在"))
  return {
    format: THREAD_EXPORT_FORMAT,
    version: THREAD_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    environment,
    thread,
    project: thread.projectId ? db.getProject(thread.projectId) : null,
    projectScopeState: db.getThreadProjectScopeState(threadId),
    contextSummary: db.getContextSummary(threadId)
  }
}

// Preserve the synchronous v1 API for callers that explicitly need an in-memory bundle.
// The desktop export path streams each section instead.
export function buildThreadExportBundle(
  db: GGTermDatabase,
  threadId: string,
  environment: ThreadExportEnvironment,
  runtimeState: ThreadExportRuntimeState = {}
) {
  const source = db.openThreadExport(threadId)
  if (!source) return null
  try {
    const messages = Array.from(source.messages)
    const modelTranscripts = Object.fromEntries(source.transcripts)
    const subAgents = Array.from(source.subAgents)
    const auditLogs = Array.from(source.auditLogs)
    const aiDebugRounds = Array.from(aiDebugStore.snapshotThreadRounds(threadId))
    const pendingMessages = runtimeState.pendingMessages ?? []
    return {
      ...diagnosticMetadata(db, threadId, environment),
      counts: {
        messages: messages.length,
        modelTranscripts: Object.keys(modelTranscripts).length,
        subAgents: subAgents.length,
        auditLogs: auditLogs.length,
        aiDebugRounds: aiDebugRounds.length,
        pendingMessages: pendingMessages.length
      },
      pendingMessages, messages, modelTranscripts, subAgents, auditLogs, aiDebugRounds
    }
  } finally {
    source.close()
  }
}

// Explicit allowlist. New part types and newly added message metadata stay private.
function* sharedMessages(messages: Iterable<ChatMessage>) {
  for (const message of messages) {
    if (message.isStreaming || message.status === 'failed') continue
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = message.parts.flatMap(part =>
      part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
    ).join('\n\n')
    if (text.trim()) yield { role: message.role, text }
  }
}

function* arraySection(name: string, values: Iterable<unknown>) {
  yield ',"' + name + '":['
  let count = 0
  for (const value of values) {
    yield (count ? ',' : '') + JSON.stringify(value)
    count++
  }
  yield ']'
  return count
}

type ExportSource = NonNullable<ReturnType<GGTermDatabase['openThreadExport']>>

function* encodeSnapshot(
  source: ExportSource,
  metadata: ReturnType<typeof diagnosticMetadata> | null,
  pendingMessages: PendingMessage[],
  debug: ReturnType<typeof aiDebugStore.snapshotThreadRounds>,
  counts: Record<'pendingMessages' | 'messages' | 'modelTranscripts' | 'subAgents' | 'auditLogs' | 'aiDebugRounds', number>
) {
  const header = metadata ?? { format: SHARE_FORMAT, version: 1 }
  yield JSON.stringify(header).slice(0, -1)
  if (!metadata) {
    counts.messages = yield* arraySection('messages', sharedMessages(source.messages))
    if (!counts.messages) throw new Error(translate("会话中没有可分享的正文"))
    yield '}'
    return
  }
  counts.pendingMessages = yield* arraySection('pendingMessages', pendingMessages)
  counts.messages = yield* arraySection('messages', source.messages)
  yield ',"modelTranscripts":{'
  for (const [id, transcript] of source.transcripts) {
    yield (counts.modelTranscripts ? ',' : '') + JSON.stringify(id) + ':' + JSON.stringify(transcript)
    counts.modelTranscripts++
  }
  yield '}'
  counts.subAgents = yield* arraySection('subAgents', source.subAgents)
  counts.auditLogs = yield* arraySection('auditLogs', source.auditLogs)
  counts.aiDebugRounds = yield* arraySection('aiDebugRounds', debug)
  yield ',"counts":' + JSON.stringify(counts) + '}'
}

export async function writeThreadExport(db: GGTermDatabase, options: ExportOptions) {
  const { mode, threadId, environment, signal, filePath } = options
  if (mode !== 'share' && mode !== 'diagnostic') throw new Error(translate("不支持的导出类型"))
  signal?.throwIfAborted()
  const source = db.openThreadExport(threadId)
  if (!source) throw new Error(translate("会话不存在"))
  const staging = join(dirname(filePath), '.ggterm-export-' + randomUUID() + '.part')
  let ownsStaging = false
  let snapshotOpen = true
  try {
    const diagnostic = mode === 'diagnostic'
    const metadata = diagnostic ? diagnosticMetadata(db, threadId, { ...environment }) : null
    const pending = diagnostic && options.pendingMessages
      ? options.pendingMessages.map(message => ({ ...message })) : []
    const debug = diagnostic ? aiDebugStore.snapshotThreadRounds(threadId) : []
    const counts = { pendingMessages: 0, messages: 0, modelTranscripts: 0, subAgents: 0, auditLogs: 0, aiDebugRounds: 0 }
    const parts = encodeSnapshot(source, metadata, pending, debug, counts)
    let bytes = 0
    const file = await open(staging, 'wx', 0o600)
    ownsStaging = true
    try {
      signal?.throwIfAborted()
      // An attachment can dwarf the batch limit. Encode whole UTF-8 characters
      // into a reusable buffer and yield between writes even within one record.
      const encoder = new TextEncoder()
      const batch = Buffer.allocUnsafe(MAX_BATCH_BYTES)
      let items = 0
      let size = 0
      const flush = async () => {
        signal?.throwIfAborted()
        await file.writeFile(batch.subarray(0, size), { signal })
        bytes += size
        items = 0
        size = 0
        options.onBatch?.(bytes)
        signal?.throwIfAborted()
      }
      for (const part of parts) {
        let offset = 0
        while (offset < part.length) {
          const { read, written } = encoder.encodeInto(part.slice(offset), batch.subarray(size))
          offset += read
          size += written
          items++
          if (offset < part.length || size === MAX_BATCH_BYTES || items >= MAX_BATCH_ITEMS) await flush()
        }
      }
      // A slow final write or fsync no longer needs to pin the SQLite WAL.
      snapshotOpen = false
      source.close()
      if (size > 0) await flush()
      await file.sync()
    } finally {
      await file.close()
    }
    options.beforePublish?.()
    signal?.throwIfAborted()
    await rename(staging, filePath)
    ownsStaging = false
    return {
      filePath, bytes, messageCount: counts.messages, auditLogCount: counts.auditLogs,
      subAgentCount: counts.subAgents, aiDebugRoundCount: counts.aiDebugRounds
    }
  } finally {
    try {
      if (snapshotOpen) source.close()
    } finally {
      if (ownsStaging) await rm(staging, { force: true })
    }
  }
}

export function buildShareFileName(now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `GGTerm2-share-${stamp}.json`
}

export function sanitizeThreadExportFilename(
  title: string,
  fallbackId: string
): string {
  const sanitized = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 48)
  const base =
    sanitized ||
    fallbackId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48) ||
    'thread'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? `_${base}` : base
}

export function buildThreadExportFileName(
  title: string,
  threadId: string,
  now = new Date()
): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `GGTerm2-thread-${sanitizeThreadExportFilename(title, threadId)}-${stamp}.json`
}
