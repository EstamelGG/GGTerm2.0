import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import type {
  ListLocalDirectoryResult,
  ReadLocalFileResult,
  WriteLocalFileResult
} from '@shared/ipc'
import { getPathDisplayName, hasExplicitPathRoot } from '@shared/local-path'
import { getBridge } from '../state/bridge'
import { FileEditorModal, type FileEditorTarget } from './FileEditorModal'
import { CloseIcon } from './Icons'

type FileToastTone = 'success' | 'error' | 'info'

interface FileToast {
  id: string
  message: string
  tone: FileToastTone
}

interface LocalFileActionsValue {
  openLocalPath: (path: string, mode?: 'auto' | 'editor' | 'external') => Promise<void>
  openExternal: (path: string) => Promise<void>
  revealPath: (path: string) => Promise<void>
  listDirectory: (path: string) => Promise<ListLocalDirectoryResult>
  saveFile: (path: string, content: string, baseDir?: string) => Promise<WriteLocalFileResult>
  notify: (message: string, tone?: FileToastTone) => void
}

const LocalFileActionsContext = createContext<LocalFileActionsValue | null>(null)

export function useLocalFileActions(): LocalFileActionsValue {
  const value = useContext(LocalFileActionsContext)
  if (!value) {
    throw new Error('useLocalFileActions must be used within LocalFileActionsProvider')
  }
  return value
}

interface LocalFileActionsProviderProps {
  localDirs: string[]
  children: ReactNode
}

