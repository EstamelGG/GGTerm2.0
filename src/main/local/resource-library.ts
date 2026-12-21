import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'

const RESOURCE_LIBRARY_DIR_NAME = 'resource-library'
const RESOURCE_TEMP_DIR_NAME = 'tmp'
const RESOURCE_CACHE_DIR_NAME = 'cache'

function resolveUserDataRoot(): string {
  try {
    const userData =
      typeof app?.getPath === 'function' ? app.getPath('userData') : ''
    if (userData) return userData
  } catch {
    // Fall back to a stable temp-based root when Electron app paths are unavailable.
  }
  return path.join(os.tmpdir(), 'GGTerm2.0')
}

function ensureDir(dirPath: string): string {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  return dirPath
}

export function sanitizeResourceSegment(value: string, fallback: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return cleaned || fallback
}

export function getResourceLibraryRoot(): string {
  return path.join(resolveUserDataRoot(), RESOURCE_LIBRARY_DIR_NAME)
}

export function getResourceSessionsRoot(): string {
  return ensureDir(path.join(getResourceLibraryRoot(), 'sessions'))
}

export function getResourceScreenshotsRoot(): string {
  // Legacy flat screenshots directory. New screenshots live under each session.
  return path.join(getResourceLibraryRoot(), 'screenshots')
}

export function getResourceTempRoot(): string {
  return ensureDir(path.join(getResourceLibraryRoot(), RESOURCE_TEMP_DIR_NAME))
}

export function getResourceCacheRoot(): string {
  return ensureDir(path.join(getResourceLibraryRoot(), RESOURCE_CACHE_DIR_NAME))
}

export function getSessionDirName(threadId: string): string {
  return sanitizeResourceSegment(threadId, 'session')
}

export function getSessionResourceDir(threadId: string): string {
  return ensureDir(path.join(getResourceSessionsRoot(), getSessionDirName(threadId)))
}

export function getSessionWorkspaceDir(threadId: string): string {
  return ensureDir(path.join(getSessionResourceDir(threadId), 'workspace'))
}

export function getSessionScreenshotsDir(threadId: string): string {
  return ensureDir(path.join(getSessionResourceDir(threadId), 'screenshots'))
}

export function getSessionArtifactsDir(threadId: string): string {
  return ensureDir(path.join(getSessionResourceDir(threadId), 'artifacts'))
}

export function getSessionTmpRoot(threadId: string): string {
  return ensureDir(path.join(getSessionResourceDir(threadId), 'tmp'))
}

export function removeSessionResourceDir(threadId: string): void {
  const dir = path.join(getResourceSessionsRoot(), getSessionDirName(threadId))
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // Ignore cleanup errors during session deletion.
  }
}

export function parseThreadIdFromOwnerKey(ownerKey: string): string {
  const trimmed = ownerKey.trim()
  if (trimmed.startsWith('thread:')) {
    const rest = trimmed.slice('thread:'.length)
    const subIndex = rest.indexOf(':sub:')
    return subIndex >= 0 ? rest.slice(0, subIndex) : rest
  }
  return trimmed || 'session'
}

export function getScreenshotResourceDir(ownerKey: string): string {
  return getSessionScreenshotsDir(parseThreadIdFromOwnerKey(ownerKey))
}

export function createRandomResourceTempDir(prefix = 'tmp'): string {
  const safePrefix = sanitizeResourceSegment(prefix, 'tmp').replace(/_+$/g, '') || 'tmp'
  return fs.mkdtempSync(path.join(getResourceTempRoot(), `${safePrefix}-`))
}

export function createSessionRandomTempDir(threadId: string, prefix = 'tmp'): string {
  const safePrefix = sanitizeResourceSegment(prefix, 'tmp').replace(/_+$/g, '') || 'tmp'
  return fs.mkdtempSync(path.join(getSessionTmpRoot(threadId), `${safePrefix}-`))
}

export function listSessionResourceDirNames(): string[] {
  try {
    return fs
      .readdirSync(getResourceSessionsRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

export function removeResourceLibraryEntryByName(name: string): void {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    return
  }
  try {
    fs.rmSync(path.join(getResourceSessionsRoot(), name), {
      recursive: true,
      force: true
    })
  } catch {
    // Ignore best-effort GC failures; the next maintenance pass retries.
  }
}

export function removeResourceLibraryChildEntries(root: string, maxAgeMs?: number): number {
  let removed = 0
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return 0
  }
  const now = Date.now()
  for (const entry of entries) {
    const target = path.join(root, entry.name)
    try {
      if (maxAgeMs !== undefined) {
        const stats = fs.statSync(target)
        if (now - stats.mtimeMs < maxAgeMs) continue
      }
      fs.rmSync(target, { recursive: true, force: true })
      removed += 1
    } catch {
      // Ignore entries currently in use; next pass retries.
    }
  }
  return removed
}

export function getDirectorySizeBytes(root: string): number {
  let total = 0
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const target = path.join(root, entry.name)
    try {
      if (entry.isDirectory()) total += getDirectorySizeBytes(target)
      else if (entry.isFile()) total += fs.statSync(target).size
    } catch {
      // Ignore files removed concurrently.
    }
  }
  return total
}
