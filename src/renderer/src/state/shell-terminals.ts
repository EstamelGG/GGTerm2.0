import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import type { ShellSessionResult } from '@shared/ipc'
import '@xterm/xterm/css/xterm.css'

interface TerminalSurface {
  host: HTMLDivElement
  term: Terminal
  fit: FitAddon
}

export interface CachedShellTerminal extends TerminalSurface {
  paneKey: string
  pendingRead?: { sessionId: string; result: Promise<ShellSessionResult> }
}

const terminals = new Map<string, CachedShellTerminal>()

function resolveCssColor(variableName: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  const probe = document.createElement('span')
  probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;color:var(${variableName});`
  document.body.appendChild(probe)
  const computed = window.getComputedStyle(probe).color
  probe.remove()
  return computed || fallback
}

function isLightRgb(color: string): boolean {
  const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i)
  if (!match) return false
  const r = Number(match[1])
  const g = Number(match[2])
  const b = Number(match[3])
  return (r * 299 + g * 587 + b * 114) / 1000 > 150
}

function withAlpha(color: string, alpha: number): string {
  const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i)
  if (!match) return color
  return `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${alpha})`
}

function readTerminalTheme(): ITheme {
  const background = resolveCssColor('--term-bg', 'rgb(20, 20, 23)')
  const foreground = resolveCssColor('--term-ink', 'rgb(229, 231, 235)')
  const accent = resolveCssColor('--term-prompt', 'rgb(96, 165, 250)')
  const light = isLightRgb(background)
  const selectionBackground = withAlpha(accent, light ? 0.22 : 0.32)
  const selectionInactiveBackground = withAlpha(accent, light ? 0.12 : 0.18)

  return {
    background,
    foreground,
    cursor: accent,
    cursorAccent: background,
    selectionBackground,
    selectionInactiveBackground,
    scrollbarSliderBackground: light ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.16)',
    scrollbarSliderHoverBackground: light ? 'rgba(0, 0, 0, 0.28)' : 'rgba(255, 255, 255, 0.28)',
    scrollbarSliderActiveBackground: light ? 'rgba(0, 0, 0, 0.36)' : 'rgba(255, 255, 255, 0.36)',
    ...(light
      ? {
          black: '#1f2937',
          red: '#dc2626',
          green: '#15803d',
          yellow: '#a16207',
          blue: '#1d4ed8',
          magenta: '#9333ea',
          cyan: '#0e7490',
          white: '#6b7280',
          brightBlack: '#6b7280',
          brightRed: '#ef4444',
          brightGreen: '#16a34a',
          brightYellow: '#ca8a04',
          brightBlue: '#2563eb',
          brightMagenta: '#a855f7',
          brightCyan: '#0891b2',
          brightWhite: '#374151'
        }
      : {
          black: '#3f3f46',
          red: '#f87171',
          green: '#4ade80',
          yellow: '#facc15',
          blue: '#60a5fa',
          magenta: '#c084fc',
          cyan: '#22d3ee',
          white: '#e5e7eb',
          brightBlack: '#71717a',
          brightRed: '#fca5a5',
          brightGreen: '#86efac',
          brightYellow: '#fde047',
          brightBlue: '#93c5fd',
          brightMagenta: '#d8b4fe',
          brightCyan: '#67e8f9',
          brightWhite: '#fafafa'
        })
  }
}

function readTerminalFont(host: HTMLElement) {
  const probe = document.createElement('span')
  probe.className = 'font-mono text-[13px]'
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
  host.appendChild(probe)
  const style = getComputedStyle(probe)
  const font = { fontSize: parseFloat(style.fontSize) || 13, fontFamily: style.fontFamily }
  probe.remove()
  return font
}

export function openTerminal(host: HTMLDivElement, readOnly: boolean): TerminalSurface {
  const term = new Terminal({
    cols: 120,
    rows: 30,
    disableStdin: readOnly,
    cursorBlink: !readOnly,
    cursorInactiveStyle: readOnly ? 'none' : 'outline',
    ...readTerminalFont(host),
    lineHeight: 1.3,
    scrollback: 8000,
    macOptionIsMeta: true,
    theme: readTerminalTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(host)
  return { host, term, fit }
}

/** Observe only while mounted. Interactive terminals can outlive their tab's DOM. */
export function observeTerminal({ host, term, fit }: TerminalSurface): () => void {
  let frame = 0
  let appearanceChanged = true
  const update = () => {
    frame = 0
    if (!host.isConnected || !host.clientWidth || !host.clientHeight) return
    if (appearanceChanged) {
      appearanceChanged = false
      term.options = { ...readTerminalFont(host), theme: readTerminalTheme() }
    }
    fit.fit()
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update)
  }
  const resize = new ResizeObserver(schedule)
  resize.observe(host)
  const theme = new MutationObserver(() => {
    appearanceChanged = true
    schedule()
  })
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      'class', 'style', 'data-theme', 'data-theme-preset', 'data-accent',
      'data-font-size', 'data-font-family'
    ]
  })
  update()
  return () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    theme.disconnect()
  }
}

export function getOrCreateShellTerminal(
  paneKey: string,
  parent?: HTMLElement
): CachedShellTerminal {
  const existing = terminals.get(paneKey)
  if (existing) {
    if (parent && existing.host.parentElement !== parent) {
      parent.appendChild(existing.host)
    }
    return existing
  }

  const host = document.createElement('div')
  host.className = 'h-full w-full'
  host.dataset.shellTerminalHost = paneKey
  parent?.appendChild(host)

  const entry = { paneKey, ...openTerminal(host, false) }
  terminals.set(paneKey, entry)
  return entry
}

export function disposeShellTerminal(paneKey: string): void {
  const existing = terminals.get(paneKey)
  if (!existing) return
  terminals.delete(paneKey)
  try {
    existing.term.dispose()
  } catch {
    // Ignore disposal errors for terminals already detached from the DOM.
  }
  existing.host.remove()
}
