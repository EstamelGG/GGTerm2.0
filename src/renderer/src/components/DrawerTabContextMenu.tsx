import { translate } from '@shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DrawerTab } from '@shared/types'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon, CopyIcon } from './Icons'

export interface DrawerTabContextMenuState {
  tab: DrawerTab
  x: number
  y: number
}

interface DrawerTabContextMenuProps {
  state: DrawerTabContextMenuState | null
  tabs: DrawerTab[]
  onClose: () => void
  onCloseTab: (tabId: string) => void
  onCloseOtherTabs: (tabId: string) => void
  onCloseTabsToRight: (tabId: string) => void
  onCloseAllTabs: () => void
  onDuplicateTab: (tabId: string) => void
}

export function DrawerTabContextMenu({
  state,
  tabs,
  onClose,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onDuplicateTab
}: DrawerTabContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const overlayZIndex = useOverlayZIndex(state !== null)

  const targetIndex = state
    ? tabs.findIndex((tab) => tab.id === state.tab.id)
    : -1
  const canCloseOtherTabs = tabs.length > 1
  const canCloseTabsToRight = targetIndex >= 0 && targetIndex < tabs.length - 1
  const canDuplicateTab = state?.tab.kind === 'browser'

  useLayoutEffect(() => {
    if (!state) {
      setPos(null)
      return
    }
    const menuW = 196
    const menuH = state.tab.kind === 'browser' ? 184 : 148
    const pad = 8
    const left = Math.min(Math.max(pad, state.x), window.innerWidth - menuW - pad)
    const top = Math.min(Math.max(pad, state.y), window.innerHeight - menuH - pad)
    setPos({ left, top })
  }, [state])

  useDismissable({
    open: state !== null,
    onDismiss: onClose,
    ignoreRefs: [menuRef]
  })

  useEffect(() => {
    if (!state) return
    const tabId = state.tab.id

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
      const key = event.key.toLowerCase()
      if (key === 'w') {
        event.preventDefault()
        onClose()
        onCloseTab(tabId)
      } else if (key === 'o' && canCloseOtherTabs) {
        event.preventDefault()
        onClose()
        onCloseOtherTabs(tabId)
      }
    }

    const onScrollOrResize = () => onClose()

    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [state, canCloseOtherTabs, onClose, onCloseTab, onCloseOtherTabs])

  if (!state || !pos || overlayZIndex === null) return null

  const tabId = state.tab.id
  const actionClass =
    'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:pointer-events-none disabled:opacity-40'

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={translate("{0} 标签页操作", { 0: state.tab.title })}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        zIndex: overlayZIndex,
        left: pos.left,
        top: pos.top,
        boxShadow: 'var(--shadow-popover)'
      }}
      className="fixed flex w-[196px] flex-col gap-0.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[13.5px] text-[var(--ink-primary)] select-none"
    >
      {canDuplicateTab && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            onDuplicateTab(tabId)
          }}
          className={actionClass}
        >
          <span className="inline-flex items-center gap-2.5">
            <CopyIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>{translate("复制标签页")}</span>
          </span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose()
          onCloseTab(tabId)
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("关闭")}</span>
        </span>
        <span className="font-mono text-[12px] text-[var(--ink-secondary)]">W</span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!canCloseOtherTabs}
        onClick={() => {
          onClose()
          onCloseOtherTabs(tabId)
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("关闭其他标签页")}</span>
        </span>
        <span className="font-mono text-[12px] text-[var(--ink-secondary)]">O</span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!canCloseTabsToRight}
        onClick={() => {
          onClose()
          onCloseTabsToRight(tabId)
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("关闭右侧标签页")}</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose()
          onCloseAllTabs()
        }}
        className={actionClass}
      >
        <span className="inline-flex items-center gap-2.5">
          <CloseIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
          <span>{translate("关闭所有标签页")}</span>
        </span>
      </button>
    </div>,
    document.body
  )
}
