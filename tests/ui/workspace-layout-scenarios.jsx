import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { WorkspaceLayout } from '@renderer/components/WorkspaceLayout'
import { useWorkspaceLayout } from '@renderer/hooks/useWorkspaceLayout'
import { useDrawerTabs } from '@renderer/hooks/useDrawerTabs'
import { inViewport, viewportWidth } from './viewport'
import '@renderer/styles/app.css'

const check = (ok, why) => { if (!ok) throw Error(why) }
const root = createRoot(document.getElementById('root'))
const mouse = (target, type, clientX, button = 0) => flushSync(() => target.dispatchEvent(
  new MouseEvent(type, { clientX, button, bubbles: true, cancelable: true })
))
const key = (target, key, options) => flushSync(() => target.dispatchEvent(
  new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
))
const handles = () => [...document.querySelectorAll('[role=separator]')]
const move = x => mouse(window, 'mousemove', x)
let layout
const panel = () => layout.layoutProps
function Fixture() {
  const tabs = useDrawerTabs({ activeNav: 'chat', sessionKey: 'chat' })
  layout = useWorkspaceLayout({ ...tabs, supportsRightDrawer: true, settingsOpen: false })
  return (
    <div className="flex h-screen flex-col">
      <WorkspaceLayout {...panel()} sidebar={<div>Sidebar</div>} drawer={<div>Drawer</div>}>
        <div>Chat</div>
      </WorkspaceLayout>
    </div>
  )
}

await inViewport(async () => {
  localStorage.removeItem('ggterm2.sidebarWidth.v2')
  flushSync(() => root.render(<StrictMode><Fixture /></StrictMode>))
  const narrow = viewportWidth < 460
  check(handles().length === (narrow ? 0 : 1), 'initial sidebar')
  key(window, 'b', { ctrlKey: true, isComposing: true })
  key(window, 'b', { metaKey: true, repeat: true })
  check(handles().length === (narrow ? 0 : 1), 'shortcut interrupted composition or repeated')
  if (narrow) {
    flushSync(() => layout.openRightDocked())
    check(panel().drawerFullscreen && !handles().length, 'narrow drawer must fill the workspace')
    key(window, 'u', { altKey: true, ctrlKey: true })
    check(layout.activityView && !panel().drawerOpen && panel().layout.leftVisible, 'activity view hidden')
    key(window, 'b', { metaKey: true })
    check(!panel().layout.leftVisible, 'sidebar shortcut')
    root.unmount()
    return
  }

  document.body.style.cursor = 'help'
  document.body.style.userSelect = 'text'
  const [sidebar] = handles()
  sidebar.focus()
  key(sidebar, 'ArrowRight')
  check(sidebar.getAttribute('aria-valuenow') === '266', 'keyboard sidebar sizing')
  key(sidebar, 'Home')
  check(localStorage.getItem('ggterm2.sidebarWidth.v2') === '200', 'keyboard width not saved')
  mouse(sidebar, 'mousedown', 200, 2)
  move(330)
  check(panel().layout.sidebarWidthPx === 200, 'secondary mouse button started a drag')
  mouse(sidebar, 'mousedown', 200)
  move(100)
  check(!panel().layout.leftVisible, 'sidebar overshoot')
  move(275)
  check(panel().layout.leftVisible && panel().layout.sidebarWidthPx === 275, 'sidebar drag back')
  flushSync(() => window.dispatchEvent(new Event('blur')))
  check(localStorage.getItem('ggterm2.sidebarWidth.v2') === '275', 'drag width not saved')
  check(document.body.style.cursor === 'help' && document.body.style.userSelect === 'text', 'pointer state leaked')
  flushSync(() => layout.toggleDrawer())
  const auto = panel().layout.drawerWidth
  const handle = handles()[1]
  handle.focus()
  key(handle, 'ArrowLeft', { shiftKey: true })
  check(panel().layout.drawerWidth === auto + 40, 'right divider moved the wrong direction')
  key(handle, 'End')
  check(panel().layout.drawerWidth === panel().layout.maxDrawerWidth, 'right divider overflow')
  mouse(handle, 'dblclick', 0)
  check(panel().layout.drawerWidth === auto, 'drawer width did not reset')
  mouse(handle, 'mousedown', viewportWidth - auto)
  move(0)
  check(panel().drawerFullscreen, 'fullscreen overshoot')
  move(viewportWidth - 400)
  check(!panel().drawerFullscreen && panel().layout.drawerWidth === 400, 'return from fullscreen')
  move(viewportWidth - 40)
  check(!panel().drawerOpen, 'drawer collapse')
  move(viewportWidth - 380)
  check(panel().drawerOpen && panel().layout.drawerWidth === 380, 'drawer drag back')
  mouse(window, 'mouseup', 0)
  mouse(handles()[1], 'mousedown', 0)
  root.unmount()
  check(document.body.style.cursor === 'help' && document.body.style.userSelect === 'text', 'pointer state leaked on unmount')
})
