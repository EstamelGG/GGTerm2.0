import { translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Download } from 'lucide-react'
import {
  type buildFolderIndex,
  buildFolderPath,
  buildTestHopFromHost,
  buildTestHopsFromIds,
  getAncestorFolderIds,
  getDescendantFolderIds,
  indexHostIdsByFolder,
  resolveHostConnectionTarget
} from '@shared/host-utils'
import { compareHostAliases } from '@shared/host-sort'
import { normalizeEntityNameKey } from '@shared/entity-names'
import { buildHostClipboardText } from '@shared/host-copy'
import type { CreateFolderInput } from '@shared/ipc'
import type { HostFolder, HostRecord, ProjectRecord, SubAgentRun, ViewLoadState } from '@shared/types'
import { getBridge } from '../state/bridge'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { useRangeSelection } from '../hooks/useRangeSelection'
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
  TrashIcon
} from './Icons'
import { DrawerExpandButton } from './PaneToggleButtons'
import { Collapse } from './Collapse'
import { ConfirmDialog } from './ConfirmDialog'
import { HostAssetsExportDialog } from './HostAssetsExportDialog'
import { HostAssetsImportDialog } from './HostAssetsImportDialog'
import { StatusIcon } from './StatusIcon'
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
import { Button, IconButton } from './Button'
import { SecondaryViewHeader } from './SecondaryViewHeader'
import { HostMenuItem, HostMenuPanel, HostSubmenu } from './HostAssetMenu'

export type MoveHostsToFolderOutcome =
  | { ok: true; movedHostIds: string[] }
  | { ok: false; error: string }

export interface HostAssetsViewProps {
  active: boolean
  integratedTitleBar?: boolean
  hosts: HostRecord[]
  folders: HostFolder[]
  folderIndex: ReturnType<typeof buildFolderIndex>
  projects: ProjectRecord[]
  selectedHostId: string | null
  subAgents: SubAgentRun[]
  loadState: ViewLoadState
  sidebarCollapsed: boolean
  drawerCollapsed: boolean
  hasUnseenDrawerTab?: boolean
  hasActiveLocalShell?: boolean
  hasActiveBackgroundTasks?: boolean
  autoOpenAddHost?: boolean
  onExpandSidebar: () => void
  onExpandDrawer: () => void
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
}

function buildDeleteFolderDescription(
  folder: HostFolder,
  descendantFolderCount: number,
  hostCount: number
): string {
  const scope =
    descendantFolderCount > 0
      ? translate("目录「{0}」及其中的 {count} 个子目录", { 0: folder.name, count: descendantFolderCount })
      : translate("目录「{0}」", { 0: folder.name })
  if (hostCount > 0) {
    return translate("{0}将被永久删除，无法恢复；其中的 {count} 台主机将移至未分组，不会被删除。", { 0: scope, count: hostCount })
  }
  return translate("{0}将被永久删除，无法恢复。", { 0: scope })
}

