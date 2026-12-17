import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { AppSettings, ApprovalPolicy, ModelPreset, ThemeMode } from '@shared/types'
import { APPROVAL_POLICY_OPTIONS } from '@shared/approval-policy'
import { CloseIcon } from './Icons'
import { Select, type SelectOption } from './Select'
import { useDismissable } from '../hooks/useDismissable'

interface SettingsModalProps {
  open: boolean
  settings: AppSettings
  models: ModelPreset[]
  onClose: () => void
  onSave: (patch: Partial<AppSettings> & { apiKey?: string }) => Promise<void>
}

export function SettingsModal({ open, settings, models, onClose, onSave }: SettingsModalProps) {
  const [theme, setTheme] = useState<ThemeMode>(settings.theme)
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>(
    settings.defaultApprovalPolicy
  )
  const [selectedModelId, setSelectedModelId] = useState(settings.selectedModelId)
  const [apiBaseURL, setApiBaseURL] = useState(settings.apiBaseURL)
  const [apiKey, setApiKey] = useState('')
  const [urlInvalid, setUrlInvalid] = useState(false)
  const [urlShaking, setUrlShaking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedNote, setSavedNote] = useState(false)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const shakeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setTheme(settings.theme)
    setApprovalPolicy(settings.defaultApprovalPolicy)
    setSelectedModelId(settings.selectedModelId)
    setApiBaseURL(settings.apiBaseURL)
    setApiKey('')
    setUrlInvalid(false)
    setUrlShaking(false)
    setSavedNote(false)
  }, [open, settings])

  useDismissable({
    open,
    onDismiss: onClose,
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const approvalOptions = useMemo<SelectOption[]>(
    () =>
      APPROVAL_POLICY_OPTIONS.map((option) => ({
        value: option.value,
        label: option.label
      })),
    []
  )

  const modelOptions = useMemo<SelectOption[]>(
    () =>
      models.map((m) => ({
        value: m.id,
        label: m.label,
        sublabel: m.modelId
      })),
    [models]
  )

  if (!open) return null

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmedUrl = apiBaseURL.trim()
    if (trimmedUrl) {
      try {
        new URL(trimmedUrl)
      } catch {
        setUrlInvalid(true)
        setUrlShaking(false)
        if (shakeTimerRef.current !== null) {
          window.clearTimeout(shakeTimerRef.current)
        }
        requestAnimationFrame(() => {
          setUrlShaking(true)
          shakeTimerRef.current = window.setTimeout(() => {
            setUrlShaking(false)
            shakeTimerRef.current = null
          }, 360)
        })
        urlInputRef.current?.focus()
        return
      }
    }
    setSaving(true)
    try {
      await onSave({
        theme,
        defaultApprovalPolicy: approvalPolicy,
        selectedModelId,
        apiBaseURL: trimmedUrl,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {})
      })
      setSavedNote(true)
      setTimeout(() => {
        onClose()
      }, 350)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="w-full max-w-[480px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex items-center justify-between">
          <h2 id="settings-modal-title" className="text-[16.5px] font-semibold text-[var(--ink-primary)]">
            设置
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置窗口"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <form noValidate onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <span className="mb-1.5 block text-[13.5px] font-medium text-[var(--ink-secondary)]">
              主题
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['light', '浅色'],
                  ['dark', '深色'],
                  ['system', '跟随系统']
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={theme === value}
                  onClick={() => setTheme(value)}
                  className={`rounded-xl border px-3 py-2 text-[14px] font-medium transition-colors ${
                    theme === value
                      ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="settings-approval"
              className="mb-1 block text-[13.5px] font-medium text-[var(--ink-secondary)]"
            >
              审批策略
            </label>
            <Select
              id="settings-approval"
              ariaLabel="审批策略"
              value={approvalPolicy}
              options={approvalOptions}
              onChange={(val) => setApprovalPolicy(val as ApprovalPolicy)}
              size="md"
              variant="canvas"
              className="w-full"
            />
            <p className="mt-1.5 text-[12.5px] leading-snug text-[var(--ink-secondary)]">
              {APPROVAL_POLICY_OPTIONS.find((option) => option.value === approvalPolicy)?.hint}
            </p>
          </div>

          <div>
            <label
              htmlFor="settings-model"
              className="mb-1 block text-[13.5px] font-medium text-[var(--ink-secondary)]"
            >
              默认模型
            </label>
            <Select
              id="settings-model"
              ariaLabel="默认模型"
              value={selectedModelId}
              options={modelOptions}
              onChange={setSelectedModelId}
              size="md"
              variant="canvas"
              className="w-full"
            />
          </div>

          <div>
            <label
              htmlFor="settings-baseurl"
              className="mb-1 block text-[13.5px] font-medium text-[var(--ink-secondary)]"
            >
              接口地址
            </label>
            <input
              ref={urlInputRef}
              id="settings-baseurl"
              type="url"
              aria-invalid={urlInvalid || undefined}
              value={apiBaseURL}
              onChange={(e) => {
                setApiBaseURL(e.target.value)
                if (urlInvalid) setUrlInvalid(false)
              }}
              placeholder="https://api.deepseek.com/v1"
              className={`w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[14px] text-[var(--ink-primary)] transition-colors ${
                urlInvalid ? 'field-invalid' : ''
              } ${urlShaking ? 'field-shake' : ''}`}
            />
          </div>

          <div>
            <label
              htmlFor="settings-apikey"
              className="mb-1 flex items-center justify-between text-[13.5px] font-medium text-[var(--ink-secondary)]"
            >
              <span>API Key</span>
              {settings.apiKeyConfigured && (
                <span className="text-[12px] font-normal">已配置</span>
              )}
            </label>
            <input
              id="settings-apikey"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              autoComplete="off"
              className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[14px] text-[var(--ink-primary)]"
            />
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-[13px] text-[var(--status-ok-ink)]">
              {savedNote ? '已保存' : ''}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-1.5 text-[14px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[var(--btn-solid-bg)] px-4 py-1.5 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
              >
                {saving ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
