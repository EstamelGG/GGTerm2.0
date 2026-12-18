import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { LocalFileEntry } from '@shared/ipc'
import { Collapse } from './Collapse'
import {
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  PlusIcon,
  RefreshIcon
} from './Icons'
import { useLocalFileActions } from './LocalFileActions'

interface LocalFileTreeProps {
  dirs: string[]
  files: string[]
  onAddDir: () => void
  onAddFiles: () => void
  onRemoveDir: (dirPath: string) => void
  onRemoveFile: (filePath: string) => void
}

interface DirectoryState {
  loading?: boolean
  loaded?: boolean
  error?: string
  entries?: LocalFileEntry[]
  total?: number
  truncated?: boolean
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  if (targetPath === rootPath) return true
  const cleanRoot = rootPath.replace(/[\\/]+$/, '')
  return (
    targetPath.startsWith(`${cleanRoot}/`) ||
    targetPath.startsWith(`${cleanRoot}\\`)
  )
}

export function LocalFileTree({
  dirs,
  files,
  onAddDir,
  onAddFiles,
  onRemoveDir,
  onRemoveFile
}: LocalFileTreeProps) {
  const { openLocalPath, openExternal, listDirectory } = useLocalFileActions()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({})
  const directoriesRef = useRef<Record<string, DirectoryState>>({})
  const requestIdsRef = useRef<Record<string, number>>({})
  directoriesRef.current = directories

  const loadDirectory = useCallback(
    async (targetPath: string, force = false) => {
      const current = directoriesRef.current[targetPath]
      if (!force && current?.loaded) return

      const requestId = (requestIdsRef.current[targetPath] ?? 0) + 1
      requestIdsRef.current[targetPath] = requestId
      setDirectories((prev) => ({
        ...prev,
        [targetPath]: {
          ...prev[targetPath],
          loading: true,
          error: undefined
        }
      }))

      const result = await listDirectory(targetPath)
      if (requestIdsRef.current[targetPath] !== requestId) return

      if (!result.ok) {
        setDirectories((prev) => ({
          ...prev,
          [targetPath]: {
            loading: false,
            loaded: true,
            error: result.error ?? '读取目录失败',
            entries: [],
            total: 0,
            truncated: false
          }
        }))
        return
      }

      setDirectories((prev) => ({
        ...prev,
        [targetPath]: {
          loading: false,
          loaded: true,
          entries: result.entries ?? [],
          total: result.total ?? result.entries?.length ?? 0,
          truncated: result.truncated
        }
      }))
    },
    [listDirectory]
  )

  useEffect(() => {
    setDirectories((prev) => {
      const entries = Object.entries(prev)
      const keptEntries = entries.filter(([path]) =>
        dirs.some((root) => isWithinRoot(path, root))
      )
      if (keptEntries.length === entries.length) return prev
      return Object.fromEntries(keptEntries)
    })
    for (const dir of dirs) {
      if (expanded[dir] !== false) {
        void loadDirectory(dir)
      }
    }
  }, [dirs, expanded, loadDirectory])

  const refreshAll = () => {
    const paths = new Set<string>()
    for (const dir of dirs) {
      if (expanded[dir] !== false) paths.add(dir)
    }
    for (const [path, isOpen] of Object.entries(expanded)) {
      if (isOpen && dirs.some((root) => isWithinRoot(path, root))) {
        paths.add(path)
      }
    }
    setDirectories({})
    directoriesRef.current = {}
    for (const path of paths) {
      void loadDirectory(path, true)
    }
  }

  const toggleDirectory = (targetPath: string, currentlyOpen: boolean) => {
    const nextOpen = !currentlyOpen
    setExpanded((prev) => ({ ...prev, [targetPath]: nextOpen }))
    if (nextOpen) {
      void loadDirectory(targetPath)
    }
  }

  const renderDirectoryBody = (dirPath: string, state: DirectoryState | undefined): ReactNode => {
    if (state?.loading && !state.loaded) {
      return (
        <div className="flex items-center gap-1.5 px-2 py-1.5 text-[12px] text-[var(--ink-secondary)]">
          <RefreshIcon size={11} className="animate-spin" />
          <span>加载中…</span>
        </div>
      )
    }

    if (state?.error) {
      return (
        <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] text-[var(--status-err-ink)]">
          <span className="min-w-0 truncate" title={state.error}>
            {state.error}
          </span>
          <button
            type="button"
            onClick={() => void loadDirectory(dirPath, true)}
            className="shrink-0 underline underline-offset-2 transition-opacity hover:opacity-75"
          >
            重试
          </button>
        </div>
      )
    }

    const entries = state?.entries ?? []
    if (entries.length === 0) {
      return <div className="px-2 py-1.5 text-[12px] text-[var(--ink-secondary)]">空目录</div>
    }

    return (
      <>
        {entries.map((entry) =>
          entry.isDirectory ? (
            renderDirectoryRow(entry)
          ) : (
            <div
              key={entry.path}
              className="group flex h-7 items-center justify-between gap-1 rounded-md px-2 font-mono text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              <button
                type="button"
                onClick={() => void openLocalPath(entry.path)}
                title={`在本地文件查看器中打开 ${entry.path}`}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                <FileTextIcon size={12} className="shrink-0 opacity-75" />
                <span className="truncate">{entry.name}</span>
              </button>
              <div className="flex shrink-0 items-center gap-0.5 opacity-55 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                <button
                  type="button"
                  onClick={() => void openExternal(entry.path)}
                  aria-label={`外部打开 ${entry.name}`}
                  title="使用外部应用打开"
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <ExternalLinkIcon size={11} />
                </button>
              </div>
            </div>
          )
        )}
        {state?.truncated && (
          <div className="px-2 py-1 text-[11.5px] text-[var(--ink-secondary)]">
            仅显示前 {entries.length} 项，共 {state.total ?? entries.length} 项
          </div>
        )}
      </>
    )
  }

  const renderDirectoryRow = (entry: LocalFileEntry): ReactNode => {
    const isOpen = Boolean(expanded[entry.path])
    const state = directories[entry.path]
    return (
      <div key={entry.path}>
        <div className="group flex h-7 items-center justify-between gap-1 rounded-md px-2 font-mono text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => toggleDirectory(entry.path, isOpen)}
            title={entry.path}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            <ChevronRightIcon
              size={10}
              className={`shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isOpen ? 'rotate-90' : ''
              }`}
            />
            {isOpen ? (
              <FolderOpenIcon size={12} className="shrink-0 text-[var(--ink-primary)]" />
            ) : (
              <FolderIcon size={12} className="shrink-0" />
            )}
            <span className="truncate">{entry.name}</span>
            {state?.loading && state.loaded && (
              <RefreshIcon size={10} className="shrink-0 animate-spin" />
            )}
          </button>
          <div className="flex shrink-0 items-center gap-0.5 opacity-55 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            <button
              type="button"
              onClick={() => void openExternal(entry.path)}
              aria-label={`外部打开目录 ${entry.name}`}
              title="在系统文件管理器中打开"
              className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ExternalLinkIcon size={11} />
            </button>
          </div>
        </div>
        <Collapse open={isOpen}>
          <div className="ml-3 space-y-0.5 border-l border-[var(--border-hairline)] py-0.5 pl-1.5">
            {renderDirectoryBody(entry.path, state)}
          </div>
        </Collapse>
      </div>
    )
  }

  return (
    <div className="p-3">
      <div className="mb-2 flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--ink-secondary)]">
        <span>目录 ({dirs.length})</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={refreshAll}
            aria-label="刷新文件目录"
            title="刷新"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <RefreshIcon size={11} />
          </button>
          <button
            type="button"
            onClick={onAddDir}
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <PlusIcon size={10} />
            <span>添加</span>
          </button>
        </div>
      </div>

      <div className="mb-3">
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--ink-secondary)]">
          <span>本地文件 ({files.length})</span>
          <button
            type="button"
            onClick={onAddFiles}
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <PlusIcon size={10} />
            <span>添加</span>
          </button>
        </div>
        {files.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border-hairline)] px-2.5 py-2 text-[12px] text-[var(--ink-secondary)]">
            暂无文件
          </div>
        ) : (
          <div className="space-y-0.5">
            {files.map((file) => (
              <div
                key={file}
                className="group flex h-8 items-center justify-between gap-1 rounded-lg px-2 text-[13.5px] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                <button
                  type="button"
                  onClick={() => void openLocalPath(file)}
                  title={file}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  <FileTextIcon
                    size={13}
                    className="shrink-0 text-[var(--ink-secondary)]"
                  />
                  <span className="truncate font-mono text-[13px] text-[var(--ink-primary)]">
                    {file}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5 opacity-55 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => void openExternal(file)}
                    aria-label={`外部打开文件 ${file}`}
                    title="使用系统应用打开"
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <ExternalLinkIcon size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveFile(file)}
                    aria-label={`移除 ${file}`}
                    title="移除文件"
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <CloseIcon size={10} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {dirs.length === 0 ? (
        <div className="py-10 text-center text-[13.5px] text-[var(--ink-secondary)]">
          暂无目录
        </div>
      ) : (
        <div className="space-y-1">
          {dirs.map((dir) => {
            const isOpen = expanded[dir] !== false
            const state = directories[dir]
            return (
              <div key={dir}>
                <div className="group flex h-8 items-center justify-between gap-1 rounded-lg px-2 text-[13.5px] transition-colors hover:bg-[var(--bg-subtle)]">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleDirectory(dir, isOpen)}
                    title={dir}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <ChevronRightIcon
                      size={11}
                      className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        isOpen ? 'rotate-90' : ''
                      }`}
                    />
                    {isOpen ? (
                      <FolderOpenIcon
                        size={13}
                        className="shrink-0 text-[var(--ink-primary)]"
                      />
                    ) : (
                      <FolderIcon
                        size={13}
                        className="shrink-0 text-[var(--ink-secondary)]"
                      />
                    )}
                    <span
                      className="truncate font-mono text-[13px] text-[var(--ink-primary)]"
                      title={dir}
                    >
                      {dir}
                    </span>
                    {state?.loading && state.loaded && (
                      <RefreshIcon
                        size={11}
                        className="shrink-0 animate-spin text-[var(--ink-secondary)]"
                      />
                    )}
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-55 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => void openExternal(dir)}
                      aria-label={`外部打开目录 ${dir}`}
                      title="在系统文件管理器中打开"
                      className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <ExternalLinkIcon size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveDir(dir)}
                      aria-label={`移除 ${dir}`}
                      title="移除目录"
                      className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <CloseIcon size={10} />
                    </button>
                  </div>
                </div>

                <Collapse open={isOpen}>
                  <div className="ml-[14px] space-y-0.5 border-l border-[var(--border-hairline)] py-0.5 pl-2">
                    {renderDirectoryBody(dir, state)}
                  </div>
                </Collapse>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
