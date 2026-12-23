import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from 'react'
import { isSubAgentActive } from '@shared/subagent-status'
import type { SubAgentMessage, SubAgentRun } from '@shared/types'
import type {
  ComposerPredictCancelInput,
  ComposerPredictInput,
  ComposerPredictResult
} from '@shared/ipc'
import {
  ActivityRingIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon
} from './Icons'
import { Collapse } from './Collapse'
import { MarkdownBlocks } from './MarkdownBlocks'
import { StatusIcon } from './StatusIcon'
import { createComposerPredictionRequestId } from '../utils/composer-prediction'
import { isReducedMotion } from '../utils/motion'
import {
  SCROLL_INTENT_TTL_MS,
  clearProgrammaticScrollMarker,
  findNestedVerticalScroller,
  getActiveProgrammaticScrollMarker,
  hasVerticalOverflow,
  isAtScrollBottom,
  isEditableEventTarget,
  isScrollbarPointer,
  normalizeWheelDirection,
  resolveFollowTailAfterIntent,
  resolveFollowTailState,
  scrollKeyDirection,
  type ProgrammaticScrollKind,
  type ScrollDirection
} from '../utils/scroll-follow'

interface SubAgentChatProps {
  runs: SubAgentRun[]
  focusRunId?: string
  contextMode: 'session' | 'asset'
  onSendMessage: (
    runId: string,
    message: string
  ) => Promise<{ ok: boolean; error?: string; run?: SubAgentRun }>
  onPredictComposer: (input: ComposerPredictInput) => Promise<ComposerPredictResult>
  onCancelComposerPrediction?: (
    input: ComposerPredictCancelInput
  ) => Promise<{ ok: boolean }> | void
}

