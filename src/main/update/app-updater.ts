import { translate } from '@shared/i18n'
import { createRequire } from 'node:module'
import { app } from 'electron'
import type {
  AppUpdater,
  Logger,
  ProgressInfo,
  UpdateInfo
} from 'electron-updater'
import {
  APP_UPDATE_REPOSITORY,
  getFriendlyUpdateError,
  getUpdateReleaseUrl,
  type AppUpdateCheckOptions,
  type AppUpdateInstallResult,
  type AppUpdateState
} from '@shared/update'

const nodeRequire = createRequire(import.meta.url)

let updater: AppUpdater | null = null
let updaterConfigured = false
let checkInFlight: Promise<AppUpdateState> | null = null
let downloadInFlight: Promise<AppUpdateState> | null = null
let activeCheckSilent = false
let autoCheckTimer: NodeJS.Timeout | null = null

const listeners = new Set<(state: AppUpdateState) => void>()

let state: AppUpdateState = {
  status: 'idle',
  currentVersion: app.getVersion()
}

function currentVersion(): string {
  return app.getVersion()
}

function cloneState(value: AppUpdateState): AppUpdateState {
  return {
    ...value,
    ...(value.progress ? { progress: { ...value.progress } } : {})
  }
}

function setState(next: AppUpdateState): AppUpdateState {
  state = cloneState(next)
  for (const listener of listeners) {
    listener(cloneState(state))
  }
  return state
}

function getUpdaterInstance(): AppUpdater {
  if (!updater) {
    const module = nodeRequire('electron-updater') as typeof import('electron-updater')
    updater = module.autoUpdater
  }
  return updater
}

function getUnsupportedReason(): string | null {
  if (!app.isPackaged) {
    return translate("开发模式下不支持自动更新，请使用打包发布版本。")
  }
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    return translate("当前平台暂不支持自动更新。")
  }
  return null
}

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

function buildInfoState(
  status: 'available' | 'downloaded',
  info: UpdateInfo
): AppUpdateState {
  return {
    status,
    currentVersion: currentVersion(),
    availableVersion: info.version,
    ...(info.releaseName ? { releaseName: info.releaseName } : {}),
    ...(info.releaseDate ? { releaseDate: info.releaseDate } : {}),
    releaseUrl: getUpdateReleaseUrl(info.version),
    checkedAt: Date.now()
  }
}

function buildErrorState(error: unknown): AppUpdateState {
  const message = getErrorMessage(error)
  return {
    ...state,
    status: 'error',
    currentVersion: currentVersion(),
    progress: undefined,
    error: getFriendlyUpdateError(message, getErrorCode(error)),
    checkedAt: Date.now()
  }
}

function configureUpdater(): AppUpdater {
  const instance = getUpdaterInstance()
  if (updaterConfigured) return instance
  updaterConfigured = true

  instance.autoDownload = false
  instance.autoInstallOnAppQuit = true
  instance.allowPrerelease = false
  instance.allowDowngrade = false
  instance.fullChangelog = false
  instance.disableDifferentialDownload = process.platform === 'darwin'

  const logger: Logger = {
    info: (message) => console.info('[auto-update]', message),
    warn: (message) => console.warn('[auto-update]', message),
    error: (message) => console.error('[auto-update]', message),
    debug: (message) => console.debug('[auto-update]', message)
  }
  instance.logger = logger
  instance.setFeedURL({
    provider: 'github',
    owner: APP_UPDATE_REPOSITORY.owner,
    repo: APP_UPDATE_REPOSITORY.repo,
    releaseType: 'release'
  })

  instance.on('checking-for-update', () => {
    setState({
      status: 'checking',
      currentVersion: currentVersion(),
      checkedAt: Date.now()
    })
  })

  instance.on('update-available', (info: UpdateInfo) => {
    setState(buildInfoState('available', info))
  })

  instance.on('update-not-available', () => {
    setState({
      status: 'not-available',
      currentVersion: currentVersion(),
      checkedAt: Date.now()
    })
  })

  instance.on('download-progress', (progress: ProgressInfo) => {
    setState({
      ...state,
      status: 'downloading',
      currentVersion: currentVersion(),
      error: undefined,
      progress: {
        percent: Math.max(0, Math.min(100, progress.percent)),
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond
      }
    })
  })

  instance.on('update-downloaded', (info: UpdateInfo) => {
    setState(buildInfoState('downloaded', info))
  })

  instance.on('error', (error: Error) => {
    console.error('[auto-update] updater error', error)
    if (activeCheckSilent && state.status === 'checking') return
    setState(buildErrorState(error))
  })

  return instance
}

