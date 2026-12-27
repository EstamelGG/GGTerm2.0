import type { ReactNode } from 'react'
import { translate } from '@shared/i18n'
import { ChevronRightIcon } from './Icons'
import { Collapse } from './Collapse'

export function SidebarBadge({ children, title }: { children: string; title: string }) {
  return (
    <span
      title={title}
      className="ui-nav-badge inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-md bg-[var(--accent-soft-bg)] px-1.5 text-[var(--accent-soft-ink)]"
    >
      {children}
    </span>
  )
}

export function PendingApprovalBadge() {
  return <SidebarBadge title={translate("有待确认步骤")}>{translate("需要处理")}</SidebarBadge>
}

interface SidebarSectionProps {
  label: string
  expanded: boolean
  onToggle: () => void
  pending?: boolean
  count?: number
  action?: ReactNode
  children: ReactNode
}

export function SidebarSection({
  label, expanded, onToggle, pending, count, action, children
}: SidebarSectionProps) {
  return (
    <>
      <div className="flex h-8 items-center">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="ui-nav-section flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
        >
          <span className="truncate">{label}</span>
          {count !== undefined && <span className="ui-count font-mono opacity-75">{count}</span>}
          <ChevronRightIcon
            size={12}
            className={`shrink-0 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${expanded ? 'rotate-90' : ''}`}
          />
          {!expanded && pending && <span className="ml-auto"><PendingApprovalBadge /></span>}
        </button>
        {action}
      </div>
      <Collapse open={expanded} allowOverflowWhenOpen lightweight durationMs={180}>
        {children}
      </Collapse>
    </>
  )
}
