import { translate } from '@shared/i18n'
import { useState, useSyncExternalStore } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw
} from 'lucide-react'
import type { AppUpdateState } from '@shared/update'
import { appVersion } from '../utils/app-metadata'
import {
  checkForAppUpdate,
  downloadAppUpdate,
  getAppUpdateSnapshot,
  installAppUpdate,
  subscribeAppUpdate
} from '../state/app-update'

interface UpdateControlProps {
  variant?: 'settings' | 'compact'
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

function statusLabel(state: AppUpdateState): string {
  const version = state.availableVersion ? ` v${state.availableVersion}` : ''
  const percent = state.progress?.percent ?? 0
  switch (state.status) {
    case 'idle':
      return translate("从 GitHub Release 检查新版本")
    case 'checking':
      return translate("正在从 GitHub Release 检查更新…")
    case 'available':
      return translate("发现新版本{0}", { 0: version })
    case 'not-available':
      return translate("当前已是最新版本")
    case 'downloading':
      return translate("正在下载{0} · {1}%", { 0: version, 1: Math.round(percent) })
    case 'downloaded':
      return translate("新版本{0} 已下载，重启后完成安装", { 0: version })
    case 'error':
      return state.error || translate("检查更新失败，请稍后重试")
    case 'unsupported':
      return state.error || translate("当前环境不支持自动更新")
  }
}

function statusTone(state: AppUpdateState): string {
  if (state.status === 'error') return 'text-[var(--status-err-ink)]'
  if (state.status === 'available') return 'text-[var(--accent-link)]'
  if (state.status === 'downloaded') return 'text-[var(--status-ok-ink)]'
  return 'text-[var(--ink-secondary)]'
}

export function UpdateControl({ variant = 'settings' }: UpdateControlProps) {
  const state = useSyncExternalStore(
    subscribeAppUpdate,
    getAppUpdateSnapshot,
    getAppUpdateSnapshot
  )
  const [actionError, setActionError] = useState<string | null>(null)
  const current = state.currentVersion || appVersion
  const checking = state.status === 'checking'
  const downloading = state.status === 'downloading'
  const downloaded = state.status === 'downloaded'
  const busy = checking || downloading
  const retryDownload = state.status === 'error' && Boolean(state.availableVersion)
  const progress = state.progress
  const compact = variant === 'compact'

  const runCheck = () => {
    setActionError(null)
    void checkForAppUpdate()
  }
  const runDownload = () => {
    setActionError(null)
    void downloadAppUpdate()
  }
  const runInstall = () => {
    setActionError(null)
    void installAppUpdate().then((result) => {
      if (!result.ok) setActionError(result.error || translate("启动更新安装失败"))
    })
  }

  const primaryButtonClass =
    'inline-flex h-7 items-center justify-center gap-1.5 rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[12px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-55'
  const subtleButtonClass =
    'inline-flex h-7 items-center justify-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-55'

  const actions = (
    <>
      {downloaded ? (
        <button type="button" onClick={runInstall} className={primaryButtonClass}>
          <RotateCw size={12} />{translate("重启并安装")}</button>
      ) : downloading ? (
        <button type="button" disabled className={primaryButtonClass}>
          <Download size={12} />{translate("下载中…")}</button>
      ) : state.status === 'available' ? (
        <button type="button" onClick={runDownload} className={primaryButtonClass}>
          <Download size={12} />{translate("下载更新")}</button>
      ) : retryDownload ? (
        <button type="button" onClick={runDownload} className={primaryButtonClass}>
          <Download size={12} />{translate("重试下载")}</button>
      ) : (
        <button
          type="button"
          onClick={runCheck}
          disabled={busy}
          className={primaryButtonClass}
        >
          <RefreshCw size={12} className={checking ? 'animate-spin' : undefined} />
          {checking ? translate("正在检查…") : translate("检查更新")}
        </button>
      )}
      {retryDownload && (
        <button type="button" onClick={runCheck} className={subtleButtonClass}>{translate("检查更新")}</button>
      )}
      {state.status === 'not-available' && (
        <span className="text-[11.5px] text-[var(--ink-secondary)]">{translate("当前版本 v")}{current}
        </span>
      )}
      {state.releaseUrl && state.availableVersion && (
        <a
          href={state.releaseUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--accent-link)] hover:underline"
        >{translate("查看 v")}{state.availableVersion}{(" " + translate("发布说明"))}<ExternalLink size={11} className="shrink-0" />
        </a>
      )}
    </>
  )

  const feedback = (
    <>
      <div className={`flex items-start gap-1.5 text-[12px] leading-relaxed ${statusTone(state)}`}>
        {state.status === 'error' ? (
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
        ) : state.status === 'downloaded' || state.status === 'not-available' ? (
          <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
        ) : null}
        <span className="min-w-0 break-words">{statusLabel(state)}</span>
      </div>
      {downloading && progress && (
        <div className="space-y-1.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
              style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-[var(--ink-secondary)]">
            <span>
              {formatBytes(progress.transferred)} / {formatBytes(progress.total)}
            </span>
            <span>{formatBytes(progress.bytesPerSecond)}/s</span>
          </div>
        </div>
      )}
      {actionError && (
        <div className="flex items-start gap-1.5 text-[11.5px] text-[var(--status-err-ink)]">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}
    </>
  )

  if (compact) {
    return (
      <div className="px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[12.5px] text-[var(--ink-secondary)]">{translate("应用更新")}</span>
          <span className="font-mono text-[12px] text-[var(--ink-primary)]">v{current}</span>
        </div>
        <div className="mt-2 space-y-2">
          {feedback}
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3 py-4">
      <div className="flex flex-col gap-1">
        <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">{translate("应用更新")}</div>
        {feedback}
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  )
}
