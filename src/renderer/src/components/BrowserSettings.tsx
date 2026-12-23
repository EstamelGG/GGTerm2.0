import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent
} from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ChevronRight,
  Eye,
  EyeOff,
  Globe2,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type { AppSettings } from '@shared/types'
import {
  normalizeBrowserPasswordDisabledOrigins,
  validateBrowserCredentialInput,
  type BrowserCredential,
  type BrowserCredentialDeleteResult,
  type BrowserCredentialMutationResult,
  type SaveBrowserCredentialInput
} from '@shared/browser-credentials'
import type { BrowserClearCacheResult } from '@shared/ipc'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { ConfirmDialog } from './ConfirmDialog'
import { CloseIcon } from './Icons'
import { SectionHeader, SettingGroup, SettingRow, ToggleSwitch } from './SettingsPage'
import { StatusIcon } from './StatusIcon'

interface BrowserGeneralSettingsProps {
  historyCount: number
  onClearBrowserHistory: () => void
  onClearBrowserCache: () => Promise<BrowserClearCacheResult>
}

interface BrowserPasswordManagerSettingsProps {
  settings: AppSettings
  onSave: (patch: Partial<AppSettings>) => Promise<void>
  onListCredentials: () => Promise<BrowserCredential[]>
  onSaveCredential: (
    input: SaveBrowserCredentialInput
  ) => Promise<BrowserCredentialMutationResult>
  onDeleteCredential: (id: string) => Promise<BrowserCredentialDeleteResult>
}

interface FeedbackMessage {
  tone: 'ok' | 'error'
  message: string
}

interface CredentialSiteGroup {
  origin: string
  credentials: BrowserCredential[]
}

type CredentialDialogState = { kind: 'create' } | { kind: 'site'; origin: string }

function ensureHttpScheme(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

function groupCredentialsByOrigin(credentials: BrowserCredential[]): CredentialSiteGroup[] {
  const groups = new Map<string, BrowserCredential[]>()
  for (const credential of credentials) {
    const existing = groups.get(credential.origin)
    if (existing) existing.push(credential)
    else groups.set(credential.origin, [credential])
  }
  return Array.from(groups, ([origin, items]) => ({ origin, credentials: items }))
}

function formatCredentialSiteLabel(origin: string): string {
  try {
    const parsed = new URL(origin)
    if (parsed.protocol === 'https:' && !parsed.port) return parsed.hostname
    return parsed.origin
  } catch {
    return origin
  }
}

function FeedbackBanner({ feedback }: { feedback: FeedbackMessage }) {
  return (
    <div
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      className={`mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px] leading-relaxed ${
        feedback.tone === 'error'
          ? 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
          : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 text-[var(--ink-secondary)]'
      }`}
    >
      {feedback.tone === 'error' ? (
        <AlertCircle size={14} className="mt-0.5 shrink-0" />
      ) : (
        <StatusIcon status="success" size={14} />
      )}
      <span className="min-w-0 break-words">{feedback.message}</span>
    </div>
  )
}

export function BrowserGeneralSettings({
  historyCount,
  onClearBrowserHistory,
  onClearBrowserCache
}: BrowserGeneralSettingsProps) {
  const [confirmHistoryOpen, setConfirmHistoryOpen] = useState(false)
  const [clearingCache, setClearingCache] = useState(false)
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null)

  const handleHistoryClear = () => {
    onClearBrowserHistory()
    setConfirmHistoryOpen(false)
    setFeedback({ tone: 'ok', message: '访问记录已清除' })
  }

  const handleCacheClear = async () => {
    if (clearingCache) return
    setClearingCache(true)
    setFeedback(null)
    try {
      const result = await onClearBrowserCache()
      setFeedback(
        result.ok
          ? { tone: 'ok', message: '浏览器缓存已清除，下次加载网页时会重新获取资源' }
          : { tone: 'error', message: result.error ?? '清除缓存失败' }
      )
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : '清除缓存失败'
      })
    } finally {
      setClearingCache(false)
    }
  }

  return (
    <>
      <SectionHeader
        title="常规"
        description="管理内置浏览器的访问记录和缓存数据。"
      />

      <SettingGroup label="浏览数据">
        <SettingRow
          title="清除访问记录"
          description={
            historyCount > 0
              ? `删除内置浏览器中保存的 ${historyCount} 条网页访问记录和地址栏最近访问记录。`
              : '当前没有可清除的访问记录。'
          }
        >
          <button
            type="button"
            disabled={historyCount === 0}
            onClick={() => {
              setFeedback(null)
              setConfirmHistoryOpen(true)
            }}
            className="inline-flex h-8 items-center rounded-full border border-[var(--border-control)] bg-[var(--bg-elevated)] px-3.5 text-[12.5px] font-medium text-[var(--status-err-ink)] transition-colors hover:bg-[var(--status-err-bg)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            清除访问记录
          </button>
        </SettingRow>

        <SettingRow
          title="清除缓存"
          description="清除内置浏览器缓存的网页资源，不会删除 Cookie、登录状态、收藏夹或已保存密码。"
        >
          <button
            type="button"
            disabled={clearingCache}
            onClick={() => void handleCacheClear()}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-control)] bg-[var(--bg-elevated)] px-3.5 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-wait disabled:opacity-50"
          >
            {clearingCache && <Loader2 size={13} className="animate-spin" />}
            {clearingCache ? '正在清除…' : '清除缓存'}
          </button>
        </SettingRow>
      </SettingGroup>

      {feedback && <FeedbackBanner feedback={feedback} />}

      <ConfirmDialog
        open={confirmHistoryOpen}
        title="清除访问记录？"
        description="将删除内置浏览器中保存的全部网页访问记录和地址栏最近访问记录。收藏夹、已保存密码和下载文件不会受到影响，此操作无法撤销。"
        confirmLabel="清除记录"
        tone="danger"
        onCancel={() => setConfirmHistoryOpen(false)}
        onConfirm={handleHistoryClear}
      />
    </>
  )
}

