import { translate } from '@shared/i18n'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { LockKeyhole } from 'lucide-react'
import type {
  DrawerTab,
  HostFolder,
  HostRecord,
  InteractiveShellSessionSummary
} from '@shared/types'
import { getBridge } from '../state/bridge'
import {
  getShellPaneSnapshot,
  getShellSessionsVersion,
  subscribeShellSessions
} from '../state/shell-sessions'
import {
  bindInteractiveTerminalHost,
  closeInteractiveTerminalSessions,
  closeReadonlyTerminalSessions,
  createInteractiveTerminalSession,
  duplicateInteractiveTerminalSession,
  getTerminalWorkspaceSnapshot,
  selectTerminalSession,
  subscribeTerminalWorkspace,
  type InteractiveTerminalSession
} from '../state/terminal-workspace'
import { ConfirmDialog } from './ConfirmDialog'
import { Button, IconButton } from './Button'
import { handleTabKey } from './TabContextMenu'
import {
  CloseIcon,
  HostNodeIcon,
  PlusIcon,
  TerminalPromptIcon
} from './Icons'
import { AnchoredConfirmBubble } from './AnchoredConfirmBubble'
import { ReadOnlyTerminal } from './ReadOnlyTerminal'
import {
  TerminalTabContextMenu,
  type TerminalTabContextMenuState,
  type TerminalTabTarget
} from './TerminalTabContextMenu'
import { isReducedMotion } from '../utils/motion'
import { formatHostAlias } from '../utils/host-alias'

const ShellPane = lazy(() =>
  import('./ShellPane').then((module) => ({ default: module.ShellPane }))
)
const handledRequests = new Set<string>()

interface TerminalPanelProps {
  workspaceKey: string
  tab: DrawerTab
  isOpen: boolean
  hosts: HostRecord[]
  allHosts: HostRecord[]
  folders: HostFolder[]
  sessionLocalDirs: string[]
  preferredHostIds: string[]
  threadId?: string
  projectId?: string | null
  projectHostIds?: string[]
  onAddHostToProject?: (hostId: string) => Promise<void> | void
  onBeforeSideEffect?: () => Promise<unknown> | unknown
  onSelectedTitleChange?: (title: string | null) => void
}

function terminalTitle(session: InteractiveTerminalSession): string {
  return session.title || (session.mode === 'local' ? translate("本地终端") : translate("远程终端"))
}

function readonlyTerminalTitle(session: InteractiveShellSessionSummary): string {
  return session.label || session.command || translate("只读会话")
}

function interactiveStatusClass(session: InteractiveTerminalSession): string {
  const status = getShellPaneSnapshot(session.paneKey)?.status
  if (status === 'connected') return 'bg-[var(--status-ok-dot)]'
  if (status === 'connecting') return 'bg-[var(--status-warn-text)]'
  if (status === 'error') return 'bg-[var(--status-err-dot)]'
  return 'bg-[var(--term-muted)]'
}

