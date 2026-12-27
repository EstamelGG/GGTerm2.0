import { translate } from '@shared/i18n'
import { TabContextMenu } from './TabContextMenu'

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
  if (!state) return null
  const { target, anchor } = state
  return (
    <TabContextMenu
      className="terminal-tab-context-menu"
      label={translate("终端标签操作")}
      position={state}
      onClose={onClose}
      actions={[
        { label: translate("关闭"), danger: true, run: () => onCloseTab(target, anchor) },
        {
          label: translate("复制"),
          copy: true,
          disabled: !canDuplicateTab,
          title: canDuplicateTab ? undefined : translate("只读终端不支持复制标签"),
          run: () => onDuplicateTab(target)
        },
        {
          label: translate("关闭右侧"),
          disabled: !canCloseTabsToRight,
          run: () => onCloseTabsToRight(target, anchor)
        },
        {
          label: translate("关闭其他"),
          disabled: !canCloseOtherTabs,
          run: () => onCloseOtherTabs(target, anchor)
        }
      ]}
    />
  )
}
