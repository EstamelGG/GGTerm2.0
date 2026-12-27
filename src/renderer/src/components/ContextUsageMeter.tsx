import { useMemo } from 'react'
import { translate } from '@shared/i18n'
import { AUTO_COMPACTION_WARNING_RATIO } from '@shared/context-window'
import { estimateTextTokens } from '@shared/token-budget'
import type { ContextUsageProfile } from '@shared/ipc'
import type { ChatMessage } from '@shared/types'
import { useI18n } from '../i18n'

const CONTEXT_RING_RADIUS = 5
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS
const AUTO_COMPACTION_WARNING_PERCENT = Math.ceil(AUTO_COMPACTION_WARNING_RATIO * 100)

function formatCompactTokenCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  }
  if (value >= 100_000) {
    return `${Math.round(value / 1000)}K`
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}K`
  }
  return String(value)
}

function formatContextShare(tokens: number, totalUsed: number): string {
  if (tokens <= 0 || totalUsed <= 0) return '0%'
  const percent = (tokens / totalUsed) * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

interface ContextUsageMeterProps {
  windowSize: number
  messages: ChatMessage[]
  contextUsageProfile: ContextUsageProfile | null
  composerDraft: string
  imageCount: number
}

export function ContextUsageMeter({
  windowSize,
  messages,
  contextUsageProfile,
  composerDraft,
  imageCount
}: ContextUsageMeterProps) {
  const { language } = useI18n()
  const buckets = useMemo(() => {
    const compactedMessageIds = new Set(contextUsageProfile?.compactedMessageIds ?? [])
    const totals = {
      system: contextUsageProfile?.systemPromptTokens ?? 0,
      toolDefinitions: contextUsageProfile?.toolDefinitionTokens ?? 0,
      historySummary: contextUsageProfile?.historySummaryTokens ?? 0,
      conversation: 0,
      tools: 0,
      subagents: 0
    }
    for (const message of messages) {
      if (compactedMessageIds.has(message.id)) continue
      for (const part of message.parts) {
        if (part.type === 'text' || part.type === 'steering') {
          totals.conversation += estimateTextTokens(part.text)
          if (part.type === 'steering') totals.conversation += (part.images?.length ?? 0) * 1024
        } else if (part.type === 'image') {
          totals.conversation += 1024
        } else if (part.type === 'execution-badge') {
          const statusLabel =
            part.status === 'completed'
              ? translate("成功")
              : part.status === 'running'
                ? translate("运行中")
                : translate("失败")
          const toolLabel = part.toolName ? `/${part.toolName}` : ''
          const section = [
            translate("工具执行记录{0}：{1} · {2} → {3}", { 0: toolLabel, 1: part.hostAlias, 2: part.command, 3: statusLabel }),
            part.resultSummary?.trim()
              ? translate("执行结果：{0}", { 0: part.resultSummary.trim().slice(0, 1200) })
              : ''
          ]
            .filter(Boolean)
            .join('\n')
          totals.tools += estimateTextTokens(section)
        } else if (part.type === 'approval-request') {
          if (part.status === 'pending') continue
          if (part.status === 'approved') {
            if (part.resultSummary?.trim()) {
              totals.tools += estimateTextTokens(
                translate("已批准操作记录：{0} · {1} → {2}", { 0: part.hostAlias, 1: part.command, 2: part.resultSummary.trim() })
              )
            }
            continue
          }
          const statusLabel =
            part.status === 'executed'
              ? translate("已执行")
              : part.status === 'rejected'
                ? translate("已拒绝")
                : translate("失败")
          totals.tools += estimateTextTokens(
            [
              translate("操作记录（{0}）：{1} · {2}", { 0: statusLabel, 1: part.hostAlias, 2: part.command }),
              part.reason?.trim() ? translate("原因：{0}", { 0: part.reason.trim() }) : '',
              part.resultSummary?.trim() ? translate("结果：{0}", { 0: part.resultSummary.trim() }) : ''
            ]
              .filter(Boolean)
              .join('\n')
          )
        } else if (part.type === 'user-choice-request') {
          const section = [
            translate("[用户选择：{0}] {1}", { 0: part.status, 1: part.question }),
            ...part.options.map((option) => `- ${option.label}`),
            part.status === 'answered' && part.answer
              ? translate("回答：{0}{1}", { 0: part.isCustom ? translate("{0}：", { 0: part.otherLabel || translate("其他") }) : '', 1: part.answer })
              : ''
          ]
            .filter(Boolean)
            .join('\n')
          totals.tools += estimateTextTokens(section)
        } else if (part.type === 'secret-request') {
          totals.conversation += estimateTextTokens(
            [part.title ?? '', part.question, part.hostAlias ?? '', part.username ?? '']
              .filter(Boolean)
              .join(' ')
          )
        } else if (part.type === 'subagent-summary') {
          totals.subagents += estimateTextTokens(translate("[子任务摘要] {0}", { 0: part.label }))
        }
      }
    }
    return totals
  }, [messages, contextUsageProfile, language])

  const categories = [
    {
      key: 'system',
      label: translate("系统提示"),
      tokens: buckets.system,
      color: 'var(--context-system)'
    },
    {
      key: 'toolDefinitions',
      label: translate("工具定义"),
      tokens: buckets.toolDefinitions,
      color: 'var(--context-tool-definition)'
    },
    {
      key: 'historySummary',
      label: translate("历史摘要"),
      tokens: buckets.historySummary,
      color: 'var(--context-summary)'
    },
    {
      key: 'conversation',
      label: translate("对话内容"),
      tokens: buckets.conversation,
      color: 'var(--context-conversation)'
    },
    {
      key: 'tools',
      label: translate("工具调用"),
      tokens: buckets.tools,
      color: 'var(--context-tool-call)'
    },
    {
      key: 'subagents',
      label: translate("子任务摘要"),
      tokens: buckets.subagents,
      color: 'var(--context-subagent)'
    },
    {
      key: 'draft',
      label: translate("输入草稿"),
      tokens: estimateTextTokens(composerDraft) + imageCount * 1024,
      color: 'var(--context-draft)'
    }
  ]
  const used = categories.reduce((sum, item) => sum + item.tokens, 0)
  const percent = used > 0 ? Math.min(100, Math.max(1, Math.round((used / windowSize) * 100))) : 0
  const contextUsageTone = percent >= 90
    ? 'critical'
    : percent >= AUTO_COMPACTION_WARNING_PERCENT ? 'warning' : 'normal'
  const contextUsageColor =
    contextUsageTone === 'critical'
      ? 'var(--status-err-ink)'
      : contextUsageTone === 'warning'
        ? 'var(--warning)'
        : 'var(--ink-secondary)'
  const visibleContextCategories = categories.filter((item) => item.tokens > 0)

  return (
    <span
      role="meter"
      tabIndex={0}
      aria-label={translate("上下文占用 {0}%：{1}", { 0: percent, 1: visibleContextCategories
        .map(
          (item) =>
            `${item.label} ${formatContextShare(item.tokens, used)}`
        )
        .join(translate("，")) })}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="group relative hidden h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 ui-count tabular-nums @[540px]:inline-flex"
      style={{ color: contextUsageColor }}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        className="shrink-0 -rotate-90"
        aria-hidden="true"
      >
        <circle
          cx="6"
          cy="6"
          r={CONTEXT_RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeWidth="2"
        />
        {percent > 0 && (
          <circle
            cx="6"
            cy="6"
            r={CONTEXT_RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={CONTEXT_RING_CIRCUMFERENCE}
            strokeDashoffset={
              CONTEXT_RING_CIRCUMFERENCE *
              (1 - percent / 100)
            }
          />
        )}
      </svg>
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 w-[246px] -translate-x-1/2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5 text-left ui-metadata text-[var(--ink-primary)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <span className="flex items-center justify-between gap-3">
          <span className="text-[var(--ink-secondary)]">{translate("上下文窗口")}</span>
          <span className="ui-metadata tabular-nums text-[var(--ink-secondary)]">{(translate("约") + " ")}{formatCompactTokenCount(used)} /{' '}
            {formatCompactTokenCount(windowSize)}
          </span>
        </span>
        <span className="mt-0.5 block ui-total font-semibold">{translate("已用")}{' '}
          <span
            className={
              contextUsageTone === 'normal' ? undefined : 'font-medium'
            }
            style={
              contextUsageTone === 'normal'
                ? undefined
                : { color: contextUsageColor }
            }
          >
            {percent}%
          </span>
        </span>
        <span className="mt-2 flex h-1.5 w-full items-center gap-[3px]">
          {visibleContextCategories.map((item) => (
            <span
              key={item.key}
              aria-hidden="true"
              className="block h-full min-w-[3px] rounded-full transition-[flex-grow] duration-300 ease-out"
              style={{
                flexGrow: item.tokens,
                flexBasis: 0,
                backgroundColor: item.color
              }}
            />
          ))}
        </span>
        <span className="mt-2 block space-y-1">
          {visibleContextCategories.map((item) => (
            <span
              key={item.key}
              className="flex items-center justify-between gap-2 ui-metadata"
            >
              <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                {item.label}
              </span>
              <span className="shrink-0 tabular-nums text-[var(--ink-primary)]">
                {formatContextShare(item.tokens, used)}
              </span>
            </span>
          ))}
        </span>
      </span>
    </span>
  )
}
