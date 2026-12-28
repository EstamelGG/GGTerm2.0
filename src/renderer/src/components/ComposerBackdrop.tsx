import type { ReactNode } from 'react'
import type { ParsedComposerInput } from '@shared/composer-directives'

type HighlightSpan = { start: number; end: number }

function renderPlainSegment(
  text: string,
  start: number,
  end: number,
  spans: readonly HighlightSpan[],
  keyPrefix: string
): ReactNode[] {
  if (end <= start) return []
  const nodes: ReactNode[] = []
  let cursor = start
  let markIndex = 0

  for (const span of spans) {
    if (span.end <= start) continue
    if (span.start >= end) break
    const overlapStart = Math.max(start, span.start)
    const overlapEnd = Math.min(end, span.end)
    if (overlapEnd <= overlapStart) continue
    if (overlapStart > cursor) {
      nodes.push(text.slice(cursor, overlapStart))
    }
    nodes.push(
      <mark
        key={`${keyPrefix}-mark-${markIndex}`}
        className="composer-token-mark rounded-[4px] bg-[var(--accent-soft-bg)]"
        style={{ boxShadow: '0 0 0 2px var(--accent-soft-bg)' }}
      >
        {text.slice(overlapStart, overlapEnd)}
      </mark>
    )
    markIndex += 1
    cursor = overlapEnd
  }

  if (cursor < end) {
    nodes.push(text.slice(cursor, end))
  }
  return nodes
}

export function renderComposerBackdrop(
  text: string,
  parsed: ParsedComposerInput,
  toDisplay: (offset: number) => number
): ReactNode {
  if (!text) return null
  const spans: HighlightSpan[] = []
  if (parsed.commandSpan && parsed.slashCommand) {
    spans.push(parsed.commandSpan)
  }
  for (const mention of parsed.mentions) {
    spans.push({ start: toDisplay(mention.start), end: toDisplay(mention.end) })
  }
  spans.sort((left, right) => left.start - right.start)

  const lines = text.split('\n')
  const nodes: ReactNode[] = []
  let offset = 0

  lines.forEach((line, lineIndex) => {
    const lineKey = `line-${lineIndex}`
    const isLastLine = lineIndex === lines.length - 1
    if (line) {
      const listMatch = line.match(/^(\s*)(-|\d+\.)(\s+)(.*)$/)
      if (listMatch) {
        const leading = listMatch[1] ?? ''
        const marker = listMatch[2] ?? ''
        const gap = listMatch[3] ?? ''
        const content = listMatch[4] ?? ''
        const contentStart = offset + leading.length + marker.length + gap.length
        nodes.push(leading)
        nodes.push(
          <span
            key={`${lineKey}-marker`}
            className={/^\d/.test(marker) ? 'composer-list-number' : 'composer-list-bullet'}
          >
            {marker}
          </span>
        )
        nodes.push(gap)
        nodes.push(
          ...renderPlainSegment(
            text,
            contentStart,
            contentStart + content.length,
            spans,
            `${lineKey}-content`
          )
        )
      } else {
        nodes.push(
          ...renderPlainSegment(
            text,
            offset,
            offset + line.length,
            spans,
            lineKey
          )
        )
      }
    } else if (isLastLine && text.endsWith('\n')) {
      nodes.push(<span key={`${lineKey}-tail`}>{'\u200b'}</span>)
    }

    if (!isLastLine) {
      nodes.push('\n')
    }
    offset += line.length + 1
  })

  return nodes
}
