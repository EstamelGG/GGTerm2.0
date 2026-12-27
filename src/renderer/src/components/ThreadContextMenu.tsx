import { translate } from '@shared/i18n'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectRecord, ThreadRecord } from '@shared/types'
import { useContextMenu } from '../hooks/useContextMenu'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BranchForkIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  EditPencilIcon,
  EyeIcon,
  FolderIcon,
  FolderMoveIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon
} from './Icons'

export interface ThreadContextMenuState {
  thread: ThreadRecord
  threads?: ThreadRecord[]
  x: number
  y: number
}

interface ThreadContextMenuProps {
  state: ThreadContextMenuState | null
  projects: ProjectRecord[]
  onClose: () => void
  onRename: (thread: ThreadRecord) => void
  onSetPinned: (threads: ThreadRecord[], pinned: boolean) => void
  onSetUnread: (threads: ThreadRecord[], unread: boolean) => void
  onMoveToProject: (threads: ThreadRecord[], projectId: string | null) => void
  onFork: (thread: ThreadRecord) => void
  onExportThread: (thread: ThreadRecord) => void
  onCopyTitle: (thread: ThreadRecord) => void
  onCopyTranscript: (thread: ThreadRecord) => void
  onSetArchived: (threads: ThreadRecord[], archived: boolean) => void
  onDelete: (threads: ThreadRecord[]) => void
}

