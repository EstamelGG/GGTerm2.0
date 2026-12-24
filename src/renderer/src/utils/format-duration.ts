import { translate } from '@shared/i18n'
/** Format command durations compactly while retaining millisecond precision for short runs. */
export function formatCommandDuration(milliseconds: number): string {
  const duration = Math.max(0, Math.round(milliseconds))
  if (duration < 1000) return `${duration}ms`

  const totalSeconds = Math.floor(duration / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return translate("{0}时{1}{2}", {
      0: hours,
      1: minutes > 0 ? translate("{0}分", { 0: minutes }) : '',
      2: seconds > 0 ? translate("{0}秒", { 0: seconds }) : ''
    }).trim()
  }
  if (minutes > 0) {
    return translate("{0}分{1}", {
      0: minutes,
      1: seconds > 0 ? translate("{0}秒", { 0: seconds }) : ''
    }).trim()
  }

  const shortSeconds = (duration / 1000).toFixed(2).replace(/\.0+$|(?<=\.[0-9])0$/, '')
  return translate("{0}秒", { 0: shortSeconds })
}
