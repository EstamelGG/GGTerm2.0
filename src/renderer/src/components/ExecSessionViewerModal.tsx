import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { ReadOnlyTerminal } from './ReadOnlyTerminal'

interface ExecSessionViewerModalProps {
  sessionId: string | null
  onClose: () => void
}

export function ExecSessionViewerModal({
  sessionId,
  onClose
}: ExecSessionViewerModalProps) {
  useEffect(() => {
    if (!sessionId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, sessionId])

  if (!sessionId) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[125] flex items-center justify-center bg-black/30 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Shell 会话终端"
        className="flex h-[min(70vh,600px)] w-full max-w-[920px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--term-bg)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <ReadOnlyTerminal sessionId={sessionId} onClose={onClose} />
      </div>
    </div>,
    document.body
  )
}
