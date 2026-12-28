import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const ownerKey = 'thread:one'
const url = 'https://example.invalid/'

async function fixture(t) {
  const load = await loadModules(t, [{
    name: 'browser-window',
    transform(_, id) {
      if (id.includes('mock-electron')) return `
        export const webContents = {}, BrowserWindow = {}, app = {}, session = {}, dialog = {}
      `
    }
  }])
  const electron = await load('electron')
  const { BrowserController } = await load('/src/main/browser/browser-controller.ts')
  const { installBrowserWindowPolicy } = await load('/src/main/browser/browser-popup-policy.ts')
  const { IPC_CHANNELS } = await load('/src/shared/ipc.ts')
  const guests = new Map()
  electron.webContents.fromId = id => guests.get(id)
  const sent = []
  const win = {
    isDestroyed: () => false, isFocused: () => true, isMinimized: () => false,
    isVisible: () => true, webContents: Object.assign(new EventEmitter(), { send: (channel, payload) => sent.push({ channel, payload }) })
  }
  const controller = new BrowserController(() => win)
  installBrowserWindowPolicy(win.webContents, 'guard.cjs', controller)
  let nextId = 1
  function guest(type = 'webview') {
    const contents = Object.assign(new EventEmitter(), {
      mainFrame: { origin: 'https://example.invalid' }, ipc: new EventEmitter(),
      id: nextId++, getType: () => type, isFocused: () => true,
      isDestroyed: () => false, isLoadingMainFrame: () => false, getURL: () => url,
      getTitle: () => 'Page', setBackgroundThrottling() {},
      setWindowOpenHandler(handler) { this.open = handler }
    })
    guests.set(contents.id, contents)
    if (type === 'webview') win.webContents.emit('did-attach-webview', {}, contents)
    return contents
  }
  electron.BrowserWindow.fromWebContents = contents => contents.window
  function createPopup() {
    const contents = guest('window')
    const child = Object.assign(new EventEmitter(), {
      webContents: contents, isFocused: () => true, isVisible: () => true, isMinimized: () => false,
      isDestroyed: () => !guests.has(contents.id), show: t.mock.fn(),
      setFocusable: t.mock.fn(), setSkipTaskbar: t.mock.fn(),
      destroy: t.mock.fn(() => {
        if (!guests.delete(contents.id)) return
        contents.emit('destroyed')
        child.emit('closed')
      }),
      close: t.mock.fn(() => {
        child.emit('close')
        child.destroy()
      })
    })
    contents.window = child
    return child
  }
  function register(contents, tabId) {
    return controller.registerView({ tabId, webContentsId: contents.id, sessionKey: 'one' })
  }
  return { win, guest, createPopup, register, controller, sent, IPC_CHANNELS, load, electron }
}

test('native popups require an active manual page, including at the moment of display', async t => {
  const { win, guest, createPopup, register, controller } = await fixture(t)
  const page = guest()
  const open = () => page.open({ url })
  assert.equal(open().action, 'deny', 'before registration')
  register(page, 'manual')
  assert.equal(open().action, 'deny', 'unselected tab')
  controller.activateView('manual')
  const allowed = open()
  assert.equal(allowed.action, 'allow')
  assert.equal(allowed.overrideBrowserWindowOptions.show, false)
  assert.equal(allowed.overrideBrowserWindowOptions.parent, win)
  assert.equal(page.open({ url: 'file:///blocked' }).action, 'deny')
  assert.equal(page.open({ url: 'about:blank' }).action, 'allow')
  const popup = createPopup()
  page.emit('did-create-window', popup)
  assert.equal(popup.show.mock.callCount(), 1)
  win.isFocused = () => false
  assert.equal(open().action, 'deny')
  const late = createPopup()
  page.emit('did-create-window', late)
  assert.equal(late.destroy.mock.callCount(), 1)
  assert.equal(late.show.mock.callCount(), 0)
  win.isFocused = () => true
  win.isMinimized = () => true
  assert.equal(open().action, 'deny')
  win.isMinimized = () => false
  page.isFocused = () => false
  assert.equal(open().action, 'deny')
  page.isFocused = () => true
  controller.beginAgentAction('click', { threadId: 'one' }, { ownerKey, tabId: 'manual' })
  assert.equal(open().action, 'deny')
  controller.releaseAgentControlForThread('one')
  assert.equal(open().action, 'allow')
})

