import { translate } from '@shared/i18n'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ShieldAlert } from 'lucide-react'
import { getBridge } from '../state/bridge'
import { Button } from './Button'
import { AssetPasswordField, AssetTransferError, AssetTransferSuccess } from './HostAssetFields'
import { Modal } from './Modal'

interface HostAssetsExportDialogProps {
  open: boolean
  hostCount: number
  folderCount: number
  projectCount: number
  onClose: () => void
}

export function HostAssetsExportDialog({ open, ...props }: HostAssetsExportDialogProps) {
  // Each opening owns its password fields and any in-flight file picker.
  return open ? <HostAssetsExportForm {...props} /> : null
}

function HostAssetsExportForm({
  hostCount,
  folderCount,
  projectCount,
  onClose
}: Omit<HostAssetsExportDialogProps, 'open'>) {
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
  const passwordRef = useRef<HTMLInputElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (result) doneRef.current?.focus()
  }, [result])

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (exporting) return
    if (!password) {
      setError(translate("请输入导出密码"))
      passwordRef.current?.focus()
      return
    }
    if (password !== confirmPassword) {
      setError(translate("两次输入的密码不一致"))
      return
    }
    setError(null)
    setExporting(true)
    try {
      const next = await bridge.exportHostAssets({ password })
      if (next.canceled) return
      if (!next.ok) {
        setError(next.error || translate("导出主机资产失败"))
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
      setError(err instanceof Error ? err.message : translate("导出主机资产失败"))
    } finally {
      setExporting(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={translate("导出主机资产")}
      titleAside={<p className="ui-help-text mt-1 w-full text-[var(--ink-secondary)]">{translate("加密导出 · 用于迁移到其他设备")}</p>}
      initialFocusRef={passwordRef}
      dismissible={!exporting}
      ariaBusy={exporting}
      className="max-h-[calc(100dvh-2rem)] max-w-[440px] overflow-y-auto p-5"
    >
      {result ? (
        <div className="mt-4">
          <AssetTransferSuccess title={translate("加密资产文件已导出")}>
            <div className="ui-metadata mt-1 break-all font-mono">{result.filePath}</div>
            <div className="ui-count mt-1 opacity-85">
              {translate("主机：{0} 台 · 分组：{1} 个 · 项目：{2} 个", {
                0: result.hosts ?? 0,
                1: result.folders ?? 0,
                2: result.projects ?? 0
              })}
            </div>
          </AssetTransferSuccess>
          <p className="ui-body mt-3 text-[var(--ink-secondary)]">
            {translate("请妥善保管导出文件和密码；没有密码无法解密恢复。")}
          </p>
          <div className="mt-4 flex justify-end">
            <Button ref={doneRef} variant="primary" onClick={onClose}>{translate("完成")}</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div className="ui-count rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-[var(--ink-secondary)]">
            {translate("将导出：{0} · {1} · {2}", {
              0: translate("{count} 台主机", { count: hostCount }),
              1: translate("{count} 个分组", { count: folderCount }),
              2: translate("{count} 个关联项目", { count: projectCount })
            })}
          </div>
          <div className="ui-body flex items-start gap-2 rounded-xl bg-[var(--status-warn-bg)] px-3 py-2.5 text-[var(--status-warn-ink)]">
            <ShieldAlert size={14} className="mt-1 shrink-0" />
            <span>{translate("导出内容包含主机地址、账号、密码、私钥等敏感信息，忘记密码无法恢复")}</span>
          </div>
          <AssetPasswordField
            ref={passwordRef}
            label={translate("导出密码")}
            revealed={showPassword}
            onToggle={() => setShowPassword((value) => !value)}
            value={password}
            disabled={exporting}
            onChange={(event) => {
              setPassword(event.target.value)
              if (error) setError(null)
            }}
            autoComplete="new-password"
            placeholder={translate("输入任意长度密码")}
          />
          <AssetPasswordField
            label={translate("确认密码")}
            revealed={showPassword}
            value={confirmPassword}
            disabled={exporting}
            onChange={(event) => {
              setConfirmPassword(event.target.value)
              if (error) setError(null)
            }}
            autoComplete="new-password"
            placeholder={translate("再次输入密码")}
          />
          <AssetTransferError message={error} />
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose} disabled={exporting}>{translate("取消")}</Button>
            <Button type="submit" variant="primary" loading={exporting}>
              {exporting ? translate("正在加密…") : translate("选择位置并导出")}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
