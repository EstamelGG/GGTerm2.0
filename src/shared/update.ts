import { translate } from './i18n'
export const APP_UPDATE_REPOSITORY = {
  owner: 'EstamelGG',
  repo: 'GGTerm2.0'
} as const

export const APP_UPDATE_RELEASES_URL = `https://github.com/${APP_UPDATE_REPOSITORY.owner}/${APP_UPDATE_REPOSITORY.repo}/releases`

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'unsupported'

export interface AppUpdateProgress {
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
}

export interface AppUpdateState {
  status: AppUpdateStatus
  currentVersion: string
  availableVersion?: string
  releaseName?: string
  releaseDate?: string
  releaseUrl?: string
  progress?: AppUpdateProgress
  error?: string
  checkedAt?: number
}

export interface AppUpdateCheckOptions {
  silent?: boolean
}

export interface AppUpdateInstallResult {
  ok: boolean
  error?: string
}

export function getUpdateReleaseUrl(version: string): string {
  const normalized = version.trim().replace(/^v/i, '')
  return `${APP_UPDATE_RELEASES_URL}/tag/v${normalized}`
}

const UPDATE_ERROR_MESSAGES: Record<string, string> = {
  ERR_UPDATER_LATEST_VERSION_NOT_FOUND:
    '无法获取 GitHub 最新 Release，请确认网络正常且仓库已发布正式版本。',
  ERR_UPDATER_NO_PUBLISHED_VERSIONS:
    'GitHub 仓库还没有正式发布的 Release。',
  ERR_UPDATER_CHANNEL_FILE_NOT_FOUND:
    '最新 Release 缺少更新元数据文件，请确认发布流程已上传 latest.yml / latest-mac.yml。',
  ERR_UPDATER_INVALID_VERSION:
    '最新 Release 的标签不是有效的版本号。',
  ERR_UPDATER_ZIP_FILE_NOT_FOUND:
    '最新 Release 缺少 macOS 更新包。',
  ERR_UPDATER_NO_FILES_PROVIDED:
    '更新元数据中没有可下载的安装包。',
  ERR_UPDATER_INVALID_SIGNATURE:
    '更新包签名验证失败。',
  ERR_UPDATER_NO_CHECKSUM:
    '更新元数据缺少校验信息。'
}

export function getFriendlyUpdateError(
  message: string,
  code?: string
): string {
  if (code && UPDATE_ERROR_MESSAGES[code]) {
    return translate(UPDATE_ERROR_MESSAGES[code]!)
  }
  if (
    /net::|ENOTFOUND|ETIMEDOUT|ECONN|EAI_AGAIN|socket hang up|fetch failed|network/i.test(
      message
    )
  ) {
    return translate("检查更新失败，请检查网络连接后重试。")
  }
  return message.trim() || translate("检查更新失败，请稍后重试。")
}
