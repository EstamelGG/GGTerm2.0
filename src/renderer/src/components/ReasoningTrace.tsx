import { useId, useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'

interface ReasoningTraceProps {
  text: string
  isComplete: boolean
}

export function ReasoningTrace({ text, isComplete }: ReasoningTraceProps) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  const hasText = text.trim().length > 0

  if (isComplete && !hasText) return null

  return (
    <div className="reasoning-trace">
      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        aria-controls={contentId}
        className="inline-flex max-w-full items-center gap-2 rounded-lg py-0.5 text-left text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
      >
        {!isComplete ? (
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
            style={{ backgroundColor: 'var(--accent)' }}
          />
        ) : (
          <Brain size={13} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
        )}
        <span>{isComplete ? '思考过程' : '正在思考…'}</span>
        <ChevronRight
          size={12}
          strokeWidth={1.9}
          aria-hidden="true"
          className={`shrink-0 transition-transform duration-150 ${
            expanded ? 'rotate-90' : ''
          }`}
        />
      </button>

      {expanded && (
        <div
          id={contentId}
          className="mt-1.5 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[13px] leading-[1.65] text-[var(--ink-secondary)]"
        >
          {hasText ? text : '正在生成思考内容…'}
        </div>
      )}
    </div>
  )
}
