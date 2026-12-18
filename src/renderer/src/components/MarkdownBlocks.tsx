import { Fragment, memo, useMemo, useState, type ReactNode } from 'react'
import {
  findLocalPathRanges,
  formatPathMiddleEllipsis,
  isInlineCodeLocalPath
} from '@shared/local-path'
import { parseCommandLinkUrl, type SlashCommandDef } from '@shared/composer-directives'
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon
} from './Icons'
import { useLocalFileActions } from './LocalFileActions'
import { useSmoothStreamingText } from '../hooks/useSmoothStreamingText'

type TableAlignment = 'left' | 'center' | 'right' | null
type PlainTextRenderer = (text: string, keyPrefix: string) => ReactNode

type ParsedBlock =
  | { kind: 'heading'; level: number; text: string; raw: string }
  | { kind: 'list'; items: string[]; ordered: boolean; raw: string }
  | { kind: 'code'; language: string; code: string; isClosed: boolean; raw: string }
  | { kind: 'table'; headers: string[]; alignments: TableAlignment[]; rows: string[][]; raw: string }
  | { kind: 'quote'; text: string; raw: string }
  | { kind: 'hr'; raw: string }
  | { kind: 'paragraph'; text: string; raw: string }

type PlainRange =
  | { kind: 'path'; start: number; end: number; path: string }
  | { kind: 'url'; start: number; end: number; url: string }

const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/
const UNORDERED_LIST_RE = /^\s{0,3}[-*]\s+/
const ORDERED_LIST_RE = /^\s{0,3}\d+\.\s+/
const FENCE_OPEN_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*(.*)$/
const FENCE_CLOSE_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
const TABLE_SEPARATOR_CELL_RE = /^:?-{3,}:?$/

function stripUpToThreeSpaces(line: string): string {
  return line.replace(/^ {1,3}/, '')
}

function stripIndent(line: string, width: number): string {
  let index = 0
  while (index < width && line[index] === ' ') index += 1
  return line.slice(index)
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, '|').trim())
}

function parseTableSeparator(line: string): TableAlignment[] | null {
  if (!line.includes('|')) return null
  const cells = splitTableRow(line)
  if (cells.length === 0 || !cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell))) {
    return null
  }
  return cells.map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index] ?? ''
  const separatorLine = lines[index + 1] ?? ''
  if (!headerLine.includes('|')) return false
  const alignments = parseTableSeparator(separatorLine)
  if (!alignments) return false
  return splitTableRow(headerLine).length === alignments.length
}

