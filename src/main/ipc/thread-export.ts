import { join } from 'node:path'
import { app, dialog, ipcMain, Notification, type BrowserWindow, type WebContents } from 'electron'
import { translate } from '@shared/i18n'
import { errorMessage } from '@shared/error-message'
import { IPC_CHANNELS, type ThreadExportMode, type ThreadExportResult } from '@shared/ipc'
import type { GGTermDatabase } from '../db/database'
import type { ThreadTurns } from '../agent/thread-turns'
import type { ThreadLifecycle } from '../thread-lifecycle'
import { buildShareFileName, buildThreadExportFileName, writeThreadExport } from '../thread-export'

export function registerThreadExportHandlers(
  db: GGTermDatabase,
  turns: ThreadTurns,
  lifecycle: ThreadLifecycle,
  getWindow: () => BrowserWindow | null
) {
  const active = new Map<string, { owner: WebContents; cancel: () => boolean }>()
  ipcMain.handle(IPC_CHANNELS.THREAD_EXPORT_CANCEL, (event, id: string) => {
    const task = active.get(id)
    if (!task || task.owner !== event.sender) return false
    return task.cancel()
  })
  ipcMain.handle(IPC_CHANNELS.THREAD_EXPORT, async (
    event, id: string, mode: ThreadExportMode = 'share'
  ): Promise<ThreadExportResult> => {
    if (mode !== 'share' && mode !== 'diagnostic') {
      return { ok: false, error: translate("不支持的导出类型") }
    }
    const threadId = typeof id === 'string' ? id.trim() : ''
    if (active.has(threadId)) return { ok: false, error: translate("该会话正在导出") }
    const controller = new AbortController()
    let publishing = false
    const abort = () => {
      if (publishing) return false
      controller.abort()
      return true
    }
    const checkClosing = () => { if (lifecycle.isClosing(threadId)) abort() }
    const { signal } = controller
    active.set(threadId, { owner: event.sender, cancel: abort })
    event.sender?.once('destroyed', abort)
    try {
      lifecycle.assertOpen(threadId)
      const thread = threadId && db.getThread(threadId)
      if (!thread) return { ok: false, error: translate("会话不存在") }
      const name = mode === 'share' ? buildShareFileName() : buildThreadExportFileName(thread.title, threadId)
      const options: Electron.SaveDialogOptions = {
        title: mode === 'share' ? translate("导出分享版") : translate("导出诊断版"),
        defaultPath: join(app.getPath('documents'), name),
        filters: [{ name: 'JSON', extensions: ['json'] }]
      }
      const win = getWindow()
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (signal.aborted || result.canceled || !result.filePath) return { ok: false, canceled: true }
      // Do not pin a thread during the native picker. It may be gone by now.
      lifecycle.assertOpen(threadId)
      const saved = await lifecycle.track(threadId, writeThreadExport(db, {
        threadId, mode, filePath: result.filePath, signal,
        environment: {
          appVersion: app.getVersion(), platform: process.platform, arch: process.arch,
          electronVersion: process.versions.electron, nodeVersion: process.versions.node
        },
        pendingMessages: mode === 'diagnostic' ? turns.pending(threadId) : undefined,
        onBatch: checkClosing,
        beforePublish: () => {
          // A deletion can start while the last write is being synced/closed.
          // Once submitted, an atomic rename cannot be canceled.
          checkClosing()
          publishing = true
        }
      }))
      try {
        if (Notification.isSupported()) {
          new Notification({ title: `GGTerm2 · ${translate("会话已导出")}`, body: saved.filePath }).show()
        }
      } catch {
        // Notification availability does not affect a successfully published file.
      }
      return { ok: true, ...saved }
    } catch (error) {
      if (signal.aborted) return { ok: false, canceled: true }
      return { ok: false, error: translate("写入导出文件失败：{0}", { 0: errorMessage(error) }) }
    } finally {
      event.sender?.off('destroyed', abort)
      active.delete(threadId)
    }
  })
  return () => {
    for (const task of active.values()) task.cancel()
  }
}
