import { translate } from '@shared/i18n'
import type {
  ListLocalDirectoryResult,
  LocalFileEntry,
  ReadLocalFileResult,
  WriteLocalFileResult
} from '@shared/ipc'
import { hasExplicitPathRoot } from '@shared/local-path'

const MAX_DIRECTORY_ENTRIES = 500
const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024
function previewWriteError(): string {
  return translate("浏览器预览保存失败，请允许编辑该目录或在桌面端保存")
}

interface BrowserFileWritable {
  write: (data: string | Blob | BufferSource) => Promise<void>
  close: () => Promise<void>
}

export interface BrowserFileHandle {
  kind: 'file'
  name: string
  getFile: () => Promise<File>
  createWritable?: () => Promise<BrowserFileWritable>
}

export interface BrowserDirectoryHandle {
  kind: 'directory'
  name: string
  values: () => AsyncIterableIterator<BrowserFileHandle | BrowserDirectoryHandle>
  getDirectoryHandle: (name: string) => Promise<BrowserDirectoryHandle>
  getFileHandle: (name: string) => Promise<BrowserFileHandle>
  isSameEntry?: (other: BrowserDirectoryHandle) => Promise<boolean>
}

interface PickedRoot {
  rootPath: string
  handle: BrowserDirectoryHandle
}

interface ResolvedPickedTarget {
  root: PickedRoot
  segments: string[]
  path: string
}

const pickedRoots = new Map<string, PickedRoot>()

function normalizePath(input: string): string {
  const normalized = input.trim().replace(/\\/g, '/').replace(/\/+/g, '/')
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

function normalizeSegments(segments: readonly string[]): string[] | null {
  const result: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (result.length === 0) return null
      result.pop()
      continue
    }
    result.push(segment)
  }
  return result
}

function findRootMatch(path: string): { root: PickedRoot; rest: string } | null {
  for (const root of pickedRoots.values()) {
    if (path === root.rootPath) return { root, rest: '' }
    if (path.startsWith(`${root.rootPath}/`)) {
      return { root, rest: path.slice(root.rootPath.length + 1) }
    }
  }
  return null
}

function resolvePickedTarget(rawPath: string, baseDir?: string): ResolvedPickedTarget | null {
  const normalizedRaw = normalizePath(rawPath)
  if (!normalizedRaw) return null

  let match = findRootMatch(normalizedRaw)
  if (!match && baseDir && !hasExplicitPathRoot(normalizedRaw)) {
    const normalizedBase = normalizePath(baseDir)
    if (normalizedBase) {
      match = findRootMatch(normalizePath(`${normalizedBase}/${normalizedRaw}`))
    }
  }
  if (!match) return null

  const segments = normalizeSegments(match.rest.split('/'))
  if (!segments) return null
  return {
    root: match.root,
    segments,
    path: [match.root.rootPath, ...segments].join('/')
  }
}

async function getDirectoryHandleAt(
  root: PickedRoot,
  segments: readonly string[]
): Promise<BrowserDirectoryHandle> {
  let current = root.handle
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment)
  }
  return current
}

async function getEntryHandleAt(
  root: PickedRoot,
  segments: readonly string[]
): Promise<BrowserFileHandle | BrowserDirectoryHandle> {
  if (segments.length === 0) return root.handle
  const parent = await getDirectoryHandleAt(root, segments.slice(0, -1))
  const name = segments[segments.length - 1]!
  try {
    return await parent.getFileHandle(name)
  } catch {
    return await parent.getDirectoryHandle(name)
  }
}

function describeFileError(error: unknown): string {
  const errorName =
    typeof error === 'object' && error && 'name' in error
      ? String((error as { name: unknown }).name)
      : ''
  switch (errorName) {
    case 'NotFoundError':
      return translate("文件或目录不存在")
    case 'NotAllowedError':
      return translate("浏览器未授予该目录的访问权限")
    case 'SecurityError':
      return translate("浏览器安全策略不允许访问该目录")
    case 'TypeMismatchError':
      return translate("目标类型与预期不符")
    case 'NoModificationAllowedError':
      return translate("该文件当前不可修改")
    default:
      return error instanceof Error && error.message ? error.message : translate("浏览器本地文件访问失败")
  }
}

function decodeTextBuffer(buffer: ArrayBuffer): { content: string; binary: boolean } {
  const bytes = new Uint8Array(buffer)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { content: new TextDecoder('utf-16le').decode(bytes.subarray(2)), binary: false }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const payload = bytes.subarray(2)
    const swapped = new Uint8Array(payload.length - (payload.length % 2))
    for (let i = 0; i + 1 < payload.length; i += 2) {
      swapped[i] = payload[i + 1]!
      swapped[i + 1] = payload[i]!
    }
    return { content: new TextDecoder('utf-16le').decode(swapped), binary: false }
  }

  const payload =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes
  const sniffLength = Math.min(payload.length, 8192)
  for (let i = 0; i < sniffLength; i += 1) {
    if (payload[i] === 0) return { content: '', binary: true }
  }
  try {
    return { content: new TextDecoder('utf-8', { fatal: true }).decode(payload), binary: false }
  } catch {
    return { content: '', binary: true }
  }
}

