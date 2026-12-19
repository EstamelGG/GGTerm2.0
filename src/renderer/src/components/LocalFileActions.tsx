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
import {
  getPathDisplayName,
  formatPathMiddleEllipsis,
  hasExplicitPathRoot,
  looksLikeDirectoryPath
} from '@shared/local-path'
import type { HostRecord } from '@shared/types'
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
  openRemotePath: (path: string, hostId: string) => Promise<void>
  openHostShell: (hostId: string) => void
  getKnownHost: (hostId: string) => HostRecord | undefined
  openExternal: (path: string) => Promise<void>
  revealPath: (path: string) => Promise<void>
  listDirectory: (path: string) => Promise<ListLocalDirectoryResult>
  saveFile: (path: string, content: string, baseDir?: string) => Promise<WriteLocalFileResult>
  resolveLocalPathTarget: (path: string) => ResolvedLocalPathTarget
  isLocalPathAccessible: (path: string) => boolean
  remoteHosts: HostRecord[]
  notify: (message: string, tone?: FileToastTone) => void
}

export interface ResolvedLocalPathTarget {
  path: string
  isDirectory: boolean
  unresolvedTruncated: boolean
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
  localFiles?: string[]
  sessionTempDir?: string | null
  remoteHosts?: HostRecord[]
  knownHosts?: HostRecord[]
  remoteThreadId?: string | null
  hostAccountScope?: Record<string, string[]>
  onOpenHostShell?: (hostId: string) => void
  onBeforeSideEffect?: () => Promise<unknown> | unknown
  children: ReactNode
}

function isTruncatedLocalPath(value: string): boolean {
  return /(?:\.{2,}|…)/.test(value)
}

function matchTruncatedLocalPath(
  value: string,
  directories: readonly string[]
): string | null {
  const parts = value.split(/(?:\.{2,}|…)/)
  if (parts.length !== 2) return null
  const [head = '', tail = ''] = parts
  const normalizedTail = tail.replace(/[\\/]+$/, '')
  if (!head || !normalizedTail) return null
  return (
    directories.find((dir) => {
      const normalizedDir = dir.replace(/[\\/]+$/, '')
      return normalizedDir.startsWith(head) && normalizedDir.endsWith(normalizedTail)
    }) ?? null
  )
}

function comparablePath(value: string): string {
  return value.trim().replace(/[\\/]+$/, '')
}

function normalizeLocalPathForCompare(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const value = trimmed.replace(/\\/g, '/')
  const driveMatch = value.match(/^([A-Za-z]:)(\/|$)/)
  const isUnixAbsolute = value.startsWith('/')
  const prefix = driveMatch
    ? `${driveMatch[1]!.toLowerCase()}/`
    : isUnixAbsolute
      ? '/'
      : ''
  const rest = driveMatch
    ? value.slice(driveMatch[0].length)
    : isUnixAbsolute
      ? value.slice(1)
      : value
  const parts: string[] = []
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') {
        parts.pop()
      } else if (!prefix) {
        parts.push('..')
      }
      continue
    }
    parts.push(segment)
  }
  return `${prefix}${parts.join('/')}` || prefix
}

