import { translate } from '@shared/i18n'
import type {
  AppUpdateCheckOptions,
  AppUpdateInstallResult,
  AppUpdateState
} from '@shared/update'
import { appVersion } from '../utils/app-metadata'
import { getBridge } from './bridge'

const INITIAL_SNAPSHOT: AppUpdateState = {
  status: 'idle',
  currentVersion: appVersion
}

let snapshot: AppUpdateState = INITIAL_SNAPSHOT
let started = false
const listeners = new Set<() => void>()

function setSnapshot(next: AppUpdateState): AppUpdateState {
  snapshot = next
  for (const listener of listeners) listener()
  return snapshot
}

function ensureStarted(): void {
  if (started) return
  started = true
  const bridge = getBridge()
  bridge.onAppUpdateState((state) => {
    setSnapshot(state)
  })
  void bridge
    .getAppUpdateState()
    .then((state) => {
      if (snapshot === INITIAL_SNAPSHOT) setSnapshot(state)
    })
    .catch(() => {
      // Keep the idle state if the main process is unavailable.
    })
}

function toRendererError(error: unknown): AppUpdateState {
  return setSnapshot({
    ...snapshot,
    status: 'error',
    error: error instanceof Error ? error.message : translate("检查更新失败，请稍后重试。"),
    checkedAt: Date.now()
  })
}

export function subscribeAppUpdate(listener: () => void): () => void {
  ensureStarted()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getAppUpdateSnapshot(): AppUpdateState {
  return snapshot
}

export async function checkForAppUpdate(
  options?: AppUpdateCheckOptions
): Promise<AppUpdateState> {
  ensureStarted()
  try {
    const next = await getBridge().checkForAppUpdate(options)
    return setSnapshot(next)
  } catch (error) {
    return toRendererError(error)
  }
}

export async function downloadAppUpdate(): Promise<AppUpdateState> {
  ensureStarted()
  try {
    const next = await getBridge().downloadAppUpdate()
    return setSnapshot(next)
  } catch (error) {
    return toRendererError(error)
  }
}

export async function installAppUpdate(): Promise<AppUpdateInstallResult> {
  try {
    return await getBridge().installAppUpdate()
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : translate("启动更新安装失败")
    }
  }
}