function parseMarkdownBlocks(source: string): ParsedBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: ParsedBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = stripUpToThreeSpaces(lines[i] ?? '')

    if (!line.trim()) {
      i += 1
      continue
    }

    const fenceMatch = (lines[i] ?? '').match(FENCE_OPEN_RE)
    if (
      fenceMatch &&
      !(fenceMatch[1]!.startsWith('`') && (fenceMatch[2] ?? '').includes('`'))
    ) {
      const marker = fenceMatch[1]!
      const fenceChar = marker[0]!
      const rawFenceLine = lines[i] ?? ''
      const indent = rawFenceLine.length - rawFenceLine.trimStart().length
      const language = (fenceMatch[2] ?? '').trim().split(/\s+/)[0] ?? ''
      const startIndex = i
      const codeLines: string[] = []
      let isClosed = false
      i += 1
      while (i < lines.length) {
        const current = lines[i] ?? ''
        const closeMatch = current.match(FENCE_CLOSE_RE)
        const closeIndent = current.length - current.trimStart().length
        if (
          closeMatch &&
          closeIndent <= indent + 3 &&
          closeMatch[1]?.[0] === fenceChar &&
          closeMatch[1].length >= marker.length
        ) {
          isClosed = true
          i += 1
          break
        }
        codeLines.push(stripIndent(current, indent))
        i += 1
      }
      const code = codeLines.join('\n')
      blocks.push({
        kind: 'code',
        language,
        code,
        isClosed,
        raw: lines.slice(startIndex, i).join('\n')
      })
      continue
    }

    const headingMatch = line.match(HEADING_RE)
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

    if (HR_RE.test(line)) {
      blocks.push({ kind: 'hr', raw: line })
      i += 1
      continue
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(line)
      const alignments = parseTableSeparator(lines[i + 1] ?? '') ?? []
      const rows: string[][] = []
      const rawLines = [line, lines[i + 1] ?? '']
      i += 2
      while (i < lines.length && (lines[i] ?? '').trim() && (lines[i] ?? '').includes('|')) {
        const cells = splitTableRow(lines[i] ?? '')
        rows.push(headers.map((_, index) => cells[index] ?? ''))
        rawLines.push(lines[i] ?? '')
        i += 1
      }
      blocks.push({
        kind: 'table',
        headers,
        alignments,
        rows,
        raw: rawLines.join('\n')
      })
      continue
    }

    if (/^\s{0,3}>/.test(lines[i] ?? '')) {
      const quoteLines: string[] = []
      const rawLines: string[] = []
      while (i < lines.length && /^\s{0,3}>/.test(lines[i] ?? '')) {
        const current = lines[i] ?? ''
        rawLines.push(current)
        quoteLines.push(current.replace(/^\s{0,3}>\s?/, ''))
        i += 1
      }
      blocks.push({ kind: 'quote', text: quoteLines.join('\n'), raw: rawLines.join('\n') })
      continue
    }

    if (UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)) {
      const ordered = ORDERED_LIST_RE.test(line)
      const items: string[] = []
      const rawLines: string[] = []
      while (i < lines.length) {
        const current = stripUpToThreeSpaces(lines[i] ?? '')
        if (ordered && ORDERED_LIST_RE.test(current)) {
          items.push(current.replace(ORDERED_LIST_RE, ''))
          rawLines.push(current)
          i += 1
        } else if (!ordered && UNORDERED_LIST_RE.test(current)) {
          items.push(current.replace(UNORDERED_LIST_RE, ''))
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
    while (i < lines.length) {
      const rawCurrent = lines[i] ?? ''
      const current = stripUpToThreeSpaces(rawCurrent)
      if (
        current.trim() === '' ||
        FENCE_OPEN_RE.test(rawCurrent) ||
        HEADING_RE.test(current) ||
        HR_RE.test(current) ||
        /^\s{0,3}>/.test(current) ||
        UNORDERED_LIST_RE.test(current) ||
        ORDERED_LIST_RE.test(current) ||
        isTableStart(lines, i)
      ) {
        break
      }
      paraLines.push(current)
      i += 1
    }
    const text = paraLines.join('\n')
    if (text) {
      blocks.push({ kind: 'paragraph', text, raw: text })
    } else {
      i += 1
    }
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
  const { openLocalPath, openExternal, resolveLocalPathTarget } = useLocalFileActions()
  const resolved = resolveLocalPathTarget(path)
  if (resolved.unresolvedTruncated) {
    if (variant === 'code') {
      return (
        <code
          title={path}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--ink-primary)]"
        >
          {path}
        </code>
      )
    }
    return (
      <span title={path} className="font-mono text-[13px] text-[var(--ink-primary)]">
        {path}
      </span>
    )
  }
  const targetPath = resolved.path
  const isDirectory = resolved.isDirectory
  const Icon = isDirectory ? FolderOpenIcon : FileTextIcon
  const openTitle = isDirectory
    ? `打开目录 ${targetPath}`
    : `在本地文件查看器中打开 ${targetPath}`
  const displayPath = formatPathMiddleEllipsis(targetPath)

  if (variant === 'code') {
    return (
      <span className="group my-0.5 inline-flex max-w-full items-center gap-0.5 rounded-md bg-[var(--accent-soft-bg)] py-0.5 pl-1.5 pr-0.5 align-baseline font-mono text-[12.5px] text-[var(--accent-soft-ink)]">
        <button
          type="button"
          onClick={() => void openLocalPath(targetPath)}
          title={openTitle}
          className="inline-flex min-w-0 items-center gap-1 text-left hover:underline"
        >
          <Icon size={11} className="shrink-0" />
          <span className="whitespace-nowrap">{displayPath}</span>
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            void openExternal(targetPath)
          }}
          aria-label={`在外部打开 ${targetPath}`}
          title="使用外部方式打开"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-current opacity-65 transition-all hover:bg-[var(--bg-hover)] hover:opacity-100"
        >
          <ExternalLinkIcon size={10} />
        </button>
      </span>
    )
  }

  return (
    <span className="group inline-flex max-w-full items-center gap-0.5 rounded px-0.5 align-baseline font-mono text-[13px] text-[var(--accent-link)]">
      <button
        type="button"
        onClick={() => void openLocalPath(targetPath)}
        title={openTitle}
        className="inline-flex min-w-0 items-center gap-1 text-left underline decoration-current/35 underline-offset-2 transition-colors hover:decoration-current"
      >
        <Icon size={11} className="shrink-0" />
        <span className="whitespace-nowrap">{displayPath}</span>
        <span className="sr-only">{targetPath}</span>
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          void openExternal(targetPath)
        }}
        aria-label={`在外部打开 ${targetPath}`}
        title="使用外部方式打开"
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-55 transition-all hover:bg-[var(--accent-soft-bg)] hover:opacity-100"
      >
        <ExternalLinkIcon size={10} />
      </button>
    </span>
  )
}

