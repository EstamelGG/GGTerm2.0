import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { app, BrowserWindow, dialog } from 'electron'
import { BrowserController } from '../../src/main/browser/browser-controller'
import { installBrowserWindowPolicy } from '../../src/main/browser/browser-popup-policy'
import { configureBrowserSession } from '../../src/main/browser/browser-session'
import { BROWSER_DIALOG_CHANNEL } from '../../src/shared/browser-dialog'
import { BROWSER_SESSION_PARTITION } from '../../src/shared/browser-url'

app.dock?.hide()
const preload = process.argv[2]
async function run() {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end(`<input autofocus id="field">
      <button id="link" onclick="window.open('/popup');this.textContent='clicked'">Open</button>
      <a id="blank" href="/popup" target="_blank">New window</a>
      <button id="close" onclick="window.close()">Close</button>
      <script>
        if (location.pathname === '/popup') {
          window.onbeforeunload = event => { event.preventDefault(); event.returnValue = 'stay' }
        }
        window.focus()
        document.querySelector('input').focus()
        if (location.pathname === '/first') window.open('/early')
      </script>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } })
  const host = win.webContents
  const browser = new BrowserController(() => win)
  const interactiveWindow = page => browser.interactiveWindow(page)
  configureBrowserSession({ interactiveWindow, dialogPreload: join(preload, 'browser-dialog.cjs') })
  installBrowserWindowPolicy(host, join(preload, 'webview-guard.cjs'), browser)
  await win.loadURL('data:text/html,<input id="composer"><div inert id="panel"></div>')
  win.showInactive()
  await host.executeJavaScript('document.querySelector("input").focus()')
  assert.equal(win.isFocused(), false)

  const events = []
  for (const name of ['focus', 'restore']) win.on(name, () => events.push(name))
  app.on('did-become-active', () => events.push('activate'))
  const windows = []
  app.on('browser-window-created', (_, popup) => {
    windows.push(popup)
    popup.on('show', () => events.push('popup'))
    popup.on('focus', () => events.push('popup-focus'))
  })
  dialog.showMessageBox = async () => { events.push('dialog'); return { response: 1 } }
  const attached = once(host, 'did-attach-webview')
  await host.executeJavaScript(`
    const guest = document.createElement('webview')
    guest.setAttribute('partition', ${JSON.stringify(BROWSER_SESSION_PARTITION)})
    guest.setAttribute('allowpopups', '')
    guest.src = '${base}/first'
    document.getElementById('panel').append(guest)
  `)
  const [, page] = await attached
  // The first inline script runs before renderer registration.
  if (page.isLoading() || page.getURL() !== base + '/first') await once(page, 'did-finish-load')
  const ownerKey = 'thread:one'
  browser.registerView({ tabId: 'page', webContentsId: page.id, sessionKey: 'one' })
  browser.activateView('page')
  browser.beginAgentAction('test', { threadId: 'one' }, { ownerKey, tabId: 'page' })
  assert.equal((await browser.inspect(ownerKey)).ok, true)
  assert.equal((await browser.typeText(ownerKey, { selector: '#field', text: 'demo' })).ok, true)
  assert.equal(await page.executeJavaScript('document.querySelector("input").value'), 'demo')
  assert.deepEqual(events, [])

  if (process.platform === 'darwin') {
    const minimized = once(win, 'minimize')
    win.minimize()
    await minimized
  }
  assert.equal((await browser.navigate(ownerKey, base + '/next')).ok, true)
  let requested = false
  page.ipc.once(BROWSER_DIALOG_CHANNEL, () => { requested = true })
  assert.equal(await page.executeJavaScript('confirm("background")'), false)
  assert.equal(requested, true, 'the built preload must route dialogs through the host')
  assert.equal(windows.length, 0)
  const click = await browser.click(ownerKey, { selector: '#link' })
  assert.equal(click.ok, true, click.error)
  assert.ok(click.popupTabId, 'click should return a popup ID: ' + JSON.stringify(click))
  assert.equal(windows.length, 1)
  assert.equal(windows[0].isVisible(), false)
  const pages = browser.listOpenPages(ownerKey)
  assert.equal(pages.find(p => p.tabId === click.popupTabId)?.openerTabId, 'page')
  assert.equal(browser.listOpenPages('thread:other').length, 0)
  assert.equal((await browser.inspect(ownerKey, { tabId: click.popupTabId })).ok, true)
  assert.equal(await page.executeJavaScript('document.querySelector("button").textContent'), 'clicked')
  const child = windows[0].webContents
  assert.equal(await child.executeJavaScript('!!window.opener'), true)
  assert.equal((await browser.typeText(ownerKey, {
    tabId: click.popupTabId, selector: '#field', text: 'child'
  })).ok, true)
  assert.equal(await child.executeJavaScript('document.querySelector("input").value'), 'child')
  assert.equal(await page.executeJavaScript('document.querySelector("input").value'), '')

  await child.executeJavaScript('document.body.click()', true)
  let blocked = false
  child.on('will-prevent-unload', () => { blocked = true })
  const closed = once(windows[0], 'closed')
  assert.equal(browser.closePopup(ownerKey, click.popupTabId).ok, true)
  await closed
  assert.ok(blocked, 'page should attempt to prevent closing')
  assert.equal(browser.listOpenPages(ownerKey).length, 1)
  assert.equal((await browser.inspect(ownerKey, { tabId: click.popupTabId })).ok, false)

  const blank = await browser.click(ownerKey, { tabId: 'page', selector: '#blank' })
  assert.ok(blank.popupTabId, JSON.stringify(blank))
  assert.equal(page.getURL(), base + '/next')
  const second = windows[1].webContents
  if (second.isLoading()) await once(second, 'did-finish-load')
  assert.equal(second.getURL(), base + '/popup')
  await second.executeJavaScript('document.body.click()', true)
  const scriptClosed = once(windows[1], 'closed')
  const closeClick = await browser.click(ownerKey, { tabId: blank.popupTabId, selector: '#close' })
  assert.ok(closeClick.ok, JSON.stringify(closeClick))
  await scriptClosed
  assert.equal(browser.listOpenPages(ownerKey).length, 1)

  const last = await browser.click(ownerKey, { tabId: 'page', selector: '#link' })
  assert.ok(last.popupTabId)
  const lastPage = windows[2].webContents
  if (lastPage.isLoading()) await once(lastPage, 'did-finish-load')
  await lastPage.executeJavaScript('document.body.click()', true)
  await wait(100)
  assert.deepEqual(events, [])
  assert.equal(await host.executeJavaScript('document.activeElement.id'), 'composer')
  assert.equal(win.isFocused(), false)
  if (process.platform === 'darwin') assert.equal(win.isMinimized(), true)
  server.close()
  app.once('before-quit', () => browser.destroyPopups())
  app.once('will-quit', () => {
    assert.ok(windows.every(popup => popup.isDestroyed()))
    console.log('Background popups stayed unfocused, were accessible by ID and closed on request and quit.')
  })
  app.quit()
}
app.whenReady().then(run).catch(error => {
  console.error(error)
  app.exit(1)
})
