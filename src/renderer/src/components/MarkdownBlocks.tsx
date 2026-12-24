import { translate } from '@shared/i18n'
import { useLocaleSubscription } from '../i18n'
import {
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import { formatPathMiddleEllipsis, getPathDisplayName } from '@shared/local-path'
import { parseResourceLinkUrl, type ResourceLink } from '@shared/resource-links'
import type { SlashCommandDef } from '@shared/composer-directives'
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon,
  HostNodeIcon
} from './Icons'
import { useLocalFileActions } from './LocalFileActions'
import { useSmoothStreamingText } from '../hooks/useSmoothStreamingText'
import type {
  HighlightedLines,
  HighlightedToken,
  HighlightedTokenStyle
} from '../utils/code-highlight'
import { formatTableForClipboard } from '../utils/markdown-table-copy'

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

type PlainRange = { kind: 'url'; start: number; end: number; url: string }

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

function formatResourceLinkLabel(label: string, fallbackPath: string): string {
  const trimmed = label.trim()
  if (!trimmed) return getPathDisplayName(fallbackPath)
  if (trimmed.length > 56 && trimmed.includes('/')) {
    return formatPathMiddleEllipsis(trimmed, 56)
  }
  return trimmed
}

function ResourceLinkChip({
  link,
  label
}: {
  link: Exclude<ResourceLink, { kind: 'command' }>
  label: string
}) {
  const {
    openLocalPath,
    openRemotePath,
    openHostShell,
    openExternal,
    getKnownHost
  } = useLocalFileActions()

  if (link.kind === 'host') {
    const host = getKnownHost(link.hostId)
    const text = label.trim() || host?.alias || link.hostId
    const title = host
      ? translate("打开远程 Shell：{0} ({1}:{2})", { 0: host.alias, 1: host.hostname, 2: host.port || 22 })
      : translate("打开远程 Shell：{0}", { 0: link.hostId })
    return (
      <span className="group inline-flex max-w-full items-center align-baseline">
        <button
          type="button"
          onClick={() => openHostShell(link.hostId)}
          title={title}
          className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-left text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <HostNodeIcon size={11} className="shrink-0 text-[var(--accent-soft-ink)]" />
          <span className="max-w-[320px] truncate">{text}</span>
        </button>
      </span>
    )
  }

  if (link.kind === 'remote-file') {
    const host = getKnownHost(link.hostId)
    const display = formatResourceLinkLabel(label, link.path)
    const title = translate("通过 SFTP 在 {0} 上打开 {1}", { 0: host?.alias ?? link.hostId, 1: link.path })
    return (
      <span className="group my-0.5 inline-flex max-w-full items-center rounded-md border border-[var(--remote-link-border)] bg-[var(--remote-link-bg)] py-0.5 pl-1.5 pr-1.5 align-baseline font-mono text-[12.5px] text-[var(--remote-link-ink)]">
        <button
          type="button"
          onClick={() => void openRemotePath(link.path, link.hostId)}
          title={title}
          className="inline-flex min-w-0 items-center gap-1 text-left hover:underline"
        >
          <HostNodeIcon size={11} className="shrink-0" />
          <span className="max-w-[420px] truncate">{display}</span>
          <span className="rounded bg-[var(--remote-link-badge-bg)] px-1 py-[1px] font-sans text-[9.5px] font-semibold uppercase leading-none tracking-wide text-[var(--remote-link-badge-ink)]">
            SFTP
          </span>
        </button>
      </span>
    )
  }

  const isDirectory = link.kind === 'local-directory'
  const Icon = isDirectory ? FolderOpenIcon : FileTextIcon
  const display = formatResourceLinkLabel(label, link.path)
  const title = isDirectory
    ? translate("打开本地目录 {0}", { 0: link.path })
    : translate("在本地文件查看器中打开 {0}", { 0: link.path })
  return (
    <span className="group my-0.5 inline-flex max-w-full items-center gap-0.5 rounded-md bg-[var(--accent-soft-bg)] py-0.5 pl-1.5 pr-0.5 align-baseline font-mono text-[12.5px] text-[var(--accent-soft-ink)]">
      <button
        type="button"
        onClick={() => void openLocalPath(link.path)}
        title={title}
        className="inline-flex min-w-0 items-center gap-1 text-left hover:underline"
      >
        <Icon size={11} className="shrink-0" />
        <span className="max-w-[420px] truncate">{display}</span>
      </button>
      {!isDirectory && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            void openExternal(link.path)
          }}
          aria-label={translate("在外部打开 {0}", { 0: link.path })}
          title={translate("使用外部方式打开")}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-current opacity-65 transition-all hover:bg-[var(--bg-hover)] hover:opacity-100"
        >
          <ExternalLinkIcon size={10} />
        </button>
      )}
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
  const title = translate('{0}：{1}', {
    0: translate(command.title),
    1: translate(command.description)
  })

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
      title={translate("{0}（点击填入输入框）", { 0: title })}
      aria-label={translate("使用命令 {0}：{1}", { 0: label, 1: translate(command.title) })}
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
  return findUrlRanges(text).map((range) => ({ ...range, kind: 'url' as const }))
}

