import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { ChevronRightIcon } from './Icons'

export function HostMenuItem({ danger, ...props }: ComponentProps<'button'> & { danger?: boolean }) {
  return (
    <button
      {...props}
      type="button"
      role="menuitem"
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] aria-expanded:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent ${
        danger ? 'text-[var(--status-err-ink)]' : 'text-[var(--ink-primary)]'
      }`}
    />
  )
}

interface HostMenuPanelProps {
  anchor?: { x: number; y: number }
  zIndex?: number
  label: string
  children: ReactNode
}

export function HostMenuPanel({ anchor, zIndex, label, children }: HostMenuPanelProps) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current
    if (!panel) return
    const { width, height } = panel.getBoundingClientRect()
    const margin = 8
    const maxX = window.innerWidth - width - margin
    const maxY = window.innerHeight - height - margin
    let left = anchor?.x ?? 0
    let top = anchor?.y ?? 0
    if (!anchor) {
      // Submenus can fit beside, above or below their trigger depending on the view.
      const trigger = panel.parentElement?.getBoundingClientRect()
      if (!trigger) return
      top = trigger.top
      if (trigger.right + 4 <= maxX) {
        left = trigger.right + 4
      } else if (trigger.left - 4 - width >= margin) {
        left = trigger.left - 4 - width
      } else {
        left = trigger.left
        top = trigger.bottom <= maxY ? trigger.bottom : trigger.top - height
      }
    }
    panel.style.left = Math.max(margin, Math.min(left, maxX)) + 'px'
    panel.style.top = Math.max(margin, Math.min(top, maxY)) + 'px'
  }, [anchor, label, children])

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-host-context-menu={anchor ? 'true' : undefined}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      className={`ui-action-label fixed flex max-w-[calc(100vw-1rem)] select-none flex-col gap-0.5 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[var(--ink-primary)] ${
        anchor ? 'w-52 max-h-[calc(100dvh-1rem)]' : 'z-20 w-56 max-h-[min(15rem,calc(100dvh-1rem))]'
      }`}
      style={{ zIndex, boxShadow: 'var(--shadow-popover)' }}
    >
      {children}
    </div>
  )
}

export function HostSubmenu({
  label,
  icon,
  open,
  onOpen,
  children
}: {
  label: string
  icon: ReactNode
  open: boolean
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <div onMouseEnter={onOpen}>
      <HostMenuItem aria-haspopup="menu" aria-expanded={open} onClick={onOpen}>
        {icon}
        <span className="flex-1">{label}</span>
        <ChevronRightIcon size={11} className="shrink-0 text-[var(--ink-secondary)]" />
      </HostMenuItem>
      {open && <HostMenuPanel label={label}>{children}</HostMenuPanel>}
    </div>
  )
}
