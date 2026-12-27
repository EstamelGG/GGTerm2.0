import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { translate } from '@shared/i18n'

export function handleSuggestionKey<T>(
  event: KeyboardEvent<HTMLTextAreaElement>,
  matches: T[],
  index: number,
  select: (index: number) => void,
  insert: (item: T) => void,
  dismiss: () => void
) {
  if (event.nativeEvent.isComposing || event.defaultPrevented || !matches.length) return false
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1
    select((index + step + matches.length) % matches.length)
  } else if (event.key === 'Escape') {
    dismiss()
  } else if (event.key === 'Tab' && event.shiftKey) {
    dismiss()
    return false
  } else if (!event.shiftKey && (event.key === 'Tab' || event.key === 'Enter')) {
    const selected = matches[index]
    if (selected) insert(selected)
  } else return false
  event.preventDefault()
  return true
}

interface ComposerSuggestionsProps {
  kind: 'slash' | 'mention'
  active: number
  children: ReactNode
}

export function ComposerSuggestions({ kind, active, children }: ComposerSuggestionsProps) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, kind])
  const slash = kind === 'slash'
  return (
    <div
      onMouseDown={event => event.preventDefault()}
      className="absolute bottom-[calc(100%+8px)] inset-x-0 z-40 overflow-clip rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
      style={{ boxShadow: 'var(--shadow-popover)' }}
    >
      <div className="ui-shortcut flex flex-wrap items-center justify-between gap-x-2 border-b border-[var(--border-hairline)] px-3 py-1.5 text-[var(--ink-secondary)]">
        <span>{slash ? translate("Agent 指令") : translate("@ 引用主机、目录与文件")}</span>
        <span className="font-mono [overflow-wrap:anywhere]">{translate("↑↓ 选择 · Enter / Tab 插入 · Esc 关闭")}</span>
      </div>
      <div
        ref={list}
        role="listbox"
        id={`composer-${kind}-options`}
        aria-label={slash ? translate("斜杠指令") : translate("@ 引用主机、目录或文件")}
        className={`overflow-y-auto p-1 ${slash ? 'max-h-[min(320px,40vh)]' : 'max-h-[min(280px,40vh)]'}`}
      >
        {children}
      </div>
    </div>
  )
}
