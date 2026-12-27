import { useId, useRef, useState } from 'react'
import { translate } from '@shared/i18n'
import type { GGTermBridgeAPI, ThreadExportMode } from '@shared/ipc'
import { Button } from './Button'
import { Modal } from './Modal'

interface ThreadExportDialogProps {
  bridge: Pick<GGTermBridgeAPI, 'exportThread' | 'cancelThreadExport'>
  threadId: string
  title: string
  onClose: () => void
}

export function ThreadExportDialog({ bridge, threadId, title, onClose }: ThreadExportDialogProps) {
  const [mode, setMode] = useState<ThreadExportMode>('share')
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const shareRef = useRef<HTMLInputElement>(null)
  const group = useId()

  const start = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const result = await bridge.exportThread(threadId, mode)
      if (result.ok || result.canceled) onClose()
      else setError(result.error || translate("导出会话失败"))
    } catch {
      setError(translate("导出会话失败"))
    } finally {
      inFlight.current = false
      setBusy(false)
      setCancelling(false)
    }
  }

  const cancel = async () => {
    if (!inFlight.current) return onClose()
    setCancelling(true)
    try {
      await bridge.cancelThreadExport(threadId)
    } catch {
      setError(translate("取消失败，请重试。"))
      setCancelling(false)
    }
  }

  const choices = [
    {
      id: 'share',
      name: translate("分享版"),
      detail: translate("仅保留已完成的对话正文，省略附件、推理、工具记录及环境信息。")
    },
    {
      id: 'diagnostic',
      name: translate("诊断版"),
      detail: translate("包含原始命令及输出、附件、模型历史、项目配置、子任务、调试记录和排队消息。")
    }
  ] as const

  return (
    <Modal
      open
      title={translate("导出会话")}
      as="form"
      onSubmit={event => { event.preventDefault(); void start() }}
      onClose={onClose}
      dismissible={!busy}
      ariaBusy={busy}
      initialFocusRef={shareRef}
      className="max-h-[90vh] max-w-[440px] overflow-y-auto p-5"
      footer={
        <>
          <Button disabled={cancelling} onClick={() => void cancel()}>
            {busy ? translate("取消导出") : translate("取消")}
          </Button>
          <Button variant="primary" type="submit" loading={busy}>
            {busy ? translate("正在导出…") : mode === 'share' ? translate("导出分享版") : translate("导出诊断版")}
          </Button>
        </>
      }
    >
      <p className="ui-subtitle mt-1 truncate text-[var(--ink-secondary)]" title={title}>{title}</p>
      <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-2">
        <legend className="sr-only">{translate("导出范围")}</legend>
        {choices.map(choice => (
          <label
            key={choice.id}
            className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--border-hairline)] p-3 has-checked:border-[var(--accent)] has-checked:bg-[var(--bg-subtle)]"
          >
            <input
              ref={choice.id === 'share' ? shareRef : undefined}
              type="radio" name={group} value={choice.id} checked={choice.id === mode}
              className="mt-1 shrink-0 accent-[var(--accent)]"
              onChange={() => { setMode(choice.id); setError('') }}
            />
            <span className="min-w-0">
              <span className="ui-item-title block text-[var(--ink-primary)]">{choice.name}</span>
              <span className="ui-help-text mt-1 block text-[var(--ink-secondary)]">{choice.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p aria-live="polite" className="ui-help-text mt-3 text-[var(--ink-secondary)]">
        {mode === 'share'
          ? translate("正文可能包含敏感信息，分享前请检查 JSON 文件。")
          : translate("诊断文件未经加密，仅提供给可信的排障人员。")}
      </p>
      {error && <p role="alert" className="ui-feedback mt-2 break-words text-[var(--status-err-ink)]">{error}</p>}
    </Modal>
  )
}
