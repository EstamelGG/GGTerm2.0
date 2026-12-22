import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Eye, EyeOff, Lock, ShieldAlert } from 'lucide-react'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { getBridge } from '../state/bridge'
import { CloseIcon } from './Icons'

interface HostAssetsExportDialogProps {
  open: boolean
  hostCount: number
  folderCount: number
  projectCount: number
  onClose: () => void
}

export function HostAssetsExportDialog({
  open,
  hostCount,
  folderCount,
  projectCount,
  onClose
}: HostAssetsExportDialogProps) {
  const bridge = getBridge()
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    filePath?: string
    hosts?: number
    folders?: number
    projects?: number
  } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const passwordId = useId()
  const confirmId = useId()
  const overlayZIndex = useOverlayZIndex(open)

  useDismissable({
    open,
    onDismiss: () => {
      if (!exporting) onClose()
    },
    ignoreRefs: [panelRef],
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  useEffect(() => {
    if (!open) return
    setPassword('')
    setConfirmPassword('')
    setShowPassword(false)
    setExporting(false)
    setError(null)
    setResult(null)
    const timer = window.setTimeout(() => {
      if (document.hasFocus()) passwordRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open])

  if (!open || overlayZIndex === null) return null

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (exporting) return
    if (!password) {
      setError('请输入导出密码')
      passwordRef.current?.focus()
      return
    }
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致')
      return
    }
    setError(null)
    setExporting(true)
    try {
      const next = await bridge.exportHostAssets({ password })
      if (next.canceled) return
      if (!next.ok) {
        setError(next.error || '导出主机资产失败')
        return
      }
      setResult({
        filePath: next.filePath,
        hosts: next.hosts,
        folders: next.folders,
        projects: next.projects
      })
      setPassword('')
      setConfirmPassword('')
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出主机资产失败')
    } finally {
      setExporting(false)
    }
  }

  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/30 p-4"
      style={{ zIndex: overlayZIndex }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !exporting) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="host-assets-export-title"
        className="w-full max-w-[440px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
              <Lock size={15} />
            </span>
            <div className="min-w-0">
              <h2
                id="host-assets-export-title"
                className="text-[16px] font-semibold leading-snug text-[var(--ink-primary)]"
              >
                导出主机资产
              </h2>
              <p className="mt-0.5 text-[11.5px] text-[var(--ink-secondary)]">
                加密导出 · 用于迁移到其他设备
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={exporting}
            aria-label="关闭"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {result ? (
          <div className="mt-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--status-ok-dot)]/30 bg-[var(--status-ok-bg)] px-3 py-3 text-[var(--status-ok-ink)]">
              <Check size={15} className="mt-0.5 shrink-0" />
              <div className="min-w-0 text-[12.5px] leading-relaxed">
                <div className="font-medium">加密资产文件已导出</div>
                <div className="mt-1 break-all font-mono text-[11.5px]">
                  {result.filePath}
                </div>
                <div className="mt-1 text-[11.5px] opacity-85">
                  主机 {result.hosts ?? 0} 台 · 分组 {result.folders ?? 0} 个 · 项目{' '}
                  {result.projects ?? 0} 个
                </div>
              </div>
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
              请妥善保管导出文件和密码；没有密码无法解密恢复。
            </p>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)} className="mt-4">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[12.5px] text-[var(--ink-secondary)]">
              将导出：主机{' '}
              <span className="font-medium text-[var(--ink-primary)]">{hostCount}</span> 台 ·
              分组{' '}
              <span className="font-medium text-[var(--ink-primary)]">{folderCount}</span> 个 ·
              关联项目{' '}
              <span className="font-medium text-[var(--ink-primary)]">{projectCount}</span> 个
            </div>

            <div className="mt-3 flex items-start gap-2 rounded-xl bg-[var(--warning-bg)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--warning-ink)]">
              <ShieldAlert size={14} className="mt-0.5 shrink-0" />
              <span>
                导出内容包含主机地址、账号、密码、私钥等敏感信息，忘记密码无法恢复
              </span>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor={passwordId}
                  className="mb-1.5 block text-[12.5px] font-medium text-[var(--ink-primary)]"
                >
                  导出密码
                </label>
                <div className="relative">
                  <input
                    ref={passwordRef}
                    id={passwordId}
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value)
                      if (error) setError(null)
                    }}
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder="输入任意长度密码"
                    className="h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-3 pr-9 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft-bg)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    className="absolute right-1 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor={confirmId}
                  className="mb-1.5 block text-[12.5px] font-medium text-[var(--ink-primary)]"
                >
                  确认密码
                </label>
                <input
                  id={confirmId}
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(event) => {
                    setConfirmPassword(event.target.value)
                    if (error) setError(null)
                  }}
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder="再次输入密码"
                  className="h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft-bg)]"
                />
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="mt-3 rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-[12px] text-[var(--status-err-ink)]"
              >
                {error}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={exporting}
                className="h-9 rounded-xl bg-[var(--bg-subtle)] px-4 text-[14px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={exporting}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
              >
                {exporting && (
                  <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
                )}
                <span>{exporting ? '正在加密…' : '选择位置并导出'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  )
}