test('manual popups stay in the opener session and close together with nested windows', async t => {
  const { guest, createPopup, register, controller } = await fixture(t)
  const page = guest()
  register(page, 'manual')
  controller.activateView('manual')
  const child = createPopup()
  page.emit('did-create-window', child)
  const popup = controller.listOpenPages(ownerKey).find(p => p.openerTabId === 'manual')
  assert.ok(popup.active)
  assert.deepEqual(controller.listOpenPages('thread:other'), [])
  assert.equal(controller.closePopup('thread:other', popup.tabId).ok, false)
  assert.equal(controller.closePopup(ownerKey, 'manual').ok, false)
  assert.equal(child.close.mock.callCount(), 0)

  const event = { preventDefault: t.mock.fn() }
  child.webContents.emit('will-prevent-unload', event)
  assert.equal(event.preventDefault.mock.callCount(), 0, 'normal navigation still respects beforeunload')
  child.webContents.emit('will-redirect', event, 'file:///blocked')
  assert.equal(event.preventDefault.mock.callCount(), 1)
  assert.equal(child.webContents.open({ url }).action, 'allow')
  const nested = createPopup()
  child.webContents.emit('did-create-window', nested)
  assert.ok(controller.listOpenPages(ownerKey).some(p => p.openerTabId === popup.tabId))
  controller.unregisterView('manual')
  assert.ok(child.isDestroyed() && nested.isDestroyed())
  assert.deepEqual(controller.listOpenPages(ownerKey), [])
})

test('a stalled popup is destroyed if a native close never finishes', async t => {
  const { guest, createPopup, register, controller } = await fixture(t)
  const page = guest()
  register(page, 'manual')
  controller.activateView('manual')
  const popup = createPopup()
  page.emit('did-create-window', popup)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  popup.emit('close')
  assert.equal(popup.isDestroyed(), false)
  t.mock.timers.tick(1500)
  assert.equal(popup.isDestroyed(), true)
  assert.deepEqual(controller.listOpenPages(ownerKey).map(p => p.tabId), ['manual'])
})

test('only an explicit foreground reveal shows a hidden popup to the user', async t => {
  const { win, guest, createPopup, register, controller } = await fixture(t)
  const page = guest()
  register(page, 'manual')
  controller.activateView('manual')
  const popup = createPopup()
  popup.isVisible = () => popup.show.mock.callCount() > 0
  popup.isFocused = () => false
  assert.ok(controller.registerPopup(page, popup))
  const { tabId, popupVisible } = controller.listOpenPages(ownerKey).find(p => p.openerTabId)
  assert.equal(popupVisible, false)
  win.isFocused = () => false
  assert.equal((await controller.revealTab(ownerKey, { tabId })).popupVisible, false)
  win.isFocused = () => true
  assert.equal((await controller.revealTab('thread:other', { tabId })).ok, false)
  assert.equal(popup.show.mock.callCount(), 0)
  assert.equal((await controller.revealTab(ownerKey, { tabId })).popupVisible, true)
  assert.equal(popup.setFocusable.mock.calls[0].arguments[0], true)
  assert.equal(popup.show.mock.callCount(), 1)
})

test('a concurrent manual tab cannot consume an Agent open or lose focus to its reveal', async t => {
  const { controller, sent, win, guest, register, IPC_CHANNELS } = await fixture(t)
  win.isFocused = () => false
  controller.beginAgentAction('open', { threadId: 'one' }, { ownerKey, deferLock: true })
  const pending = controller.open(ownerKey, url, { reveal: true })
  await new Promise(resolve => setImmediate(resolve))
  const { requestId, reveal } = sent.find(e => e.channel === IPC_CHANNELS.BROWSER_OPEN_REQUEST).payload
  assert.ok(requestId && !reveal)
  const manual = guest()
  const agent = guest()
  register(manual, 'manual')
  controller.activateView('manual')
  const result = register(agent, requestId)
  assert.equal((await pending).tabId, requestId)
  assert.equal(result.agentControl?.locked, true)
  assert.equal(controller.isContentsAgentLocked(manual.id), false)
  await controller.revealTab(ownerKey)
  const reveals = () => sent.filter(e => e.channel === IPC_CHANNELS.BROWSER_REVEAL_REQUEST)
  assert.equal(reveals().length, 0)
  win.isFocused = () => true
  assert.equal(manual.open({ url }).action, 'allow')
  await controller.revealTab(ownerKey)
  assert.equal(reveals()[0].payload.tabId, requestId)
})

