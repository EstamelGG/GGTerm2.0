import { useEffect, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useContextMenu } from '../hooks/useContextMenu'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon, CopyIcon } from './Icons'

interface MenuAction {
  label: string
  run: () => void
  disabled?: boolean
  title?: string
  shortcut?: 'O' | 'W'
  copy?: boolean
  danger?: boolean
}

interface TabContextMenuProps {
  position: { x: number; y: number; anchor: HTMLElement }
  label: string
  actions: MenuAction[]
  onClose: () => void
  className?: string
}

// Moving focus alone must not start a terminal or navigate a browser tab.
export function handleTabKey(
  event: KeyboardEvent<HTMLElement>,
  onSelect: () => void,
  openMenu: (x: number, y: number) => void
) {
  if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.defaultPrevented) return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    openMenu(rect.left, rect.bottom)
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (!event.repeat) onSelect()
  } else if (!event.shiftKey) {
    const list = event.currentTarget.closest('[role="tablist"]')
    if (list) {
      const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]:not([aria-disabled=true])'))
      const index = tabs.indexOf(event.currentTarget)
      let next: number
      switch (event.key) {
        case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break
        case 'ArrowRight': next = (index + 1) % tabs.length; break
        case 'Home': next = 0; break
        case 'End': next = tabs.length - 1; break
        default: return
      }
      event.preventDefault()
      event.stopPropagation()
      tabs[next]?.focus()
    }
  }
}

export function TabContextMenu({ position, label, actions, onClose, className = '' }: TabContextMenuProps) {
  const { ref: menu, onKeyDown } = useContextMenu(position)
  const zIndex = useOverlayZIndex(true)
  const isTopLayer = useDismissable({
    open: true,
    onDismiss: onClose,
    ignoreRefs: [menu],
    restoreFocus: true,
    zIndex
  })

  useEffect(() => {
    const origin = position.anchor.getBoundingClientRect()
    const dismiss = () => onClose()
    const onScroll = () => {
      // Focus can queue a scroll event before the menu opens. A stationary
      // anchor also lets the menu scroll independently of other panes.
      const bounds = position.anchor.getBoundingClientRect()
      if (origin.x !== bounds.x || origin.y !== bounds.y) onClose()
    }
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose, position])

  const run = (action: MenuAction) => {
    if (action.disabled) return
    onClose()
    action.run()
  }

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={label}
      className="ui-context-menu ui-menu-item w-max min-w-[min(196px,calc(100vw-1rem))] select-none rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[var(--ink-primary)]"
      style={{ zIndex: zIndex ?? undefined, boxShadow: 'var(--shadow-popover)' }}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}
      onKeyDown={(event) => {
        if (!isTopLayer() || event.nativeEvent.isComposing || event.defaultPrevented) return
        if (event.metaKey || event.ctrlKey || event.altKey) return
        if (event.key === 'Tab') {
          event.preventDefault()
          onClose()
          return
        }
        const action = actions.find(item => item.shortcut === event.key.toUpperCase())
        if (action && !action.disabled && !event.repeat) {
          event.preventDefault()
          event.stopPropagation()
          run(action)
          return
        }
        onKeyDown(event)
      }}
    >
      <div className={`flex flex-col gap-0.5 ${className}`}>
        {actions.map(action => {
          const Icon = action.copy ? CopyIcon : CloseIcon
          return (
            <button
              key={action.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={action.disabled}
              title={action.title}
              aria-keyshortcuts={action.shortcut}
              onClick={() => run(action)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-40 ${
                action.danger
                  ? 'bg-[var(--status-err-bg)] text-[var(--status-err-ink)] hover:bg-[var(--status-err-bg-hover)]'
                  : 'enabled:hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Icon size={11} className={action.danger ? 'shrink-0 text-[var(--status-err-dot)]' : 'shrink-0 text-[var(--ink-secondary)]'} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{action.label}</span>
              {action.shortcut && <kbd className="ui-shortcut font-mono text-[var(--ink-secondary)]">{action.shortcut}</kbd>}
            </button>
          )
        })}
      </div>
    </div>,
    document.body
  )
}
