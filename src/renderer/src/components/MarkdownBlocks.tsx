import { memo, useMemo, useState, type ReactNode } from 'react'
import { CheckIcon, CopyIcon } from './Icons'

type ParsedBlock =
  | { kind: 'heading'; level: number; text: string; raw: string }
  | { kind: 'list'; items: string[]; ordered: boolean; raw: string }
  | { kind: 'code'; language: string; code: string; isClosed: boolean; raw: string }
  | { kind: 'paragraph'; text: string; raw: string }

function parseMarkdownBlocks(source: string): ParsedBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: ParsedBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i] ?? ''

    if (!line.trim()) {
      i += 1
      continue
    }

    const fenceMatch = line.match(/^```(\S*)\s*$/)
    if (fenceMatch) {
      const language = fenceMatch[1] ?? ''
      const codeLines: string[] = []
      let isClosed = false
      i += 1
      while (i < lines.length) {
        const current = lines[i] ?? ''
        if (/^```\s*$/.test(current)) {
          isClosed = true
          i += 1
          break
        }
        codeLines.push(current)
        i += 1
      }
      const code = codeLines.join('\n')
      blocks.push({
        kind: 'code',
        language,
        code,
        isClosed,
        raw: `\`\`\`${language}\n${code}\n${isClosed ? '```' : ''}`
      })
      continue
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/)
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1]?.length ?? 2,
        text: headingMatch[2] ?? '',
        raw: line
      })
      i += 1
      continue
    }

    if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const ordered = /^\d+\.\s+/.test(line)
      const items: string[] = []
      const rawLines: string[] = []
      while (i < lines.length) {
        const current = lines[i] ?? ''
        if (ordered && /^\d+\.\s+/.test(current)) {
          items.push(current.replace(/^\d+\.\s+/, ''))
          rawLines.push(current)
          i += 1
        } else if (!ordered && /^[-*]\s+/.test(current)) {
          items.push(current.replace(/^[-*]\s+/, ''))
          rawLines.push(current)
          i += 1
        } else {
          break
        }
      }
      blocks.push({ kind: 'list', items, ordered, raw: rawLines.join('\n') })
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^```/.test(lines[i] ?? '') &&
      !/^#{1,3}\s+/.test(lines[i] ?? '') &&
      !/^[-*]\s+/.test(lines[i] ?? '') &&
      !/^\d+\.\s+/.test(lines[i] ?? '')
    ) {
      paraLines.push(lines[i] ?? '')
      i += 1
    }
    const text = paraLines.join('\n')
    blocks.push({ kind: 'paragraph', text, raw: text })
  }

  return blocks
}

function renderInline(text: string): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
  return tokens.map((token, idx) => {
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[13.5px] text-[var(--ink-primary)]"
        >
          {token.slice(1, -1)}
        </code>
      )
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--ink-primary)]">
          {token.slice(2, -2)}
        </strong>
      )
    }
    return token
  })
}

interface BlockViewProps {
  block: ParsedBlock
  deferCodeDecor: boolean
}

const MemoMarkdownBlock = memo(
  function MarkdownBlockView({ block, deferCodeDecor }: BlockViewProps) {
    const [copied, setCopied] = useState(false)

    if (block.kind === 'heading') {
      const cls =
        block.level === 1
          ? 'text-[17.5px] font-semibold tracking-tight text-[var(--ink-primary)]'
          : 'text-[15.5px] font-semibold text-[var(--ink-primary)]'
      return <p className={cls}>{renderInline(block.text)}</p>
    }

    if (block.kind === 'list') {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag
          className={`space-y-1.5 pl-5 text-[15.5px] leading-[1.65] text-[var(--ink-primary)] ${
            block.ordered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {block.items.map((item, idx) => (
            <li key={idx} className="marker:text-[var(--ink-secondary)]">
              {renderInline(item)}
            </li>
          ))}
        </Tag>
      )
    }

    if (block.kind === 'code') {
      const handleCopy = () => {
        void navigator.clipboard?.writeText(block.code)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }

      return (
        <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3 py-1.5 text-[13px] text-[var(--ink-secondary)]">
            <span className="font-mono">{block.language || 'shell'}</span>
            {!deferCodeDecor && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                aria-label="复制代码块"
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
          <pre className="overflow-x-auto p-3 font-mono text-[14px] leading-relaxed text-[var(--ink-primary)]">
            <code>{block.code}</code>
          </pre>
        </div>
      )
    }

    return (
      <p className="whitespace-pre-wrap text-[15.5px] leading-[1.7] text-[var(--ink-primary)]">
        {renderInline(block.text)}
      </p>
    )
  },
  (prev, next) =>
    prev.block.raw === next.block.raw && prev.deferCodeDecor === next.deferCodeDecor
)

export interface MarkdownBlocksProps {
  content: string
  isStreaming?: boolean
}

export const MarkdownBlocks = memo(function MarkdownBlocks({
  content,
  isStreaming = false
}: MarkdownBlocksProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content])

  return (
    <div className="space-y-3">
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1
        // Defer code block highlighting/toolbar until an unclosed streaming fence finishes.
        const deferCodeDecor = isStreaming && isLast && block.kind === 'code' && !block.isClosed
        return (
          <MemoMarkdownBlock
            key={`${index}-${block.kind}`}
            block={block}
            deferCodeDecor={deferCodeDecor}
          />
        )
      })}
    </div>
  )
})
