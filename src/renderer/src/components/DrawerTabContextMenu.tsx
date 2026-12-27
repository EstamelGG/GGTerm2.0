import { translate } from '@shared/i18n'
import type { DrawerTab } from '@shared/types'
import { TabContextMenu } from './TabContextMenu'

export interface DrawerTabContextMenuState {
  tab: DrawerTab
  x: number
  y: number
  anchor: HTMLElement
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
  if (!state) return null
  const tabId = state.tab.id
  const targetIndex = tabs.findIndex(tab => tab.id === tabId)
  if (targetIndex < 0) return null
  return (
    <TabContextMenu
      label={translate("{0} 标签页操作", { 0: state.tab.title })}
      position={state}
      onClose={onClose}
      actions={[
        ...(state.tab.kind === 'browser'
          ? [{ label: translate("复制标签页"), copy: true, run: () => onDuplicateTab(tabId) }]
          : []),
        { label: translate("关闭"), shortcut: 'W', run: () => onCloseTab(tabId) },
        {
          label: translate("关闭其他标签页"),
          shortcut: 'O',
          disabled: tabs.length <= 1,
          run: () => onCloseOtherTabs(tabId)
        },
        {
          label: translate("关闭右侧标签页"),
          disabled: targetIndex >= tabs.length - 1,
          run: () => onCloseTabsToRight(tabId)
        },
        { label: translate("关闭所有标签页"), run: onCloseAllTabs }
      ]}
    />
  )
}
