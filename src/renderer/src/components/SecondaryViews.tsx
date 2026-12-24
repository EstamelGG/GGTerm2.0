import { getLanguage, translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type UIEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Download } from 'lucide-react'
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
import { compareHostAliases } from '@shared/host-sort'
import { normalizeEntityNameKey } from '@shared/entity-names'
import { buildHostClipboardText } from '@shared/host-copy'
import type { CreateFolderInput } from '@shared/ipc'
import type {
  AuditLogEntry,
  HostFolder,
  HostRecord,
  ModelPreset,
  PrimaryNavKey,
  ProjectRecord,
  ScheduledTask,
  SubAgentRun,
  ThreadRecord,
  ViewLoadState
} from '@shared/types'
import { getBridge } from '../state/bridge'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import {
  ActivityRingIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  AuditShieldIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  ComposeIcon,
  CopyIcon,
  EditPencilIcon,
  EyeIcon,
  FolderIcon,
  FolderOpenIcon,
  HostNodeIcon,
  KeyIcon,
  MetricsPulseIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  SubAgentTreeIcon,
  TerminalPromptIcon,
  ThreadChatIcon,
  TrashIcon
} from './Icons'
import { DrawerExpandButton, SidebarExpandButton } from './PaneToggleButtons'
import { RejectionForm } from './RejectionForm'
import { Collapse } from './Collapse'
import { ConfirmDialog } from './ConfirmDialog'
import { HostAssetsExportDialog } from './HostAssetsExportDialog'
import { HostAssetsImportDialog } from './HostAssetsImportDialog'
import { ScheduledTasksView } from './ScheduledTasksView'
import { AuditStatusIcon, getAuditStatusMeta } from './AuditStatusMarker'
import { StatusIcon } from './StatusIcon'
import {
  getAuditGroupOptions,
  groupAuditLogs,
  type AuditGroupMode
} from '../utils/audit-groups'
import { formatCommandDuration } from '../utils/format-duration'
import { formatHostAlias } from '../utils/host-alias'
import {
  buildHostDragIds,
  getMovableHostIds,
  hasHostDragType,
  HOST_DRAG_ID_MIME,
  HOST_DRAG_IDS_MIME,
  isPointInsideDropRect,
  parseHostDragPayload,
  serializeHostDragIds
} from '../utils/host-drag'

const AUDIT_RENDER_STEP = 20
const AUDIT_FETCH_PAGE_SIZE = 50

function auditEntryMatchesQuery(entry: AuditLogEntry, query: string): boolean {
  if (!query) return true
  return (
    entry.hostAlias.toLowerCase().includes(query) ||
    entry.command.toLowerCase().includes(query) ||
    entry.summary.toLowerCase().includes(query) ||
    Boolean(entry.outputPreview?.toLowerCase().includes(query))
  )
}

export type MoveHostsToFolderOutcome =
  | { ok: true; movedHostIds: string[] }
  | { ok: false; error: string }

interface SecondaryViewsProps {
  integratedTitleBar?: boolean
  activeNav: Exclude<PrimaryNavKey, 'chat'>
  hosts: HostRecord[]
  folders: HostFolder[]
  projects: ProjectRecord[]
  threads: ThreadRecord[]
  selectedHostId: string | null
  subAgents: SubAgentRun[]
  scheduledTasks: ScheduledTask[]
  models: ModelPreset[]
  defaultModelId: string
  defaultReasoningEffort: ScheduledTask['reasoningEffort']
  defaultApprovalPolicy: ScheduledTask['approvalPolicy']
  auditLogs: AuditLogEntry[]
  loadState: ViewLoadState
  loadError: string | null
  sidebarCollapsed: boolean
  drawerCollapsed: boolean
  hasUnseenDrawerTab?: boolean
  hasActiveLocalShell?: boolean
  hasActiveBackgroundTasks?: boolean
  autoOpenAddHost?: boolean
  onExpandSidebar: () => void
  onExpandDrawer: () => void
  onRetryBootstrap: () => void
  onSelectHost: (hostId: string) => void
  onViewHostMetrics: (hosts: HostRecord[]) => void
  onViewHostAudit: (host: HostRecord) => void
  onConnectHost: (host: HostRecord) => void
  onCreateHostSession: (hosts: HostRecord[]) => Promise<void> | void
  onOpenCreateHost: () => void
  onOpenEditHost: (host: HostRecord) => void
  onDuplicateHost: (host: HostRecord) => void
  onDeleteHost: (hostId: string) => Promise<void>
  onToggleHostPin: (hostId: string) => Promise<void>
  onCreateFolder: (input: CreateFolderInput) => Promise<HostFolder>
  onDeleteFolder: (folderId: string) => Promise<void>
  onMoveHostsToFolder: (
    hostIds: string[],
    folderId: string | null
  ) => Promise<MoveHostsToFolderOutcome>
  onDecideAuditApproval: (entry: AuditLogEntry, decision: 'approve' | 'reject', reason?: string) => Promise<void>
  onUpdateScheduledTasks: (tasks: ScheduledTask[]) => Promise<void>
  onRunScheduledTask: (taskId: string) => Promise<{ ok: boolean; error?: string; threadId?: string }>
  onOpenScheduledHostPicker: (currentIds: string[], onConfirmed: (hostIds: string[]) => void) => void
  onOpenThread: (threadId: string) => void
}

