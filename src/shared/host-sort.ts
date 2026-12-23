import type { HostRecord } from './types'

const hostAliasCollator = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base'
})

export function compareHostAliases(
  left: Pick<HostRecord, 'alias' | 'id'>,
  right: Pick<HostRecord, 'alias' | 'id'>
): number {
  return (
    hostAliasCollator.compare(left.alias.trim(), right.alias.trim()) ||
    left.id.localeCompare(right.id)
  )
}