function CommandChip({
  command,
  onSelectCommand
}: {
  command: SlashCommandDef
  onSelectCommand?: (command: SlashCommandDef) => void
}) {
  const label = `/${command.command}`
  const className =
    'inline-flex items-center rounded-[5px] bg-[var(--accent-soft-bg)] px-1.5 py-0.5 align-baseline font-mono text-[12.5px] font-medium text-[var(--accent-soft-ink)]'
  const title = `${command.title}：${command.description}`

  if (!onSelectCommand) {
    return (
      <span title={title} className={className}>
        {label}
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onSelectCommand(command)}
      title={`${title}（点击填入输入框）`}
      aria-label={`使用命令 ${label}：${command.title}`}
      className={`${className} cursor-pointer transition-opacity hover:opacity-80`}
    >
      {label}
    </button>
  )
}

function findUrlRanges(text: string): Array<{ start: number; end: number; url: string }> {
  const ranges: Array<{ start: number; end: number; url: string }> = []
  const matcher = /https?:\/\/[^\s<>"'`]+/gi
  let match: RegExpExecArray | null
  while ((match = matcher.exec(text)) !== null) {
    let end = match.index + match[0].length
    while (end > match.index && /[.,;:!?，。；：！？）】》]/.test(text[end - 1] ?? '')) {
      end -= 1
    }
    if (end > match.index) {
      ranges.push({
        start: match.index,
        end,
        url: text.slice(match.index, end)
      })
    }
  }
  return ranges
}

function getPlainRanges(text: string): PlainRange[] {
  const urlRanges = findUrlRanges(text)
  const pathRanges = findLocalPathRanges(text).filter(
    (pathRange) =>
      !urlRanges.some(
        (urlRange) => pathRange.start < urlRange.end && pathRange.end > urlRange.start
      )
  )
  return [
    ...urlRanges.map((range) => ({ ...range, kind: 'url' as const })),
    ...pathRanges.map((range) => ({ ...range, kind: 'path' as const }))
  ].sort((left, right) => left.start - right.start)
}

function renderPlainTextWithPaths(
  text: string,
  keyPrefix: string,
  renderText?: PlainTextRenderer
): ReactNode[] {
  const ranges = getPlainRanges(text)
  if (ranges.length === 0) {
    if (renderText) {
      return [
        <Fragment key={`${keyPrefix}-plain`}>
          {renderText(text, keyPrefix)}
        </Fragment>
      ]
    }
    return [text]
  }

  const nodes: ReactNode[] = []
  let cursor = 0
  const pushPlain = (segment: string, key: string) => {
    if (!segment) return
    if (renderText) {
      nodes.push(<Fragment key={key}>{renderText(segment, key)}</Fragment>)
    } else {
      nodes.push(segment)
    }
  }

  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      pushPlain(text.slice(cursor, range.start), `${keyPrefix}-text-${index}`)
    }
    if (range.kind === 'path') {
      nodes.push(
        <LocalPathLink
          key={`${keyPrefix}-path-${index}-${range.start}`}
          path={range.path}
          variant="plain"
        />
      )
    } else {
      nodes.push(
        <a
          key={`${keyPrefix}-url-${index}-${range.start}`}
          href={range.url}
          target="_blank"
          rel="noreferrer"
          className="break-all text-[var(--accent-link)] underline decoration-current/35 underline-offset-2 transition-colors hover:text-[var(--accent-hover)] hover:decoration-current"
        >
          {range.url}
        </a>
      )
    }
    cursor = range.end
  })
  if (cursor < text.length) {
    pushPlain(text.slice(cursor), `${keyPrefix}-tail`)
  }
  return nodes
}

