import { translate } from '@shared/i18n'
import type { ProjectRecord, ThreadRecord } from '@shared/types'
import { ConfirmDialog } from './ConfirmDialog'
import { FolderMoveIcon } from './Icons'

export interface ThreadMove {
  threads: ThreadRecord[]
  project: ProjectRecord
}

interface MoveThreadsDialogProps {
  move: ThreadMove | null
  onCancel: () => void
  onConfirm: (move: ThreadMove) => void
}

const panel = 'break-words rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[var(--ink-primary)]'

function MoveName({ children }: { children: string }) {
  return (
    <div className={panel}>
      <span className="font-bold text-[var(--accent)]">{translate("「")}</span>
      <span className="ui-item-title font-medium">{children}</span>
      <span className="font-bold text-[var(--accent)]">{translate("」")}</span>
    </div>
  )
}

export function MoveThreadsDialog({ move, onCancel, onConfirm }: MoveThreadsDialogProps) {
  const count = move?.threads.length ?? 0
  const names = move?.threads.slice(0, 3).map(thread => thread.title || translate("未命名会话")) ?? []
  return (
    <ConfirmDialog
      open={Boolean(move)}
      title={count === 1 ? translate("是否将会话：") : translate("移动 {0} 个会话？", { 0: count })}
      description={move ? (
        <div className="space-y-2.5">
          {count === 1 ? <MoveName>{names[0] ?? translate("未命名会话")}</MoveName> : (
            <div className={panel}>
              <div className="ui-item-title">{translate("共")} {count} {translate("个会话")}</div>
              <div className="ui-metadata mt-1 text-[var(--ink-secondary)]">
                {names.join(translate("、"))}
                {count > names.length && ' ' + translate("等 {0} 个会话", { 0: count })}
              </div>
            </div>
          )}
          <div className="ui-field-label flex items-center gap-1.5 px-1 text-[var(--ink-secondary)]">
            <FolderMoveIcon size={14} className="shrink-0 text-[var(--accent)]" />
            <span>{translate("移至项目：")}</span>
          </div>
          <MoveName>{move.project.name}</MoveName>
        </div>
      ) : ''}
      confirmLabel={count > 1 ? translate("移动 {0} 个会话", { 0: count }) : translate("移动")}
      tone="primary"
      onCancel={onCancel}
      onConfirm={() => { if (move) onConfirm(move) }}
    />
  )
}
