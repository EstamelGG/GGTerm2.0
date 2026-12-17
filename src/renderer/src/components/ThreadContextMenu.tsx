import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectRecord, ThreadRecord } from '@shared/types'
import { useDismissable } from '../hooks/useDismissable'
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BranchForkIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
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
  x: number
  y: number
}

interface ThreadContextMenuProps {
  state: ThreadContextMenuState | null
  projects: ProjectRecord[]
  onClose: () => void
  onRename: (thread: ThreadRecord) => void
  onTogglePin: (thread: ThreadRecord) => void
  onToggleUnread: (thread: ThreadRecord) => void
  onMoveToProject: (thread: ThreadRecord, projectId: string | null) => void
  onFork: (thread: ThreadRecord) => void
  onCopyTitle: (thread: ThreadRecord) => void
  onCopyTranscript: (thread: ThreadRecord) => void
  onToggleArchive: (thread: ThreadRecord) => void
  onDelete: (thread: ThreadRecord) => void
}

export function ThreadContextMenu({
  state,
  projects,
  onClose,
  onRename,
  onTogglePin,
  onToggleUnread,
  onMoveToProject,
  onFork,
  onCopyTitle,
  onCopyTranscript,
  onToggleArchive,
  onDelete
}: ThreadContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [submenu, setSubmenu] = useState<'move' | 'copy' | null>(null)
  const [openLeft, setOpenLeft] = useState(false)

  useLayoutEffect(() => {
    if (!state) {
      setPos(null)
      setSubmenu(null)
      return
    }
    const menuW = 216
    const menuH = 310
    const pad = 8
    const left = Math.min(Math.max(pad, state.x), window.innerWidth - menuW - pad)
    const top = Math.min(Math.max(pad, state.y), window.innerHeight - menuH - pad)
    setPos({ left, top })
    setOpenLeft(left + menuW + 190 > window.innerWidth)
    setSubmenu(null)
  }, [state])

  useDismissable({
    open: state !== null,
    onDismiss: onClose,
    ignoreRefs: [menuRef],
    restoreFocus: true
  })

  useEffect(() => {
    if (!state) return
    const { thread } = state

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'r') {
        e.preventDefault()
        onClose()
        onRename(thread)
      } else if (key === 'p') {
        e.preventDefault()
        onClose()
        onTogglePin(thread)
      } else if (key === 'u') {
        e.preventDefault()
        onClose()
        onToggleUnread(thread)
      } else if (key === 'a') {
        e.preventDefault()
        onClose()
        onToggleArchive(thread)
      }
    }
    const onScrollOrResize = () => onClose()

    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [state, onClose, onRename, onTogglePin, onToggleUnread, onToggleArchive])

  if (!state || !pos) return null

  const { thread } = state
  const isArchived = Boolean(thread.isArchived)
  const isUnread = Boolean(thread.isUnread)

  const submenuSideClass = openLeft ? 'right-full mr-1' : 'left-full ml-1'

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${thread.title} 会话操作`}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        left: pos.left,
        top: pos.top,
        boxShadow: 'var(--shadow-popover)'
      }}
      className="fixed z-[90] flex w-[216px] flex-col gap-0.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[14px] text-[var(--ink-primary)] select-none"
    >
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
          <span>重命名</span>
        </span>
        <span className="font-mono text-[12.5px] text-[var(--ink-secondary)]">R</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onTogglePin(thread)
        }}
        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex items-center gap-2.5">
          {thread.isPinned ? (
            <PinOffIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          ) : (
            <PinIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          )}
          <span>{thread.isPinned ? '取消置顶' : '置顶'}</span>
        </span>
        <span className="font-mono text-[12.5px] text-[var(--ink-secondary)]">P</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onToggleUnread(thread)
        }}
        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex items-center gap-2.5">
          <EyeIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{isUnread ? '标记为已读' : '标记为未读'}</span>
        </span>
        <span className="font-mono text-[12.5px] text-[var(--ink-secondary)]">U</span>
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
          onClick={() => setSubmenu((cur) => (cur === 'move' ? null : 'move'))}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors ${
            submenu === 'move' ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span className="inline-flex items-center gap-2.5">
            <FolderMoveIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>移至项目</span>
          </span>
          <ChevronRightIcon size={12} className="text-[var(--ink-secondary)]" />
        </button>

        {submenu === 'move' && (
          <div
            role="menu"
            className={`absolute top-0 z-[95] flex max-h-60 w-48 flex-col gap-0.5 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13.5px] ${submenuSideClass}`}
            style={{ boxShadow: 'var(--shadow-popover)' }}
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={thread.projectId === null}
              onClick={() => {
                onClose()
                onMoveToProject(thread, null)
              }}
              className="flex w-full shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
            >
              <span className="truncate text-[var(--ink-secondary)]">无项目（临时对话）</span>
              {thread.projectId === null && (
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
                aria-checked={thread.projectId === p.id}
                onClick={() => {
                  onClose()
                  onMoveToProject(thread, p.id)
                }}
                className="flex w-full shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <FolderIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="truncate">{p.name}</span>
                </span>
                {thread.projectId === p.id && (
                  <CheckIcon size={12} className="shrink-0 text-[var(--ink-primary)]" />
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="my-1 border-t border-[var(--border-hairline)]" />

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
        <span>创建聊天分支</span>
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
          onClick={() => setSubmenu((cur) => (cur === 'copy' ? null : 'copy'))}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors ${
            submenu === 'copy' ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span className="inline-flex items-center gap-2.5">
            <CopyIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>复制</span>
          </span>
          <ChevronRightIcon size={12} className="text-[var(--ink-secondary)]" />
        </button>

        {submenu === 'copy' && (
          <div
            role="menu"
            className={`absolute top-0 z-[95] flex w-40 flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13.5px] ${submenuSideClass}`}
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
            >
              复制标题
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose()
                onCopyTranscript(thread)
              }}
              className="block w-full rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
            >
              复制对话内容
            </button>
          </div>
        )}
      </div>

      <div className="my-1 border-t border-[var(--border-hairline)]" />

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onToggleArchive(thread)
        }}
        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex items-center gap-2.5">
          {isArchived ? (
            <ArchiveRestoreIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          ) : (
            <ArchiveIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
          )}
          <span>{isArchived ? '取消归档' : '归档'}</span>
        </span>
        <span className="font-mono text-[12.5px] text-[var(--ink-secondary)]">A</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => {
          onClose()
          onDelete(thread)
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <TrashIcon size={14} className="shrink-0" />
        <span>永久删除</span>
      </button>
    </div>,
    document.body
  )
}
