import { translate } from '@shared/i18n'
import { CloseIcon } from './Icons'
import { Modal } from './Modal'

interface DraftSessionDialogProps {
  open: boolean
  hasLocalTerminal?: boolean
  onCancel: () => void
  onKeep: () => void
  onDiscard: () => void
}

export function DraftSessionDialog({
  open,
  hasLocalTerminal = false,
  onCancel,
  onKeep,
  onDiscard
}: DraftSessionDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      ariaLabelledBy="draft-session-title"
      className="max-w-[420px] p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <h2
          id="draft-session-title"
          className="text-[18px] font-semibold leading-snug text-[var(--ink-primary)]"
        >{translate("当前草稿还未发送消息")}</h2>
        <button
          type="button"
          onClick={onCancel}
          aria-label={translate("关闭")}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <CloseIcon size={14} />
        </button>
      </div>

      <p className="mt-2 text-[14px] leading-relaxed text-[var(--ink-secondary)]">{translate("草稿里已有未发送的资源或操作内容。保留后会生成一个会话并出现在左侧“最近”中；")}{hasLocalTerminal
          ? translate("丢弃会关闭当前草稿的本地终端并清理临时目录。")
          : translate("丢弃会关闭当前草稿的终端并清理临时目录。")}
      </p>

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 rounded-xl px-3.5 text-[13.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >{translate("取消")}</button>
        <button
          type="button"
          onClick={onDiscard}
          className="h-9 rounded-xl bg-[var(--status-err-bg)] px-3.5 text-[13.5px] font-medium text-[var(--status-err-ink)] transition-opacity hover:opacity-90"
        >{translate("丢弃并清理")}</button>
        <button
          type="button"
          onClick={onKeep}
          className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
        >{translate("保留为会话")}</button>
      </div>
    </Modal>
  )
}
