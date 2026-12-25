import { translate } from '@shared/i18n'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CheckIcon, ChevronDownIcon } from './Icons'

export interface SelectOption {
  value: string
  label: string
  /** Optional text shown inside the closed trigger button instead of `label`. */
  triggerLabel?: string
  /** Optional secondary muted metadata shown on the right or below. */
  sublabel?: string
  /** Optional leading icon shown inside the closed trigger button. */
  triggerIcon?: ReactNode
  /** Optional tree indentation depth (0 = root). */
  indent?: number
  /** Optional leading icon inside the dropdown list. */
  icon?: ReactNode
  disabled?: boolean
}

export interface SelectProps {
  id?: string
  ariaLabel?: string
  value: string
  options: SelectOption[]
  placeholder?: string
  onChange: (value: string) => void
  size?: 'xs' | 'sm' | 'md'
  variant?: 'canvas' | 'elevated' | 'terminal' | 'dashed'
  mono?: boolean
  disabled?: boolean
  className?: string
  minMenuWidth?: number
  /** Lay out each option's label and sublabel on separate lines. */
  menuLayout?: 'inline' | 'stacked'
  /** Hide the checkmark (useful for action-style pickers like "+ 跳板机"). */
  hideCheck?: boolean
  /** Hide the trailing chevron icon. */
  hideChevron?: boolean
  /** Visual invalid state (light red fill + border). */
  invalid?: boolean
  /** Accessible required state for form comboboxes. */
  ariaRequired?: boolean
  /** Trigger horizontal shake feedback on invalid submit. */
  shake?: boolean
  /** Render the trigger as a rounded pill. */
  pill?: boolean
}

const SIZE_CLASSES: Record<NonNullable<SelectProps['size']>, string> = {
  xs: 'h-6 rounded-md px-2 text-[12.5px] gap-1',
  sm: 'h-8 rounded-lg px-2.5 text-[13px] gap-1.5',
  md: 'h-9 rounded-xl px-3 text-[14px] gap-2'
}

const VARIANT_CLASSES: Record<NonNullable<SelectProps['variant']>, string> = {
  canvas:
    'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)] hover:border-[var(--border-control)]',
  elevated:
    'border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)] hover:border-[var(--border-control)]',
  terminal:
    'border border-[var(--term-border)] bg-[var(--term-input-bg)] text-[var(--term-ink)] hover:border-[var(--border-control)]',
  dashed:
    'border border-dashed border-[var(--border-hairline)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
}

