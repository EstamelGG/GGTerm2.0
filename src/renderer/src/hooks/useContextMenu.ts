import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'

const margin = 8
const clamp = (value: number, available: number) =>
  Math.max(margin, Math.min(value, available - margin))

function place(menu: HTMLElement, x: number, y: number) {
  const bounds = menu.getBoundingClientRect()
  menu.style.left = clamp(x, window.innerWidth - bounds.width) + 'px'
  menu.style.top = clamp(y, window.innerHeight - bounds.height) + 'px'
}

function items(menu: HTMLElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:enabled'))
    .filter(button => button.closest('[role="menu"]') === menu)
}

export function useContextMenu(
  anchor: { x: number; y: number } | null,
  submenu?: string | null,
  closeSubmenu?: () => void
) {
  const ref = useRef<HTMLDivElement>(null)
  const focusChild = useRef(false)

  useLayoutEffect(() => {
    const menu = ref.current
    focusChild.current = false
    if (!menu || !anchor) return
    place(menu, anchor.x, anchor.y)
    items(menu)[0]?.focus({ preventScroll: true })
  }, [anchor])

  useLayoutEffect(() => {
    const menu = ref.current
    const child = menu?.querySelector<HTMLElement>('[role="menu"]')
    const trigger = menu?.querySelector<HTMLElement>('button[aria-expanded="true"]')
    if (!menu || !child || !trigger) return
    const parent = menu.getBoundingClientRect()
    const leftSpace = parent.left - margin
    const rightSpace = window.innerWidth - parent.right - margin
    // Keep the trigger still under the pointer. On very narrow screens
    // allow overlap rather than reducing the submenu to a sliver.
    child.style.maxWidth = Math.min(window.innerWidth - 2 * margin, Math.max(144, leftSpace, rightSpace)) + 'px'
    const width = child.getBoundingClientRect().width
    const left = width <= rightSpace || rightSpace >= leftSpace ? parent.right : parent.left - width
    place(child, left, trigger.getBoundingClientRect().top)
    if (focusChild.current) items(child)[0]?.focus({ preventScroll: true })
    focusChild.current = false
  }, [anchor, submenu])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
    const target = event.target as HTMLElement
    const menu = target.closest<HTMLElement>('[role="menu"]')
    if (!menu) return
    const buttons = items(menu)
    const current = buttons.findIndex(button => button.contains(target))
    const button = buttons[current]
    if (!button) return
    const child = menu !== ref.current
    if (event.key === 'ArrowLeft' && child) {
      const trigger = ref.current?.querySelector<HTMLElement>('button[aria-expanded="true"]')
      closeSubmenu?.()
      trigger?.focus({ preventScroll: true })
    } else if (['ArrowRight', 'Enter', ' '].includes(event.key) && button.hasAttribute('aria-haspopup')) {
      const panel = button.nextElementSibling as HTMLElement | null
      if (panel) items(panel)[0]?.focus()
      else {
        focusChild.current = true
        button.click()
      }
    } else {
      let next: number
      switch (event.key) {
        case 'Home': next = 0; break
        case 'End': next = buttons.length - 1; break
        case 'ArrowDown': next = (current + 1) % buttons.length; break
        case 'ArrowUp': next = (current + buttons.length - 1) % buttons.length; break
        default: return
      }
      if (!child) closeSubmenu?.()
      buttons[next]?.focus()
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return { ref, onKeyDown }
}
