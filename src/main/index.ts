import { join } from 'node:path'
import { app, BrowserWindow, Menu, nativeTheme, shell } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { ThemeMode } from '@shared/types'
import { AgentRuntime } from './agent/runtime'
import { SubAgentManager } from './agent/subagent-manager'
import { BrowserController } from './browser/browser-controller'
import { GGTermDatabase } from './db/database'
import { registerIpcHandlers } from './ipc/handlers'
import { LocalShellManager } from './local/local-shell-manager'
import { SshManager } from './ssh/ssh-manager'

let mainWindow: BrowserWindow | null = null
let db: GGTermDatabase | null = null
let runtime: AgentRuntime | null = null
let subAgentManager: SubAgentManager | null = null
let browserController: BrowserController | null = null
const sshManager = new SshManager()
const localShellManager = new LocalShellManager()

function createMainWindow(theme: ThemeMode): BrowserWindow {
  nativeTheme.themeSource = theme

  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 480,
    minHeight: 560,
    show: false,
    title: 'GGTerm2.0',
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1C1C1F' : '#FFFFFF',
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 12 } : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      plugins: true
    }
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  win.on('maximize', () => {
    win.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, true)
  })

  win.on('unmaximize', () => {
    win.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, false)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(() => {
  if (app.isPackaged && process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
  }

  const dbPath = join(app.getPath('userData'), 'ggterm2.db')
  db = new GGTermDatabase(dbPath)
  browserController = new BrowserController(() => mainWindow)
  subAgentManager = new SubAgentManager(db)
  runtime = new AgentRuntime(db, sshManager, localShellManager, browserController, subAgentManager)

  registerIpcHandlers(
    db,
    runtime,
    subAgentManager,
    sshManager,
    localShellManager,
    browserController,
    () => mainWindow
  )
  mainWindow = createMainWindow(db.getSettings().theme)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && db) {
      mainWindow = createMainWindow(db.getSettings().theme)
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  subAgentManager?.disposeAll()
  runtime?.dispose()
  localShellManager.disposeAll()
  sshManager.disposeAll()
  db?.close()
})
