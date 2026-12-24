import { translate } from '@shared/i18n'
import { useMemo, useState } from 'react'
import {
  buildTurnPreview,
  type ConversationTurn
} from '../utils/conversation-turns'

interface ConversationScrollbarProps {
  turns: readonly ConversationTurn[]
  offsets: readonly number[]
  scrollTop: number
  viewportHeight: number
  totalHeight: number
  onJump: (offset: number) => void
}

const TICK_WIDTH = 6
const TICK_HEIGHT = 2
const TICK_SPACING = 10

function getHoverTickWidth(distance: number): number {
  if (distance === 0) return 26
  if (distance === 1) return 20
  if (distance === 2) return 14
  if (distance === 3) return 10
  return TICK_WIDTH
}

export function ConversationScrollbar({
  turns,
  offsets,
  scrollTop,
  viewportHeight,
  totalHeight,
  onJump
}: ConversationScrollbarProps) {
  const [pointerId, setPointerId] = useState<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const maxScroll = Math.max(0, totalHeight - viewportHeight)
  const scrollable = maxScroll > 24 && turns.length > 0

  const visibleTurns = useMemo(() => {
    const visible = new Set<number>()
    const viewportTop = scrollTop
    const viewportBottom = scrollTop + viewportHeight
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index]
      if (!turn) continue
      const start = offsets[turn.index] ?? 0
      const nextTurn = turns[index + 1]
      const nextStart = nextTurn ? offsets[nextTurn.index] ?? totalHeight : totalHeight
      const end = Math.max(start + TICK_HEIGHT, nextStart)
      if (end > viewportTop + 1 && start < viewportBottom - 1) {
        visible.add(index)
      }
    }
    return visible
  }, [offsets, scrollTop, totalHeight, turns, viewportHeight])

  if (!scrollable) return null

  const activeId = pointerId ?? focusedId
  const hoveredIndex =
    activeId === null ? null : turns.findIndex((turn) => turn.id === activeId)
  const safeHoveredIndex =
    hoveredIndex !== null && hoveredIndex >= 0 ? hoveredIndex : null
  const hoveredTurn = safeHoveredIndex === null ? null : turns[safeHoveredIndex]
  const railHeight = Math.max(0, viewportHeight - 24)
  const availableHeight = Math.max(TICK_HEIGHT, railHeight - 16)
  const spacing =
    turns.length > 1
      ? Math.min(
          TICK_SPACING,
          Math.max(1, (availableHeight - TICK_HEIGHT) / (turns.length - 1))
        )
      : TICK_SPACING
  const railSpan = TICK_HEIGHT + spacing * Math.max(0, turns.length - 1)
  const firstCenter = (railHeight - railSpan) / 2 + TICK_HEIGHT / 2
  const hoveredCenter =
    safeHoveredIndex === null ? firstCenter : firstCenter + safeHoveredIndex * spacing
  const hoveredTop =
    railHeight > 192
      ? Math.min(railHeight - 96, Math.max(96, hoveredCenter))
      : hoveredCenter
  const hoveredPreview = hoveredTurn
    ? buildTurnPreview(hoveredTurn.messages)
    : { question: '', answer: '' }
  const hasHoveredPreview = Boolean(hoveredPreview.question || hoveredPreview.answer)

  return (
    <div
      role="navigation"
      aria-label={translate("对话滚动条")}
      className="pointer-events-none absolute inset-y-0 left-2 z-20 hidden w-8 @[900px]:block"
    >
      <div
        className="pointer-events-auto relative my-3 h-[calc(100%-24px)] w-full"
        onMouseLeave={() => setPointerId(null)}
      >
        {turns.map((turn, index) => {
          const offset = offsets[turn.index] ?? 0
          const isHovered = activeId === turn.id
          const isVisible = visibleTurns.has(index)
          const tickWidth =
            safeHoveredIndex === null
              ? TICK_WIDTH
              : getHoverTickWidth(Math.abs(index - safeHoveredIndex))
          const tickOpacity = isHovered
            ? 1
            : safeHoveredIndex !== null
              ? 0.16
              : isVisible
                ? 0.62
                : 0.16
          return (
            <button
              key={turn.id}
              type="button"
              onMouseEnter={() => setPointerId(turn.id)}
              onMouseLeave={() => setPointerId((current) => (current === turn.id ? null : current))}
              onFocus={(event) => {
                if (event.currentTarget.matches(':focus-visible')) {
                  setFocusedId(turn.id)
                }
              }}
              onBlur={() => setFocusedId((current) => (current === turn.id ? null : current))}
              onClick={() => onJump(offset)}
              aria-label={translate("跳转到第 {0} 轮对话", { 0: index + 1 })}
              className="group absolute left-0 flex w-full -translate-y-1/2 items-center justify-start rounded focus-visible:outline-none"
              style={{
                top: firstCenter + index * spacing,
                height: Math.max(6, Math.min(16, spacing))
              }}
            >
              <span
                aria-hidden="true"
                className="block rounded-full transition-[width,opacity] duration-150 ease-out group-focus-visible:ring-1 group-focus-visible:ring-[var(--accent)]"
                style={{
                  width: tickWidth,
                  height: TICK_HEIGHT,
                  opacity: tickOpacity,
                  backgroundColor: 'var(--ink-primary)'
                }}
              />
            </button>
          )
        })}

        {hoveredTurn && hasHoveredPreview && (
          <div
            className="pointer-events-none absolute left-full z-30 ml-2 w-[320px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3 text-[13.5px] leading-[21px] text-[var(--ink-primary)]"
            style={{
              top: hoveredTop,
              transform: 'translateY(-50%)',
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            {hoveredPreview.question && (
              <div className="truncate text-[var(--ink-primary)]">
                {hoveredPreview.question}
              </div>
            )}
            {hoveredPreview.answer && (
              <div
                className={`conversation-minimap-preview text-[var(--ink-secondary)] ${
                  hoveredPreview.question ? 'mt-2' : ''
                }`}
              >
                {hoveredPreview.answer}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
