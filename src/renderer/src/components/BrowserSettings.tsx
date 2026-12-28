import { translate } from '@shared/i18n'
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent
} from 'react'
import {
  AlertCircle,
  ChevronRight,
  Eye,
  EyeOff,
  Globe2,
  KeyRound,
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
import { ConfirmDialog } from './ConfirmDialog'
import { Button, IconButton } from './Button'
import { Modal } from './Modal'
import { SectionHeader, SettingGroup, SettingRow, ToggleSwitch } from './SettingsControls'
import { StatusIcon } from './StatusIcon'

function PasswordVisibilityButton({
  revealed,
  onToggle,
  disabled,
  'aria-label': label
}: {
  revealed: boolean
  onToggle: () => void
  disabled?: boolean
  'aria-label'?: string
}) {
  const title = revealed ? translate("隐藏密码") : translate("显示密码明文")
  return (
    <IconButton
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
      title={title}
      aria-label={label ?? title}
      className="absolute right-0.5 top-1/2 -translate-y-1/2"
    >
      {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
    </IconButton>
  )
}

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
      className={`mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 ui-feedback ${
        feedback.tone === 'error'
          ? 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
          : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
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
    setFeedback({ tone: 'ok', message: translate("访问记录已清除") })
  }

  const handleCacheClear = async () => {
    if (clearingCache) return
    setClearingCache(true)
    setFeedback(null)
    try {
      const result = await onClearBrowserCache()
      setFeedback(
        result.ok
          ? { tone: 'ok', message: translate("浏览器缓存已清除，下次加载网页时会重新获取资源") }
          : { tone: 'error', message: result.error ?? translate("清除缓存失败") }
      )
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : translate("清除缓存失败")
      })
    } finally {
      setClearingCache(false)
    }
  }

  return (
    <>
      <SectionHeader
        title={translate("常规")}
        description={translate("管理内置浏览器的访问记录和缓存数据。")}
      />

      <SettingGroup label={translate("浏览数据")}>
        <SettingRow
          title={translate("清除访问记录")}
          description={
            historyCount > 0
              ? translate("删除内置浏览器中保存的 {0} 条网页访问记录和地址栏最近访问记录。", { 0: historyCount })
              : translate("当前没有可清除的访问记录。")
          }
        >
          <Button
            compact
            variant="danger"
            disabled={historyCount === 0}
            onClick={() => {
              setFeedback(null)
              setConfirmHistoryOpen(true)
            }}
          >
            {translate("清除访问记录")}
          </Button>
        </SettingRow>

        <SettingRow
          title={translate("清除缓存")}
          description={translate("清除内置浏览器缓存的网页资源，不会删除 Cookie、登录状态、收藏夹或已保存密码。")}
        >
          <Button
            compact
            variant="outline"
            loading={clearingCache}
            onClick={() => void handleCacheClear()}
          >
            {clearingCache ? translate("正在清除…") : translate("清除缓存")}
          </Button>
        </SettingRow>
      </SettingGroup>

      {feedback && <FeedbackBanner feedback={feedback} />}

      <ConfirmDialog
        open={confirmHistoryOpen}
        title={translate("清除访问记录？")}
        description={translate("将删除内置浏览器中保存的全部网页访问记录和地址栏最近访问记录。收藏夹、已保存密码和下载文件不会受到影响，此操作无法撤销。")}
        confirmLabel={translate("清除记录")}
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
        setLoadError(error instanceof Error ? error.message : translate("读取已保存密码失败"))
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
        setFormError(result.error ?? translate("保存账号密码失败"))
        return
      }
      await refreshCredentials(false)
      resetDialogState()
      setFeedback({ tone: 'ok', message: translate("已添加 {0} 的账号密码", { 0: validation.value.origin }) })
    } catch (error) {
      setFormError(error instanceof Error ? error.message : translate("保存账号密码失败"))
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
          ? translate("已允许 {0} 使用密码管理器", { 0: origin })
          : translate("已停用 {0} 的密码管理器与自动填充", { 0: origin })
      })
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : translate("保存网站权限失败")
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
        setInlineError(result.error ?? translate("保存账号密码失败"))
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
      setFeedback({ tone: 'ok', message: translate("已更新网站账号密码") })
    } catch (error) {
      setInlineError(error instanceof Error ? error.message : translate("保存账号密码失败"))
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
        setFeedback({ tone: 'error', message: result.error ?? translate("删除账号密码失败") })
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
        setFeedback({ tone: 'ok', message: translate("已删除保存的账号密码") })
      } else {
        resetDialogState()
        setFeedback({ tone: 'ok', message: translate("已删除保存的账号密码") })
      }
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : translate("删除账号密码失败")
      })
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <>
      <SectionHeader
        title={translate("密码管理器")}
        description={translate("管理内置浏览器保存的网站账号和密码。点击网站可在弹窗中查看、行内编辑凭据，并设置该网站是否允许自动填充与保存密码；密码仅加密保存在本机。")}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          compact
          variant="outline"
          data-setting-name="添加网站"
          data-setting-title
          onClick={openCreateDialog}
        >
          <Plus size={15} />
          {translate("添加")}
        </Button>
        <div className="flex items-center gap-2 ui-count text-[var(--ink-secondary)]">
          <span>
            {translate("{count} 个网站", { count: siteGroups.length })} · {translate("{count} 个账号", { count: credentials.length })}
          </span>
          <IconButton
            onClick={() => void refreshCredentials()}
            disabled={loading}
            aria-label={translate("刷新已保存的密码")}
            title={translate("刷新已保存的密码")}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
          </IconButton>
        </div>
      </div>

      {feedback && <FeedbackBanner feedback={feedback} />}

      <div className="mt-5" data-setting-name="已保存密码">
        {loadError && (
          <div
            role="alert"
            className="mb-3 flex items-start gap-2 rounded-xl border border-[var(--field-err-border)] bg-[var(--status-err-bg)] px-3 py-2.5 ui-feedback text-[var(--status-err-ink)]"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button
              compact
              variant="ghost"
              onClick={() => void refreshCredentials()}
            >
              {translate("重试")}
            </Button>
          </div>
        )}

        {loading && credentials.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-8 text-center ui-status-label text-[var(--ink-secondary)]">{translate("正在读取已保存的密码…")}</div>
        ) : credentials.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-control)] bg-[var(--bg-elevated)] px-4 py-9 text-center">
            <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
              <KeyRound size={18} />
            </span>
            <p className="mt-3 ui-card-title text-[var(--ink-primary)]">{translate("尚未保存任何网站密码")}</p>
            <p className="mx-auto mt-1 max-w-[360px] ui-help-text text-[var(--ink-secondary)]">{translate("添加网站、账号和密码后，可在内置浏览器中自动填充；也可在浏览网页时保存登录信息。")}</p>
            <Button
              compact
              variant="primary"
              onClick={openCreateDialog}
              className="mt-4"
            >
              <Plus size={13} />
              {translate("添加第一个网站")}
            </Button>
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
                        className="min-w-0 truncate ui-item-title text-[var(--ink-primary)]"
                        title={group.origin}
                      >
                        {siteLabel}
                      </span>
                      {group.credentials.length > 1 && (
                        <span className="shrink-0 ui-count text-[var(--ink-secondary)]">
                          {translate("{count} 个账号", { count: group.credentials.length })}
                        </span>
                      )}
                      {!enabled && (
                        <span className="shrink-0 rounded-full bg-[var(--status-warn-bg)] px-2 py-0.5 ui-status-label text-[var(--status-warn-ink)]">{translate("已停用")}</span>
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

      <Modal
        open={dialogOpen}
        onClose={closeDialog}
        closeOnEscape={!inlineEditingId}
        panelProps={{
          onKeyDown: (event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing || !inlineEditingId || inlineSaving) return
            event.preventDefault()
            event.stopPropagation()
            resetInlineEdit()
          }
        }}
        sectioned
        dismissible={!saving && !inlineSaving && !deletingId}
        title={dialog?.kind === 'create'
          ? translate("添加网站账号密码")
          : activeSiteGroup ? formatCredentialSiteLabel(activeSiteGroup.origin) : undefined}
        closeLabel={dialog?.kind === 'create' ? translate("关闭添加网站弹窗") : translate("关闭网站凭据弹窗")}
        titleAside={dialog?.kind === 'create' ? (
          <p className="ui-help-text mt-1 w-full text-[var(--ink-secondary)]">
            {translate("网站支持 http:// 或 https://，未填写协议时默认使用 https://。")}
          </p>
        ) : activeSiteGroup && (
          <p className="ui-metadata mt-1 w-full truncate font-mono text-[var(--ink-secondary)]" title={activeSiteGroup.origin}>
            {activeSiteGroup.origin}
          </p>
        )}
        className="relative flex max-h-[min(720px,88dvh)] max-w-[640px] flex-col overflow-clip"
      >
        {dialog?.kind === 'create' ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <form onSubmit={handleCreateSubmit} autoComplete="off">
              <div className="flex min-h-4 items-baseline gap-2">
                <label
                  htmlFor={originId}
                  className="ui-field-label text-[var(--ink-secondary)]"
                >{translate("网站")}</label>
                {originError && (
                  <span
                    role="alert"
                    className="ui-feedback text-[var(--status-err-ink)]"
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
                  className={`h-9 w-full rounded-lg border bg-[var(--bg-canvas)] pl-8 pr-2.5 font-mono ui-field-value text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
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
                      className="ui-field-label text-[var(--ink-secondary)]"
                    >{translate("账号")}</label>
                    {usernameError && (
                      <span
                        role="alert"
                        className="ui-feedback text-[var(--status-err-ink)]"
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
                    placeholder={translate("用户名或邮箱")}
                    className={`mt-1 h-9 w-full rounded-lg border bg-[var(--bg-canvas)] px-2.5 font-mono ui-field-value text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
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
                      className="ui-field-label text-[var(--ink-secondary)]"
                    >{translate("密码")}</label>
                    {passwordError && (
                      <span
                        role="alert"
                        className="ui-feedback text-[var(--status-err-ink)]"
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
                      placeholder={translate("输入密码")}
                      className={`h-9 w-full rounded-lg border bg-[var(--bg-canvas)] py-0 pl-2.5 pr-9 font-mono ui-field-value text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
                        passwordError
                          ? 'border-[var(--status-err-dot)] focus:border-[var(--status-err-dot)]'
                          : 'border-[var(--border-control)] focus:border-[var(--accent)]'
                      }`}
                    />
                    <PasswordVisibilityButton
                      revealed={showDraftPassword}
                      onToggle={() => setShowDraftPassword((current) => !current)}
                      disabled={saving}
                      aria-label={
                        showDraftPassword
                          ? translate("隐藏正在编辑的密码")
                          : translate("显示正在编辑的密码")
                      }
                    />
                  </div>
                </div>
              </div>

              {formError && (
                <p
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 ui-feedback text-[var(--status-err-ink)]"
                >
                  <AlertCircle size={13} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">{formError}</span>
                </p>
              )}

              <div className="mt-4 flex items-center justify-end gap-2">
                <Button
                  compact
                  variant="ghost"
                  onClick={resetDialogState}
                  disabled={saving}
                >
                  {translate("取消")}
                </Button>
                <Button
                  compact
                  variant="primary"
                  type="submit"
                  loading={saving}
                >
                  {!saving && <Plus size={12} />}
                  {saving ? translate("保存中…") : translate("保存账号")}
                </Button>
              </div>
            </form>
          </div>
        ) : activeSiteGroup ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="ui-field-label text-[var(--ink-primary)]">{translate("允许此网站使用密码管理器")}</div>
                <p className="mt-0.5 ui-help-text text-[var(--ink-secondary)]">
                  {!disabledOrigins.includes(activeSiteGroup.origin)
                    ? translate("允许自动填充密码，并在登录后提示保存账号。")
                    : translate("已停用：不会在此网站提示保存密码或自动填充。")}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2 self-start sm:self-center">
                <span className="ui-status-label text-[var(--ink-secondary)]">
                  {!disabledOrigins.includes(activeSiteGroup.origin)
                    ? translate("允许使用")
                    : translate("已停用")}
                </span>
                <ToggleSwitch
                  checked={!disabledOrigins.includes(activeSiteGroup.origin)}
                  disabled={Boolean(savingSiteOrigin)}
                  onChange={(next) =>
                    void handleToggleSite(activeSiteGroup.origin, next)
                  }
                  label={translate("{0} 允许使用密码管理器", { 0: activeSiteGroup.origin })}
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
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5"
                  >
                    {editing ? (
                      <form
                        onSubmit={handleInlineSubmit}
                        autoComplete="off"
                        aria-label={translate("编辑 {0} 的账号密码", { 0: credential.username })}
                      >
                        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                          <div className="grid min-w-0 flex-1 gap-2.5 sm:grid-cols-2">
                            <div>
                              <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("账号")}</span>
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
                                aria-label={translate("编辑账号")}
                                className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-elevated)] px-2.5 font-mono ui-field-value text-[var(--ink-primary)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
                              />
                            </div>
                            <div>
                              <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("密码")}</span>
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
                                  aria-label={translate("编辑密码")}
                                  className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-elevated)] py-0 pl-2.5 pr-8 font-mono ui-field-value text-[var(--ink-primary)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
                                />
                                <PasswordVisibilityButton
                                  revealed={showInlinePassword}
                                  onToggle={() =>
                                    setShowInlinePassword((current) => !current)
                                  }
                                  disabled={inlineSaving}
                                />
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center justify-end gap-1">
                            <Button
                              compact
                              variant="ghost"
                              disabled={inlineSaving}
                              onClick={resetInlineEdit}
                            >
                              {translate("取消")}
                            </Button>
                            <Button
                              compact
                              variant="primary"
                              type="submit"
                              loading={inlineSaving}
                            >
                              {inlineSaving ? translate("保存中…") : translate("保存")}
                            </Button>
                          </div>
                        </div>
                        {inlineError && (
                          <p
                            role="alert"
                            className="mt-2 flex items-start gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 ui-feedback text-[var(--status-err-ink)]"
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
                            className="truncate font-mono ui-item-title text-[var(--ink-primary)]"
                            title={credential.username}
                          >
                            {credential.username}
                          </div>
                          <div className="relative mt-1.5 max-w-[380px]">
                            <input
                              type={revealed ? 'text' : 'password'}
                              value={credential.password}
                              readOnly
                              aria-label={translate("{0} 的密码", { 0: credential.username })}
                              autoComplete="off"
                              data-lpignore="true"
                              data-1p-ignore="true"
                              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-0 pl-2.5 pr-9 font-mono ui-field-value text-[var(--ink-primary)] outline-none"
                            />
                            <PasswordVisibilityButton
                              revealed={revealed}
                              onToggle={() =>
                                setRevealedIds((previous) => {
                                  const next = new Set(previous)
                                  if (next.has(credential.id)) next.delete(credential.id)
                                  else next.add(credential.id)
                                  return next
                                })
                              }
                              aria-label={
                                revealed
                                  ? translate("隐藏 {0} 的密码", { 0: credential.username })
                                  : translate("显示 {0} 的密码明文", { 0: credential.username })
                              }
                            />
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1 self-end sm:self-center">
                          <Button
                            compact
                            variant="ghost"
                            disabled={inlineSaving || Boolean(deletingId)}
                            onClick={() => startInlineEdit(credential)}
                          >
                            <Pencil size={11} />
                            {translate("编辑")}
                          </Button>
                          <Button
                            compact
                            variant={confirmingDelete ? 'danger' : 'ghost'}
                            disabled={inlineSaving || Boolean(deletingId)}
                            onClick={() => void handleDeleteCredential(credential)}
                          >
                            <Trash2 size={11} />
                            {deletingId === credential.id
                              ? translate("删除中…")
                              : confirmingDelete
                                ? translate("确认删除")
                                : translate("删除")}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}

        {dialogOpen && feedback && (
          <div
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-none absolute bottom-4 left-1/2 z-20 flex max-w-[calc(100%-32px)] -translate-x-1/2 items-start gap-2 rounded-full border px-3.5 py-2 ui-feedback ${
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
      </Modal>
    </>
  )
}
