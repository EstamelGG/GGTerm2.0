import { useEffect, useRef, useState } from 'react'
import { formatHostMentions, hostMentionView } from '@shared/host-mentions'
import { translate } from '@shared/i18n'
import type { PendingMessage, PendingMessageAction } from '@shared/types'
import { Button } from './Button'
import { CloseIcon, EditPencilIcon, PlayIcon } from './Icons'

interface PendingMessageQueueProps {
  pendingMessages: PendingMessage[]
  onPendingAction: (id: string, action: PendingMessageAction, text?: string) => Promise<boolean>
  onError: (message: string) => void
}

export function PendingMessageQueue({ pendingMessages, onPendingAction, onError }: PendingMessageQueueProps) {
  const acting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [editingPendingId, setEditingPendingId] = useState<string | null>(null)
  const [pendingEditDraft, setPendingEditDraft] = useState('')
  const pendingEditInputRef = useRef<HTMLTextAreaElement>(null)
  const restoreEdit = useRef<string | null>(null)

  useEffect(() => {
    if (!editingPendingId) return
    if (!pendingMessages.some((item) => item.id === editingPendingId)) {
      setEditingPendingId(null)
      setPendingEditDraft('')
    }
  }, [editingPendingId, pendingMessages])

  useEffect(() => {
    if (!editingPendingId) return
    const input = pendingEditInputRef.current
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [editingPendingId])

  const startPendingEdit = (item: PendingMessage) => {
    setEditingPendingId(item.id)
    setPendingEditDraft(item.content)
  }

  const cancelPendingEdit = () => {
    restoreEdit.current = editingPendingId
    setEditingPendingId(null)
    setPendingEditDraft('')
  }

  const applyPendingAction = async (id: string, action: PendingMessageAction, text?: string) => {
    if (acting.current) return false
    acting.current = true
    setBusy(true)
    try {
      if (await onPendingAction(id, action, text)) return true
      onError(translate("消息已进入发送阶段，无法再修改或撤回"))
    } catch (error) {
      onError(error instanceof Error ? error.message : translate("未知错误"))
    } finally {
      acting.current = false
      setBusy(false)
    }
    return false
  }

  const savePendingEdit = async (id: string) => {
    const trimmed = pendingEditDraft.trim()
    if (!trimmed) return
    if (await applyPendingAction(id, 'edit', trimmed)) cancelPendingEdit()
  }

  return (
    <div data-density="dense" aria-label={translate("待处理消息")} aria-live="polite" className="mb-2 max-h-32 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1">
      {pendingMessages.map(item => {
        const modeLabel = { steer: translate("等待引导"), queue: translate("已排队"), paused: translate("已暂停") }[item.mode]
        const label = formatHostMentions(item.content)
        if (editingPendingId === item.id) {
          const view = hostMentionView(pendingEditDraft)
          return (
            <div key={item.id} className="flex flex-wrap items-center gap-1.5 px-2 py-1 ui-status-label">
              <span className="shrink-0 text-[var(--ink-secondary)]">{modeLabel}</span>
              <textarea
                ref={pendingEditInputRef}
                rows={1}
                aria-label={translate("编辑待处理消息")}
                value={view.text}
                onChange={({ currentTarget }) => {
                  setPendingEditDraft(view.edit(currentTarget.value, currentTarget.selectionStart).source)
                }}
                onKeyDown={(event) => {
                  if (busy || event.nativeEvent.isComposing) return
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    savePendingEdit(item.id)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    cancelPendingEdit()
                  }
                }}
                className="min-w-0 basis-28 flex-1 resize-none rounded-md border border-[var(--accent)] bg-[var(--bg-canvas)] px-2 py-0.5 ui-field-value text-[var(--ink-primary)] outline-none"
              />
              <Button
                compact
                variant="subtle"
                onClick={() => savePendingEdit(item.id)}
                disabled={!pendingEditDraft.trim()}
                loading={busy}
              >
                {translate("保存")}
              </Button>
              <Button
                compact
                variant="ghost"
                onClick={cancelPendingEdit}
                disabled={busy}
              >
                {translate("取消")}
              </Button>
            </div>
          )
        }
        return (
          <div key={item.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 ui-item-title">
            <span className="ui-status-label shrink-0 text-[var(--ink-secondary)]">{modeLabel}</span>
            <span className="min-w-0 basis-20 flex-1 truncate" title={label}>{label}</span>
            {item.imageCount > 0 && (
              <span className="shrink-0 ui-count text-[var(--ink-secondary)]">
                {item.imageCount}{(" " + translate("张图片"))}</span>
            )}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-0.5">
              <Button compact variant="ghost"
                ref={button => {
                  if (button && !busy && restoreEdit.current === item.id) {
                    restoreEdit.current = null
                    button.focus({ preventScroll: true })
                  }
                }}
                disabled={busy}
                aria-label={translate("编辑待处理消息")}
                title={translate("编辑")}
                onClick={() => startPendingEdit(item)}
              >
                <EditPencilIcon size={11} />
                <span className="hidden @[520px]:inline">{translate("编辑")}</span>
              </Button>
              <Button compact variant="ghost"
                disabled={busy}
                aria-label={translate("立即发送待处理消息")}
                title={translate("立即发送")}
                onClick={() => void applyPendingAction(item.id, 'send-now')}
              >
                <PlayIcon size={11} />
                <span className="hidden @[520px]:inline">{translate("立即发送")}</span>
              </Button>
              <Button compact variant="ghost"
                disabled={busy}
                aria-label={translate("删除待处理消息")}
                title={translate("删除")}
                onClick={() => void applyPendingAction(item.id, 'remove')}
              >
                <CloseIcon size={12} />
                <span className="hidden @[520px]:inline">{translate("删除")}</span>
              </Button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
