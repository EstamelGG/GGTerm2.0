import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const {
  canAttemptHostMetricsSample,
  HOST_METRICS_FAILURE_RETRY_MS,
  HOST_METRICS_POLL_INTERVAL_MS,
  recordHostMetricsFailure
} = await loader.load('/src/renderer/src/utils/metrics-poll-backoff.ts')

test('metrics polling stays at 5s and backs off 30s after a failure', () => {
  assert.equal(HOST_METRICS_POLL_INTERVAL_MS, 5_000)
  assert.equal(HOST_METRICS_FAILURE_RETRY_MS, 30_000)

  assert.equal(canAttemptHostMetricsSample(undefined, 1_000), true)
  const failedAt = 10_000
  const state = recordHostMetricsFailure(undefined, failedAt)
  assert.deepEqual(state, {
    consecutiveFailures: 1,
    nextRetryAt: failedAt + 30_000
  })
  assert.equal(canAttemptHostMetricsSample(state, failedAt + 4_999), false)
  assert.equal(canAttemptHostMetricsSample(state, failedAt + 29_999), false)
  assert.equal(canAttemptHostMetricsSample(state, failedAt + 30_000), true)
})

test('manual retry bypasses cooldown and repeated failures extend backoff', () => {
  const first = recordHostMetricsFailure(undefined, 10_000)
  assert.equal(canAttemptHostMetricsSample(first, 15_000, { manual: true }), true)

  const second = recordHostMetricsFailure(first, 40_000)
  assert.deepEqual(second, {
    consecutiveFailures: 2,
    nextRetryAt: 70_000
  })
  assert.equal(canAttemptHostMetricsSample(second, 69_999), false)
  assert.equal(canAttemptHostMetricsSample(second, 70_000), true)
})
