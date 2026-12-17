import type { ThreadRecord } from '@shared/types'

export interface ActivityThreadGroup {
  key: string
  label: string
  threads: ThreadRecord[]
}

const WEEKDAY_LABELS = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六'
] as const

const DAY_MS = 86_400_000

function toLocalDayIndex(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS)
}

function toDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
}

export function formatActivityDateLabel(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  const today = new Date(now)
  const dayDiff = toLocalDayIndex(today) - toLocalDayIndex(date)

  if (dayDiff === 0) return '今天'
  if (dayDiff === 1) return '昨天'
  if (dayDiff > 1 && dayDiff < 7) return WEEKDAY_LABELS[date.getDay()]!
  if (date.getFullYear() === today.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

export function groupThreadsByActivityDate(
  threads: ThreadRecord[],
  now = Date.now()
): ActivityThreadGroup[] {
  const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt)
  const groups = new Map<string, ActivityThreadGroup>()

  for (const thread of sorted) {
    const date = new Date(thread.updatedAt)
    const key = toDayKey(date)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        label: formatActivityDateLabel(thread.updatedAt, now),
        threads: []
      }
      groups.set(key, group)
    }
    group.threads.push(thread)
  }

  return Array.from(groups.values())
}
