import {
  useRef,
  type CSSProperties,
  type FormEventHandler,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'

interface ModalProps {
  open: boolean
  onClose?: () => void
  children: ReactNode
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
  const fallbackRef = useRef<HTMLElement | null>(null)
  const activePanelRef = panelRef ?? fallbackRef
  const overlayZIndex = useOverlayZIndex(open)
  const canDismiss = open && dismissible && Boolean(onClose)

  useDismissable({
    open: canDismiss,
    onDismiss: onClose ?? (() => {}),
    ignoreRefs: [activePanelRef],
    closeOnOutsideClick: false,
    closeOnEscape,
    restoreFocus
  })

  if (!open || overlayZIndex === null) return null

  const overlayClass = `${BASE_OVERLAY_CLASS} ${
    bare ? '' : 'bg-black/30'
  } ${overlayClassName}`.trim()
  const handleOverlayMouseDown = (
    event: ReactMouseEvent<HTMLDivElement>
  ) => {
    if (closeOnBackdropClick && event.target === event.currentTarget) {
      onClose?.()
    }
  }

  if (bare) {
    return createPortal(
      <div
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
    'aria-modal': true,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    'aria-busy': ariaBusy
  }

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
          {children}
        </form>
      ) : (
        <div
          {...panelProps}
          {...ariaProps}
          ref={activePanelRef as RefObject<HTMLDivElement>}
          className={panelClass}
          style={panelStyle}
        >
          {children}
        </div>
      )}
    </div>,
    document.body
  )
}
