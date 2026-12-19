import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { SubAgentMessage, SubAgentRun } from '@shared/types'
import type { ComposerPredictInput, ComposerPredictResult } from '@shared/ipc'
import {
  ActivityRingIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  SubAgentGlyph,
  TerminalPromptIcon
} from './Icons'
import { Collapse } from './Collapse'
import { MarkdownBlocks } from './MarkdownBlocks'

interface SubAgentChatProps {
  runs: SubAgentRun[]
  focusRunId?: string
  contextMode: 'session' | 'asset'
  onSendMessage: (
    runId: string,
    message: string
  ) => Promise<{ ok: boolean; error?: string; run?: SubAgentRun }>
  onPredictComposer: (input: ComposerPredictInput) => Promise<ComposerPredictResult>
}

function getSubAgentStatusLabel(status: SubAgentRun['status']): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'waiting-approval':
      return '待确认'
    case 'completed':
      return '已完成'
    case 'paused':
      return '已暂停'
    case 'failed':
      return '异常'
  }
}

function SubAgentStepIcon({ status }: { status: SubAgentRun['steps'][number]['status'] }) {
  if (status === 'done') {
    return <CheckIcon size={12} className="text-[var(--status-ok-dot)]" />
  }
  if (status === 'running') {
    return <ActivityRingIcon size={12} />
  }
  return (
    <span
      aria-hidden="true"
      className="mt-1 block h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
    />
  )
}

