export const MAX_DIRECTORY_ENTRIES = 500
export const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024

export type LocalFileMediaKind = 'image' | 'pdf'

export interface LocalFileMediaFormat {
  kind: LocalFileMediaKind
  mimeType: string
}

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon'
}

export function getLocalFileMediaFormat(filePath: string): LocalFileMediaFormat | null {
  const trimmed = filePath.trim().replace(/[\\/]+$/, '')
  const fileName = trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
  const dotIndex = fileName.lastIndexOf('.')
  if (dotIndex <= 0) return null

  const extension = fileName.slice(dotIndex).toLowerCase()
  if (extension === '.pdf') {
    return { kind: 'pdf', mimeType: 'application/pdf' }
  }

  const mimeType = IMAGE_MIME_BY_EXTENSION[extension]
  return mimeType ? { kind: 'image', mimeType } : null
}

export function decodeTextBytes(bytes: Uint8Array): { content: string; binary: boolean } {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      content: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      binary: false
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      content: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      binary: false
    }
  }

  const payload =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes
  const sniffLength = Math.min(payload.length, 8192)
  for (let i = 0; i < sniffLength; i += 1) {
    if (payload[i] === 0) {
      return { content: '', binary: true }
    }
  }

  try {
    return {
      content: new TextDecoder('utf-8', { fatal: true }).decode(payload),
      binary: false
    }
  } catch {
    return { content: '', binary: true }
  }
}

export function formatByteSize(bytes?: number, emptyFallback = '0 B'): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return emptyFallback
  if (bytes === 0) return emptyFallback === '' ? '0 B' : emptyFallback
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const formatted =
    unitIndex === 0 || value >= 100
      ? String(Math.round(value))
      : value.toFixed(1).replace(/\.0$/, '')
  return `${formatted} ${units[unitIndex]}`
}

export function compareLocalFileEntries(
  left: { isDirectory: boolean; name: string },
  right: { isDirectory: boolean; name: string }
): number {
  if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
  return left.name.localeCompare(right.name, 'zh-CN', {
    numeric: true,
    sensitivity: 'base'
  })
}