function buildDeleteFolderDescription(
  folder: HostFolder,
  descendantFolderCount: number,
  hostCount: number
): string {
  const scope =
    descendantFolderCount > 0
      ? translate("目录「{0}」及其中的 {1} 个子目录", { 0: folder.name, 1: descendantFolderCount })
      : translate("目录「{0}」", { 0: folder.name })
  if (hostCount > 0) {
    return translate("{0}将被永久删除，无法恢复；其中的 {1} 台主机将移至未分组，不会被删除。", { 0: scope, 1: hostCount })
  }
  return translate("{0}将被永久删除，无法恢复。", { 0: scope })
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
      aria-label={copied ? translate("已复制") : label}
      title={copied ? translate("已复制") : label}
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
        if (!result.ok) throw new Error(result.error ?? translate("无法读取命令输出"))
        const content = result.output ?? ''
        setOutputState({ key: outputKey, status: 'ready', content })
        return content
      })
      .catch((error) => {
        setOutputState({
          key: outputKey,
          status: 'error',
          error: error instanceof Error ? error.message : translate("无法读取命令输出")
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
      if (!navigator.clipboard) throw new Error(translate("剪贴板不可用"))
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
          <span className="font-medium">{translate("输出")}</span>
          {entry.outputSize !== undefined && entry.outputSize > 0 && (
            <span className="truncate tabular-nums opacity-65">
              · {entry.outputSize.toLocaleString(getLanguage())}{(" " + translate("字符"))}</span>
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
              ? translate("已复制命令输出")
              : copyFailed
                ? translate("复制命令输出失败")
                : translate("复制命令输出")
          }
          title={
            copied
              ? translate("已复制命令输出")
              : copyFailed
                ? translate("复制命令输出失败")
                : translate("复制命令输出")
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
              <span>{translate("正在加载命令输出…")}</span>
            </div>
          ) : currentState.status === 'error' ? (
            <div className="px-3.5 py-3 text-[12px] text-[var(--status-err-ink)]">{translate("读取输出失败：")}{currentState.error}
            </div>
          ) : displayedOutput.trim().length > 0 ? (
            <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-[12px] leading-[1.7] text-[var(--ink-primary)]">
              {displayedOutput}
            </pre>
          ) : (
            <div className="px-3.5 py-3 text-[12px] text-[var(--ink-secondary)]">{translate("无输出")}</div>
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
  const statusMeta = getAuditStatusMeta(entry)

  return (
  <div className="group/audit px-4 py-3 transition-colors hover:bg-[var(--bg-hover)]">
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
                <span className="shrink-0 tabular-nums">{formatCommandDuration(entry.durationMs)}</span>
              </>
            )}
          </div>
        </div>
        <span
          role="img"
          aria-label={statusMeta.label}
          title={statusMeta.label}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-transform duration-200 group-hover/audit:scale-110"
        >
          <AuditStatusIcon entry={entry} size={18} />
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
          label={translate("复制命令")}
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
            >{translate("批准")}</button>
            <button
              type="button"
              disabled={deciding}
              onClick={() => setRejecting(true)}
              className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >{translate("拒绝")}</button>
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
  scheduledTasks,
  models,
  defaultModelId,
  defaultReasoningEffort,
  defaultApprovalPolicy,
  auditLogs,
  loadState,
  loadError,
  sidebarCollapsed,
  drawerCollapsed,
  hasUnseenDrawerTab = false,
  hasActiveLocalShell = false,
  hasActiveBackgroundTasks = false,
  autoOpenAddHost = false,
  onExpandSidebar,
  onExpandDrawer,
  onRetryBootstrap,
  onSelectHost,
  onViewHostMetrics,
  onViewHostAudit,
  onConnectHost,
  onCreateHostSession,
  onOpenCreateHost,
  onOpenEditHost,
  onDuplicateHost,
  onDeleteHost,
  onToggleHostPin,
  onCreateFolder,
  onDeleteFolder,
  onMoveHostsToFolder,
  onDecideAuditApproval,
  onUpdateScheduledTasks,
  onRunScheduledTask,
  onOpenScheduledHostPicker,
  onOpenThread
}: SecondaryViewsProps) {
  const { language } = useI18n()
  const [expandedAssetFolders, setExpandedAssetFolders] = useState<Record<string, boolean>>({
    'folder-prod': true,
    'folder-prod-east': true,
    'folder-prod-gw': true
  })
  const [hostQuery, setHostQuery] = useState('')
  const [copiedHostAddressId, setCopiedHostAddressId] = useState<string | null>(null)
  const [hostContextMenu, setHostContextMenu] = useState<{
    host: HostRecord
    hosts: HostRecord[]
    x: number
    y: number
    openLeft: boolean
    showCopyAddress: boolean
  } | null>(null)
  const hostContextMenuZIndex = useOverlayZIndex(hostContextMenu !== null)
  const [hostSubmenu, setHostSubmenu] = useState<'copy' | 'move' | null>(null)
  const [hostTestStatus, setHostTestStatus] = useState<
    Record<string, { status: 'testing' | 'ok' | 'fail'; label: string; title?: string }>
  >({})
  const [leavingHostIds, setLeavingHostIds] = useState<Set<string>>(() => new Set())
  const [selectedHostIds, setSelectedHostIds] = useState<Set<string>>(() => new Set())
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null | undefined>(
    undefined
  )
  const [hostMoveError, setHostMoveError] = useState<string | null>(null)
  const [confirmDeleteHosts, setConfirmDeleteHosts] = useState<HostRecord[] | null>(null)
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<HostFolder | null>(null)
  const [hostAssetsExportOpen, setHostAssetsExportOpen] = useState(false)
  const [hostAssetsImportOpen, setHostAssetsImportOpen] = useState(false)
  const copiedHostAddressTimerRef = useRef<number | null>(null)
  const hostRangeAnchorRef = useRef<HTMLElement | null>(null)
  const hostListRef = useRef<HTMLDivElement>(null)
  const hostMoveInFlightRef = useRef(false)

  const [creatingFolderParent, setCreatingFolderParent] = useState<string | null | undefined>(
    undefined
  )
  const [newFolderName, setNewFolderName] = useState('')
  const [folderNameInvalid, setFolderNameInvalid] = useState(false)
  const [folderNameError, setFolderNameError] = useState<string | null>(null)
  const [folderNameShaking, setFolderNameShaking] = useState(false)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const folderShakeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (folderShakeTimerRef.current !== null) {
        window.clearTimeout(folderShakeTimerRef.current)
      }
      if (copiedHostAddressTimerRef.current !== null) {
        window.clearTimeout(copiedHostAddressTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const clearAssetDropTarget = () => setDragOverFolderId(undefined)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearAssetDropTarget()
    }
    window.addEventListener('dragend', clearAssetDropTarget)
    window.addEventListener('drop', clearAssetDropTarget)
    window.addEventListener('blur', clearAssetDropTarget)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('dragend', clearAssetDropTarget)
      window.removeEventListener('drop', clearAssetDropTarget)
      window.removeEventListener('blur', clearAssetDropTarget)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const [auditQuery, setAuditQuery] = useState('')
  const [auditGroupMode, setAuditGroupMode] = useState<AuditGroupMode>('none')
  const [expandedAuditGroupKeys, setExpandedAuditGroupKeys] = useState<Record<string, boolean>>({})
  const [auditVisibleCounts, setAuditVisibleCounts] = useState<Record<string, number>>({})
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([])
  const [auditTotal, setAuditTotal] = useState(0)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditLoadingMore, setAuditLoadingMore] = useState(false)
  const [auditHasMore, setAuditHasMore] = useState(false)
  const [auditLoadError, setAuditLoadError] = useState<string | null>(null)
  const [auditReloadNonce, setAuditReloadNonce] = useState(0)
  const normalizedAuditQuery = auditQuery.trim().toLowerCase()
  const auditScrollRef = useRef<HTMLDivElement>(null)
  const auditRequestSeqRef = useRef(0)
  const auditLoadedOffsetRef = useRef(0)
  const seenAuditPropIdsRef = useRef<Set<string> | null>(null)

  useEffect(() => {
    setExpandedAuditGroupKeys({})
    setAuditVisibleCounts({})
  }, [auditGroupMode])

  useEffect(() => {
    setAuditVisibleCounts({})
  }, [normalizedAuditQuery])

  useEffect(() => {
    if (loadState !== 'ready' || activeNav !== 'audit') return
    const seq = ++auditRequestSeqRef.current
    let cancelled = false
    const timer = window.setTimeout(
      () => {
        setAuditLoading(true)
        setAuditLoadingMore(false)
        setAuditLoadError(null)
        setAuditEntries([])
        setAuditTotal(0)
        setAuditHasMore(false)
        auditLoadedOffsetRef.current = 0
        void getBridge()
          .listAuditLogs({
            limit: AUDIT_FETCH_PAGE_SIZE,
            offset: 0,
            ...(normalizedAuditQuery ? { query: normalizedAuditQuery } : {})
          })
          .then((result) => {
            if (cancelled || seq !== auditRequestSeqRef.current) return
            if (!result.ok) throw new Error(result.error || translate("读取操作审计失败"))
            auditLoadedOffsetRef.current = result.entries.length
            setAuditEntries(result.entries)
            setAuditTotal(result.total)
            setAuditHasMore(result.entries.length < result.total)
          })
          .catch((error) => {
            if (cancelled || seq !== auditRequestSeqRef.current) return
            setAuditLoadError(error instanceof Error ? error.message : translate("读取操作审计失败"))
          })
          .finally(() => {
            if (!cancelled && seq === auditRequestSeqRef.current) setAuditLoading(false)
          })
      },
      normalizedAuditQuery ? 160 : 0
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [activeNav, loadState, normalizedAuditQuery, auditReloadNonce])

  useEffect(() => {
    const propIds = new Set(auditLogs.map((entry) => entry.id))
    const previousPropIds = seenAuditPropIdsRef.current
    seenAuditPropIdsRef.current = propIds
    if (!previousPropIds || activeNav !== 'audit' || loadState !== 'ready') return
    const newEntries = auditLogs.filter((entry) => !previousPropIds.has(entry.id))
    const propById = new Map(auditLogs.map((entry) => [entry.id, entry]))
    setAuditEntries((current) => {
      let changed = false
      let next = current.map((entry) => {
        const updated = propById.get(entry.id)
        if (updated && updated !== entry) {
          changed = true
          return updated
        }
        return entry
      })
      if (newEntries.length > 0) {
        const existingIds = new Set(next.map((entry) => entry.id))
        const additions = newEntries.filter(
          (entry) =>
            !existingIds.has(entry.id) &&
            auditEntryMatchesQuery(entry, normalizedAuditQuery)
        )
        if (additions.length > 0) {
          next = [...additions, ...next]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [auditLogs, activeNav, loadState, normalizedAuditQuery])

  const loadMoreAuditLogs = useCallback(async () => {
    if (auditLoading || auditLoadingMore || !auditHasMore) return
    const seq = auditRequestSeqRef.current
    setAuditLoadingMore(true)
    try {
      const result = await getBridge().listAuditLogs({
        limit: AUDIT_FETCH_PAGE_SIZE,
        offset: auditLoadedOffsetRef.current,
        ...(normalizedAuditQuery ? { query: normalizedAuditQuery } : {})
      })
      if (seq !== auditRequestSeqRef.current) return
      if (!result.ok) throw new Error(result.error || translate("读取操作审计失败"))
      auditLoadedOffsetRef.current += result.entries.length
      setAuditEntries((current) => {
        const existingIds = new Set(current.map((entry) => entry.id))
        const additions = result.entries.filter((entry) => !existingIds.has(entry.id))
        return [...current, ...additions]
      })
      setAuditTotal(result.total)
      setAuditHasMore(auditLoadedOffsetRef.current < result.total)
    } catch (error) {
      if (seq === auditRequestSeqRef.current) {
        setAuditLoadError(error instanceof Error ? error.message : translate("读取操作审计失败"))
      }
    } finally {
      if (seq === auditRequestSeqRef.current) setAuditLoadingMore(false)
    }
  }, [auditHasMore, auditLoading, auditLoadingMore, normalizedAuditQuery])

  const handleAuditScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 240) {
      void loadMoreAuditLogs()
    }
  }

  const auditGroups = useMemo(
    () => groupAuditLogs(auditEntries, auditGroupMode, threads, projects),
    [auditEntries, auditGroupMode, threads, projects, language]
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
    if (!host) return formatHostAlias(entry.hostAlias, translate("未知主机"))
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
        aria-label={translate("显示更多，还剩 {0} 条", { 0: remaining })}
        onClick={() =>
          setAuditVisibleCounts((prev) => ({
            ...prev,
            [groupKey]: Math.min(total, (prev[groupKey] ?? AUDIT_RENDER_STEP) + AUDIT_RENDER_STEP)
          }))
        }
        className="flex h-10 w-full items-center justify-center gap-1.5 bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
      >
        <span>{translate("显示更多")}</span>
        <span className="font-mono text-[11.5px] tabular-nums opacity-70">{(translate("剩余") + " ")}{remaining}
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
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (
        !target?.closest('[data-host-menu="true"]') &&
        !target?.closest('[data-host-context-menu="true"]')
      ) {
        setHostContextMenu(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHostContextMenu(null)
    }
    const onScroll = (event: Event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest?.('[data-host-context-menu="true"]')) return
      setHostContextMenu(null)
    }
    const onDismiss = () => setHostContextMenu(null)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onDismiss)
    }
  }, [hostContextMenu])

  useEffect(() => {
    setHostSubmenu(null)
  }, [hostContextMenu])

  useEffect(() => {
    if (activeNav !== 'hosts') {
      hostRangeAnchorRef.current = null
      setSelectedHostIds((prev) => (prev.size > 0 ? new Set() : prev))
      setDragOverFolderId(undefined)
      setHostMoveError(null)
      return
    }
    const validIds = new Set(hosts.map((host) => host.id))
    setSelectedHostIds((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (validIds.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [activeNav, hosts])

  useEffect(() => {
    if (
      activeNav !== 'hosts' ||
      selectedHostIds.size === 0 ||
      hostContextMenu !== null ||
      confirmDeleteHosts
    ) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      ) {
        return
      }
      clearHostSelection()
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-host-selectable="true"]')) return
      if (target.closest('[data-host-menu="true"]')) return
      if (target.closest('[role="menu"]')) return
      clearHostSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [activeNav, confirmDeleteHosts, hostContextMenu, selectedHostIds.size])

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
        (host.notes ?? '').toLowerCase().includes(normalizedHostQuery) ||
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

  const clearHostSelection = () => {
    hostRangeAnchorRef.current = null
    setSelectedHostIds((prev) => (prev.size > 0 ? new Set() : prev))
  }

  const getVisibleHostRows = (): HTMLElement[] => {
    const container = hostListRef.current
    if (!container) return []
    return Array.from(
      container.querySelectorAll<HTMLElement>('[data-host-selectable="true"]')
    ).filter((node) => {
      if (!node.dataset.hostId) return false
      if (node.closest('[aria-hidden="true"]')) return false
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
  }

  const selectHostRangeTo = (
    target: HTMLElement | null,
    hostId: string,
    additive: boolean
  ) => {
    const applySingle = () => {
      setSelectedHostIds((prev) => {
        if (!additive) return new Set([hostId])
        const next = new Set(prev)
        next.add(hostId)
        return next
      })
    }
    if (!target) {
      applySingle()
      return
    }
    const rows = getVisibleHostRows()
    const anchorEl =
      hostRangeAnchorRef.current && hostRangeAnchorRef.current.isConnected
        ? hostRangeAnchorRef.current
        : null
    const anchorIndex = anchorEl ? rows.indexOf(anchorEl) : -1
    const targetIndex = rows.indexOf(target)
    if (anchorIndex < 0 || targetIndex < 0) {
      hostRangeAnchorRef.current = target
      applySingle()
      return
    }
    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    const rangeIds = rows
      .slice(start, end + 1)
      .map((row) => row.dataset.hostId)
      .filter((item): item is string => Boolean(item))
    setSelectedHostIds((prev) => {
      const next = additive ? new Set(prev) : new Set<string>()
      for (const rangeId of rangeIds) next.add(rangeId)
      return next
    })
  }

  const handleHostRowClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    host: HostRecord,
    row: HTMLElement | null
  ) => {
    const additive = event.metaKey || event.ctrlKey
    if (event.shiftKey) {
      event.preventDefault()
      selectHostRangeTo(row, host.id, additive)
      return
    }
    if (additive) {
      event.preventDefault()
      setSelectedHostIds((prev) => {
        const next = new Set(prev)
        if (next.has(host.id)) {
          next.delete(host.id)
          return next
        }
        if (next.size === 0 && selectedHostId && hosts.some((item) => item.id === selectedHostId)) {
          next.add(selectedHostId)
        }
        next.add(host.id)
        return next
      })
      hostRangeAnchorRef.current = row
      return
    }
    if (selectedHostIds.size > 0) clearHostSelection()
    hostRangeAnchorRef.current = row
    onSelectHost(host.id)
  }

  const handleTestHostDefault = async (host: HostRecord) => {
    setHostTestStatus((prev) => ({
      ...prev,
      [host.id]: { status: 'testing', label: translate("测试中") }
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
    const failureStage = failed?.failure?.stage ?? res.failure?.stage
    const label = res.ok
      ? `${res.totalMs}ms`
      : failureStage === 'hop_connect' || failureStage === 'hop_forward'
        ? translate("跳板失败：{0}", { 0: failed?.error ?? res.failure?.reason ?? translate("失败") })
        : failureStage === 'target_connect' || failureStage === 'target_forward'
          ? translate("目标失败：{0}", { 0: failed?.error ?? res.failure?.reason ?? translate("失败") })
          : (failed?.error ?? res.failure?.reason ?? translate("失败"))
    setHostTestStatus((prev) => ({
      ...prev,
      [host.id]: {
        status: res.ok ? 'ok' : 'fail',
        label,
        title: res.summary
      }
    }))
  }

  const handleMoveHostsToFolder = async (
    candidateHostIds: string[],
    targetFolderId: string | null
  ) => {
    if (hostMoveInFlightRef.current) return
    setHostMoveError(null)
    const movableIds = getMovableHostIds(hosts, candidateHostIds, targetFolderId)
    if (movableIds.length === 0) return
    hostMoveInFlightRef.current = true
    try {
      const result = await onMoveHostsToFolder(movableIds, targetFolderId)
      if (!result.ok) {
        setHostMoveError(result.error)
        return
      }
      const movedIds = new Set(result.movedHostIds)
      if (movedIds.size > 0) {
        setSelectedHostIds((prev) => {
          if (prev.size === 0) return prev
          let changed = false
          const next = new Set<string>()
          for (const id of prev) {
            if (movedIds.has(id)) {
              changed = true
              continue
            }
            next.add(id)
          }
          return changed ? next : prev
        })
        const anchorId = hostRangeAnchorRef.current?.dataset.hostId
        if (anchorId && movedIds.has(anchorId)) hostRangeAnchorRef.current = null
      }
      if (targetFolderId !== null) {
        const ancestorIds = getAncestorFolderIds(folders, targetFolderId)
        if (ancestorIds.length > 0) {
          setExpandedAssetFolders((prev) => {
            let changed = false
            const next = { ...prev }
            for (const id of ancestorIds) {
              if (!next[id]) {
                next[id] = true
                changed = true
              }
            }
            return changed ? next : prev
          })
        }
      }
    } catch (error) {
      setHostMoveError(
        translate("移动主机失败：{0}", { 0: error instanceof Error && error.message ? error.message : translate("未知错误") })
      )
    } finally {
      hostMoveInFlightRef.current = false
    }
  }

  const handleCopyHostAddress = async (host: HostRecord) => {
    try {
      await navigator.clipboard.writeText(
        `${host.username}@${host.hostname}:${host.port}`
      )
      setCopiedHostAddressId(host.id)
      if (copiedHostAddressTimerRef.current !== null) {
        window.clearTimeout(copiedHostAddressTimerRef.current)
      }
      copiedHostAddressTimerRef.current = window.setTimeout(() => {
        copiedHostAddressTimerRef.current = null
        setCopiedHostAddressId((prev) => (prev === host.id ? null : prev))
      }, 1500)
    } catch {
      // Clipboard permission may be unavailable.
    }
  }

  const handleCopyHostText = async (host: HostRecord, includeCredentials: boolean) => {
    try {
      await navigator.clipboard.writeText(
        buildHostClipboardText(host, {
          includeCredentials,
          folders,
          allHosts: hosts
        })
      )
    } catch {
      // Clipboard permission may be unavailable.
    }
  }

  const closeHostMenus = () => {
    setHostContextMenu(null)
    setHostSubmenu(null)
  }

  const openHostContextMenu = (
    host: HostRecord,
    targets: HostRecord[],
    x: number,
    y: number
  ) => {
    const row = hostListRef.current?.querySelector<HTMLElement>(
      `[data-host-id="${CSS.escape(host.id)}"]`
    )
    const addressButton = row?.querySelector<HTMLElement>('[data-host-address="true"]')
    const showCopyAddress = Boolean(
      addressButton && addressButton.getClientRects().length === 0
    )
    const menuWidth = 208
    const submenuWidth = 224
    const submenuGap = 4
    const estimatedHeight = targets.length > 1 ? 340 : 342
    const nextX = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8))
    const nextY = Math.max(8, Math.min(y, window.innerHeight - estimatedHeight - 8))
    setHostSubmenu(null)
    setHostContextMenu({
      host,
      hosts: targets,
      x: nextX,
      y: nextY,
      openLeft: nextX + menuWidth + submenuGap + submenuWidth > window.innerWidth,
      showCopyAddress
    })
  }

  const renderHostMoveMenuItems = (targets: HostRecord[]) => {
    const targetIds = targets.map((host) => host.id)
    const renderTarget = (folderId: string | null, label: string) => {
      const allInTarget = targets.every((host) => host.folderId === folderId)
      return (
        <button
          key={folderId ?? '__root__'}
          type="button"
          role="menuitem"
          disabled={allInTarget}
          title={label}
          onClick={() => {
            closeHostMenus()
            void handleMoveHostsToFolder(targetIds, folderId)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent"
        >
          <FolderIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {allInTarget && (
            <CheckIcon size={11} className="shrink-0 text-[var(--status-ok-ink)]" />
          )}
        </button>
      )
    }

    return (
      <div className="relative" onMouseEnter={() => setHostSubmenu('move')}>
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={hostSubmenu === 'move'}
          onClick={() => setHostSubmenu('move')}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors ${
            hostSubmenu === 'move' ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          <FolderOpenIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="flex-1">{translate("移动到目录")}</span>
          <ChevronRightIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
        </button>
        {hostSubmenu === 'move' && (
          <div
            role="menu"
            aria-label={translate("移动到目录")}
            className={`absolute top-0 z-20 flex max-h-60 w-56 flex-col gap-0.5 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px] ${
              hostContextMenu?.openLeft ? 'right-full mr-1' : 'left-full ml-1'
            }`}
            style={{ boxShadow: 'var(--shadow-popover)' }}
          >
            {renderTarget(null, translate("未分组（根）"))}
            {folders.map((folder) =>
              renderTarget(
                folder.id,
                buildFolderPath(folders, folder.id, folder.name) || folder.name
              )
            )}
          </div>
        )}
      </div>
    )
  }

  const renderHostCopyMenuItems = (host: HostRecord) => (
    <div className="relative" onMouseEnter={() => setHostSubmenu('copy')}>
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={hostSubmenu === 'copy'}
        onClick={() => setHostSubmenu('copy')}
        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors ${
          hostSubmenu === 'copy' ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
        }`}
      >
        <CopyIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        <span className="flex-1">{translate("复制")}</span>
        <ChevronRightIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
      </button>
      {hostSubmenu === 'copy' && (
        <div
          role="menu"
          aria-label={translate("复制")}
          className={`absolute top-0 z-20 flex w-56 flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px] ${
            hostContextMenu?.openLeft ? 'right-full mr-1' : 'left-full ml-1'
          }`}
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          {hostContextMenu?.host.id === host.id && hostContextMenu.showCopyAddress && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                closeHostMenus()
                void handleCopyHostAddress(host)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <CopyIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
              <span className="min-w-0 flex-1">{translate("复制地址信息")}</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeHostMenus()
              onDuplicateHost(host)
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <PlusIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="min-w-0 flex-1">{translate("复制为新资产")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeHostMenus()
              void handleCopyHostText(host, false)
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <CopyIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="min-w-0 flex-1">{translate("复制到剪贴板")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeHostMenus()
              void handleCopyHostText(host, true)
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <KeyIcon size={11} className="shrink-0 text-[var(--status-warn-ink)]" />
            <span className="min-w-0 flex-1">{translate("复制到剪贴板（含密码）")}</span>
          </button>
        </div>
      )}
    </div>
  )

  const renderHostMenuItems = (host: HostRecord) => (
    <>
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onConnectHost(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <TerminalPromptIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("打开终端")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          void onCreateHostSession([host])
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <ComposeIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("创建会话")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onViewHostMetrics([host])
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <EyeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("查看性能卡片")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onViewHostAudit(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <AuditShieldIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("查看操作审计")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          void handleTestHostDefault(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <MetricsPulseIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("测试连接")}</span>
      </button>
      {renderHostCopyMenuItems(host)}
      <div role="separator" className="my-1 border-t border-[var(--border-hairline)]" />
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onOpenEditHost(host)
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <EditPencilIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("编辑")}</span>
      </button>
      {renderHostMoveMenuItems([host])}
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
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
        <span>{host.isPinned ? translate("取消置顶") : translate("置顶")}</span>
      </button>
      <div role="separator" className="my-1 border-t border-[var(--border-hairline)]" />
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          setConfirmDeleteHosts([host])
        }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <TrashIcon size={12} className="shrink-0" />
        <span>{translate("删除")}</span>
      </button>
    </>
  )

  const renderMultiHostMenuItems = (targets: HostRecord[]) => {
    const allPinned = targets.every((host) => host.isPinned)
    return (
      <>
        <div className="px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)]">{(translate("已选择") + " ")}{targets.length}{(" " + translate("台主机"))}</div>
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            void onCreateHostSession(targets)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <ComposeIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("创建会话")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            onViewHostMetrics(targets)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <EyeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("查看性能卡片")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            void Promise.all(targets.map((host) => handleTestHostDefault(host)))
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <MetricsPulseIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("测试所选连接")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            const nextPinned = !allPinned
            void Promise.all(
              targets
                .filter((host) => Boolean(host.isPinned) !== nextPinned)
                .map((host) => onToggleHostPin(host.id))
            )
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          {allPinned ? (
            <PinOffIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          ) : (
            <PinIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          )}
          <span>{allPinned ? translate("取消置顶所选主机") : translate("置顶所选主机")}</span>
        </button>
        {renderHostMoveMenuItems(targets)}
        <div role="separator" className="my-1 border-t border-[var(--border-hairline)]" />
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            setConfirmDeleteHosts(targets)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <TrashIcon size={12} className="shrink-0" />
          <span>{(translate("永久删除") + " ")}{targets.length}{(" " + translate("台主机"))}</span>
        </button>
      </>
    )
  }

  const handleToggleAllAssetFolders = () => {
    if (anyAssetFolderExpanded) {
      setExpandedAssetFolders({})
    } else {
      const next: Record<string, boolean> = {}
      for (const f of folders) next[f.id] = true
      setExpandedAssetFolders(next)
    }
  }

  const triggerFolderNameInvalid = (message: string | null = null) => {
    setFolderNameInvalid(true)
    setFolderNameError(message)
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
    const targetParent = creatingFolderParent
    const trimmedName = newFolderName.trim()
    if (!trimmedName) {
      triggerFolderNameInvalid(translate("请输入目录名称"))
      return
    }
    const duplicate = folders.some(
      (folder) =>
        folder.parentId === targetParent &&
        normalizeEntityNameKey(folder.name) === normalizeEntityNameKey(trimmedName)
    )
    if (duplicate) {
      triggerFolderNameInvalid(translate("同一父目录下已存在同名目录「{0}」", { 0: trimmedName }))
      return
    }
    try {
      await onCreateFolder({
        name: trimmedName,
        parentId: targetParent
      })
    } catch (error) {
      triggerFolderNameInvalid(
        error instanceof Error && error.message ? error.message : translate("创建目录失败")
      )
      return
    }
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
    setFolderNameError(null)
    setCreatingFolderParent(undefined)
  }

  const pageTitles: Record<Exclude<PrimaryNavKey, 'chat'>, string> = {
    tasks: translate("计划任务"),
    hosts: translate("主机资产"),
    audit: translate("操作审计")
  }

  const isDragOverDropTarget = (folderId: string | null) =>
    dragOverFolderId !== undefined && dragOverFolderId === folderId

  const handleAssetDropDragOver = (
    event: ReactDragEvent<HTMLDivElement>,
    targetFolderId: string | null
  ) => {
    if (!hasHostDragType(Array.from(event.dataTransfer.types))) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDragOverFolderId((prev) => (prev === targetFolderId ? prev : targetFolderId))
  }

  const handleAssetDropDragLeave = (
    event: ReactDragEvent<HTMLDivElement>,
    targetFolderId: string | null
  ) => {
    const relatedTarget = event.relatedTarget
    if (
      relatedTarget instanceof Node &&
      event.currentTarget.contains(relatedTarget)
    ) {
      return
    }
    if (
      isPointInsideDropRect(
        event.currentTarget.getBoundingClientRect(),
        event.clientX,
        event.clientY
      )
    ) {
      return
    }
    setDragOverFolderId((prev) => (prev === targetFolderId ? undefined : prev))
  }

  const handleAssetDrop = (
    event: ReactDragEvent<HTMLDivElement>,
    targetFolderId: string | null
  ) => {
    if (!hasHostDragType(Array.from(event.dataTransfer.types))) return
    event.preventDefault()
    event.stopPropagation()
    setDragOverFolderId(undefined)
    const candidateIds = parseHostDragPayload(
      event.dataTransfer.getData(HOST_DRAG_IDS_MIME),
      event.dataTransfer.getData(HOST_DRAG_ID_MIME)
    )
    if (candidateIds.length === 0) return
    void handleMoveHostsToFolder(candidateIds, targetFolderId)
  }

  const renderHostRow = (host: HostRecord, depth: number) => {
    const isSelected =
      selectedHostIds.size > 0 ? selectedHostIds.has(host.id) : selectedHostId === host.id
    const isMenuOpen = hostContextMenu?.host.id === host.id
    const isLeaving = leavingHostIds.has(host.id)
    const activeAgentCount = activeSubAgentCountByHost.get(host.id) ?? 0
    const addr = `${host.username}@${host.hostname}:${host.port}`
    const isRoot = depth === 0

    return (
      <Collapse key={host.id} open={!isLeaving} allowOverflowWhenOpen>
        <div
          data-host-selectable="true"
          data-host-id={host.id}
          draggable={!isLeaving}
          onDragStart={(event) => {
            const dragIds = buildHostDragIds(selectedHostIds, host.id)
            if (dragIds.length === 0) {
              event.preventDefault()
              return
            }
            event.dataTransfer.setData(HOST_DRAG_IDS_MIME, serializeHostDragIds(dragIds))
            event.dataTransfer.setData(HOST_DRAG_ID_MIME, host.id)
            event.dataTransfer.effectAllowed = 'move'
            setHostContextMenu(null)
            setDragOverFolderId(undefined)
          }}
          onDragEnd={() => setDragOverFolderId(undefined)}
          onClick={(event) => handleHostRowClick(event, host, event.currentTarget)}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            hostRangeAnchorRef.current = event.currentTarget
            const wasSelected = selectedHostIds.has(host.id)
            const selectedTargets = wasSelected
              ? hosts.filter((item) => selectedHostIds.has(item.id))
              : [host]
            const targets = selectedTargets.some((item) => item.id === host.id)
              ? selectedTargets
              : [host]
            if (!wasSelected) setSelectedHostIds(new Set([host.id]))
            openHostContextMenu(host, targets, event.clientX, event.clientY)
          }}
          aria-selected={isSelected}
          className={`group relative flex min-h-10 cursor-pointer select-none items-center gap-2 rounded-xl px-2 py-1 text-[13.5px] ${
            isRoot ? 'mx-1.5' : 'mr-2'
          } ${
            isSelected
              ? 'bg-[var(--sidebar-selected-bg)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
              : 'text-[var(--ink-primary)] hover:bg-[var(--sidebar-hover-bg)] hover:ring-1 hover:ring-inset hover:ring-[var(--sidebar-hover-ring)]'
          }`}
        >
          <span aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
              isSelected
                ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)]'
                : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
            }`}
          >
            <HostNodeIcon size={13} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 overflow-hidden">
            <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
              <span
                title={host.notes ? `${host.alias} (${addr})\n${host.notes}` : `${host.alias} (${addr})`}
                className="min-w-0 truncate whitespace-nowrap font-mono font-medium text-[var(--ink-primary)]"
              >
                {host.alias}
              </span>
              {host.isPinned && (
                <PinIcon size={10} className="shrink-0 text-[var(--ink-secondary)]" />
              )}
              {activeAgentCount > 0 && (
                <span
                  title={translate("{0} 个活跃 Agent 会话", { 0: activeAgentCount })}
                  aria-label={translate("{0} 个活跃 Agent 会话", { 0: activeAgentCount })}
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
                  title={hostTestStatus[host.id]!.title ?? hostTestStatus[host.id]!.label}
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
                    <StatusIcon status="success" size={11} />
                  ) : (
                    <StatusIcon status="error" size={11} />
                  )}
                  <span>{hostTestStatus[host.id]!.label}</span>
                </span>
              )}
            </div>
            {host.notes && (
              <span
                title={host.notes}
                className="truncate whitespace-nowrap text-[11px] leading-4 text-[var(--ink-secondary)]"
              >
                {host.notes}
              </span>
            )}
          </div>

          <button
            type="button"
            data-host-address="true"
            onClick={(event) => {
              event.stopPropagation()
              void handleCopyHostAddress(host)
            }}
            aria-label={
              copiedHostAddressId === host.id
                ? translate("已复制地址")
                : translate("复制 {0} 的地址 {1}", { 0: host.alias, 1: addr })
            }
            title={
              copiedHostAddressId === host.id ? translate("已复制") : translate("点击复制地址：{0}", { 0: addr })
            }
            className="group/address hidden w-[208px] shrink-0 items-center justify-end gap-1 whitespace-nowrap rounded-md px-1.5 py-1 font-mono text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] @[640px]:flex"
          >
            <span className="min-w-0 truncate">
              {host.username}@{host.hostname}
            </span>
            <span className="shrink-0">:{host.port}</span>
            <span
              aria-hidden="true"
              className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center transition-opacity ${
                copiedHostAddressId === host.id
                  ? 'text-[var(--status-ok-ink)] opacity-100'
                  : 'opacity-0 group-hover/address:opacity-75 group-focus-visible/address:opacity-100'
              }`}
            >
              {copiedHostAddressId === host.id ? (
                <CheckIcon size={10} />
              ) : (
                <CopyIcon size={10} />
              )}
            </span>
          </button>

          <div
            data-host-menu="true"
            onClick={(e) => e.stopPropagation()}
            className="relative flex shrink-0 items-center gap-1 whitespace-nowrap"
          >
            <button
              type="button"
              onClick={() => onConnectHost(host)}
              title={translate("打开远程 Shell")}
              className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft-bg)] hover:text-[var(--accent-soft-ink)]"
            >
              <TerminalPromptIcon size={11} />
              <span>{translate("终端")}</span>
            </button>
            <button
              type="button"
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              aria-label={translate("主机 {0} 更多操作", { 0: host.alias })}
              title={translate("更多")}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                if (hostContextMenu?.host.id === host.id) {
                  setHostContextMenu(null)
                  return
                }
                const wasSelected = selectedHostIds.has(host.id)
                const selectedTargets = wasSelected
                  ? hosts.filter((item) => selectedHostIds.has(item.id))
                  : [host]
                const targets = selectedTargets.some((item) => item.id === host.id)
                  ? selectedTargets
                  : [host]
                if (!wasSelected) setSelectedHostIds(new Set([host.id]))
                openHostContextMenu(
                  host,
                  targets,
                  Math.max(8, rect.right - 208),
                  rect.bottom + 2
                )
              }}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] ${
                isMenuOpen ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]' : ''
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
    const directHosts = hosts
      .filter((h) => {
        if (h.folderId !== parentId) return false
        if (searchFilter && !searchFilter.matchedHosts.has(h.id)) return false
        return true
      })
      .sort(compareHostAliases)

    if (parentId !== null && childFolders.length === 0 && directHosts.length === 0) {
      return (
        <div className="flex h-9 items-center px-2 text-[13px] text-[var(--ink-secondary)]">{translate("空目录")}</div>
      )
    }

    return (
      <>
        {childFolders.map((folder) => {
          const folderHosts = folderHostIdsMap.get(folder.id) ?? []
          const subFolderCount = folders.filter((f) => f.parentId === folder.id).length
          const isExpanded = Boolean(searchFilter) || Boolean(expandedAssetFolders[folder.id])
          const isFolderRoot = depth === 0
          const isDragOver = isDragOverDropTarget(folder.id)

          return (
            <div
              key={folder.id}
              onDragOver={(event) => handleAssetDropDragOver(event, folder.id)}
              onDragLeave={(event) => handleAssetDropDragLeave(event, folder.id)}
              onDrop={(event) => handleAssetDrop(event, folder.id)}
              className={`relative rounded-2xl transition-colors [contain:layout_style] ${
                isFolderRoot
                  ? isDragOver
                    ? 'border-b border-transparent last:border-b-0'
                    : 'border-b border-[var(--border-hairline)] last:border-b-0'
                  : ''
              } ${isDragOver ? 'bg-[var(--accent-soft-bg)]' : ''}`}
            >
              {isDragOver && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-20 rounded-2xl border border-dashed border-[var(--accent)]"
                />
              )}
              <div
                className={`group relative flex items-center rounded-xl px-2 transition-colors ${
                  isFolderRoot ? 'mx-1.5 h-11' : 'mr-2 h-10'
                } ${isDragOver ? '' : (
                  isFolderRoot
                    ? 'hover:bg-[var(--bg-hover)]'
                    : 'hover:bg-[var(--bg-hover)]'
                )}`}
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
                        {folderHosts.length}{(" " + translate("台"))}</span>
                      {subFolderCount > 0 && (
                        <span className="inline-flex h-5 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono text-[11.5px] font-normal tabular-nums text-[var(--ink-secondary)]">
                          {subFolderCount}{(" " + translate("目录"))}</span>
                      )}
                    </span>
                  ) : (
                    <span className="ml-0.5 shrink-0 whitespace-nowrap font-mono text-[12px] font-normal tabular-nums text-[var(--ink-secondary)]">
                      {folderHosts.length}{(" " + translate("台"))}{subFolderCount > 0 ? (" " + translate("· {0} 目录", { 0: subFolderCount })) : ''}
                    </span>
                  )}
                </button>

                <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 opacity-0 shadow-sm transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingFolderParent(folder.id)
                      setNewFolderName('')
                      setFolderNameInvalid(false)
                      setFolderNameError(null)
                    }}
                    aria-label={translate("在 {0} 下新建子目录", { 0: folder.name })}
                    title={translate("新目录")}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <PlusIcon size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteFolder(folder)}
                    aria-label={translate("删除目录 {0}", { 0: folder.name })}
                    title={translate("删除")}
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

        {isRoot ? (
          <div
            onDragOver={(event) => handleAssetDropDragOver(event, null)}
            onDragLeave={(event) => handleAssetDropDragLeave(event, null)}
            onDrop={(event) => handleAssetDrop(event, null)}
            className={`relative rounded-2xl transition-colors ${
              isDragOverDropTarget(null) ? 'bg-[var(--accent-soft-bg)]' : ''
            }`}
          >
            {isDragOverDropTarget(null) && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20 rounded-2xl border border-dashed border-[var(--accent)]"
              />
            )}
            <div
              className={`group relative mx-1.5 flex h-11 items-center rounded-xl px-2 transition-colors ${
                isDragOverDropTarget(null) ? '' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2">
                <span aria-hidden="true" className="h-3 w-3 shrink-0" />
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                  <ArchiveIcon size={15} />
                </span>
                <span className="min-w-0 truncate whitespace-nowrap text-[14.5px] font-semibold text-[var(--ink-primary)]">
                  {translate("未分组")}
                </span>
                <span className="ml-0.5 inline-flex h-5 shrink-0 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono text-[11.5px] font-normal tabular-nums text-[var(--ink-secondary)]">
                  {directHosts.length}{(" " + translate("台"))}
                </span>
              </div>
              <span
                className={`hidden min-w-0 max-w-[42%] truncate text-right text-[11px] font-normal transition-opacity @[480px]:inline-block ${
                  isDragOverDropTarget(null)
                    ? 'text-[var(--accent-soft-ink)] opacity-100'
                    : 'text-[var(--ink-secondary)] opacity-0 group-hover:opacity-70'
                }`}
              >
                {isDragOverDropTarget(null) ? translate("释放以移至未分组") : translate("拖放主机至此可移出目录")}
              </span>
            </div>
            {directHosts.length > 0 && (
              <div className="space-y-1 py-1.5">
                {directHosts.map((host) => renderHostRow(host, depth))}
              </div>
            )}
          </div>
        ) : directHosts.length > 0 ? (
          <div className="space-y-1">
            {directHosts.map((host) => renderHostRow(host, depth))}
          </div>
        ) : null}
      </>
    )
  }

  const hasAnyAssetMatch = !searchFilter
    ? folders.length > 0 || hosts.length > 0
    : searchFilter.matchedFolders.size > 0 || searchFilter.matchedHosts.size > 0

  return (
    <main className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={`app-drag-region flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-panel)] px-3.5 ${
        integratedTitleBar ? 'mac-pane-title h-10' : 'h-11'
      }`}>
        <div className="flex min-w-0 items-center gap-2 overflow-hidden">
          {sidebarCollapsed && !integratedTitleBar && (
            <SidebarExpandButton onClick={onExpandSidebar} />
          )}
          <h1 className="truncate whitespace-nowrap text-[15px] font-semibold text-[var(--ink-primary)]">
            {pageTitles[activeNav]}
          </h1>
          {activeNav === 'hosts' && (
            <span className="hidden whitespace-nowrap font-mono text-[13px] tabular-nums text-[var(--ink-secondary)] @[420px]:inline">
              {hosts.length}{(" " + translate("台"))}</span>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1.5">
          {activeNav === 'hosts' && (
            <>
              <button
                type="button"
                aria-label={translate("导入资产")}
                title={translate("从加密文件导入主机资产")}
                onClick={() => setHostAssetsImportOpen(true)}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] @[460px]:px-2.5"
              >
                <ArchiveRestoreIcon size={12} />
                <span className="hidden @[600px]:inline">{translate("导入资产")}</span>
              </button>
              <button
                type="button"
                aria-label={translate("导出主机资产")}
                title={translate("导出加密主机资产")}
                onClick={() => setHostAssetsExportOpen(true)}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] @[460px]:px-2.5"
              >
                <Download size={12} />
                <span className="hidden @[520px]:inline">{translate("导出")}</span>
              </button>
              <button
                type="button"
                aria-label={translate("新目录")}
                title={translate("新目录")}
                onClick={() => {
                  setCreatingFolderParent(null)
                  setNewFolderName('')
                  setFolderNameInvalid(false)
                  setFolderNameError(null)
                }}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] @[460px]:px-2.5"
              >
                <FolderIcon size={12} />
                <span className="hidden @[460px]:inline">{translate("新目录")}</span>
              </button>
              <button
                type="button"
                onClick={onOpenCreateHost}
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-2 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] @[460px]:px-2.5"
              >
                <PlusIcon size={12} />
                <span>{translate("新主机")}</span>
              </button>
              {drawerCollapsed && (
                <DrawerExpandButton
                  onClick={onExpandDrawer}
                  hasUnseenDrawerTab={hasUnseenDrawerTab}
                  hasActiveLocalShell={hasActiveLocalShell}
                  hasActiveBackgroundTasks={hasActiveBackgroundTasks}
                />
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
            <span>{translate("加载中...")}</span>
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
            <p className="text-[14.5px] font-medium">{translate("读取数据失败")}</p>
            <p className="mt-1 text-[13.5px]">{loadError ?? translate("未知错误")}</p>
            <button
              type="button"
              onClick={onRetryBootstrap}
              className="mt-2.5 rounded-md bg-[var(--btn-solid-bg)] px-3 py-1 text-[13px] font-medium text-[var(--btn-solid-ink)]"
            >{translate("重试")}</button>
          </div>
        </div>
      )}

      {loadState === 'ready' && activeNav === 'hosts' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-panel)] px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative">
                <label htmlFor="assets-host-search" className="sr-only">{translate("搜索主机或目录")}</label>
                <SearchIcon
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
                />
                <input
                  id="assets-host-search"
                  type="search"
                  value={hostQuery}
                  onChange={(e) => setHostQuery(e.target.value)}
                  placeholder={translate("搜索主机或目录")}
                  className="h-8 w-60 max-w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-3 text-[13px] text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft-bg)]"
                />
              </div>

              {folders.length > 0 && !searchFilter && (
                <button
                  type="button"
                  onClick={handleToggleAllAssetFolders}
                  className="h-7 whitespace-nowrap rounded-md px-2 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  {anyAssetFolderExpanded ? translate("全部折叠") : translate("全部展开")}
                </button>
              )}
            </div>
          </div>

          {hostMoveError && (
            <div
              role="alert"
              className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-2 text-[12.5px]"
              style={{
                backgroundColor: 'var(--status-err-bg)',
                color: 'var(--status-err-ink)'
              }}
            >
              <span className="min-w-0 break-words">{hostMoveError}</span>
              <button
                type="button"
                onClick={() => setHostMoveError(null)}
                aria-label={translate("关闭移动主机错误提示")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)]"
              >
                <CloseIcon size={11} />
              </button>
            </div>
          )}

          <div
            ref={hostListRef}
            className="@container flex-1 overflow-y-auto px-4 py-3 [overflow-anchor:none] [scrollbar-gutter:stable]"
          >
            <div className="mx-auto max-w-[780px] space-y-3">
              {creatingFolderParent !== undefined && (
                <form
                  noValidate
                  onSubmit={handleSubmitFolder}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  <FolderIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
                  <label htmlFor="new-folder-name" className="sr-only">{translate("目录名")}</label>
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
                        if (folderNameError) setFolderNameError(null)
                      }}
                      placeholder={
                        creatingFolderParent
                          ? translate("{0} / 目录名", { 0: buildFolderPath(folders, creatingFolderParent, '') })
                          : translate("目录名")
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
                        setFolderNameError(null)
                        setCreatingFolderParent(undefined)
                      }}
                      className="h-8 whitespace-nowrap rounded-md px-2.5 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                    >{translate("取消")}</button>
                    <button
                      type="submit"
                      className="h-8 whitespace-nowrap rounded-md bg-[var(--btn-solid-bg)] px-3 text-[13px] font-medium text-[var(--btn-solid-ink)]"
                    >{translate("创建")}</button>
                  </div>
                  {folderNameError && (
                    <div
                      role="alert"
                      className="w-full pl-5 text-[11.5px] leading-relaxed text-[var(--status-err-ink)]"
                    >
                      {folderNameError}
                    </div>
                  )}
                </form>
              )}

              {!hasAnyAssetMatch ? (
                <div className="rounded-xl border border-[var(--border-hairline)] p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                  {searchFilter ? translate("无匹配结果") : translate("暂无主机")}
                </div>
              ) : (
                <div className="overflow-visible rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] select-none">
                  {renderAssetTree(null)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {loadState === 'ready' && activeNav === 'tasks' && (
        <ScheduledTasksView
          tasks={scheduledTasks}
          projects={projects}
          hosts={hosts}
          models={models}
          defaultModelId={defaultModelId}
          defaultReasoningEffort={defaultReasoningEffort}
          defaultApprovalPolicy={defaultApprovalPolicy}
          onSave={onUpdateScheduledTasks}
          onRun={onRunScheduledTask}
          onOpenHostPicker={onOpenScheduledHostPicker}
          onOpenThread={onOpenThread}
        />
      )}

      {loadState === 'ready' && activeNav === 'audit' && (
        <div
          ref={auditScrollRef}
          onScroll={handleAuditScroll}
          className="flex-1 overflow-y-auto px-5 py-5 [overflow-anchor:none] [scrollbar-gutter:stable]"
        >
          <div className="mx-auto max-w-[780px] space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <label htmlFor="full-audit-search" className="sr-only">{translate("搜索主机、摘要、命令行或输出")}</label>
              <input
                id="full-audit-search"
                type="search"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder={translate("搜索主机、命令或输出")}
                className="h-8 min-w-[180px] flex-1 max-w-xs rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
              />
              {auditLoading && (
                <span
                  role="status"
                  className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--ink-secondary)]"
                >
                  <ActivityRingIcon size={9} />
                  <span>{normalizedAuditQuery ? translate("正在搜索…") : translate("正在加载…")}</span>
                </span>
              )}
              {!auditLoading && auditTotal > 0 && (
                <span className="shrink-0 text-[12px] tabular-nums text-[var(--ink-secondary)]">{(translate("已加载") + " ")}{auditEntries.length}{(" " + translate("/ 共") + " ")}{auditTotal}{(" " + translate("条"))}</span>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("分组")}</span>
                <div
                  role="group"
                  aria-label={translate("审计分组方式")}
                  className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5"
                >
                  {getAuditGroupOptions().map((option) => {
                    const active = auditGroupMode === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setAuditGroupMode(option.value)}
                        className={`h-7 rounded-md px-2.5 text-[12px] font-medium transition-[color,background-color,box-shadow] duration-150 ${
                          active
                            ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] shadow-sm ring-1 ring-[var(--border-hairline)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {option.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {auditLoadError && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--status-err-dot)]/25 bg-[var(--status-err-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--status-err-ink)]">
                <span>{translate("读取审计记录失败：")}{auditLoadError}</span>
                <button
                  type="button"
                  onClick={() => setAuditReloadNonce((value) => value + 1)}
                  className="shrink-0 rounded-md px-2 py-1 font-medium transition-colors hover:bg-[var(--status-err-bg-hover)]"
                >{translate("重试")}</button>
              </div>
            )}

            {auditLoading && auditEntries.length === 0 ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border-hairline)] px-4 py-10 text-[13.5px] text-[var(--ink-secondary)]">
                <ActivityRingIcon size={12} />
                <span>{normalizedAuditQuery ? translate("正在搜索审计记录…") : translate("正在加载操作审计…")}</span>
              </div>
            ) : auditGroups.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] px-4 py-10 text-center text-[13.5px] text-[var(--ink-secondary)]">
                {auditLoadError
                  ? translate("暂时无法读取操作审计记录")
                  : normalizedAuditQuery
                    ? translate("未找到匹配的审计记录")
                    : translate("暂无操作审计记录")}
              </div>
            ) : auditGroupMode === 'none' ? (
              (() => {
                const group = auditGroups[0]!
                const shown = Math.min(
                  group.entries.length,
                  auditVisibleCounts[group.key] ?? AUDIT_RENDER_STEP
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
                    auditVisibleCounts[group.key] ?? AUDIT_RENDER_STEP
                  )
                  const groupHost =
                    auditGroupMode === 'host' && group.entries[0]?.hostId
                      ? auditHostsById.get(group.entries[0].hostId)
                      : undefined
                  const groupFolderPath = groupHost
                    ? groupHost.folderId
                      ? buildFolderPath(folders, groupHost.folderId, '') || translate("未分组")
                      : translate("未分组")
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
                              title={translate("所属分组：{0}", { 0: groupFolderPath })}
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
                          {group.entries.length}{(" " + translate("条"))}</span>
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
                                  ? `${project?.name ?? translate("临时对话")} / ${
                                      thread.title || translate("未命名会话")
                                    }`
                                  : translate("未关联会话")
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
            {auditHasMore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  onClick={() => void loadMoreAuditLogs()}
                  disabled={auditLoadingMore}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {auditLoadingMore && <ActivityRingIcon size={9} />}
                  <span>
                    {auditLoadingMore
                      ? translate("正在加载…")
                      : translate("加载更多（已加载 {0} / 共 {1} 条）", { 0: auditEntries.length, 1: auditTotal })}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {hostContextMenu &&
        hostContextMenuZIndex !== null &&
        createPortal(
          <div
            role="menu"
            aria-label={
              hostContextMenu.hosts.length > 1
                ? translate("已选择 {0} 台主机的操作", { 0: hostContextMenu.hosts.length })
                : translate("{0} 操作", { 0: hostContextMenu.host.alias })
            }
            data-host-context-menu="true"
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            className="fixed flex w-52 flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px] text-[var(--ink-primary)] select-none"
            style={{
              zIndex: hostContextMenuZIndex,
              left: `${hostContextMenu.x}px`,
              top: `${hostContextMenu.y}px`,
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            {hostContextMenu.hosts.length > 1
              ? renderMultiHostMenuItems(hostContextMenu.hosts)
              : renderHostMenuItems(hostContextMenu.host)}
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={Boolean(confirmDeleteHosts)}
        title={
          confirmDeleteHosts
            ? confirmDeleteHosts.length === 1
              ? translate("删除主机「{0}」？", { 0: confirmDeleteHosts[0]!.alias })
              : translate("永久删除 {0} 台主机？", { 0: confirmDeleteHosts.length })
            : ''
        }
        description={
          confirmDeleteHosts
            ? confirmDeleteHosts.length === 1
              ? translate("主机资产「{0}」（{1}@{2}:{3}）将被永久删除，无法恢复。", { 0: confirmDeleteHosts[0]!.alias, 1: confirmDeleteHosts[0]!.username, 2: confirmDeleteHosts[0]!.hostname, 3: confirmDeleteHosts[0]!.port })
              : translate("已选择的 {0} 台主机及其配置将被永久删除，无法恢复。", { 0: confirmDeleteHosts.length })
            : ''
        }
        confirmLabel={
          confirmDeleteHosts && confirmDeleteHosts.length > 1
            ? translate("删除 {0} 台主机", { 0: confirmDeleteHosts.length })
            : translate("删除主机")
        }
        tone="danger"
        onCancel={() => setConfirmDeleteHosts(null)}
        onConfirm={() => {
          const targets = confirmDeleteHosts
          setConfirmDeleteHosts(null)
          if (!targets || targets.length === 0) return
          const ids = targets.map((host) => host.id)
          clearHostSelection()
          setLeavingHostIds((prev) => {
            const next = new Set(prev)
            for (const id of ids) next.add(id)
            return next
          })
          window.setTimeout(() => {
            void Promise.all(targets.map((host) => onDeleteHost(host.id))).finally(() => {
              setLeavingHostIds((prev) => {
                const next = new Set(prev)
                for (const id of ids) next.delete(id)
                return next
              })
            })
          }, 185)
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteFolder)}
        title={confirmDeleteFolder ? translate("删除目录「{0}」？", { 0: confirmDeleteFolder.name }) : ''}
        description={
          confirmDeleteFolder && pendingFolderDeleteImpact
            ? buildDeleteFolderDescription(
                confirmDeleteFolder,
                pendingFolderDeleteImpact.descendantFolderCount,
                pendingFolderDeleteImpact.hostCount
              )
            : ''
        }
        confirmLabel={translate("删除目录")}
        tone="danger"
        onCancel={() => setConfirmDeleteFolder(null)}
        onConfirm={() => {
          const folder = confirmDeleteFolder
          setConfirmDeleteFolder(null)
          if (!folder) return
          void onDeleteFolder(folder.id)
        }}
      />

      <HostAssetsExportDialog
        open={hostAssetsExportOpen}
        hostCount={hosts.length}
        folderCount={folders.length}
        projectCount={projects.length}
        onClose={() => setHostAssetsExportOpen(false)}
      />

      <HostAssetsImportDialog
        open={hostAssetsImportOpen}
        onClose={() => setHostAssetsImportOpen(false)}
      />
    </main>
  )
}
