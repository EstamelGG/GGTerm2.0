import { translate } from './i18n'

export const MAX_DIRECTORY_ENTRIES = 500
export const MAX_EDITABLE_FILE_BYTES = 4 * 1024 * 1024

export interface LocalTextFormat {
  encoding: 'utf8' | 'utf16le' | 'utf16be'
  bom: boolean
  lineEnding: 'lf' | 'crlf' | 'cr'
}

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

type DecodedText =
  | { binary: false; content: string; textFormat: LocalTextFormat }
  | { binary: true; content: ''; textFormat?: undefined }

export function decodeTextBytes(bytes: Uint8Array): DecodedText {
  const binary = { content: '', binary: true } as const
  const littleEndian = bytes[0] === 0xff && bytes[1] === 0xfe
  const bigEndian = bytes[0] === 0xfe && bytes[1] === 0xff
  const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const encoding = littleEndian ? 'utf16le' : bigEndian ? 'utf16be' : 'utf8'
  const offset = littleEndian || bigEndian ? 2 : utf8Bom ? 3 : 0
  const label = littleEndian ? 'utf-16le' : bigEndian ? 'utf-16be' : 'utf-8'
  try {
    // Strip exactly one BOM. A second U+FEFF belongs to the document.
    const content = new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(offset))
    if (content.includes('\0')) return binary
    const newline = content.match(/\r\n?|\n/)?.[0]
    const lineEnding = newline === '\r\n' ? 'crlf' : newline === '\r' ? 'cr' : 'lf'
    return { content, binary: false, textFormat: { encoding, bom: offset > 0, lineEnding } }
  } catch {
    return binary
  }
}

/** Accept editor text with normalized newlines and restore the original file format. */
export function encodeTextBytes(content: string, textFormat?: LocalTextFormat): Uint8Array<ArrayBuffer> {
  if (/[\ud800-\udfff]/u.test(content)) {
    throw new Error(translate("输入包含不完整的 Unicode 字符"))
  }
  if (textFormat === undefined) return new TextEncoder().encode(content)
  if (
    !textFormat ||
    !['utf8', 'utf16le', 'utf16be'].includes(textFormat.encoding) ||
    typeof textFormat.bom !== 'boolean' ||
    !['lf', 'crlf', 'cr'].includes(textFormat.lineEnding)
  ) {
    throw new Error(translate("写入内容格式无效"))
  }

  const { encoding, bom, lineEnding } = textFormat
  const newline = lineEnding === 'crlf' ? '\r\n' : lineEnding === 'cr' ? '\r' : '\n'
  const value = (bom ? '\ufeff' : '') + content.replace(/\r\n?|\n/g, newline)
  if (encoding === 'utf8') return new TextEncoder().encode(value)
  const bytes = new Uint8Array(value.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < value.length; i++) {
    view.setUint16(i * 2, value.charCodeAt(i), encoding === 'utf16le')
  }
  return bytes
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
