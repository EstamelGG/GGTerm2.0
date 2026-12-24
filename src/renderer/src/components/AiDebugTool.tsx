import { getLanguage, translate } from '@shared/i18n'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bug,
  Check,
  ChevronDown,
  Copy,
  MonitorCog,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type {
  AiDebugRound,
  AiDebugRoundKind,
  AiDebugRoundSummary
} from '@shared/ai-debug'
import { getBridge } from '../state/bridge'
import { CloseIcon } from './Icons'
import { Modal } from './Modal'

type DebugFilter = 'all' | AiDebugRoundKind

function getKindLabel(kind: AiDebugRoundKind): string {
  switch (kind) {
    case 'model':
      return translate("模型")
    case 'judge':
      return translate("审批")
    case 'compaction':
      return translate("压缩")
  }
}

const KIND_BADGE_CLASSES: Record<AiDebugRoundKind, string> = {
  model: 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]',
  judge: 'bg-[var(--warning-bg)] text-[var(--warning-ink)]',
  compaction: 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
}

function getStatusLabel(status: AiDebugRoundSummary['status']): string {
  switch (status) {
    case 'running':
      return translate("运行中")
    case 'completed':
      return translate("完成")
    case 'failed':
      return translate("失败")
    case 'aborted':
      return translate("已中止")
  }
}

