import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ensureMetricHostSelected,
  getDefaultMetricHostIds,
  parseMetricsSelectionStore,
  resolveVisibleMetricHosts,
  serializeMetricsSelectionStore
} from '../src/renderer/src/utils/metrics-card-selection.ts'

const HOSTS = [
  { id: 'host-a', alias: 'alpha' },
  { id: 'host-b', alias: 'beta' },
  { id: 'host-c', alias: 'gamma' }
]

test('default dashboard selection prefers a valid host and falls back to the first host', () => {
  assert.deepEqual(getDefaultMetricHostIds([]), [])
  assert.deepEqual(getDefaultMetricHostIds([HOSTS[0]]), ['host-a'])
  assert.deepEqual(getDefaultMetricHostIds(HOSTS), ['host-a'])
})

test('default dashboard selection uses the preferred host only when it exists', () => {
  assert.deepEqual(getDefaultMetricHostIds(HOSTS, 'host-b'), ['host-b'])
  assert.deepEqual(getDefaultMetricHostIds(HOSTS, 'host-missing'), ['host-a'])
})

test('renders only explicitly selected hosts in host order, including an empty selection', () => {
  assert.deepEqual(resolveVisibleMetricHosts(HOSTS, []), [])
  assert.deepEqual(resolveVisibleMetricHosts(HOSTS, ['host-c', 'host-a']), [
    HOSTS[0],
    HOSTS[2]
  ])
  assert.deepEqual(resolveVisibleMetricHosts([HOSTS[0]], []), [])
  assert.deepEqual(resolveVisibleMetricHosts(HOSTS, ['host-missing']), [])
})

test('reopening a deleted host card adds it back to the selection', () => {
  const afterDelete = ['host-a'].filter((id) => id !== 'host-b')
  const reopened = ensureMetricHostSelected(afterDelete, 'host-b')
  assert.deepEqual(reopened, ['host-a', 'host-b'])
  assert.deepEqual(resolveVisibleMetricHosts(HOSTS, reopened), [HOSTS[0], HOSTS[1]])
  assert.equal(ensureMetricHostSelected(reopened, 'host-a'), reopened)

  const fromEmpty = ensureMetricHostSelected([], 'host-c')
  assert.deepEqual(resolveVisibleMetricHosts(HOSTS, fromEmpty), [HOSTS[2]])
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
