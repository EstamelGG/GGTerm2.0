import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReadLocalFileResult, WriteLocalFileResult } from '@shared/ipc'
import { getPathDisplayName } from '@shared/local-path'
import { useDismissable } from '../hooks/useDismissable'
import { ConfirmDialog } from './ConfirmDialog'
import {
  AlertCircleIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon,
  RefreshIcon,
  SaveIcon
} from './Icons'

export interface FileEditorTarget {
  path: string
  baseDir?: string
  initial: ReadLocalFileResult
}

interface FileEditorModalProps {
  target: FileEditorTarget
  onClose: () => void
  onSave: (
    path: string,
    content: string,
    baseDir?: string
  ) => Promise<WriteLocalFileResult>
  onOpenExternal: (path: string) => Promise<void>
  onReveal: (path: string) => Promise<void>
  onNotify: (message: string, tone?: 'success' | 'error' | 'info') => void
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n')
}

export function FileEditorModal({
  target,
  onClose,
  onSave,
  onOpenExternal,
  onReveal,
  onNotify
}: FileEditorModalProps) {
  const initialRawContent = target.initial.kind === 'text' ? (target.initial.content ?? '') : ''
  const initialLineEnding = initialRawContent.includes('\r\n') ? 'crlf' : 'lf'
  const initialText = normalizeLineEndings(initialRawContent)

  const [content, setContent] = useState(initialText)
  const [savedContent, setSavedContent] = useState(initialText)
  const [saving, setSaving] = useState(false)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)

  const panelRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLPreElement>(null)

  const displayPath = target.initial.path ?? target.path
  const fileName = getPathDisplayName(displayPath)
  const editable = target.initial.kind === 'text'
  const dirty = editable && content !== savedContent
  const lineCount = useMemo(() => content.split('\n').length, [content])
  const lineNumbers = useMemo(() => {
    const lines: string[] = []
    for (let line = 1; line <= lineCount; line += 1) {
      lines.push(String(line))
    }
    return lines.join('\n')
  }, [lineCount])
  const gutterWidth = Math.max(2, String(lineCount).length) * 8 + 26

  const requestClose = useCallback(() => {
    if (dirty) {
      setDiscardConfirmOpen(true)
      return
    }
    onClose()
  }, [dirty, onClose])

  useDismissable({
    open: true,
    onDismiss: requestClose,
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const handleSave = useCallback(async () => {
    if (!editable || saving || !dirty) return
    setSaving(true)
    try {
      const normalized = normalizeLineEndings(content)
      const payload =
        initialLineEnding === 'crlf' ? normalized.replace(/\n/g, '\r\n') : normalized
      const result = await onSave(target.path, payload, target.baseDir)
      if (!result.ok) {
        onNotify(result.error ?? '保存文件失败', 'error')
        return
      }
      setSavedContent(content)
      onNotify(`已保存 ${fileName}`, 'success')
    } catch (error) {
      onNotify(error instanceof Error ? error.message : '保存文件失败', 'error')
    } finally {
      setSaving(false)
    }
  }, [content, dirty, editable, fileName, initialLineEnding, onNotify, onSave, saving, target])

  useEffect(() => {
    if (!editable) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [editable, handleSave])

  useEffect(() => {
    if (!editable) return
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [editable])

  const syncGutterScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop
    }
  }

  const unavailableTitle =
    target.initial.kind === 'binary'
      ? '无法以文本方式预览'
      : target.initial.kind === 'too-large'
        ? '文件超过编辑器大小上限'
        : target.initial.kind === 'directory'
          ? '目标是目录'
          : '无法打开文件'

  const unavailableDescription =
    target.initial.kind === 'binary'
      ? '该文件包含二进制内容或非 UTF-8 / UTF-16 编码，内置编辑器无法安全修改。可以使用系统默认应用打开。'
      : target.initial.kind === 'too-large'
        ? target.initial.error ?? '文件过大，请使用系统默认应用打开。'
        : target.initial.kind === 'directory'
          ? '目录不会载入文本编辑器，请在系统文件管理器中查看。'
          : target.initial.error ?? '读取文件失败'

  const modal = createPortal(
    <>
      <div
        className="fixed inset-0 z-[75] flex items-center justify-center bg-black/35 p-3 backdrop-blur-[2px]"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) requestClose()
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={`文件编辑器：${fileName}`}
          className="@container flex h-[min(86vh,820px)] w-full max-w-[1080px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                <FileTextIcon size={18} />
              </span>
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <h2 className="truncate text-[15px] font-semibold text-[var(--ink-primary)]">
                    {fileName}
                  </h2>
                  {editable && (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-medium ${
                        saving
                          ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                          : dirty
                            ? 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      {saving ? '保存中…' : dirty ? '未保存' : '已保存'}
                    </span>
                  )}
                </div>
                <p
                  className="mt-0.5 truncate font-mono text-[12px] text-[var(--ink-secondary)]"
                  title={displayPath}
                >
                  {displayPath}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void onOpenExternal(target.path)}
                title={
                  dirty
                    ? '使用系统默认应用打开磁盘上的已保存版本'
                    : '使用系统默认应用打开'
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <ExternalLinkIcon size={13} />
                <span className="hidden @[720px]:inline">外部打开</span>
              </button>
              <button
                type="button"
                onClick={() => void onReveal(target.path)}
                title="在系统文件管理器中显示"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <FolderOpenIcon size={13} />
                <span className="hidden @[820px]:inline">在文件夹中显示</span>
              </button>
              {editable && (
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!dirty || saving}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-default disabled:opacity-45"
                >
                  {saving ? (
                    <RefreshIcon size={13} className="animate-spin" />
                  ) : (
                    <SaveIcon size={13} />
                  )}
                  <span>保存</span>
                </button>
              )}
              <button
                type="button"
                onClick={requestClose}
                aria-label="关闭文件编辑器"
                title="关闭"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </div>

          {editable ? (
            <div className="flex min-h-0 flex-1 bg-[var(--bg-canvas)]">
              <pre
                ref={gutterRef}
                aria-hidden="true"
                className="no-scrollbar shrink-0 select-none overflow-hidden border-r border-[var(--border-hairline)] bg-[var(--bg-subtle)]/65 px-3 text-right font-mono text-[12.5px] tabular-nums text-[var(--ink-secondary)]"
                style={{
                  width: gutterWidth,
                  lineHeight: '22px',
                  paddingTop: 12,
                  paddingBottom: 12
                }}
              >
                {lineNumbers}
                {'\n'}
              </pre>
              <textarea
                ref={textareaRef}
                value={content}
                onChange={(event) => setContent(event.target.value)}
                onScroll={syncGutterScroll}
                wrap="off"
                spellCheck={false}
                className="min-h-0 min-w-0 flex-1 resize-none overflow-auto whitespace-pre bg-transparent px-3 font-mono text-[13.5px] text-[var(--ink-primary)] outline-none"
                style={{
                  lineHeight: '22px',
                  paddingTop: 12,
                  paddingBottom: 12
                }}
              />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                <AlertCircleIcon size={24} />
              </span>
              <div>
                <p className="text-[15px] font-semibold text-[var(--ink-primary)]">
                  {unavailableTitle}
                </p>
                <p className="mt-1 max-w-[520px] text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {unavailableDescription}
                </p>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onOpenExternal(target.path)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                >
                  <ExternalLinkIcon size={13} />
                  <span>使用外部方式打开</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onReveal(target.path)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <FolderOpenIcon size={13} />
                  <span>在文件夹中显示</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-panel)] bg-[var(--bg-elevated)] px-4 py-2 text-[12px] text-[var(--ink-secondary)]">
            <span>
              {editable ? 'Ctrl/⌘ + S 保存 · 关闭时会提示未保存修改' : '仅支持查看文本与源码文件'}
            </span>
            {editable && (
              <span className="font-mono tabular-nums">
                {lineCount} 行 · UTF-8 · {initialLineEnding === 'crlf' ? 'CRLF' : 'LF'}
              </span>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={discardConfirmOpen}
        title="放弃未保存的更改？"
        description={`${fileName} 还有未保存的修改，关闭后这些修改将丢失。`}
        confirmLabel="放弃并关闭"
        tone="danger"
        onCancel={() => setDiscardConfirmOpen(false)}
        onConfirm={() => {
          setDiscardConfirmOpen(false)
          onClose()
        }}
      />
    </>,
    document.body
  )

  return modal
}
