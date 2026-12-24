import { translate } from './i18n'
const SLASH_COMMAND_TOKENS = new Set([
  'host',
  'ssh',
  'server',
  'inspect',
  'audit',
  'check',
  'health',
  'deploy',
  'release',
  'files',
  'sftp',
  'file',
  'web',
  'browser',
  'plan',
  'goal',
  'compact'
])

export function isLikelyLocalPath(raw: string): boolean {
  const value = raw.trim()
  if (!value) return false
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  if (value === '~' || /^~[\\/]/.test(value)) return true
  if (/^\.{1,2}[\\/]/.test(value)) return true
  if (value.startsWith('//')) return false
  if (value.startsWith('\\\\')) return /^\\\\[^\\]+\\[^\\]+/.test(value)
  if (value === '/') return true
  if (value.startsWith('/')) {
    const segments = value.slice(1).split('/').filter(Boolean)
    const firstSegment = segments[0] ?? ''
    // Absolute paths start with an ASCII root segment (e.g. /Users, /var, /tmp),
    // never with natural-language text such as `发送/接收` or `读/写`.
    if (!/^[A-Za-z0-9._~@+-]+$/.test(firstSegment)) return false
    if (segments.length === 1 && SLASH_COMMAND_TOKENS.has(firstSegment.toLowerCase())) {
      return false
    }
    return true
  }
  return false
}

export function hasExplicitPathRoot(input: string): boolean {
  const value = input.trim()
  return (
    value === '~' ||
    /^~[\\/]/.test(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('/') ||
    value.startsWith('\\\\')
  )
}

export function looksLikeDirectoryPath(input: string): boolean {
  const value = input.trim()
  if (value === '~' || /^[A-Za-z]:[\\/]?$/.test(value)) return true
  return /[\\/]$/.test(value)
}

export function getPathDisplayName(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return translate("未命名文件")
  const withoutTrailingSeparators = trimmed.replace(/[\\/]+$/, '')
  const value = withoutTrailingSeparators || trimmed
  const separatorIndex = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  const name = separatorIndex >= 0 ? value.slice(separatorIndex + 1) : value
  return name || value
}

export function formatPathMiddleEllipsis(input: string, maxLength = 48): string {
  const value = input.trim()
  if (value.length <= maxLength) return value
  const budget = Math.max(12, maxLength - 1)
  const tailLength = Math.min(
    budget - 8,
    Math.max(18, Math.floor(budget * 0.6))
  )
  const headLength = budget - tailLength
  return `${value.slice(0, headLength)}…${value.slice(-tailLength)}`
}
