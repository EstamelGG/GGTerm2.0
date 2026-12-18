import { useEffect, useRef, useState, type ReactNode } from 'react'

interface CollapseProps {
  open: boolean
  children: ReactNode
  /** Allow popovers/menus inside expanded content to escape overflow clipping once open finishes animating. */
  allowOverflowWhenOpen?: boolean
  className?: string
}

export function Collapse({
  open,
  children,
  allowOverflowWhenOpen = false,
  className = ''
}: CollapseProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [settledOpen, setSettledOpen] = useState(open)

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

  return (
    <div
      ref={containerRef}
      aria-hidden={!open}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'grid-template-rows' && open) {
          setSettledOpen(true)
        }
      }}
      className={`grid w-full min-w-0 grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0'
      } ${className}`}
    >
      <div
        className={`min-h-0 min-w-0 origin-top transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open ? 'translate-y-0' : '-translate-y-1'
        } ${innerOverflow}`}
      >
        {children}
      </div>
    </div>
  )
}