export function getAppUpdateState(): AppUpdateState {
  return cloneState(state)
}

export function subscribeAppUpdateState(
  listener: (state: AppUpdateState) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function checkForAppUpdate(
  options: AppUpdateCheckOptions = {}
): Promise<AppUpdateState> {
  const silent = Boolean(options.silent)
  const unsupported = getUnsupportedReason()
  if (unsupported) {
    const next: AppUpdateState = {
      status: 'unsupported',
      currentVersion: currentVersion(),
      error: unsupported,
      checkedAt: Date.now()
    }
    return silent ? getAppUpdateState() : setState(next)
  }
  if (state.status === 'downloading' || state.status === 'downloaded') {
    return getAppUpdateState()
  }
  if (checkInFlight) {
    if (!silent) activeCheckSilent = false
    return checkInFlight
  }

  const instance = configureUpdater()
  const previousState = getAppUpdateState()
  activeCheckSilent = silent
  setState({
    status: 'checking',
    currentVersion: currentVersion(),
    checkedAt: Date.now()
  })

  checkInFlight = instance
    .checkForUpdates()
    .then((result) => {
      if (!result) {
        return setState({
          status: 'unsupported',
          currentVersion: currentVersion(),
          error: translate("当前环境无法使用自动更新。"),
          checkedAt: Date.now()
        })
      }
      return getAppUpdateState()
    })
    .catch((error) => {
      console.error('[auto-update] check failed', error)
      if (activeCheckSilent) {
        return setState(previousState)
      }
      return state.status === 'error' ? getAppUpdateState() : setState(buildErrorState(error))
    })
    .finally(() => {
      checkInFlight = null
      activeCheckSilent = false
    })

  return checkInFlight
}

export async function downloadAppUpdate(): Promise<AppUpdateState> {
  const unsupported = getUnsupportedReason()
  if (unsupported) {
    return setState({
      status: 'unsupported',
      currentVersion: currentVersion(),
      error: unsupported,
      checkedAt: Date.now()
    })
  }
  if (state.status === 'downloaded') return getAppUpdateState()
  if (state.status === 'downloading' && downloadInFlight) return downloadInFlight
  if (
    state.status !== 'available' &&
    !(state.status === 'error' && state.availableVersion)
  ) {
    const checked = await checkForAppUpdate()
    if (checked.status !== 'available') return checked
  }

  const instance = configureUpdater()
  setState({
    ...state,
    status: 'downloading',
    currentVersion: currentVersion(),
    progress: undefined,
    error: undefined
  })

  downloadInFlight = instance
    .downloadUpdate()
    .then(() => getAppUpdateState())
    .catch((error) => {
      console.error('[auto-update] download failed', error)
      return state.status === 'error' ? getAppUpdateState() : setState(buildErrorState(error))
    })
    .finally(() => {
      downloadInFlight = null
    })

  return downloadInFlight
}

export function installAppUpdate(): AppUpdateInstallResult {
  const unsupported = getUnsupportedReason()
  if (unsupported) return { ok: false, error: unsupported }
  if (state.status !== 'downloaded') {
    return { ok: false, error: translate("更新尚未下载完成") }
  }
  const instance = configureUpdater()
  setImmediate(() => {
    try {
      instance.quitAndInstall(false, true)
    } catch (error) {
      console.error('[auto-update] install failed', error)
    }
  })
  return { ok: true }
}

export function initializeAppUpdater(): void {
  if (!app.isPackaged) return
  if (getUnsupportedReason()) return
  try {
    configureUpdater()
  } catch (error) {
    console.error('[auto-update] failed to initialize', error)
    return
  }
  if (autoCheckTimer) return
  autoCheckTimer = setTimeout(() => {
    autoCheckTimer = null
    void checkForAppUpdate({ silent: true })
  }, 5_000)
  autoCheckTimer.unref?.()
}
