import { translate } from '@shared/i18n'
import { useEffect, useId, useRef, useState, type DragEvent } from 'react'
import { Upload } from 'lucide-react'
import type { HostAssetsEncryptedImportResult } from '@shared/ipc'
import { getBridge } from '../state/bridge'
import { AlertCircleIcon, FileTextIcon } from './Icons'
import { Button } from './Button'
import { AssetPasswordField, AssetTransferError, AssetTransferSuccess } from './HostAssetFields'
import { Modal } from './Modal'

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
    <div className="mt-3 rounded-xl border border-[var(--warning-ink)]/20 bg-[var(--warning-bg)] px-3 py-2.5 ui-feedback text-[var(--warning-ink)]">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <AlertCircleIcon size={13} className="shrink-0" />
          <span>{translate("提示与警告")}</span>
        </span>
        <span className="shrink-0 font-mono ui-count tabular-nums opacity-80">
          {translate("{count} 条", { count: warnings.length })}
        </span>
      </div>
      <ul
        aria-label={translate("警告列表")}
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
          className="mt-2 ui-action-label underline underline-offset-2 transition-opacity hover:opacity-75"
        >
          {expanded ? translate("收起提示") : translate("展开全部提示")}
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
  const completeButtonRef = useRef<HTMLButtonElement>(null)
  const encryptedPasswordRef = useRef<HTMLInputElement>(null)
  const encryptedSeqRef = useRef(0)
  const dragDepthRef = useRef(0)
  const subtitleId = useId()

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
          setEncryptedError(picked.error || translate("选择加密资产文件失败"))
        }
        return
      }
      setEncryptedFilePath(picked.filePath)
      setEncryptedResult(null)
      setWarningsExpanded(false)
      focusPassword()
    } catch (error) {
      if (seq !== encryptedSeqRef.current) return
      setEncryptedError(getErrorMessage(error, translate("选择加密资产文件失败")))
    } finally {
      if (seq === encryptedSeqRef.current) setEncryptedBusy(null)
    }
  }

  const handleDroppedFile = async (file: File) => {
    if (encryptedBusy !== null || encryptedResult) return
    if (!file.name.toLowerCase().endsWith('.ggterm')) {
      setEncryptedError(translate("仅支持拖入 .ggterm 加密资产文件"))
      return
    }
    const seq = ++encryptedSeqRef.current
    setEncryptedError(null)
    setEncryptedBusy('drop')
    try {
      const accepted = await bridge.acceptDroppedEncryptedHostAssetsFile(file)
      if (seq !== encryptedSeqRef.current) return
      if (!accepted.ok) {
        setEncryptedError(accepted.error || translate("无法使用拖入的加密资产文件"))
        return
      }
      setEncryptedFilePath(accepted.filePath)
      setEncryptedResult(null)
      setWarningsExpanded(false)
      focusPassword()
    } catch (error) {
      if (seq !== encryptedSeqRef.current) return
      setEncryptedError(getErrorMessage(error, translate("无法使用拖入的加密资产文件")))
    } finally {
      if (seq === encryptedSeqRef.current) setEncryptedBusy(null)
    }
  }

  const handleImportEncrypted = async () => {
    if (encryptedBusy !== null || encryptedResult) return
    if (!encryptedFilePath) {
      setEncryptedError(translate("请先选择或拖入 .ggterm 加密资产文件"))
      return
    }
    if (!encryptedPassword) {
      setEncryptedError(translate("请输入文件密码"))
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
        setEncryptedError(imported.error || translate("导入加密资产文件失败"))
        return
      }
      setEncryptedResult(imported)
      setEncryptedPassword('')
      setShowEncryptedPassword(false)
      setWarningsExpanded(false)
    } catch (error) {
      if (seq !== encryptedSeqRef.current) return
      setEncryptedError(getErrorMessage(error, translate("导入加密资产文件失败")))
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
      setEncryptedError(translate("未检测到可读取的本机文件"))
      return
    }
    if (files.length > 1) {
      setEncryptedError(translate("一次只能导入一个 .ggterm 加密资产文件"))
      return
    }
    void handleDroppedFile(files[0]!)
  }

  useEffect(() => {
    if (!open) {
      encryptedSeqRef.current += 1
      resetEncryptedState()
      return
    }
    return () => {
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

  return (
    <Modal
      open={open}
      onClose={closeDialog}
      sectioned
      title={translate("从加密文件导入")}
      titleAside={
        <p id={subtitleId} className="ui-help-text mt-1 w-full text-[var(--ink-secondary)]">
          {translate("从 GGTerm2 导出的 .ggterm 文件恢复主机、目录、项目与凭据")}
        </p>
      }
      dismissible={!importingEncrypted}
      footer={encryptedResult ? (
        <Button ref={completeButtonRef} variant="primary" onClick={closeDialog}>{translate("完成")}</Button>
      ) : (
        <>
          <Button variant="ghost" onClick={closeDialog} disabled={importingEncrypted}>{translate("取消")}</Button>
          <Button
            variant="primary"
            loading={importingEncrypted}
            onClick={() => void handleImportEncrypted()}
            disabled={!canEncryptedImport}
          >
            {importingEncrypted ? translate("正在解密导入…") : translate("解密并导入")}
          </Button>
        </>
      )}
      ariaDescribedBy={subtitleId}
      ariaBusy={encryptedBusy !== null}
      className="flex max-h-[calc(100vh_-_2rem)] max-w-[560px] flex-col overflow-clip"
      panelProps={{
        onDragEnter: handleDragEnter,
        onDragOver: handleDragOver,
        onDragLeave: handleDragLeave,
        onDrop: handleDrop
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {encryptedResult ? (
          <div className="space-y-3">
            <AssetTransferSuccess title={translate("导入完成")}>
              <p className="ui-help-text mt-1">{translate("主机、目录和项目列表会在后台自动刷新。")}</p>
            </AssetTransferSuccess>
            <dl className="grid grid-cols-2 gap-2">
              {[
                [translate("已导入主机"), encryptedResult.importedHosts],
                [translate("已导入目录"), encryptedResult.importedFolders],
                [translate("已导入项目"), encryptedResult.importedProjects],
                [translate("已导入含凭据主机"), encryptedResult.importedCredentialHosts]
              ].map(([label, count]) => (
                <div key={label} className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2">
                  <dt className="ui-field-label text-[var(--ink-secondary)]">{label}</dt>
                  <dd className="ui-total mt-1 text-[var(--ink-primary)]">{count}</dd>
                </div>
              ))}
            </dl>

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
                  <div className="ui-card-title text-[var(--ink-primary)]">
                    {isDropActive
                      ? translate("释放以选择该加密资产文件")
                      : encryptedFilePath
                        ? translate("已选择加密资产文件")
                        : translate("拖入 .ggterm 加密资产文件")}
                  </div>
                  <div className="mt-0.5 ui-help-text text-[var(--ink-secondary)]">
                    {isDropActive
                      ? translate("松手后将自动载入文件，再输入文件密码即可导入。")
                      : encryptedFilePath
                        ? translate("可重新拖入文件替换，或点击右侧按钮选择其他文件")
                        : translate("将文件拖放到此处，或点击右侧“选择文件”")}
                  </div>
                </div>
                <Button
                  compact
                  variant="outline"
                  loading={encryptedBusy === 'pick'}
                  onClick={() => void handlePickEncryptedFile()}
                  disabled={encryptedBusy !== null}
                >
                  {encryptedBusy !== 'pick' && <FileTextIcon size={11} />}
                  <span>
                    {encryptedBusy === 'pick'
                      ? translate("正在选择…")
                      : encryptedBusy === 'drop'
                        ? translate("正在读取…")
                        : encryptedFilePath
                          ? translate("重新选择")
                          : translate("选择文件")}
                  </span>
                </Button>
              </div>
              {encryptedFilePath && (
                <div
                  title={encryptedFilePath}
                  className="mt-3 break-all rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono ui-metadata text-[var(--ink-primary)]"
                >
                  {encryptedFilePath}
                </div>
              )}
            </div>

            <div className="mt-3">
              <AssetPasswordField
                ref={encryptedPasswordRef}
                label={translate("文件密码")}
                revealed={showEncryptedPassword}
                onToggle={() => setShowEncryptedPassword((value) => !value)}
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
                placeholder={translate("输入导出时设置的密码")}
                disabled={encryptedBusy !== null}
              />
            </div>

            <AssetTransferError message={encryptedError} />

            <div className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 ui-body text-[var(--ink-secondary)]">
              <AlertCircleIcon
                size={14}
                className="mt-0.5 shrink-0 text-[var(--warning-ink)]"
              />
              <span>{translate("将导入文件中的主机、目录、关联项目，以及账号中的密码、私钥等凭据；不会覆盖现有数据，重名的主机与同级目录会自动追加编号（如 (1)、(2)）。")}</span>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