export async function registerPickedDirectory(handle: BrowserDirectoryHandle): Promise<string> {
  for (const root of pickedRoots.values()) {
    if (root.handle === handle) return root.rootPath
    if (root.handle.isSameEntry) {
      const same = await root.handle.isSameEntry(handle).catch(() => false)
      if (same) return root.rootPath
    }
  }

  const baseName = handle.name || translate("本地目录")
  let rootPath = baseName
  let suffix = 2
  while (pickedRoots.has(rootPath)) {
    rootPath = `${baseName} (${suffix})`
    suffix += 1
  }
  pickedRoots.set(rootPath, { rootPath, handle })
  return rootPath
}

export async function listPickedDirectory(
  rawPath: string,
  baseDir?: string
): Promise<ListLocalDirectoryResult | null> {
  const target = resolvePickedTarget(rawPath, baseDir)
  if (!target) return null

  try {
    const directory = await getDirectoryHandleAt(target.root, target.segments)
    const entries: LocalFileEntry[] = []
    let total = 0

    for await (const handle of directory.values()) {
      total += 1
      if (entries.length >= MAX_DIRECTORY_ENTRIES) continue
      const entryPath = `${target.path}/${handle.name}`
      if (handle.kind === 'directory') {
        entries.push({ name: handle.name, path: entryPath, isDirectory: true })
        continue
      }
      try {
        const file = await handle.getFile()
        entries.push({
          name: handle.name,
          path: entryPath,
          isDirectory: false,
          size: file.size,
          modifiedAt: file.lastModified
        })
      } catch {
        entries.push({ name: handle.name, path: entryPath, isDirectory: false })
      }
    }

    entries.sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', {
        numeric: true,
        sensitivity: 'base'
      })
    })

    return {
      ok: true,
      path: target.path,
      entries,
      total,
      truncated: total > entries.length
    }
  } catch (error) {
    return { ok: false, path: target.path, error: describeFileError(error) }
  }
}

export async function readPickedLocalFile(
  rawPath: string,
  baseDir?: string
): Promise<ReadLocalFileResult | null> {
  const target = resolvePickedTarget(rawPath, baseDir)
  if (!target) return null

  try {
    const entry = await getEntryHandleAt(target.root, target.segments)
    if (entry.kind === 'directory') {
      return { ok: true, path: target.path, kind: 'directory' }
    }

    const file = await entry.getFile()
    if (file.size > MAX_EDITABLE_FILE_BYTES) {
      return {
        ok: true,
        path: target.path,
        kind: 'too-large',
        size: file.size,
        modifiedAt: file.lastModified,
        error: translate("文件超过内置编辑器大小上限，请使用外部方式打开")
      }
    }

    const buffer = await file.arrayBuffer()
    const { content, binary } = decodeTextBuffer(buffer)
    if (binary) {
      return {
        ok: true,
        path: target.path,
        kind: 'binary',
        size: buffer.byteLength,
        modifiedAt: file.lastModified
      }
    }
    return {
      ok: true,
      path: target.path,
      kind: 'text',
      content,
      size: buffer.byteLength,
      modifiedAt: file.lastModified
    }
  } catch (error) {
    return { ok: false, path: target.path, error: describeFileError(error) }
  }
}

export async function writePickedLocalFile(
  rawPath: string,
  content: string,
  baseDir?: string
): Promise<WriteLocalFileResult | null> {
  const target = resolvePickedTarget(rawPath, baseDir)
  if (!target) return null
  if (target.segments.length === 0) {
    return { ok: false, path: target.path, error: translate("目标是目录，无法写入") }
  }
  if (typeof content !== 'string') {
    return { ok: false, path: target.path, error: translate("写入内容格式无效") }
  }

  try {
    const parent = await getDirectoryHandleAt(target.root, target.segments.slice(0, -1))
    const fileHandle = await parent.getFileHandle(target.segments[target.segments.length - 1]!)
    if (!fileHandle.createWritable) {
      return {
        ok: false,
        path: target.path,
        error: translate("当前浏览器不支持保存本地文件，请在桌面端编辑")
      }
    }
    const writable = await fileHandle.createWritable()
    await writable.write(content)
    await writable.close()
    const file = await fileHandle.getFile()
    return {
      ok: true,
      path: target.path,
      size: file.size,
      modifiedAt: file.lastModified
    }
  } catch (error) {
    return {
      ok: false,
      path: target.path,
      error: translate("{0}：{1}", { 0: previewWriteError(), 1: describeFileError(error) })
    }
  }
}
