import { getLanguage, translate } from '@shared/i18n'
import { Box, Info } from 'lucide-react'
import { getReasoningEffortLabel } from '@shared/reasoning-effort'
import type { ModelSelectionChange } from '@shared/types'
import { formatActivityDateLabel } from '../utils/activity-groups'

export function ModelChangeNotice({ change }: { change: ModelSelectionChange }) {
  const { from, to, createdAt } = change
  const date = new Date(createdAt)
  const time = date.toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const modelChanged = from.id !== to.id
  const effortChanged = from.effort !== to.effort
  const label = (model: typeof from) => from.label === to.label ? model.id : model.label
  const hint = translate("更改从下一条消息开始生效，不影响正在生成的回复。")

  return (
    <div role="status" className="space-y-5 py-2 text-center text-[13px] text-[var(--ink-secondary)]">
      <time dateTime={date.toISOString()} className="block tabular-nums opacity-80">
        {formatActivityDateLabel(createdAt)} {time}
      </time>
      <div className="flex items-center justify-center gap-3 @[560px]:gap-8">
        <span className="hidden h-px min-w-3 flex-1 @[320px]:block bg-[var(--border-hairline)]" />
        <div className="flex min-w-0 items-center gap-2 leading-5">
          <Box size={15} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            {modelChanged && <p>{translate("模型已从 {0} 更改为 {1}。", { 0: label(from), 1: label(to) })}</p>}
            {effortChanged && (
              <p>{translate("思维强度已从「{0}」更改为「{1}」。", {
                0: getReasoningEffortLabel(from.effort),
                1: getReasoningEffortLabel(to.effort)
              })}</p>
            )}
          </div>
          <span title={hint} role="img" aria-label={hint} className="shrink-0 cursor-help">
            <Info size={12} strokeWidth={1.6} aria-hidden="true" />
          </span>
        </div>
        <span className="hidden h-px min-w-3 flex-1 @[320px]:block bg-[var(--border-hairline)]" />
      </div>
    </div>
  )
}