function SubAgentStepIcon({ status }: { status: SubAgentRun['steps'][number]['status'] }) {
  if (status === 'done') {
    return <StatusIcon status="success" size={12} />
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
  onPredictComposer,
  onCancelComposerPrediction
}: SubAgentChatProps) {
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
  const followTailRef = useRef(true)
  const [followTail, setFollowTailState] = useState(true)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottomState] = useState(true)
  const lastScrollTopRef = useRef(0)
  const scrollFrameRef = useRef<number | null>(null)
  const touchLastYRef = useRef<number | null>(null)
  const programmaticScrollRef = useRef<{
    kind: ProgrammaticScrollKind
    token: number
    until: number
  } | null>(null)
  const programmaticTokenRef = useRef(0)
  const recentIntentRef = useRef<{ direction: ScrollDirection; at: number } | null>(null)
  const lastRunIdRef = useRef<string | null>(null)
  const onPredictComposerRef = useRef(onPredictComposer)
  onPredictComposerRef.current = onPredictComposer
  const onCancelComposerPredictionRef = useRef(onCancelComposerPrediction)
  onCancelComposerPredictionRef.current = onCancelComposerPrediction

  const selectedRun =
    (focusRunId ? runs.find((run) => run.id === focusRunId) : undefined) ?? runs[0] ?? null
  const messages = selectedRun?.messages ?? []
  const lastMessage = messages[messages.length - 1]

  const setFollowTail = useCallback((next: boolean) => {
    if (followTailRef.current === next) return
    followTailRef.current = next
    setFollowTailState(next)
  }, [])

  const syncAtBottomState = useCallback((element: HTMLElement) => {
    const next = !hasVerticalOverflow(element) || isAtScrollBottom(element)
    if (atBottomRef.current === next) return
    atBottomRef.current = next
    setAtBottomState(next)
  }, [])

  const markProgrammatic = useCallback(
    (kind: ProgrammaticScrollKind, durationMs: number): number => {
      programmaticTokenRef.current += 1
      programmaticScrollRef.current = {
        kind,
        token: programmaticTokenRef.current,
        until: performance.now() + durationMs
      }
      return programmaticTokenRef.current
    },
    []
  )

  const getActiveProgrammatic = useCallback(() => {
    const active = getActiveProgrammaticScrollMarker(programmaticScrollRef.current)
    if (!active && programmaticScrollRef.current) {
      programmaticScrollRef.current = null
    }
    return active
  }, [])

  const clearProgrammatic = useCallback(() => {
    programmaticScrollRef.current = clearProgrammaticScrollMarker(
      programmaticScrollRef.current
    )
  }, [])

  const noteIntent = useCallback((direction: ScrollDirection) => {
    recentIntentRef.current = { direction, at: performance.now() }
  }, [])

  const getRecentIntent = useCallback((): ScrollDirection | null => {
    const current = recentIntentRef.current
    if (!current) return null
    if (performance.now() - current.at > SCROLL_INTENT_TTL_MS) {
      recentIntentRef.current = null
      return null
    }
    return current.direction
  }, [])

  const pauseAutoFollow = useCallback(() => {
    clearProgrammatic()
    setFollowTail(false)
  }, [clearProgrammatic, setFollowTail])

  const scrollToBottomProgrammatic = useCallback(
    (behavior: 'instant' | 'smooth' = 'instant') => {
      const node = scrollRef.current
      if (!node) return
      setFollowTail(true)
      const smooth = behavior === 'smooth' && !isReducedMotion()
      markProgrammatic(smooth ? 'jump' : 'follow', smooth ? 1500 : 180)
      if (smooth) {
        node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
        return
      }
      node.scrollTop = node.scrollHeight
      lastScrollTopRef.current = node.scrollTop
      syncAtBottomState(node)
    },
    [markProgrammatic, setFollowTail, syncAtBottomState]
  )

  const scheduleScrollToBottom = useCallback(() => {
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current)
    }
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      if (followTailRef.current) scrollToBottomProgrammatic('instant')
    })
  }, [scrollToBottomProgrammatic])

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current)
      }
      programmaticScrollRef.current = null
    }
  }, [])

  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    const handleScrollEnd = () => {
      const active = programmaticScrollRef.current
      if (!active) return
      programmaticScrollRef.current = null
      syncAtBottomState(node)
      lastScrollTopRef.current = node.scrollTop
    }
    node.addEventListener('scrollend', handleScrollEnd)
    return () => node.removeEventListener('scrollend', handleScrollEnd)
  }, [selectedRun?.id, syncAtBottomState])

  useLayoutEffect(() => {
    const runChanged = lastRunIdRef.current !== (selectedRun?.id ?? null)
    if (runChanged) {
      lastRunIdRef.current = selectedRun?.id ?? null
      programmaticScrollRef.current = null
      recentIntentRef.current = null
      touchLastYRef.current = null
      setFollowTail(true)
      setDraft('')
      setSendError(null)
      setStepsOpen(false)
    }
    const node = scrollRef.current
    if (!node) return
    syncAtBottomState(node)
    if (runChanged || followTailRef.current) {
      scrollToBottomProgrammatic('instant')
    }
  }, [
    selectedRun?.id,
    selectedRun?.status,
    selectedRun?.updatedAt,
    messages.length,
    lastMessage?.content.length,
    stepsOpen,
    scrollToBottomProgrammatic,
    setFollowTail,
    syncAtBottomState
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
    !isSubAgentActive(selectedRun)
      ? `${selectedRun.id}:${lastSubMessage.id}:${lastSubMessage.content.length}:${selectedRun.modelId ?? ''}`
      : null

  useEffect(() => {
    if (!predictionKey || !selectedRun || predictionDismissedKey === predictionKey) {
      setPredictionLoading(false)
      return
    }
    let cancelled = false
    let requestStarted = false
    let settled = false
    const requestId = createComposerPredictionRequestId()
    const timer = window.setTimeout(() => {
      if (cancelled) return
      requestStarted = true
      setPredictionLoading(true)
      void onPredictComposerRef
        .current({ subagentRunId: selectedRun.id, requestId })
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
        .finally(() => {
          settled = true
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      setPredictionLoading(false)
      if (requestStarted && !settled) {
        void onCancelComposerPredictionRef.current?.({ requestId })
      }
    }
  }, [predictionKey, predictionDismissedKey, selectedRun?.id, selectedRun?.modelId])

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

  const isRunActive = isSubAgentActive(selectedRun)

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
      setFollowTail(true)
      scheduleScrollToBottom()
      requestAnimationFrame(() => {
        if (document.hasFocus()) textareaRef.current?.focus()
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

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isEditableEventTarget(event.target)) return
    const direction = scrollKeyDirection(event.key)
    if (!direction) return
    const node = scrollRef.current
    if (!node) return
    if (findNestedVerticalScroller(event.target, node, direction)) return
    clearProgrammatic()
    noteIntent(direction)
    const nextFollow = resolveFollowTailAfterIntent(
      followTailRef.current,
      node,
      direction
    )
    if (!nextFollow) {
      if (followTailRef.current) pauseAutoFollow()
    } else if (!followTailRef.current) {
      setFollowTail(true)
    }
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]"
      onKeyDown={handlePanelKeyDown}
    >
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onPointerDown={(event) => {
            const node = event.currentTarget
            if (!isScrollbarPointer(event, node)) return
            clearProgrammatic()
            recentIntentRef.current = null
            if (hasVerticalOverflow(node)) pauseAutoFollow()
          }}
          onWheel={(event) => {
            const node = event.currentTarget
            const direction = normalizeWheelDirection(event)
            if (!direction) return
            if (findNestedVerticalScroller(event.target, node, direction)) return
            clearProgrammatic()
            noteIntent(direction)
            const nextFollow = resolveFollowTailAfterIntent(
              followTailRef.current,
              node,
              direction
            )
            if (!nextFollow) {
              if (followTailRef.current) pauseAutoFollow()
            } else if (!followTailRef.current) {
              setFollowTail(true)
            }
          }}
          onTouchStart={(event) => {
            touchLastYRef.current = event.touches[0]?.clientY ?? null
          }}
          onTouchMove={(event) => {
            const node = event.currentTarget
            const currentY = event.touches[0]?.clientY
            const lastY = touchLastYRef.current
            if (lastY === null || currentY === undefined) return
            const deltaY = currentY - lastY
            if (Math.abs(deltaY) < 1) return
            touchLastYRef.current = currentY
            const direction: ScrollDirection = deltaY > 0 ? 'up' : 'down'
            if (findNestedVerticalScroller(event.target, node, direction)) return
            clearProgrammatic()
            noteIntent(direction)
            const nextFollow = resolveFollowTailAfterIntent(
              followTailRef.current,
              node,
              direction
            )
            if (!nextFollow) {
              if (followTailRef.current) pauseAutoFollow()
            } else if (!followTailRef.current) {
              setFollowTail(true)
            }
          }}
          onTouchEnd={() => {
            touchLastYRef.current = null
          }}
          onTouchCancel={() => {
            touchLastYRef.current = null
          }}
          onScroll={(event) => {
            const node = event.currentTarget
            const nextTop = node.scrollTop
            const previousTop = lastScrollTopRef.current
            syncAtBottomState(node)
            if (!getActiveProgrammatic()) {
              const nextFollow = resolveFollowTailState({
                following: followTailRef.current,
                previousScrollTop: previousTop,
                current: node,
                recentIntent: getRecentIntent()
              })
              if (nextFollow !== followTailRef.current) setFollowTail(nextFollow)
            }
            lastScrollTopRef.current = nextTop
          }}
          className="h-full overflow-y-auto px-3.5 py-4 @[480px]:px-6"
        >
          <div className="mx-auto w-full max-w-[700px] space-y-4">
          {selectedRun.steps.length > 0 && (
            <div className="task-activity min-w-0">
              <button
                type="button"
                aria-expanded={stepsOpen}
                onClick={() => {
                  if (!stepsOpen) pauseAutoFollow()
                  setStepsOpen((open) => !open)
                }}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg py-0.5 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
              >
                <span className="tabular-nums">已执行 {selectedRun.steps.length} 步</span>
                <ChevronRightIcon
                  size={12}
                  strokeWidth={1.9}
                  className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    stepsOpen ? 'rotate-90' : ''
                  }`}
                />
              </button>
              <Collapse open={stepsOpen} lightweight unmountWhenClosed>
                <div className="space-y-1.5 pt-2">
                  {selectedRun.steps.map((step) => (
                    <div
                      key={step.id}
                      className="flex items-start gap-2 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
                    >
                      <span className="mt-0.5 shrink-0">
                        <SubAgentStepIcon status={step.status} />
                      </span>
                      <span className="min-w-0 break-words text-[var(--ink-primary)]">
                        {step.label}
                      </span>
                    </div>
                  ))}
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
        {(!atBottom || !followTail) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
            <button
              type="button"
              onClick={() =>
                scrollToBottomProgrammatic(isReducedMotion() ? 'instant' : 'smooth')
              }
              aria-label={atBottom ? '继续跟随' : '回到底部'}
              title={atBottom ? '继续跟随' : '回到底部'}
              className="scroll-bottom-button-enter pointer-events-auto inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ boxShadow: 'var(--shadow-composer)' }}
            >
              <ChevronDownIcon size={15} />
            </button>
          </div>
        )}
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
            <div className="mt-2 flex items-center justify-between gap-1.5">
              <span className="min-w-0 truncate px-1 text-[11.5px] text-[var(--ink-secondary)] opacity-75">
                {selectedRun.modelLabel || selectedRun.modelId || selectedRun.hostAlias}
              </span>
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                aria-label="发送给子代理"
                title="发送"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:bg-[var(--bg-hover)] disabled:text-[var(--ink-secondary)]"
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
