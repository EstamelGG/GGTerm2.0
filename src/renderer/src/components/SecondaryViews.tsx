import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  buildFolderPath,
  buildTestHopFromHost,
  buildTestHopsFromIds,
  getAncestorFolderIds,
  getDescendantFolderIds,
  getDefaultHostAccount,
  getDefaultHostAddress,
  resolveHostConnectionTarget
} from '@shared/host-utils'
import type { CreateFolderInput } from '@shared/ipc'
import type {
  AuditLogEntry,
  HostFolder,
  HostRecord,
  PrimaryNavKey,
  ProjectRecord,
  SubAgentRun,
  ThreadRecord,
  ViewLoadState
} from '@shared/types'
import { getBridge } from '../state/bridge'
import {
  ActivityRingIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  ComposeIcon,
  CopyIcon,
  DrawerToggleIcon,
  EditPencilIcon,
  EyeIcon,
  FolderIcon,
  FolderOpenIcon,
  HostNodeIcon,
  MetricsPulseIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  SidebarToggleIcon,
  SubAgentTreeIcon,
  TerminalPromptIcon,
  ThreadChatIcon,
  TrashIcon
} from './Icons'
import { RejectionForm } from './RejectionForm'
import { Collapse } from './Collapse'
import { ConfirmDialog } from './ConfirmDialog'
import {
  AUDIT_GROUP_OPTIONS,
  groupAuditLogs,
  type AuditGroupMode
} from '../utils/audit-groups'

const AUDIT_PAGE_SIZE = 20

interface SecondaryViewsProps {
  integratedTitleBar?: boolean
  activeNav: Exclude<PrimaryNavKey, 'chat'>
  hosts: HostRecord[]
  folders: HostFolder[]
  projects: ProjectRecord[]
  threads: ThreadRecord[]
  selectedHostId: string | null
  subAgents: SubAgentRun[]
  auditLogs: AuditLogEntry[]
  loadState: ViewLoadState
  loadError: string | null
  sidebarCollapsed: boolean
  drawerCollapsed: boolean
  autoOpenAddHost?: boolean
  onExpandSidebar: () => void
  onExpandDrawer: () => void
  onRetryBootstrap: () => void
  onSelectHost: (hostId: string) => void
  onConnectHost: (host: HostRecord) => void
  onCreateHostSession: (host: HostRecord) => Promise<void> | void
  onOpenCreateHost: () => void
  onOpenEditHost: (host: HostRecord) => void
  onDeleteHost: (hostId: string) => Promise<void>
  onToggleHostPin: (hostId: string) => Promise<void>
  onCreateFolder: (input: CreateFolderInput) => Promise<HostFolder>
  onDeleteFolder: (folderId: string) => Promise<void>
  onDecideAuditApproval: (entry: AuditLogEntry, decision: 'approve' | 'reject', reason?: string) => Promise<void>
  onToggleSubAgentPause: (runId: string) => void
  onOpenThread: (threadId: string) => void
}

function buildDeleteFolderDescription(
  folder: HostFolder,
  descendantFolderCount: number,
  hostCount: number
): string {
  const scope =
    descendantFolderCount > 0
      ? `目录「${folder.name}」及其中的 ${descendantFolderCount} 个子目录`
      : `目录「${folder.name}」`
  if (hostCount > 0) {
    return `${scope}将被永久删除，无法恢复；其中的 ${hostCount} 台主机将移至未分组，不会被删除。`
  }
  return `${scope}将被永久删除，无法恢复。`
}

interface AuditOutputLoadState {
  key: string
  status: 'loading' | 'ready' | 'error'
  content?: string
  error?: string
}

function CopyTextButton({
  text,
  label,
  className = ''
}: {
  text: string
  label: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = () => {
    if (!navigator.clipboard) return
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true)
        if (timerRef.current !== null) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => {
          setCopied(false)
          timerRef.current = null
        }, 1500)
      })
      .catch(() => {})
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? '已复制' : label}
      title={copied ? '已复制' : label}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] ${className}`}
    >
      {copied ? (
        <CheckIcon size={12} className="text-[var(--status-ok-dot)]" />
      ) : (
        <CopyIcon size={11} />
      )}
    </button>
  )
}

function AuditLogOutputView({ entry }: { entry: AuditLogEntry }) {
  const [expanded, setExpanded] = useState(false)
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [outputState, setOutputState] = useState<AuditOutputLoadState | null>(null)
  const loadPromiseRef = useRef<{ key: string; promise: Promise<string> } | null>(null)
  const copyFeedbackTimerRef = useRef<number | null>(null)
  const outputKey = `${entry.id}:${entry.status}:${entry.outputSize ?? ''}:${entry.outputPreview ?? ''}`
  const currentState = outputState?.key === outputKey ? outputState : null

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    setExpanded(false)
    setOutputState(null)
    setCopying(false)
    setCopied(false)
    setCopyFailed(false)
    loadPromiseRef.current = null
  }, [outputKey])

  const loadOutput = (): Promise<string> => {
    if (currentState?.status === 'ready') return Promise.resolve(currentState.content ?? '')
    if (loadPromiseRef.current?.key === outputKey) return loadPromiseRef.current.promise
    setOutputState({ key: outputKey, status: 'loading' })
    const promise = getBridge()
      .getAuditLogOutput(entry.id)
      .then((result) => {
        if (!result.ok) throw new Error(result.error ?? '无法读取命令输出')
        const content = result.output ?? ''
        setOutputState({ key: outputKey, status: 'ready', content })
        return content
      })
      .catch((error) => {
        setOutputState({
          key: outputKey,
          status: 'error',
          error: error instanceof Error ? error.message : '无法读取命令输出'
        })
        throw error
      })
      .finally(() => {
        if (loadPromiseRef.current?.promise === promise) loadPromiseRef.current = null
      })
    loadPromiseRef.current = { key: outputKey, promise }
    return promise
  }

  const toggleExpanded = () => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (currentState?.status === 'loading' || currentState?.status === 'ready') return
    void loadOutput().catch(() => {})
  }

  const copyOutput = async () => {
    if (copying) return
    setCopying(true)
    setCopyFailed(false)
    try {
      const content = await loadOutput()
      if (!navigator.clipboard) throw new Error('剪贴板不可用')
      await navigator.clipboard.writeText(content)
      setCopied(true)
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyFeedbackTimerRef.current = null
      }, 1500)
    } catch {
      setCopyFailed(true)
      setExpanded(true)
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setCopyFailed(false)
        copyFeedbackTimerRef.current = null
      }, 1800)
    } finally {
      setCopying(false)
    }
  }

  const displayedOutput = currentState?.status === 'ready' ? currentState.content ?? '' : ''

  return (
    <div className="mt-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={toggleExpanded}
          className="-ml-2 inline-flex h-7 min-w-0 items-center gap-2 rounded-lg px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <TerminalPromptIcon size={11} className="shrink-0" />
          <span className="font-medium">输出</span>
          {entry.outputSize !== undefined && entry.outputSize > 0 && (
            <span className="truncate tabular-nums opacity-65">
              · {entry.outputSize.toLocaleString('zh-CN')} 字符
            </span>
          )}
          <ChevronRightIcon
            size={10}
            className={`shrink-0 transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
          />
        </button>
        <button
          type="button"
          onClick={() => void copyOutput()}
          disabled={copying}
          aria-label={
            copied
              ? '已复制命令输出'
              : copyFailed
                ? '复制命令输出失败'
                : '复制命令输出'
          }
          title={
            copied
              ? '已复制命令输出'
              : copyFailed
                ? '复制命令输出失败'
                : '复制命令输出'
          }
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] opacity-60 transition-[color,background-color,opacity] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] hover:opacity-100 disabled:opacity-40"
        >
          {copying ? (
            <ActivityRingIcon size={10} />
          ) : copied ? (
            <CheckIcon size={12} className="text-[var(--status-ok-dot)]" />
          ) : copyFailed ? (
            <CloseIcon size={10} className="text-[var(--status-err-ink)]" />
          ) : (
            <CopyIcon size={11} />
          )}
        </button>
      </div>
      {expanded && (
        <div className="mt-2 overflow-hidden rounded-xl bg-[var(--bg-subtle)] ring-1 ring-[var(--border-hairline)]">
          {!currentState || currentState.status === 'loading' ? (
            <div className="inline-flex items-center gap-2 px-3.5 py-3 text-[12px] text-[var(--ink-secondary)]">
              <ActivityRingIcon size={9} />
              <span>正在加载命令输出…</span>
            </div>
          ) : currentState.status === 'error' ? (
            <div className="px-3.5 py-3 text-[12px] text-[var(--status-err-ink)]">
              读取输出失败：{currentState.error}
            </div>
          ) : displayedOutput.trim().length > 0 ? (
            <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-[12px] leading-[1.7] text-[var(--ink-primary)]">
              {displayedOutput}
            </pre>
          ) : (
            <div className="px-3.5 py-3 text-[12px] text-[var(--ink-secondary)]">无输出</div>
          )}
        </div>
      )}
    </div>
  )
}

