import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReadLocalFileResult, WriteLocalFileResult } from '@shared/ipc'
import { getPathDisplayName } from '@shared/local-path'
import { useDismissable } from '../hooks/useDismissable'
import { ConfirmDialog } from './ConfirmDialog'
import {
  AlertCircleIcon,
  FileImageIcon,
  FilePdfIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon,
  HostNodeIcon,
  RefreshIcon,
  SaveIcon
} from './Icons'

export interface RemoteFileTargetMeta {
  hostId: string
  hostAlias: string
  endpoint: string
}

export interface FileEditorTarget {
  path: string
  baseDir?: string
  initial: ReadLocalFileResult
  remote?: RemoteFileTargetMeta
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

function formatFileSize(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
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
  const isRemote = Boolean(target.remote)
  const isText = target.initial.kind === 'text'
  const isImage = target.initial.kind === 'image'
  const isPdf = target.initial.kind === 'pdf'
  const isMedia = isImage || isPdf

  const [content, setContent] = useState(initialText)
  const [savedContent, setSavedContent] = useState(initialText)
  const [saving, setSaving] = useState(false)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)
  const [mediaUrl, setMediaUrl] = useState<string | null>(null)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [imageLoaded, setImageLoaded] = useState(false)
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [pdfLoaded, setPdfLoaded] = useState(false)

  const panelRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLPreElement>(null)

  const displayPath = target.initial.path ?? target.path
  const fileName = getPathDisplayName(displayPath)
  const editable = isText && !isRemote
  const dirty = editable && content !== savedContent
  const usingMediaPreview = isMedia && !mediaError && mediaUrl !== null
  const fileSizeLabel = formatFileSize(target.initial.size)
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

  useEffect(() => {
    if (!isMedia) return
    setMediaUrl(null)
    setMediaError(null)
    setImageLoaded(false)
    setImageSize(null)
    setPdfLoaded(false)

    const data = target.initial.data
    if (!data) {
      setMediaError('没有可用的预览数据，请重新打开文件或使用外部应用查看。')
      return
    }

    const mimeType =
      target.initial.mimeType ?? (isPdf ? 'application/pdf' : 'application/octet-stream')
    let objectUrl = ''
    try {
      const blob = new Blob([data], { type: mimeType })
      objectUrl = URL.createObjectURL(blob)
      setMediaUrl(objectUrl)
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : '创建预览数据失败')
    }

    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [isMedia, isPdf, target.initial.data, target.initial.mimeType])

