import { useEffect, useRef, useState, type ReactNode } from 'react'

interface CollapseProps {
  open: boolean
  children: ReactNode
  /** Allow popovers/menus inside expanded content to escape overflow clipping once open finishes animating. */
  allowOverflowWhenOpen?: boolean
  /** Unmount hidden content after the collapse animation finishes. */
  unmountWhenClosed?: boolean
  /** Only animate the grid row track, avoiding opacity/transform layers on large subtrees. */
  lightweight?: boolean
  className?: string
  durationMs?: number
  collapseDown?: boolean
}

export function Collapse({
  open,
  children,
  allowOverflowWhenOpen = false,
  unmountWhenClosed = false,
  lightweight = false,
  className = '',
  collapseDown = false,
  durationMs = 300
}: CollapseProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [settledOpen, setSettledOpen] = useState(open)
  const [rendered, setRendered] = useState(unmountWhenClosed ? open : true)

  if (unmountWhenClosed && open && !rendered) {
    setRendered(true)
  }

  useEffect(() => {
    if (!open) {
      setSettledOpen(false)
    }
  }, [open])

  useEffect(() => {
    const el = containerRef.current
    if (el) {
      el.inert = !open
    }
  }, [open])

  const innerOverflow = allowOverflowWhenOpen && open && settledOpen
    ? 'overflow-visible'
    : 'overflow-hidden'
  const motionStyle = { transitionDuration: `${durationMs}ms` }

  return (
    <div
      ref={containerRef}
      aria-hidden={!open}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'grid-template-rows') {
          if (open) {
            setSettledOpen(true)
          } else if (unmountWhenClosed) {
            setRendered(false)
          }
        }
      }}
      style={motionStyle}
      className={`grid w-full min-w-0 grid-cols-[minmax(0,1fr)] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        lightweight
          ? 'transition-[grid-template-rows]'
          : 'transition-[grid-template-rows,opacity]'
      } ${
        open
          ? lightweight
            ? 'grid-rows-[1fr]'
            : 'grid-rows-[1fr] opacity-100'
          : lightweight
            ? 'pointer-events-none grid-rows-[0fr]'
            : 'pointer-events-none grid-rows-[0fr] opacity-0'
      } ${className}`}
    >
      <div
        style={motionStyle}
        className={`min-h-0 min-w-0 ${innerOverflow} ${
          lightweight
            ? innerOverflow === 'overflow-visible'
              ? ''
              : '[contain:layout_style]'
            : `origin-top transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                open ? 'translate-y-0' : collapseDown ? 'translate-y-3' : '-translate-y-1'
              }`
        }`}
      >
        {!unmountWhenClosed || rendered ? children : null}
      </div>
    </div>
  )
}