function renderInline(
  text: string,
  keyPrefix = 'inline',
  renderText?: PlainTextRenderer,
  onSelectCommand?: (command: SlashCommandDef) => void
): ReactNode[] {
  const tokens = text.split(
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]\n]+\]\((?:https?:\/\/[^\s)]+|ggterm:\/\/command\/[a-z][a-z0-9-]*)\)|\*[^*\n]+\*)/g
  )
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
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--ink-primary)]"
        >
          {code}
        </code>
      )
      return
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={`${keyPrefix}-bold-${idx}`} className="font-semibold text-[var(--ink-primary)]">
          {renderInline(token.slice(2, -2), `${keyPrefix}-bold-${idx}`, renderText, onSelectCommand)}
        </strong>
      )
      return
    }
    if (token.startsWith('~~') && token.endsWith('~~') && token.length >= 4) {
      nodes.push(
        <span key={`${keyPrefix}-strike-${idx}`} className="line-through opacity-75">
          {renderInline(token.slice(2, -2), `${keyPrefix}-strike-${idx}`, renderText, onSelectCommand)}
        </span>
      )
      return
    }
    if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      nodes.push(
        <em key={`${keyPrefix}-italic-${idx}`}>
          {renderInline(token.slice(1, -1), `${keyPrefix}-italic-${idx}`, renderText, onSelectCommand)}
        </em>
      )
      return
    }
    const commandLinkMatch = token.match(
      /^\[([^\]\n]+)\]\((ggterm:\/\/command\/[a-z][a-z0-9-]*)\)$/
    )
    if (commandLinkMatch) {
      const label = commandLinkMatch[1] ?? ''
      const command = parseCommandLinkUrl(commandLinkMatch[2] ?? '')
      if (command) {
        nodes.push(
          <CommandChip
            key={`${keyPrefix}-command-${idx}`}
            command={command}
            onSelectCommand={onSelectCommand}
          />
        )
      } else {
        nodes.push(<span key={`${keyPrefix}-command-invalid-${idx}`}>{label}</span>)
      }
      return
    }
    const linkMatch = token.match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/)
    if (linkMatch) {
      const label = linkMatch[1] ?? ''
      const url = linkMatch[2] ?? ''
      nodes.push(
        <a
          key={`${keyPrefix}-link-${idx}`}
          href={url}
          target="_blank"
          rel="noreferrer"
          className="break-all text-[var(--accent-link)] underline decoration-current/35 underline-offset-2 transition-colors hover:text-[var(--accent-hover)] hover:decoration-current"
        >
          {renderInline(label, `${keyPrefix}-link-label-${idx}`, renderText, onSelectCommand)}
        </a>
      )
      return
    }
    const plainNodes = renderPlainTextWithPaths(token, `${keyPrefix}-plain-${idx}`, renderText)
    for (const node of plainNodes) {
      nodes.push(node)
    }
  })
  return nodes
}

interface BlockViewProps {
  block: ParsedBlock
  deferCodeDecor: boolean
  renderPlainText?: PlainTextRenderer
  onSelectCommand?: (command: SlashCommandDef) => void
}