export function TerminalPanel({
  workspaceKey,
  tab,
  isOpen,
  hosts,
  allHosts,
  folders,
  sessionLocalDirs,
  preferredHostIds,
  threadId,
  projectId = null,
  projectHostIds = [],
  onAddHostToProject,
  onBeforeSideEffect,
  onSelectedTitleChange
}: TerminalPanelProps) {
  const workspace = useSyncExternalStore(
    subscribeTerminalWorkspace,
    () => getTerminalWorkspaceSnapshot(workspaceKey)
  )
  useSyncExternalStore(
    subscribeShellSessions,
    getShellSessionsVersion,
    getShellSessionsVersion
  )
  const [readonlySessions, setReadonlySessions] = useState<
    InteractiveShellSessionSummary[]
  >([])
  const [pendingInteractiveClose, setPendingInteractiveClose] = useState<{
    sessions: InteractiveTerminalSession[]
    readonlyIds: string[]
    anchor: HTMLElement
  } | null>(null)
  const [tabContextMenu, setTabContextMenu] =
    useState<TerminalTabContextMenuState | null>(null)
  const [pendingRemoteHost, setPendingRemoteHost] = useState<HostRecord | null>(null)
  const pendingRemoteGrantRef = useRef<((allowed: boolean) => void) | null>(null)
  const knownSessionsRef = useRef<{
    workspaceKey: string
    ids: Set<string>
  } | null>(null)
  const [enteringSessionIds, setEnteringSessionIds] = useState<Set<string>>(
    () => new Set()
  )
  const tabEnterTimersRef = useRef<Map<string, number>>(new Map())

  useLayoutEffect(() => {
    const currentIds = new Set(workspace.sessions.map((session) => session.id))
    const previous = knownSessionsRef.current
    knownSessionsRef.current = { workspaceKey, ids: currentIds }

    for (const [sessionId, timer] of tabEnterTimersRef.current) {
      if (currentIds.has(sessionId)) continue
      window.clearTimeout(timer)
      tabEnterTimersRef.current.delete(sessionId)
    }

    if (!previous || previous.workspaceKey !== workspaceKey) {
      setEnteringSessionIds((current) => (current.size > 0 ? new Set() : current))
      return
    }

    const addedIds = [...currentIds].filter((id) => !previous.ids.has(id))
    if (addedIds.length === 0 || isReducedMotion()) return

    setEnteringSessionIds((current) => {
      const next = new Set(current)
      for (const id of addedIds) next.add(id)
      return next
    })
    for (const sessionId of addedIds) {
      const existingTimer = tabEnterTimersRef.current.get(sessionId)
      if (existingTimer !== undefined) window.clearTimeout(existingTimer)
      const timer = window.setTimeout(() => {
        tabEnterTimersRef.current.delete(sessionId)
        setEnteringSessionIds((current) => {
          if (!current.has(sessionId)) return current
          const next = new Set(current)
          next.delete(sessionId)
          return next
        })
      }, 260)
      tabEnterTimersRef.current.set(sessionId, timer)
    }
  }, [workspace.sessions, workspaceKey])

  useEffect(
    () => () => {
      for (const timer of tabEnterTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      tabEnterTimersRef.current.clear()
    },
    []
  )

  const loadReadonlySessionSummary = useCallback(
    async (sessionId: string) => {
      try {
        const sessions = await getBridge().listInteractiveSessions(threadId)
        const match = sessions.find((session) => session.sessionId === sessionId)
        if (!match) return
        setReadonlySessions((current) => {
          const index = current.findIndex(
            (session) => session.sessionId === sessionId
          )
          if (index === -1) return [...current, match]
          const next = current.slice()
          next[index] = match
          return next
        })
      } catch {
        // Keep the placeholder tab when metadata cannot be loaded.
      }
    },
    [threadId]
  )

  useEffect(() => {
    if (!tab.requestId || !tab.terminalMode) return
    const requestKey = `${workspaceKey}:${tab.requestId}`
    if (handledRequests.has(requestKey)) return
    handledRequests.add(requestKey)
    if (tab.terminalMode === 'local' || tab.terminalMode === 'remote') {
      createInteractiveTerminalSession(workspaceKey, {
        mode: tab.terminalMode,
        hostId: tab.hostId,
        title: tab.title,
        requestId: tab.requestId
      })
      return
    }
    if (tab.terminalMode === 'readonly' && tab.execSessionId) {
      selectTerminalSession(workspaceKey, {
        kind: 'readonly',
        id: tab.execSessionId
      })
      void loadReadonlySessionSummary(tab.execSessionId)
    }
  }, [
    loadReadonlySessionSummary,
    tab.execSessionId,
    tab.hostId,
    tab.id,
    tab.requestId,
    tab.terminalMode,
    tab.title,
    workspaceKey
  ])

  const readonlySessionById = new Map(
    readonlySessions.map((session) => [session.sessionId, session])
  )
  const visibleReadonlySessions = workspace.readonlySessionIds.map(
    (sessionId): InteractiveShellSessionSummary =>
      readonlySessionById.get(sessionId) ?? {
        sessionId,
        kind: 'local',
        hostAlias: '',
        command: '',
        tty: true,
        running: false,
        exitCode: null,
        createdAt: 0,
        lastActivityAt: 0
      }
  )
  const selectedReadonlyId =
    workspace.selection?.kind === 'readonly' &&
    workspace.readonlySessionIds.includes(workspace.selection.id)
      ? workspace.selection.id
      : !workspace.selection && workspace.sessions.length === 0
        ? workspace.readonlySessionIds[0] ?? null
        : null
  const selectedReadonlySession = selectedReadonlyId
    ? visibleReadonlySessions.find(
        (session) => session.sessionId === selectedReadonlyId
      ) ?? null
    : null
  const selectedInteractive = selectedReadonlyId
    ? null
    :
    workspace.selection?.kind === 'interactive'
      ? workspace.sessions.find((session) => session.id === workspace.selection?.id) ??
        workspace.sessions[0] ??
        null
      : workspace.sessions[0] ?? null
  const selectedShellTitle = selectedReadonlySession
    ? readonlyTerminalTitle(selectedReadonlySession)
    : selectedInteractive
      ? terminalTitle(selectedInteractive)
      : null
  const notifiedShellTitleRef = useRef<{
    workspaceKey: string
    title: string | null
  } | null>(null)

  useEffect(() => {
    const notified = notifiedShellTitleRef.current
    if (
      notified?.workspaceKey === workspaceKey &&
      notified.title === selectedShellTitle
    ) {
      return
    }
    notifiedShellTitleRef.current = { workspaceKey, title: selectedShellTitle }
    onSelectedTitleChange?.(selectedShellTitle)
  }, [onSelectedTitleChange, selectedShellTitle, workspaceKey])

  const totalSessions = workspace.sessions.length + visibleReadonlySessions.length
  const orderedTabTargets: TerminalTabTarget[] = [
    ...workspace.sessions.map((session) => ({
      kind: 'interactive' as const,
      id: session.id
    })),
    ...visibleReadonlySessions.map((session) => ({
      kind: 'readonly' as const,
      id: session.sessionId
    }))
  ]
  const contextTargetIndex = tabContextMenu
    ? orderedTabTargets.findIndex(
        (target) =>
          target.kind === tabContextMenu.target.kind &&
          target.id === tabContextMenu.target.id
      )
    : -1

  const requestCloseTabs = (
    targets: TerminalTabTarget[],
    anchor: HTMLElement
  ) => {
    if (targets.length === 0) return
    const interactiveIds = new Set(
      targets
        .filter((target) => target.kind === 'interactive')
        .map((target) => target.id)
    )
    const sessions = workspace.sessions.filter((session) =>
      interactiveIds.has(session.id)
    )
    const readonlyIds = [
      ...new Set(
        targets
          .filter((target) => target.kind === 'readonly')
          .map((target) => target.id)
      )
    ]

    if (sessions.length === 0) {
      closeReadonlyTerminalSessions(workspaceKey, readonlyIds)
      return
    }

    setPendingInteractiveClose((current) => {
      const sameTargets =
        current?.anchor === anchor &&
        current.sessions.length === sessions.length &&
        current.sessions.every(
          (session, index) => session.id === sessions[index]?.id
        ) &&
        current.readonlyIds.length === readonlyIds.length &&
        current.readonlyIds.every((id, index) => id === readonlyIds[index])
      return sameTargets
        ? null
        : { sessions, readonlyIds, anchor }
    })
  }

  const requestDuplicateTab = (target: TerminalTabTarget) => {
    if (target.kind !== 'interactive') return
    duplicateInteractiveTerminalSession(workspaceKey, target.id)
  }

  const requestRemoteHostAccess = useCallback(
    (hostId: string): Promise<boolean> => {
      if (
        !projectId ||
        projectHostIds.includes(hostId) ||
        !onAddHostToProject
      ) {
        return Promise.resolve(true)
      }
      const host = allHosts.find((item) => item.id === hostId)
      if (!host) return Promise.resolve(true)
      pendingRemoteGrantRef.current?.(false)
      return new Promise<boolean>((resolve) => {
        pendingRemoteGrantRef.current = resolve
        setPendingRemoteHost(host)
      })
    },
    [allHosts, onAddHostToProject, projectHostIds, projectId]
  )

  const settleRemoteHostAccess = (allowed: boolean) => {
    const resolve = pendingRemoteGrantRef.current
    pendingRemoteGrantRef.current = null
    resolve?.(allowed)
  }

  const confirmRemoteHostAccess = async () => {
    const host = pendingRemoteHost
    if (!host) return
    setPendingRemoteHost(null)
    try {
      await onAddHostToProject?.(host.id)
      settleRemoteHostAccess(true)
    } catch {
      settleRemoteHostAccess(false)
    }
  }

  const pendingCloseTotal = pendingInteractiveClose
    ? pendingInteractiveClose.sessions.length +
      pendingInteractiveClose.readonlyIds.length
    : 0
  const pendingCloseHasLocal =
    pendingInteractiveClose?.sessions.some((session) => session.mode === 'local') ??
    false
  const pendingCloseHasRemote =
    pendingInteractiveClose?.sessions.some((session) => session.mode === 'remote') ??
    false
  const pendingCloseTitle = pendingInteractiveClose
    ? pendingCloseTotal > 1
      ? translate("关闭 {0} 个终端标签？", { 0: pendingCloseTotal })
      : pendingCloseHasLocal
        ? translate("关闭本地终端？")
        : translate("关闭远程终端？")
    : ''
  const pendingCloseDescription = pendingInteractiveClose
    ? pendingCloseHasLocal && pendingCloseHasRemote
      ? translate("关闭后将断开远程终端连接并终止本地终端会话，其中未完成的命令可能会被中断。")
      : pendingCloseHasLocal
        ? translate("关闭后将终止正在运行的本地终端会话，其中未完成的命令可能会被中断。")
        : translate("关闭后将断开远程终端连接，其中未完成的命令可能会被中断。")
    : ''

  useEffect(() => {
    if (tabContextMenu && contextTargetIndex < 0) {
      setTabContextMenu(null)
    }
  }, [contextTargetIndex, tabContextMenu])

  const renderCreateButtons = (prominent = false) => (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-1" data-density="dense">
      {(['local', 'remote'] as const).map(mode => (
        <Button
          key={mode}
          compact
          variant={prominent && mode === 'local' ? 'primary' : 'subtle'}
          onClick={() => createInteractiveTerminalSession(workspaceKey, { mode })}
        >
          <PlusIcon size={10} />
          {mode === 'local' ? translate("本地") : translate("远程")}
        </Button>
      ))}
    </div>
  )

  const renderTab = (
    target: TerminalTabTarget,
    title: string,
    description: string,
    statusClass: string,
    Icon: typeof TerminalPromptIcon | typeof LockKeyhole
  ) => {
    const readonly = target.kind === 'readonly'
    const selected = readonly
      ? target.id === selectedReadonlyId
      : !selectedReadonlyId && selectedInteractive?.id === target.id
    const select = () => selectTerminalSession(workspaceKey, target)
    const openMenu = (anchor: HTMLElement, x: number, y: number) =>
      setTabContextMenu({ target, anchor, x, y })

    return (
      <div
        key={target.kind + ':' + target.id}
        className={`inline-flex shrink-0 items-center rounded-lg border transition-colors ${
          readonly ? 'max-w-[230px]' : 'max-w-[190px]'
        } ${!readonly && enteringSessionIds.has(target.id) ? 'terminal-tab-enter' : ''} ${
          selected
            ? 'border-[var(--accent)]/50 bg-[var(--accent-soft-bg)] text-[var(--ink-primary)]'
            : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
        }`}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          openMenu(event.currentTarget, event.clientX, event.clientY)
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          aria-haspopup="menu"
          title={description}
          data-density="compact"
          className="ui-tab-label flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg pl-2 text-left focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          onClick={select}
          onKeyDown={(event) => handleTabKey(event, select, (x, y) => openMenu(event.currentTarget, x, y))}
        >
          <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusClass}`} />
          <Icon size={10} className="shrink-0" />
          <span className="truncate">{title}</span>
        </button>
        <IconButton
          onClick={(event) => requestCloseTabs([target], event.currentTarget)}
          aria-label={readonly ? translate("关闭只读标签页 {0}", { 0: title }) : translate("关闭 {0}", { 0: title })}
          title={readonly ? translate("关闭只读标签页") : translate("关闭终端")}
        >
          <CloseIcon size={9} />
        </IconButton>
      </div>
    )
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {totalSessions > 0 && (
        <div className="flex shrink-0 flex-col items-stretch @[380px]:flex-row @[380px]:items-center gap-1.5 border-b border-[var(--border-panel)] px-2 py-1.5">
          <div
            role="tablist"
            aria-label={translate("终端")}
            className="terminal-tab-strip flex min-h-9 min-w-0 items-start gap-1 overflow-x-auto overflow-y-hidden @[380px]:flex-1"
          >
            {workspace.sessions.map(session => renderTab(
              { kind: 'interactive', id: session.id },
              terminalTitle(session),
              `${terminalTitle(session)} · ${session.mode === 'local' ? translate("本地终端") : translate("远程终端")}`,
              interactiveStatusClass(session),
              session.mode === 'remote' ? HostNodeIcon : TerminalPromptIcon
            ))}
            {visibleReadonlySessions.map(session => renderTab(
              { kind: 'readonly', id: session.sessionId },
              readonlyTerminalTitle(session),
              translate("只读 · {0} · {1}", { 0: formatHostAlias(session.hostAlias), 1: session.command }),
              session.running
                ? 'bg-[var(--status-ok-dot)]'
                : session.exitCode != null && session.exitCode !== 0
                  ? 'bg-[var(--status-err-dot)]'
                  : 'bg-[var(--term-muted)]',
              LockKeyhole
            ))}
          </div>
          {renderCreateButtons()}
        </div>
      )}

      {selectedReadonlyId ? (
        <div className="min-h-0 flex-1">
          <ReadOnlyTerminal
            sessionId={selectedReadonlyId}
            key={selectedReadonlyId}
          />
        </div>
      ) : selectedInteractive ? (
        <div className="min-h-0 flex-1">
          <Suspense
            fallback={<div className="h-full bg-[var(--term-bg)]" />}
          >
            <ShellPane
              key={selectedInteractive.paneKey}
              paneKey={selectedInteractive.paneKey}
              mode={selectedInteractive.mode}
              isActive={isOpen}
              hosts={hosts}
              allHosts={allHosts}
              folders={folders}
              localDirs={sessionLocalDirs}
              preferredHostIds={preferredHostIds}
              activeHostId={selectedInteractive.hostId ?? null}
              onBeforeUserInput={onBeforeSideEffect}
              onBeforeRemoteConnect={requestRemoteHostAccess}
              onSelectHost={(hostId) => {
                const host = allHosts.find((item) => item.id === hostId)
                bindInteractiveTerminalHost(
                  workspaceKey,
                  selectedInteractive.id,
                  hostId,
                  host?.alias ?? translate("远程终端")
                )
              }}
            />
          </Suspense>
        </div>
      ) : (
        <div key="empty" className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10 text-center">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
            <TerminalPromptIcon size={18} />
          </span>
          <p className="mt-3 ui-card-title text-[var(--ink-primary)]">{translate("还没有终端会话")}</p>
          <p className="mt-1 max-w-[280px] ui-help-text text-[var(--ink-secondary)]">{translate("新建本地或远程终端；关闭终端页后会话会清空，历史记录可在主机的“更多”菜单中查看操作审计。")}</p>
          <div className="mt-3">{renderCreateButtons(true)}</div>
        </div>
      )}

      <TerminalTabContextMenu
        state={tabContextMenu}
        canDuplicateTab={tabContextMenu?.target.kind === 'interactive'}
        canCloseTabsToRight={
          contextTargetIndex >= 0 &&
          contextTargetIndex < orderedTabTargets.length - 1
        }
        canCloseOtherTabs={
          contextTargetIndex >= 0 && orderedTabTargets.length > 1
        }
        onClose={() => setTabContextMenu(null)}
        onCloseTab={(target, anchor) => requestCloseTabs([target], anchor)}
        onDuplicateTab={requestDuplicateTab}
        onCloseTabsToRight={(_target, anchor) =>
          requestCloseTabs(
            orderedTabTargets.slice(contextTargetIndex + 1),
            anchor
          )
        }
        onCloseOtherTabs={(_target, anchor) =>
          requestCloseTabs(
            orderedTabTargets.filter(
              (_item, index) => index !== contextTargetIndex
            ),
            anchor
          )
        }
      />
      <AnchoredConfirmBubble
        anchor={pendingInteractiveClose?.anchor ?? null}
        title={pendingCloseTitle}
        description={pendingCloseDescription}
        confirmLabel={
          pendingCloseTotal > 1 ? translate("关闭 {0} 个", { 0: pendingCloseTotal }) : translate("关闭终端")
        }
        onCancel={() => setPendingInteractiveClose(null)}
        onConfirm={() => {
          if (!pendingInteractiveClose) return
          const pending = pendingInteractiveClose
          setPendingInteractiveClose(null)
          closeInteractiveTerminalSessions(
            workspaceKey,
            pending.sessions.map((session) => session.id)
          )
          closeReadonlyTerminalSessions(workspaceKey, pending.readonlyIds)
        }}
      />
      <ConfirmDialog
        open={pendingRemoteHost !== null}
        title={translate("连接 {0}？", { 0: pendingRemoteHost?.alias ?? translate("远程主机") })}
        description={translate("这会将主机添加到项目资源，允许agent操作")}
        confirmLabel={translate("添加并连接")}
        onCancel={() => {
          setPendingRemoteHost(null)
          settleRemoteHostAccess(false)
        }}
        onConfirm={() => void confirmRemoteHostAccess()}
      />
    </div>
  )
}
