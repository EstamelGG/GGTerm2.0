import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function getTempRoot(): string {
  return path.join(os.tmpdir(), 'GGTerm2.0')
}

function getSessionDirName(threadId: string): string {
  const cleaned = threadId.trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return cleaned || 'session'
}

export function getSessionTempDir(threadId: string): string {
  const root = getTempRoot()
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const sessionDir = path.join(root, getSessionDirName(threadId))
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  return sessionDir
}

export function removeSessionTempDir(threadId: string): void {
  const root = getTempRoot()
  const sessionDir = path.join(root, getSessionDirName(threadId))
  try {
    fs.rmSync(sessionDir, { recursive: true, force: true })
  } catch {
    // Ignore cleanup errors during session deletion.
  }
  try {
    fs.rmdirSync(root)
  } catch {
    // The root may still contain other session temp directories.
  }
}
