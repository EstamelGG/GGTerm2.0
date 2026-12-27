import { translate } from '@shared/i18n'
import { useId, useRef, type ReactNode } from 'react'
import { Button } from './Button'
import { Modal } from './Modal'

interface ConfirmDialogProps {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = translate("取消"),
  tone = 'primary',
  onCancel,
  onConfirm
}: ConfirmDialogProps) {
  const descriptionId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      ariaDescribedBy={descriptionId}
      initialFocusRef={cancelRef}
      className="max-w-[400px] p-5"
      footer={
        <>
          <Button ref={cancelRef} onClick={onCancel}>{cancelLabel}</Button>
          <Button variant={tone} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      <div id={descriptionId} className="mt-2 whitespace-pre-line ui-body text-[var(--ink-secondary)]">
        {description}
      </div>
    </Modal>
  )
}