export function BrowserPasswordManagerSettings({
  settings,
  onSave,
  onListCredentials,
  onSaveCredential,
  onDeleteCredential
}: BrowserPasswordManagerSettingsProps) {
  const originId = useId()
  const usernameId = useId()
  const passwordId = useId()
  const dialogTitleId = useId()
  const dialogPanelRef = useRef<HTMLDivElement>(null)
  const originInputRef = useRef<HTMLInputElement>(null)
  const usernameInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const inlineUsernameRef = useRef<HTMLInputElement>(null)
  const inlinePasswordRef = useRef<HTMLInputElement>(null)

  const [credentials, setCredentials] = useState<BrowserCredential[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null)
  const [dialog, setDialog] = useState<CredentialDialogState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set())
  const [draftOrigin, setDraftOrigin] = useState('')
  const [draftUsername, setDraftUsername] = useState('')
  const [draftPassword, setDraftPassword] = useState('')
  const [showDraftPassword, setShowDraftPassword] = useState(false)
  const [touched, setTouched] = useState({
    origin: false,
    username: false,
    password: false
  })
  const [saving, setSaving] = useState(false)
  const [savingSiteOrigin, setSavingSiteOrigin] = useState<string | null>(null)
  const [inlineEditingId, setInlineEditingId] = useState<string | null>(null)
  const [inlineUsername, setInlineUsername] = useState('')
  const [inlinePassword, setInlinePassword] = useState('')
  const [showInlinePassword, setShowInlinePassword] = useState(false)
  const [inlineError, setInlineError] = useState<string | null>(null)
  const [inlineSaving, setInlineSaving] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const refreshCredentials = useCallback(
    async (showLoading = true) => {
      if (showLoading) setLoading(true)
      setLoadError(null)
      try {
        const list = await onListCredentials()
        setCredentials(list)
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : '读取已保存密码失败')
      } finally {
        setLoading(false)
      }
    },
    [onListCredentials]
  )

  useEffect(() => {
    void refreshCredentials()
  }, [refreshCredentials])

  const disabledOrigins = normalizeBrowserPasswordDisabledOrigins(
    settings.browserPasswordDisabledOrigins
  )
  const siteGroups = groupCredentialsByOrigin(credentials)
  const activeSiteGroup =
    dialog?.kind === 'site'
      ? siteGroups.find((group) => group.origin === dialog.origin) ?? null
      : null
  const dialogOpen = dialog?.kind === 'create' || Boolean(activeSiteGroup)
  const overlayZIndex = useOverlayZIndex(dialogOpen)
  const preparedOrigin = ensureHttpScheme(draftOrigin)
  const validation = validateBrowserCredentialInput({
    origin: preparedOrigin,
    username: draftUsername,
    password: draftPassword
  })
  const originError =
    touched.origin && !validation.ok && validation.field === 'origin'
      ? validation.error
      : null
  const usernameError =
    touched.username && !validation.ok && validation.field === 'username'
      ? validation.error
      : null
  const passwordError =
    touched.password && !validation.ok && validation.field === 'password'
      ? validation.error
      : null

  const focusCreateField = (field: 'origin' | 'username' | 'password') => {
    window.requestAnimationFrame(() => {
      if (field === 'origin') originInputRef.current?.focus()
      else if (field === 'username') usernameInputRef.current?.focus()
      else passwordInputRef.current?.focus()
    })
  }

  const resetCreateDraft = () => {
    setDraftOrigin('')
    setDraftUsername('')
    setDraftPassword('')
    setShowDraftPassword(false)
    setTouched({ origin: false, username: false, password: false })
    setFormError(null)
  }

  const resetInlineEdit = () => {
    setInlineEditingId(null)
    setInlineUsername('')
    setInlinePassword('')
    setShowInlinePassword(false)
    setInlineError(null)
  }

  const resetDialogState = () => {
    setDialog(null)
    setFeedback(null)
    setRevealedIds(new Set())
    setConfirmDeleteId(null)
    resetCreateDraft()
    resetInlineEdit()
  }

  const closeDialog = () => {
    if (saving || inlineSaving || deletingId) return
    resetDialogState()
  }

  useDismissable({
    open: dialogOpen,
    onDismiss: closeDialog,
    ignoreRefs: [dialogPanelRef],
    closeOnOutsideClick: false,
    closeOnEscape: !inlineEditingId,
    restoreFocus: true
  })

  const openCreateDialog = () => {
    resetCreateDraft()
    resetInlineEdit()
    setRevealedIds(new Set())
    setConfirmDeleteId(null)
    setFeedback(null)
    setDialog({ kind: 'create' })
    focusCreateField('origin')
  }

  const openSiteDialog = (origin: string) => {
    resetInlineEdit()
    setConfirmDeleteId(null)
    setRevealedIds(new Set())
    setFeedback(null)
    setDialog({ kind: 'site', origin })
  }

  const startInlineEdit = (credential: BrowserCredential) => {
    if (inlineSaving || deletingId) return
    setFeedback(null)
    setConfirmDeleteId(null)
    setInlineError(null)
    setInlineEditingId(credential.id)
    setInlineUsername(credential.username)
    setInlinePassword(credential.password)
    setShowInlinePassword(false)
    window.requestAnimationFrame(() => inlineUsernameRef.current?.focus())
  }

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    setTouched({ origin: true, username: true, password: true })
    setFormError(null)
    setFeedback(null)
    if (!validation.ok) {
      focusCreateField(validation.field ?? 'username')
      return
    }

    setSaving(true)
    try {
      const result = await onSaveCredential(validation.value)
      if (!result.ok) {
        setFormError(result.error ?? '保存账号密码失败')
        return
      }
      await refreshCredentials(false)
      resetDialogState()
      setFeedback({ tone: 'ok', message: `已添加 ${validation.value.origin} 的账号密码` })
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '保存账号密码失败')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleSite = async (origin: string, enabled: boolean) => {
    if (savingSiteOrigin) return
    setSavingSiteOrigin(origin)
    setFeedback(null)
    const nextDisabledOrigins = enabled
      ? disabledOrigins.filter((item) => item !== origin)
      : [...disabledOrigins, origin]
    try {
      await onSave({
        browserPasswordDisabledOrigins: normalizeBrowserPasswordDisabledOrigins(
          nextDisabledOrigins
        )
      })
      setFeedback({
        tone: 'ok',
        message: enabled
          ? `已允许 ${origin} 使用密码管理器`
          : `已停用 ${origin} 的密码管理器与自动填充`
      })
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : '保存网站权限失败'
      })
    } finally {
      setSavingSiteOrigin(null)
    }
  }

  const handleInlineSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!inlineEditingId || !activeSiteGroup || inlineSaving) return
    const editingId = inlineEditingId
    const inlineValidation = validateBrowserCredentialInput({
      id: editingId,
      origin: activeSiteGroup.origin,
      username: inlineUsername,
      password: inlinePassword
    })
    if (!inlineValidation.ok) {
      setInlineError(inlineValidation.error)
      window.requestAnimationFrame(() => {
        if (inlineValidation.field === 'password') inlinePasswordRef.current?.focus()
        else inlineUsernameRef.current?.focus()
      })
      return
    }

    setInlineSaving(true)
    setInlineError(null)
    setFeedback(null)
    try {
      const result = await onSaveCredential(inlineValidation.value)
      if (!result.ok) {
        setInlineError(result.error ?? '保存账号密码失败')
        return
      }
      await refreshCredentials(false)
      setRevealedIds((previous) => {
        if (!previous.has(editingId)) return previous
        const next = new Set(previous)
        next.delete(editingId)
        return next
      })
      resetInlineEdit()
      setFeedback({ tone: 'ok', message: '已更新网站账号密码' })
    } catch (error) {
      setInlineError(error instanceof Error ? error.message : '保存账号密码失败')
    } finally {
      setInlineSaving(false)
    }
  }

  const handleDeleteCredential = async (credential: BrowserCredential) => {
    if (deletingId || inlineSaving) return
    if (confirmDeleteId !== credential.id) {
      setFeedback(null)
      setConfirmDeleteId(credential.id)
      return
    }
    setConfirmDeleteId(null)
    setDeletingId(credential.id)
    setFeedback(null)
    try {
      const result = await onDeleteCredential(credential.id)
      if (!result.ok) {
        setFeedback({ tone: 'error', message: result.error ?? '删除账号密码失败' })
        return
      }
      const remaining = credentials.filter((item) => item.id !== credential.id)
      setCredentials(remaining)
      setRevealedIds((previous) => {
        if (!previous.has(credential.id)) return previous
        const next = new Set(previous)
        next.delete(credential.id)
        return next
      })
      if (inlineEditingId === credential.id) resetInlineEdit()
      if (remaining.some((item) => item.origin === credential.origin)) {
        setFeedback({ tone: 'ok', message: '已删除保存的账号密码' })
      } else {
        resetDialogState()
        setFeedback({ tone: 'ok', message: '已删除保存的账号密码' })
      }
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : '删除账号密码失败'
      })
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <>
      <SectionHeader
        title="密码管理器"
        description="管理内置浏览器保存的网站账号和密码。点击网站可在弹窗中查看、行内编辑凭据，并设置该网站是否允许自动填充与保存密码；密码仅加密保存在本机。"
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          data-setting-name="添加网站"
          data-setting-title
          onClick={openCreateDialog}
          className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--accent)] px-5 text-[13.5px] font-medium text-[var(--accent-link)] transition-colors hover:bg-[var(--accent-soft-bg)]"
        >
          <Plus size={15} />
          添加
        </button>
        <div className="flex items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
          <span>
            {siteGroups.length} 个网站 · {credentials.length} 个账号
          </span>
          <button
            type="button"
            onClick={() => void refreshCredentials()}
            disabled={loading}
            aria-label="刷新已保存的密码"
            title="刷新已保存的密码"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
          </button>
        </div>
      </div>

      {feedback && <FeedbackBanner feedback={feedback} />}

      <div className="mt-5" data-setting-name="已保存密码">
        {loadError && (
          <div
            role="alert"
            className="mb-3 flex items-start gap-2 rounded-xl border border-[var(--field-err-border)] bg-[var(--status-err-bg)] px-3 py-2.5 text-[12px] text-[var(--status-err-ink)]"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <button
              type="button"
              onClick={() => void refreshCredentials()}
              className="shrink-0 font-medium underline-offset-2 hover:underline"
            >
              重试
            </button>
          </div>
        )}

        {loading && credentials.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-8 text-center text-[12px] text-[var(--ink-secondary)]">
            正在读取已保存的密码…
          </div>
        ) : credentials.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-control)] bg-[var(--bg-elevated)] px-4 py-9 text-center">
            <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
              <KeyRound size={18} />
            </span>
            <p className="mt-3 text-[13.5px] font-medium text-[var(--ink-primary)]">
              尚未保存任何网站密码
            </p>
            <p className="mx-auto mt-1 max-w-[360px] text-[12px] leading-relaxed text-[var(--ink-secondary)]">
              添加网站、账号和密码后，可在内置浏览器中自动填充；也可在浏览网页时保存登录信息。
            </p>
            <button
              type="button"
              onClick={openCreateDialog}
              className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--btn-solid-bg)] px-3.5 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
            >
              <Plus size={13} />
              添加第一个网站
            </button>
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
            {siteGroups.map((group) => {
              const enabled = !disabledOrigins.includes(group.origin)
              const siteLabel = formatCredentialSiteLabel(group.origin)
              return (
                <section
                  key={group.origin}
                  className="border-b border-[var(--border-hairline)] last:border-b-0"
                >
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => openSiteDialog(group.origin)}
                    className="flex w-full items-center gap-3 px-4 py-4 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                      <Globe2 size={15} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span
                        className="min-w-0 truncate text-[14px] font-medium text-[var(--ink-primary)]"
                        title={group.origin}
                      >
                        {siteLabel}
                      </span>
                      {group.credentials.length > 1 && (
                        <span className="shrink-0 text-[12.5px] text-[var(--ink-secondary)]">
                          {group.credentials.length} 个账号
                        </span>
                      )}
                      {!enabled && (
                        <span className="shrink-0 rounded-full bg-[var(--status-warn-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warn-ink)]">
                          已停用
                        </span>
                      )}
                    </span>
                    <ChevronRight size={16} className="shrink-0 text-[var(--ink-secondary)]" />
                  </button>
                </section>
              )
            })}
          </div>
        )}
      </div>

      {dialogOpen &&
        overlayZIndex !== null &&
        createPortal(
          <div
            className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/35 p-4"
            style={{ zIndex: overlayZIndex }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeDialog()
            }}
          >
            <div
              ref={dialogPanelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={dialogTitleId}
              className="relative flex max-h-[min(720px,88dvh)] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              {dialog?.kind === 'create' ? (
                <>
                  <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <KeyRound size={15} className="shrink-0 text-[var(--accent-link)]" />
                        <h2
                          id={dialogTitleId}
                          className="text-[15.5px] font-semibold leading-snug text-[var(--ink-primary)]"
                        >
                          添加网站账号密码
                        </h2>
                      </div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                        网站支持 http:// 或 https://，未填写协议时默认使用 https://。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={resetDialogState}
                      disabled={saving}
                      aria-label="关闭添加网站弹窗"
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                    >
                      <CloseIcon size={14} />
                    </button>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                    <form onSubmit={handleCreateSubmit} autoComplete="off">
                      <div className="flex min-h-4 items-baseline gap-2">
                        <label
                          htmlFor={originId}
                          className="text-[12px] font-medium text-[var(--ink-secondary)]"
                        >
                          网站
                        </label>
                        {originError && (
                          <span
                            role="alert"
                            className="text-[11.5px] text-[var(--status-err-ink)]"
                          >
                            {originError}
                          </span>
                        )}
                      </div>
                      <div className="relative mt-1">
                        <Globe2
                          size={13}
                          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
                        />
                        <input
                          ref={originInputRef}
                          id={originId}
                          type="text"
                          value={draftOrigin}
                          onChange={(event) => {
                            setDraftOrigin(event.target.value)
                            setTouched((previous) => ({ ...previous, origin: true }))
                            if (formError) setFormError(null)
                          }}
                          disabled={saving}
                          spellCheck={false}
                          autoCapitalize="off"
                          autoCorrect="off"
                          placeholder="https://example.com"
                          className={`h-9 w-full rounded-lg border bg-[var(--bg-canvas)] pl-8 pr-2.5 font-mono text-[12.5px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
                            originError
                              ? 'border-[var(--status-err-dot)] focus:border-[var(--status-err-dot)]'
                              : 'border-[var(--border-control)] focus:border-[var(--accent)]'
                          }`}
                        />
                      </div>

                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <div>
                          <div className="flex min-h-4 items-baseline gap-2">
                            <label
                              htmlFor={usernameId}
                              className="text-[12px] font-medium text-[var(--ink-secondary)]"
                            >
                              账号
                            </label>
                            {usernameError && (
                              <span
                                role="alert"
                                className="text-[11.5px] text-[var(--status-err-ink)]"
                              >
                                {usernameError}
                              </span>
                            )}
                          </div>
                          <input
                            ref={usernameInputRef}
                            id={usernameId}
                            type="text"
                            value={draftUsername}
                            onChange={(event) => {
                              setDraftUsername(event.target.value)
                              setTouched((previous) => ({ ...previous, username: true }))
                              if (formError) setFormError(null)
                            }}
                            disabled={saving}
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            data-lpignore="true"
                            data-1p-ignore="true"
                            placeholder="用户名或邮箱"
                            className={`mt-1 h-9 w-full rounded-lg border bg-[var(--bg-canvas)] px-2.5 font-mono text-[12.5px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
                              usernameError
                                ? 'border-[var(--status-err-dot)] focus:border-[var(--status-err-dot)]'
                                : 'border-[var(--border-control)] focus:border-[var(--accent)]'
                            }`}
                          />
                        </div>

                        <div>
                          <div className="flex min-h-4 items-baseline gap-2">
                            <label
                              htmlFor={passwordId}
                              className="text-[12px] font-medium text-[var(--ink-secondary)]"
                            >
                              密码
                            </label>
                            {passwordError && (
                              <span
                                role="alert"
                                className="text-[11.5px] text-[var(--status-err-ink)]"
                              >
                                {passwordError}
                              </span>
                            )}
                          </div>
                          <div className="relative mt-1">
                            <input
                              ref={passwordInputRef}
                              id={passwordId}
                              type={showDraftPassword ? 'text' : 'password'}
                              value={draftPassword}
                              onChange={(event) => {
                                setDraftPassword(event.target.value)
                                setTouched((previous) => ({ ...previous, password: true }))
                                if (formError) setFormError(null)
                              }}
                              disabled={saving}
                              autoComplete="off"
                              autoCapitalize="off"
                              autoCorrect="off"
                              spellCheck={false}
                              data-lpignore="true"
                              data-1p-ignore="true"
                              placeholder="输入密码"
                              className={`h-9 w-full rounded-lg border bg-[var(--bg-canvas)] py-0 pl-2.5 pr-9 font-mono text-[12.5px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
                                passwordError
                                  ? 'border-[var(--status-err-dot)] focus:border-[var(--status-err-dot)]'
                                  : 'border-[var(--border-control)] focus:border-[var(--accent)]'
                              }`}
                            />
                            <button
                              type="button"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => setShowDraftPassword((current) => !current)}
                              disabled={saving}
                              aria-label={
                                showDraftPassword
                                  ? '隐藏正在编辑的密码'
                                  : '显示正在编辑的密码'
                              }
                              title={showDraftPassword ? '隐藏密码' : '显示密码'}
                              className="absolute right-0.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                            >
                              {showDraftPassword ? (
                                <EyeOff size={13} />
                              ) : (
                                <Eye size={13} />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      {formError && (
                        <p
                          role="alert"
                          className="mt-3 flex items-start gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 text-[12px] text-[var(--status-err-ink)]"
                        >
                          <AlertCircle size={13} className="mt-0.5 shrink-0" />
                          <span className="min-w-0 break-words">{formError}</span>
                        </p>
                      )}

                      <div className="mt-4 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={resetDialogState}
                          disabled={saving}
                          className="inline-flex h-8 items-center rounded-lg px-3 text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          disabled={saving}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3.5 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                        >
                          {saving ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Plus size={12} />
                          )}
                          {saving ? '保存中…' : '保存账号'}
                        </button>
                      </div>
                    </form>
                  </div>
                </>
              ) : activeSiteGroup ? (
                <>
                  <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Globe2
                          size={15}
                          className="shrink-0 text-[var(--accent-link)]"
                        />
                        <h2
                          id={dialogTitleId}
                          className="truncate text-[15.5px] font-semibold leading-snug text-[var(--ink-primary)]"
                          title={activeSiteGroup.origin}
                        >
                          {formatCredentialSiteLabel(activeSiteGroup.origin)}
                        </h2>
                      </div>
                      <p
                        className="mt-1 truncate font-mono text-[11.5px] text-[var(--ink-secondary)]"
                        title={activeSiteGroup.origin}
                      >
                        {activeSiteGroup.origin}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closeDialog}
                      disabled={inlineSaving || Boolean(deletingId)}
                      aria-label="关闭网站凭据弹窗"
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                    >
                      <CloseIcon size={14} />
                    </button>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                    <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/35 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                          允许此网站使用密码管理器
                        </div>
                        <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                          {!disabledOrigins.includes(activeSiteGroup.origin)
                            ? '允许自动填充密码，并在登录后提示保存账号。'
                            : '已停用：不会在此网站提示保存密码或自动填充。'}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 self-start sm:self-center">
                        <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                          {!disabledOrigins.includes(activeSiteGroup.origin)
                            ? '允许使用'
                            : '已停用'}
                        </span>
                        <ToggleSwitch
                          checked={!disabledOrigins.includes(activeSiteGroup.origin)}
                          disabled={Boolean(savingSiteOrigin)}
                          onChange={(next) =>
                            void handleToggleSite(activeSiteGroup.origin, next)
                          }
                          label={`${activeSiteGroup.origin} 允许使用密码管理器`}
                        />
                      </div>
                    </div>

                    <div className="mt-3 space-y-2">
                      {activeSiteGroup.credentials.map((credential) => {
                        const revealed = revealedIds.has(credential.id)
                        const editing = inlineEditingId === credential.id
                        const confirmingDelete = confirmDeleteId === credential.id
                        return (
                          <div
                            key={credential.id}
                            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/45 px-3 py-2.5"
                          >
                            {editing ? (
                              <form
                                onSubmit={handleInlineSubmit}
                                autoComplete="off"
                                aria-label={`编辑 ${credential.username} 的账号密码`}
                                onKeyDown={(event) => {
                                  if (event.key !== 'Escape' || inlineSaving) return
                                  event.preventDefault()
                                  event.stopPropagation()
                                  resetInlineEdit()
                                }}
                              >
                                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                                  <div className="grid min-w-0 flex-1 gap-2.5 sm:grid-cols-2">
                                    <div>
                                      <span className="mb-1 block text-[11.5px] text-[var(--ink-secondary)]">
                                        账号
                                      </span>
                                      <input
                                        ref={inlineUsernameRef}
                                        type="text"
                                        value={inlineUsername}
                                        onChange={(event) => {
                                          setInlineUsername(event.target.value)
                                          if (inlineError) setInlineError(null)
                                        }}
                                        disabled={inlineSaving}
                                        autoComplete="off"
                                        autoCapitalize="off"
                                        autoCorrect="off"
                                        spellCheck={false}
                                        data-lpignore="true"
                                        data-1p-ignore="true"
                                        aria-label="编辑账号"
                                        className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-elevated)] px-2.5 font-mono text-[12.5px] text-[var(--ink-primary)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
                                      />
                                    </div>
                                    <div>
                                      <span className="mb-1 block text-[11.5px] text-[var(--ink-secondary)]">
                                        密码
                                      </span>
                                      <div className="relative">
                                        <input
                                          ref={inlinePasswordRef}
                                          type={showInlinePassword ? 'text' : 'password'}
                                          value={inlinePassword}
                                          onChange={(event) => {
                                            setInlinePassword(event.target.value)
                                            if (inlineError) setInlineError(null)
                                          }}
                                          disabled={inlineSaving}
                                          autoComplete="off"
                                          autoCapitalize="off"
                                          autoCorrect="off"
                                          spellCheck={false}
                                          data-lpignore="true"
                                          data-1p-ignore="true"
                                          aria-label="编辑密码"
                                          className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-elevated)] py-0 pl-2.5 pr-8 font-mono text-[12.5px] text-[var(--ink-primary)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
                                        />
                                        <button
                                          type="button"
                                          onMouseDown={(event) => event.preventDefault()}
                                          onClick={() =>
                                            setShowInlinePassword((current) => !current)
                                          }
                                          disabled={inlineSaving}
                                          aria-label={
                                            showInlinePassword ? '隐藏密码' : '显示密码明文'
                                          }
                                          title={showInlinePassword ? '隐藏密码' : '显示密码明文'}
                                          className="absolute right-0.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                                        >
                                          {showInlinePassword ? (
                                            <EyeOff size={13} />
                                          ) : (
                                            <Eye size={13} />
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex shrink-0 items-center justify-end gap-1">
                                    <button
                                      type="button"
                                      disabled={inlineSaving}
                                      onClick={resetInlineEdit}
                                      className="inline-flex h-8 items-center rounded-md px-2.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="submit"
                                      disabled={inlineSaving}
                                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--btn-solid-bg)] px-3 text-[11.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                                    >
                                      {inlineSaving && (
                                        <Loader2 size={11} className="animate-spin" />
                                      )}
                                      {inlineSaving ? '保存中…' : '保存'}
                                    </button>
                                  </div>
                                </div>
                                {inlineError && (
                                  <p
                                    role="alert"
                                    className="mt-2 flex items-start gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 text-[11.5px] text-[var(--status-err-ink)]"
                                  >
                                    <AlertCircle size={12} className="mt-0.5 shrink-0" />
                                    <span className="min-w-0 break-words">{inlineError}</span>
                                  </p>
                                )}
                              </form>
                            ) : (
                              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                                <div className="min-w-0 flex-1">
                                  <div
                                    className="truncate font-mono text-[13px] font-medium text-[var(--ink-primary)]"
                                    title={credential.username}
                                  >
                                    {credential.username}
                                  </div>
                                  <div className="relative mt-1.5 max-w-[380px]">
                                    <input
                                      type={revealed ? 'text' : 'password'}
                                      value={credential.password}
                                      readOnly
                                      aria-label={`${credential.username} 的密码`}
                                      autoComplete="off"
                                      data-lpignore="true"
                                      data-1p-ignore="true"
                                      className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-0 pl-2.5 pr-9 font-mono text-[12px] text-[var(--ink-primary)] outline-none"
                                    />
                                    <button
                                      type="button"
                                      onMouseDown={(event) => event.preventDefault()}
                                      onClick={() =>
                                        setRevealedIds((previous) => {
                                          const next = new Set(previous)
                                          if (next.has(credential.id)) next.delete(credential.id)
                                          else next.add(credential.id)
                                          return next
                                        })
                                      }
                                      aria-label={
                                        revealed
                                          ? `隐藏 ${credential.username} 的密码`
                                          : `显示 ${credential.username} 的密码明文`
                                      }
                                      title={revealed ? '隐藏密码' : '显示密码明文'}
                                      className="absolute right-0.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                                    >
                                      {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                                    </button>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1 self-end sm:self-center">
                                  <button
                                    type="button"
                                    disabled={inlineSaving || Boolean(deletingId)}
                                    onClick={() => startInlineEdit(credential)}
                                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                                  >
                                    <Pencil size={11} />
                                    编辑
                                  </button>
                                  <button
                                    type="button"
                                    disabled={inlineSaving || Boolean(deletingId)}
                                    onClick={() => void handleDeleteCredential(credential)}
                                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50 ${
                                      confirmingDelete
                                        ? 'text-[var(--status-err-ink)]'
                                        : 'text-[var(--ink-secondary)] hover:text-[var(--status-err-ink)]'
                                    }`}
                                  >
                                    <Trash2 size={11} />
                                    {deletingId === credential.id
                                      ? '删除中…'
                                      : confirmingDelete
                                        ? '确认删除'
                                        : '删除'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </>
              ) : null}

              {dialogOpen && feedback && (
                <div
                  role={feedback.tone === 'error' ? 'alert' : 'status'}
                  className={`pointer-events-none absolute bottom-4 left-1/2 z-20 flex max-w-[calc(100%-32px)] -translate-x-1/2 items-start gap-2 rounded-full border px-3.5 py-2 text-[12px] leading-snug ${
                    feedback.tone === 'error'
                      ? 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)]'
                  }`}
                  style={{ boxShadow: 'var(--shadow-popover)' }}
                >
                  {feedback.tone === 'error' ? (
                    <AlertCircle size={13} className="mt-0.5 shrink-0" />
                  ) : (
                    <StatusIcon status="success" size={13} />
                  )}
                  <span className="min-w-0 break-words">{feedback.message}</span>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