export function LocalFileActionsProvider({
  localDirs,
  children
}: LocalFileActionsProviderProps) {
  const bridge = useMemo(() => getBridge(), [])
  const primaryBaseDir = localDirs[0]
  const [editorTarget, setEditorTarget] = useState<FileEditorTarget | null>(null)
  const [toasts, setToasts] = useState<FileToast[]>([])
  const toastTimersRef = useRef<Map<string, number>>(new Map())

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      toastTimersRef.current.delete(id)
    }
    setToasts((prev) => prev.filter((toast) => toast.id !== id))
  }, [])

  const notify = useCallback(
    (message: string, tone: FileToastTone = 'info') => {
      const id = `file-toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setToasts((prev) => [...prev.slice(-2), { id, message, tone }])
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id)
        setToasts((prev) => prev.filter((toast) => toast.id !== id))
      }, 4200)
      toastTimersRef.current.set(id, timer)
    },
    []
  )

  useEffect(() => {
    return () => {
      for (const timer of toastTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      toastTimersRef.current.clear()
    }
  }, [])

  const baseDirFor = useCallback(
    (targetPath: string) =>
      hasExplicitPathRoot(targetPath) ? undefined : primaryBaseDir,
    [primaryBaseDir]
  )

  const openExternal = useCallback(
    async (targetPath: string) => {
      try {
        const result = await bridge.openLocalPathExternal(
          targetPath,
          baseDirFor(targetPath)
        )
        if (!result.ok) {
          notify(
            `无法外部打开 ${getPathDisplayName(targetPath)}：${result.error ?? '系统未返回可用应用'}`,
            'error'
          )
        }
      } catch (error) {
        notify(
          `无法外部打开 ${getPathDisplayName(targetPath)}：${
            error instanceof Error ? error.message : '系统调用失败'
          }`,
          'error'
        )
      }
    },
    [baseDirFor, bridge, notify]
  )

  const revealPath = useCallback(
    async (targetPath: string) => {
      try {
        const result = await bridge.revealLocalPath(targetPath, baseDirFor(targetPath))
        if (!result.ok) {
          notify(
            `无法定位 ${getPathDisplayName(targetPath)}：${result.error ?? '文件管理器不可用'}`,
            'error'
          )
        }
      } catch (error) {
        notify(
          `无法定位 ${getPathDisplayName(targetPath)}：${
            error instanceof Error ? error.message : '系统调用失败'
          }`,
          'error'
        )
      }
    },
    [baseDirFor, bridge, notify]
  )

  const openLocalPath = useCallback(
    async (targetPath: string, mode: 'auto' | 'editor' | 'external' = 'auto') => {
      const cleaned = targetPath.trim()
      if (!cleaned) {
        notify('路径为空，无法打开', 'error')
        return
      }
      if (mode === 'external') {
        await openExternal(cleaned)
        return
      }

      const baseDir = baseDirFor(cleaned)
      let result: ReadLocalFileResult
      try {
        result = await bridge.readLocalFile(cleaned, baseDir)
      } catch (error) {
        notify(
          `无法打开 ${getPathDisplayName(cleaned)}：${
            error instanceof Error ? error.message : '读取路径失败'
          }`,
          'error'
        )
        return
      }
      if (!result.ok) {
        notify(
          `无法打开 ${getPathDisplayName(cleaned)}：${result.error ?? '路径不可用'}`,
          'error'
        )
        return
      }
      if (result.kind === 'directory') {
        await openExternal(result.path ?? cleaned)
        return
      }
      setEditorTarget({
        path: result.path ?? cleaned,
        baseDir,
        initial: result
      })
    },
    [baseDirFor, bridge, notify, openExternal]
  )

  useEffect(() => {
    return bridge.onOpenLocalPathRequest((request) => {
      void openLocalPath(request.path, request.mode ?? 'auto')
    })
  }, [bridge, openLocalPath])

  const listDirectory = useCallback(
    async (targetPath: string): Promise<ListLocalDirectoryResult> => {
      try {
        return await bridge.listLocalDirectory(targetPath, baseDirFor(targetPath))
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : '读取目录失败'
        }
      }
    },
    [baseDirFor, bridge]
  )

  const saveFile = useCallback(
    async (
      targetPath: string,
      content: string,
      baseDir?: string
    ): Promise<WriteLocalFileResult> => {
      try {
        return await bridge.writeLocalFile(
          targetPath,
          content,
          baseDir ?? baseDirFor(targetPath)
        )
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : '保存文件失败'
        }
      }
    },
    [baseDirFor, bridge]
  )

  const value = useMemo<LocalFileActionsValue>(
    () => ({
      openLocalPath,
      openExternal,
      revealPath,
      listDirectory,
      saveFile,
      notify
    }),
    [listDirectory, notify, openExternal, openLocalPath, revealPath, saveFile]
  )

  const toastPortal =
    typeof document !== 'undefined'
      ? createPortal(
          <div className="pointer-events-none fixed bottom-5 right-5 z-[95] flex max-w-[min(380px,calc(100vw-32px))] flex-col items-end gap-2">
            {toasts.map((toast) => (
              <div
                key={toast.id}
                role={toast.tone === 'error' ? 'alert' : 'status'}
                className={`pointer-events-auto flex w-full items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed ${
                  toast.tone === 'error'
                    ? 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
                    : toast.tone === 'success'
                      ? 'border-[var(--border-hairline)] bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)]'
                }`}
                style={{ boxShadow: 'var(--shadow-popover)' }}
              >
                <span
                  aria-hidden="true"
                  className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${
                    toast.tone === 'error'
                      ? 'bg-[var(--status-err-dot)]'
                      : toast.tone === 'success'
                        ? 'bg-[var(--status-ok-dot)]'
                        : 'bg-[var(--accent)]'
                  }`}
                />
                <span className="min-w-0 flex-1 break-words">{toast.message}</span>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="关闭提示"
                  className="-mr-1 mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-black/10"
                >
                  <CloseIcon size={9} />
                </button>
              </div>
            ))}
          </div>,
          document.body
        )
      : null

  return (
    <LocalFileActionsContext.Provider value={value}>
      {children}
      {editorTarget && (
        <FileEditorModal
          key={`${editorTarget.path}:${editorTarget.initial.modifiedAt ?? 0}`}
          target={editorTarget}
          onClose={() => setEditorTarget(null)}
          onSave={saveFile}
          onOpenExternal={openExternal}
          onReveal={revealPath}
          onNotify={notify}
        />
      )}
      {toastPortal}
    </LocalFileActionsContext.Provider>
  )
}
