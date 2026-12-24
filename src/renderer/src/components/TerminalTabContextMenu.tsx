import { translate } from '@shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon, CopyIcon } from './Icons'

export type TerminalTabTarget = {
  kind: 'interactive' | 'readonly'
  id: string
}

export interface TerminalTabContextMenuState {
  target: TerminalTabTarget
  x: number
  y: number
  anchor: HTMLElement
}

interface TerminalTabContextMenuProps {
  state: TerminalTabContextMenuState | null
  canDuplicateTab: boolean
  canCloseTabsToRight: boolean
  canCloseOtherTabs: boolean
  onClose: () => void
  onCloseTab: (target: TerminalTabTarget, anchor: HTMLElement) => void
  onDuplicateTab: (target: TerminalTabTarget) => void
  onCloseTabsToRight: (
    target: TerminalTabTarget,
    anchor: HTMLElement
  ) => void
  onCloseOtherTabs: (
    target: TerminalTabTarget,
    anchor: HTMLElement
  ) => void
}

const MENU_WIDTH = 196
const MENU_HEIGHT = 148
const VIEWPORT_MARGIN = 8

export function TerminalTabContextMenu({
  state,
  canDuplicateTab,
  canCloseTabsToRight,
  canCloseOtherTabs,
  onClose,
  onCloseTab,
  onDuplicateTab,
  onCloseTabsToRight,
  onCloseOtherTabs
}: TerminalTabContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(
    null
  )
  const overlayZIndex = useOverlayZIndex(state !== null)

  useLayoutEffect(() => {
    if (!state) {
      setPosition(null)
      return
    }
    setPosition({
      left: Math.min(
        Math.max(VIEWPORT_MARGIN, state.x),
        window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN
      ),
      top: Math.min(
        Math.max(VIEWPORT_MARGIN, state.y),
        window.innerHeight - MENU_HEIGHT - VIEWPORT_MARGIN
      )
    })
  }, [state])

  useDismissable({
    open: state !== null,
    onDismiss: onClose,
    ignoreRefs: [menuRef]
  })

  useEffect(() => {
    if (!state) return
    const closeOnViewportChange = () => onClose()
    window.addEventListener('resize', closeOnViewportChange)
    window.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      window.removeEventListener('resize', closeOnViewportChange)
      window.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [state, onClose])

  if (!state || !position || overlayZIndex === null) return null

  const actionClass =
    'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:pointer-events-none disabled:opacity-40'
  const closeActionClass =
    'flex w-full items-center justify-between rounded-lg bg-[var(--status-err-bg)] px-2.5 py-1.5 text-left text-[var(--status-err-ink)] transition-colors hover:bg-[var(--status-err-bg-hover)]'
  const iconClass = 'shrink-0 text-[var(--ink-secondary)]'

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={translate("终端标签操作")}
      className="terminal-tab-context-menu fixed flex w-[196px] flex-col gap-0.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[13.5px] text-[var(--ink-primary)] select-none"
      style={{
        zIndex: overlayZIndex,
        left: position.left,
        top: position.top,
        boxShadow: 'var(--shadow-popover)'
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const { target, anchor } = state
          onClose()
          onCloseTab(target, anchor)
        }}
        className={closeActionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon
            size={11}
            className="shrink-0 text-[var(--status-err-dot)]"
          />
          <span>{translate("关闭")}</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!canDuplicateTab}
        title={canDuplicateTab ? undefined : translate("只读终端不支持复制标签")}
        onClick={() => {
          const target = state.target
          onClose()
          onDuplicateTab(target)
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CopyIcon size={11} className={iconClass} />
          <span>{translate("复制")}</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!canCloseTabsToRight}
        onClick={() => {
          const { target, anchor } = state
          onClose()
          onCloseTabsToRight(target, anchor)
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon size={11} className={iconClass} />
          <span>{translate("关闭右侧")}</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!canCloseOtherTabs}
        onClick={() => {
          const { target, anchor } = state
          onClose()
          onCloseOtherTabs(target, anchor)
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon size={11} className={iconClass} />
          <span>{translate("关闭其他")}</span>
        </span>
      </button>
    </div>,
    document.body
  )
}