export function ThreadContextMenu({
  state,
  projects,
  onClose,
  onRename,
  onSetPinned,
  onSetUnread,
  onMoveToProject,
  onFork,
  onExportThread,
  onCopyTitle,
  onCopyTranscript,
  onSetArchived,
  onDelete
}: ThreadContextMenuProps) {
  const [submenu, setSubmenu] = useState<'move' | 'copy' | null>(null)
  const menu = useContextMenu(state, submenu, () => setSubmenu(null))
  const overlayZIndex = useOverlayZIndex(state !== null)

  useLayoutEffect(() => { setSubmenu(null) }, [state])

  useDismissable({
    open: state !== null,
    onDismiss: onClose,
    ignoreRefs: [menu.ref],
    restoreFocus: true
  })

  useEffect(() => {
    if (!state) return
    const targets = state.threads?.length ? state.threads : [state.thread]
    const primary = state.thread
    const allPinned = targets.every((thread) => Boolean(thread.isPinned))
    const allUnread = targets.every((thread) => Boolean(thread.isUnread))
    const allArchived = targets.every((thread) => Boolean(thread.isArchived))

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.key === 'Escape') return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'r' && targets.length === 1) {
        e.preventDefault()
        onClose()
        onRename(primary)
      } else if (key === 'p') {
        e.preventDefault()
        onClose()
        onSetPinned(targets, !allPinned)
      } else if (key === 'u') {
        e.preventDefault()
        onClose()
        onSetUnread(targets, !allUnread)
      } else if (key === 'a') {
        e.preventDefault()
        onClose()
        onSetArchived(targets, !allArchived)
      }
    }
    const onScrollOrResize = () => onClose()

    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [state, onClose, onRename, onSetPinned, onSetUnread, onSetArchived])

  if (!state || overlayZIndex === null) return null

  const { thread } = state
  const targets = state.threads?.length ? state.threads : [thread]
  const isMulti = targets.length > 1
  const allArchived = targets.every((target) => Boolean(target.isArchived))
  const allPinned = targets.every((target) => Boolean(target.isPinned))
  const allUnread = targets.every((target) => Boolean(target.isUnread))
  const firstProjectId = targets[0]?.projectId ?? null
  const commonProjectId = targets.every((target) => target.projectId === firstProjectId)
    ? firstProjectId
    : undefined

  return createPortal(
    <div
      {...menu}
      onScroll={() => setSubmenu(null)}
      role="menu"
      aria-label={
        isMulti ? translate("已选择 {0} 个会话的操作", { 0: targets.length }) : translate("{0} 会话操作", { 0: thread.title })
      }
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        zIndex: overlayZIndex,
        boxShadow: 'var(--shadow-popover)'
      }}
      className="ui-context-menu w-[216px] gap-0.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 ui-menu-item text-[var(--ink-primary)] select-none"
    >
      {isMulti && (
        <div className="px-2.5 py-1.5 ui-count font-medium text-[var(--ink-secondary)]">{(translate("已选择") + " ")}{targets.length}{(" " + translate("个会话"))}</div>
      )}

      {!isMulti && (
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setSubmenu(null)}
          onClick={() => {
            onClose()
            onRename(thread)
          }}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
        >
          <span className="inline-flex items-center gap-2.5">
            <EditPencilIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>{translate("重命名")}</span>
          </span>
          <span className="ui-shortcut font-mono text-[var(--ink-secondary)]">R</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onSetPinned(targets, !allPinned)
        }}
        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex items-center gap-2.5">
          {allPinned ? (
            <PinOffIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          ) : (
            <PinIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          )}
          <span>
            {isMulti
              ? allPinned
                ? translate("取消置顶所选会话")
                : translate("置顶所选会话")
              : allPinned
                ? translate("取消置顶")
                : translate("置顶")}
          </span>
        </span>
        <span className="ui-shortcut font-mono text-[var(--ink-secondary)]">P</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onSetUnread(targets, !allUnread)
        }}
        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex items-center gap-2.5">
          <EyeIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{allUnread ? translate("标记为已读") : translate("标记为未读")}</span>
        </span>
        <span className="ui-shortcut font-mono text-[var(--ink-secondary)]">U</span>
      </button>

      {/* Move to Project submenu */}
      <div
        className="relative"
        onMouseEnter={() => setSubmenu('move')}
      >
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={submenu === 'move'}
          onClick={() => setSubmenu('move')}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors ${
            submenu === 'move' ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span className="inline-flex items-center gap-2.5">
            <FolderMoveIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>{translate("移至项目")}</span>
          </span>
          <ChevronRightIcon size={12} className="text-[var(--ink-secondary)]" />
        </button>

        {submenu === 'move' && (
          <div
            role="menu"
            aria-label={translate("移至项目")}
            className="ui-context-menu z-[95] w-48 gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 ui-menu-item"
            style={{ boxShadow: 'var(--shadow-popover)' }}
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={commonProjectId === null}
              onClick={() => {
                onClose()
                onMoveToProject(targets, null)
              }}
              className="flex w-full shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
            >
              <span className="break-words text-[var(--ink-secondary)]">{translate("无项目（临时对话）")}</span>
              {commonProjectId === null && (
                <CheckIcon size={12} className="shrink-0 text-[var(--ink-primary)]" />
              )}
            </button>
            {projects.length > 0 && (
              <div className="my-1 shrink-0 border-t border-[var(--border-hairline)]" />
            )}
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                aria-checked={commonProjectId === p.id}
                onClick={() => {
                  onClose()
                  onMoveToProject(targets, p.id)
                }}
                className="flex w-full shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <FolderIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="line-clamp-2 [overflow-wrap:anywhere]" title={p.name}>{p.name}</span>
                </span>
                {commonProjectId === p.id && (
                  <CheckIcon size={12} className="shrink-0 text-[var(--ink-primary)]" />
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="my-1 border-t border-[var(--border-hairline)]" />

      {!isMulti && (
        <>
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSubmenu(null)}
            onClick={() => {
              onClose()
              onFork(thread)
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <BranchForkIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>{translate("创建聊天分支")}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSubmenu(null)}
            onClick={() => {
              onClose()
              onExportThread(thread)
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <DownloadIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>{translate("导出会话（JSON）")}</span>
          </button>

          {/* Copy submenu */}
          <div
            className="relative"
            onMouseEnter={() => setSubmenu('copy')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === 'copy'}
              onClick={() => setSubmenu('copy')}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                submenu === 'copy' ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="inline-flex items-center gap-2.5">
                <CopyIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>{translate("复制")}</span>
              </span>
              <ChevronRightIcon size={12} className="text-[var(--ink-secondary)]" />
            </button>

            {submenu === 'copy' && (
              <div
                role="menu"
                aria-label={translate("复制")}
                className="ui-context-menu z-[95] w-40 gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 ui-menu-item"
                style={{ boxShadow: 'var(--shadow-popover)' }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onCopyTitle(thread)
                  }}
                  className="block w-full rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >{translate("复制标题")}</button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onClose()
                    onCopyTranscript(thread)
                  }}
                  className="block w-full rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >{translate("复制对话内容")}</button>
              </div>
            )}
          </div>

          <div className="my-1 border-t border-[var(--border-hairline)]" />
        </>
      )}

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onSetArchived(targets, !allArchived)
        }}
        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex items-center gap-2.5">
          {allArchived ? (
            <ArchiveRestoreIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          ) : (
            <ArchiveIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          )}
          <span>
            {isMulti
              ? allArchived
                ? translate("取消归档所选会话")
                : translate("归档所选会话")
              : allArchived
                ? translate("取消归档")
                : translate("归档")}
          </span>
        </span>
        <span className="ui-shortcut font-mono text-[var(--ink-secondary)]">A</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onDelete(targets)
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <TrashIcon size={14} className="shrink-0" />
        <span>{isMulti ? translate("永久删除 {0} 个会话", { 0: targets.length }) : translate("永久删除")}</span>
      </button>
    </div>,
    document.body
  )
}
