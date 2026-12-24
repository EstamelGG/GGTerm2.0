export const METRIC_GREEN = '#10b981'
export const METRIC_RED = '#f43f5e'
export const METRIC_BLUE = '#3b82f6'
export const METRIC_AMBER = '#f59e0b'
export const METRIC_VIOLET = '#8b5cf6'
export const METRIC_IDLE = 'var(--border-control)'

export function getMetricRingColor(percent: number, baseColor: string): string {
  if (percent >= 92) return '#ef4444'
  if (percent >= 80 && baseColor !== METRIC_RED) return METRIC_AMBER
  return baseColor
}
