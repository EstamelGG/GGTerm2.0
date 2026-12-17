import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import { shell } from 'electron'
import type {
  ListLocalDirectoryResult,
  LocalFileEntry,
  OpenLocalPathResult,
  ReadLocalFileResult,
  WriteLocalFileResult
} from '@shared/ipc'
import { getLocalFileMediaFormat } from '@shared/local-file-format'

const MAX_DIRECTORY_ENTRIES = 500
const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024
const MAX_MEDIA_FILE_BYTES = 80 * 1024 * 1024
const MAX_MEDIA_FILE_MEGABYTES = Math.floor(MAX_MEDIA_FILE_BYTES / (1024 * 1024))

export function formatFileError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  switch (code) {
    case 'ENOENT':
      return '路径不存在'
    case 'EACCES':
    case 'EPERM':
      return '没有访问该路径的权限'
    case 'ENOTDIR':
      return '目标不是目录'
    case 'ENOTEMPTY':
      return '目录非空，请先清空或使用递归删除'
    case 'EEXIST':
      return '目标路径已存在'
    case 'EISDIR':
      return '目标是目录，无法按文件处理'
    case 'EBUSY':
      return '目标正在使用中'
    case 'EROFS':
      return '目标文件系统为只读'
    case 'EXDEV':
      return '无法跨磁盘移动，请先复制再删除'
    case 'ENAMETOOLONG':
      return '路径名称过长'
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'ELOOP':
      return '符号链接层级过多'
    default:
      return error instanceof Error && error.message ? error.message : '文件操作失败'
  }
}

export function expandHomePath(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2))
  }
  return input
}

export function resolveLocalPath(rawPath: string, baseDir?: string): string {
  const cleaned = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (!cleaned) {
    throw Object.assign(new Error('路径不能为空'), { code: 'EINVAL' })
  }

  let target = expandHomePath(cleaned)
  if (!path.isAbsolute(target)) {
    const expandedBase =
      typeof baseDir === 'string' && baseDir.trim() ? expandHomePath(baseDir.trim()) : ''
    target =
      expandedBase && path.isAbsolute(expandedBase)
        ? path.resolve(expandedBase, target)
        : path.resolve(target)
  }
  return path.normalize(target)
}

function decodeTextBuffer(buffer: Buffer): { content: string; binary: boolean } {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { content: buffer.subarray(2).toString('utf16le'), binary: false }
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const payload = buffer.subarray(2)
    const swapped = Buffer.alloc(payload.length - (payload.length % 2))
    for (let i = 0; i + 1 < payload.length; i += 2) {
      swapped[i] = payload[i + 1]!
      swapped[i + 1] = payload[i]!
    }
    return { content: swapped.toString('utf16le'), binary: false }
  }

  const payload =
    buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
      ? buffer.subarray(3)
      : buffer
  const sniffLength = Math.min(payload.length, 8192)
  for (let i = 0; i < sniffLength; i += 1) {
    if (payload[i] === 0) {
      return { content: '', binary: true }
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    return { content: decoder.decode(payload), binary: false }
  } catch {
    return { content: '', binary: true }
  }
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer
}

