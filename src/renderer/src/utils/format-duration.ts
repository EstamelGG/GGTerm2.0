/** Format command durations compactly while retaining millisecond precision for short runs. */
export function formatCommandDuration(milliseconds: number): string {
  const duration = Math.max(0, Math.round(milliseconds))
  if (duration < 1000) return `${duration}ms`

  const totalSeconds = Math.floor(duration / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours}时${minutes > 0 ? `${minutes}分` : ''}${seconds > 0 ? `${seconds}秒` : ''}`
  }
  if (minutes > 0) {
    return `${minutes}分${seconds > 0 ? `${seconds}秒` : ''}`
  }

  const shortSeconds = (duration / 1000).toFixed(2).replace(/\.0+$|(?<=\.[0-9])0$/, '')
  return `${shortSeconds}秒`
}
