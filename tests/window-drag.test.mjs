import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { IPC_CHANNELS } from '../src/shared/ipc.ts'
import { loadModules } from './load-modules.mjs'

async function dragFixture(t) {
  const load = await loadModules(t)
  const { installMacWindowDrag } = await load('/src/main/window-drag.ts')
  const mainFrame = {}
  const ipc = new EventEmitter()
  const webContents = Object.assign(new EventEmitter(), { ipc, mainFrame })
  const positions = []
  const win = Object.assign(new EventEmitter(), {
    webContents,
    getBounds: () => ({ x: 100, y: 80 }),
    isFullScreen: () => false,
    setPosition: (...args) => positions.push(args)
  })
  installMacWindowDrag(win)
  const start = (senderFrame = mainFrame) => ipc.emit(IPC_CHANNELS.WINDOW_START_DRAG, { senderFrame })
  const mouse = (type, globalX, globalY, button = 'left') =>
    webContents.emit('before-mouse-event', {}, { type, globalX, globalY, button })
  return { win, start, mouse, positions }
}

test('title drag keeps its grab offset offscreen and uses the final mouse-up position', async t => {
  const { start, mouse, positions } = await dragFixture(t)
  mouse('mouseDown', 540, 100)
  start()
  mouse('mouseMove', 541, 101)
  mouse('mouseMove', 40, 140)
  mouse('mouseMove', 40, 140)
  mouse('mouseMove', 540, 100)
  mouse('mouseUp', 1720, 990)
  mouse('mouseMove', 640, 180)
  assert.deepEqual(positions, [[-400, 120, false], [100, 80, false], [1280, 970, false]])
})

test('title drag requires a current left press in the main frame and stops on blur or fullscreen', async t => {
  const { win, start, mouse, positions } = await dragFixture(t)
  mouse('mouseDown', 200, 100, 'right')
  start()
  mouse('mouseMove', 220, 110)
  mouse('mouseDown', 200, 100)
  start({})
  mouse('mouseMove', 220, 110)
  mouse('mouseUp', 230, 120)
  start()
  mouse('mouseMove', 250, 140)
  for (const event of ['blur', 'enter-full-screen']) {
    mouse('mouseDown', 200, 100)
    start()
    win.emit(event)
    mouse('mouseMove', 320, 140)
  }
  win.isFullScreen = () => true
  mouse('mouseDown', 200, 100)
  start()
  mouse('mouseMove', 320, 140)
  assert.deepEqual(positions, [])
})
