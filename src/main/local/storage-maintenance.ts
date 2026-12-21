import { existsSync } from 'node:fs'
import path from 'node:path'
import type { GGTermDatabase } from '../db/database'
import {
  getDirectorySizeBytes,
  getResourceCacheRoot,
  getResourceSessionsRoot,
  getResourceTempRoot,
  getSessionDirName,
  listSessionResourceDirNames,
  removeResourceLibraryChildEntries,
  removeResourceLibraryEntryByName
} from './resource-library'

const DEFAULT_TMP_TTL_MS = 24 * 60 * 60 * 1000

export interface StorageMaintenanceOptions {
  tmpTtlMs?: number
  compressArchived?: boolean
  compressMinBytes?: number
  clearCache?: boolean
  now?: number
}

export interface StorageMaintenanceResult {
  orphanSessionDirs: number
  expiredTempEntries: number
  expiredSessionTempEntries: number
  clearedCacheEntries: number
  compressedThreads: number
  compressedMessages: number
  trackedThreads: number
  libraryBytes: number
}

export function runStorageMaintenance(
  db: GGTermDatabase,
  options: StorageMaintenanceOptions = {}
): StorageMaintenanceResult {
  const threads = db.listThreads()
  const validNames = new Set(threads.map((thread) => getSessionDirName(thread.id)))

  let orphanSessionDirs = 0
  for (const name of listSessionResourceDirNames()) {
    if (validNames.has(name)) continue
    removeResourceLibraryEntryByName(name)
    orphanSessionDirs += 1
  }

  const tmpTtlMs = options.tmpTtlMs ?? DEFAULT_TMP_TTL_MS
  const expiredTempEntries = removeResourceLibraryChildEntries(getResourceTempRoot(), tmpTtlMs)
  let expiredSessionTempEntries = 0
  for (const thread of threads) {
    const sessionTmpDir = path.join(
      getResourceSessionsRoot(),
      getSessionDirName(thread.id),
      'tmp'
    )
    if (!existsSync(sessionTmpDir)) continue
    expiredSessionTempEntries += removeResourceLibraryChildEntries(sessionTmpDir, tmpTtlMs)
  }
  const clearedCacheEntries =
    options.clearCache === false ? 0 : removeResourceLibraryChildEntries(getResourceCacheRoot())

  let compressedThreads = 0
  let compressedMessages = 0
  if (options.compressArchived !== false) {
    const compressed = db.compressArchivedMessages(options.compressMinBytes)
    compressedThreads = compressed.threads
    compressedMessages = compressed.messages
  }

  let libraryBytes = 0
  for (const thread of threads) {
    const sessionDir = path.join(getResourceSessionsRoot(), getSessionDirName(thread.id))
    const bytes = existsSync(sessionDir) ? getDirectorySizeBytes(sessionDir) : 0
    db.updateThreadStorageBytes(thread.id, bytes)
    libraryBytes += bytes
  }

  db.reclaimSpace()

  return {
    orphanSessionDirs,
    expiredTempEntries,
    expiredSessionTempEntries,
    clearedCacheEntries,
    compressedThreads,
    compressedMessages,
    trackedThreads: threads.length,
    libraryBytes
  }
}
