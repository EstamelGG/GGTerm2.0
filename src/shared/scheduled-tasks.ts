import { getLanguage, translate } from './i18n'
import type { ScheduledTaskSchedule } from './types'

const MINUTE_MS = 60_000

export function getNextScheduledRunAt(
  schedule: ScheduledTaskSchedule,
  from = Date.now()
): number | null {
  if (schedule.kind === 'once') {
    return schedule.at > from ? schedule.at : null
  }

  if (schedule.kind === 'interval') {
    const interval = Math.max(1, Math.round(schedule.everyMinutes)) * MINUTE_MS
    return from + interval
  }

  const match = /^(\d{1,2}):(\d{2})$/.exec(schedule.time)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return null
  const timezone = schedule.timezone || getLocalTimezone()
  const start = getZonedParts(from, timezone)
  for (let dayOffset = 0; dayOffset <= 370; dayOffset += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + dayOffset))
    const isoWeekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay()
    const dayOfMonth = date.getUTCDate()
    const matches =
      schedule.kind === 'daily' ||
      (schedule.kind === 'weekdays' && isoWeekday <= 5) ||
      (schedule.kind === 'weekly' && schedule.weekdays.includes(isoWeekday)) ||
      (schedule.kind === 'monthly' && dayOfMonth === Math.min(31, Math.max(1, schedule.dayOfMonth)))
    if (!matches) continue
    const candidate = fromZonedDate(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      hour,
      minute,
      timezone
    )
    if (candidate > from) return candidate
  }
  return null
}

export function getLocalTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

function getZonedParts(timestamp: number, timezone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric'
  }).formatToParts(new Date(timestamp))
  const values = Object.fromEntries(
    parts.filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)])
  ) as Record<string, number>
  return { year: values.year ?? 1970, month: values.month ?? 1, day: values.day ?? 1 }
}

function getTimezoneOffset(timestamp: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(timestamp))
  const values = Object.fromEntries(
    parts.filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)])
  ) as Record<string, number>
  return Date.UTC(
    values.year ?? 1970,
    (values.month ?? 1) - 1,
    values.day ?? 1,
    values.hour ?? 0,
    values.minute ?? 0,
    values.second ?? 0
  ) - timestamp
}

function fromZonedDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string
): number {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0)
  const first = utcGuess - getTimezoneOffset(utcGuess, timezone)
  return utcGuess - getTimezoneOffset(first, timezone)
}

export function formatScheduledRunAt(timestamp: number | null, timezone?: string): string {
  if (!timestamp) return translate("未安排")
  return new Intl.DateTimeFormat(getLanguage(), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(timezone ? { timeZone: timezone } : {})
  }).format(timestamp)
}
