export const SIDEBAR_MIN_WIDTH = 200
export const DRAWER_MIN_WIDTH = 280
const DRAWER_DEFAULT_WIDTH = 600
const CHAT_MIN_WIDTH = 440
const CHAT_PREFERRED_WIDTH = 540
const SPLIT_MIN_WIDTH = CHAT_MIN_WIDTH + DRAWER_MIN_WIDTH

export function clampDrawerWidth(width: number, maxWidth: number) {
  return Math.min(maxWidth, Math.max(DRAWER_MIN_WIDTH, width))
}

export function getDrawerLayout(
  viewportWidth: number,
  sidebarWidth: number,
  sidebarOpen: boolean,
  drawerOpen: boolean,
  preferredDrawerWidth: number | null
) {
  const compact = viewportWidth < SPLIT_MIN_WIDTH
  const canShowBoth = viewportWidth >= SPLIT_MIN_WIDTH + SIDEBAR_MIN_WIDTH
  const leftVisible = sidebarOpen && (!drawerOpen || canShowBoth)
  const maxSidebarWidth =
    drawerOpen && canShowBoth
      ? Math.min(480, viewportWidth - SPLIT_MIN_WIDTH)
      : Math.min(480, Math.max(SIDEBAR_MIN_WIDTH, Math.floor(viewportWidth * 0.55)))
  const sidebarWidthPx = Math.min(sidebarWidth, maxSidebarWidth)
  const available = viewportWidth - (leftVisible ? sidebarWidthPx : 0)

  // Leave more room for chat in automatic mode than when the user drags the divider.
  const maxDrawerWidth = Math.max(DRAWER_MIN_WIDTH, available - CHAT_MIN_WIDTH)
  const autoWidth = Math.min(
    DRAWER_DEFAULT_WIDTH,
    Math.round(available * 0.48),
    available - CHAT_PREFERRED_WIDTH
  )
  const drawerWidth = clampDrawerWidth(preferredDrawerWidth ?? autoWidth, maxDrawerWidth)

  return {
    compact,
    canShowBoth,
    leftVisible,
    sidebarWidthPx,
    maxSidebarWidth,
    maxDrawerWidth,
    drawerWidth
  }
}
