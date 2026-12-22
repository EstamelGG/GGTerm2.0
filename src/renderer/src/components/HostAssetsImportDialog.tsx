import { useEffect, useId, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Eye, EyeOff, Upload } from 'lucide-react'
import type { HostAssetsEncryptedImportResult } from '@shared/ipc'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { getBridge } from '../state/bridge'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  CloseIcon,
  FileTextIcon
} from './Icons'

interface HostAssetsImportDialogProps {
  open: boolean
  onClose: () => void
}

type EncryptedImportSuccess = Extract<HostAssetsEncryptedImportResult, { ok: true }>
type EncryptedBusyState = 'pick' | 'drop' | 'import' | null

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

function hasDraggedFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

function ImportWarnings({
  warnings,
  expanded,
  onToggle
}: {
  warnings: string[]
  expanded: boolean
  onToggle: () => void
}) {
  if (warnings.length === 0) return null
  return (
    <div className="mt-3 rounded-xl border border-[var(--warning-ink)]/20 bg-[var(--warning-bg)] px-3 py-2.5 text-[12px] text-[var(--warning-ink)]">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <AlertCircleIcon size={13} className="shrink-0" />
          <span>提示与警告</span>
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums opacity-80">
          {warnings.length} 条
        </span>
      </div>
      <ul
        aria-label="警告列表"
        className={`mt-1.5 list-disc space-y-1 overflow-y-auto pl-4 pr-1 leading-relaxed ${
          expanded ? 'max-h-72' : 'max-h-32'
        }`}
      >
        {warnings.map((warning, index) => (
          <li key={`${index}-${warning}`} className="break-words">
            {warning}
          </li>
        ))}
      </ul>
      {warnings.length > 3 && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="mt-2 text-[11.5px] font-medium underline underline-offset-2 transition-opacity hover:opacity-75"
        >
          {expanded ? '收起提示' : '展开全部提示'}
        </button>
      )}
    </div>
  )
}

