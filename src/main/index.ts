import { translate } from '@shared/i18n'
import { join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { release as osRelease } from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  shell
} from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { resolveBrowserShortcut } from '@shared/browser-shortcuts'
import { configureModelsDevCatalog } from '@shared/model-catalog'
import type { AppSettings, ThemePreset } from '@shared/types'
import { setLanguage } from '@shared/i18n'
import { installMacApplicationMenu } from './application-menu'
import { AgentRuntime } from './agent/runtime'
import { SubAgentManager } from './agent/subagent-manager'
import { BrowserController } from './browser/browser-controller'
import { configureBrowserSession } from './browser/browser-session'
import { GGTermDatabase } from './db/database'
import { registerIpcHandlers } from './ipc/handlers'
import { LocalShellManager } from './local/local-shell-manager'
import { runStorageMaintenance } from './local/storage-maintenance'
import {
  migrateCurrentUserData,
  recordEmptyTargetDatabaseBaseline
} from './local/user-data-migration'
import { McpClientManager } from './plugins/mcp-client-manager'
import { McpGatewayServer } from './plugins/mcp-gateway'
import { seedBuiltinSkills } from './plugins/skills'
import type { UnifiedExecSessionView } from './shell/types'
import { collectBackgroundTasks } from './shell/background-tasks'
import { PortForwardManager } from './ssh/port-forward-manager'
import { SshManager } from './ssh/ssh-manager'
import { initializeAppUpdater } from './update/app-updater'

const APP_NAME = 'GGTerm2'
const APP_ID = 'com.estamelgg.ggterm2'
const applicationDataDir = app.getPath('appData')
const userDataRoot = join(applicationDataDir, APP_NAME)

mkdirSync(userDataRoot, { recursive: true })
process.title = APP_NAME
app.setName(APP_NAME)
app.setPath('userData', userDataRoot)
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID)
}

let mainWindow: BrowserWindow | null = null
let db: GGTermDatabase | null = null
let runtime: AgentRuntime | null = null
let subAgentManager: SubAgentManager | null = null
let browserController: BrowserController | null = null
let mcpClientManager: McpClientManager | null = null
let mcpGateway: McpGatewayServer | null = null
let isQuitting = false
const sshManager = new SshManager()
const localShellManager = new LocalShellManager()
const portForwardManager = new PortForwardManager(
  (host, options) => sshManager.openDedicatedClient(host, options, options.timeoutMs),
  {
    save: (rule) => db?.savePortForward(rule),
    delete: (forwardId) => db?.deletePortForward(forwardId)
  }
)
const repaintTimers = new WeakMap<BrowserWindow, ReturnType<typeof setTimeout>>()

function invalidateWindowSurface(win: BrowserWindow, reason: string): void {
  if (win.isDestroyed() || win.webContents.isDestroyed() || !win.isVisible()) return
  win.webContents.invalidate()
  if (reason !== 'window-focus') {
    console.info(`[window] invalidated renderer surface after ${reason}`)
  }
}

function scheduleWindowRepaint(win: BrowserWindow, reason: string): void {
  if (win.isDestroyed() || win.webContents.isDestroyed() || !win.isVisible()) return
  const existing = repaintTimers.get(win)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    repaintTimers.delete(win)
    invalidateWindowSurface(win, reason)
  }, 150)
  repaintTimers.set(win, timer)
}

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

