import { translate } from '@shared/i18n'
import { SidebarExpandButton } from './PaneToggleButtons'
import type { ReactNode } from 'react'

interface SecondaryViewHeaderProps {
  title: string
  hostCount?: number
  integratedTitleBar?: boolean
  sidebarCollapsed: boolean
  onExpandSidebar: () => void
  children?: ReactNode
}

export function SecondaryViewHeader({
  title,
  hostCount,
  integratedTitleBar,
  sidebarCollapsed,
  onExpandSidebar,
  children
}: SecondaryViewHeaderProps) {
  return (
    <header className={`app-drag-region flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-panel)] px-3.5 ${
      integratedTitleBar ? 'mac-pane-title h-10' : 'h-11'
    }`}>
      <div className="flex min-w-0 items-center gap-2 overflow-hidden">
        {sidebarCollapsed && !integratedTitleBar && (
          <SidebarExpandButton onClick={onExpandSidebar} />
        )}
        <h1 className="truncate whitespace-nowrap ui-page-title text-[var(--ink-primary)]">
          {title}
        </h1>
        {hostCount !== undefined && (
          <span className="hidden whitespace-nowrap font-mono ui-count text-[var(--ink-secondary)] @[500px]:inline">
            {translate("{count} 台", { count: hostCount })}
          </span>
        )}
      </div>
      {children && <div className="app-no-drag flex shrink-0 items-center gap-1.5">{children}</div>}
    </header>
  )
}
