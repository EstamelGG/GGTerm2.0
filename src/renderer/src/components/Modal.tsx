import { translate } from '@shared/i18n'
import {
  useId,
  useRef,
  type CSSProperties,
  type FormEventHandler,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './Button'
import { CloseIcon } from './Icons'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'

interface ModalProps {
  open: boolean
  onClose?: () => void
  children: ReactNode
  title?: string
  titleAside?: ReactNode
  closeLabel?: string
  footer?: ReactNode
  sectioned?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  /** Extra classes for the dialog panel, typically size and flex layout. */
  className?: string
  /** Extra classes for the fixed backdrop, e.g. darker tone or blur. */
  overlayClassName?: string
  style?: CSSProperties
  /** Render children directly on the animated backdrop (used by the image lightbox). */
  bare?: boolean
  as?: 'div' | 'form'
  onSubmit?: FormEventHandler<HTMLFormElement>
  noValidate?: boolean
  panelRef?: RefObject<HTMLElement | null>
  panelProps?: Omit<HTMLAttributes<HTMLElement>, 'className' | 'style' | 'role'>
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  ariaBusy?: boolean
  closeOnBackdropClick?: boolean
  closeOnEscape?: boolean
  dismissible?: boolean
  restoreFocus?: boolean
}

const BASE_OVERLAY_CLASS =
  'lightweight-dialog-overlay app-no-drag fixed inset-0 flex items-center justify-center p-4'
const BASE_PANEL_CLASS =
  'lightweight-dialog-panel w-full rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]'

export function Modal({
  open,
  onClose,
  children,
  title,
  titleAside,
  closeLabel,
  footer,
  sectioned = false,
  initialFocusRef,
  className = '',
  overlayClassName = '',
  style,
  bare = false,
  as = 'div',
  onSubmit,
  noValidate,
  panelRef,
  panelProps,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  ariaBusy,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  dismissible = true,
  restoreFocus = true
}: ModalProps) {
  const titleId = useId()
  const fallbackRef = useRef<HTMLElement | null>(null)
  const activePanelRef = panelRef ?? fallbackRef
  const overlayZIndex = useOverlayZIndex(open)
  const canDismiss = open && dismissible && Boolean(onClose)

  const isTopLayer = useDismissable({
    open,
    dialogRef: activePanelRef,
    initialFocusRef,
    zIndex: overlayZIndex,
    onDismiss: onClose ?? (() => {}),
    ignoreRefs: [activePanelRef],
    closeOnOutsideClick: false,
    closeOnEscape: canDismiss && closeOnEscape,
    restoreFocus
  })

  if (!open || overlayZIndex === null) return null

  const overlayClass = `${BASE_OVERLAY_CLASS} ${
    bare ? '' : 'bg-black/30'
  } ${overlayClassName}`.trim()
  const handleOverlayMouseDown = (
    event: ReactMouseEvent<HTMLDivElement>
  ) => {
    if (canDismiss && closeOnBackdropClick && isTopLayer() && event.target === event.currentTarget) {
      onClose?.()
    }
  }

  if (bare) {
    return createPortal(
      <div
        ref={activePanelRef as RefObject<HTMLDivElement>}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-busy={ariaBusy}
        className={`${overlayClass} lightweight-dialog-panel ${className}`.trim()}
        style={{ ...style, zIndex: overlayZIndex }}
        onMouseDown={handleOverlayMouseDown}
      >
        {children}
      </div>,
      document.body
    )
  }

  const panelClass = `${BASE_PANEL_CLASS} ${className}`.trim()
  const panelStyle: CSSProperties = {
    boxShadow: 'var(--shadow-popover)',
    ...style
  }
  const ariaProps = {
    role: 'dialog',
    tabIndex: panelProps?.tabIndex ?? -1,
    'aria-modal': true,
    'aria-label': ariaLabel,
    'aria-labelledby': title !== undefined ? titleId : ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    'aria-busy': ariaBusy
  }

  const content = (
    <>
      {title !== undefined && (
        <div
          className={sectioned
            ? 'flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-panel)] px-4 py-2.5'
            : 'flex items-start justify-between gap-3'}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2">
            <h2 id={titleId} className="ui-dialog-title min-w-0 text-[var(--ink-primary)] [overflow-wrap:anywhere]">
              {title}
            </h2>
            {titleAside}
          </div>
          {onClose && (
            <IconButton
              onClick={onClose}
              disabled={!dismissible}
              aria-label={closeLabel ?? translate("关闭")}
            >
              <CloseIcon size={14} />
            </IconButton>
          )}
        </div>
      )}
      {children}
      {footer && (
        <div
          className={sectioned
            ? 'flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-[var(--border-panel)] bg-[var(--bg-sidebar)]/40 px-4 py-2.5'
            : 'mt-5 flex flex-wrap items-center justify-end gap-2'}
        >
          {footer}
        </div>
      )}
    </>
  )

  return createPortal(
    <div
      className={overlayClass}
      style={{ zIndex: overlayZIndex }}
      onMouseDown={handleOverlayMouseDown}
    >
      {as === 'form' ? (
        <form
          {...panelProps}
          {...ariaProps}
          ref={activePanelRef as RefObject<HTMLFormElement>}
          className={panelClass}
          style={panelStyle}
          onSubmit={onSubmit}
          noValidate={noValidate}
        >
          {content}
        </form>
      ) : (
        <div
          {...panelProps}
          {...ariaProps}
          ref={activePanelRef as RefObject<HTMLDivElement>}
          className={panelClass}
          style={panelStyle}
        >
          {content}
        </div>
      )}
    </div>,
    document.body
  )
}