export function LocalFileActionsProvider({
  localDirs,
  localFiles = [],
  sessionTempDir,
  remoteHosts = [],
  knownHosts = [],
  remoteThreadId = null,
  hostAccountScope,
  onOpenHostShell,
  onBeforeSideEffect,
  children
}: LocalFileActionsProviderProps) {
  const bridge = useMemo(() => getBridge(), [])
  const onBeforeSideEffectRef = useRef(onBeforeSideEffect)
  onBeforeSideEffectRef.current = onBeforeSideEffect
  const onOpenHostShellRef = useRef(onOpenHostShell)
  onOpenHostShellRef.current = onOpenHostShell
  const knownHostById = useMemo(
    () => new Map(knownHosts.map((host) => [host.id, host])),
    [knownHosts]
  )
  const effectiveLocalDirs = useMemo(
    () => (localDirs.length > 0 ? localDirs : sessionTempDir ? [sessionTempDir] : []),
    [localDirs, sessionTempDir]
  )
  const primaryBaseDir = effectiveLocalDirs[0]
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

  const resolveLocalPathTarget = useCallback(
    (rawPath: string): ResolvedLocalPathTarget => {
      const value = rawPath.trim()
      const truncated = isTruncatedLocalPath(value)
      const matched = truncated ? matchTruncatedLocalPath(value, effectiveLocalDirs) : null
      const resolvedPath = matched ?? value
      const normalized = comparablePath(resolvedPath)
      const matchesKnownDir = effectiveLocalDirs.some(
        (dir) => comparablePath(dir) === normalized
      )
      return {
        path: resolvedPath,
        isDirectory:
          Boolean(matched) ||
          matchesKnownDir ||
          looksLikeDirectoryPath(resolvedPath),
        unresolvedTruncated: truncated && !matched
      }
    },
    [effectiveLocalDirs]
  )

  const isLocalPathAccessible = useCallback(
    (rawPath: string): boolean => {
      const trimmed = rawPath.trim()
      if (!trimmed) return false
      const isExplicit =
        hasExplicitPathRoot(trimmed) || /^\.{1,2}[\\/]/.test(trimmed)
      if (!isExplicit) return false
      const candidateRaw = hasExplicitPathRoot(trimmed)
        ? trimmed
        : primaryBaseDir
          ? `${primaryBaseDir.replace(/[\\/]+$/, '')}/${trimmed}`
          : ''
      const candidate = normalizeLocalPathForCompare(candidateRaw)
      if (!candidate) return false
      const authorizedFiles = new Set(
        localFiles.map(normalizeLocalPathForCompare).filter(Boolean)
      )
      if (authorizedFiles.has(candidate)) return true
      const authorizedRoots = [
        ...(sessionTempDir ? [sessionTempDir] : []),
        ...localDirs
      ]
        .map(normalizeLocalPathForCompare)
        .filter(Boolean)
      return authorizedRoots.some(
        (root) =>
          root === '/' ||
          candidate === root ||
          candidate.startsWith(`${root}/`)
      )
    },
    [localDirs, localFiles, primaryBaseDir, sessionTempDir]
  )

  const openExternal = useCallback(
    async (targetPath: string) => {
      const resolved = resolveLocalPathTarget(targetPath)
      if (resolved.unresolvedTruncated) {
        notify(
          `无法外部打开 ${getPathDisplayName(targetPath)}：路径已缩写，无法解析完整路径`,
          'error'
        )
        return
      }
      const resolvedPath = resolved.path
      try {
        const result = await bridge.openLocalPathExternal(
          resolvedPath,
          baseDirFor(resolvedPath)
        )
        if (!result.ok) {
          notify(
            `无法外部打开 ${getPathDisplayName(resolvedPath)}：${result.error ?? '系统未返回可用应用'}`,
            'error'
          )
        }
      } catch (error) {
        notify(
          `无法外部打开 ${getPathDisplayName(resolvedPath)}：${
            error instanceof Error ? error.message : '系统调用失败'
          }`,
          'error'
        )
      }
    },
    [baseDirFor, bridge, notify, resolveLocalPathTarget]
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

      const resolved = resolveLocalPathTarget(cleaned)
      if (resolved.unresolvedTruncated) {
        notify(
          `无法打开 ${getPathDisplayName(cleaned)}：路径已缩写，无法解析完整路径`,
          'error'
        )
        return
      }
      const resolvedPath = resolved.path
      const baseDir = baseDirFor(resolvedPath)
      let result: ReadLocalFileResult
      try {
        result = await bridge.readLocalFile(resolvedPath, baseDir)
      } catch (error) {
        notify(
          `无法打开 ${getPathDisplayName(resolvedPath)}：${
            error instanceof Error ? error.message : '读取路径失败'
          }`,
          'error'
        )
        return
      }
      if (!result.ok) {
        notify(
          `无法打开 ${getPathDisplayName(resolvedPath)}：${result.error ?? '路径不可用'}`,
          'error'
        )
        return
      }
      if (result.kind === 'directory') {
        await openExternal(result.path ?? resolvedPath)
        return
      }
      setEditorTarget({
        path: result.path ?? resolvedPath,
        baseDir,
        initial: result
      })
    },
    [baseDirFor, bridge, notify, openExternal, resolveLocalPathTarget]
  )

  const openRemotePath = useCallback(
    async (targetPath: string, hostId: string) => {
      const cleaned = targetPath.trim()
      if (!cleaned) {
        notify('远程路径为空，无法打开', 'error')
        return
      }
      if (remoteHosts.length === 0) {
        notify('当前会话没有已授权的远程主机，无法通过 SFTP 打开该路径', 'error')
        return
      }

      const host = remoteHosts.find((item) => item.id === hostId)
      if (!host) {
        notify(`主机「${hostId}」当前不在会话授权范围内，无法读取该远程文件`, 'error')
        return
      }

      notify(
        `正在通过 SFTP 读取 ${host.alias}:${formatPathMiddleEllipsis(cleaned)}…`,
        'info'
      )
      try {
        const result = await bridge.readRemoteFile({
          ...(remoteThreadId ? { threadId: remoteThreadId } : {}),
          hostId: host.id,
          path: cleaned,
          ...(hostAccountScope ? { hostAccountScope } : {})
        })
        if (!result.ok) {
          notify(
            `无法打开远程路径 ${formatPathMiddleEllipsis(cleaned)}（${host.alias}）：${
              result.error ?? '读取远程文件失败'
            }`,
            'error'
          )
          return
        }
        if (result.kind === 'directory') {
          notify(
            `${host.alias}:${formatPathMiddleEllipsis(cleaned)} 是远程目录，当前文件查看器仅支持打开远程文件`,
            'info'
          )
          return
        }
        setEditorTarget({
          path: result.path ?? cleaned,
          initial: result,
          remote: {
            hostId: host.id,
            hostAlias: host.alias,
            endpoint: `${host.hostname}:${host.port || 22}`
          }
        })
      } catch (error) {
        notify(
          `无法打开远程路径 ${formatPathMiddleEllipsis(cleaned)}（${host.alias}）：${
            error instanceof Error ? error.message : '读取远程文件失败'
          }`,
          'error'
        )
      }
    },
    [bridge, hostAccountScope, notify, remoteHosts, remoteThreadId]
  )

  const getKnownHost = useCallback(
    (hostId: string): HostRecord | undefined => knownHostById.get(hostId.trim()),
    [knownHostById]
  )

  const openHostShell = useCallback(
    (hostId: string) => {
      const cleaned = hostId.trim()
      if (!cleaned) return
      const host = knownHostById.get(cleaned)
      if (!host) {
        notify(`主机不存在：${cleaned}`, 'error')
        return
      }
      const handler = onOpenHostShellRef.current
      if (!handler) {
        notify('当前界面无法打开远程 Shell', 'error')
        return
      }
      handler(host.id)
    },
    [knownHostById, notify]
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
        await Promise.resolve(onBeforeSideEffectRef.current?.())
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
      openRemotePath,
      openHostShell,
      getKnownHost,
      openExternal,
      revealPath,
      listDirectory,
      saveFile,
      resolveLocalPathTarget,
      isLocalPathAccessible,
      remoteHosts,
      notify
    }),
    [
      listDirectory,
      notify,
      openExternal,
      openHostShell,
      openLocalPath,
      openRemotePath,
      getKnownHost,
      isLocalPathAccessible,
      remoteHosts,
      resolveLocalPathTarget,
      revealPath,
      saveFile
    ]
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
          key={`${editorTarget.remote?.hostId ?? 'local'}:${editorTarget.path}:${editorTarget.initial.modifiedAt ?? 0}`}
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