interface InlineFadeOptions {
  from: number
  keyPrefix: string
}

function renderFadeNodes(
  text: string,
  keyPrefix: string,
  startOffset: number,
  fade?: InlineFadeOptions
): ReactNode {
  if (!fade || startOffset + text.length <= fade.from) return text
  const nodes: ReactNode[] = []
  let plain = ''
  let unitOffset = 0
  for (const char of text) {
    const absoluteOffset = startOffset + unitOffset
    if (absoluteOffset >= fade.from) {
      if (plain) {
        nodes.push(plain)
        plain = ''
      }
      nodes.push(
        <span
          key={`${fade.keyPrefix}-fade-${keyPrefix}-${absoluteOffset}`}
          className="stream-char-enter"
        >
          {char}
        </span>
      )
    } else {
      plain += char
    }
    unitOffset += char.length
  }
  if (plain) nodes.push(plain)
  return nodes
}

type SyntaxTokenStyle = CSSProperties &
  Partial<Record<`--syntax-${string}`, string>>

function buildSyntaxTokenStyle(token: HighlightedToken): SyntaxTokenStyle | undefined {
  const vars: Partial<Record<`--syntax-${string}`, string>> = {}
  const applyVariant = (
    prefix: '--syntax-light' | '--syntax-dark',
    style: HighlightedTokenStyle | undefined
  ) => {
    if (!style) return
    if (style.color) vars[`${prefix}-color`] = style.color
    if (style.backgroundColor) {
      vars[`${prefix}-background-color`] = style.backgroundColor
    }
    if (style.fontStyle) vars[`${prefix}-font-style`] = style.fontStyle
    if (style.fontWeight) vars[`${prefix}-font-weight`] = style.fontWeight
    if (style.textDecorationLine) {
      vars[`${prefix}-text-decoration`] = style.textDecorationLine
    }
  }
  applyVariant('--syntax-light', token.light)
  applyVariant('--syntax-dark', token.dark)
  return Object.keys(vars).length > 0 ? vars : undefined
}

function renderHighlightedCode(
  lines: HighlightedLines,
  keyPrefix: string,
  fade?: InlineFadeOptions
): ReactNode {
  const nodes: ReactNode[] = []
  let offset = 0
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) {
      const newlineKey = `${keyPrefix}-newline-${lineIndex}`
      nodes.push(
        <Fragment key={newlineKey}>
          {renderFadeNodes('\n', newlineKey, offset, fade)}
        </Fragment>
      )
      offset += 1
    }
    line.forEach((token, tokenIndex) => {
      const tokenKey = `${keyPrefix}-token-${lineIndex}-${tokenIndex}-${offset}`
      const style = buildSyntaxTokenStyle(token)
      nodes.push(
        <span
          key={tokenKey}
          className={style ? 'syntax-token' : undefined}
          style={style}
        >
          {renderFadeNodes(token.content, tokenKey, offset, fade)}
        </span>
      )
      offset += token.content.length
    })
  })
  return nodes
}

function renderPlainTextWithUrls(
  text: string,
  keyPrefix: string,
  renderText?: PlainTextRenderer,
  fade?: InlineFadeOptions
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
    return [renderFadeNodes(text, keyPrefix, 0, fade)]
  }

  const nodes: ReactNode[] = []
  let cursor = 0
  const pushPlain = (segment: string, key: string, segmentStart: number) => {
    if (!segment) return
    if (renderText) {
      nodes.push(<Fragment key={key}>{renderText(segment, key)}</Fragment>)
    } else {
      nodes.push(renderFadeNodes(segment, key, segmentStart, fade))
    }
  }

  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      pushPlain(
        text.slice(cursor, range.start),
        `${keyPrefix}-text-${index}`,
        cursor
      )
    }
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
    cursor = range.end
  })
  if (cursor < text.length) {
    pushPlain(text.slice(cursor), `${keyPrefix}-tail`, cursor)
  }
  return nodes
}

