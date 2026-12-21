export const DEFAULT_COMMAND_BLACKLIST = [
  'rm',
  'shutdown',
  'reboot',
  'poweroff',
  'halt',
  'mkfs',
  'dd',
  'format',
  'del',
  'remove-item'
]

export const MAX_COMMAND_BLACKLIST_ENTRIES = 50
export const MAX_COMMAND_BLACKLIST_ENTRY_LENGTH = 80

export function normalizeCommandBlacklist(
  entries: readonly string[] | null | undefined
): string[] {
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const entry of entries ?? []) {
    if (typeof entry !== 'string') continue
    const value = entry
      .trim()
      .replace(/\*+$/g, '')
      .trim()
      .replace(/\s+/g, ' ')
    if (!value) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push(value)
    if (normalized.length >= MAX_COMMAND_BLACKLIST_ENTRIES) break
  }
  return normalized
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function keywordToRegExp(keyword: string): RegExp {
  const parts = keyword.split(/\s+/).map(escapeRegExp)
  return new RegExp(
    `(?<![A-Za-z0-9_])${parts.join('\\s+')}(?![A-Za-z0-9_])`,
    'i'
  )
}

export function findBlacklistedCommandMatch(
  command: string,
  blacklist: readonly string[]
): string | null {
  if (!command.trim()) return null
  for (const entry of normalizeCommandBlacklist(blacklist)) {
    try {
      if (keywordToRegExp(entry).test(command)) return entry
    } catch {
      // User keywords are escaped before compilation.
    }
  }
  return null
}
