import { METRIC_TREND_PEAK_MIN_SAMPLES } from '@shared/metrics'

export { METRIC_TREND_PEAK_MIN_SAMPLES }

export interface VisibleTrendPeak {
  x: number
  y: number
  value: number
}

export function hasEnoughMetricTrendSamples(
  values: readonly unknown[],
  minSamples = METRIC_TREND_PEAK_MIN_SAMPLES
): boolean {
  return values.length >= minSamples
}

export function findVisibleTrendPeak(
  values: readonly (number | null | undefined)[],
  maxValue: number,
  totalSlots: number,
  width: number,
  height: number
): VisibleTrendPeak | null {
  const visible = values.slice(-totalSlots)
  if (visible.length === 0) return null

  const padY = 4
  const usableHeight = height - padY * 2
  const scaleMax = Math.max(0.0001, maxValue)
  const offset = totalSlots - visible.length
  let peak: VisibleTrendPeak | null = null

  visible.forEach((value, index) => {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (peak !== null && value <= peak.value)
    ) {
      return
    }
    const clamped = Math.max(0, Math.min(scaleMax, value))
    const slot = Math.max(0, Math.min(totalSlots - 1, offset + index))
    peak = {
      x: (slot / Math.max(1, totalSlots - 1)) * width,
      y: height - padY - (clamped / scaleMax) * usableHeight,
      value
    }
  })

  return peak
}
