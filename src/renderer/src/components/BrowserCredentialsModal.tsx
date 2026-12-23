import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Eye, EyeOff, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  validateBrowserCredentialInput,
  type BrowserCredential,
  type BrowserCredentialDeleteResult,
  type BrowserCredentialMutationResult,
  type SaveBrowserCredentialInput
} from '@shared/browser-credentials'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon } from './Icons'

interface BrowserCredentialsModalProps {
  open: boolean
  origin: string
  credentials: BrowserCredential[]
  loading: boolean
  loadError: string | null
  onClose: () => void
  onRefresh: () => void
  onSave: (input: SaveBrowserCredentialInput) => Promise<BrowserCredentialMutationResult>
  onDelete: (id: string) => Promise<BrowserCredentialDeleteResult>
  onFill: (credential: BrowserCredential) => Promise<{ ok: boolean; error?: string }>
}

export function BrowserCredentialsModal({
  open,
  origin,
  credentials,
  loading,
  loadError,
  onClose,
  onRefresh,
  onSave,
  onDelete,
  onFill
}: BrowserCredentialsModalProps) {
  const overlayZIndex = useOverlayZIndex(open)
  const panelRef = useRef<HTMLDivElement>(null)
  const usernameInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const usernameId = useId()
  const passwordId = useId()
  const [draftUsername, setDraftUsername] = useState('')
  const [draftPassword, setDraftPassword] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showDraftPassword, setShowDraftPassword] = useState(false)
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set())
  const [touched, setTouched] = useState({ username: false, password: false })
  const [saving, setSaving] = useState(false)
  const [fillingId, setFillingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useDismissable({
    open,
    onDismiss: onClose,
    ignoreRefs: [panelRef],
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const resetDraft = () => {
    setEditingId(null)
    setDraftUsername('')
    setDraftPassword('')
    setShowDraftPassword(false)
    setTouched({ username: false, password: false })
  }

  useEffect(() => {
    if (!open) return
    resetDraft()
    setRevealedIds(new Set())
    setSaving(false)
    setFillingId(null)
    setDeletingId(null)
    setConfirmDeleteId(null)
    setActionError(null)
    const frame = requestAnimationFrame(() => usernameInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, origin])

  const validation = validateBrowserCredentialInput({
    ...(editingId ? { id: editingId } : {}),
    origin,
    username: draftUsername,
    password: draftPassword
  })
  const usernameError =
    touched.username && !validation.ok && validation.field === 'username'
      ? validation.error
      : null
  const passwordError =
    touched.password && !validation.ok && validation.field === 'password'
      ? validation.error
      : null

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    setTouched({ username: true, password: true })
    setActionError(null)
    if (!validation.ok) {
      if (validation.field === 'password') passwordInputRef.current?.focus()
      else usernameInputRef.current?.focus()
      return
    }
    setSaving(true)
    try {
      const result = await onSave(validation.value)
      if (!result.ok) {
        setActionError(result.error ?? '保存账号失败')
        return
      }
      resetDraft()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '保存账号失败')
    } finally {
      setSaving(false)
    }
  }

  const handleEdit = (credential: BrowserCredential) => {
    setEditingId(credential.id)
    setDraftUsername(credential.username)
    setDraftPassword(credential.password)
    setShowDraftPassword(false)
    setTouched({ username: false, password: false })
    setConfirmDeleteId(null)
    setActionError(null)
    requestAnimationFrame(() => usernameInputRef.current?.focus())
  }

  const handleDelete = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id)
      setActionError(null)
      return
    }
    setDeletingId(id)
    setActionError(null)
    try {
      const result = await onDelete(id)
      if (!result.ok) {
        setActionError(result.error ?? '删除账号失败')
        return
      }
      setConfirmDeleteId(null)
      setRevealedIds((previous) => {
        if (!previous.has(id)) return previous
        const next = new Set(previous)
        next.delete(id)
        return next
      })
      if (editingId === id) resetDraft()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '删除账号失败')
    } finally {
      setDeletingId(null)
    }
  }

  const handleFill = async (credential: BrowserCredential) => {
    if (fillingId) return
    setFillingId(credential.id)
    setActionError(null)
    try {
      const result = await onFill(credential)
      if (!result.ok) setActionError(result.error ?? '填充账号失败')
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '填充账号失败')
    } finally {
      setFillingId(null)
    }
  }

  if (!open || overlayZIndex === null) return null

  const busy = saving || Boolean(deletingId) || Boolean(fillingId)
  const isHttp = origin.startsWith('http://')

  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/30 p-4"
      style={{ zIndex: overlayZIndex }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[min(700px,88dvh)] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <KeyRound size={15} className="shrink-0 text-[var(--accent-link)]" />
              <h2
                id={titleId}
                className="text-[15.5px] font-semibold leading-snug text-[var(--ink-primary)]"
              >
                网站账号
              </h2>
            </div>
            <p
              className="mt-1 truncate font-mono text-[11.5px] text-[var(--ink-secondary)]"
              title={origin}
            >
              {origin}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭网站账号弹窗"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {isHttp && (
            <div className="mb-3 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--warning-ink)]">
              当前站点使用 HTTP，登录信息在网络中不会加密传输；本机保存的账号仍会加密存储。
            </div>
          )}

          <section>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
                已保存账号
                {credentials.length > 0 && (
                  <span className="ml-1 font-mono text-[11px] tabular-nums">
                    {credentials.length}
                  </span>
                )}
              </h3>
              {loadError && (
                <button
                  type="button"
                  onClick={onRefresh}
                  className="rounded px-1.5 py-0.5 text-[11.5px] text-[var(--accent-link)] hover:underline"
                >
                  重新加载
                </button>
              )}
            </div>

            {loadError ? (
              <div role="alert" className="text-[12px] text-[var(--status-err-ink)]">
                {loadError}
              </div>
            ) : loading && credentials.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 px-3 py-5 text-center text-[12px] text-[var(--ink-secondary)]">
                正在读取已保存账号…
              </div>
            ) : credentials.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 px-3 py-5 text-center text-[12px] text-[var(--ink-secondary)]">
                尚未保存此网站的账号密码
              </div>
            ) : (
              <div className="space-y-2">
                {credentials.map((credential) => {
                  const revealed = revealedIds.has(credential.id)
                  return (
                    <div
                      key={credential.id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/45 p-2.5"
                    >
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[13px] font-medium text-[var(--ink-primary)]">
                            {credential.username}
                          </div>
                          <div className="relative mt-1.5">
                            <input
                              type={revealed ? 'text' : 'password'}
                              value={credential.password}
                              readOnly
                              aria-label={`${credential.username} 的密码`}
                              autoComplete="off"
                              data-lpignore="true"
                              data-1p-ignore="true"
                              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-0 pl-2.5 pr-8 font-mono text-[12px] text-[var(--ink-primary)] outline-none"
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
                              aria-label={revealed ? '隐藏已保存密码' : '查看已保存密码'}
                              title={revealed ? '隐藏密码' : '查看密码'}
                              className="absolute right-0.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                            </button>
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center justify-end gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleFill(credential)}
                          className="inline-flex h-7 items-center rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[11.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                        >
                          {fillingId === credential.id ? '填充中…' : '填充到页面'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleEdit(credential)}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                        >
                          <Pencil size={11} />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(credential.id)}
                          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50 ${
                            confirmDeleteId === credential.id
                              ? 'text-[var(--status-err-ink)]'
                              : 'text-[var(--ink-secondary)] hover:text-[var(--status-err-ink)]'
                          }`}
                        >
                          <Trash2 size={11} />
                          {deletingId === credential.id
                            ? '删除中…'
                            : confirmDeleteId === credential.id
                              ? '确认删除'
                              : '删除'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <section className="mt-4 border-t border-[var(--border-panel)] pt-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {editingId ? '编辑账号' : '添加账号'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={resetDraft}
                  className="rounded px-1.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  取消编辑
                </button>
              )}
            </div>
            <form onSubmit={handleSubmit} autoComplete="off">
              <div className="flex min-h-4 items-baseline gap-2">
                <label
                  htmlFor={usernameId}
                  className="text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  账号
                </label>
                {usernameError && (
                  <span role="alert" className="text-[11.5px] text-[var(--status-err-ink)]">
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
                  if (actionError) setActionError(null)
                }}
                disabled={saving}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder="用户名或邮箱"
                className={`mt-1 h-9 w-full rounded-lg border bg-[var(--bg-canvas)] px-2.5 font-mono text-[13px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
                  usernameError
                    ? 'border-[var(--status-err-dot)] focus:border-[var(--status-err-dot)]'
                    : 'border-[var(--border-control)] focus:border-[var(--accent)]'
                }`}
              />

              <div className="mt-3 flex min-h-4 items-baseline gap-2">
                <label
                  htmlFor={passwordId}
                  className="text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  密码
                </label>
                {passwordError && (
                  <span role="alert" className="text-[11.5px] text-[var(--status-err-ink)]">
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
                    if (actionError) setActionError(null)
                  }}
                  disabled={saving}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  placeholder="输入密码"
                  className={`h-9 w-full rounded-lg border bg-[var(--bg-canvas)] py-0 pl-2.5 pr-9 font-mono text-[13px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60 ${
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
                  aria-label={showDraftPassword ? '隐藏密码' : '显示密码'}
                  title={showDraftPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-0.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                >
                  {showDraftPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>

              {actionError && (
                <p role="alert" className="mt-2 text-[12px] leading-snug text-[var(--status-err-ink)]">
                  {actionError}
                </p>
              )}

              <div className="mt-3 flex items-center justify-between gap-2">
                <p className="min-w-0 text-[11px] leading-snug text-[var(--ink-secondary)]">
                  密码加密保存在本机应用数据库，仅用于当前站点填充。
                </p>
                <button
                  type="submit"
                  disabled={saving || Boolean(deletingId) || Boolean(fillingId)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                >
                  {editingId ? <Pencil size={12} /> : <Plus size={12} />}
                  {saving ? '保存中…' : editingId ? '更新账号' : '保存账号'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>,
    document.body
  )
}
