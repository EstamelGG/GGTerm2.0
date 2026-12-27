// Use the built renderer and preload. Precompute responses to isolate transport
// and rendering from SQLite, host services, stored settings and model credentials.
const { app, BrowserWindow, ipcMain, session } = require('electron')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const [dir, out] = process.argv.slice(2)
const { channels, state, patch, all, one } = require(join(dir, 'data.json'))
app.on('window-all-closed', () => {})
app.dock?.hide()
ipcMain.handle(channels.APP_BOOTSTRAP, () => state)
ipcMain.handle(channels.WORKSPACE_CHANGES, (_, scopes) => {
  assert.equal(scopes.length, 1)
  if (scopes[0] === 'threadMetadata') return all
  assert.deepEqual(scopes[0], patch)
  return one
})
ipcMain.handle(channels.APP_UPDATE_GET_STATE, () => ({ status: 'idle' }))
ipcMain.handle(channels.WINDOW_IS_MAXIMIZED, () => false)
ipcMain.handle(channels.BACKGROUND_TASKS_LIST, () => [])
ipcMain.handle(channels.PORT_FORWARD_LIST, () => [])
ipcMain.handle(channels.BROWSER_DOWNLOADS_LIST, () => [])
ipcMain.handle(channels.CONTEXT_USAGE_GET, () => ({
  systemPromptTokens: 0, toolDefinitionTokens: 0, historySummaryTokens: 0, compactedMessageIds: []
}))

async function measure() {
  const window = new BrowserWindow({
    show: false, width: 1300, height: 840,
    webPreferences: { preload: join(out, 'preload/index.cjs'), backgroundThrottling: false, contextIsolation: true }
  })
  try {
    await window.loadFile(join(out, 'renderer/index.html'))
    const timings = await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      while (!document.body.innerText.includes('Fixture chat ')) {
        if (performance.now() > 7000) throw Error('Sidebar did not render ' + document.body.innerText.slice(0, 130))
        await frame()
      }
      await frame()
      await frame()
      const sidebarMs = performance.now()
      const ipcMs = { all: [], one: [] }
      for (let i = 0; i < 12; i++) {
        for (const key of i % 2 ? ['one', 'all'] : ['all', 'one']) {
          const scope = key === 'all' ? 'threadMetadata' : ${JSON.stringify(patch)}
          const start = performance.now()
          const value = await window.ggterm.getWorkspaceChanges([scope])
          const elapsed = performance.now() - start
          if ((value.threads ?? value.threadPatch.threads).length !== (key === 'all' ? 1000 : 1)) throw Error('invalid response')
          if (i >= 2) ipcMs[key].push(elapsed)
        }
      }
      return { sidebarMs, ipcMs }
    })()`)
    // Send the real change notification through preload and wait for a visible title.
    const row = one.threadPatch.threads[0]
    const original = row.title
    row.title = 'Updated fixture chat'
    window.webContents.send(channels.DATA_CHANGED, patch)
    await window.webContents.executeJavaScript(`(async () => {
      const deadline = performance.now() + 3000
      while (!document.body.innerText.includes('Updated fixture chat')) {
        if (performance.now() > deadline) throw Error('No scoped title update')
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
    })()`)
    row.title = original
    return timings
  } finally {
    window.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] },
    (_, callback) => callback({ cancel: true }))
  const runs = []
  for (let i = 0; i < 5; i++) runs.push(await measure())
  const median = values => {
    values.sort((a, b) => a - b)
    return +((values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2).toFixed(3)
  }
  console.log(JSON.stringify({
    electron: process.versions.electron,
    sidebarMs: runs.map(r => +r.sidebarMs.toFixed(2)),
    sidebarMedianMs: median(runs.map(r => r.sidebarMs)),
    allThreadsIpcMedianMs: median(runs.flatMap(r => r.ipcMs.all)),
    singleThreadIpcMedianMs: median(runs.flatMap(r => r.ipcMs.one))
  }))
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})