function resolveAppIconPath(): string | null {
  const candidates = [
    join(__dirname, '../../build/icon.png'),
    join(process.resourcesPath, 'icon.png')
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

const WINDOW_BG_BY_THEME: Record<'light' | 'dark', Record<ThemePreset, string>> = {
  light: {
    default: '#ffffff',
    graphite: '#f7f7f8',
    warm: '#fbf8f2',
    ocean: '#f7fafc'
  },
  dark: {
    default: '#1c1c1f',
    graphite: '#18181b',
    warm: '#201d19',
    ocean: '#141c22'
  }
}

function resolveWindowBackground(
  resolvedTheme: 'light' | 'dark',
  themePreset: ThemePreset
): string {
  return WINDOW_BG_BY_THEME[resolvedTheme][themePreset] ?? WINDOW_BG_BY_THEME[resolvedTheme].default
}

function supportsWindowsAcrylic(): boolean {
  if (process.platform !== 'win32') return false
  const build = Number(osRelease().split('.')[2] ?? 0)
  return Number.isFinite(build) && build >= 22621
}

function createMainWindow(
  appearance: Pick<AppSettings, 'theme' | 'themePreset' | 'language'>
): BrowserWindow {
  nativeTheme.themeSource = appearance.theme
  const resolvedTheme: 'light' | 'dark' = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  const iconPath = resolveAppIconPath()
  const backgroundColor = resolveWindowBackground(resolvedTheme, appearance.themePreset)
  const isMac = process.platform === 'darwin'
  const useWindowsAcrylic = supportsWindowsAcrylic()

  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 480,
    minHeight: 560,
    show: false,
    title: APP_NAME,
    icon: process.platform === 'darwin' ? undefined : (iconPath ?? undefined),
    autoHideMenuBar: true,
    ...(isMac
      ? {
          backgroundColor: '#00000000',
          vibrancy: 'under-window' as const,
          visualEffectState: 'active' as const,
          acceptFirstMouse: true
        }
      : useWindowsAcrylic
        ? {
            backgroundColor: '#00000000',
            backgroundMaterial: 'acrylic' as const
          }
      : {
          backgroundColor
        }),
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
    scheduleWindowRepaint(win, 'ready-to-show')
  })

  win.on('show', () => scheduleWindowRepaint(win, 'window-show'))
  win.on('focus', () => scheduleWindowRepaint(win, 'window-focus'))
  win.on('restore', () => scheduleWindowRepaint(win, 'window-restore'))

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
    guestContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      if (browserController?.isContentsAgentLocked(guestContents.id)) return
      const action = resolveBrowserShortcut(
        {
          key: input.key,
          metaKey: input.meta,
          ctrlKey: input.control,
          altKey: input.alt,
          shiftKey: input.shift
        },
        process.platform
      )
      if (!action) return
      event.preventDefault()
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.BROWSER_SHORTCUT, {
          webContentsId: guestContents.id,
          action
        })
      }
    })
  })

  let windowClosed = false
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null
  let unresponsiveTimer: ReturnType<typeof setTimeout> | null = null
  const recoveryAttempts: number[] = []

  const clearRecoveryTimers = () => {
    if (recoveryTimer) {
      clearTimeout(recoveryTimer)
      recoveryTimer = null
    }
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer)
      unresponsiveTimer = null
    }
    const repaintTimer = repaintTimers.get(win)
    if (repaintTimer) {
      clearTimeout(repaintTimer)
      repaintTimers.delete(win)
    }
  }

  const hasRecoveryBudget = () => {
    const now = Date.now()
    while (recoveryAttempts[0] !== undefined && now - recoveryAttempts[0] >= 60_000) {
      recoveryAttempts.shift()
    }
    return recoveryAttempts.length < 3
  }

  const reloadRenderer = (reason: string) => {
    if (
      windowClosed ||
      isQuitting ||
      win.isDestroyed() ||
      win.webContents.isDestroyed()
    ) {
      return
    }
    if (!hasRecoveryBudget()) {
      console.error(`[window] renderer recovery suppressed after repeated failures: ${reason}`)
      return
    }
    recoveryAttempts.push(Date.now())
    console.warn(`[window] reloading renderer after ${reason}`)
    if (recoveryTimer) clearTimeout(recoveryTimer)
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      if (
        windowClosed ||
        isQuitting ||
        win.isDestroyed() ||
        win.webContents.isDestroyed()
      ) {
        return
      }
      win.webContents.reload()
    }, 120)
  }

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[window] renderer process gone', details)
    if (details.reason !== 'clean-exit') {
      reloadRenderer(`render-process-gone:${details.reason}`)
    }
  })

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return
    console.error(
      `[window] main frame failed to load (${errorCode}): ${errorDescription} ${validatedURL}`
    )
    reloadRenderer(`did-fail-load:${errorCode}`)
  })

  win.webContents.on('unresponsive', () => {
    console.error('[window] renderer became unresponsive')
    if (unresponsiveTimer) clearTimeout(unresponsiveTimer)
    unresponsiveTimer = setTimeout(() => {
      unresponsiveTimer = null
      if (
        windowClosed ||
        isQuitting ||
        win.isDestroyed() ||
        win.webContents.isDestroyed() ||
        !hasRecoveryBudget()
      ) {
        return
      }
      console.warn('[window] forcefully terminating unresponsive renderer for recovery')
      win.webContents.forcefullyCrashRenderer()
    }, 10_000)
  })

  win.webContents.on('responsive', () => {
    console.info('[window] renderer responsive again')
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer)
      unresponsiveTimer = null
    }
  })

  win.on('close', () => {
    windowClosed = true
    clearRecoveryTimers()
  })
  win.on('closed', () => {
    windowClosed = true
    clearRecoveryTimers()
    if (mainWindow === win) mainWindow = null
  })

  const query: Record<string, string> = {
    initialTheme: appearance.theme,
    resolvedTheme,
    themePreset: appearance.themePreset,
    language: appearance.language
  }

  if (process.env.ELECTRON_RENDERER_URL) {
    const devUrl = new URL(process.env.ELECTRON_RENDERER_URL)
    for (const [k, v] of Object.entries(query)) {
      devUrl.searchParams.set(k, v)
    }
    void win.loadURL(devUrl.toString())
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query })
  }

  return win
}

