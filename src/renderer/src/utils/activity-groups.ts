import { translate } from '@shared/i18n'
import type { ChatMessage, ProjectRecord, ThreadRecord } from '@shared/types'

function byLastMessage(times: ReadonlyMap<string, number>) {
  type Item = Pick<ThreadRecord, 'id' | 'createdAt'>
  return (a: Item, b: Item) =>
    (times.get(b.id) ?? 0) - (times.get(a.id) ?? 0) ||
    b.createdAt - a.createdAt ||
    a.id.localeCompare(b.id)
}

export function orderByConversation(
  projects: ProjectRecord[],
  threads: ThreadRecord[],
  messagesByThread: Record<string, ChatMessage[]>
) {
  const threadTimes = new Map<string, number>()
  const projectTimes = new Map<string, number>()

  // Histories are chronological. Ignore empty streaming placeholders and metadata edits.
  for (const thread of threads) {
    const last = messagesByThread[thread.id]?.findLast((message) => message.parts.length > 0)
    if (!last) continue
    threadTimes.set(thread.id, last.createdAt)
    // Include every child, even when pinning or filtering hides it from its project.
    if (thread.projectId) {
      const previous = projectTimes.get(thread.projectId) ?? 0
      projectTimes.set(thread.projectId, Math.max(previous, last.createdAt))
    }
  }

  return {
    orderedProjects: projects.toSorted(byLastMessage(projectTimes)),
    orderedThreads: threads.toSorted(byLastMessage(threadTimes)),
    threadTimes
  }
}

export interface ActivityThreadGroup {
  key: string
  label: string
  threads: ThreadRecord[]
}

function getWeekdayLabels(): readonly string[] {
  return [translate("星期日"), translate("星期一"), translate("星期二"), translate("星期三"), translate("星期四"), translate("星期五"), translate("星期六")]
}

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

  if (dayDiff === 0) return translate("今天")
  if (dayDiff === 1) return translate("昨天")
  if (dayDiff > 1 && dayDiff < 7) return getWeekdayLabels()[date.getDay()]!
  if (date.getFullYear() === today.getFullYear()) {
    return translate("{0}月{1}日", { 0: date.getMonth() + 1, 1: date.getDate() })
  }
  return translate("{0}年{1}月{2}日", { 0: date.getFullYear(), 1: date.getMonth() + 1, 2: date.getDate() })
}

export function groupThreadsByActivityDate(
  orderedThreads: ThreadRecord[],
  threadTimes: ReadonlyMap<string, number>,
  now = Date.now()
): ActivityThreadGroup[] {
  const groups = new Map<string, ActivityThreadGroup>()

  for (const thread of orderedThreads) {
    const time = threadTimes.get(thread.id)
    const key = time === undefined ? 'empty' : toDayKey(new Date(time))
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        label: time === undefined ? translate("暂无消息") : formatActivityDateLabel(time, now),
        threads: []
      }
      groups.set(key, group)
    }
    group.threads.push(thread)
  }

  return Array.from(groups.values())
}