function renderInline(
  text: string,
  keyPrefix = 'inline',
  renderText?: PlainTextRenderer,
  onSelectCommand?: (command: SlashCommandDef) => void,
  fade?: InlineFadeOptions
): ReactNode[] {
  const tokens = text.split(
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]\n]+\]\((?:https?:\/\/|ggterm:\/\/)(?:[^\s()]|\([^\s()]*\))+\)|\*[^*\n]+\*)/g
  )
  const nodes: ReactNode[] = []
  let offset = 0
  tokens.forEach((token, idx) => {
    const tokenStart = offset
    offset += token.length
    const nestedFade = (innerOffset: number): InlineFadeOptions | undefined =>
      fade
        ? {
            from: fade.from - tokenStart - innerOffset,
            keyPrefix: fade.keyPrefix
          }
        : undefined
    const tokenFade = fade
      ? {
          from: fade.from - tokenStart,
          keyPrefix: fade.keyPrefix
        }
      : undefined

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      const code = token.slice(1, -1)
      nodes.push(
        <code
          key={`${keyPrefix}-code-${idx}`}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--ink-primary)] [overflow-wrap:anywhere]"
        >
          {renderFadeNodes(code, `${keyPrefix}-code-${idx}`, tokenStart + 1, fade)}
        </code>
      )
      return
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={`${keyPrefix}-bold-${idx}`} className="font-semibold text-[var(--ink-primary)]">
          {renderInline(
            token.slice(2, -2),
            `${keyPrefix}-bold-${idx}`,
            renderText,
            onSelectCommand,
            nestedFade(2)
          )}
        </strong>
      )
      return
    }
    if (token.startsWith('~~') && token.endsWith('~~') && token.length >= 4) {
      nodes.push(
        <span key={`${keyPrefix}-strike-${idx}`} className="line-through opacity-75">
          {renderInline(
            token.slice(2, -2),
            `${keyPrefix}-strike-${idx}`,
            renderText,
            onSelectCommand,
            nestedFade(2)
          )}
        </span>
      )
      return
    }
    if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      nodes.push(
        <em key={`${keyPrefix}-italic-${idx}`}>
          {renderInline(
            token.slice(1, -1),
            `${keyPrefix}-italic-${idx}`,
            renderText,
            onSelectCommand,
            nestedFade(1)
          )}
        </em>
      )
      return
    }
    const linkMatch = token.match(/^\[([^\]\n]+)\]\((.+)\)$/)
    if (linkMatch) {
      const label = linkMatch[1] ?? ''
      const url = linkMatch[2] ?? ''
      if (/^ggterm:\/\//i.test(url)) {
        const resourceLink = parseResourceLinkUrl(url)
        if (!resourceLink) {
          nodes.push(<span key={`${keyPrefix}-resource-invalid-${idx}`}>{label}</span>)
        } else if (resourceLink.kind === 'command') {
          nodes.push(
            <CommandChip
              key={`${keyPrefix}-command-${idx}`}
              command={resourceLink.command}
              onSelectCommand={onSelectCommand}
            />
          )
        } else {
          nodes.push(
            <ResourceLinkChip
              key={`${keyPrefix}-resource-${idx}`}
              link={resourceLink}
              label={label}
            />
          )
        }
      } else if (/^https?:\/\//i.test(url)) {
        nodes.push(
          <a
            key={`${keyPrefix}-link-${idx}`}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="break-all text-[var(--accent-link)] underline decoration-current/35 underline-offset-2 transition-colors hover:text-[var(--accent-hover)] hover:decoration-current"
          >
            {renderInline(
              label,
              `${keyPrefix}-link-label-${idx}`,
              renderText,
              onSelectCommand,
              nestedFade(1)
            )}
          </a>
        )
      } else {
        nodes.push(token)
      }
      return
    }
    const plainNodes = renderPlainTextWithUrls(
      token,
      `${keyPrefix}-plain-${idx}`,
      renderText,
      tokenFade
    )
    for (const node of plainNodes) {
      nodes.push(node)
    }
  })
  return nodes
}

interface BlockViewProps {
  block: ParsedBlock
  deferCodeDecor: boolean
  streamFadeFrom?: number
  streamFadeKey?: string
  renderPlainText?: PlainTextRenderer
  onSelectCommand?: (command: SlashCommandDef) => void
}

