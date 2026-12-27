import { getLanguage, translate } from '@shared/i18n'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { LocalFileEntry } from '@shared/ipc'
import type { HostRecord, SessionResourceAuthorization } from '@shared/types'
import { Collapse } from './Collapse'
import { Button, IconButton } from './Button'
import {
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  HostNodeIcon,
  PlusIcon,
  RefreshIcon
} from './Icons'
import { useLocalFileActions } from './LocalFileActions'

interface LocalFileTreeProps {
  dirs: string[]
  files: string[]
  resourceAuthorizations?: SessionResourceAuthorization[]
  hosts?: HostRecord[]
  now?: number
  onOpenHostShell?: (hostId: string, title: string) => void
  onAddHosts?: () => void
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

function formatAuthorizationBadge(
  authorization: SessionResourceAuthorization | undefined,
  now: number
): { label: string; title?: string; tone: string } | null {
  if (!authorization) return null
  if (authorization.source === 'session-temp') {
    return { label: translate("会话临时"), tone: 'text-[var(--ink-secondary)]' }
  }
  if (authorization.expiresAt !== undefined) {
    const remainingMs = Math.max(0, authorization.expiresAt - now)
    const minutes = Math.ceil(remainingMs / 60_000)
    return {
      label: minutes <= 1 ? translate("临时 · <1 分钟") : translate("临时 · {0} 分钟", { 0: minutes }),
      title: translate("授权至 {0}", { 0: new Date(authorization.expiresAt).toLocaleTimeString(getLanguage(), {
        hour: '2-digit',
        minute: '2-digit'
      }) }),
      tone: 'text-[var(--status-warn-text)]'
    }
  }
  if (authorization.source === 'jump-dependency') {
    return { label: translate("跳板 · 长期"), tone: 'text-[var(--ink-secondary)]' }
  }
  return { label: translate("长期有效"), tone: 'text-[var(--status-ok-ink)]' }
}

function AuthorizationBadge({ authorization, now }: {
  authorization?: SessionResourceAuthorization
  now: number
}) {
  const badge = formatAuthorizationBadge(authorization, now)
  if (!badge) return null
  return (
    <span
      className={`ui-status-label col-span-2 row-start-2 min-w-0 shrink-0 justify-self-start pl-5 @[340px]:pl-0 ${badge.tone}`}
      title={badge.title}
    >
      {badge.label}
    </span>
  )
}

interface ResourceSectionProps {
  label: string
  emptyText: string
  onAdd?: () => void
  onRefresh?: () => void
  children: ReactNode[]
}

function ResourceSection({ label, emptyText, onAdd, onRefresh, children }: ResourceSectionProps) {
  const [open, setOpen] = useState(true)
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-1 text-[var(--ink-secondary)]">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          title={label}
          className="ui-card-title -ml-1 inline-flex min-h-7 min-w-0 items-center gap-1 rounded-md px-1 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <ChevronRightIcon
            size={11}
            className={`shrink-0 transition-transform duration-300 ${open ? 'rotate-90' : ''}`}
          />
          <span className="truncate">{label}</span>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {onRefresh && (
            <IconButton onClick={onRefresh} aria-label={translate("刷新资源目录")} title={translate("刷新")}>
              <RefreshIcon size={11} />
            </IconButton>
          )}
          {onAdd && (
            <Button compact variant="ghost" onClick={onAdd} aria-label={`${translate("添加")} ${label}`}>
              <PlusIcon size={10} />
              <span>{translate("添加")}</span>
            </Button>
          )}
        </div>
      </div>
      <Collapse open={open} durationMs={240}>
        {children.length ? (
          <div className="space-y-0.5">{children}</div>
        ) : (
          <div className="ui-help-text rounded-lg border border-dashed border-[var(--border-hairline)] px-2.5 py-2 text-[var(--ink-secondary)]">
            {emptyText}
          </div>
        )}
      </Collapse>
    </section>
  )
}

