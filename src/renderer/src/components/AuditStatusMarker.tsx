import { translate } from '@shared/i18n'
import { CircleAlert, CircleDot, CircleEllipsis } from 'lucide-react'
import type { AuditLogEntry } from '@shared/types'
import { ActivityRingIcon } from './Icons'
import { StatusIcon } from './StatusIcon'

export type AuditStatusKind =
  | 'background'
  | 'pending'
  | 'running'
  | 'success'
  | 'readonly'
  | 'exited'
  | 'cancelled'
  | 'error'
  | 'interrupted'

export interface AuditStatusMeta {
  kind: AuditStatusKind
  label: string
  color: string
}

export function getAuditStatusMeta(entry: AuditLogEntry): AuditStatusMeta {
  if (entry.status === 'pending') {
    return { kind: 'pending', label: translate("待确认"), color: 'var(--status-warn-text)' }
  }
  if (entry.status === 'running') {
    return entry.sessionId
      ? { kind: 'background', label: translate("已转后台"), color: 'var(--accent-link)' }
      : { kind: 'running', label: translate("执行中"), color: 'var(--accent-link)' }
  }
  if (entry.status === 'rejected') {
    return { kind: 'error', label: translate("已拒绝"), color: 'var(--status-err-ink)' }
  }
  if (entry.status === 'cancelled') {
    return { kind: 'cancelled', label: translate("已停止"), color: 'var(--ink-secondary)' }
  }
  if (entry.status === 'failed') {
    return { kind: 'error', label: translate("失败"), color: 'var(--status-err-ink)' }
  }
  if (entry.status === 'completed') {
    if (typeof entry.exitCode === 'number' && entry.exitCode !== 0) {
      return {
        kind: 'exited',
        label: translate("已结束 · exit {0}", { 0: entry.exitCode }),
        color: 'var(--status-warn-text)'
      }
    }
    return entry.category === 'mutation'
      ? { kind: 'success', label: translate("已完成"), color: 'var(--status-ok-ink)' }
      : { kind: 'readonly', label: translate("只读"), color: 'var(--ink-secondary)' }
  }
  return { kind: 'interrupted', label: translate("已中断"), color: 'var(--ink-secondary)' }
}

export function AuditStatusIcon({
  entry,
  size = 16,
  className = ''
}: {
  entry: AuditLogEntry
  size?: number
  className?: string
}) {
  const { kind } = getAuditStatusMeta(entry)
  if (kind === 'success') {
    return (
      <StatusIcon
        status="success"
        size={size}
        className={className}
      />
    )
  }
  if (kind === 'exited') {
    return (
      <CircleAlert
        size={size}
        strokeWidth={1.9}
        className={`shrink-0 text-[var(--status-warn-dot)] ${className}`}
      />
    )
  }
  if (kind === 'error') {
    return (
      <StatusIcon
        status="error"
        size={size}
        className={className}
      />
    )
  }
  if (kind === 'pending') {
    return (
      <CircleDot
        size={size}
        strokeWidth={1.9}
        className={`shrink-0 text-[var(--status-warn-dot)] ${className}`}
      />
    )
  }
  if (kind === 'running') {
    return <ActivityRingIcon size={size - 4} className={`shrink-0 text-[var(--accent-link)] ${className}`} />
  }
  if (kind === 'background') {
    return (
      <CircleEllipsis
        size={size}
        strokeWidth={1.9}
        className={`shrink-0 text-[var(--accent-link)] ${className}`}
      />
    )
  }
  if (kind === 'readonly') {
    return (
      <StatusIcon
        status="success"
        muted
        size={size}
        strokeWidth={1.75}
        className={className}
      />
    )
  }
  if (kind === 'cancelled') {
    return (
      <CircleAlert
        size={size}
        strokeWidth={1.9}
        className={`shrink-0 text-[var(--ink-secondary)] ${className}`}
      />
    )
  }
  return (
    <CircleAlert
      size={size}
      strokeWidth={1.9}
      className={`shrink-0 text-[var(--ink-secondary)] ${className}`}
    />
  )
}
