import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type LocalPathKind = 'any' | 'file' | 'directory'

export interface LocalAccessScope {
  dirs: readonly string[]
  files: readonly string[]
}

export interface PreparedLocalAccessScope {
  dirs: readonly string[]
  files: readonly string[]
}

export interface ScopedLocalPathOptions {
  baseDir?: string
  kind?: LocalPathKind
  mustExist?: boolean
}

function comparablePath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function expandHomePath(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2))
  }
  return input
}

function resolveInputPath(rawPath: string, baseDir?: string): string {
  const expanded = expandHomePath(rawPath.trim())
  if (path.isAbsolute(expanded)) return path.normalize(expanded)
  if (baseDir?.trim()) {
    return path.resolve(expandHomePath(baseDir.trim()), expanded)
  }
  return path.resolve(expanded)
}

function canonicalExistingPath(target: string): string {
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(target) : fs.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function canonicalPotentialPath(target: string): string {
  const resolved = path.resolve(target)
  const missingSegments: string[] = []
  let current = resolved

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    missingSegments.unshift(path.basename(current))
    current = parent
  }

  return path.resolve(canonicalExistingPath(current), ...missingSegments)
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(comparablePath(root), comparablePath(candidate))
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

function canonicalAllowedDir(rawPath: string): string | null {
  try {
    const resolved = resolveInputPath(rawPath)
    if (!fs.existsSync(resolved)) return null
    if (!fs.statSync(resolved).isDirectory()) return null
    return canonicalExistingPath(resolved)
  } catch {
    return null
  }
}

function canonicalAllowedFile(rawPath: string): string | null {
  try {
    const resolved = resolveInputPath(rawPath)
    if (!fs.existsSync(resolved)) return null
    if (!fs.statSync(resolved).isFile()) return null
    return canonicalExistingPath(resolved)
  } catch {
    return null
  }
}

function isExplicitPath(rawPath: string): boolean {
  return (
    rawPath === '~' ||
    rawPath.startsWith('~/') ||
    rawPath.startsWith('~\\') ||
    path.isAbsolute(rawPath) ||
    /^[A-Za-z]:[\\/]/.test(rawPath)
  )
}

export function prepareLocalAccessScope(scope: LocalAccessScope): PreparedLocalAccessScope {
  return {
    dirs: scope.dirs
      .map(canonicalAllowedDir)
      .filter((dir): dir is string => dir !== null),
    files: scope.files
      .map(canonicalAllowedFile)
      .filter((file): file is string => file !== null)
  }
}

export function resolveScopedLocalPath(
  scope: PreparedLocalAccessScope,
  rawPath: string,
  options: ScopedLocalPathOptions = {}
): string {
  const cleaned = rawPath.trim()
  if (!cleaned) {
    throw new Error('路径不能为空')
  }

  const allowedDirs = scope.dirs
  const allowedFiles = new Set(
    scope.files.map(comparablePath)
  )

  if (allowedDirs.length === 0 && allowedFiles.size === 0) {
    throw new Error('当前会话未授权访问任何本地目录或文件')
  }

  let baseDir: string | undefined
  if (!isExplicitPath(cleaned)) {
    if (options.baseDir?.trim()) {
      const rawBase = options.baseDir.trim()
      const resolvedBase = resolveInputPath(rawBase)
      if (!fs.existsSync(resolvedBase)) {
        throw new Error(`基目录不存在：${resolvedBase}`)
      }
      if (!fs.statSync(resolvedBase).isDirectory()) {
        throw new Error(`基路径不是目录：${resolvedBase}`)
      }
      const canonicalBase = canonicalExistingPath(resolvedBase)
      if (!allowedDirs.some((root) => isWithinRoot(root, canonicalBase))) {
        throw new Error(`无权使用本地基目录：${resolvedBase}`)
      }
      baseDir = canonicalBase
    } else if (allowedDirs.length > 0) {
      baseDir = allowedDirs[0]
    } else {
      throw new Error('相对路径需要当前会话已授权本地目录作为基路径')
    }
  }

  const resolved = resolveInputPath(cleaned, baseDir)
  const canonicalTarget = canonicalPotentialPath(resolved)
  const insideAllowedDir = allowedDirs.some((root) => isWithinRoot(root, canonicalTarget))
  const exactAllowedFile = allowedFiles.has(comparablePath(canonicalTarget))

  if (!insideAllowedDir && !exactAllowedFile) {
    throw new Error(`无权访问本地路径：${resolved}（仅允许当前会话已授权的目录和文件）`)
  }

  const kind = options.kind ?? 'any'
  if (kind === 'directory' && !insideAllowedDir) {
    throw new Error(`只能访问当前会话已授权目录内的目录：${resolved}`)
  }

  if (options.mustExist) {
    if (!fs.existsSync(canonicalTarget)) {
      throw new Error(`路径不存在：${resolved}`)
    }
    const stat = fs.statSync(canonicalTarget)
    if (kind === 'directory' && !stat.isDirectory()) {
      throw new Error(`目标不是目录：${resolved}`)
    }
    if (kind === 'file' && !stat.isFile()) {
      throw new Error(`目标不是文件：${resolved}`)
    }
  } else if (fs.existsSync(canonicalTarget)) {
    const stat = fs.statSync(canonicalTarget)
    if (kind === 'directory' && !stat.isDirectory()) {
      throw new Error(`目标不是目录：${resolved}`)
    }
    if (kind === 'file' && !stat.isFile()) {
      throw new Error(`目标不是文件：${resolved}`)
    }
  }

  return canonicalTarget
}