function AuditLogEntryRow({
  entry,
  hostIdentity,
  contextLabel = null,
  onDecideAuditApproval
}: {
  entry: AuditLogEntry
  hostIdentity: string
  contextLabel?: string | null
  onDecideAuditApproval: (entry: AuditLogEntry, decision: 'approve' | 'reject', reason?: string) => Promise<void>
}) {
  const [rejecting, setRejecting] = useState(false)
  const [deciding, setDeciding] = useState(false)
  const decide = async (decision: 'approve' | 'reject', reason?: string) => {
    if (deciding) return
    setDeciding(true)
    try {
      await onDecideAuditApproval(entry, decision, reason)
    } finally {
      setDeciding(false)
    }
  }
  const statusLabel =
    entry.status === 'pending'
      ? '待确认'
      : entry.status === 'running'
        ? '执行中'
        : entry.status === 'rejected'
          ? '已拒绝'
          : entry.status === 'failed'
            ? '失败'
            : entry.status === 'completed' && entry.category === 'mutation'
              ? '已完成'
              : entry.status === 'completed'
                ? '只读'
                : '已中断'
  const statusColor =
    entry.status === 'pending'
      ? 'var(--status-warn-text)'
      : entry.status === 'running'
        ? 'var(--accent-link)'
        : entry.status === 'rejected' || entry.status === 'failed'
          ? 'var(--status-err-ink)'
          : entry.status === 'completed' && entry.category === 'mutation'
            ? 'var(--status-ok-dot)'
            : 'var(--ink-secondary)'
  const statusBackground =
    entry.status === 'pending'
      ? 'var(--status-warn-bg)'
      : entry.status === 'running'
        ? 'var(--accent-soft-bg)'
        : entry.status === 'rejected' || entry.status === 'failed'
          ? 'var(--status-err-bg)'
          : entry.status === 'completed' && entry.category === 'mutation'
            ? 'var(--status-ok-bg)'
            : 'var(--bg-subtle)'

  return (
    <div className="group/audit px-4 py-3 transition-colors hover:bg-[var(--bg-subtle)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-medium leading-5 text-[var(--ink-primary)]">
            {entry.summary}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-[var(--ink-secondary)]">
            <span className="shrink-0 tabular-nums">{entry.timestamp}</span>
            {contextLabel && (
              <>
                <span className="opacity-40">·</span>
                <span
                  title={contextLabel}
                  className="inline-flex min-w-0 items-center gap-1"
                >
                  <FolderIcon size={9} className="shrink-0 opacity-70" />
                  <span className="truncate">{contextLabel}</span>
                </span>
              </>
            )}
            <span className="opacity-40">·</span>
            <span className="truncate font-mono" title={hostIdentity}>
              {hostIdentity}
            </span>
            {entry.durationMs !== undefined && entry.durationMs > 0 && (
              <>
                <span className="opacity-40">·</span>
                <span className="shrink-0 tabular-nums">{entry.durationMs}ms</span>
              </>
            )}
          </div>
        </div>
        <span
          role="img"
          aria-label={statusLabel}
          title={statusLabel}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
          style={{ color: statusColor, backgroundColor: statusBackground }}
        >
          {entry.status === 'pending' ? (
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
          ) : entry.status === 'running' ? (
            <ActivityRingIcon size={11} />
          ) : entry.status === 'completed' && entry.category === 'mutation' ? (
            <CheckIcon size={11} />
          ) : entry.status === 'completed' ? (
            <EyeIcon size={11} />
          ) : entry.status === 'rejected' || entry.status === 'failed' ? (
            <CloseIcon size={9} />
          ) : (
            <CloseIcon size={9} />
          )}
        </span>
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
        <span aria-hidden="true" className="shrink-0 font-mono text-[12px] leading-5 text-[var(--ink-secondary)] opacity-50">
          $
        </span>
        <code
          title={entry.command}
          className="no-scrollbar min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12px] leading-5 text-[var(--ink-secondary)] transition-colors group-hover/audit:text-[var(--ink-primary)]"
        >
          {entry.command}
        </code>
        <CopyTextButton
          text={entry.command}
          label="复制命令"
          className="-my-0.5 opacity-55 transition-[color,background-color,opacity] group-hover/audit:opacity-100 focus-visible:opacity-100"
        />
      </div>
      {entry.status !== 'pending' && entry.status !== 'running' && (
        <AuditLogOutputView entry={entry} />
      )}
      <Collapse open={entry.status === 'pending'} collapseDown durationMs={240} unmountWhenClosed>
        <RejectionForm
          open={rejecting}
          disabled={deciding}
          onCancel={() => setRejecting(false)}
          onConfirm={reason => void decide('reject', reason)}
        />
        {!rejecting && (
          <div className="mt-2.5 flex items-center gap-1.5">
            <button
              type="button"
              disabled={deciding}
              onClick={() => void decide('approve')}
              className="inline-flex h-7 items-center whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
            >
              批准
            </button>
            <button
              type="button"
              disabled={deciding}
              onClick={() => setRejecting(true)}
              className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              拒绝
            </button>
          </div>
        )}
      </Collapse>
    </div>
  )
}

