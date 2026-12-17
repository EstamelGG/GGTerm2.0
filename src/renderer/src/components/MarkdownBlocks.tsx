import { memo, useMemo, useState, type ReactNode } from 'react'
import {
  findLocalPathRanges,
  isInlineCodeLocalPath,
  looksLikeDirectoryPath
} from '@shared/local-path'
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon
} from './Icons'
import { useLocalFileActions } from './LocalFileActions'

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

function LocalPathLink({
  path,
  variant
}: {
  path: string
  variant: 'code' | 'plain'
}) {
  const { openLocalPath, openExternal } = useLocalFileActions()
  const isDirectory = looksLikeDirectoryPath(path)
  const Icon = isDirectory ? FolderOpenIcon : FileTextIcon
  const openTitle = isDirectory ? `打开目录 ${path}` : `在编辑器中打开 ${path}`

  if (variant === 'code') {
    return (
      <span className="group my-0.5 inline-flex max-w-full items-center gap-0.5 rounded-md bg-[var(--accent-soft-bg)] py-0.5 pl-1.5 pr-0.5 align-baseline font-mono text-[13.5px] text-[var(--accent-soft-ink)]">
        <button
          type="button"
          onClick={() => void openLocalPath(path)}
          title={openTitle}
          className="inline-flex min-w-0 items-center gap-1 text-left hover:underline"
        >
          <Icon size={11} className="shrink-0" />
          <span className="break-all">{path}</span>
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            void openExternal(path)
          }}
          aria-label={`在外部打开 ${path}`}
          title="使用外部方式打开"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-current opacity-65 transition-all hover:bg-[var(--bg-hover)] hover:opacity-100"
        >
          <ExternalLinkIcon size={10} />
        </button>
      </span>
    )
  }

  return (
    <span className="group inline-flex max-w-full items-center gap-0.5 rounded px-0.5 align-baseline font-mono text-[14px] text-[var(--accent-link)]">
      <button
        type="button"
        onClick={() => void openLocalPath(path)}
        title={openTitle}
        className="inline-flex min-w-0 items-center gap-1 text-left underline decoration-current/35 underline-offset-2 transition-colors hover:decoration-current"
      >
        <Icon size={11} className="shrink-0" />
        <span className="break-all">{path}</span>
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          void openExternal(path)
        }}
        aria-label={`在外部打开 ${path}`}
        title="使用外部方式打开"
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-55 transition-all hover:bg-[var(--accent-soft-bg)] hover:opacity-100"
      >
        <ExternalLinkIcon size={10} />
      </button>
    </span>
  )
}

function renderPlainTextWithPaths(text: string, keyPrefix: string): ReactNode[] {
  const ranges = findLocalPathRanges(text)
  if (ranges.length === 0) return [text]

  const nodes: ReactNode[] = []
  let cursor = 0
  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      nodes.push(text.slice(cursor, range.start))
    }
    nodes.push(
      <LocalPathLink
        key={`${keyPrefix}-path-${index}-${range.start}`}
        path={range.path}
        variant="plain"
      />
    )
    cursor = range.end
  })
  if (cursor < text.length) {
    nodes.push(text.slice(cursor))
  }
  return nodes
}

function renderInline(text: string, keyPrefix = 'inline'): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
  const nodes: ReactNode[] = []
  tokens.forEach((token, idx) => {
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      const code = token.slice(1, -1)
      if (isInlineCodeLocalPath(code)) {
        nodes.push(
          <LocalPathLink
            key={`${keyPrefix}-code-path-${idx}`}
            path={code.trim()}
            variant="code"
          />
        )
        return
      }
      nodes.push(
        <code
          key={`${keyPrefix}-code-${idx}`}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[13.5px] text-[var(--ink-primary)]"
        >
          {code}
        </code>
      )
      return
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={`${keyPrefix}-bold-${idx}`} className="font-semibold text-[var(--ink-primary)]">
          {renderPlainTextWithPaths(token.slice(2, -2), `${keyPrefix}-bold-${idx}`)}
        </strong>
      )
      return
    }
    const plainNodes = renderPlainTextWithPaths(token, `${keyPrefix}-plain-${idx}`)
    for (const node of plainNodes) {
      nodes.push(node)
    }
  })
  return nodes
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
      return <p className={cls}>{renderInline(block.text, 'heading')}</p>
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
              {renderInline(item, `list-${idx}`)}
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
        {renderInline(block.text, 'paragraph')}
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
