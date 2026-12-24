import { translate } from '@shared/i18n'
import { DrawerToggleIcon, SidebarToggleIcon } from './Icons'

interface SidebarExpandButtonProps {
  onClick: () => void
  title?: string
}

export function SidebarExpandButton({
  onClick,
  title = translate("展开侧边栏 (⌘B)")
}: SidebarExpandButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={translate("展开左侧边栏")}
      title={title}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
    >
      <SidebarToggleIcon size={15} />
    </button>
  )
}

interface DrawerExpandButtonProps {
  onClick: () => void
  hasPendingApproval?: boolean
  hasUnseenDrawerTab?: boolean
  hasActiveLocalShell?: boolean
  hasActiveBackgroundTasks?: boolean
}

export function DrawerExpandButton({
  onClick,
  hasPendingApproval = false,
  hasUnseenDrawerTab = false,
  hasActiveLocalShell = false,
  hasActiveBackgroundTasks = false
}: DrawerExpandButtonProps) {
  const showActivityDot =
    hasUnseenDrawerTab || hasActiveLocalShell || hasActiveBackgroundTasks
  const label = hasUnseenDrawerTab
    ? translate("展开右侧面板（有新的标签页）")
    : hasActiveLocalShell
      ? translate("展开右侧面板（有活跃的本地终端）")
      : hasActiveBackgroundTasks
        ? translate("展开右侧面板（有后台任务运行中）")
      : translate("展开右侧面板")
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
    >
      <DrawerToggleIcon size={15} />
      {hasPendingApproval && (
        <span
          aria-label={translate("有待确认步骤")}
          className="absolute right-1 top-1 h-[6px] w-[6px] rounded-full bg-[var(--accent)]"
        />
      )}
      {showActivityDot && (
        <span
          aria-hidden="true"
          className="drawer-new-tab-dot pointer-events-none absolute bottom-1 right-1"
        >
          <span className="drawer-new-tab-ripple" />
          <span className="drawer-new-tab-ripple drawer-new-tab-ripple-delayed" />
          <span className="drawer-new-tab-core" />
        </span>
      )}
    </button>
  )
}