const MemoMarkdownBlock = memo(
  function MarkdownBlockView({
    block,
    deferCodeDecor,
    renderPlainText,
    onSelectCommand
  }: BlockViewProps) {
    const [copied, setCopied] = useState(false)

    if (block.kind === 'heading') {
      const cls =
        block.level === 1
          ? 'text-[17px] font-semibold tracking-tight text-[var(--ink-primary)]'
          : block.level === 2
            ? 'text-[15.5px] font-semibold text-[var(--ink-primary)]'
            : block.level >= 4
              ? 'text-[13px] font-semibold uppercase tracking-wide text-[var(--ink-secondary)]'
              : 'text-[14.5px] font-semibold text-[var(--ink-primary)]'
      return (
        <p className={cls}>
          {renderInline(block.text, 'heading', renderPlainText, onSelectCommand)}
        </p>
      )
    }

    if (block.kind === 'hr') {
      return <hr className="border-0 border-t border-[var(--border-hairline)]" />
    }

    if (block.kind === 'quote') {
      return (
        <blockquote className="whitespace-pre-wrap border-l-2 border-[var(--border-hairline)] pl-3 text-[14px] leading-[1.65] text-[var(--ink-secondary)]">
          {renderInline(block.text, 'quote', renderPlainText, onSelectCommand)}
        </blockquote>
      )
    }

    if (block.kind === 'table') {
      return (
        <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)]">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="bg-[var(--bg-subtle)]">
              <tr>
                {block.headers.map((header, index) => (
                  <th
                    key={`${index}-${header}`}
                    className="border-b border-[var(--border-hairline)] px-3 py-2 font-medium text-[var(--ink-primary)]"
                    style={{ textAlign: block.alignments[index] ?? 'left' }}
                  >
                    {renderInline(header, `table-head-${index}`, renderPlainText, onSelectCommand)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-[var(--border-hairline)] last:border-b-0">
                  {block.headers.map((_, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="px-3 py-2 align-top leading-snug text-[var(--ink-primary)]"
                      style={{ textAlign: block.alignments[cellIndex] ?? 'left' }}
                    >
                      {renderInline(
                        row[cellIndex] ?? '',
                        `table-${rowIndex}-${cellIndex}`,
                        renderPlainText,
                        onSelectCommand
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }

    if (block.kind === 'list') {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag
          className={`space-y-1 pl-5 text-[14px] leading-[1.65] text-[var(--ink-primary)] ${
            block.ordered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {block.items.map((item, idx) => (
            <li key={idx} className="marker:text-[var(--ink-secondary)]">
              {renderInline(item, `list-${idx}`, renderPlainText, onSelectCommand)}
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
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)]">
            <span className="font-mono">{block.language || 'shell'}</span>
            {!deferCodeDecor && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                aria-label="复制代码块"
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
          <pre className="overflow-x-auto p-3 font-mono text-[13px] leading-[1.6] text-[var(--ink-primary)]">
            <code>{block.code}</code>
          </pre>
        </div>
      )
    }

    return (
      <p className="whitespace-pre-wrap text-[14px] leading-[1.65] text-[var(--ink-primary)]">
        {renderInline(block.text, 'paragraph', renderPlainText, onSelectCommand)}
      </p>
    )
  },
  (prev, next) =>
    prev.block.raw === next.block.raw &&
    prev.deferCodeDecor === next.deferCodeDecor &&
    prev.renderPlainText === next.renderPlainText &&
    prev.onSelectCommand === next.onSelectCommand
)

export interface MarkdownBlocksProps {
  content: string
  isStreaming?: boolean
  renderPlainText?: PlainTextRenderer
  onSelectCommand?: (command: SlashCommandDef) => void
}

export const MarkdownBlocks = memo(function MarkdownBlocks({
  content,
  isStreaming = false,
  renderPlainText,
  onSelectCommand
}: MarkdownBlocksProps) {
  const visibleContent = useSmoothStreamingText(content, isStreaming)
  const blocks = useMemo(() => parseMarkdownBlocks(visibleContent), [visibleContent])

  return (
    <div className="space-y-3">
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1
        const deferCodeDecor = isStreaming && isLast && block.kind === 'code' && !block.isClosed
        return (
          <MemoMarkdownBlock
            key={`${index}-${block.kind}`}
            block={block}
            deferCodeDecor={deferCodeDecor}
            renderPlainText={renderPlainText}
            onSelectCommand={onSelectCommand}
          />
        )
      })}
    </div>
  )
})
