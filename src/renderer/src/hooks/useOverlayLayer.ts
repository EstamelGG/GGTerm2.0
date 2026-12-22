import { useState } from 'react'

const OVERLAY_Z_INDEX_BASE = 1000

type OverlayCounterHost = typeof globalThis & {
  __GGTERM2_OVERLAY_Z_INDEX__?: number
}

function reserveOverlayZIndex(): number {
  const host = globalThis as OverlayCounterHost
  const current = host.__GGTERM2_OVERLAY_Z_INDEX__ ?? OVERLAY_Z_INDEX_BASE
  const next = Math.max(current, OVERLAY_Z_INDEX_BASE) + 1
  host.__GGTERM2_OVERLAY_Z_INDEX__ = next
  return next
}

/**
 * Body-level overlays share one open-order stack. A newer floating layer always
 * renders above older ones, including menus and tooltips opened inside modals.
 */
export function useOverlayZIndex(active: boolean): number | null {
  const [state, setState] = useState<{ active: boolean; zIndex: number }>(() => ({
    active,
    zIndex: active ? reserveOverlayZIndex() : 0
  }))

  if (state.active !== active) {
    setState({
      active,
      zIndex: active ? reserveOverlayZIndex() : 0
    })
    return null
  }

  return active ? state.zIndex : null
}
