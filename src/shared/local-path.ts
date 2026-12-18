export interface LocalPathRange {
  start: number
  end: number
  path: string
}

const PATH_CHARS = String.raw`[^\s\x60\x22\x27<>|:*?，。；：！？、（）【】《》]`
const SEGMENT_CHARS = String.raw`[^\s\/\x60\x22\x27<>|:*?，。；：！？、（）【】《》]`

const BARE_PATH_SOURCE = [
  String.raw`(?<![A-Za-z0-9])[A-Za-z]:[\\/]${PATH_CHARS}*`,
  String.raw`(?<![A-Za-z0-9._-])\\\\[^\\\s\x60\x22\x27<>|:*?，。；：！？、（）【】《》]+\\${PATH_CHARS}+`,
  String.raw`(?<![A-Za-z0-9._-])~[\\/]${PATH_CHARS}+`,
  String.raw`(?<![A-Za-z0-9._-])\.{1,2}[\\/]${PATH_CHARS}+`,
  String.raw`(?<![\p{L}\p{N}._:/\\-])\/(?:${SEGMENT_CHARS}+\/)*${SEGMENT_CHARS}+`
].join('|')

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

const COMMON_FILE_EXTENSIONS = new Set([
  'conf',
  'cfg',
  'ini',
  'env',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'bat',
  'cmd',
  'yml',
  'yaml',
  'json',
  'jsonc',
  'toml',
  'xml',
  'md',
  'txt',
  'log',
  'csv',
  'sql',
  'js',
  'jsx',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'php',
  'rb',
  'swift',
  'html',
  'htm',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'lock',
  'service',
  'timer',
  'socket',
  'rules',
  'pem',
  'crt',
  'cer',
  'key',
  'pub'
])

const KNOWN_FILE_NAMES = new Set([
  '.env',
  '.gitignore',
  '.dockerignore',
  '.editorconfig',
  '.npmrc',
  '.bashrc',
  '.zshrc',
  '.profile',
  '.vimrc',
  'dockerfile',
  'makefile',
  'jenkinsfile',
  'procfile',
  'vagrantfile',
  'readme',
  'changelog',
  'license',
  'gemfile',
  'rakefile'
])

const TRAILING_PUNCTUATION = new Set([
  '.',
  ',',
  ';',
  ':',
  '!',
  '?',
  ')',
  ']',
  '}',
  '，',
  '。',
  '；',
  '：',
  '！',
  '？',
  '、',
  '）',
  '】',
  '》'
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

export function isInlineCodeLocalPath(raw: string): boolean {
  const value = raw.trim()
  if (isLikelyLocalPath(value)) return true
  if (!value || /\s/.test(value)) return false
  if (/^\d+(?:\.\d+)+$/.test(value)) return false
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return false

  const lastSegment = value.split(/[\\/]/).pop() ?? ''
  if (KNOWN_FILE_NAMES.has(lastSegment.toLowerCase())) return true
  const match = lastSegment.match(/^[^./\\]+\.[A-Za-z][A-Za-z0-9]{0,11}$/)
  if (!match) return false
  const dotIndex = lastSegment.lastIndexOf('.')
  const extension = lastSegment.slice(dotIndex + 1).toLowerCase()
  return COMMON_FILE_EXTENSIONS.has(extension)
}

export function findLocalPathRanges(text: string): LocalPathRange[] {
  const quotedRanges: LocalPathRange[] = []
  const quotedMatcher =
    /(["'])((?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\\\\|\/(?!\/))[^"'\n]+)\1/g
  let quotedMatch: RegExpExecArray | null
  while ((quotedMatch = quotedMatcher.exec(text)) !== null) {
    const rawInside = quotedMatch[2] ?? ''
    const leadingTrim = rawInside.length - rawInside.trimStart().length
    const path = rawInside.trim()
    if (!isLikelyLocalPath(path)) continue
    const start = quotedMatch.index + 1 + leadingTrim
    quotedRanges.push({ start, end: start + path.length, path })
  }

  const bareRanges: LocalPathRange[] = []
  const matcher = new RegExp(BARE_PATH_SOURCE, 'gu')
  let match: RegExpExecArray | null

  while ((match = matcher.exec(text)) !== null) {
    if (match[0].length === 0) {
      matcher.lastIndex += 1
      continue
    }

    const start = match.index
    let end = start + match[0].length

    while (end > start && TRAILING_PUNCTUATION.has(text[end - 1] ?? '')) {
      end -= 1
    }

    const candidate = text.slice(start, end)
    if (candidate && isLikelyLocalPath(candidate)) {
      bareRanges.push({ start, end, path: candidate })
    }
  }

  const filteredBareRanges = bareRanges.filter(
    (range) =>
      !quotedRanges.some(
        (quoted) => range.start < quoted.end && range.end > quoted.start
      )
  )

  return [...quotedRanges, ...filteredBareRanges].sort((left, right) => left.start - right.start)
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
  if (!trimmed) return '未命名文件'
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
