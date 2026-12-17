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