const MemoMarkdownBlock = memo(
  function MarkdownBlockView({
    block,
    deferCodeDecor,
    streamFadeFrom,
    streamFadeKey,
    renderPlainText,
    onSelectCommand
  }: BlockViewProps) {
    useLocaleSubscription()
    const [copied, setCopied] = useState(false)
    const [highlightedCode, setHighlightedCode] = useState<{
      key: string
      lines: HighlightedLines | null
    } | null>(null)
    const copiedResetTimerRef = useRef<number | null>(null)
    const highlightLanguage =
      block.kind === 'code' && !deferCodeDecor ? block.language : ''
    const highlightCodeText =
      block.kind === 'code' && !deferCodeDecor ? block.code : ''
    const highlightKey =
      highlightLanguage && highlightCodeText
        ? `${highlightLanguage}\u0000${highlightCodeText}`
        : ''
    const activeHighlightedCode =
      highlightKey && highlightedCode?.key === highlightKey
        ? highlightedCode.lines
        : null

    useEffect(() => {
      return () => {
        if (copiedResetTimerRef.current !== null) {
          window.clearTimeout(copiedResetTimerRef.current)
        }
      }
    }, [])
    useEffect(() => {
      if (!highlightKey) return
      let cancelled = false
      void import('../utils/code-highlight')
        .then(({ highlightCode }) => highlightCode(highlightLanguage, highlightCodeText))
        .then((lines) => {
          if (!cancelled) {
            setHighlightedCode({ key: highlightKey, lines })
          }
        })
        .catch(() => {
          if (!cancelled) {
            setHighlightedCode({ key: highlightKey, lines: null })
          }
        })
      return () => {
        cancelled = true
      }
    }, [highlightCodeText, highlightKey, highlightLanguage])
    const copyWithFeedback = (text: string) => {
      void navigator.clipboard?.writeText(text)
      setCopied(true)
      if (copiedResetTimerRef.current !== null) {
        window.clearTimeout(copiedResetTimerRef.current)
      }
      copiedResetTimerRef.current = window.setTimeout(() => {
        copiedResetTimerRef.current = null
        setCopied(false)
      }, 1500)
    }
    const fadeFor = (suffix: string): InlineFadeOptions | undefined =>
      streamFadeFrom === undefined
        ? undefined
        : {
            from: streamFadeFrom,
            keyPrefix: `${streamFadeKey ?? 'stream'}-${suffix}`
          }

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
        <p className={`${cls} [overflow-wrap:anywhere]`}>
          {renderInline(
            block.text,
            'heading',
            renderPlainText,
            onSelectCommand,
            fadeFor('heading')
          )}
        </p>
      )
    }

    if (block.kind === 'hr') {
      return <hr className="border-0 border-t border-[var(--border-hairline)]" />
    }

    if (block.kind === 'quote') {
      return (
        <blockquote className="whitespace-pre-wrap border-l-2 border-[var(--border-hairline)] pl-3 text-[14px] leading-[1.65] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
          {renderInline(
            block.text,
            'quote',
            renderPlainText,
            onSelectCommand,
            fadeFor('quote')
          )}
        </blockquote>
      )
    }

    if (block.kind === 'table') {
      const handleCopyTable = () => {
        copyWithFeedback(formatTableForClipboard(block.headers, block.rows))
      }

      return (
        <div className="relative">
          <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)]">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="bg-[var(--bg-subtle)]">
                <tr>
                  {block.headers.map((header, index) => (
                    <th
                      key={`${index}-${header}`}
                      className="border-b border-[var(--border-hairline)] px-3 py-2 font-medium text-[var(--ink-primary)] last:pr-10 [overflow-wrap:anywhere]"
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
                        className="px-3 py-2 align-top leading-snug text-[var(--ink-primary)] [overflow-wrap:anywhere]"
                        style={{ textAlign: block.alignments[cellIndex] ?? 'left' }}
                      >
                        {renderInline(
                          row[cellIndex] ?? '',
                          `table-${rowIndex}-${cellIndex}`,
                          renderPlainText,
                          onSelectCommand,
                          rowIndex === block.rows.length - 1 &&
                            cellIndex === block.headers.length - 1
                            ? fadeFor(`cell-${rowIndex}-${cellIndex}`)
                            : undefined
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            onClick={handleCopyTable}
            aria-label={copied ? translate("已复制表格") : translate("复制表格")}
            title={copied ? translate("已复制表格") : translate("复制表格")}
            className={`absolute right-2 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-sm transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              copied ? 'text-[var(--accent-link)]' : 'text-[var(--ink-secondary)]'
            }`}
          >
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          </button>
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
          {block.items.map((item, idx) => {
            const isLastItem = idx === block.items.length - 1
            return (
              <li
                key={idx}
                className={`marker:text-[var(--ink-secondary)] [overflow-wrap:anywhere] ${
                  block.ordered ? 'marker:font-bold' : ''
                }`}
              >
                {renderInline(
                  item,
                  `list-${idx}`,
                  renderPlainText,
                  onSelectCommand,
                  isLastItem ? fadeFor(`item-${idx}`) : undefined
                )}
              </li>
            )
          })}
        </Tag>
      )
    }

    if (block.kind === 'code') {
      const handleCopy = () => {
        copyWithFeedback(block.code)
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
                aria-label={translate("复制代码块")}
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span>{copied ? translate("已复制") : translate("复制")}</span>
              </button>
            )}
          </div>
          <pre className="overflow-x-auto p-3 font-mono text-[13px] leading-[1.6] text-[var(--ink-primary)]">
            <code>
              {activeHighlightedCode
                ? renderHighlightedCode(activeHighlightedCode, 'code', fadeFor('code'))
                : renderFadeNodes(block.code, 'code', 0, fadeFor('code'))}
            </code>
          </pre>
        </div>
      )
    }

    return (
      <p className="whitespace-pre-wrap text-[14px] leading-[1.65] text-[var(--ink-primary)] [overflow-wrap:anywhere]">
        {renderInline(
          block.text,
          'paragraph',
          renderPlainText,
          onSelectCommand,
          fadeFor('paragraph')
        )}
      </p>
    )
  },
  (prev, next) =>
    prev.block.raw === next.block.raw &&
    prev.deferCodeDecor === next.deferCodeDecor &&
    prev.streamFadeFrom === next.streamFadeFrom &&
    prev.streamFadeKey === next.streamFadeKey &&
    prev.renderPlainText === next.renderPlainText &&
    prev.onSelectCommand === next.onSelectCommand
)

