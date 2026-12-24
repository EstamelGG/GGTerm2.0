import {
  HOST_METRICS_FAILURE_RETRY_MS,
  HOST_METRICS_POLL_INTERVAL_MS
} from '@shared/metrics'

export { HOST_METRICS_FAILURE_RETRY_MS, HOST_METRICS_POLL_INTERVAL_MS }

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
