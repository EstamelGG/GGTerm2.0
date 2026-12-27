import { translate } from '@shared/i18n'
import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { isReducedMotion } from '../utils/motion'
import { IconButton } from './Button'
import { CloseIcon, ExpandIcon } from './Icons'

interface FigureCardProps {
  label: string
  title: string
  caption?: string
  icon: ComponentType<{ size: number }>
  category?: string
  summary: string
  expandLabel: string
  fullscreenLabel: string
  closeLabel: string
  onExpand?: () => void
  actions?: ReactNode
  children: ReactNode
  fullscreenContent: ReactNode
}

const badge = 'ui-metadata max-w-full truncate rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[var(--ink-secondary)]'

export function FigureCard({
  label,
  title,
  caption,
  icon: Icon,
  category,
  summary,
  expandLabel,
  fullscreenLabel,
  closeLabel,
  onExpand,
  actions,
  children,
  fullscreenContent
}: FigureCardProps) {
  const [mode, setMode] = useState<'inline' | 'fullscreen' | 'closing'>('inline')
  const open = mode !== 'inline'
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const captionId = useId()
  const host = open ? document.querySelector<HTMLElement>('[data-chat-fullscreen-host]') : null
  const overlayZIndex = useOverlayZIndex(open && !host)
  // A chat-local layer stays below global overlays such as confirmation dialogs.
  const zIndex = host ? 100 : overlayZIndex
  const close = () => setMode('closing')

  useDismissable({
    open: open && zIndex !== null,
    onDismiss: close,
    closeOnOutsideClick: false,
    dialogRef,
    initialFocusRef: closeRef,
    restoreFocus: true,
    zIndex
  })

  useEffect(() => {
    if (mode !== 'closing') return
    const timer = window.setTimeout(() => setMode('inline'), isReducedMotion() ? 0 : 180)
    return () => window.clearTimeout(timer)
  }, [mode])

  const heading = (fullscreen: boolean) => (
    <>
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)] ${fullscreen ? 'h-8 w-8' : 'mt-0.5 h-7 w-7'}`}
      >
        <Icon size={fullscreen ? 16 : 15} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {fullscreen ? (
            <h2 id={titleId} aria-label={fullscreenLabel} title={title} className="ui-dialog-title truncate text-[var(--ink-primary)]">
              {title}
            </h2>
          ) : (
            <h3 title={title} className="ui-card-title truncate text-[var(--ink-primary)]">{title}</h3>
          )}
          {category && <span className={badge}>{category}</span>}
          <span className={`${badge} ${fullscreen && category ? 'hidden sm:inline' : ''}`} title={summary}>{summary}</span>
        </div>
        {caption && (
          <p
            id={fullscreen ? captionId : undefined}
            title={caption}
            className={`ui-help-text mt-0.5 text-[var(--ink-secondary)] ${fullscreen ? 'truncate' : '[overflow-wrap:anywhere]'}`}
          >
            {caption}
          </p>
        )}
      </div>
    </>
  )

  return (
    <>
      <section aria-label={label} className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-inline-card)]">
        <header className="flex items-start gap-2.5 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
          {heading(false)}
          <IconButton
            aria-label={expandLabel}
            aria-haspopup="dialog"
            title={translate("全屏查看")}
            onClick={() => {
              onExpand?.()
              setMode('fullscreen')
              closeRef.current?.focus({ preventScroll: true })
            }}
          >
            <ExpandIcon size={13} />
          </IconButton>
        </header>
        {children}
      </section>
      {open && zIndex !== null && createPortal(
        <div
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={caption ? captionId : undefined}
          className={`topology-fullscreen-layer app-no-drag inset-0 isolate flex flex-col bg-[var(--bg-canvas)] ${
            host ? 'absolute' : 'fixed'
          } ${mode === 'closing' ? 'topology-fullscreen-exit' : 'topology-fullscreen-enter'}`}
          style={{ zIndex }}
        >
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3">
            <div className="flex min-w-0 flex-[1_1_14rem] items-center gap-2.5">
              {heading(true)}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {actions}
              <IconButton
                ref={closeRef}
                className="min-h-8 min-w-8"
                onClick={close}
                aria-label={closeLabel}
                title={translate("关闭全屏 (Esc)")}
              >
                <CloseIcon size={15} />
              </IconButton>
            </div>
          </header>
          <div
            tabIndex={0}
            className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] p-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {fullscreenContent}
          </div>
        </div>,
        host ?? document.body
      )}
    </>
  )
}