test('background downloads are recorded as cancelled without showing a native save sheet', async t => {
  const { win, controller, guest, register, load, electron } = await fixture(t)
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-download-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  electron.app.getPath = () => dir
  const session = new EventEmitter()
  session.registerPreloadScript = () => {}
  electron.session.fromPartition = () => session
  const { configureBrowserSession } = await load('/src/main/browser/browser-session.ts')
  const downloads = configureBrowserSession({ interactiveWindow: page => controller.interactiveWindow(page) })
  const page = guest()
  register(page, 'active')
  controller.activateView('active')
  const event = { preventDefault: t.mock.fn() }
  const item = Object.assign(new EventEmitter(), {
    getFilename: () => 'report.txt', getURL: () => url, setSaveDialogOptions: t.mock.fn()
  })
  win.isFocused = () => false
  session.emit('will-download', event, item, page)
  assert.equal(event.preventDefault.mock.callCount(), 1)
  assert.equal(item.setSaveDialogOptions.mock.callCount(), 0)
  assert.equal(downloads.list()[0].state, 'cancelled')
  win.isFocused = () => true
  session.emit('will-download', event, item, page)
  assert.equal(item.setSaveDialogOptions.mock.callCount(), 1)
  assert.equal(downloads.list()[0].state, 'progressing')
})

test('macOS passkey choices use only the requesting foreground page', {
  skip: process.platform !== 'darwin'
}, async t => {
  const { load, electron, win, controller, guest, register } = await fixture(t)
  const { configureBrowserWebAuthn } = await load('/src/main/browser/browser-webauthn.ts')
  const session = new EventEmitter()
  const page = guest()
  register(page, 'active')
  controller.activateView('active')
  electron.app.configureWebAuthn = () => {}
  electron.webContents.fromFrame = frame => frame.page
  electron.dialog.showMessageBox = t.mock.fn(async parent => {
    assert.equal(parent, win)
    return { response: 1 }
  })
  configureBrowserWebAuthn(session, contents => controller.interactiveWindow(contents))
  const accounts = [{ credentialId: 'first' }, { credentialId: 'second' }]
  const choose = frame => new Promise(resolve => {
    session.emit('select-webauthn-account', {}, { frame, accounts, relyingPartyId: 'example.invalid' }, resolve)
  })
  win.isFocused = () => false
  assert.equal(await choose({ page }), null)
  win.isFocused = () => true
  assert.equal(await choose(null), null)
  controller.beginAgentAction('click', { threadId: 'one' }, { ownerKey, tabId: 'active' })
  assert.equal(await choose({ page }), null)
  assert.equal(electron.dialog.showMessageBox.mock.callCount(), 0)
  controller.releaseAgentControlForThread('one')
  assert.equal(await choose({ page }), 'second')
  assert.equal(electron.dialog.showMessageBox.mock.callCount(), 1)
})

test('only a foreground guest can ask the host to present a web dialog', async t => {
  const { win, guest, register, controller, electron, load } = await fixture(t)
  const { BROWSER_DIALOG_CHANNEL } = await load('/src/shared/browser-dialog.ts')
  const prefs = {}
  win.webContents.emit('will-attach-webview', {}, prefs)
  assert.equal(prefs.disableDialogs, true)
  assert.equal(prefs.preload, 'guard.cjs')
  const page = guest()
  const ask = (senderFrame = page.mainFrame) => new Promise(resolve => {
    page.ipc.emit(BROWSER_DIALOG_CHANNEL, {
      senderFrame, set returnValue(value) { resolve(value) }
    }, 'confirm', 'Hello')
  })
  electron.dialog.showMessageBox = t.mock.fn(async (parent, options) => {
    assert.equal(parent, win)
    assert.equal(options.message, page.mainFrame.origin)
    return { response: 0 }
  })
  assert.equal(await ask(), false)
  register(page, 'manual')
  controller.activateView('manual')
  assert.equal(await ask({}), false)
  win.isFocused = () => false
  assert.equal(await ask(), false)
  win.isFocused = () => true
  controller.beginAgentAction('click', { threadId: 'one' }, { ownerKey, tabId: 'manual' })
  assert.equal(await ask(), false)
  controller.releaseAgentControlForThread('one')
  assert.equal(await ask(), true)
  assert.equal(electron.dialog.showMessageBox.mock.callCount(), 1)
})