export function HostAssetsImportDialog({ open, onClose }: HostAssetsImportDialogProps) {
  const bridge = getBridge()
  const [encryptedFilePath, setEncryptedFilePath] = useState<string | null>(null)
  const [encryptedPassword, setEncryptedPassword] = useState('')
  const [showEncryptedPassword, setShowEncryptedPassword] = useState(false)
  const [encryptedBusy, setEncryptedBusy] = useState<EncryptedBusyState>(null)
  const [encryptedError, setEncryptedError] = useState<string | null>(null)
  const [encryptedResult, setEncryptedResult] = useState<EncryptedImportSuccess | null>(null)
  const [warningsExpanded, setWarningsExpanded] = useState(false)
  const [isDropActive, setIsDropActive] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const completeButtonRef = useRef<HTMLButtonElement>(null)
  const encryptedPasswordRef = useRef<HTMLInputElement>(null)
  const encryptedSeqRef = useRef(0)
  const dragDepthRef = useRef(0)
  const titleId = useId()
  const subtitleId = useId()
  const encryptedPasswordId = useId()
  const overlayZIndex = useOverlayZIndex(open)

  const focusPassword = () => {
    window.setTimeout(() => {
      if (document.hasFocus()) encryptedPasswordRef.current?.focus()
    }, 0)
  }

  const resetEncryptedState = () => {
    setEncryptedFilePath(null)
    setEncryptedPassword('')
    setShowEncryptedPassword(false)
    setEncryptedBusy(null)
    setEncryptedError(null)
    setEncryptedResult(null)
    setWarningsExpanded(false)
    setIsDropActive(false)
    dragDepthRef.current = 0
  }

  const closeDialog = () => {
    if (encryptedBusy === 'import') return
    encryptedSeqRef.current += 1
    resetEncryptedState()
    onClose()
  }

  const handlePickEncryptedFile = async () => {
    if (encryptedBusy !== null || encryptedResult) return
    const seq = ++encryptedSeqRef.current
    setEncryptedError(null)
    setEncryptedBusy('pick')
    try {
      const picked = await bridge.pickEncryptedHostAssetsFile()
      if (seq !== encryptedSeqRef.current) return
      if (!picked.ok) {
        if (!picked.canceled) {
          setEncryptedError(picked.error || '选择加密资产文件失败')
        }
        return
      }
      setEncryptedFilePath(picked.filePath)
      setEncryptedResult(null)
      setWarningsExpanded(false)
      focusPassword()
    } catch (error) {
      if (seq !== encryptedSeqRef.current) return
      setEncryptedError(getErrorMessage(error, '选择加密资产文件失败'))
    } finally {
      if (seq === encryptedSeqRef.current) setEncryptedBusy(null)
    }
  }

  const handleDroppedFile = async (file: File) => {
    if (encryptedBusy !== null || encryptedResult) return
    if (!file.name.toLowerCase().endsWith('.ggterm')) {
      setEncryptedError('仅支持拖入 .ggterm 加密资产文件')
      return
    }
    const seq = ++encryptedSeqRef.current
    setEncryptedError(null)
    setEncryptedBusy('drop')
    try {
      const accepted = await bridge.acceptDroppedEncryptedHostAssetsFile(file)
      if (seq !== encryptedSeqRef.current) return
      if (!accepted.ok) {
        setEncryptedError(accepted.error || '无法使用拖入的加密资产文件')
        return
      }
      setEncryptedFilePath(accepted.filePath)
      setEncryptedResult(null)
      setWarningsExpanded(false)
      focusPassword()
    } catch (error) {
      if (seq !== encryptedSeqRef.current) return
      setEncryptedError(getErrorMessage(error, '无法使用拖入的加密资产文件'))
    } finally {
      if (seq === encryptedSeqRef.current) setEncryptedBusy(null)
    }
  }

  const handleImportEncrypted = async () => {
    if (encryptedBusy !== null || encryptedResult) return
    if (!encryptedFilePath) {
      setEncryptedError('请先选择或拖入 .ggterm 加密资产文件')
      return
    }
    if (!encryptedPassword) {
      setEncryptedError('请输入文件密码')
      encryptedPasswordRef.current?.focus()
      return
    }
    const seq = ++encryptedSeqRef.current
    setEncryptedError(null)
    setEncryptedBusy('import')
    try {
      const imported = await bridge.importEncryptedHostAssets({
        filePath: encryptedFilePath,
        password: encryptedPassword
      })
      if (seq !== encryptedSeqRef.current) return
      if (!imported.ok) {
        setEncryptedError(imported.error || '导入加密资产文件失败')
        return
      }
      setEncryptedResult(imported)
      setEncryptedPassword('')
      setShowEncryptedPassword(false)
      setWarningsExpanded(false)
    } catch (error) {
      if (seq !== encryptedSeqRef.current) return
      setEncryptedError(getErrorMessage(error, '导入加密资产文件失败'))
    } finally {
      if (seq === encryptedSeqRef.current) setEncryptedBusy(null)
    }
  }

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    if (encryptedResult || encryptedBusy !== null) return
    dragDepthRef.current += 1
    setIsDropActive(true)
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect =
      encryptedResult || encryptedBusy !== null ? 'none' : 'copy'
  }

  const handleDragLeave = () => {
    if (dragDepthRef.current <= 0) return
    dragDepthRef.current -= 1
    if (dragDepthRef.current === 0) setIsDropActive(false)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const hasFiles = hasDraggedFiles(event)
    const files = Array.from(event.dataTransfer.files)
    if (!hasFiles && files.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setIsDropActive(false)
    if (encryptedResult || encryptedBusy !== null) return
    if (files.length === 0) {
      setEncryptedError('未检测到可读取的本机文件')
      return
    }
    if (files.length > 1) {
      setEncryptedError('一次只能导入一个 .ggterm 加密资产文件')
      return
    }
    void handleDroppedFile(files[0]!)
  }

  useDismissable({
    open,
    onDismiss: closeDialog,
    ignoreRefs: [panelRef],
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  useEffect(() => {
    if (!open) {
      encryptedSeqRef.current += 1
      resetEncryptedState()
      return
    }
    const timer = window.setTimeout(() => {
      if (document.hasFocus()) closeButtonRef.current?.focus()
    }, 0)
    return () => {
      window.clearTimeout(timer)
      encryptedSeqRef.current += 1
    }
  }, [open])

  useEffect(() => {
    if (encryptedResult) completeButtonRef.current?.focus()
  }, [encryptedResult])

  const importingEncrypted = encryptedBusy === 'import'
  const canEncryptedImport = Boolean(
    encryptedFilePath && encryptedPassword.length > 0 && encryptedBusy === null
  )

  if (!open || overlayZIndex === null) return null

  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/30 p-4"
      style={{ zIndex: overlayZIndex }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDialog()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitleId}
        aria-busy={encryptedBusy !== null}
        className="flex max-h-[calc(100vh_-_2rem)] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-3 pt-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
              <Upload size={15} />
            </span>
            <div className="min-w-0">
              <h2
                id={titleId}
                className="text-[16px] font-semibold leading-snug text-[var(--ink-primary)]"
              >
                从加密文件导入
              </h2>
              <p
                id={subtitleId}
                className="mt-0.5 text-[11.5px] text-[var(--ink-secondary)]"
              >
                从 GGTerm2 导出的 .ggterm 文件恢复主机、目录、项目与凭据
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={closeDialog}
            disabled={importingEncrypted}
            aria-label="关闭"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
          {encryptedResult ? (
            <div className="space-y-3">
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-[var(--status-ok-dot)]/30 bg-[var(--status-ok-bg)] px-3 py-3 text-[var(--status-ok-ink)]"
              >
                <Check size={15} className="mt-0.5 shrink-0" />
                <div className="min-w-0 text-[12.5px] leading-relaxed">
                  <div className="font-medium">导入完成</div>
                  <div className="mt-0.5 opacity-85">
                    主机、目录和项目列表会在后台自动刷新。
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
                  <div className="text-[11.5px] text-[var(--ink-secondary)]">已导入主机</div>
                  <div className="mt-0.5 font-mono text-[17px] font-semibold tabular-nums text-[var(--ink-primary)]">
                    {encryptedResult.importedHosts}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
                  <div className="text-[11.5px] text-[var(--ink-secondary)]">已导入目录</div>
                  <div className="mt-0.5 font-mono text-[17px] font-semibold tabular-nums text-[var(--ink-primary)]">
                    {encryptedResult.importedFolders}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
                  <div className="text-[11.5px] text-[var(--ink-secondary)]">已导入项目</div>
                  <div className="mt-0.5 font-mono text-[17px] font-semibold tabular-nums text-[var(--ink-primary)]">
                    {encryptedResult.importedProjects}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
                  <div className="text-[11.5px] text-[var(--ink-secondary)]">已导入含凭据主机</div>
                  <div className="mt-0.5 font-mono text-[17px] font-semibold tabular-nums text-[var(--ink-primary)]">
                    {encryptedResult.importedCredentialHosts}
                  </div>
                </div>
              </div>

              <ImportWarnings
                warnings={encryptedResult.warnings}
                expanded={warningsExpanded}
                onToggle={() => setWarningsExpanded((prev) => !prev)}
              />
            </div>
          ) : (
            <>
              <div
                data-drop-active={isDropActive ? 'true' : undefined}
                className={`rounded-xl border-2 border-dashed px-4 py-4 transition-colors ${
                  isDropActive
                    ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)]'
                    : encryptedFilePath
                      ? 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex flex-col items-center gap-3 text-center sm:flex-row sm:text-left">
                  <span
                    className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                      isDropActive
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                    }`}
                  >
                    {encryptedFilePath && !isDropActive ? (
                      <FileTextIcon size={18} />
                    ) : (
                      <Upload size={19} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                      {isDropActive
                        ? '释放以选择该加密资产文件'
                        : encryptedFilePath
                          ? '已选择加密资产文件'
                          : '拖入 .ggterm 加密资产文件'}
                    </div>
                    <div className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                      {isDropActive
                        ? '松手后将自动载入文件，再输入文件密码即可导入。'
                        : encryptedFilePath
                          ? '可重新拖入文件替换，或点击右侧按钮选择其他文件'
                          : '将文件拖放到此处，或点击右侧“选择文件”'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePickEncryptedFile()}
                    disabled={encryptedBusy !== null}
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    {encryptedBusy === 'pick' ? (
                      <ActivityRingIcon size={11} />
                    ) : (
                      <FileTextIcon size={11} />
                    )}
                    <span>
                      {encryptedBusy === 'pick'
                        ? '正在选择…'
                        : encryptedBusy === 'drop'
                          ? '正在读取…'
                          : encryptedFilePath
                            ? '重新选择'
                            : '选择文件'}
                    </span>
                  </button>
                </div>
                {encryptedFilePath && (
                  <div
                    title={encryptedFilePath}
                    className="mt-3 break-all rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--ink-primary)]"
                  >
                    {encryptedFilePath}
                  </div>
                )}
              </div>

              <div className="mt-3">
                <label
                  htmlFor={encryptedPasswordId}
                  className="mb-1.5 block text-[12.5px] font-medium text-[var(--ink-primary)]"
                >
                  文件密码
                </label>
                <div className="relative">
                  <input
                    ref={encryptedPasswordRef}
                    id={encryptedPasswordId}
                    type={showEncryptedPassword ? 'text' : 'password'}
                    value={encryptedPassword}
                    onChange={(event) => {
                      setEncryptedPassword(event.target.value)
                      if (encryptedError) setEncryptedError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        void handleImportEncrypted()
                      }
                    }}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="输入导出时设置的密码"
                    disabled={encryptedBusy !== null}
                    className="h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-3 pr-9 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft-bg)] disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowEncryptedPassword((value) => !value)}
                    aria-label={showEncryptedPassword ? '隐藏密码' : '显示密码'}
                    className="absolute right-1 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {showEncryptedPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>

              {encryptedError && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-[12px] leading-relaxed text-[var(--status-err-ink)]"
                >
                  {encryptedError}
                </div>
              )}

              <div className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                <AlertCircleIcon
                  size={14}
                  className="mt-0.5 shrink-0 text-[var(--warning-ink)]"
                />
                <span>
                  将导入文件中的主机、目录、关联项目，以及账号中的密码、私钥等凭据；不会覆盖现有数据，重名的主机与同级目录会自动追加编号（如 (1)、(2)）。
                </span>
              </div>
            </>
          )}
        </div>

        <div className="shrink-0 border-t border-[var(--border-hairline)] px-5 py-4">
          {encryptedResult ? (
            <div className="flex justify-end">
              <button
                ref={completeButtonRef}
                type="button"
                onClick={closeDialog}
                className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
              >
                完成
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeDialog}
                disabled={importingEncrypted}
                className="h-9 rounded-xl bg-[var(--bg-subtle)] px-4 text-[14px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleImportEncrypted()}
                disabled={!canEncryptedImport}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {importingEncrypted && <ActivityRingIcon size={12} />}
                <span>{importingEncrypted ? '正在解密导入…' : '解密并导入'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