export function HostAssetsView({
  active,
  integratedTitleBar = false,
  hosts,
  folders,
  folderIndex: { byId, byParent },
  projects,
  selectedHostId,
  subAgents,
  loadState,
  sidebarCollapsed,
  drawerCollapsed,
  hasUnseenDrawerTab = false,
  hasActiveLocalShell = false,
  hasActiveBackgroundTasks = false,
  autoOpenAddHost = false,
  onExpandSidebar,
  onExpandDrawer,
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
  onMoveHostsToFolder
}: HostAssetsViewProps) {
  useI18n()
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
    showCopyAddress: boolean
  } | null>(null)
  const hostContextMenuZIndex = useOverlayZIndex(hostContextMenu !== null)
  const [hostSubmenu, setHostSubmenu] = useState<'copy' | 'move' | null>(null)
  const [hostTestStatus, setHostTestStatus] = useState<
    Record<string, { status: 'testing' | 'ok' | 'fail'; label: string; title?: string }>
  >({})
  const [leavingHostIds, setLeavingHostIds] = useState<Set<string>>(() => new Set())
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null | undefined>(
    undefined
  )
  const [hostMoveError, setHostMoveError] = useState<string | null>(null)
  const [confirmDeleteHosts, setConfirmDeleteHosts] = useState<HostRecord[] | null>(null)
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<HostFolder | null>(null)
  const [hostAssetsExportOpen, setHostAssetsExportOpen] = useState(false)
  const [hostAssetsImportOpen, setHostAssetsImportOpen] = useState(false)
  const copiedHostAddressTimerRef = useRef<number | null>(null)
  const hostListRef = useRef<HTMLDivElement>(null)
  const {
    selection: selectedHostIds,
    setSelection: setSelectedHostIds,
    anchorRef: hostRangeAnchorRef,
    clearSelection: clearHostSelection,
    retainSelection,
    handleRowClick
  } = useRangeSelection({
    containerRef: hostListRef,
    rowSelector: '[data-host-selectable="true"]',
    keyOf: (row) => row.dataset.hostId,
    suspendDismissal: !active || Boolean(hostContextMenu || confirmDeleteHosts),
    menuSelector: '[data-host-menu="true"], [role="menu"]'
  })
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

  useEffect(() => {
    if (autoOpenAddHost && active) {
      onOpenCreateHost()
    }
  }, [autoOpenAddHost, active, onOpenCreateHost])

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
    if (!active) {
      clearHostSelection()
      setHostContextMenu(null)
      setDragOverFolderId(undefined)
      setHostMoveError(null)
      return
    }
    retainSelection(new Set(hosts.map((host) => host.id)))
  }, [active, hosts, clearHostSelection, retainSelection])

  const folderHostIdsMap = useMemo(() => indexHostIdsByFolder(byId, hosts), [byId, hosts])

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
  }, [normalizedHostQuery, hosts, folders, byId])

  const anyAssetFolderExpanded = folders.some((f) => Boolean(expandedAssetFolders[f.id]))

  const handleHostRowClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    host: HostRecord,
    row: HTMLElement | null
  ) => {
    handleRowClick(event, row, host.id, () => onSelectHost(host.id), () =>
      selectedHostId && hosts.some((item) => item.id === selectedHostId) ? selectedHostId : null
    )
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
        const ancestorIds = getAncestorFolderIds(byId, targetFolderId)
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
    setHostSubmenu(null)
    setHostContextMenu({ host, hosts: targets, x, y, showCopyAddress })
  }

  const renderHostMoveMenuItems = (targets: HostRecord[]) => {
    const targetIds = targets.map((host) => host.id)
    const renderTarget = (folderId: string | null, label: string) => {
      const allInTarget = targets.every((host) => host.folderId === folderId)
      return (
        <HostMenuItem
          key={folderId ?? '__root__'}
          disabled={allInTarget}
          title={label}
          onClick={() => {
            closeHostMenus()
            void handleMoveHostsToFolder(targetIds, folderId)
          }}
        >
          <FolderIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {allInTarget && (
            <CheckIcon size={11} className="shrink-0 text-[var(--status-ok-ink)]" />
          )}
        </HostMenuItem>
      )
    }

    return (
      <HostSubmenu
        label={translate("移动到目录")}
        icon={<FolderOpenIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />}
        open={hostSubmenu === 'move'}
        onOpen={() => setHostSubmenu('move')}
      >
        {renderTarget(null, translate("未分组（根）"))}
        {hostSubmenu === 'move' && folders.map((folder) =>
          renderTarget(
            folder.id,
            buildFolderPath(byId, folder.id, folder.name) || folder.name
          )
        )}
      </HostSubmenu>
    )
  }

  const renderHostCopyMenuItems = (host: HostRecord) => (
    <HostSubmenu
      label={translate("复制")}
      icon={<CopyIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />}
      open={hostSubmenu === 'copy'}
      onOpen={() => setHostSubmenu('copy')}
    >
      {hostContextMenu?.host.id === host.id && hostContextMenu.showCopyAddress && (
        <HostMenuItem
          onClick={() => {
            closeHostMenus()
            void handleCopyHostAddress(host)
          }}
        >
          <CopyIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="min-w-0 flex-1">{translate("复制地址信息")}</span>
        </HostMenuItem>
      )}
      <HostMenuItem
        onClick={() => {
          closeHostMenus()
          onDuplicateHost(host)
        }}
      >
        <PlusIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
        <span className="min-w-0 flex-1">{translate("复制为新资产")}</span>
      </HostMenuItem>
      <HostMenuItem
        onClick={() => {
          closeHostMenus()
          void handleCopyHostText(host, false)
        }}
      >
        <CopyIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
        <span className="min-w-0 flex-1">{translate("复制到剪贴板")}</span>
      </HostMenuItem>
      <HostMenuItem
        onClick={() => {
          closeHostMenus()
          void handleCopyHostText(host, true)
        }}
      >
        <KeyIcon size={11} className="shrink-0 text-[var(--status-warn-ink)]" />
        <span className="min-w-0 flex-1">{translate("复制到剪贴板（含密码）")}</span>
      </HostMenuItem>
    </HostSubmenu>
  )

  const renderHostMenuItems = (host: HostRecord) => (
    <>
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onConnectHost(host)
        }}
      >
        <TerminalPromptIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("打开终端")}</span>
      </HostMenuItem>
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          void onCreateHostSession([host])
        }}
      >
        <ComposeIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("创建会话")}</span>
      </HostMenuItem>
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onViewHostMetrics([host])
        }}
      >
        <EyeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("查看性能卡片")}</span>
      </HostMenuItem>
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onViewHostAudit(host)
        }}
      >
        <AuditShieldIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("查看操作审计")}</span>
      </HostMenuItem>
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          void handleTestHostDefault(host)
        }}
      >
        <MetricsPulseIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("测试连接")}</span>
      </HostMenuItem>
      {renderHostCopyMenuItems(host)}
      <div role="separator" className="my-1 border-t border-[var(--border-hairline)]" />
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          onOpenEditHost(host)
        }}
      >
        <EditPencilIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
        <span>{translate("编辑")}</span>
      </HostMenuItem>
      {renderHostMoveMenuItems([host])}
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          void onToggleHostPin(host.id)
        }}
      >
        {host.isPinned ? (
          <PinOffIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        ) : (
          <PinIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
        )}
        <span>{host.isPinned ? translate("取消置顶") : translate("置顶")}</span>
      </HostMenuItem>
      <div role="separator" className="my-1 border-t border-[var(--border-hairline)]" />
      <HostMenuItem
        onMouseEnter={() => setHostSubmenu(null)}
        onClick={() => {
          closeHostMenus()
          setConfirmDeleteHosts([host])
        }}
        danger
      >
        <TrashIcon size={12} className="shrink-0" />
        <span>{translate("删除")}</span>
      </HostMenuItem>
    </>
  )

  const renderMultiHostMenuItems = (targets: HostRecord[]) => {
    const allPinned = targets.every((host) => host.isPinned)
    return (
      <>
        <div className="px-2.5 py-1.5 ui-count text-[var(--ink-secondary)]">{(translate("已选择") + " ")}{targets.length}{(" " + translate("台主机"))}</div>
        <HostMenuItem
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            void onCreateHostSession(targets)
          }}
        >
          <ComposeIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("创建会话")}</span>
        </HostMenuItem>
        <HostMenuItem
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            onViewHostMetrics(targets)
          }}
        >
          <EyeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("查看性能卡片")}</span>
        </HostMenuItem>
        <HostMenuItem
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            void Promise.all(targets.map((host) => handleTestHostDefault(host)))
          }}
        >
          <MetricsPulseIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("测试所选连接")}</span>
        </HostMenuItem>
        <HostMenuItem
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
        >
          {allPinned ? (
            <PinOffIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          ) : (
            <PinIcon size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          )}
          <span>{allPinned ? translate("取消置顶所选主机") : translate("置顶所选主机")}</span>
        </HostMenuItem>
        {renderHostMoveMenuItems(targets)}
        <div role="separator" className="my-1 border-t border-[var(--border-hairline)]" />
        <HostMenuItem
          onMouseEnter={() => setHostSubmenu(null)}
          onClick={() => {
            closeHostMenus()
            setConfirmDeleteHosts(targets)
          }}
          danger
        >
          <TrashIcon size={12} className="shrink-0" />
          <span>{(translate("永久删除") + " ")}{targets.length}{(" " + translate("台主机"))}</span>
        </HostMenuItem>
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
      const ancestors = getAncestorFolderIds(byId, targetParent)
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
          className={`group relative flex min-h-10 cursor-pointer select-none items-center gap-2 rounded-xl px-2 py-1 ui-item-title ${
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
                  title={translate("{count} 个活跃 Agent 会话", { count: activeAgentCount })}
                  aria-label={translate("{count} 个活跃 Agent 会话", { count: activeAgentCount })}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 ui-count ${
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
                  className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono ui-status-label tabular-nums ${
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
                className="truncate whitespace-nowrap ui-metadata text-[var(--ink-secondary)]"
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
            className="group/address hidden w-[208px] shrink-0 items-center justify-end gap-1 whitespace-nowrap rounded-md px-1.5 py-1 font-mono ui-metadata text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] @[640px]:flex"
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
            <Button
              compact
              variant="outline"
              onClick={() => onConnectHost(host)}
              title={translate("打开远程 Shell")}
            >
              <TerminalPromptIcon size={11} />
              <span>{translate("终端")}</span>
            </Button>
            <IconButton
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
              className={isMenuOpen ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]' : undefined}
            >
              <MoreHorizontalIcon size={13} />
            </IconButton>

          </div>
        </div>
      </Collapse>
    )
  }

  const renderAssetTree = (parentId: string | null, depth = 0): React.ReactNode => {
    const isRoot = depth === 0
    const children = byParent.get(parentId) ?? []
    const childFolders = searchFilter
      ? children.filter((f) => searchFilter.matchedFolders.has(f.id))
      : children
    const directHosts = hosts
      .filter((h) => {
        if (h.folderId !== parentId) return false
        if (searchFilter && !searchFilter.matchedHosts.has(h.id)) return false
        return true
      })
      .sort(compareHostAliases)

    if (parentId !== null && childFolders.length === 0 && directHosts.length === 0) {
      return (
        <div className="flex h-9 items-center px-2 ui-help-text text-[var(--ink-secondary)]">{translate("空目录")}</div>
      )
    }

    return (
      <>
        {childFolders.map((folder) => {
          const folderHosts = folderHostIdsMap.get(folder.id) ?? []
          const subFolderCount = byParent.get(folder.id)?.length ?? 0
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
                } ${isDragOver ? '' : 'hover:bg-[var(--bg-hover)]'}`}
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
                      isFolderRoot ? 'ui-section-title' : 'ui-item-title'
                    }`}
                  >
                    {folder.name}
                  </span>
                  {isFolderRoot ? (
                    <span className="ml-0.5 inline-flex shrink-0 items-center gap-1.5">
                      <span className="inline-flex min-h-5 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono ui-count text-[var(--ink-secondary)]">
                        {translate("{count} 台", { count: folderHosts.length })}
                      </span>
                      {subFolderCount > 0 && (
                        <span className="inline-flex min-h-5 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono ui-count text-[var(--ink-secondary)]">
                          {translate("{count} 个目录", { count: subFolderCount })}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="ml-0.5 shrink-0 whitespace-nowrap font-mono ui-count text-[var(--ink-secondary)]">
                      {translate("{count} 台", { count: folderHosts.length })}
                      {subFolderCount > 0 && <> · {translate("{count} 个目录", { count: subFolderCount })}</>}
                    </span>
                  )}
                </button>

                <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 opacity-0 shadow-sm transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                  <IconButton
                    onClick={() => {
                      setCreatingFolderParent(folder.id)
                      setNewFolderName('')
                      setFolderNameInvalid(false)
                      setFolderNameError(null)
                    }}
                    aria-label={translate("在 {0} 下新建子目录", { 0: folder.name })}
                    title={translate("新目录")}
                  >
                    <PlusIcon size={12} />
                  </IconButton>
                  <IconButton
                    onClick={() => setConfirmDeleteFolder(folder)}
                    aria-label={translate("删除目录 {0}", { 0: folder.name })}
                    title={translate("删除")}
                  >
                    <TrashIcon size={12} />
                  </IconButton>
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
                <span className="min-w-0 truncate whitespace-nowrap ui-section-title text-[var(--ink-primary)]">
                  {translate("未分组")}
                </span>
                <span className="ml-0.5 inline-flex h-5 shrink-0 items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono ui-count text-[var(--ink-secondary)]">
                  {translate("{count} 台", { count: directHosts.length })}
                </span>
              </div>
              <span
                className={`hidden min-w-0 max-w-[42%] truncate text-right ui-help-text font-normal transition-opacity @[480px]:inline-block ${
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

  if (!active) return null

  return (
    <>
      <SecondaryViewHeader
        title={translate("主机资产")}
        hostCount={hosts.length}
        integratedTitleBar={integratedTitleBar}
        sidebarCollapsed={sidebarCollapsed}
        onExpandSidebar={onExpandSidebar}
      >
        <Button
          compact
          variant="outline"
          aria-label={translate("导入资产")}
          title={translate("从加密文件导入主机资产")}
          onClick={() => setHostAssetsImportOpen(true)}
        >
          <ArchiveRestoreIcon size={12} />
          <span className="hidden @[720px]:inline">{translate("导入资产")}</span>
        </Button>
        <Button
          compact
          variant="outline"
          aria-label={translate("导出主机资产")}
          title={translate("导出加密主机资产")}
          onClick={() => setHostAssetsExportOpen(true)}
        >
          <Download size={12} />
          <span className="hidden @[620px]:inline">{translate("导出")}</span>
        </Button>
        <Button
          compact
          variant="outline"
          aria-label={translate("新目录")}
          title={translate("新目录")}
          onClick={() => {
            setCreatingFolderParent(null)
            setNewFolderName('')
            setFolderNameInvalid(false)
            setFolderNameError(null)
          }}
        >
          <FolderIcon size={12} />
          <span className="hidden @[530px]:inline">{translate("新目录")}</span>
        </Button>
        <Button
          compact
          variant="primary"
          onClick={onOpenCreateHost}
          aria-label={translate("新主机")}
        >
          <PlusIcon size={12} />
          <span className="hidden @[360px]:inline">{translate("新主机")}</span>
        </Button>
        {drawerCollapsed && (
          <DrawerExpandButton
            onClick={onExpandDrawer}
            hasUnseenDrawerTab={hasUnseenDrawerTab}
            hasActiveLocalShell={hasActiveLocalShell}
            hasActiveBackgroundTasks={hasActiveBackgroundTasks}
          />
        )}
      </SecondaryViewHeader>

      {loadState === 'ready' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-panel)] px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative min-w-0">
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
                  className="h-8 w-60 max-w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-3 ui-field-value text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft-bg)]"
                />
              </div>

              {folders.length > 0 && !searchFilter && (
                <Button
                  compact
                  variant="ghost"
                  onClick={handleToggleAllAssetFolders}
                >
                  {anyAssetFolderExpanded ? translate("全部折叠") : translate("全部展开")}
                </Button>
              )}
            </div>
          </div>

          {hostMoveError && (
            <div
              role="alert"
              className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-2 ui-feedback"
              style={{
                backgroundColor: 'var(--status-err-bg)',
                color: 'var(--status-err-ink)'
              }}
            >
              <span className="min-w-0 break-words">{hostMoveError}</span>
              <IconButton
                onClick={() => setHostMoveError(null)}
                aria-label={translate("关闭移动主机错误提示")}
              >
                <CloseIcon size={11} />
              </IconButton>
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
                          ? translate("{0} / 目录名", { 0: buildFolderPath(byId, creatingFolderParent, '') })
                          : translate("目录名")
                      }
                      className={`h-8 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-2.5 pr-6 ui-field-value text-[var(--ink-primary)] transition-colors ${
                        folderNameInvalid ? 'field-invalid' : ''
                      } ${folderNameShaking ? 'field-shake' : ''}`}
                    />
                    <span
                      className="pointer-events-none absolute right-2 ui-feedback text-[var(--status-err-dot)]"
                      aria-hidden="true"
                    >
                      *
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      compact
                      variant="ghost"
                      onClick={() => {
                        setFolderNameInvalid(false)
                        setFolderNameError(null)
                        setCreatingFolderParent(undefined)
                      }}
                    >
                      {translate("取消")}
                    </Button>
                    <Button
                      compact
                      variant="primary"
                      type="submit"
                    >
                      {translate("创建")}
                    </Button>
                  </div>
                  {folderNameError && (
                    <div
                      role="alert"
                      className="w-full pl-5 ui-feedback text-[var(--status-err-ink)]"
                    >
                      {folderNameError}
                    </div>
                  )}
                </form>
              )}

              {!hasAnyAssetMatch ? (
                <div className="rounded-xl border border-[var(--border-hairline)] p-8 text-center ui-help-text text-[var(--ink-secondary)]">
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

      {hostContextMenu &&
        hostContextMenuZIndex !== null &&
        createPortal(
          <HostMenuPanel
            anchor={hostContextMenu}
            zIndex={hostContextMenuZIndex}
            label={
              hostContextMenu.hosts.length > 1
                ? translate("已选择 {0} 台主机的操作", { 0: hostContextMenu.hosts.length })
                : translate("{0} 操作", { 0: hostContextMenu.host.alias })
            }
          >
            {hostContextMenu.hosts.length > 1
              ? renderMultiHostMenuItems(hostContextMenu.hosts)
              : renderHostMenuItems(hostContextMenu.host)}
          </HostMenuPanel>,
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
    </>
  )
}
