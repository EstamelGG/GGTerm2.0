import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, net, shell } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { configureModelsDevCatalog } from '@shared/model-catalog'
import type { ThemeMode } from '@shared/types'
import { installMacWindowDrag } from './window-drag'
import { installMacApplicationMenu } from './application-menu'
import { AgentRuntime } from './agent/runtime'
import { SubAgentManager } from './agent/subagent-manager'
import { BrowserController } from './browser/browser-controller'
import { configureBrowserSession } from './browser/browser-session'
import { GGTermDatabase } from './db/database'
import { registerIpcHandlers } from './ipc/handlers'
import { LocalShellManager } from './local/local-shell-manager'
import { McpClientManager } from './plugins/mcp-client-manager'
import { McpGatewayServer } from './plugins/mcp-gateway'
import { seedBuiltinSkills } from './plugins/skills'
import type { UnifiedExecSessionView } from './shell/types'
import { SshManager } from './ssh/ssh-manager'

let mainWindow: BrowserWindow | null = null
let db: GGTermDatabase | null = null
let runtime: AgentRuntime | null = null
let subAgentManager: SubAgentManager | null = null
let browserController: BrowserController | null = null
let mcpClientManager: McpClientManager | null = null
let mcpGateway: McpGatewayServer | null = null
const sshManager = new SshManager()
const localShellManager = new LocalShellManager()

const existingFeatures = app.commandLine.getSwitchValue('enable-features')
const chromiumFeatures = ['HttpsFirstBalancedModeAutoEnable', 'HttpsUpgrades']
const mergedFeatures = Array.from(
  new Set(
    [...(existingFeatures ? existingFeatures.split(',') : []), ...chromiumFeatures]
      .map((feature) => feature.trim())
      .filter(Boolean)
  )
)
if (mergedFeatures.length > 0) {
  app.commandLine.appendSwitch('enable-features', mergedFeatures.join(','))
}

if (process.platform === 'darwin') {
  process.title = 'GGTerm'
  const userDataPath = app.getPath('userData')
  app.setName('GGTerm')
  app.setPath('userData', userDataPath)
}

function resolveAppIconPath(): string | null {
  const candidates = [
    join(__dirname, '../../build/icon.png'),
    join(process.resourcesPath, 'icon.png')
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

function createMainWindow(theme: ThemeMode): BrowserWindow {
  nativeTheme.themeSource = theme
  const iconPath = resolveAppIconPath()

  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 480,
    minHeight: 560,
    show: false,
    title: 'GGTerm2.0',
    icon: process.platform === 'darwin' ? undefined : (iconPath ?? undefined),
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

  if (process.platform === 'darwin') installMacWindowDrag(win)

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

  win.webContents.on('will-attach-webview', (_event, webPreferences) => {
    webPreferences.preload = join(__dirname, '../preload/webview-guard.cjs')
  })

  win.webContents.on('did-attach-webview', (_event, guestContents) => {
    // Defense-in-depth alongside webview-guard preload: neutralize window.focus()
    // after navigation and blur the guest if it steals focus while locked or unfocused.
    const neutralizeWindowFocus = () => {
      if (guestContents.isDestroyed()) return
      void guestContents
        .executeJavaScript('window.focus = () => {};', false)
        .catch(() => {})
    }
    const blurIfUnfocusedOrLocked = () => {
      if (win.isDestroyed() || guestContents.isDestroyed()) return
      const shouldBlockFocus =
        !win.isFocused() ||
        Boolean(browserController?.isContentsAgentLocked(guestContents.id)) ||
        Boolean(browserController?.hasPendingAgentOpen())
      if (shouldBlockFocus) {
        win.blurWebView()
      }
    }
    guestContents.on('dom-ready', () => {
      neutralizeWindowFocus()
      blurIfUnfocusedOrLocked()
    })
    guestContents.on('did-finish-load', blurIfUnfocusedOrLocked)
    guestContents.on('focus', blurIfUnfocusedOrLocked)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(async () => {
  if (app.isPackaged && process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
  }
  if (process.platform === 'darwin') {
    installMacApplicationMenu((action) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.APP_MENU_ACTION, action)
      }
    })
  }

  const browserDownloads = configureBrowserSession()
  if (process.platform === 'darwin' && app.dock) {
    const iconPath = resolveAppIconPath()
    const dockIcon = iconPath ? nativeImage.createFromPath(iconPath) : null
    if (dockIcon && !dockIcon.isEmpty()) {
      app.dock.setIcon(dockIcon)
    }
  }

  const dbPath = join(app.getPath('userData'), 'ggterm2.db')
  const modelsCatalogCachePath = join(app.getPath('userData'), 'models-dev-catalog.json.gz')
  configureModelsDevCatalog({
    fetcher: (input, init) => net.fetch(input, init),
    cache: {
      read: async () => {
        const compressed = await readFile(modelsCatalogCachePath)
        return JSON.parse(gunzipSync(compressed).toString('utf8')) as unknown
      },
      write: async (payload) => {
        const temporaryPath = `${modelsCatalogCachePath}.${process.pid}.${Date.now()}.tmp`
        await writeFile(temporaryPath, gzipSync(Buffer.from(JSON.stringify(payload), 'utf8')))
        await rename(temporaryPath, modelsCatalogCachePath)
      }
    }
  })
  db = new GGTermDatabase(dbPath)
  const persistExecSession = (view: UnifiedExecSessionView, threadId?: string) => {
    db?.saveExecSessionSnapshot({ ...view, threadId })
  }
  sshManager.setExecSessionObserver(persistExecSession)
  localShellManager.setExecSessionObserver(persistExecSession)
  await seedBuiltinSkills(db)
  browserController = new BrowserController(() => mainWindow)
  mcpClientManager = new McpClientManager(() => db!.getSettings().mcpClients)
  subAgentManager = new SubAgentManager(db, mcpClientManager)
  runtime = new AgentRuntime(
    db,
    sshManager,
    localShellManager,
    browserController,
    subAgentManager,
    mcpClientManager
  )
  mcpGateway = new McpGatewayServer(db, sshManager)

  registerIpcHandlers(
    db,
    runtime,
    subAgentManager,
    sshManager,
    localShellManager,
    browserController,
    browserDownloads,
    () => mainWindow,
    mcpClientManager,
    mcpGateway
  )
  void mcpGateway.restart(db.getSettings().mcpGateway)
  app.on('certificate-error', (event, contents, url, _error, _certificate, callback) => {
    if (browserController?.shouldTrustCertificate(contents.id, url)) {
      event.preventDefault()
      callback(true)
    }
  })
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
  void mcpGateway?.dispose()
  void mcpClientManager?.disposeAll()
  localShellManager.disposeAll()
  sshManager.disposeAll()
  db?.close()
})