export function SecondaryViews({
  integratedTitleBar = false,
  activeNav,
  hosts,
  folders,
  projects,
  threads,
  selectedHostId,
  subAgents,
  auditLogs,
  loadState,
  loadError,
  sidebarCollapsed,
  drawerCollapsed,
  autoOpenAddHost = false,
  onExpandSidebar,
  onExpandDrawer,
  onRetryBootstrap,
  onSelectHost,
  onConnectHost,
  onCreateHostSession,
  onOpenCreateHost,
  onOpenEditHost,
  onDeleteHost,
  onToggleHostPin,
  onCreateFolder,
  onDeleteFolder,
  onDecideAuditApproval,
  onToggleSubAgentPause,
  onOpenThread
}: SecondaryViewsProps) {
  const [expandedAssetFolders, setExpandedAssetFolders] = useState<Record<string, boolean>>({
    'folder-prod': true,
    'folder-prod-east': true,
    'folder-prod-gw': true
  })
  const [hostQuery, setHostQuery] = useState('')
  const [copiedHostIpId, setCopiedHostIpId] = useState<string | null>(null)
  const [hostContextMenu, setHostContextMenu] = useState<{
    host: HostRecord
    x: number
    y: number
  } | null>(null)
  const [hostTestStatus, setHostTestStatus] = useState<
    Record<string, { status: 'testing' | 'ok' | 'fail'; label: string }>
  >({})
  const [leavingHostIds, setLeavingHostIds] = useState<Set<string>>(() => new Set())
  const [confirmDeleteHost, setConfirmDeleteHost] = useState<HostRecord | null>(null)
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<HostFolder | null>(null)
  const copiedHostIpTimerRef = useRef<number | null>(null)

  const [creatingFolderParent, setCreatingFolderParent] = useState<string | null | undefined>(
    undefined
  )
  const [newFolderName, setNewFolderName] = useState('')
  const [folderNameInvalid, setFolderNameInvalid] = useState(false)
  const [folderNameShaking, setFolderNameShaking] = useState(false)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const folderShakeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (folderShakeTimerRef.current !== null) {
        window.clearTimeout(folderShakeTimerRef.current)
      }
      if (copiedHostIpTimerRef.current !== null) {
        window.clearTimeout(copiedHostIpTimerRef.current)
      }
    }
  }, [])

  const [auditQuery, setAuditQuery] = useState('')
  const [auditGroupMode, setAuditGroupMode] = useState<AuditGroupMode>('none')
  const [expandedAuditGroupKeys, setExpandedAuditGroupKeys] = useState<Record<string, boolean>>({})
  const [auditVisibleCounts, setAuditVisibleCounts] = useState<Record<string, number>>({})
  const [auditOutputMatchIds, setAuditOutputMatchIds] = useState<Set<string> | null>(null)
  const [auditOutputSearching, setAuditOutputSearching] = useState(false)
  const normalizedAuditQuery = auditQuery.trim().toLowerCase()

  useEffect(() => {
    setExpandedAuditGroupKeys({})
    setAuditVisibleCounts({})
  }, [auditGroupMode])

  useEffect(() => {
    setAuditVisibleCounts({})
  }, [normalizedAuditQuery])

  useEffect(() => {
    if (!normalizedAuditQuery) {
      setAuditOutputMatchIds(null)
      setAuditOutputSearching(false)
      return
    }
    let cancelled = false
    setAuditOutputMatchIds(null)
    setAuditOutputSearching(true)
    const timer = window.setTimeout(() => {
      void getBridge()
        .searchAuditLogOutputs({
          query: normalizedAuditQuery,
          entryIds: auditLogs.map((entry) => entry.id)
        })
        .then((result) => {
          if (cancelled) return
          setAuditOutputMatchIds(new Set(result.ok ? result.ids : []))
        })
        .catch(() => {
          if (!cancelled) setAuditOutputMatchIds(new Set())
        })
        .finally(() => {
          if (!cancelled) setAuditOutputSearching(false)
        })
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [normalizedAuditQuery, auditLogs])

  const filteredAuditLogs = useMemo(
    () =>
      auditLogs.filter((item) => {
        if (!normalizedAuditQuery) return true
        return (
          item.hostAlias.toLowerCase().includes(normalizedAuditQuery) ||
          item.command.toLowerCase().includes(normalizedAuditQuery) ||
          item.summary.toLowerCase().includes(normalizedAuditQuery) ||
          auditOutputMatchIds?.has(item.id) === true
        )
      }),
    [auditLogs, normalizedAuditQuery, auditOutputMatchIds]
  )
  const auditGroups = useMemo(
    () => groupAuditLogs(filteredAuditLogs, auditGroupMode, threads, projects),
    [filteredAuditLogs, auditGroupMode, threads, projects]
  )
  const auditHostsById = useMemo(
    () => new Map(hosts.map((host) => [host.id, host])),
    [hosts]
  )
  const auditThreadsById = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread])),
    [threads]
  )
  const auditProjectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects]
  )

  const formatHostAddress = (hostname: string, port?: number) =>
    port && port !== 22 ? `${hostname}:${port}` : hostname

  const resolveAuditHostIdentity = (entry: AuditLogEntry) => {
    const host = entry.hostId ? auditHostsById.get(entry.hostId) : undefined
    if (!host) return entry.hostAlias || '未知主机'
    const address = getDefaultHostAddress(host)
    const account = getDefaultHostAccount(host)
    return `${account.username}@${formatHostAddress(address.hostname, address.port)}`
  }

  const renderAuditShowMore = (groupKey: string, shown: number, total: number) => {
    const remaining = total - shown
    if (remaining <= 0) return null
    return (
      <button
        type="button"
        aria-label={`显示更多，还剩 ${remaining} 条`}
        onClick={() =>
          setAuditVisibleCounts((prev) => ({
            ...prev,
            [groupKey]: Math.min(total, (prev[groupKey] ?? AUDIT_PAGE_SIZE) + AUDIT_PAGE_SIZE)
          }))
        }
        className="flex h-10 w-full items-center justify-center gap-1.5 bg-[var(--bg-subtle)]/35 px-3 text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
      >
        <span>显示更多</span>
        <span className="font-mono text-[11.5px] tabular-nums opacity-70">
          剩余 {remaining}
        </span>
      </button>
    )
  }

  useEffect(() => {
    if (autoOpenAddHost && activeNav === 'hosts') {
      onOpenCreateHost()
    }
  }, [autoOpenAddHost, activeNav, onOpenCreateHost])

  useEffect(() => {
    if (!hostContextMenu) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (
        !target?.closest('[data-host-menu="true"]') &&
        !target?.closest('[data-host-context-menu="true"]')
      ) {
        setHostContextMenu(null)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHostContextMenu(null)
      }
    }
    const onDismiss = () => {
      setHostContextMenu(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('resize', onDismiss)
    }
  }, [hostContextMenu])

  const folderHostIdsMap = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const folder of folders) {
      const ids = getDescendantFolderIds(folders, folder.id)
      map.set(
        folder.id,
        hosts.filter((h) => h.folderId !== null && ids.has(h.folderId)).map((h) => h.id)
      )
    }
    return map
  }, [folders, hosts])

  const pendingFolderDeleteImpact = useMemo(() => {
    if (!confirmDeleteFolder) return null
    const folderIds = getDescendantFolderIds(folders, confirmDeleteFolder.id)
    return {
      descendantFolderCount: folderIds.size - 1,
      hostCount: hosts.filter(
        (host) => host.folderId !== null && folderIds.has(host.folderId)
      ).length
    }
  }, [confirmDeleteFolder, folders, hosts])

  const activeSubAgentCountByHost = useMemo(() => {
    const counts = new Map<string, number>()
    for (const run of subAgents) {
      if (run.status === 'completed' || run.status === 'failed') continue
      counts.set(run.hostId, (counts.get(run.hostId) ?? 0) + 1)
    }
    return counts
  }, [subAgents])

  const normalizedHostQuery = hostQuery.trim().toLowerCase()

  const searchFilter = useMemo(() => {
    if (!normalizedHostQuery) return null
    const matchedHosts = new Set<string>()
    const matchedFolders = new Set<string>()
    const byId = new Map(folders.map((folder) => [folder.id, folder]))

    for (const host of hosts) {
      const folderPath = buildFolderPath(byId, host.folderId, '')
      if (
        host.alias.toLowerCase().includes(normalizedHostQuery) ||
        host.hostname.toLowerCase().includes(normalizedHostQuery) ||
        host.username.toLowerCase().includes(normalizedHostQuery) ||
        folderPath.toLowerCase().includes(normalizedHostQuery)
      ) {
        matchedHosts.add(host.id)
        for (const ancId of getAncestorFolderIds(byId, host.folderId)) {
          matchedFolders.add(ancId)
        }
      }
    }

    for (const folder of folders) {
      if (folder.name.toLowerCase().includes(normalizedHostQuery)) {
        for (const ancId of getAncestorFolderIds(byId, folder.id)) {
          matchedFolders.add(ancId)
        }
      }
    }

    return { matchedHosts, matchedFolders }
  }, [normalizedHostQuery, hosts, folders])

  const anyAssetFolderExpanded = folders.some((f) => Boolean(expandedAssetFolders[f.id]))

  const handleTestHostDefault = async (host: HostRecord) => {
    setHostTestStatus((prev) => ({
      ...prev,
      [host.id]: { status: 'testing', label: '测试中' }
    }))
    const target = resolveHostConnectionTarget(host)
    const hostById = new Map(hosts.map((item) => [item.id, item]))
    const hops = buildTestHopsFromIds(target.jumpChain?.hopHostIds ?? [], hostById)
    const res = await getBridge().testHostConnection({
      target: buildTestHopFromHost(host, {
        address: target.address,
        account: target.account
      }),
      hops
    })
    const failed = res.steps.find((s) => !s.ok)
    setHostTestStatus((prev) => ({
      ...prev,
      [host.id]: {
        status: res.ok ? 'ok' : 'fail',
        label: res.ok ? `${res.totalMs}ms` : (failed?.error ?? '失败')
      }
    }))
  }

  const closeHostMenus = () => {
    setHostContextMenu(null)
  }

  const handleCopyHostIp = async (host: HostRecord) => {
    try {
      await navigator.clipboard.writeText(host.hostname)
      setCopiedHostIpId(host.id)
      if (copiedHostIpTimerRef.current !== null) {
        window.clearTimeout(copiedHostIpTimerRef.current)
      }
      copiedHostIpTimerRef.current = window.setTimeout(() => {
        copiedHostIpTimerRef.current = null
        setCopiedHostIpId((prev) => (prev === host.id ? null : prev))
      }, 1500)
    } catch {
      // Clipboard permission may be unavailable.
    }
  }

  const renderHostMenuItems = (host: HostRecord) => (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeHostMenus()
          onConnectHost(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <TerminalPromptIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>打开终端</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeHostMenus()
          void onCreateHostSession(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <ComposeIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>创建会话</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeHostMenus()
          onOpenEditHost(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <EditPencilIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>编辑</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeHostMenus()
          void handleTestHostDefault(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <MetricsPulseIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>测试连接</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeHostMenus()
          void onToggleHostPin(host.id)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        {host.isPinned ? (
          <PinOffIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        ) : (
          <PinIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        )}
        <span>{host.isPinned ? '取消置顶' : '置顶'}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeHostMenus()
          setConfirmDeleteHost(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <TrashIcon size={12} className="shrink-0" />
        <span>删除</span>
      </button>
    </>
  )

  const handleToggleAllAssetFolders = () => {
    if (anyAssetFolderExpanded) {
      setExpandedAssetFolders({})
    } else {
      const next: Record<string, boolean> = {}
      for (const f of folders) next[f.id] = true
      setExpandedAssetFolders(next)
    }
  }

  const triggerFolderNameInvalid = () => {
    setFolderNameInvalid(true)
    setFolderNameShaking(false)
    if (folderShakeTimerRef.current !== null) {
      window.clearTimeout(folderShakeTimerRef.current)
    }
    requestAnimationFrame(() => {
      setFolderNameShaking(true)
      folderShakeTimerRef.current = window.setTimeout(() => {
        setFolderNameShaking(false)
        folderShakeTimerRef.current = null
      }, 360)
    })
    folderInputRef.current?.focus()
  }

  const handleSubmitFolder = async (e: FormEvent) => {
    e.preventDefault()
    if (creatingFolderParent === undefined) return
    if (!newFolderName.trim()) {
      triggerFolderNameInvalid()
      return
    }
    const targetParent = creatingFolderParent
    await onCreateFolder({
      name: newFolderName.trim(),
      parentId: targetParent
    })
    if (targetParent) {
      const ancestors = getAncestorFolderIds(folders, targetParent)
      setExpandedAssetFolders((prev) => {
        const next = { ...prev }
        for (const id of ancestors) next[id] = true
        return next
      })
    }
    setNewFolderName('')
    setFolderNameInvalid(false)
    setCreatingFolderParent(undefined)
  }

  const pageTitles: Record<Exclude<PrimaryNavKey, 'chat'>, string> = {
    tasks: '后台任务',
    hosts: '主机资产',
    audit: '操作审计'
  }

  const renderHostRow = (host: HostRecord, depth: number) => {
    const isSelected = selectedHostId === host.id
    const isMenuOpen = hostContextMenu?.host.id === host.id
    const isLeaving = leavingHostIds.has(host.id)
    const activeAgentCount = activeSubAgentCountByHost.get(host.id) ?? 0
    const addr = `${host.username}@${host.hostname}:${host.port}`
    const isRoot = depth === 0

    return (
      <Collapse key={host.id} open={!isLeaving} allowOverflowWhenOpen>
        <div
          onClick={() => onSelectHost(host.id)}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setHostContextMenu({
              host,
              x: Math.max(8, Math.min(event.clientX, window.innerWidth - 156)),
              y: Math.max(8, Math.min(event.clientY, window.innerHeight - 268))
            })
          }}
          aria-selected={isSelected}
          className={`group relative flex h-10 cursor-pointer items-center gap-2 rounded-xl px-2 text-[13.5px] transition-colors ${
            isRoot ? 'mx-1.5' : 'mr-2'
          } ${
            isSelected ? 'bg-[var(--accent-soft-bg)]' : 'hover:bg-[var(--bg-subtle)]/65'
          }`}
        >
          <span aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition-colors ${
              isSelected
                ? 'bg-[var(--bg-elevated)] text-[var(--accent-soft-ink)]'
                : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
            }`}
          >
            <HostNodeIcon size={13} />
          </span>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            <span
              title={`${host.alias} (${addr})`}
              className="min-w-0 truncate whitespace-nowrap font-mono font-medium text-[var(--ink-primary)]"
            >
              {host.alias}
            </span>
            {host.isPinned && (
              <PinIcon size={10} className="shrink-0 text-[var(--ink-secondary)]" />
            )}
            {activeAgentCount > 0 && (
              <span
                title={`${activeAgentCount} 个活跃 Agent 会话`}
                aria-label={`${activeAgentCount} 个活跃 Agent 会话`}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums ${
                  isSelected
                    ? 'bg-[var(--bg-elevated)] text-[var(--accent-soft-ink)]'
                    : 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                }`}
              >
                <SubAgentTreeIcon size={11} />
                <span>{activeAgentCount}</span>
                <span className="hidden @[420px]:inline">Agent</span>
              </span>
            )}
            {hostTestStatus[host.id] && (
              <span
                className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono text-[11.5px] tabular-nums ${
                  hostTestStatus[host.id]!.status === 'ok'
                    ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
                    : hostTestStatus[host.id]!.status === 'fail'
                      ? 'bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                }`}
              >
                {hostTestStatus[host.id]!.status === 'testing' ? (
                  <ActivityRingIcon size={10} />
                ) : hostTestStatus[host.id]!.status === 'ok' ? (
                  <CheckIcon size={10} />
                ) : (
                  <CloseIcon size={8} />
                )}
                <span>{hostTestStatus[host.id]!.label}</span>
              </span>
            )}
          </div>

          <span
            title={addr}
            className="hidden w-[168px] shrink-0 truncate whitespace-nowrap font-mono text-[12.5px] text-[var(--ink-secondary)] @[640px]:block"
          >
            {addr}
          </span>

          <div
            data-host-menu="true"
            onClick={(e) => e.stopPropagation()}
            className="relative flex shrink-0 items-center gap-1 whitespace-nowrap"
          >
            <button
              type="button"
              onClick={() => void handleCopyHostIp(host)}
              aria-label={`复制 ${host.alias} 的 IP 地址`}
              title={`复制 IP：${host.hostname}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              {copiedHostIpId === host.id ? (
                <CheckIcon size={12} className="text-[var(--status-ok-ink)]" />
              ) : (
                <CopyIcon size={12} />
              )}
            </button>
            <button
              type="button"
              onClick={() => onConnectHost(host)}
              title="打开远程 Shell"
              className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft-bg)] hover:text-[var(--accent-soft-ink)]"
            >
              <TerminalPromptIcon size={11} />
              <span>终端</span>
            </button>
            <button
              type="button"
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              aria-label={`主机 ${host.alias} 更多操作`}
              title="更多"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setHostContextMenu((current) =>
                  current?.host.id === host.id
                    ? null
                    : {
                        host,
                        x: Math.max(
                          8,
                          Math.min(rect.right - 132, window.innerWidth - 144)
                        ),
                        y: Math.max(
                          8,
                          Math.min(rect.bottom + 4, window.innerHeight - 268)
                        )
                      }
                )
              }}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] ${
                isMenuOpen ? 'bg-[var(--bg-hover)] text-[var(--ink-primary)]' : ''
              }`}
            >
              <MoreHorizontalIcon size={13} />
            </button>

          </div>
        </div>
      </Collapse>
    )
  }

  const renderAssetTree = (parentId: string | null, depth = 0): React.ReactNode => {
    const isRoot = depth === 0
    const childFolders = folders.filter((f) => {
      if (f.parentId !== parentId) return false
      if (searchFilter && !searchFilter.matchedFolders.has(f.id)) return false
      return true
    })
    const directHosts = hosts.filter((h) => {
      if (h.folderId !== parentId) return false
      if (searchFilter && !searchFilter.matchedHosts.has(h.id)) return false
      return true
    })

    if (parentId !== null && childFolders.length === 0 && directHosts.length === 0) {
      return (
        <div className="flex h-9 items-center px-2 text-[13px] text-[var(--ink-secondary)]">
          空目录
        </div>
      )
    }

    return (
      <>
        {childFolders.map((folder) => {
          const folderHosts = folderHostIdsMap.get(folder.id) ?? []
          const subFolderCount = folders.filter((f) => f.parentId === folder.id).length
          const isExpanded = Boolean(searchFilter) || Boolean(expandedAssetFolders[folder.id])
          const isFolderRoot = depth === 0

          return (
            <div
              key={folder.id}
              className={
                isFolderRoot
                  ? 'border-b border-[var(--border-hairline)] last:border-b-0 [contain:layout_style]'
                  : '[contain:layout_style]'
              }
            >
              <div
                className={`group relative flex items-center transition-colors ${
                  isFolderRoot
                    ? 'mx-1.5 h-11 rounded-xl px-2 hover:bg-[var(--bg-subtle)]/55'
                    : 'mr-2 h-10 rounded-xl px-2 hover:bg-[var(--bg-subtle)]/65'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() =>
                    setExpandedAssetFolders((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))
                  }
                  className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 text-left @[440px]:pr-[66px]"
                >
                  <ChevronRightIcon
                    size={12}
                    className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      isExpanded ? 'rotate-90' : ''
                    }`}
                  />
                  <span
                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition-colors ${
                      isFolderRoot
                        ? isExpanded
                          ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                        : isExpanded
                          ? 'text-[var(--accent-soft-ink)]'
                          : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {isExpanded ? <FolderOpenIcon size={15} /> : <FolderIcon size={15} />}
                  </span>
                  <span
                    className={`min-w-0 truncate whitespace-nowrap text-[var(--ink-primary)] ${
                      isFolderRoot ? 'text-[14.5px] font-semibold' : 'text-[13.5px] font-medium'
                    }`}
                  >
                    {folder.name}
                  </span>
                  {isFolderRoot ? (
                    <span className="ml-0.5 inline-flex shrink-0 items-center gap-1.5">
                      <span className="inline-flex h-5 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono text-[11.5px] font-normal tabular-nums text-[var(--ink-secondary)]">
                        {folderHosts.length} 台
                      </span>
                      {subFolderCount > 0 && (
                        <span className="inline-flex h-5 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono text-[11.5px] font-normal tabular-nums text-[var(--ink-secondary)]">
                          {subFolderCount} 目录
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="ml-0.5 shrink-0 whitespace-nowrap font-mono text-[12px] font-normal tabular-nums text-[var(--ink-secondary)]">
                      {folderHosts.length} 台
                      {subFolderCount > 0 ? ` · ${subFolderCount} 目录` : ''}
                    </span>
                  )}
                </button>

                <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 opacity-0 shadow-sm transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingFolderParent(folder.id)
                      setNewFolderName('')
                    }}
                    aria-label={`在 ${folder.name} 下新建子目录`}
                    title="新目录"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <PlusIcon size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteFolder(folder)}
                    aria-label={`删除目录 ${folder.name}`}
                    title="删除"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <TrashIcon size={12} />
                  </button>
                </div>
              </div>

              <Collapse
                open={isExpanded}
                allowOverflowWhenOpen
                unmountWhenClosed
                lightweight
              >
                <div
                  className={`border-l border-[var(--border-hairline)] pb-2 pl-2.5 ${
                    isFolderRoot ? 'ml-[20px]' : 'ml-[14px]'
                  }`}
                >
                  {renderAssetTree(folder.id, depth + 1)}
                </div>
              </Collapse>
            </div>
          )
        })}

        {directHosts.length > 0 &&
          (isRoot ? (
            <div className="last:border-b-0">
              {childFolders.length > 0 && (
                <div className="flex h-9 items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/30 px-4 text-[12px] font-medium text-[var(--ink-secondary)]">
                  <span>未分组</span>
                  <span className="font-mono text-[11.5px] tabular-nums opacity-80">
                    {directHosts.length} 台
                  </span>
                </div>
              )}
              <div className="space-y-1 py-1.5">
                {directHosts.map((host) => renderHostRow(host, depth))}
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              {directHosts.map((host) => renderHostRow(host, depth))}
            </div>
          ))}
      </>
    )
  }

  const hasAnyAssetMatch = !searchFilter
    ? folders.length > 0 || hosts.length > 0
    : searchFilter.matchedFolders.size > 0 || searchFilter.matchedHosts.size > 0

  return (
    <main className="@container flex min-w-0 flex-1 flex-col">
      <header className={`app-drag-region flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-panel)] px-3.5 ${
        integratedTitleBar ? 'mac-pane-title h-10' : 'h-11'
      }`}>
        <div className="flex min-w-0 items-center gap-2 overflow-hidden">
          {sidebarCollapsed && !integratedTitleBar && (
            <button
              type="button"
              onClick={onExpandSidebar}
              aria-label="展开左侧边栏"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <SidebarToggleIcon size={15} />
            </button>
          )}
          <h1 className="truncate whitespace-nowrap text-[15px] font-semibold text-[var(--ink-primary)]">
            {pageTitles[activeNav]}
          </h1>
          {activeNav === 'hosts' && (
            <span className="hidden whitespace-nowrap font-mono text-[13px] tabular-nums text-[var(--ink-secondary)] @[420px]:inline">
              {hosts.length} 台
            </span>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1.5">
          {activeNav === 'hosts' && (
            <>
              <button
                type="button"
                aria-label="新目录"
                title="新目录"
                onClick={() => {
                  setCreatingFolderParent(null)
                  setNewFolderName('')
                }}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)] @[460px]:px-2.5"
              >
                <FolderIcon size={12} />
                <span className="hidden @[460px]:inline">新目录</span>
              </button>
              <button
                type="button"
                onClick={onOpenCreateHost}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-2 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] @[460px]:px-2.5"
              >
                <PlusIcon size={12} />
                <span>新主机</span>
              </button>
              {drawerCollapsed && (
                <button
                  type="button"
                  onClick={onExpandDrawer}
                  aria-label="展开右侧面板"
                  title="展开右侧面板"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <DrawerToggleIcon size={15} />
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {loadState === 'loading' && (
        <div className="p-6">
          <div
            role="status"
            className="flex items-center gap-2 text-[14px] text-[var(--ink-secondary)]"
          >
            <ActivityRingIcon size={14} />
            <span>加载中...</span>
          </div>
        </div>
      )}

      {loadState === 'error' && (
        <div className="p-6">
          <div
            role="alert"
            className="rounded-xl border border-[var(--border-hairline)] p-4"
            style={{ backgroundColor: 'var(--status-err-bg)', color: 'var(--status-err-ink)' }}
          >
            <p className="text-[14.5px] font-medium">读取数据失败</p>
            <p className="mt-1 text-[13.5px]">{loadError ?? '未知错误'}</p>
            <button
              type="button"
              onClick={onRetryBootstrap}
              className="mt-2.5 rounded-md bg-[var(--btn-solid-bg)] px-3 py-1 text-[13px] font-medium text-[var(--btn-solid-ink)]"
            >
              重试
            </button>
          </div>
        </div>
      )}

      {loadState === 'ready' && activeNav === 'hosts' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-panel)] px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative">
                <label htmlFor="assets-host-search" className="sr-only">
                  搜索主机或目录
                </label>
                <SearchIcon
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
                />
                <input
                  id="assets-host-search"
                  type="search"
                  value={hostQuery}
                  onChange={(e) => setHostQuery(e.target.value)}
                  placeholder="搜索主机或目录"
                  className="h-8 w-60 max-w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-3 text-[13px] text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft-bg)]"
                />
              </div>

              {folders.length > 0 && !searchFilter && (
                <button
                  type="button"
                  onClick={handleToggleAllAssetFolders}
                  className="h-7 whitespace-nowrap rounded-md px-2 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  {anyAssetFolderExpanded ? '全部折叠' : '全部展开'}
                </button>
              )}
            </div>
          </div>

          <div className="@container flex-1 overflow-y-auto px-4 py-3 [overflow-anchor:none] [scrollbar-gutter:stable]">
            <div className="mx-auto max-w-[780px] space-y-3">
              {creatingFolderParent !== undefined && (
                <form
                  noValidate
                  onSubmit={handleSubmitFolder}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  <FolderIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
                  <label htmlFor="new-folder-name" className="sr-only">
                    目录名
                  </label>
                  <div className="relative flex min-w-[160px] flex-1 items-center">
                    <input
                      ref={folderInputRef}
                      id="new-folder-name"
                      type="text"
                      required
                      aria-invalid={folderNameInvalid || undefined}
                      autoFocus
                      value={newFolderName}
                      onChange={(e) => {
                        setNewFolderName(e.target.value)
                        if (folderNameInvalid) setFolderNameInvalid(false)
                      }}
                      placeholder={
                        creatingFolderParent
                          ? `${buildFolderPath(folders, creatingFolderParent, '')} / 目录名`
                          : '目录名'
                      }
                      className={`h-8 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-2.5 pr-6 text-[13.5px] text-[var(--ink-primary)] transition-colors ${
                        folderNameInvalid ? 'field-invalid' : ''
                      } ${folderNameShaking ? 'field-shake' : ''}`}
                    />
                    <span
                      className="pointer-events-none absolute right-2 text-[13px] text-[var(--status-err-dot)]"
                      aria-hidden="true"
                    >
                      *
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setFolderNameInvalid(false)
                        setCreatingFolderParent(undefined)
                      }}
                      className="h-8 whitespace-nowrap rounded-md px-2.5 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="h-8 whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-3 text-[13px] font-medium text-[var(--btn-solid-ink)]"
                    >
                      创建
                    </button>
                  </div>
                </form>
              )}

              {!hasAnyAssetMatch ? (
                <div className="rounded-xl border border-[var(--border-hairline)] p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                  {searchFilter ? '无匹配结果' : '暂无主机'}
                </div>
              ) : (
                <div className="overflow-visible rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
                  {renderAssetTree(null)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {loadState === 'ready' && activeNav === 'tasks' && (
        <div className="flex-1 overflow-y-auto px-5 py-5">
          <div className="mx-auto max-w-[760px] divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
            {subAgents.length === 0 ? (
              <div className="p-8 text-center text-[14px] text-[var(--ink-secondary)]">
                暂无任务
              </div>
            ) : (
              subAgents.map((run) => (
                <div key={run.id} className="p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14.5px] font-semibold text-[var(--ink-primary)]">
                          {run.title}
                        </span>
                        {(run.modelLabel || run.modelId) && (
                          <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                            {run.modelLabel || run.modelId}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[13px] text-[var(--ink-secondary)]">
                        {run.hostAlias}
                        {run.role ? ` · ${run.role}` : ''}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                      {(run.status === 'running' || run.status === 'paused') && (
                        <button
                          type="button"
                          onClick={() => onToggleSubAgentPause(run.id)}
                          className="h-7 rounded-md border border-[var(--border-hairline)] px-2.5 text-[13px] text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]"
                        >
                          {run.status === 'paused' ? '恢复' : '暂停'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenThread(run.threadId)}
                        className="h-7 rounded-md bg-[var(--bg-subtle)] px-2.5 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        查看
                      </button>
                    </div>
                  </div>
                  <ul className="mt-2.5 space-y-1">
                    {run.steps.map((step) => (
                      <li
                        key={step.id}
                        className="flex items-center gap-2 text-[13.5px] text-[var(--ink-primary)]"
                      >
                        {step.status === 'done' ? (
                          <CheckIcon size={13} className="text-[var(--status-ok-dot)]" />
                        ) : step.status === 'running' ? (
                          <ActivityRingIcon size={13} className="text-[var(--ink-secondary)]" />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                          />
                        )}
                        <span>{step.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {loadState === 'ready' && activeNav === 'audit' && (
        <div className="flex-1 overflow-y-auto px-5 py-5 [overflow-anchor:none] [scrollbar-gutter:stable]">
          <div className="mx-auto max-w-[780px] space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <label htmlFor="full-audit-search" className="sr-only">
                搜索主机、摘要、命令行或输出
              </label>
              <input
                id="full-audit-search"
                type="search"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder="搜索主机、命令或输出"
                className="h-8 min-w-[180px] flex-1 max-w-xs rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
              />
              {normalizedAuditQuery && auditOutputSearching && (
                <span
                  role="status"
                  className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--ink-secondary)]"
                >
                  <ActivityRingIcon size={9} />
                  <span>正在搜索输出…</span>
                </span>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <span className="text-[12px] text-[var(--ink-secondary)]">分组</span>
                <div
                  role="group"
                  aria-label="审计分组方式"
                  className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5"
                >
                  {AUDIT_GROUP_OPTIONS.map((option) => {
                    const active = auditGroupMode === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setAuditGroupMode(option.value)}
                        className={`h-7 rounded-md px-2.5 text-[12px] font-medium transition-[color,background-color,box-shadow] duration-150 ${
                          active
                            ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-sm ring-1 ring-[var(--border-hairline)]'
                            : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {option.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {auditGroups.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] px-4 py-10 text-center text-[13.5px] text-[var(--ink-secondary)]">
                {normalizedAuditQuery ? '未找到匹配的审计记录' : '暂无操作审计记录'}
              </div>
            ) : auditGroupMode === 'none' ? (
              (() => {
                const group = auditGroups[0]!
                const shown = Math.min(
                  group.entries.length,
                  auditVisibleCounts[group.key] ?? AUDIT_PAGE_SIZE
                )
                return (
                  <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-xl border border-[var(--border-hairline)]">
                    {group.entries.slice(0, shown).map((entry) => (
                      <AuditLogEntryRow
                        key={entry.id}
                        entry={entry}
                        hostIdentity={resolveAuditHostIdentity(entry)}
                        onDecideAuditApproval={onDecideAuditApproval}
                      />
                    ))}
                    {renderAuditShowMore(group.key, shown, group.entries.length)}
                  </div>
                )
              })()
            ) : (
              <div className="space-y-3">
                {auditGroups.map((group) => {
                  const GroupIcon =
                    auditGroupMode === 'host'
                      ? HostNodeIcon
                      : auditGroupMode === 'project'
                        ? FolderIcon
                        : ThreadChatIcon
                  const isExpanded = Boolean(expandedAuditGroupKeys[group.key])
                  const shown = Math.min(
                    group.entries.length,
                    auditVisibleCounts[group.key] ?? AUDIT_PAGE_SIZE
                  )
                  const groupHost =
                    auditGroupMode === 'host' && group.entries[0]?.hostId
                      ? auditHostsById.get(group.entries[0].hostId)
                      : undefined
                  const groupFolderPath = groupHost
                    ? groupHost.folderId
                      ? buildFolderPath(folders, groupHost.folderId, '') ||
                        groupHost.groupName ||
                        '未分组'
                      : groupHost.groupName?.trim() || '未分组'
                    : null
                  const groupAddress = groupHost ? getDefaultHostAddress(groupHost) : null
                  const groupEndpoint = groupAddress
                    ? formatHostAddress(groupAddress.hostname, groupAddress.port)
                    : null
                  return (
                    <section
                      key={group.key}
                      className="overflow-hidden rounded-xl border border-[var(--border-hairline)]"
                    >
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedAuditGroupKeys((prev) => ({
                            ...prev,
                            [group.key]: !prev[group.key]
                          }))
                        }
                        className="flex w-full items-center justify-between gap-3 bg-[var(--bg-subtle)] px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <span className="inline-flex min-w-0 flex-1 items-center gap-2">
                          <ChevronRightIcon
                            size={11}
                            className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ${
                              isExpanded ? 'rotate-90' : ''
                            }`}
                          />
                          <GroupIcon
                            size={13}
                            className="shrink-0 text-[var(--ink-secondary)]"
                          />
                          <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                            {group.label}
                          </span>
                          {groupFolderPath && (
                            <span
                              title={`所属分组：${groupFolderPath}`}
                              className="inline-flex min-w-0 max-w-[190px] shrink-0 items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] ring-1 ring-[var(--border-hairline)]"
                            >
                              <FolderIcon size={9} className="shrink-0" />
                              <span className="truncate">{groupFolderPath}</span>
                            </span>
                          )}
                          {groupEndpoint && (
                            <span
                              title={groupEndpoint}
                              className="min-w-0 truncate font-mono text-[11.5px] text-[var(--ink-secondary)]"
                            >
                              {groupEndpoint}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-[12px] tabular-nums text-[var(--ink-secondary)]">
                          {group.entries.length} 条
                        </span>
                      </button>
                      <Collapse open={isExpanded}>
                        <div className="divide-y divide-[var(--border-hairline)]">
                          {group.entries.slice(0, shown).map((entry) => {
                            const thread = entry.threadId
                              ? auditThreadsById.get(entry.threadId)
                              : undefined
                            const project = thread?.projectId
                              ? auditProjectsById.get(thread.projectId)
                              : undefined
                            const contextLabel =
                              auditGroupMode === 'host'
                                ? thread
                                  ? `${project?.name ?? '临时对话'} / ${
                                      thread.title || '未命名会话'
                                    }`
                                  : '未关联会话'
                                : null
                            return (
                              <AuditLogEntryRow
                                key={entry.id}
                                entry={entry}
                                hostIdentity={resolveAuditHostIdentity(entry)}
                                contextLabel={contextLabel}
                                onDecideAuditApproval={onDecideAuditApproval}
                              />
                            )
                          })}
                          {renderAuditShowMore(group.key, shown, group.entries.length)}
                        </div>
                      </Collapse>
                    </section>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {hostContextMenu &&
        createPortal(
          <div
            role="menu"
            aria-label={`${hostContextMenu.host.alias} 操作`}
            data-host-context-menu="true"
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            className="fixed z-[95] flex w-32 flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px] text-[var(--ink-primary)] select-none"
            style={{
              left: `${hostContextMenu.x}px`,
              top: `${hostContextMenu.y}px`,
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            {renderHostMenuItems(hostContextMenu.host)}
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={Boolean(confirmDeleteHost)}
        title={confirmDeleteHost ? `删除主机「${confirmDeleteHost.alias}」？` : ''}
        description={
          confirmDeleteHost
            ? `主机资产「${confirmDeleteHost.alias}」（${confirmDeleteHost.username}@${confirmDeleteHost.hostname}:${confirmDeleteHost.port}）将被永久删除，无法恢复。`
            : ''
        }
        confirmLabel="删除主机"
        tone="danger"
        onCancel={() => setConfirmDeleteHost(null)}
        onConfirm={() => {
          const host = confirmDeleteHost
          setConfirmDeleteHost(null)
          if (!host) return
          setLeavingHostIds((prev) => {
            const next = new Set(prev)
            next.add(host.id)
            return next
          })
          window.setTimeout(() => {
            void onDeleteHost(host.id)
            setLeavingHostIds((prev) => {
              const next = new Set(prev)
              next.delete(host.id)
              return next
            })
          }, 185)
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteFolder)}
        title={confirmDeleteFolder ? `删除目录「${confirmDeleteFolder.name}」？` : ''}
        description={
          confirmDeleteFolder && pendingFolderDeleteImpact
            ? buildDeleteFolderDescription(
                confirmDeleteFolder,
                pendingFolderDeleteImpact.descendantFolderCount,
                pendingFolderDeleteImpact.hostCount
              )
            : ''
        }
        confirmLabel="删除目录"
        tone="danger"
        onCancel={() => setConfirmDeleteFolder(null)}
        onConfirm={() => {
          const folder = confirmDeleteFolder
          setConfirmDeleteFolder(null)
          if (!folder) return
          void onDeleteFolder(folder.id)
        }}
      />
    </main>
  )
}
