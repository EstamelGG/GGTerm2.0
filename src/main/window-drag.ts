import type { BrowserWindow, Point } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'

// Only hit-testing needs the renderer. Keep the grab point in screen coordinates
// so moving the window never feeds back into the next mouse delta.
export function installMacWindowDrag(win: BrowserWindow) {
  const contents = win.webContents
  let press: Point | undefined
  let origin: Point | undefined
  let lastPosition: Point | undefined

  function reset() {
    press = undefined
    origin = undefined
    lastPosition = undefined
  }

  contents.ipc.on(IPC_CHANNELS.WINDOW_START_DRAG, (event) => {
    if (!press || origin || event.senderFrame !== contents.mainFrame || win.isFullScreen()) return
    origin = win.getBounds()
  })

  contents.on('before-mouse-event', (_, mouse) => {
    const { type, button, globalX, globalY } = mouse
    if (type === 'mouseDown') {
      reset()
      if (button === 'left' && globalX !== undefined && globalY !== undefined) {
        press = { x: globalX, y: globalY }
      }
      return
    }
    if (!press || (type !== 'mouseMove' && type !== 'mouseUp')) return
    if (origin && button === 'left' && globalX !== undefined && globalY !== undefined) {
      const dx = globalX - press.x
      const dy = globalY - press.y
      const x = Math.round(origin.x + dx)
      const y = Math.round(origin.y + dy)
      const changed = lastPosition
        ? x !== lastPosition.x || y !== lastPosition.y
        : Math.hypot(dx, dy) >= 3
      if (changed) {
        lastPosition = { x, y }
        win.setPosition(x, y, false)
      }
    }
    if (type === 'mouseUp' || button !== 'left') reset()
  })
  win.on('blur', reset)
  win.on('enter-full-screen', reset)
}
