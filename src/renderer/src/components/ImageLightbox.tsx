import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CloseIcon } from './Icons'

export interface ImageLightboxSource {
  src: string
  alt: string
}

interface ImageLightboxProps {
  image: ImageLightboxSource | null
  onClose: () => void
}

export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  const overlayZIndex = useOverlayZIndex(Boolean(image))

  useEffect(() => {
    if (!image) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [image, onClose])

  if (!image || overlayZIndex === null) return null

  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/80 p-4 backdrop-blur-[2px]"
      style={{ zIndex: overlayZIndex }}
      role="dialog"
      aria-modal="true"
      aria-label="查看大图"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="关闭大图"
        title="关闭"
        className="absolute right-4 top-4 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white transition-colors hover:bg-black/65"
      >
        <CloseIcon size={15} />
      </button>
      <img
        src={image.src}
        alt={image.alt}
        className="max-h-[90vh] max-w-[92vw] rounded-xl bg-white object-contain shadow-2xl"
        draggable={false}
      />
    </div>,
    document.body
  )
}
