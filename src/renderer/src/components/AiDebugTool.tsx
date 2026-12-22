import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { getBridge } from '../state/bridge'
import { CloseIcon } from './Icons'

type DebugFilter = 'all' | AiDebugRoundKind

const KIND_LABELS: Record<AiDebugRoundKind, string> = {
  model: '模型',
  judge: '审批',
  compaction: '压缩'
}

const KIND_BADGE_CLASSES: Record<AiDebugRoundKind, string> = {
  model: 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]',
  judge: 'bg-[var(--warning-bg)] text-[var(--warning-ink)]',
  compaction: 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
}

const STATUS_LABELS: Record<AiDebugRoundSummary['status'], string> = {
  running: '运行中',
  completed: '完成',
  failed: '失败',
  aborted: '已中止'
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
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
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
  if (usage.inputTokens !== undefined) parts.push(`入 ${usage.inputTokens}`)
  if (usage.outputTokens !== undefined) parts.push(`出 ${usage.outputTokens}`)
  if (usage.totalTokens !== undefined) parts.push(`总 ${usage.totalTokens}`)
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
        return `[图片 ${String(record.mediaType ?? record.mimeType ?? '')}]`
      }
      return formatJson(record)
    })
    .join('\n')
}

function roundTitle(summary: AiDebugRoundSummary, index: number): string {
  if (summary.kind === 'judge') return '审批判断'
  if (summary.kind === 'compaction') return '上下文压缩'
  return summary.stepNumber ? `第 ${summary.stepNumber} 轮` : `第 ${index + 1} 轮`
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
  if (!text) return <span className="text-[12px] text-[var(--ink-secondary)]">（空）</span>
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
        {loading ? '正在读取调试详情…' : '选择左侧任意一轮查看请求、响应与工具结果'}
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
            {KIND_LABELS[round.kind]}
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
          <span>{copied ? '已复制' : '复制 JSON'}</span>
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-secondary)]">
        <span>
          状态：
          <span
            className={
              round.status === 'failed'
                ? 'text-[var(--status-err-ink)]'
                : round.status === 'completed'
                  ? 'text-[var(--status-ok-ink)]'
                  : 'text-[var(--ink-primary)]'
            }
          >
            {STATUS_LABELS[round.status]}
          </span>
        </span>
        {formatTokens(round) && <span className="font-mono tabular-nums">{formatTokens(round)}</span>}
        {round.finishReason && <span className="font-mono">finish: {round.finishReason}</span>}
        {round.approvalPolicy && <span>策略：{round.approvalPolicy}</span>}
        {round.reasoningEffort && <span>思维：{round.reasoningEffort}</span>}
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
              <span>自动审批返回无法解析，已回退为人工确认。下面是模型的原始输出。</span>
            </div>
          )}
          <div className="grid gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-[12px]">
            {judge?.toolName && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">工具</span>
                <span className="min-w-0 truncate font-mono text-[var(--ink-primary)]">
                  {judge.toolName}
                </span>
              </div>
            )}
            {judge?.action && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">动作</span>
                <span className="min-w-0 break-words text-[var(--ink-primary)]">{judge.action}</span>
              </div>
            )}
            {judge?.reason && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">理由</span>
                <span className="min-w-0 break-words text-[var(--ink-primary)]">{judge.reason}</span>
              </div>
            )}
            {parsedJudge && (
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-[var(--ink-secondary)]">解析结果</span>
                <span className="min-w-0 break-words text-[var(--ink-primary)]">
                  {parsedJudge.needsApproval ? '需要审批' : '自动放行'}
                  {parsedJudge.reason ? ` · ${parsedJudge.reason}` : ''}
                </span>
              </div>
            )}
          </div>
          <DetailSection title="模型原始输出" defaultOpen>
            <JsonBlock value={judge?.rawOutput || '（空）'} />
          </DetailSection>
          <DetailSection title="审批提示词" defaultOpen={!judge?.parseFailed}>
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
            <DetailSection title="模型响应" defaultOpen>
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
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 p-2"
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

          <DetailSection title={`发送给模型的内容（${messages.length} 条消息）`} defaultOpen>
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
                <div className="text-[12px] text-[var(--ink-secondary)]">（无消息）</div>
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
                        {content || '（空）'}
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
        <DetailSection title="完整原始 JSON">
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
  const overlayZIndex = useOverlayZIndex(open)
  const [filter, setFilter] = useState<DebugFilter>('all')
  const [summaries, setSummaries] = useState<AiDebugRoundSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<AiDebugRound | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [loadingList, setLoadingList] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const dialogId = useId()

  useDismissable({
    open,
    onDismiss: () => setOpen(false),
    ignoreRefs: [panelRef],
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const refreshList = useCallback(async () => {
    try {
      const next = await bridge.listAiDebugRounds(threadId)
      setSummaries(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 AI 调试记录失败')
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
        if (!cancelled) setError(err instanceof Error ? err.message : '读取轮次详情失败')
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
        aria-label="AI 调试"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="AI 调试（查看每轮模型 / 审批调用）"
        className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
          open
            ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        <Bug size={15} strokeWidth={1.9} />
      </button>

      {open &&
        overlayZIndex !== null &&
        createPortal(
          <div
            className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/30 p-3 sm:p-5"
            style={{ zIndex: overlayZIndex }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setOpen(false)
            }}
          >
            <div
              ref={panelRef}
              id={dialogId}
              role="dialog"
              aria-modal="true"
              aria-label="AI 调试"
              className="@container flex h-[min(760px,88dvh)] w-full max-w-[1040px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-primary)]">
                    <Bug size={15} />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-semibold leading-tight text-[var(--ink-primary)]">
                      AI 调试
                    </h2>
                    <p className="mt-0.5 truncate text-[11.5px] text-[var(--ink-secondary)]">
                      {threadTitle ? `${threadTitle} · ` : ''}
                      每轮模型调用、审批判断与上下文压缩（仅本次运行期间保留）
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => bridge.windowOpenDevTools()}
                    title="打开 UI 开发者工具"
                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <MonitorCog size={13} />
                    <span>UI DevTools</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshList()}
                    title="刷新"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <RefreshCw size={13} className={loadingList ? 'animate-spin' : undefined} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClear()}
                    title={threadId ? '清空当前会话调试记录' : '清空全部调试记录'}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-err-ink)]"
                  >
                    <Trash2 size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="关闭 AI 调试"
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
                        ['all', '全部'],
                        ['model', '模型'],
                        ['judge', '审批'],
                        ['compaction', '压缩']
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
                        {loadingList ? '正在读取…' : '还没有 AI 调用记录。发送一条消息后再打开查看。'}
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
                                    ? 'border-[var(--accent)]/35 bg-[var(--accent-soft-bg)]/70'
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
                                    {KIND_LABELS[summary.kind]}
                                  </span>
                                  <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                                    {formatClock(summary.startedAt)}
                                  </span>
                                </div>
                                <div className="mt-1 line-clamp-2 break-words text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                                  {summary.preview || '（无摘要）'}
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
                                    <span className="font-medium text-[var(--warning-ink)]">
                                      解析失败
                                    </span>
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
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
