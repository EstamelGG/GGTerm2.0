export type BrowserShortcutAction =
  | 'reload'
  | 'hard-reload'
  | 'back'
  | 'forward'
  | 'focus-address'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'

export interface BrowserShortcutEvent {
  webContentsId: number
  action: BrowserShortcutAction
}

export interface BrowserShortcutInput {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

export function resolveBrowserShortcut(
  input: BrowserShortcutInput,
  platform: string
): BrowserShortcutAction | null {
  const key = input.key
  if (!key) return null
  const lower = key.length === 1 ? key.toLowerCase() : key
  if (key === 'F5') return input.shiftKey ? 'hard-reload' : 'reload'

  const primary = platform === 'darwin' ? Boolean(input.metaKey) : Boolean(input.ctrlKey)
  const alt = Boolean(input.altKey)
  const shift = Boolean(input.shiftKey)

  if (alt && !primary) {
    if (key === 'ArrowLeft') return 'back'
    if (key === 'ArrowRight') return 'forward'
    return null
  }
  if (!primary || alt) return null

  if (lower === 'r') return shift ? 'hard-reload' : 'reload'
  if (lower === 'l') return 'focus-address'
  if (lower === '[') return 'back'
  if (lower === ']') return 'forward'
  if (lower === '=' || lower === '+') return 'zoom-in'
  if (lower === '-') return 'zoom-out'
  if (lower === '0') return 'zoom-reset'
  return null
}