export function LocalFileTree({
  dirs,
  files,
  resourceAuthorizations,
  hosts = [],
  now = Date.now(),
  onOpenHostShell,
  onAddHosts,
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

  const activeAuthorizations = (resourceAuthorizations ?? []).filter(
    (entry) => entry.expiresAt === undefined || entry.expiresAt > now
  )
  const hostAuthorizations = activeAuthorizations.filter((entry) => entry.kind === 'host')
  const hostsById = new Map(hosts.map((host) => [host.id, host]))
  const dirAuthorizationByPath = new Map(
    activeAuthorizations
      .filter((entry) => entry.kind === 'directory')
      .map((entry) => [entry.resourceId, entry])
  )
  const fileAuthorizationByPath = new Map(
    activeAuthorizations
      .filter((entry) => entry.kind === 'file')
      .map((entry) => [entry.resourceId, entry])
  )

  const loadDirectory = useCallback(
    async (targetPath: string, force = false) => {
      const current = directoriesRef.current[targetPath]
      if (!force && (current?.loading || current?.loaded)) return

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
            error: result.error ?? translate("读取目录失败"),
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
        <div className="flex items-center gap-1.5 px-2 py-1.5 ui-status-label text-[var(--ink-secondary)]">
          <RefreshIcon size={11} className="animate-spin" />
          <span>{translate("加载中…")}</span>
        </div>
      )
    }

    if (state?.error) {
      return (
        <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 ui-feedback text-[var(--status-err-ink)]">
          <span className="min-w-0 truncate" title={state.error}>
            {state.error}
          </span>
          <Button
            compact
            variant="danger"
            onClick={() => void loadDirectory(dirPath, true)}
          >
            {translate("重试")}
          </Button>
        </div>
      )
    }

    const entries = state?.entries ?? []
    if (entries.length === 0) {
      return <div className="px-2 py-1.5 ui-help-text text-[var(--ink-secondary)]">{translate("空目录")}</div>
    }

    return (
      <>
        {entries.map((entry) => renderPath(entry, false))}
        {state?.truncated && (
          <div className="px-2 py-1 ui-count text-[var(--ink-secondary)]">{(translate("仅显示前") + " ")}{entries.length}{(" " + translate("项，共") + " ")}{state.total ?? entries.length}{(" " + translate("项"))}</div>
        )}
      </>
    )
  }

  function renderPath({ path, name, isDirectory }: LocalFileEntry, root: boolean): ReactNode {
    const isOpen = isDirectory && (expanded[path] ?? root)
    const state = directories[path]
    const authorization = root
      ? (isDirectory ? dirAuthorizationByPath : fileAuthorizationByPath).get(path)
      : undefined
    const canRemove = root && (!authorization || authorization.source === 'granted')
    const Icon = isDirectory ? (isOpen ? FolderOpenIcon : FolderIcon) : FileTextIcon
    const externalLabel = isDirectory
      ? translate("外部打开目录 {0}", { 0: name })
      : root
        ? translate("外部打开文件 {0}", { 0: name })
        : translate("外部打开 {0}", { 0: name })

    return (
      <div key={path}>
        <div className="group grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 rounded-lg px-2 py-0.5 hover:bg-[var(--bg-hover)] @[340px]:flex">
          <button
            type="button"
            aria-expanded={isDirectory ? isOpen : undefined}
            onClick={() => isDirectory ? toggleDirectory(path, isOpen) : void openLocalPath(path)}
            title={root || isDirectory ? path : translate("在本地文件查看器中打开 {0}", { 0: path })}
            className="ui-item-title flex min-h-7 min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-[var(--ink-primary)]"
          >
            {isDirectory && (
              <ChevronRightIcon
                size={11}
                className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ${isOpen ? 'rotate-90' : ''}`}
              />
            )}
            <Icon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate">{name}</span>
            {state?.loading && state.loaded && (
              <RefreshIcon size={11} className="shrink-0 animate-spin text-[var(--ink-secondary)]" />
            )}
          </button>
          <AuthorizationBadge authorization={authorization} now={now} />
          <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-0.5">
            <IconButton
              onClick={() => void openExternal(path)}
              aria-label={externalLabel}
              title={isDirectory
                ? translate("在系统文件管理器中打开")
                : root ? translate("使用系统应用打开") : translate("使用外部应用打开")}
            >
              <ExternalLinkIcon size={11} />
            </IconButton>
            {canRemove && (
              <IconButton
                onClick={() => isDirectory ? onRemoveDir(path) : onRemoveFile(path)}
                aria-label={translate("移除 {0}", { 0: path })}
                title={isDirectory ? translate("移除目录") : translate("移除文件")}
              >
                <CloseIcon size={10} />
              </IconButton>
            )}
          </div>
        </div>
        {isDirectory && (
          <Collapse open={isOpen}>
            <div className="ml-3 space-y-0.5 border-l border-[var(--border-hairline)] py-0.5 pl-1.5">
              {renderDirectoryBody(path, state)}
            </div>
          </Collapse>
        )}
      </div>
    )
  }

  return (
    <div data-density="dense" className="@container space-y-3 p-3">
      {resourceAuthorizations !== undefined && (
        <ResourceSection
          label={translate("主机 ({0})", { 0: hostAuthorizations.length })}
          emptyText={translate("暂无授权主机")}
          onAdd={onAddHosts}
        >
          {hostAuthorizations.map((authorization) => {
            const host = hostsById.get(authorization.resourceId)
            const label = host?.alias ?? authorization.resourceId
            return (
              <button
                key={authorization.resourceId}
                type="button"
                disabled={!host || !onOpenHostShell}
                onClick={() => {
                  if (host && onOpenHostShell) onOpenHostShell(host.id, host.alias)
                }}
                title={
                  host
                    ? `${host.alias} (${host.hostname}:${host.port})`
                    : authorization.resourceId
                }
                className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-0.5 @[340px]:flex rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-70"
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <HostNodeIcon
                    size={13}
                    className="shrink-0 text-[var(--ink-secondary)]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate ui-item-title text-[var(--ink-primary)]">
                      {label}
                    </span>
                    {host && (
                      <span className="block truncate font-mono ui-metadata text-[var(--ink-secondary)]">
                        {host.hostname}:{host.port}
                      </span>
                    )}
                  </span>
                </span>
                <AuthorizationBadge authorization={authorization} now={now} />
              </button>
            )
          })}
        </ResourceSection>
      )}
      <ResourceSection
        label={translate("目录 ({0})", { 0: dirs.length })}
        emptyText={translate("暂无目录")}
        onAdd={onAddDir}
        onRefresh={refreshAll}
      >
        {dirs.map((path) => renderPath({ path, name: path, isDirectory: true }, true))}
      </ResourceSection>
      <ResourceSection
        label={translate("文件 ({0})", { 0: files.length })}
        emptyText={translate("暂无文件")}
        onAdd={onAddFiles}
      >
        {files.map((path) => renderPath({ path, name: path, isDirectory: false }, true))}
      </ResourceSection>
    </div>
  )
}
