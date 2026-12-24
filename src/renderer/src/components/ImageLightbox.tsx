import { translate } from '@shared/i18n'
import { CloseIcon } from './Icons'
import { Modal } from './Modal'

export interface ImageLightboxSource {
  src: string
  alt: string
}

interface ImageLightboxProps {
  image: ImageLightboxSource | null
  onClose: () => void
}

export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  if (!image) return null

  return (
    <Modal
      open
      onClose={onClose}
      bare
      ariaLabel={translate("查看大图")}
      overlayClassName="bg-black/80 backdrop-blur-[2px]"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label={translate("关闭大图")}
        title={translate("关闭")}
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
    </Modal>
  )
}