export interface MarkdownBlocksProps {
  content: string
  isStreaming?: boolean
  renderPlainText?: PlainTextRenderer
  onSelectCommand?: (command: SlashCommandDef) => void
}

const STREAM_FADE_CHARS = 40

function getStreamFadeFrom(block: ParsedBlock, tailChars: number): number | undefined {
  if (block.kind === 'heading' || block.kind === 'quote' || block.kind === 'paragraph') {
    return Math.max(0, block.text.length - tailChars)
  }
  if (block.kind === 'code') {
    return Math.max(0, block.code.length - tailChars)
  }
  if (block.kind === 'list') {
    const lastItem = block.items[block.items.length - 1] ?? ''
    return Math.max(0, lastItem.length - tailChars)
  }
  if (block.kind === 'table') {
    const lastRow = block.rows[block.rows.length - 1]
    const lastCell = lastRow?.[block.headers.length - 1] ?? ''
    return Math.max(0, lastCell.length - tailChars)
  }
  return undefined
}

export const MarkdownBlocks = memo(function MarkdownBlocks({
  content,
  isStreaming = false,
  renderPlainText,
  onSelectCommand
}: MarkdownBlocksProps) {
  useLocaleSubscription()
  const visibleContent = useSmoothStreamingText(content, isStreaming)
  const [showStreamFade, setShowStreamFade] = useState(isStreaming)
  useEffect(() => {
    if (isStreaming) {
      setShowStreamFade(true)
      return
    }
    const timer = window.setTimeout(() => setShowStreamFade(false), 280)
    return () => window.clearTimeout(timer)
  }, [isStreaming])
  const blocks = useMemo(() => parseMarkdownBlocks(visibleContent), [visibleContent])
  const fadeActive = (isStreaming || showStreamFade) && visibleContent.length > 0
  const fadeTailChars = fadeActive
    ? Math.min(STREAM_FADE_CHARS, visibleContent.length)
    : 0

  return (
    <div className="min-w-0 max-w-full space-y-3 [overflow-wrap:anywhere]">
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1
        const deferCodeDecor = isStreaming && isLast && block.kind === 'code' && !block.isClosed
        const streamFadeFrom =
          fadeActive && isLast ? getStreamFadeFrom(block, fadeTailChars) : undefined
        return (
          <MemoMarkdownBlock
            key={`${index}-${block.kind}`}
            block={block}
            deferCodeDecor={deferCodeDecor}
            streamFadeFrom={streamFadeFrom}
            streamFadeKey={`stream-${index}`}
            renderPlainText={renderPlainText}
            onSelectCommand={onSelectCommand}
          />
        )
      })}
    </div>
  )
})
