import { translate } from '@shared/i18n'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shell } from 'electron'
import type {
  ListLocalDirectoryResult,
  LocalFileEntry,
  InspectedLocalPathEntry,
  InspectLocalPathsResult,
  OpenLocalPathResult,
  ReadLocalFileResult,
  WriteLocalFileResult
} from '@shared/ipc'
import {
  compareLocalFileEntries,
  decodeTextBytes,
  encodeTextBytes,
  type LocalTextFormat,
  getLocalFileMediaFormat,
  MAX_DIRECTORY_ENTRIES,
  MAX_EDITABLE_FILE_BYTES
} from '@shared/local-file-format'

const MAX_MEDIA_FILE_BYTES = 80 * 1024 * 1024
const MAX_MEDIA_FILE_MEGABYTES = Math.floor(MAX_MEDIA_FILE_BYTES / (1024 * 1024))

function formatFileError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  switch (code) {
    case 'ENOENT':
      return translate("路径不存在")
    case 'EACCES':
    case 'EPERM':
      return translate("没有访问该路径的权限")
    case 'ENOTDIR':
      return translate("目标不是目录")
    case 'ENOTEMPTY':
      return translate("目录非空，请先清空或使用递归删除")
    case 'EEXIST':
      return translate("目标路径已存在")
    case 'EISDIR':
      return translate("目标是目录，无法按文件处理")
    case 'EBUSY':
      return translate("目标正在使用中")
    case 'EROFS':
      return translate("目标文件系统为只读")
    case 'EXDEV':
      return translate("无法跨磁盘移动，请先复制再删除")
    case 'ENAMETOOLONG':
      return translate("路径名称过长")
    case 'ENOSPC':
      return translate("磁盘空间不足")
    case 'ELOOP':
      return translate("符号链接层级过多")
    default:
      return error instanceof Error && error.message ? error.message : translate("文件操作失败")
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
    throw Object.assign(new Error(translate("路径不能为空")), { code: 'EINVAL' })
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

export function toArrayBuffer(buffer: Buffer): ArrayBuffer {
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
      return { ok: false, path: resolved, error: translate("目标不是目录") }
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
    entries.sort(compareLocalFileEntries)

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

export async function inspectLocalPaths(
  paths: readonly string[]
): Promise<InspectLocalPathsResult> {
  const inputs = Array.isArray(paths) ? paths.slice(0, 100) : []
  const entries = await Promise.all(
    inputs.map(async (raw): Promise<InspectedLocalPathEntry> => {
      const input = typeof raw === 'string' ? raw.trim() : ''
      if (!input) {
        return { input, path: '', kind: 'other', error: translate("路径为空") }
      }
      let resolved = ''
      try {
        resolved = resolveLocalPath(input)
        const stats = await fs.stat(resolved)
        return {
          input,
          path: resolved,
          kind: stats.isDirectory()
            ? 'directory'
            : stats.isFile()
              ? 'file'
              : 'other'
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        return {
          input,
          path: resolved || input,
          kind: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'other',
          error: formatFileError(error)
        }
      }
    })
  )
  return { ok: true, entries }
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
          error: translate("文件超过内置预览大小上限（{0} MB），请使用外部方式打开", { 0: MAX_MEDIA_FILE_MEGABYTES })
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
        error: translate("文件超过内置文本查看大小上限（4 MB），请使用外部方式打开")
      }
    }

    const buffer = await fs.readFile(resolved)
    const { content, binary, textFormat } = decodeTextBytes(buffer)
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
      textFormat,
      size: buffer.length,
      modifiedAt: stats.mtimeMs
    }
  } catch (error) {
    return { ok: false, path: resolved || undefined, error: formatFileError(error) }
  }
}

async function writeResolvedFile(
  resolved: string,
  content: Uint8Array
): Promise<WriteLocalFileResult> {
  await fs.writeFile(resolved, content)
  const stats = await fs.stat(resolved)
  return { ok: true, path: resolved, size: stats.size, modifiedAt: stats.mtimeMs }
}

export async function writeLocalFile(
  rawPath: string,
  content: string,
  baseDir?: string,
  textFormat?: LocalTextFormat
): Promise<WriteLocalFileResult> {
  let resolved = ''
  try {
    if (typeof content !== 'string') {
      return { ok: false, error: translate("写入内容格式无效") }
    }
    resolved = resolveLocalPath(rawPath, baseDir)
    const stats = await fs.stat(resolved)
    if (stats.isDirectory()) {
      return { ok: false, path: resolved, error: translate("目标是目录，无法写入") }
    }
    // Older callers omit metadata. Recover it only for editable text files.
    if (textFormat === undefined) {
      if (!stats.isFile() || stats.size > MAX_EDITABLE_FILE_BYTES) {
        return { ok: false, path: resolved, error: translate("写入内容格式无效") }
      }
      const original = decodeTextBytes(await fs.readFile(resolved))
      if (original.binary) {
        return { ok: false, path: resolved, error: translate("写入内容格式无效") }
      }
      textFormat = original.textFormat
    }
    return await writeResolvedFile(resolved, encodeTextBytes(content, textFormat))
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
      return { ok: false, path: resolved, error: translate("无法调用系统应用打开：{0}", { 0: openError }) }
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
        return { ok: false, path: resolved, error: translate("无法调用系统文件管理器：{0}", { 0: openError }) }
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
      return { ok: false, path: resolved, error: translate("目标是目录，无法按文件读取") }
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
        error: translate("文件大小 {0} 字节超过读取上限 {1} 字节", { 0: stats.size, 1: maxBytes })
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

    const decoded = decodeTextBytes(buffer)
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
      return { ok: false, path: resolved, error: translate("目标是目录，无法写入") }
    }
    return await writeResolvedFile(resolved, data)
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
      return { ok: false, path: resolved, error: translate("目标路径已存在且不是目录") }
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
      return { ok: false, path: resolved, error: translate("拒绝删除文件系统根目录") }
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
      return { ok: false, fromPath: resolved, toPath: resolvedNew, error: translate("不能重命名文件系统根目录") }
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
        error: translate("目标路径已存在：{0}", { 0: resolvedNew })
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