function formatJson(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(getLanguage(), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
}

function formatDuration(ms?: number): string {
  if (ms === undefined) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`
}

function formatTokens(summary: AiDebugRoundSummary): string {
  const usage = summary.usage
  if (!usage) return ''
  const parts: string[] = []
  if (usage.inputTokens !== undefined) parts.push(translate("入 {0}", { 0: usage.inputTokens }))
  if (usage.outputTokens !== undefined) parts.push(translate("出 {0}", { 0: usage.outputTokens }))
  if (usage.totalTokens !== undefined) parts.push(translate("总 {0}", { 0: usage.totalTokens }))
  return parts.join(' · ')
}

function formatMessageContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return formatJson(content)
  return content
    .map((part) => {
      if (!part || typeof part !== 'object') return formatJson(part)
      const record = part as Record<string, unknown>
      if (typeof record.text === 'string') return record.text
      if (record.type === 'image' || record.type === 'image_url') {
        return translate("[图片 {0}]", { 0: String(record.mediaType ?? record.mimeType ?? '') })
      }
      return formatJson(record)
    })
    .join('\n')
}

function roundTitle(summary: AiDebugRoundSummary, index: number): string {
  if (summary.kind === 'judge') return translate("审批判断")
  if (summary.kind === 'compaction') return translate("上下文压缩")
  return summary.stepNumber ? translate("第 {0} 轮", { 0: summary.stepNumber }) : translate("第 {0} 轮", { 0: index + 1 })
}

function DetailSection({
  title,
  defaultOpen = false,
  children
}: {
  title: string
  defaultOpen?: boolean
  children: React.ReactNode
}) {
  return (
    <details
      open={defaultOpen}
      className="group rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[12.5px] font-medium text-[var(--ink-primary)] [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <ChevronDown
          size={13}
          className="shrink-0 text-[var(--ink-secondary)] transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-[var(--border-hairline)] p-3">{children}</div>
    </details>
  )
}

function JsonBlock({ value }: { value: unknown }) {
  const text = formatJson(value)
  if (!text) return <span className="text-[12px] text-[var(--ink-secondary)]">{translate("（空）")}</span>
  return (
    <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-subtle)] p-2.5 font-mono text-[11.5px] leading-[1.55] text-[var(--ink-primary)]">
      {text}
    </pre>
  )
}

function RoundDetail({
  round,
  loading
}: {
  round: AiDebugRound | null
  loading: boolean
}) {
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])
  useEffect(() => {
    setCopied(false)
  }, [round?.id])

  if (!round) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-[12.5px] text-[var(--ink-secondary)]">
        {loading ? translate("正在读取调试详情…") : translate("选择左侧任意一轮查看请求、响应与工具结果")}
      </div>
    )
  }

  const toolCalls = round.toolCalls ?? []
  const messages = Array.isArray(round.messages) ? round.messages : []
  const judge = round.judge
  const parsedJudge = judge?.parsed

  const copyRound = () => {
    void navigator.clipboard?.writeText(JSON.stringify(round, null, 2))
    setCopied(true)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${KIND_BADGE_CLASSES[round.kind]}`}
          >
            {getKindLabel(round.kind)}
          </span>
          {round.agentLabel && (
            <span className="max-w-[240px] truncate rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]">
              {round.agentLabel}
            </span>
          )}
          <span className="font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
            {formatClock(round.startedAt)}
            {round.durationMs !== undefined ? ` · ${formatDuration(round.durationMs)}` : ''}
          </span>
          {round.modelLabel || round.modelId ? (
            <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">
              {round.modelLabel || round.modelId}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={copyRound}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? translate("已复制") : translate("复制 JSON")}</span>
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-secondary)]">
        <span>{translate("状态：")}<span
            className={
              round.status === 'failed'
                ? 'text-[var(--status-err-ink)]'
                : round.status === 'completed'
                  ? 'text-[var(--status-ok-ink)]'
                  : 'text-[var(--ink-primary)]'
            }
          >
            {getStatusLabel(round.status)}
          </span>
        </span>
        {formatTokens(round) && <span className="font-mono tabular-nums">{formatTokens(round)}</span>}
        {round.finishReason && <span className="font-mono">finish: {round.finishReason}</span>}
        {round.approvalPolicy && <span>{translate("策略：")}{round.approvalPolicy}</span>}
        {round.reasoningEffort && <span>{translate("思维：")}{round.reasoningEffort}</span>}
      </div>

      {round.error && (
        <div className="mt-2 flex items-start gap-2 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-2 text-[12px] leading-snug text-[var(--status-err-ink)]">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 whitespace-pre-wrap break-words">{round.error}</span>
        </div>
      )}

      {round.kind === 'judge' && (
        <div className="mt-3 space-y-2">
          {judge?.parseFailed && (
            <div className="flex items-start gap-2 rounded-lg bg-[var(--warning-bg)] px-2.5 py-2 text-[12px] leading-snug text-[var(--warning-ink)]">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              <span>{translate("自动审批返回无法解析，已回退为人工确认。下面是模型的原始输出。")}</span>
            </div>
          )}
          <div className="grid gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-[12px]">
            {judge?.toolName && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">{translate("工具")}</span>
                <span className="min-w-0 truncate font-mono text-[var(--ink-primary)]">
                  {judge.toolName}
                </span>
              </div>
            )}
            {judge?.action && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">{translate("动作")}</span>
                <span className="min-w-0 break-words text-[var(--ink-primary)]">{judge.action}</span>
              </div>
            )}
            {judge?.reason && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">{translate("理由")}</span>
                <span className="min-w-0 break-words text-[var(--ink-primary)]">{judge.reason}</span>
              </div>
            )}
            {parsedJudge && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">{translate("解析结果")}</span>
                <span className="min-w-0 break-words text-[var(--ink-primary)]">
                  {parsedJudge.needsApproval ? translate("需要审批") : translate("自动放行")}
                  {parsedJudge.reason ? ` · ${parsedJudge.reason}` : ''}
                </span>
              </div>
            )}
          </div>
          <DetailSection title={translate("模型原始输出")} defaultOpen>
            <JsonBlock value={judge?.rawOutput || translate("（空）")} />
          </DetailSection>
          <DetailSection title={translate("审批提示词")} defaultOpen={!judge?.parseFailed}>
            <div className="space-y-2">
              {round.instructions && (
                <div>
                  <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                    Instructions
                  </div>
                  <JsonBlock value={round.instructions} />
                </div>
              )}
              <div>
                <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                  Prompt
                </div>
                <JsonBlock value={judge?.prompt} />
              </div>
            </div>
          </DetailSection>
        </div>
      )}

      {round.kind !== 'judge' && (
        <div className="mt-3 space-y-2">
          {(round.text || round.reasoning || toolCalls.length > 0) && (
            <DetailSection title={translate("模型响应")} defaultOpen>
              <div className="space-y-3">
                {round.reasoning && (
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                      Reasoning
                    </div>
                    <JsonBlock value={round.reasoning} />
                  </div>
                )}
                {round.text && (
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                      Text
                    </div>
                    <JsonBlock value={round.text} />
                  </div>
                )}
                {toolCalls.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      Tool Calls ({toolCalls.length})
                    </div>
                    {toolCalls.map((call, index) => (
                      <div
                        key={`${call.toolCallId ?? call.toolName ?? 'tool'}-${index}`}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-2"
                      >
                        <div className="flex items-center gap-2 text-[11.5px] font-medium text-[var(--ink-primary)]">
                          <span className="font-mono">{call.toolName ?? 'tool'}</span>
                          {call.toolCallId && (
                            <span className="truncate font-mono text-[10.5px] font-normal text-[var(--ink-secondary)]">
                              {call.toolCallId}
                            </span>
                          )}
                        </div>
                        {call.input !== undefined && (
                          <div className="mt-2">
                            <div className="mb-1 text-[10.5px] text-[var(--ink-secondary)]">
                              Input
                            </div>
                            <JsonBlock value={call.input} />
                          </div>
                        )}
                        {call.output !== undefined && (
                          <div className="mt-2">
                            <div className="mb-1 text-[10.5px] text-[var(--ink-secondary)]">
                              Output
                            </div>
                            <JsonBlock value={call.output} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DetailSection>
          )}

          <DetailSection title={translate("发送给模型的内容（{0} 条消息）", { 0: messages.length })} defaultOpen>
            <div className="space-y-2">
              {round.instructions && (
                <div>
                  <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                    Instructions
                  </div>
                  <JsonBlock value={round.instructions} />
                </div>
              )}
              {messages.length === 0 ? (
                <div className="text-[12px] text-[var(--ink-secondary)]">{translate("（无消息）")}</div>
              ) : (
                messages.map((message, index) => {
                  const record =
                    message && typeof message === 'object'
                      ? (message as Record<string, unknown>)
                      : {}
                  const role = typeof record.role === 'string' ? record.role : 'message'
                  const content = formatMessageContent(record.content)
                  return (
                    <div
                      key={index}
                      className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--ink-secondary)]">
                        <span className="font-mono uppercase">{role}</span>
                        <span className="font-mono tabular-nums">#{index + 1}</span>
                      </div>
                      <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.55] text-[var(--ink-primary)]">
                        {content || translate("（空）")}
                      </pre>
                    </div>
                  )
                })
              )}
            </div>
          </DetailSection>
        </div>
      )}

      <div className="mt-2">
        <DetailSection title={translate("完整原始 JSON")}>
          <JsonBlock value={round} />
        </DetailSection>
      </div>
    </div>
  )
}

export function AiDebugTool({
  threadId,
  threadTitle
}: {
  threadId: string | null
  threadTitle?: string
}) {
  const bridge = useMemo(() => getBridge(), [])
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<DebugFilter>('all')
  const [summaries, setSummaries] = useState<AiDebugRoundSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<AiDebugRound | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [loadingList, setLoadingList] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogId = useId()

  const refreshList = useCallback(async () => {
    try {
      const next = await bridge.listAiDebugRounds(threadId)
      setSummaries(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : translate("读取 AI 调试记录失败"))
    }
  }, [bridge, threadId])

  useEffect(() => {
    if (!open) return
    setLoadingList(true)
    void refreshList().finally(() => setLoadingList(false))
    const timer = window.setInterval(() => {
      void refreshList()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [open, refreshList])

  useEffect(() => {
    if (!open) return
    setSelectedId((current) => {
      if (current && summaries.some((item) => item.id === current)) return current
      return summaries.at(-1)?.id ?? null
    })
  }, [open, summaries])

  const selectedSummary = summaries.find((item) => item.id === selectedId) ?? null
  useEffect(() => {
    if (!open || !selectedId) {
      setDetail(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    void bridge
      .getAiDebugRound(selectedId)
      .then((round) => {
        if (!cancelled) setDetail(round)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : translate("读取轮次详情失败"))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [bridge, open, selectedId, selectedSummary?.status, selectedSummary?.finishedAt])

  const visibleSummaries = useMemo(() => {
    const filtered =
      filter === 'all' ? summaries : summaries.filter((item) => item.kind === filter)
    return filtered
  }, [filter, summaries])

  const counts = useMemo(
    () => ({
      all: summaries.length,
      model: summaries.filter((item) => item.kind === 'model').length,
      judge: summaries.filter((item) => item.kind === 'judge').length,
      compaction: summaries.filter((item) => item.kind === 'compaction').length
    }),
    [summaries]
  )

  const handleClear = async () => {
    await bridge.clearAiDebugRounds(threadId)
    setSummaries([])
    setSelectedId(null)
    setDetail(null)
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={translate("AI 调试")}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={translate("AI 调试（查看每轮模型 / 审批调用）")}
        className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
          open
            ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        <Bug size={15} strokeWidth={1.9} />
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={translate("AI 调试")}
        className="@container flex h-[min(760px,88dvh)] max-w-[1040px] flex-col overflow-hidden"
        panelProps={{ id: dialogId }}
      >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-primary)]">
                    <Bug size={15} />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-semibold leading-tight text-[var(--ink-primary)]">{translate("AI 调试")}</h2>
                    <p className="mt-0.5 truncate text-[11.5px] text-[var(--ink-secondary)]">
                      {threadTitle ? `${threadTitle} · ` : ''}{translate("每轮模型调用、审批判断与上下文压缩（仅本次运行期间保留）")}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => bridge.windowOpenDevTools()}
                    title={translate("打开 UI 开发者工具")}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <MonitorCog size={13} />
                    <span>UI DevTools</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshList()}
                    title={translate("刷新")}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <RefreshCw size={13} className={loadingList ? 'animate-spin' : undefined} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClear()}
                    title={threadId ? translate("清空当前会话调试记录") : translate("清空全部调试记录")}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-err-ink)]"
                  >
                    <Trash2 size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label={translate("关闭 AI 调试")}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden @[760px]:flex-row">
                <aside className="flex max-h-[42%] shrink-0 flex-col border-b border-[var(--border-panel)] bg-[var(--bg-sidebar)]/45 @[760px]:max-h-none @[760px]:w-[300px] @[760px]:border-b-0 @[760px]:border-r">
                  <div className="flex shrink-0 flex-wrap items-center gap-1 px-2.5 py-2">
                    {(
                      [
                        ['all', translate("全部")],
                        ['model', translate("模型")],
                        ['judge', translate("审批")],
                        ['compaction', translate("压缩")]
                      ] as Array<[DebugFilter, string]>
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setFilter(value)}
                        className={`rounded-md px-2 py-1 text-[11.5px] transition-colors ${
                          filter === value
                            ? 'bg-[var(--accent-soft-bg)] font-medium text-[var(--accent-soft-ink)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {label} {counts[value]}
                      </button>
                    ))}
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                    {error && (
                      <div className="mb-2 rounded-lg bg-[var(--status-err-bg)] px-2 py-1.5 text-[11.5px] text-[var(--status-err-ink)]">
                        {error}
                      </div>
                    )}
                    {visibleSummaries.length === 0 ? (
                      <div className="px-3 py-8 text-center text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                        {loadingList ? translate("正在读取…") : translate("还没有 AI 调用记录。发送一条消息后再打开查看。")}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {visibleSummaries
                          .map((summary, index) => ({ summary, index }))
                          .reverse()
                          .map(({ summary, index }) => {
                            const selected = summary.id === selectedId
                            return (
                              <button
                                key={summary.id}
                                type="button"
                                onClick={() => setSelectedId(summary.id)}
                                className={`w-full rounded-xl border px-2.5 py-2 text-left transition-colors ${
                                  selected
                                    ? 'border-[var(--accent)]/35 bg-[var(--accent-soft-bg)]'
                                    : 'border-transparent hover:bg-[var(--bg-hover)]'
                                }`}
                              >
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                      summary.status === 'running'
                                        ? 'bg-[var(--accent)]'
                                        : summary.status === 'failed'
                                          ? 'bg-[var(--status-err-dot)]'
                                          : summary.status === 'aborted'
                                            ? 'bg-[var(--ink-secondary)]/50'
                                            : 'bg-[var(--status-ok-dot)]'
                                    }`}
                                  />
                                  <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                                    {roundTitle(summary, index)}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium ${KIND_BADGE_CLASSES[summary.kind]}`}
                                  >
                                    {getKindLabel(summary.kind)}
                                  </span>
                                  <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                                    {formatClock(summary.startedAt)}
                                  </span>
                                </div>
                                <div className="mt-1 line-clamp-2 break-words text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                                  {summary.preview || translate("（无摘要）")}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[10.5px] text-[var(--ink-secondary)]">
                                  {summary.durationMs !== undefined && (
                                    <span className="font-mono tabular-nums">
                                      {formatDuration(summary.durationMs)}
                                    </span>
                                  )}
                                  {formatTokens(summary) && (
                                    <span className="font-mono tabular-nums">
                                      {formatTokens(summary)}
                                    </span>
                                  )}
                                  {summary.judgeParseFailed && (
                                    <span className="font-medium text-[var(--warning-ink)]">{translate("解析失败")}</span>
                                  )}
                                </div>
                              </button>
                            )
                          })}
                      </div>
                    )}
                  </div>
                </aside>
                <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <RoundDetail round={detail?.id === selectedId ? detail : null} loading={detailLoading} />
                </section>
              </div>
      </Modal>
    </>
  )
}
