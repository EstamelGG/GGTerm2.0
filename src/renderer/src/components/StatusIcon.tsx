import { CheckCircle2, XCircle, type LucideProps } from 'lucide-react'

export type StatusIconStatus = 'success' | 'error'

interface StatusIconProps extends Omit<LucideProps, 'size'> {
  status: StatusIconStatus
  size?: number
  muted?: boolean
}

export function StatusIcon({
  status,
  size = 14,
  muted = false,
  strokeWidth = 1.9,
  className = '',
  ...props
}: StatusIconProps) {
  const Icon = status === 'success' ? CheckCircle2 : XCircle
  const tone = muted
    ? 'text-[var(--ink-secondary)]'
    : status === 'success'
      ? 'text-[var(--status-ok-dot)]'
      : 'text-[var(--status-err-dot)]'
  return (
    <Icon
      size={size}
      strokeWidth={strokeWidth}
      className={`shrink-0 ${tone} ${className}`}
      {...props}
    />
  )
}
