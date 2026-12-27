import { translate } from '@shared/i18n'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app, session, type BrowserWindow, type WebContents } from 'electron'
import { BROWSER_SESSION_PARTITION } from '@shared/browser-url'
import type { BrowserDownloadEntry, BrowserDownloadState } from '@shared/ipc'
import { configureBrowserWebAuthn } from './browser-webauthn'

const MAX_DOWNLOAD_RECORDS = 200
const DOWNLOAD_STATES = new Set<BrowserDownloadState>([
  'progressing',
  'completed',
  'cancelled',
  'interrupted'
])

function isValidDownloadEntry(value: unknown): value is BrowserDownloadEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<BrowserDownloadEntry>
  return (
    typeof entry.id === 'string' &&
    typeof entry.filename === 'string' &&
    typeof entry.url === 'string' &&
    typeof entry.state === 'string' &&
    DOWNLOAD_STATES.has(entry.state as BrowserDownloadState) &&
    typeof entry.receivedBytes === 'number' &&
    typeof entry.totalBytes === 'number' &&
    typeof entry.createdAt === 'number' &&
    typeof entry.updatedAt === 'number'
  )
}

export class BrowserDownloadTracker {
  private entries: BrowserDownloadEntry[] = []
  private readonly listeners = new Set<(entry: BrowserDownloadEntry) => void>()
  private readonly filePath: string

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'browser-downloads.json')
    this.entries = this.load()
  }

  private load(): BrowserDownloadEntry[] {
    try {
      if (!existsSync(this.filePath)) return []
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (!Array.isArray(parsed)) return []
      return parsed
        .filter(isValidDownloadEntry)
        .map((entry) => ({ ...entry, path: typeof entry.path === 'string' ? entry.path : '' }))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_DOWNLOAD_RECORDS)
    } catch {
      return []
    }
  }

  private persist(): void {
    try {
      writeFileSync(this.filePath, JSON.stringify(this.entries), 'utf8')
    } catch {
      // Ignore persistence errors; in-memory download history remains available.
    }
  }

  list(): BrowserDownloadEntry[] {
    return this.entries.map((entry) => ({ ...entry }))
  }

  upsert(entry: BrowserDownloadEntry, options?: { persist?: boolean }): void {
    const index = this.entries.findIndex((item) => item.id === entry.id)
    if (index >= 0) {
      this.entries[index] = entry
    } else {
      this.entries.unshift(entry)
      if (this.entries.length > MAX_DOWNLOAD_RECORDS) {
        this.entries.length = MAX_DOWNLOAD_RECORDS
      }
    }
    if (options?.persist) {
      this.persist()
    }
    for (const listener of this.listeners) {
      try {
        listener({ ...entry })
      } catch {
        // Ignore listener failures so download tracking keeps working.
      }
    }
  }

  onUpdate(listener: (entry: BrowserDownloadEntry) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

export function configureBrowserSession(options: {
  dialogPreload: string
  interactiveWindow: (contents: WebContents) => BrowserWindow | null
  shouldTrustCertificateHost?: (hostname: string) => boolean
}): BrowserDownloadTracker {
  const tracker = new BrowserDownloadTracker()
  const browserSession = session.fromPartition(BROWSER_SESSION_PARTITION)
  browserSession.registerPreloadScript({
    type: 'frame',
    filePath: options.dialogPreload
  })
  configureBrowserWebAuthn(browserSession, options.interactiveWindow)
  if (options.shouldTrustCertificateHost) {
    browserSession.setCertificateVerifyProc((request, callback) => {
      if (options.shouldTrustCertificateHost?.(request.hostname)) callback(0)
      else callback(-3)
    })
  }
  browserSession.on('will-download', (event, item, contents) => {
    const suggestedFilename = path.basename(item.getFilename()) || 'download'

    const id = randomUUID()
    const createdAt = Date.now()
    let initialUrl = ''
    try {
      initialUrl = item.getURL()
    } catch {
      initialUrl = ''
    }

    const buildEntry = (state: BrowserDownloadState): BrowserDownloadEntry => {
      let savePath = ''
      let totalBytes = 0
      let receivedBytes = 0
      let url = initialUrl
      try {
        savePath = item.getSavePath()
      } catch {
        savePath = ''
      }
      try {
        totalBytes = item.getTotalBytes()
      } catch {
        totalBytes = 0
      }
      try {
        receivedBytes = item.getReceivedBytes()
      } catch {
        receivedBytes = 0
      }
      try {
        url = item.getURL() || url
      } catch {
        // Keep the URL captured when the download started.
      }
      return {
        id,
        filename: savePath ? path.basename(savePath) || suggestedFilename : suggestedFilename,
        path: savePath,
        url,
        state,
        receivedBytes,
        totalBytes,
        createdAt,
        updatedAt: Date.now()
      }
    }

    if (!options.interactiveWindow(contents)) {
      // A background action cannot choose a path or silently write a file.
      const cancelled = buildEntry('cancelled')
      event.preventDefault()
      tracker.upsert(cancelled, { persist: true })
      return
    }
    item.setSaveDialogOptions({
      title: translate("保存文件"),
      defaultPath: path.join(app.getPath('downloads'), suggestedFilename)
    })
    tracker.upsert(buildEntry('progressing'), { persist: true })

    item.on('updated', (_updateEvent, state) => {
      tracker.upsert(buildEntry(state === 'interrupted' ? 'interrupted' : 'progressing'))
    })

    item.once('done', (_doneEvent, state) => {
      const nextState: BrowserDownloadState =
        state === 'completed'
          ? 'completed'
          : state === 'cancelled'
            ? 'cancelled'
            : 'interrupted'
      tracker.upsert(buildEntry(nextState), { persist: true })
    })
  })
  return tracker
}

export async function clearBrowserCache(): Promise<void> {
  const browserSession = session.fromPartition(BROWSER_SESSION_PARTITION)
  await Promise.all([
    browserSession.clearCache(),
    browserSession.clearStorageData({ storages: ['cachestorage', 'shadercache'] })
  ])
}
