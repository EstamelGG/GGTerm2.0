import { translate } from '@shared/i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckIcon, CopyIcon } from './Icons'

export function CopyButton({
  value,
  title,
  className = '',
  children
}: {
  value: string
  title: string
  className?: string
  children: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current)
      }
    }
  }, [])

  const handleCopy = () => {
    if (!value.trim()) return
    const clipboard = navigator.clipboard
    if (!clipboard) return
    void clipboard.writeText(value).then(
      () => {
        setCopied(true)
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current)
        }
        resetTimerRef.current = window.setTimeout(() => {
          resetTimerRef.current = null
          setCopied(false)
        }, 1_500)
      },
      () => {}
    )
  }

  return (
    <button
      type="button"
      disabled={!value.trim()}
      onClick={handleCopy}
      title={copied ? translate("已复制") : title}
      className={`group/copy min-w-0 text-left transition-colors disabled:cursor-default ${className}`}
    >
      {children}
      <span
        aria-hidden="true"
        className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center transition-opacity ${
          copied
            ? 'text-[var(--status-ok-ink)] opacity-100'
            : 'text-[var(--ink-secondary)] opacity-0 group-hover/copy:opacity-75 group-focus-visible/copy:opacity-100'
        }`}
      >
        {copied ? <CheckIcon size={10} /> : <CopyIcon size={10} />}
      </span>
    </button>
  )
}
