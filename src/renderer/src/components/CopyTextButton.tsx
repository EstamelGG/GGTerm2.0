import { useEffect, useRef, useState } from 'react'
import { translate } from '@shared/i18n'
import { Button, IconButton } from './Button'
import { CheckIcon, CopyIcon } from './Icons'

export function useCopyFeedback() {
  const attempt = useRef(0)
  const [result, setResult] = useState<{ id: string; ok: boolean } | null>(null)
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => setResult(null), 1500)
    return () => window.clearTimeout(timer)
  }, [result])

  const copy = async (id: string, text: string) => {
    const request = ++attempt.current
    try {
      await navigator.clipboard.writeText(text)
      if (request === attempt.current) setResult({ id, ok: true })
    } catch {
      if (request === attempt.current) setResult({ id, ok: false })
    }
  }

  return {
    copy,
    copiedId: result?.ok ? result.id : null,
    failed: result?.ok === false
  }
}

export function CopyTextButton({ getText, label, copiedLabel, iconOnly = false }: {
  getText: () => string
  label: string
  copiedLabel: string
  iconOnly?: boolean
}) {
  const { copy, copiedId, failed } = useCopyFeedback()
  const title = failed ? translate("复制失败") : copiedId ? copiedLabel : label
  const Icon = copiedId ? CheckIcon : CopyIcon
  const props = {
    'aria-label': title,
    title,
    onClick: () => void copy('content', getText())
  }

  if (iconOnly) {
    return (
      <div className="absolute right-2 top-2 z-10 flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-sm">
        {failed && <span role="alert" className="ui-feedback pl-2 text-[var(--status-err-ink)]">{title}</span>}
        <IconButton {...props}><Icon size={13} /></IconButton>
      </div>
    )
  }
  return (
    <Button {...props} compact variant="ghost">
      <Icon size={13} />
      <span role="status">{failed || copiedId ? title : translate("复制")}</span>
    </Button>
  )
}
