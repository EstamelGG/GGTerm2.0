import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('metric trend peaks wait for 30 sample slots and ignore null values', async (t) => {
  const load = await loadModules(t)
  const {
    findVisibleTrendPeak,
    hasEnoughMetricTrendSamples,
    METRIC_TREND_PEAK_MIN_SAMPLES
  } = await load(
    '/src/renderer/src/utils/metric-trend.ts'
  )

  assert.equal(METRIC_TREND_PEAK_MIN_SAMPLES, 30)
  assert.equal(hasEnoughMetricTrendSamples(new Array(29).fill(null)), false)

  const slots = [...new Array(27).fill(null), 1, null, 5]
  assert.equal(hasEnoughMetricTrendSamples(slots), true)
  const peak = findVisibleTrendPeak(slots, 10, 30, 280, 58)
  assert.equal(peak?.value, 5)

  const zeroSlots = [...new Array(28).fill(null), 0, null]
  assert.equal(findVisibleTrendPeak(zeroSlots, 10, 30, 280, 58)?.value, 0)
  assert.equal(
    findVisibleTrendPeak(new Array(30).fill(null), 10, 30, 280, 58),
    null
  )
})

test('metric trend peaks are calculated independently for each curve', async (t) => {
  const load = await loadModules(t)
  const { findVisibleTrendPeak } = await load(
    '/src/renderer/src/utils/metric-trend.ts'
  )

  const primary = findVisibleTrendPeak(
    [...new Array(27).fill(null), 1, 4, 2],
    10,
    30,
    280,
    58
  )
  const secondary = findVisibleTrendPeak(
    [...new Array(27).fill(null), 3, 2, 5],
    10,
    30,
    280,
    58
  )

  assert.equal(primary?.value, 4)
  assert.ok(Math.abs((primary?.x ?? 0) - (280 * 28) / 29) < 0.001)
  assert.equal(secondary?.value, 5)
  assert.equal(secondary?.x, 280)
  assert.notEqual(primary?.x, secondary?.x)
  assert.equal(findVisibleTrendPeak([], 10, 30, 280, 58), null)
  assert.equal(findVisibleTrendPeak([Number.NaN], 10, 30, 280, 58), null)
})
