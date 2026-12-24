import { translate } from '@shared/i18n'
import { formatHostAlias } from '../utils/host-alias'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, LockKeyhole } from 'lucide-react'
import type { Terminal } from '@xterm/xterm'
import type { ExecSessionViewResult } from '@shared/ipc'
import { getBridge } from '../state/bridge'
import { observeTerminal, openTerminal } from '../state/shell-terminals'
import { ActivityRingIcon, CheckIcon, CloseIcon, CopyIcon, TerminalPromptIcon } from './Icons'

interface ReadOnlyTerminalProps {
  sessionId: string
  onClose?: () => void
  variant?: 'full' | 'embedded'
}

const actionClass =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)] disabled:pointer-events-none disabled:opacity-40'

function renderedText(term: Terminal): string {
  const buffer = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i)
    if (!line) continue
    if (i && !line.isWrapped) lines.push('\n')
    lines.push(line.translateToString(!buffer.getLine(i + 1)?.isWrapped))
  }
  return lines.join('').trimEnd()
}

export function ReadOnlyTerminal(props: ReadOnlyTerminalProps) {
  // Each session owns its parser and write queue, including outstanding async writes.
  return <SessionTerminal key={props.sessionId} {...props} />
}

function SessionTerminal({
  sessionId,
  onClose,
  variant = 'full'
}: ReadOnlyTerminalProps) {
  const host = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const [view, setView] = useState<ExecSessionViewResult | null>(null)
  const [hasOutput, setHasOutput] = useState(false)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (copyState === 'idle') return
    const timer = window.setTimeout(() => setCopyState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [copyState])

  useEffect(() => {
    const surface = openTerminal(host.current!, true)
    const { term } = surface
    terminal.current = term
    const stopObserving = observeTerminal(surface)
    let disposed = false
    let timer: number | undefined
    let offset: number | undefined
    let delay = 150

    const syncScroll = () => {
      const { viewportY, baseY } = term.buffer.active
      setScrolledUp(viewportY < baseY)
    }
    const scroll = term.onScroll(syncScroll)
    const resize = term.onResize(syncScroll)

    // Full-screen apps (less, dialog, etc.) discard the alternate screen on exit.
    // Keep its last nonempty frame for sessions whose normal buffer is blank.
    let lastScreen = ''
    const rememberScreen = () => {
      if (term.buffer.active.type !== 'alternate') return
      const screen = renderedText(term)
      if (screen.trim()) lastScreen = screen
    }
    const exitScreen = term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
      if (params.some((p) => p === 47 || p === 1047 || p === 1049)) rememberScreen()
      return false
    })
    const eraseScreen = term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (params[0] === 2) rememberScreen()
      return false
    })

    const read = async () => {
      try {
        const result = await getBridge().getExecSessionView(sessionId, offset)
        if (disposed) return
        const { transcript = '', ...metadata } = result
        if (!result.ok) {
          setView(metadata)
          return
        }

        const initial = offset === undefined
        const contiguous = offset !== undefined && result.offset === offset + transcript.length
        if (!initial && !contiguous) {
          lastScreen = ''
          term.reset()
        }
        if (!contiguous) term.options.convertEol = !result.tty
        offset = result.offset ?? transcript.length
        if (transcript) {
          // xterm follows live output unless the user has scrolled into history.
          await new Promise<void>((resolve) => term.write(transcript, resolve))
          if (disposed) return
          setHasOutput(true)
          syncScroll()
        }
        if (!result.running && lastScreen && !renderedText(term).trim()) {
          term.write('\x1b[H' + lastScreen.replace(/\n/g, '\r\n'))
        }
        if (initial || !result.running) setView(metadata)
        if (result.running) {
          delay = transcript ? 120 : Math.min(delay * 2, 1000)
          timer = window.setTimeout(read, delay)
        }
      } catch (error) {
        if (!disposed) {
          setView({ ok: false, error: error instanceof Error ? error.message : translate("读取终端会话失败") })
        }
      }
    }
    queueMicrotask(() => {
      if (!disposed) void read()
    })
    return () => {
      disposed = true
      window.clearTimeout(timer)
      scroll.dispose()
      resize.dispose()
      exitScreen.dispose()
      eraseScreen.dispose()
      stopObserving()
      terminal.current = null
      term.dispose()
    }
  }, [sessionId])

  const copy = async () => {
    if (!terminal.current) return
    try {
      const term = terminal.current
      await navigator.clipboard.writeText(
        term.hasSelection() ? term.getSelection() : renderedText(term)
      )
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  const failed = view?.exitCode != null && view.exitCode !== 0
  const status = view?.running ? translate("运行中") : failed ? translate("退出码 {0}", { 0: view.exitCode }) : translate("已结束")
  const copyLabel =
    copyState === 'failed' ? translate("复制失败") : copyState === 'copied' ? translate("已复制") : translate("复制选区或终端内容")
  const message = !view
    ? translate("正在读取终端会话…")
    : !view.ok
      ? view.error || translate("终端会话不可用")
      : !hasOutput
        ? view.running
          ? translate("等待输出…")
          : translate("暂无输出")
        : null
  const copyButton = (
    <button
      type="button"
      className={actionClass}
      title={copyLabel}
      aria-label={copyLabel}
      disabled={!hasOutput}
      onMouseDown={(event) => event.preventDefault()}
      onClick={copy}
    >
      {copyState === 'copied' ? (
        <CheckIcon size={13} className="text-[var(--status-ok-ink)]" />
      ) : (
        <CopyIcon size={13} />
      )}
    </button>
  )

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--term-bg)] text-[var(--term-ink)]">
      {variant === 'embedded' ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--term-border)] bg-[var(--term-header-bg)] px-3 py-2 text-[12px]">
          <TerminalPromptIcon
            size={13}
            className="shrink-0 text-[var(--term-muted)]"
          />
          <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-[var(--term-muted)]">{translate("终端输出")}</span>
          <span className="inline-flex shrink-0 items-center gap-1 border-l border-[var(--term-border)] pl-2 text-[11px] text-[var(--term-muted)]">
            <LockKeyhole size={11} />{translate("只读")}</span>
          {copyButton}
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--term-border)] bg-[var(--term-header-bg)] px-3 py-2 text-[12px]">
          <TerminalPromptIcon
            size={14}
            className="shrink-0 text-[var(--term-muted)]"
          />
          <span
            className="max-w-[35%] truncate font-medium"
            title={formatHostAlias(view?.hostAlias)}
          >
            {formatHostAlias(view?.hostAlias, 'Shell')}
          </span>
          <span
            className="min-w-0 flex-1 truncate font-mono text-[var(--term-muted)]"
            title={view?.command}
          >
            {view?.command}
          </span>
          {view?.ok && (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--term-muted)]"
              title={sessionId}
            >
              {view.running ? (
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok-dot)]" />
              ) : (
                <span
                  className={`h-1.5 w-1.5 rounded-full ${failed ? 'bg-[var(--status-err-dot)]' : 'bg-[var(--term-muted)]'}`}
                />
              )}
              {status}
            </span>
          )}
          <span className="inline-flex shrink-0 items-center gap-1 border-l border-[var(--term-border)] pl-2 text-[11px] text-[var(--term-muted)]">
            <LockKeyhole size={11} />{translate("只读")}</span>
          {copyButton}
          {onClose && (
            <button
              type="button"
              className={actionClass}
              onClick={onClose}
              aria-label={translate("关闭终端查看")}
              title={translate("关闭")}
            >
              <CloseIcon size={13} />
            </button>
          )}
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden px-3 py-3">
        <div ref={host} aria-label={translate("只读 Shell 终端")} className="h-full w-full" />
        {message && (
          <div
            role="status"
            className={`absolute inset-x-3 bottom-3 flex items-center justify-center gap-2 text-[12px] ${hasOutput ? 'bg-[var(--term-bg)] py-2' : 'top-3'} ${view && !view.ok ? 'text-[var(--status-err-ink)]' : 'text-[var(--term-muted)]'}`}
          >
            {!view && <ActivityRingIcon size={11} />}
            {message}
          </div>
        )}
        {scrolledUp && (
          <button
            type="button"
            aria-label={translate("回到底部")}
            title={translate("回到底部")}
            className="absolute bottom-4 left-1/2 flex h-7 w-7 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--term-border)] bg-[var(--bg-elevated)] shadow-sm hover:bg-[var(--bg-hover)]"
            onClick={() => terminal.current?.scrollToBottom()}
          >
            <ArrowDown size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
