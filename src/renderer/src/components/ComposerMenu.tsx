import { useLayoutEffect, type ComponentPropsWithoutRef } from 'react'
import { useContextMenu } from '../hooks/useContextMenu'

// CSS anchors composer menus to the input area. Reuse the context-menu keys
// without assigning pointer coordinates or moving the menu to a portal.
export function ComposerMenu(props: ComponentPropsWithoutRef<'div'>) {
  const { ref, onKeyDown } = useContextMenu(null)
  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const active = menu.querySelector<HTMLButtonElement>('button[aria-checked=true]:enabled')
    const first = menu.querySelector<HTMLButtonElement>('button[role^="menuitem"]:enabled')
    const target = active ?? first
    target?.focus()
  }, [ref])
  return <div {...props} ref={ref} role="menu" onKeyDown={onKeyDown} />
}
