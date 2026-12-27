import { translate } from '@shared/i18n'
import { useId, useRef, useState } from 'react'
import { Button } from './Button'
import { Modal } from './Modal'

interface DraftSessionDialogProps {
  open: boolean
  hasLocalTerminal?: boolean
  onCancel: () => void
  onKeep: () => void | Promise<void>
  onDiscard: () => void
}

export function DraftSessionDialog({
  open,
  hasLocalTerminal = false,
  onCancel,
  onKeep,
  onDiscard
}: DraftSessionDialogProps) {
  const descriptionId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = async () => {
    setFailed(false)
    setSaving(true)
    try {
      await onKeep()
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open={open}
      onClose={onCancel}
      dismissible={!saving}
      ariaBusy={saving}
      title={translate("当前草稿还未发送消息")}
      ariaDescribedBy={descriptionId}
      initialFocusRef={cancelRef}
      className="max-w-[420px] p-5"
      footer={
        <>
          <Button ref={cancelRef} variant="ghost" disabled={saving} onClick={onCancel}>{translate("取消")}</Button>
          <Button variant="danger" disabled={saving} onClick={onDiscard}>{translate("丢弃并清理")}</Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>{translate("保留为会话")}</Button>
        </>
      }
    >
      <p id={descriptionId} className="mt-2 ui-body text-[var(--ink-secondary)]">
        {translate("草稿里已有未发送的资源或操作内容。保留后会生成一个会话并出现在左侧“最近”中；")}{' '}
        {hasLocalTerminal
          ? translate("丢弃会关闭当前草稿的本地终端并清理临时目录。")
          : translate("丢弃会关闭当前草稿的终端并清理临时目录。")}
      </p>
      {failed && <p role="alert" className="ui-feedback mt-2 text-[var(--status-err-ink)]">
        {translate("未能将草稿保存为会话，请重试。")}
      </p>}
    </Modal>
  )
}
