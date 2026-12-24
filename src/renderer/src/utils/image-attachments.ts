import { translate } from '@shared/i18n'
import type { ImageAttachmentInput } from '@shared/types'

export const MAX_IMAGE_ATTACHMENTS = 6

const MAX_SOURCE_BYTES = 15 * 1024 * 1024
const MAX_DIMENSION = 2048
const KEEP_ORIGINAL_BYTES = 4 * 1024 * 1024
const ALLOWED_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp'
])
const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp'
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(translate("图片读取失败")))
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error(translate("图片读取失败")))
    reader.readAsDataURL(blob)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(translate("图片解析失败")))
    image.src = src
  })
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mediaType: string,
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(translate("图片处理失败")))),
      mediaType,
      quality
    )
  })
}

function getMediaType(file: File): string | null {
  const declared = file.type.split(';')[0]?.trim().toLowerCase() ?? ''
  if (ALLOWED_MEDIA_TYPES.has(declared)) return declared
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXTENSION[extension] ?? null
}

export async function fileToImageAttachment(file: File): Promise<ImageAttachmentInput> {
  if (file.size <= 0) throw new Error(translate("图片为空"))
  if (file.size > MAX_SOURCE_BYTES) throw new Error(translate("单张图片不能超过 15MB"))

  const mediaType = getMediaType(file)
  if (!mediaType) throw new Error(translate("仅支持 PNG、JPEG、WebP、GIF 或 BMP 图片"))

  let dataUrl = await readAsDataUrl(file)
  const image = await loadImage(dataUrl)
  let outputMediaType = mediaType
  const longestSide = Math.max(image.naturalWidth, image.naturalHeight)

  if (longestSide > MAX_DIMENSION || file.size > KEEP_ORIGINAL_BYTES) {
    const scale = Math.min(1, MAX_DIMENSION / longestSide)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (context) {
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      let blob = await canvasToBlob(
        canvas,
        mediaType === 'image/png' ? 'image/png' : 'image/jpeg',
        mediaType === 'image/png' ? undefined : 0.9
      )
      outputMediaType = mediaType === 'image/png' ? 'image/png' : 'image/jpeg'
      if (blob.size > KEEP_ORIGINAL_BYTES && outputMediaType === 'image/png') {
        blob = await canvasToBlob(canvas, 'image/jpeg', 0.9)
        outputMediaType = 'image/jpeg'
      }
      dataUrl = await readAsDataUrl(blob)
    }
  }

  const commaIndex = dataUrl.indexOf(',')
  if (commaIndex < 0) throw new Error(translate("图片读取失败"))
  const data = dataUrl.slice(commaIndex + 1)
  if (!data) throw new Error(translate("图片读取失败"))
  return {
    data,
    mediaType: outputMediaType,
    name: file.name.trim() || translate("粘贴的图片")
  }
}
