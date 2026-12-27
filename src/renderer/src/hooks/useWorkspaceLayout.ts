import { useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  clampDrawerWidth, getDrawerLayout, SIDEBAR_MIN_WIDTH
} from '../utils/drawer-layout'
import type { useDrawerTabs } from './useDrawerTabs'

type Panel = 'sidebar' | 'drawer'
type PanelState = Pick<ReturnType<typeof useDrawerTabs>,
  'drawerOpen' | 'setDrawerOpen' | 'drawerFullscreen' | 'setDrawerFullscreen'>
interface Drag {
  panel: Panel
  phase: 'resizing' | 'collapsed' | 'fullscreen'
  sidebarWidth: number
  cursor: string
  userSelect: string
}

const SIDEBAR_WIDTH_KEY = 'ggterm2.sidebarWidth.v2'
const DRAG_OVERSHOOT = 80
const DRAWER_DRAG_MIN_WIDTH = 350
const SIDEBAR_HIDE_BELOW = 460

function readSidebarWidth() {
  try {
    const width = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY))
    if (width >= SIDEBAR_MIN_WIDTH && width <= 480) return width
  } catch { /* Storage may be unavailable. */ }
  return 256
}

function rememberWidth(width: number) {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width)))
  } catch { /* A blocked storage write should not prevent resizing. */ }
}

function restorePointer(drag: Drag) {
  document.body.style.cursor = drag.cursor
  document.body.style.userSelect = drag.userSelect
}

export function useWorkspaceLayout({
  drawerOpen, drawerFullscreen, setDrawerOpen, setDrawerFullscreen, supportsRightDrawer, settingsOpen
}: PanelState & { supportsRightDrawer: boolean; settingsOpen: boolean }) {
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= SIDEBAR_HIDE_BELOW)
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  const [preferredDrawerWidth, setPreferredDrawerWidth] = useState<number | null>(null)
  const [activityView, setActivityView] = useState(false)
  const [resizing, setResizing] = useState<Panel | null>(null)
  const [snapping, setSnapping] = useState<Panel | null>(null)
  const snapTimer = useRef<number | undefined>(undefined)
  const drag = useRef<Drag | null>(null)

  const visibleRightDrawer = supportsRightDrawer && drawerOpen && !settingsOpen
  const layout = getDrawerLayout(viewportWidth, sidebarWidth, settingsOpen || sidebarOpen,
    visibleRightDrawer, preferredDrawerWidth)
  const isDrawerFullscreen = visibleRightDrawer && (drawerFullscreen || layout.compact)

  function snap(panel: Panel) {
    window.clearTimeout(snapTimer.current)
    setSnapping(panel)
    snapTimer.current = window.setTimeout(() => setSnapping(null), 240)
  }

  function collapseDrawer() {
    setDrawerFullscreen(false)
    setDrawerOpen(false)
  }
  function openLeftDocked() {
    if (!layout.canShowBoth) collapseDrawer()
    setSidebarOpen(true)
  }
  function openRightDocked() {
    setDrawerOpen(true)
  }
  function toggleSidebar() {
    if (layout.leftVisible) setSidebarOpen(false)
    else openLeftDocked()
  }
  function toggleDrawer() {
    if (!supportsRightDrawer) return
    if (drawerOpen) collapseDrawer()
    else openRightDocked()
  }
  function toggleFullscreen() {
    if (layout.compact) setDrawerOpen(false)
    snap('drawer')
    setDrawerFullscreen(!isDrawerFullscreen)
  }

  function beginDrag(panel: Panel) {
    if (drag.current) return
    const { cursor, userSelect } = document.body.style
    drag.current = { panel, phase: 'resizing', sidebarWidth, cursor, userSelect }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    setResizing(panel)
  }

  const move = useEffectEvent((event: MouseEvent) => {
    const current = drag.current
    if (!current) return
    if (current.panel === 'sidebar') {
      const collapsed = event.clientX < SIDEBAR_MIN_WIDTH - DRAG_OVERSHOOT
      if (collapsed !== (current.phase === 'collapsed')) {
        current.phase = collapsed ? 'collapsed' : 'resizing'
        snap('sidebar')
        setSidebarOpen(!collapsed)
      }
      if (!collapsed) {
        current.sidebarWidth = Math.min(layout.maxSidebarWidth, Math.max(SIDEBAR_MIN_WIDTH, event.clientX))
        setSidebarWidth(current.sidebarWidth)
      }
      return
    }
    const requested = window.innerWidth - event.clientX
    const max = layout.maxDrawerWidth
    const min = Math.min(DRAWER_DRAG_MIN_WIDTH, max)
    if (requested < min - DRAG_OVERSHOOT) {
      if (current.phase !== 'collapsed') collapseDrawer()
      current.phase = 'collapsed'
      return
    }
    if (current.phase === 'collapsed') {
      setDrawerOpen(true)
      current.phase = 'resizing'
    }
    // Use separate entry and exit thresholds to avoid oscillation at the edge.
    if (current.phase === 'fullscreen') {
      if (requested > max) return
      current.phase = 'resizing'
      snap('drawer')
      setDrawerFullscreen(false)
    } else if (requested >= max + DRAG_OVERSHOOT) {
      current.phase = 'fullscreen'
      snap('drawer')
      setDrawerFullscreen(true)
    }
    setPreferredDrawerWidth(clampDrawerWidth(Math.max(min, requested), max))
  })

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat || !(event.metaKey || event.ctrlKey)) return
    const key = event.key.toLowerCase()
    if (key === 'b' && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      toggleSidebar()
    } else if (event.altKey && (event.code === 'KeyU' || key === 'u')) {
      event.preventDefault()
      if (!activityView && !layout.leftVisible) openLeftDocked()
      setActivityView(!activityView)
    }
  })

  useEffect(() => {
    function resize() {
      setViewportWidth(window.innerWidth)
      if (window.innerWidth < SIDEBAR_HIDE_BELOW) setSidebarOpen(false)
    }
    function finish() {
      const current = drag.current
      if (!current) return
      if (current.panel === 'sidebar' && current.phase !== 'collapsed') rememberWidth(current.sidebarWidth)
      restorePointer(current)
      drag.current = null
      setResizing(null)
    }
    const onMouseMove = (event: MouseEvent) => move(event)
    const onKeyDown = (event: KeyboardEvent) => shortcut(event)
    window.addEventListener('resize', resize)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', finish)
    window.addEventListener('blur', finish)
    return () => {
      window.removeEventListener('resize', resize)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', finish)
      window.removeEventListener('blur', finish)
      window.clearTimeout(snapTimer.current)
      if (drag.current) restorePointer(drag.current)
      drag.current = null
    }
  }, [])

  return {
    activityView, toggleActivityView: () => setActivityView(prev => !prev),
    openLeftDocked, openRightDocked, toggleSidebar, toggleDrawer, toggleFullscreen, collapseDrawer,
    layoutProps: {
      layout,
      drawerOpen: visibleRightDrawer,
      drawerFullscreen: isDrawerFullscreen,
      resizingSidebar: resizing === 'sidebar' && snapping !== 'sidebar',
      resizingDrawer: resizing === 'drawer' && snapping !== 'drawer',
      drawerSnapAnimating: snapping === 'drawer',
      onResizeSidebar: () => beginDrag('sidebar'),
      onResizeDrawer: () => beginDrag('drawer'),
      onSetSidebarWidth: (width: number) => {
        setSidebarWidth(width)
        rememberWidth(width)
      },
      onSetDrawerWidth: setPreferredDrawerWidth,
      onResetDrawer: () => setPreferredDrawerWidth(null)
    }
  }
}