export async function listLocalDirectory(
  rawPath: string,
  baseDir?: string
): Promise<ListLocalDirectoryResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (!stats.isDirectory()) {
      return { ok: false, path: resolved, error: '目标不是目录' }
    }

    const dirents = await fs.readdir(resolved, { withFileTypes: true })
    const visible = dirents.slice(0, MAX_DIRECTORY_ENTRIES)
    const entries = await Promise.all(
      visible.map(async (dirent): Promise<LocalFileEntry> => {
        const childPath = path.join(resolved, dirent.name)
        try {
          const childStats = await fs.stat(childPath)
          const isDirectory = childStats.isDirectory()
          return {
            name: dirent.name,
            path: childPath,
            isDirectory,
            ...(isDirectory ? {} : { size: childStats.size }),
            modifiedAt: childStats.mtimeMs
          }
        } catch {
          return {
            name: dirent.name,
            path: childPath,
            isDirectory: dirent.isDirectory()
          }
        }
      })
    )
    entries.sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', {
        numeric: true,
        sensitivity: 'base'
      })
    })

    return {
      ok: true,
      path: resolved,
      entries,
      total: dirents.length,
      truncated: dirents.length > visible.length
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function readLocalFile(
  rawPath: string,
  baseDir?: string
): Promise<ReadLocalFileResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      return {
        ok: true,
        path: resolved,
        kind: 'directory',
        modifiedAt: stats.mtimeMs
      }
    }

    const mediaFormat = getLocalFileMediaFormat(resolved)
    if (mediaFormat) {
      if (stats.size > MAX_MEDIA_FILE_BYTES) {
        return {
          ok: true,
          path: resolved,
          kind: 'too-large',
          size: stats.size,
          modifiedAt: stats.mtimeMs,
          error: `文件超过内置预览大小上限（${MAX_MEDIA_FILE_MEGABYTES} MB），请使用外部方式打开`
        }
      }

      const mediaBuffer = await fs.readFile(resolved)
      return {
        ok: true,
        path: resolved,
        kind: mediaFormat.kind,
        data: toArrayBuffer(mediaBuffer),
        mimeType: mediaFormat.mimeType,
        size: mediaBuffer.length,
        modifiedAt: stats.mtimeMs
      }
    }

    if (stats.size > MAX_EDITABLE_FILE_BYTES) {
      return {
        ok: true,
        path: resolved,
        kind: 'too-large',
        size: stats.size,
        modifiedAt: stats.mtimeMs,
        error: '文件超过内置文本查看大小上限（4 MB），请使用外部方式打开'
      }
    }

    const buffer = await fs.readFile(resolved)
    const { content, binary } = decodeTextBuffer(buffer)
    if (binary) {
      return {
        ok: true,
        path: resolved,
        kind: 'binary',
        size: buffer.length,
        modifiedAt: stats.mtimeMs
      }
    }
    return {
      ok: true,
      path: resolved,
      kind: 'text',
      content,
      size: buffer.length,
      modifiedAt: stats.mtimeMs
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function writeLocalFile(
  rawPath: string,
  content: string,
  baseDir?: string
): Promise<WriteLocalFileResult> {
  let resolved = ''
  try {
    if (typeof content !== 'string') {
      return { ok: false, error: '写入内容格式无效' }
    }
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      return { ok: false, path: resolved, error: '目标是目录，无法写入' }
    }
    await fs.writeFile(resolved, content, 'utf8')
    const nextStats = await fs.stat(resolved)
    return {
      ok: true,
      path: resolved,
      size: nextStats.size,
      modifiedAt: nextStats.mtimeMs
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function openLocalPathExternal(
  rawPath: string,
  baseDir?: string
): Promise<OpenLocalPathResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    await fs.access(resolved)
    const openError = await shell.openPath(resolved)
    if (openError) {
      return { ok: false, path: resolved, error: `无法调用系统应用打开：${openError}` }
    }
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function revealLocalPath(
  rawPath: string,
  baseDir?: string
): Promise<OpenLocalPathResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      const openError = await shell.openPath(resolved)
      if (openError) {
        return { ok: false, path: resolved, error: `无法调用系统文件管理器：${openError}` }
      }
      return { ok: true, path: resolved }
    }
    shell.showItemInFolder(resolved)
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export interface LocalAgentReadResult {
  ok: boolean
  path?: string
  size?: number
  encoding?: 'utf8' | 'base64'
  content?: string
  binary?: boolean
  truncated?: boolean
  error?: string
}

export interface LocalPathMutationResult {
  ok: boolean
  path?: string
  fromPath?: string
  toPath?: string
  error?: string
}

export async function readLocalFileForAgent(
  rawPath: string,
  options: {
    baseDir?: string
    encoding?: 'auto' | 'utf8' | 'base64'
    maxBytes?: number
    maxChars?: number
  } = {}
): Promise<LocalAgentReadResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, options.baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      return { ok: false, path: resolved, error: '目标是目录，无法按文件读取' }
    }
    const maxBytes = Math.max(
      1024,
      Math.min(MAX_EDITABLE_FILE_BYTES, options.maxBytes ?? 2 * 1024 * 1024)
    )
    if (stats.size > maxBytes) {
      return {
        ok: false,
        path: resolved,
        size: stats.size,
        error: `文件大小 ${stats.size} 字节超过读取上限 ${maxBytes} 字节`
      }
    }
    const buffer = await fs.readFile(resolved)
    const maxChars = Math.max(500, Math.min(80_000, options.maxChars ?? 12_000))
    const requested = options.encoding ?? 'auto'
    if (requested === 'base64') {
      const raw = buffer.toString('base64')
      return {
        ok: true,
        path: resolved,
        size: buffer.length,
        encoding: 'base64',
        content: raw.slice(0, maxChars),
        binary: true,
        truncated: raw.length > maxChars
      }
    }
    if (requested === 'utf8') {
      const text = buffer.toString('utf8')
      return {
        ok: true,
        path: resolved,
        size: buffer.length,
        encoding: 'utf8',
        content: text.slice(0, maxChars),
        binary: false,
        truncated: text.length > maxChars
      }
    }

    const decoded = decodeTextBuffer(buffer)
    if (decoded.binary) {
      const raw = buffer.toString('base64')
      return {
        ok: true,
        path: resolved,
        size: buffer.length,
        encoding: 'base64',
        content: raw.slice(0, maxChars),
        binary: true,
        truncated: raw.length > maxChars
      }
    }
    return {
      ok: true,
      path: resolved,
      size: buffer.length,
      encoding: 'utf8',
      content: decoded.content.slice(0, maxChars),
      binary: false,
      truncated: decoded.content.length > maxChars
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function writeLocalFileContent(
  rawPath: string,
  content: string,
  options: {
    baseDir?: string
    encoding?: 'utf8' | 'base64'
    createParents?: boolean
  } = {}
): Promise<WriteLocalFileResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, options.baseDir)
    if (options.createParents) {
      await fs.mkdir(path.dirname(resolved), { recursive: true })
    }
    const data = Buffer.from(content, options.encoding === 'base64' ? 'base64' : 'utf8')
    const existing = await fs.stat(resolved).catch(() => null)
    if (existing?.isDirectory()) {
      return { ok: false, path: resolved, error: '目标是目录，无法写入' }
    }
    await fs.writeFile(resolved, data)
    const nextStats = await fs.stat(resolved)
    return {
      ok: true,
      path: resolved,
      size: nextStats.size,
      modifiedAt: nextStats.mtimeMs
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function createLocalDirectory(
  rawPath: string,
  options: { baseDir?: string; recursive?: boolean } = {}
): Promise<LocalPathMutationResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, options.baseDir)
    await fs.mkdir(resolved, { recursive: options.recursive ?? true })
    const stats = await fs.stat(resolved)
    if (!stats.isDirectory()) {
      return { ok: false, path: resolved, error: '目标路径已存在且不是目录' }
    }
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function removeLocalPath(
  rawPath: string,
  options: { baseDir?: string; recursive?: boolean } = {}
): Promise<LocalPathMutationResult> {
  let resolved = ''
  try {
    resolved = resolveLocalPath(rawPath, options.baseDir)
    if (path.parse(resolved).root === resolved) {
      return { ok: false, path: resolved, error: '拒绝删除文件系统根目录' }
    }
    const stats = await fs.lstat(resolved)
    if (stats.isDirectory()) {
      if (options.recursive) {
        await fs.rm(resolved, { recursive: true, force: false })
      } else {
        await fs.rmdir(resolved)
      }
    } else {
      await fs.unlink(resolved)
    }
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

export async function renameLocalPath(
  rawPath: string,
  rawNewPath: string,
  options: { baseDir?: string } = {}
): Promise<LocalPathMutationResult> {
  let resolved = ''
  let resolvedNew = ''
  try {
    resolved = resolveLocalPath(rawPath, options.baseDir)
    resolvedNew = resolveLocalPath(rawNewPath, options.baseDir)
    if (path.parse(resolved).root === resolved || path.parse(resolvedNew).root === resolvedNew) {
      return { ok: false, fromPath: resolved, toPath: resolvedNew, error: '不能重命名文件系统根目录' }
    }
    if (resolved === resolvedNew) {
      return { ok: true, fromPath: resolved, toPath: resolvedNew }
    }
    await fs.lstat(resolved)
    const targetExists = await fs
      .lstat(resolvedNew)
      .then(() => true)
      .catch(() => false)
    if (targetExists) {
      return {
        ok: false,
        fromPath: resolved,
        toPath: resolvedNew,
        error: `目标路径已存在：${resolvedNew}`
      }
    }
    await fs.rename(resolved, resolvedNew)
    return { ok: true, fromPath: resolved, toPath: resolvedNew }
  } catch (error) {
    return {
      ok: false,
      ...(resolved ? { fromPath: resolved } : {}),
      ...(resolvedNew ? { toPath: resolvedNew } : {}),
      error: formatFileError(error)
    }
  }
}