app.whenReady().then(async () => {
  try {
    await migrateCurrentUserData({
      appDataDir: applicationDataDir,
      targetDir: userDataRoot,
      now: () => new Date()
    })
  } catch (error) {
    console.error('[user-data-migration] Unexpected migration failure:', error)
  }

  if (app.isPackaged && process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
  }

  const browserDownloads = configureBrowserSession({
    shouldTrustCertificateHost: (hostname) =>
      browserController?.shouldTrustCertificateHost(hostname) ?? false
  })
  if (process.platform === 'darwin' && app.dock) {
    const iconPath = resolveAppIconPath()
    const dockIcon = iconPath ? nativeImage.createFromPath(iconPath) : null
    if (dockIcon && !dockIcon.isEmpty()) {
      app.dock.setIcon(dockIcon)
    }
  }

  const dbPath = join(app.getPath('userData'), 'ggterm2.v2.db')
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
  const targetDbExistedBeforeOpen = existsSync(dbPath)
  db = new GGTermDatabase(dbPath)
  setLanguage(db.getSettings().language)
  if (process.platform === 'darwin') {
    installMacApplicationMenu((action) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.APP_MENU_ACTION, action)
      }
    })
  }
  const legacyAssetDbPath = join(app.getPath('userData'), 'ggterm2.db')
  if (legacyAssetDbPath !== dbPath) {
    const migration = db.migrateLegacyAssetsIfNeeded(legacyAssetDbPath)
    if (!migration.skipped) {
      console.info(
        `Migrated legacy assets: ${migration.folders} folders, ${migration.hosts} hosts, ${migration.projects} projects`
      )
    }
  }
  const runMaintenance = () => {
    if (!db) return
    try {
      runStorageMaintenance(db)
    } catch (error) {
      console.warn('Storage maintenance failed', error)
    }
  }
  const maintenanceInitTimer = setTimeout(runMaintenance, 2500)
  maintenanceInitTimer.unref?.()
  const maintenanceTimer = setInterval(runMaintenance, 6 * 60 * 60 * 1000)
  maintenanceTimer.unref?.()
  app.on('before-quit', () => {
    clearTimeout(maintenanceInitTimer)
    clearInterval(maintenanceTimer)
  })
  const persistExecSession = (view: UnifiedExecSessionView, threadId?: string) => {
    db?.saveExecSessionSnapshot({ ...view, threadId })
    if (view.backgroundTask && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(
        IPC_CHANNELS.BACKGROUND_TASKS_UPDATE,
        collectBackgroundTasks(
          [...sshManager.listExecSessions(), ...localShellManager.listExecSessions()],
          db?.listBackgroundTaskSnapshots() ?? []
        )
      )
    }
    if (!view.running) {
      const status =
        view.state === 'exited'
          ? 'completed'
          : view.state === 'terminated'
            ? 'cancelled'
            : 'failed'
      const transcriptTail = view.transcript.trim().slice(-240)
      const updated = db?.completeAuditLogForExecSession(view.sessionId, {
        status,
        ...(view.exitCode !== null ? { exitCode: view.exitCode } : {}),
        outputPreview:
          transcriptTail ||
          (view.state === 'exited'
            ? translate("命令已结束（exit {0}）", { 0: view.exitCode ?? 'unknown' })
            : view.state === 'terminated'
              ? translate("命令已终止")
              : translate("命令执行失败"))
      })
      if (updated && mainWindow && !mainWindow.isDestroyed()) {
        const { output: _output, outputCompressed: _outputCompressed, ...uiEntry } = updated
        mainWindow.webContents.send(IPC_CHANNELS.AUDIT_LOG_UPDATE, uiEntry)
      }
    }
  }
  sshManager.setExecSessionObserver(persistExecSession)
  localShellManager.setExecSessionObserver(persistExecSession)
  await seedBuiltinSkills(db)
  if (!targetDbExistedBeforeOpen) {
    recordEmptyTargetDatabaseBaseline({ targetDir: app.getPath('userData') })
  }
  browserController = new BrowserController(() => mainWindow)
  mcpClientManager = new McpClientManager(() => db!.getSettings().mcpClients)
  subAgentManager = new SubAgentManager(db, mcpClientManager)
  runtime = new AgentRuntime(
    db,
    sshManager,
    localShellManager,
    browserController,
    subAgentManager,
    mcpClientManager,
    portForwardManager
  )
  mcpGateway = new McpGatewayServer(db, sshManager, portForwardManager)

  const disposeIpc = registerIpcHandlers(
    db,
    runtime,
    subAgentManager,
    sshManager,
    localShellManager,
    browserController,
    browserDownloads,
    () => mainWindow,
    mcpClientManager,
    mcpGateway,
    portForwardManager
  )
  app.once('before-quit', disposeIpc)
  portForwardManager.subscribe((event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.PORT_FORWARD_UPDATE, event)
    }
  })
  const savedForwards = db.listPortForwards()
  if (savedForwards.length > 0) {
    portForwardManager.restore(savedForwards, db.listHosts())
  }
  void mcpGateway.restart(db.getSettings().mcpGateway)
  app.on('certificate-error', (event, _contents, url, _error, _certificate, callback) => {
    if (browserController?.shouldTrustCertificate(url)) {
      event.preventDefault()
      callback(true)
    }
  })
  mainWindow = createMainWindow(db.getSettings())
  initializeAppUpdater()

  const repaintAllWindows = (reason: string) => {
    for (const win of BrowserWindow.getAllWindows()) {
      scheduleWindowRepaint(win, reason)
    }
  }
  powerMonitor.on('resume', () => repaintAllWindows('system-resume'))
  powerMonitor.on('unlock-screen', () => repaintAllWindows('screen-unlock'))
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    console.error('[app] child process gone', details)
    if (details.type === 'GPU') {
      repaintAllWindows(`gpu-process-${details.reason}`)
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && db) {
      mainWindow = createMainWindow(db.getSettings())
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  isQuitting = true
  subAgentManager?.disposeAll()
  runtime?.dispose()
  void mcpGateway?.dispose()
  void mcpClientManager?.disposeAll()
  localShellManager.disposeAll()
  portForwardManager.disposeAll()
  sshManager.disposeAll()
  db?.close()
})
