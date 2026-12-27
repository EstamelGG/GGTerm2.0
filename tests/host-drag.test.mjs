import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const {
  buildHostDragIds,
  getMovableHostIds,
  hasHostDragType,
  HOST_DRAG_ID_MIME,
  HOST_DRAG_IDS_MIME,
  isPointInsideDropRect,
  parseHostDragPayload,
  serializeHostDragIds
} = await loader.load('/src/renderer/src/utils/host-drag.ts')

test('dragging a selected host includes all selected host ids in order', () => {
  const selection = new Set(['host-b', 'host-a', 'host-c'])
  const ids = buildHostDragIds(selection, 'host-a')

  assert.deepEqual(ids, ['host-b', 'host-a', 'host-c'])
  assert.equal(serializeHostDragIds(ids), '["host-b","host-a","host-c"]')
})

test('dragging an unselected host only carries that host', () => {
  assert.deepEqual(buildHostDragIds(new Set(['host-a', 'host-b']), 'host-c'), ['host-c'])
  assert.deepEqual(buildHostDragIds(new Set(), 'host-c'), ['host-c'])
  assert.deepEqual(buildHostDragIds(new Set(['host-a']), ''), [])
})

test('selection and serialization deduplicate while preserving first-seen order', () => {
  const selection = ['host-b', 'host-a', 'host-b', '', 42, 'host-c', 'host-a']

  assert.deepEqual(buildHostDragIds(selection, 'host-a'), ['host-b', 'host-a', 'host-c'])
  assert.equal(serializeHostDragIds(['host-b', 'host-a', 'host-b', 'host-c']), '["host-b","host-a","host-c"]')
})

test('multi payload parsing prefers valid data and falls back to legacy single-id data', () => {
  const multi = serializeHostDragIds(['host-a', 'host-b'])

  assert.deepEqual(parseHostDragPayload(multi, 'legacy-host'), ['host-a', 'host-b'])
  assert.deepEqual(parseHostDragPayload('', 'legacy-host'), ['legacy-host'])
  assert.deepEqual(parseHostDragPayload(null, ' legacy-host '), ['legacy-host'])
  assert.deepEqual(parseHostDragPayload('["broken"', 'legacy-host'), ['legacy-host'])
  assert.deepEqual(parseHostDragPayload('{"host":"a"}', 'legacy-host'), ['legacy-host'])
})

test('invalid drag payloads are rejected or sanitized without throwing', () => {
  assert.deepEqual(parseHostDragPayload('["broken"', ''), [])
  assert.deepEqual(parseHostDragPayload('{"host":"a"}', ''), [])
  assert.deepEqual(parseHostDragPayload('["host-a", 7, "", null, "host-a", "host-b"]', ''), [
    'host-a',
    'host-b'
  ])
  assert.deepEqual(parseHostDragPayload('   ', ''), [])
})

test('drag MIME detection accepts both multi-id and legacy single-id formats', () => {
  assert.equal(hasHostDragType([HOST_DRAG_IDS_MIME]), true)
  assert.equal(hasHostDragType([HOST_DRAG_ID_MIME]), true)
  assert.equal(hasHostDragType(['text/plain', HOST_DRAG_IDS_MIME]), true)
  assert.equal(hasHostDragType(['text/plain']), false)
})

test('movable ids ignore unknown hosts and duplicates, and skip hosts already in the target folder', () => {
  const hosts = [
    { id: 'host-a', folderId: 'folder-source' },
    { id: 'host-b', folderId: 'folder-target' },
    { id: 'host-c', folderId: null },
    { id: 'host-d', folderId: 'folder-other' }
  ]

  assert.deepEqual(
    getMovableHostIds(
      hosts,
      ['missing', 'host-a', 'host-b', 'host-a', 'host-c', 'host-d'],
      'folder-target'
    ),
    ['host-a', 'host-c', 'host-d']
  )
  assert.deepEqual(getMovableHostIds(hosts, ['host-b'], 'folder-target'), [])
  assert.deepEqual(getMovableHostIds(hosts, ['missing'], 'folder-target'), [])
})

test('null target moves only hosts that are not already at the root', () => {
  const hosts = [
    { id: 'host-a', folderId: null },
    { id: 'host-b', folderId: 'folder-a' },
    { id: 'host-c', folderId: null },
    { id: 'host-d', folderId: 'folder-b' }
  ]

  assert.deepEqual(
    getMovableHostIds(
      hosts,
      ['missing', 'host-a', 'host-b', 'host-b', 'host-c', 'host-d'],
      null
    ),
    ['host-b', 'host-d']
  )
})

test('drop bounds keep the group highlighted only while the pointer remains inside it', () => {
  const rect = { left: 10, top: 20, right: 110, bottom: 220 }

  assert.equal(isPointInsideDropRect(rect, 11, 21), true)
  assert.equal(isPointInsideDropRect(rect, 50, 100), true)
  assert.equal(isPointInsideDropRect(rect, 109, 219), true)
  assert.equal(isPointInsideDropRect(rect, 10, 100), false)
  assert.equal(isPointInsideDropRect(rect, 110, 100), false)
  assert.equal(isPointInsideDropRect(rect, 50, 20), false)
  assert.equal(isPointInsideDropRect(rect, 50, 220), false)
  assert.equal(isPointInsideDropRect(rect, 9, 100), false)
  assert.equal(isPointInsideDropRect(rect, 50, 19), false)
})

test('legacy host payloads decode quoted IDs and reject JSON objects', () => {
  assert.deepEqual(parseHostDragPayload('"quoted"', 'fallback'), ['quoted'])
  assert.deepEqual(parseHostDragPayload('{"id":"x"}', 'fallback'), ['fallback'])
  assert.deepEqual(parseHostDragPayload('"unfinished', 'fallback'), ['fallback'])
})
