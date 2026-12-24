import {
  formatBrowserTabTitle,
  isPlaceholderBrowserTitle,
  normalizeBrowserUrl
} from '@shared/browser-url'

export interface BrowserHistoryEntry {
  id: string
  url: string
  title: string
  visitedAt: number
  sessionKey: string
  threadId?: string
  projectId?: string
}

export interface BrowserFavorite {
  id: string
  url: string
  title: string
  addedAt: number
}

export interface BrowserVisitContext {
  sessionKey: string
  threadId?: string
  projectId?: string
}

const BROWSER_HISTORY_LIMIT = 600
const BROWSER_HISTORY_STORAGE_KEY = 'ggterm.browser.history.v1'
const BROWSER_FAVORITES_STORAGE_KEY = 'ggterm.browser.favorites.v1'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object'
}

export function normalizeStoredBrowserUrl(raw: string): string | null {
  const normalized = normalizeBrowserUrl(raw)
  if (!normalized || !/^https?:\/\//i.test(normalized)) return null
  try {
    return new URL(normalized).href
  } catch {
    return normalized
  }
}

function browserEntryTitle(url: string, rawTitle?: string): string {
  const title = rawTitle?.trim()
  if (title && !isPlaceholderBrowserTitle(title)) return title
  return formatBrowserTabTitle(url)
}

function isBrowserHistoryEntry(value: unknown): value is BrowserHistoryEntry {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    typeof value.url === 'string' &&
    typeof value.title === 'string' &&
    typeof value.visitedAt === 'number' &&
    typeof value.sessionKey === 'string'
  )
}

function isBrowserFavorite(value: unknown): value is BrowserFavorite {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    typeof value.url === 'string' &&
    typeof value.title === 'string' &&
    typeof value.addedAt === 'number'
  )
}

export function loadBrowserHistory(): BrowserHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(BROWSER_HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(isBrowserHistoryEntry)
      .map((entry) => ({
        id: entry.id,
        url: entry.url,
        title: entry.title,
        visitedAt: entry.visitedAt,
        sessionKey: entry.sessionKey,
        ...(entry.threadId ? { threadId: entry.threadId } : {}),
        ...(entry.projectId ? { projectId: entry.projectId } : {})
      }))
      .sort((a, b) => b.visitedAt - a.visitedAt)
      .slice(0, BROWSER_HISTORY_LIMIT)
  } catch {
    return []
  }
}

export function saveBrowserHistory(entries: BrowserHistoryEntry[]): void {
  try {
    window.localStorage.setItem(
      BROWSER_HISTORY_STORAGE_KEY,
      JSON.stringify(entries.slice(0, BROWSER_HISTORY_LIMIT))
    )
  } catch {
    // Ignore storage quota errors; history remains available for this session.
  }
}

export function loadBrowserFavorites(): BrowserFavorite[] {
  try {
    const raw = window.localStorage.getItem(BROWSER_FAVORITES_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(isBrowserFavorite)
      .sort((a, b) => b.addedAt - a.addedAt)
  } catch {
    return []
  }
}

export function saveBrowserFavorites(favorites: BrowserFavorite[]): void {
  try {
    window.localStorage.setItem(BROWSER_FAVORITES_STORAGE_KEY, JSON.stringify(favorites))
  } catch {
    // Ignore storage quota errors; favorites remain available for this session.
  }
}

export function recordBrowserVisit(
  entries: BrowserHistoryEntry[],
  input: {
    url: string
    title?: string
    context: BrowserVisitContext
  }
): BrowserHistoryEntry[] {
  const url = normalizeStoredBrowserUrl(input.url)
  if (!url) return entries
  const context = input.context
  const title = browserEntryTitle(url, input.title)
  const fallbackTitle = formatBrowserTabTitle(url)
  const latest = entries[0]
  if (latest && latest.url === url && latest.sessionKey === context.sessionKey) {
    const nextTitle =
      title !== fallbackTitle || latest.title === fallbackTitle ? title : latest.title
    if (nextTitle === latest.title) return entries
    return [{ ...latest, title: nextTitle }, ...entries.slice(1)]
  }
  const visit: BrowserHistoryEntry = {
    id: `visit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url,
    title,
    visitedAt: Date.now(),
    sessionKey: context.sessionKey,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    ...(context.projectId ? { projectId: context.projectId } : {})
  }
  return [visit, ...entries].slice(0, BROWSER_HISTORY_LIMIT)
}

export function refreshFavoriteTitle(
  favorites: BrowserFavorite[],
  rawUrl: string,
  rawTitle?: string
): BrowserFavorite[] {
  const url = normalizeStoredBrowserUrl(rawUrl)
  if (!url) return favorites
  const title = rawTitle?.trim()
  if (isPlaceholderBrowserTitle(title)) return favorites
  const fallbackTitle = formatBrowserTabTitle(url)
  if (!title || title === fallbackTitle) return favorites
  let changed = false
  const next = favorites.map((favorite) => {
    if (favorite.url !== url || favorite.title === title) return favorite
    changed = true
    return { ...favorite, title }
  })
  return changed ? next : favorites
}

export function toggleBrowserFavorite(
  favorites: BrowserFavorite[],
  rawUrl: string,
  rawTitle?: string
): BrowserFavorite[] {
  const url = normalizeStoredBrowserUrl(rawUrl)
  if (!url) return favorites
  if (favorites.some((favorite) => favorite.url === url)) {
    return favorites.filter((favorite) => favorite.url !== url)
  }
  const favorite: BrowserFavorite = {
    id: `favorite-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url,
    title: browserEntryTitle(url, rawTitle),
    addedAt: Date.now()
  }
  return [favorite, ...favorites]
}

export function migrateBrowserHistoryContext(
  entries: BrowserHistoryEntry[],
  fromSessionKey: string,
  target: { id: string; projectId?: string | null }
): BrowserHistoryEntry[] {
  let changed = false
  const next = entries.map((entry) => {
    if (entry.sessionKey !== fromSessionKey) return entry
    changed = true
    return {
      ...entry,
      sessionKey: target.id,
      threadId: target.id,
      ...(target.projectId ? { projectId: target.projectId } : {})
    }
  })
  return changed ? next : entries
}