interface MenuPosition {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

export function Select({
  id,
  ariaLabel,
  value,
  options,
  placeholder = translate("请选择"),
  onChange,
  size = 'md',
  variant = 'canvas',
  mono = false,
  disabled = false,
  className = '',
  minMenuWidth,
  menuLayout = 'inline',
  hideCheck = false,
  hideChevron = false,
  invalid = false,
  ariaRequired = false,
  shake = false,
  pill = false
}: SelectProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null)
  const overlayZIndex = useOverlayZIndex(open)

  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  )

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewportW = window.innerWidth
    const viewportH = window.innerHeight
    const pad = 8

    const desiredWidth = Math.max(rect.width, minMenuWidth ?? 0)
    const width = Math.min(desiredWidth, viewportW - pad * 2)
    const left = Math.min(Math.max(pad, rect.left), viewportW - width - pad)

    const spaceBelow = viewportH - rect.bottom - pad - 4
    const spaceAbove = rect.top - pad - 4
    const estimatedHeight = Math.min(
      256,
      options.length * (menuLayout === 'stacked' ? 52 : 32) + 12
    )
    const openAbove = spaceBelow < estimatedHeight && spaceAbove > spaceBelow

    if (openAbove) {
      setMenuPos({
        left,
        width,
        bottom: viewportH - rect.top + 4,
        maxHeight: Math.max(120, Math.min(256, spaceAbove))
      })
    } else {
      setMenuPos({
        left,
        width,
        top: rect.bottom + 4,
        maxHeight: Math.max(120, Math.min(256, spaceBelow))
      })
    }
  }, [minMenuWidth, menuLayout, options.length])

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus) {
      requestAnimationFrame(() => {
        if (!document.hasFocus()) return
        triggerRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  const openMenu = useCallback(() => {
    if (disabled) return
    const currentIdx = options.findIndex((opt) => opt.value === value && !opt.disabled)
    const firstEnabled = options.findIndex((opt) => !opt.disabled)
    setActiveIndex(currentIdx >= 0 ? currentIdx : firstEnabled)
    setOpen(true)
  }, [disabled, options, value])

  useLayoutEffect(() => {
    if (!open) return
    computePosition()
  }, [open, computePosition])

  useDismissable({
    open,
    onDismiss: () => closeMenu(true),
    ignoreRefs: [triggerRef, menuRef],
    closeOnOutsideClick: true
  })

  useEffect(() => {
    if (!open) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return
      if (e.key === 'Tab') {
        closeMenu(false)
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        setActiveIndex((prev) => {
          if (options.length === 0) return -1
          for (let step = 1; step <= options.length; step++) {
            const idx = (prev + step + options.length) % options.length
            if (!options[idx]?.disabled) return idx
          }
          return prev
        })
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        setActiveIndex((prev) => {
          if (options.length === 0) return -1
          for (let step = 1; step <= options.length; step++) {
            const idx = (prev - step + options.length) % options.length
            if (!options[idx]?.disabled) return idx
          }
          return prev
        })
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        const first = options.findIndex((o) => !o.disabled)
        if (first >= 0) setActiveIndex(first)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        for (let i = options.length - 1; i >= 0; i--) {
          if (!options[i]?.disabled) {
            setActiveIndex(i)
            break
          }
        }
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        const chosen = options[activeIndex]
        if (chosen && !chosen.disabled) {
          onChange(chosen.value)
          closeMenu(true)
        }
      }
    }

    const handleScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && menuRef.current?.contains(e.target as Node)) {
        return
      }
      computePosition()
    }

    document.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('resize', handleScrollOrResize)
    window.addEventListener('scroll', handleScrollOrResize, true)

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('resize', handleScrollOrResize)
      window.removeEventListener('scroll', handleScrollOrResize, true)
    }
  }, [open, activeIndex, options, onChange, closeMenu, computePosition])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    const itemEl = menuRef.current?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`)
    itemEl?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || open) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openMenu()
    }
  }

  const displayText = selectedOption
    ? (selectedOption.triggerLabel ?? selectedOption.label)
    : placeholder

  const isPlaceholder = !selectedOption
  const chevronColor =
    variant === 'terminal' ? 'text-[var(--term-muted)]' : 'text-[var(--ink-secondary)]'

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-required={ariaRequired || undefined}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        style={pill ? { borderRadius: 9999 } : undefined}
        className={`inline-flex items-center justify-between whitespace-nowrap text-left transition-colors disabled:opacity-45 ${SIZE_CLASSES[size]} ${VARIANT_CLASSES[variant]} ${mono ? 'font-mono' : ''} ${
          open ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/15' : ''
        } ${invalid ? 'field-invalid' : ''} ${shake ? 'field-shake' : ''} ${className}`}
      >
        {selectedOption?.triggerIcon && (
          <span className="inline-flex shrink-0 items-center justify-center">
            {selectedOption.triggerIcon}
          </span>
        )}
        <span
          className={`min-w-0 flex-1 truncate leading-normal ${
            isPlaceholder && variant !== 'dashed' ? 'text-[var(--ink-secondary)]' : ''
          }`}
        >
          {displayText}
        </span>
        {!hideChevron && (
          <ChevronDownIcon
            size={size === 'xs' ? 10 : 12}
            className={`shrink-0 transition-transform duration-150 ${chevronColor} ${
              open ? 'rotate-180' : ''
            }`}
          />
        )}
      </button>

      {open &&
        menuPos &&
        overlayZIndex !== null &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed overflow-x-hidden overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[var(--ink-primary)]"
            style={{
              zIndex: overlayZIndex,
              left: menuPos.left,
              width: menuPos.width,
              top: menuPos.top,
              bottom: menuPos.bottom,
              maxHeight: menuPos.maxHeight,
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            {options.length === 0 ? (
              <div className="px-2.5 py-2 text-center text-[13px] text-[var(--ink-secondary)]">{translate("暂无选项")}</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = !hideCheck && opt.value === value
                const isActive = idx === activeIndex
                const indentPx = opt.indent ? 8 + opt.indent * 14 : 8
                return (
                  <button
                    key={`${opt.value}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    data-option-index={idx}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIndex(idx)
                    }}
                    onClick={() => {
                      if (opt.disabled) return
                      onChange(opt.value)
                      closeMenu(true)
                    }}
                    style={{ paddingLeft: `${indentPx}px` }}
                    className={`flex w-full min-w-0 justify-between gap-2 rounded-lg py-1.5 pr-2 text-left text-[13.5px] leading-snug transition-colors disabled:opacity-40 ${
                      menuLayout === 'stacked' ? 'items-start' : 'items-center'
                    } ${
                      mono ? 'font-mono text-[13px]' : ''
                    } ${
                      isActive
                        ? 'bg-[var(--bg-hover)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-primary)]'
                    }`}
                  >
                    {menuLayout === 'stacked' ? (
                      <span className="flex min-w-0 flex-1 items-start gap-1.5">
                        {opt.icon && (
                          <span className="mt-0.5 shrink-0 text-[var(--ink-secondary)]">
                            {opt.icon}
                          </span>
                        )}
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span
                            className={`truncate leading-snug ${isSelected ? 'font-medium' : ''}`}
                          >
                            {opt.label}
                          </span>
                          {opt.sublabel && (
                            <span className="whitespace-normal break-words font-mono text-[11.5px] leading-snug text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                              {opt.sublabel}
                            </span>
                          )}
                        </span>
                      </span>
                    ) : (
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                        {opt.icon && (
                          <span className="shrink-0 text-[var(--ink-secondary)]">{opt.icon}</span>
                        )}
                        <span className={`min-w-0 flex-1 truncate ${isSelected ? 'font-medium' : ''}`}>
                          {opt.label}
                        </span>
                        {opt.sublabel && (
                          <span className="min-w-0 max-w-[55%] shrink truncate font-mono text-[12px] text-[var(--ink-secondary)]">
                            {opt.sublabel}
                          </span>
                        )}
                      </span>
                    )}
                    {!hideCheck && (
                      <span
                        className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center ${
                          menuLayout === 'stacked' ? 'mt-0.5' : ''
                        }`}
                      >
                        {isSelected && (
                          <CheckIcon size={13} className="text-[var(--ink-primary)]" />
                        )}
                      </span>
                    )}
                  </button>
                )
              })
            )}
          </div>,
          document.body
        )}
    </>
  )
}