export function SubAgentChat({
  runs,
  focusRunId,
  contextMode,
  onSendMessage,
  onPredictComposer
}: SubAgentChatProps) {
  const initialRunId =
    focusRunId && runs.some((run) => run.id === focusRunId) ? focusRunId : runs[0]?.id ?? ''
  const [selectedRunId, setSelectedRunId] = useState(initialRunId)
  const [stepsOpen, setStepsOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [replyPrediction, setReplyPrediction] = useState<{
    key: string
    text: string
  } | null>(null)
  const [predictionDismissedKey, setPredictionDismissedKey] = useState<string | null>(null)
  const [predictionLoading, setPredictionLoading] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const stickBottomRef = useRef(true)
  const lastFocusRunIdRef = useRef(focusRunId)
  const lastRunIdRef = useRef<string | null>(null)
  const onPredictComposerRef = useRef(onPredictComposer)
  onPredictComposerRef.current = onPredictComposer

  useEffect(() => {
    if (focusRunId && focusRunId !== lastFocusRunIdRef.current && runs.some((run) => run.id === focusRunId)) {
      setSelectedRunId(focusRunId)
    }
    lastFocusRunIdRef.current = focusRunId
  }, [focusRunId, runs])

  useEffect(() => {
    if (runs.length === 0) {
      setSelectedRunId('')
      return
    }
    if (!runs.some((run) => run.id === selectedRunId)) {
      setSelectedRunId(
        focusRunId && runs.some((run) => run.id === focusRunId)
          ? focusRunId
          : runs[0]!.id
      )
    }
  }, [runs, selectedRunId, focusRunId])

  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? runs[0] ?? null
  const selectedIndex = selectedRun ? runs.findIndex((run) => run.id === selectedRun.id) : -1
  const messages = selectedRun?.messages ?? []
  const lastMessage = messages[messages.length - 1]

  useEffect(() => {
    const runChanged = lastRunIdRef.current !== (selectedRun?.id ?? null)
    if (runChanged) {
      lastRunIdRef.current = selectedRun?.id ?? null
      stickBottomRef.current = true
      setDraft('')
      setSendError(null)
      setStepsOpen(false)
    }
    const node = scrollRef.current
    if (!node) return
    if (runChanged || stickBottomRef.current) {
      requestAnimationFrame(() => {
        const current = scrollRef.current
        if (current) current.scrollTop = current.scrollHeight
      })
    }
  }, [
    selectedRun?.id,
    selectedRun?.status,
    selectedRun?.updatedAt,
    messages.length,
    lastMessage?.content.length
  ])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(160, Math.max(26, el.scrollHeight))}px`
  }, [draft, selectedRun?.id])

  const lastSubMessage = messages[messages.length - 1]
  const predictionKey =
    selectedRun &&
    lastSubMessage?.from === 'subagent' &&
    selectedRun.status !== 'running' &&
    selectedRun.status !== 'waiting-approval'
      ? `${selectedRun.id}:${lastSubMessage.id}:${lastSubMessage.content.length}`
      : null

  useEffect(() => {
    if (!predictionKey || !selectedRun || predictionDismissedKey === predictionKey) {
      setPredictionLoading(false)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      setPredictionLoading(true)
      void onPredictComposerRef
        .current({ subagentRunId: selectedRun.id })
        .then((result) => {
          if (cancelled) return
          setPredictionLoading(false)
          const suggestion = result.ok ? result.suggestion?.trim() : ''
          if (suggestion) {
            setReplyPrediction({ key: predictionKey, text: suggestion })
          } else {
            setReplyPrediction((prev) => (prev?.key === predictionKey ? null : prev))
          }
        })
        .catch(() => {
          if (!cancelled) setPredictionLoading(false)
        })
    }, 700)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      setPredictionLoading(false)
    }
  }, [predictionKey, predictionDismissedKey, selectedRun?.id])

  const visiblePrediction =
    replyPrediction &&
    predictionKey &&
    replyPrediction.key === predictionKey &&
    draft.length === 0 &&
    !sending
      ? replyPrediction.text
      : null
  const showPredictionLoading =
    predictionLoading && draft.length === 0 && !sending && !visiblePrediction

  if (!selectedRun) {
    return (
      <div className="p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
        {contextMode === 'asset' ? '该主机暂无 Agent 会话' : '暂无子 Agent'}
      </div>
    )
  }

  const isRunActive =
    selectedRun.status === 'running' || selectedRun.status === 'waiting-approval'

  const submitMessage = async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    setSendError(null)
    try {
      const result = await onSendMessage(selectedRun.id, text)
      if (!result.ok) {
        setSendError(result.error ?? '发送消息失败')
        return
      }
      setDraft('')
      stickBottomRef.current = true
      requestAnimationFrame(() => {
        const node = scrollRef.current
        if (node) node.scrollTop = node.scrollHeight
        textareaRef.current?.focus()
      })
    } catch (error) {
      setSendError(error instanceof Error ? error.message : '发送消息失败')
    } finally {
      setSending(false)
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submitMessage()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && visiblePrediction) {
      event.preventDefault()
      setPredictionDismissedKey(predictionKey)
      setReplyPrediction(null)
      return
    }
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      visiblePrediction
    ) {
      event.preventDefault()
      const suggestion = visiblePrediction
      setReplyPrediction(null)
      setDraft(suggestion)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus({ preventScroll: true })
        el.setSelectionRange(suggestion.length, suggestion.length)
      })
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submitMessage()
    }
  }

  const renderMessage = (message: SubAgentMessage) => {
    if (message.from === 'parent' || message.from === 'user') {
      return (
        <div
          key={message.id}
          title={message.from === 'user' ? '你（人工插话）' : '主代理'}
          className="flex w-full items-end justify-end"
        >
          <div
            className="max-w-[82%] select-text break-words rounded-2xl bg-[var(--bg-bubble)] px-4 py-2 text-[14px] leading-[1.6] text-[var(--ink-primary)]"
          >
            <MarkdownBlocks content={message.content} />
          </div>
        </div>
      )
    }
    return (
      <div key={message.id} className="min-w-0 select-text">
        <MarkdownBlocks content={message.content} />
        {message.kind === 'question' && (
          <span className="mt-1 inline-flex w-fit items-center rounded-md bg-[var(--status-warn-bg)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-warn-ink)]">
            等待主代理回复
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {runs.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/45 px-2 py-1.5">
          {runs.map((run, idx) => {
            const active = run.id === selectedRun.id
            return (
              <button
                key={run.id}
                type="button"
                aria-pressed={active}
                title={run.title}
                onClick={() => setSelectedRunId(run.id)}
                className={`flex min-w-0 max-w-[190px] shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] transition-colors ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {run.status === 'running' || run.status === 'waiting-approval' ? (
                  <ActivityRingIcon size={10} className="shrink-0" />
                ) : (
                  <SubAgentGlyph variant={idx} size={12} />
                )}
                <span className="truncate">{run.title}</span>
              </button>
            )
          })}
        </div>
      )}

      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <SubAgentGlyph variant={Math.max(0, selectedIndex)} size={14} />
            <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
              {selectedRun.title}
            </span>
            {(selectedRun.modelLabel || selectedRun.modelId) && (
              <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                {selectedRun.modelLabel || selectedRun.modelId}
              </span>
            )}
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 pt-0.5 text-[12px] text-[var(--ink-secondary)]">
          {(selectedRun.status === 'running' || selectedRun.status === 'waiting-approval') && (
            <ActivityRingIcon size={11} />
          )}
          {selectedRun.status === 'completed' && (
            <CheckIcon size={11} className="text-[var(--status-ok-dot)]" />
          )}
          {selectedRun.status === 'failed' && (
            <CloseIcon size={10} className="text-[var(--status-err-dot)]" />
          )}
          <span>{getSubAgentStatusLabel(selectedRun.status)}</span>
        </span>
      </div>

      <div
        ref={scrollRef}
        onWheel={(event) => {
          if (event.deltaY < 0) stickBottomRef.current = false
        }}
        onScroll={(event) => {
          const el = event.currentTarget
          stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3.5 py-4 @[480px]:px-6"
      >
        <div className="mx-auto w-full max-w-[700px]">
          {selectedRun.steps.length > 0 && (
            <div className="mb-3">
              <button
                type="button"
                aria-expanded={stepsOpen}
                onClick={() => setStepsOpen((open) => !open)}
                className="inline-flex items-center gap-2 rounded-lg py-0.5 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <span className="relative z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center text-[var(--ink-secondary)]">
                  {selectedRun.status === 'running' ? (
                    <ActivityRingIcon size={11} />
                  ) : (
                    <TerminalPromptIcon size={11} strokeWidth={1.8} />
                  )}
                </span>
                <span>已执行 {selectedRun.steps.length} 步</span>
                <ChevronRightIcon
                  size={12}
                  className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    stepsOpen ? 'rotate-90' : ''
                  }`}
                />
              </button>
              <Collapse open={stepsOpen}>
                <div className="ml-7 pt-2">
                  <ul className="space-y-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5">
                    {selectedRun.steps.map((step) => (
                      <li
                        key={step.id}
                        className="flex items-start gap-2 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]"
                      >
                        <span className="mt-0.5 shrink-0">
                          <SubAgentStepIcon status={step.status} />
                        </span>
                        <span className="min-w-0 break-words text-[var(--ink-primary)]">
                          {step.label}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </Collapse>
            </div>
          )}

          <div className="space-y-4">
            {messages.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-[var(--ink-secondary)]">
                子代理还没有消息
              </div>
            ) : (
              messages.map(renderMessage)
            )}
          </div>
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="shrink-0 px-3 pb-3 pt-1.5 @[480px]:px-6 @[480px]:pb-4"
      >
        <div className="relative mx-auto w-full max-w-[700px]">
          {sendError && (
            <div className="mb-1.5 rounded-lg bg-[var(--status-err-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-err-ink)]">
              {sendError}
            </div>
          )}
          <div
            className={`rounded-2xl border bg-[var(--bg-elevated)] px-3.5 pb-2.5 pt-3 ${
              isRunActive
                ? 'composer-frame-running border-transparent'
                : 'border-[var(--border-hairline)] focus-within:border-[var(--accent)]'
            }`}
            style={{ boxShadow: 'var(--shadow-composer)' }}
          >
            <div className="relative">
              {visiblePrediction ? (
                <div
                  aria-hidden="true"
                  title={visiblePrediction}
                  className="pointer-events-none absolute inset-0 flex items-center gap-2 overflow-hidden whitespace-nowrap text-[14px] leading-relaxed"
                >
                  <span className="min-w-0 flex-1 truncate text-[var(--ink-secondary)] opacity-55">
                    {visiblePrediction}
                  </span>
                  <span className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[var(--ink-secondary)]">
                    Tab 填入
                  </span>
                </div>
              ) : showPredictionLoading ? (
                <div
                  role="status"
                  aria-label="正在预测下一句"
                  className="pointer-events-none absolute inset-0 flex items-center gap-1.5 text-[13px] text-[var(--ink-secondary)]"
                >
                  <ActivityRingIcon size={11} />
                  <span>正在预测下一句…</span>
                </div>
              ) : null}
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                placeholder={visiblePrediction || showPredictionLoading ? '' : '向子代理补充信息…'}
                className="relative z-10 block max-h-40 min-h-[26px] w-full min-w-0 resize-none bg-transparent text-[14px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:outline-none"
              />
            </div>
            <div className="mt-2 flex items-center justify-end">
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                aria-label="发送给子代理"
                title="发送"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-40"
              >
                {sending ? <ActivityRingIcon size={13} /> : <ArrowUpIcon size={14} />}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  )
}
