export const HOST_METRICS_POLL_INTERVAL_MS = 5_000
export const HOST_METRICS_FAILURE_RETRY_MS = 30_000

export interface HostMetricsBackoffState {
  consecutiveFailures: number
  nextRetryAt: number
}

export function recordHostMetricsFailure(
  previous: HostMetricsBackoffState | undefined,
  now: number
): HostMetricsBackoffState {
  return {
    consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1,
    nextRetryAt: now + HOST_METRICS_FAILURE_RETRY_MS
  }
}

export function canAttemptHostMetricsSample(
  state: HostMetricsBackoffState | undefined,
  now: number,
  options: { manual?: boolean } = {}
): boolean {
  if (options.manual) return true
  if (!state) return true
  return now >= state.nextRetryAt
}