  const syncGutterScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop
    }
  }

  const HeaderIcon = isPdf ? FilePdfIcon : isImage ? FileImageIcon : FileTextIcon

  const unavailableTitle =
    isMedia && mediaError
      ? isImage
        ? '图片预览失败'
        : 'PDF 预览失败'
      : target.initial.kind === 'binary'
        ? isRemote
          ? '暂不支持预览该远程文件格式'
          : '暂不支持该文件格式'
        : target.initial.kind === 'too-large'
          ? isRemote
            ? '远程文件超过内置预览大小上限'
            : '文件超过内置预览大小上限'
          : target.initial.kind === 'directory'
            ? isRemote
              ? '目标是远程目录'
              : '目标是目录'
            : '无法打开文件'

  const unavailableDescription =
    isMedia && mediaError
      ? isRemote
        ? `${mediaError}，请检查该远程文件或改用其他方式查看。`
        : `${mediaError} 可以使用系统默认应用打开。`
      : target.initial.kind === 'binary'
        ? isRemote
          ? '该远程文件不是受支持的图片、PDF 或 UTF-8 / UTF-16 纯文本格式。'
          : '该文件不是受支持的图片、PDF 或 UTF-8 / UTF-16 纯文本格式。可以使用系统默认应用打开。'
        : target.initial.kind === 'too-large'
          ? target.initial.error ??
            (isRemote
              ? '远程文件超过内置预览大小上限。'
              : '文件过大，请使用系统默认应用打开。')
          : target.initial.kind === 'directory'
            ? isRemote
              ? '当前文件查看器仅支持打开远程文件，不支持浏览远程目录。'
              : '目录不会载入文件查看器，请在系统文件管理器中查看。'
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
          aria-label={`${isRemote ? '远程' : '本地'}文件查看器：${fileName}`}
          className="@container flex h-[min(86vh,820px)] w-full max-w-[1080px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  isRemote
                    ? 'bg-[var(--remote-link-bg)] text-[var(--remote-link-ink)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                }`}
              >
                <HeaderIcon size={18} />
              </span>
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <h2 className="truncate text-[15px] font-semibold text-[var(--ink-primary)]">
                    {fileName}
                  </h2>
                  {isRemote && target.remote ? (
                    <span
                      title={`${target.remote.hostAlias} · ${target.remote.endpoint}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--remote-link-border)] bg-[var(--remote-link-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--remote-link-ink)]"
                    >
                      <HostNodeIcon size={10} />
                      <span>SFTP · {target.remote.hostAlias}</span>
                    </span>
                  ) : editable ? (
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
                  ) : null}
                </div>
                <p
                  className="mt-0.5 truncate font-mono text-[12px] text-[var(--ink-secondary)]"
                  title={
                    isRemote && target.remote
                      ? `${target.remote.hostAlias} (${target.remote.endpoint}) ${displayPath}`
                      : displayPath
                  }
                >
                  {isRemote && target.remote && (
                    <>
                      <span className="text-[var(--remote-link-ink)]">
                        {target.remote.hostAlias}
                      </span>
                      <span> · </span>
                    </>
                  )}
                  {displayPath}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {!isRemote && (
                <>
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
                </>
              )}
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
                aria-label="关闭文件查看器"
                title="关闭"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </div>

          {isText ? (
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
                readOnly={!editable}
                onChange={editable ? (event) => setContent(event.target.value) : undefined}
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
          ) : usingMediaPreview && isPdf ? (
            <div className="relative min-h-0 flex-1 bg-[var(--bg-subtle)]">
              {!pdfLoaded && (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[var(--bg-subtle)]/80">
                  <span className="inline-flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)]">
                    <RefreshIcon size={13} className="animate-spin" />
                    正在加载 PDF…
                  </span>
                </div>
              )}
              <iframe
                key={mediaUrl ?? 'pdf-preview'}
                src={mediaUrl ?? undefined}
                title={`PDF 预览：${fileName}`}
                onLoad={() => setPdfLoaded(true)}
                className="relative z-0 h-full w-full border-0 bg-white"
              />
            </div>
          ) : usingMediaPreview && isImage ? (
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--bg-subtle)]/60 p-5">
              {!imageLoaded && (
                <span className="pointer-events-none absolute inline-flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)]">
                  <RefreshIcon size={13} className="animate-spin" />
                  正在加载图片…
                </span>
              )}
              <img
                key={mediaUrl ?? 'image-preview'}
                src={mediaUrl ?? undefined}
                alt={fileName}
                draggable={false}
                onLoad={(event) => {
                  setImageLoaded(true)
                  setImageSize({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight
                  })
                }}
                onError={() =>
                  setMediaError('图片无法解码，可能已损坏或并非该扩展名对应的图片格式。')
                }
                className={`max-h-full max-w-full select-none rounded-[2px] object-contain transition-opacity duration-150 ${
                  imageLoaded ? 'opacity-100' : 'opacity-0'
                }`}
                style={{ boxShadow: '0 8px 28px rgba(0, 0, 0, 0.18)' }}
              />
            </div>
          ) : isMedia && !mediaError ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
              <RefreshIcon size={22} className="animate-spin text-[var(--ink-secondary)]" />
              <p className="text-[13.5px] text-[var(--ink-secondary)]">
                {isPdf ? '正在准备 PDF 预览…' : '正在准备图片预览…'}
              </p>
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
              {!isRemote && (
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
              )}
            </div>
          )}

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-panel)] bg-[var(--bg-elevated)] px-4 py-2 text-[12px] text-[var(--ink-secondary)]">
            <span>
              {isRemote
                ? isPdf
                  ? 'SFTP 远程 PDF 预览 · 仅支持查看'
                  : isImage
                    ? 'SFTP 远程图片预览 · 仅支持查看'
                    : 'SFTP 远程文件 · 只读查看'
                : editable
                  ? 'Ctrl/⌘ + S 保存 · 关闭时会提示未保存修改'
                  : isPdf
                    ? 'PDF 预览 · 可使用工具栏缩放、翻页与搜索'
                    : isImage
                      ? '图片预览 · 仅支持查看'
                      : '支持图片、PDF 与纯文本 / 源码文件'}
            </span>
            {isText ? (
              <span className="font-mono tabular-nums">
                {editable ? '' : '只读 · '}
                {lineCount} 行 · UTF-8
                {editable ? ` · ${initialLineEnding === 'crlf' ? 'CRLF' : 'LF'}` : ''}
              </span>
            ) : isImage && imageSize ? (
              <span className="font-mono tabular-nums">
                {imageSize.width} × {imageSize.height}
                {fileSizeLabel ? ` · ${fileSizeLabel}` : ''}
              </span>
            ) : isPdf && fileSizeLabel ? (
              <span className="font-mono tabular-nums">{fileSizeLabel}</span>
            ) : null}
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
