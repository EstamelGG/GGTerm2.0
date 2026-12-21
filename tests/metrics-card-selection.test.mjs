import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseMetricsSelectionStore,
  resolveVisibleMetricHosts,
  serializeMetricsSelectionStore,
  shouldChooseMetricCards,
  toggleMetricHostSelection
} from '../src/renderer/src/utils/metrics-card-selection.ts'

const HOSTS = [
  { id: 'host-a', alias: 'alpha' },
  { id: 'host-b', alias: 'beta' },
  { id: 'host-c', alias: 'gamma' }
]

test('only multi-host sessions require choosing which metric cards to show', () => {
  assert.equal(shouldChooseMetricCards('session', 0), false)
  assert.equal(shouldChooseMetricCards('session', 1), false)
  assert.equal(shouldChooseMetricCards('session', 2), true)
  assert.equal(shouldChooseMetricCards('asset', 2), false)
})

test('single-host sessions and asset mode show cards directly', () => {
  assert.deepEqual(resolveVisibleMetricHosts('session', [HOSTS[0]], []), [HOSTS[0]])
  assert.deepEqual(resolveVisibleMetricHosts('asset', HOSTS, []), HOSTS)
})

test('multi-host sessions render only explicitly selected hosts in host order', () => {
  assert.deepEqual(resolveVisibleMetricHosts('session', HOSTS, []), [])
  assert.deepEqual(resolveVisibleMetricHosts('session', HOSTS, ['host-c', 'host-a']), [
    HOSTS[0],
    HOSTS[2]
  ])
  assert.deepEqual(resolveVisibleMetricHosts('session', HOSTS, ['host-missing']), [])
})

test('toggles host selection without duplicating ids', () => {
  assert.deepEqual(toggleMetricHostSelection([], 'host-a'), ['host-a'])
  assert.deepEqual(toggleMetricHostSelection(['host-a'], 'host-b'), ['host-a', 'host-b'])
  assert.deepEqual(toggleMetricHostSelection(['host-a', 'host-b'], 'host-a'), ['host-b'])
  assert.deepEqual(toggleMetricHostSelection(['host-a'], ''), ['host-a'])
})

test('persisted selection store tolerates malformed or stale data', () => {
  assert.deepEqual(parseMetricsSelectionStore(null), {})
  assert.deepEqual(parseMetricsSelectionStore('not-json'), {})
  assert.deepEqual(parseMetricsSelectionStore('[]'), {})
  assert.deepEqual(
    parseMetricsSelectionStore(
      JSON.stringify({
        'thread-1': ['host-a', 'host-a', 42, '', 'host-b'],
        'thread-2': 'host-c',
        'thread-3': []
      })
    ),
    { 'thread-1': ['host-a', 'host-b'], 'thread-3': [] }
  )
})

test('serializes selection store as JSON', () => {
  const store = { 'thread-1': ['host-b', 'host-c'] }
  assert.equal(serializeMetricsSelectionStore(store), JSON.stringify(store))
  assert.deepEqual(parseMetricsSelectionStore(serializeMetricsSelectionStore(store)), store)
})
