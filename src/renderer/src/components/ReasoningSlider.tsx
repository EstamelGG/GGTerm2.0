import { translate } from '@shared/i18n'
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject
} from 'react'
import type { ReasoningEffort } from '@shared/types'
import {
  getReasoningEffortColor,
  getReasoningEffortColorAtRatio,
  getReasoningEffortLabel
} from '@shared/reasoning-effort'

interface ReasoningSliderProps {
  efforts: ReasoningEffort[]
  selectedIndex: number
  selectedLabel: string
  onSelect: (effort: ReasoningEffort) => void
  onPreviewChange?: (index: number | null) => void
  colorTargetRef?: RefObject<HTMLElement | null>
}

interface DragState {
  pointerId: number
  left: number
  width: number
  startX: number
  grabOffset: number
  moved: boolean
}

const DRAG_THRESHOLD = 2

function ratioForIndex(index: number, count: number): number {
  if (index < 0 || count <= 0) return 0
  if (count === 1) return 1
  return Math.max(0, Math.min(1, index / (count - 1)))
}

function indexForRatio(ratio: number, count: number): number {
  if (count <= 1) return 0
  return Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))))
}

function clampRatio(ratio: number): number {
  return Math.max(0, Math.min(1, ratio))
}

export function ReasoningSlider({
  efforts,
  selectedIndex,
  selectedLabel,
  onSelect,
  onPreviewChange,
  colorTargetRef
}: ReasoningSliderProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLSpanElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const previewIndexRef = useRef<number | null>(null)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [dragRatio, setDragRatio] = useState<number | null>(null)
  const [pointerDown, setPointerDown] = useState(false)
  const [dragging, setDragging] = useState(false)

  const count = efforts.length
  const activeIndex = previewIndex ?? selectedIndex
  const snappedRatio = ratioForIndex(activeIndex, count)
  const ratio = count > 1 ? (dragRatio ?? snappedRatio) : snappedRatio
  const activeEffort = activeIndex >= 0 ? efforts[activeIndex] : undefined
  const activeLabel = activeEffort ? getReasoningEffortLabel(activeEffort) : selectedLabel
  const activeColor =
    activeIndex >= 0
      ? getReasoningEffortColorAtRatio(ratio)
      : getReasoningEffortColor(efforts, activeEffort)
  const sliderStyle = activeColor
    ? ({ '--reasoning-color': activeColor } as CSSProperties)
    : undefined

  useLayoutEffect(() => {
    const target = colorTargetRef?.current
    if (!target) return
    if (activeColor) {
      target.style.setProperty('--reasoning-live-color', activeColor)
    } else {
      target.style.removeProperty('--reasoning-live-color')
    }
    return () => {
      target.style.removeProperty('--reasoning-live-color')
    }
  }, [activeColor, colorTargetRef])

  const updatePreview = (index: number | null) => {
    previewIndexRef.current = index
    setPreviewIndex(index)
    onPreviewChange?.(index)
  }

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.pointerType === 'touch' && !event.isPrimary)) return
    const rail = railRef.current
    if (!rail) return
    const rect = rail.getBoundingClientRect()
    if (rect.width <= 0) return

    event.preventDefault()
    rootRef.current?.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)

    const target = event.target
    const onThumb = target instanceof Node && Boolean(thumbRef.current?.contains(target))
    const tickElement =
      !onThumb && target instanceof Element
        ? target.closest<HTMLElement>('[data-effort-index]')
        : null
    const tickIndex =
      tickElement?.dataset.effortIndex === undefined
        ? null
        : Number(tickElement.dataset.effortIndex)
    const currentRatio = ratioForIndex(selectedIndex, count)
    const thumbCenter = rect.left + currentRatio * rect.width
    const pointerRatio = clampRatio((event.clientX - rect.left) / rect.width)
    const clampedTickIndex =
      tickIndex !== null && Number.isFinite(tickIndex)
        ? Math.max(0, Math.min(count - 1, tickIndex))
        : null

    dragRef.current = {
      pointerId: event.pointerId,
      left: rect.left,
      width: rect.width,
      startX: event.clientX,
      grabOffset: onThumb ? event.clientX - thumbCenter : 0,
      moved: false
    }
    setPointerDown(true)
    setDragRatio(
      count > 1
        ? clampedTickIndex !== null
          ? ratioForIndex(clampedTickIndex, count)
          : onThumb
            ? currentRatio
            : pointerRatio
        : null
    )

    if (onThumb) {
      updatePreview(selectedIndex >= 0 ? selectedIndex : null)
      return
    }

    updatePreview(
      clampedTickIndex !== null ? clampedTickIndex : indexForRatio(pointerRatio, count)
    )
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.preventDefault()
    if (count <= 1) return

    if (!drag.moved && Math.abs(event.clientX - drag.startX) > DRAG_THRESHOLD) {
      drag.moved = true
      setDragging(true)
    }
    if (!drag.moved) return

    const ratioFromPointer = clampRatio(
      (event.clientX - drag.left - drag.grabOffset) / drag.width
    )
    setDragRatio(ratioFromPointer)
    const nextIndex = indexForRatio(ratioFromPointer, count)
    if (nextIndex !== previewIndexRef.current) {
      updatePreview(nextIndex)
    }
  }

  const finishPointer = (
    event: PointerEvent<HTMLDivElement>,
    commit: boolean
  ) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return

    let finalIndex = previewIndexRef.current
    if (commit && drag.moved) {
      const ratioFromPointer = clampRatio(
        (event.clientX - drag.left - drag.grabOffset) / drag.width
      )
      finalIndex = indexForRatio(ratioFromPointer, count)
    }

    dragRef.current = null
    setPointerDown(false)
    setDragging(false)
    setDragRatio(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    const selectedEffort = finalIndex !== null ? efforts[finalIndex] : undefined
    if (commit && selectedEffort) onSelect(selectedEffort)
    updatePreview(null)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return
    let nextIndex: number | null = null

    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        nextIndex = selectedIndex < 0 ? 0 : Math.min(count - 1, selectedIndex + 1)
        break
      case 'ArrowLeft':
      case 'ArrowDown':
        nextIndex = selectedIndex < 0 ? 0 : Math.max(0, selectedIndex - 1)
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = count - 1
        break
      default:
        return
    }

    event.preventDefault()
    if (nextIndex === null) return
    const effort = efforts[nextIndex]
    if (effort) onSelect(effort)
  }

  if (count === 0) return null

  return (
    <div
      ref={rootRef}
      role="slider"
      tabIndex={0}
      aria-label={translate("思维强度")}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, count - 1)}
      aria-valuenow={Math.max(0, activeIndex)}
      aria-valuetext={activeLabel}
      data-default={activeIndex < 0 ? 'true' : 'false'}
      data-pointer-down={pointerDown ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      style={sliderStyle}
      className="reasoning-slider"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishPointer(event, true)}
      onPointerCancel={(event) => finishPointer(event, false)}
      onLostPointerCapture={(event) => finishPointer(event, false)}
      onKeyDown={handleKeyDown}
    >
      <div className="reasoning-slider-track">
        {activeIndex >= 0 && (
          <span
            className="reasoning-slider-fill"
            style={{
              width: `calc(${(13 - 26 * ratio).toFixed(3)}px + ${(ratio * 100).toFixed(3)}%)`
            }}
          />
        )}
        <span className="reasoning-slider-ticks">
          {efforts.map((effort, index) => (
            <span
              key={effort}
              className="reasoning-slider-tick"
              data-effort-index={index}
              data-selected={index <= activeIndex ? 'true' : 'false'}
              style={{
                left: `${ratioForIndex(index, count) * 100}%`
              }}
              title={getReasoningEffortLabel(effort)}
            />
          ))}
        </span>
      </div>
      <div ref={railRef} className="reasoning-slider-thumb-rail" aria-hidden="true">
        {activeIndex >= 0 && (
          <span
            ref={thumbRef}
            className="reasoning-slider-thumb"
            style={{ left: `${ratio * 100}%` }}
          />
        )}
      </div>
    </div>
  )
}
