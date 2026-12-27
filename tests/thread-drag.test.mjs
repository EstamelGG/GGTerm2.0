import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const {
  buildThreadDragIds,
  getMovableThreadIds,
  hasThreadDragType,
  parseThreadDragPayload,
  serializeThreadDragIds,
  THREAD_DRAG_ID_MIME,
  THREAD_DRAG_IDS_MIME
} = await loader.load('/src/renderer/src/utils/thread-drag.ts')

test('dragging a selected thread includes all selected thread ids with a serialized payload', () => {
  const selection = new Set(['thread:a', 'thread:b', 'thread:c'])
  const ids = buildThreadDragIds(selection, 'b')

  assert.deepEqual(ids, ['a', 'b', 'c'])
  assert.equal(serializeThreadDragIds(ids), '["a","b","c"]')
})

test('dragging an unselected thread only moves that thread', () => {
  const selection = new Set(['thread:a', 'thread:c', 'project:p'])

  assert.deepEqual(buildThreadDragIds(selection, 'b'), ['b'])
  assert.deepEqual(buildThreadDragIds(new Set(), 'b'), ['b'])
})

test('mixed selection ignores project keys and preserves order while deduplicating', () => {
  const selection = [
    'project:p',
    'thread:b',
    'thread:a',
    'thread:b',
    'project:q',
    'thread:c',
    'thread:a'
  ]

  assert.deepEqual(buildThreadDragIds(selection, 'a'), ['b', 'a', 'c'])
  assert.equal(serializeThreadDragIds(['a', 'b', 'a', 'c']), '["a","b","c"]')
})

test('multi payload parsing prefers new data and safely falls back to legacy single-id data', () => {
  const multi = serializeThreadDragIds(['a', 'b', 'a'])

  assert.deepEqual(parseThreadDragPayload(multi, 'legacy'), ['a', 'b'])
  assert.deepEqual(parseThreadDragPayload('', 'legacy-thread'), ['legacy-thread'])
  assert.deepEqual(parseThreadDragPayload(null, ' legacy-thread '), ['legacy-thread'])
  assert.deepEqual(parseThreadDragPayload('["broken"', 'legacy-thread'), ['legacy-thread'])
  assert.deepEqual(parseThreadDragPayload('', '["x","x","y"]'), ['x', 'y'])
  assert.deepEqual(parseThreadDragPayload('  ', ''), [])
})

test('drop target filtering removes missing threads, duplicates, and threads already in the project', () => {
  const threads = [
    { id: 'a', projectId: 'source' },
    { id: 'b', projectId: 'target' },
    { id: 'c', projectId: null },
    { id: 'd', projectId: 'other' }
  ]

  assert.deepEqual(
    getMovableThreadIds(threads, ['missing', 'a', 'b', 'a', 'c', 'd'], 'target'),
    ['a', 'c', 'd']
  )
  assert.deepEqual(getMovableThreadIds(threads, ['b'], 'target'), [])
  assert.deepEqual(getMovableThreadIds(threads, ['missing'], 'target'), [])
})

test('drag MIME detection accepts both multi-id and legacy single-id formats', () => {
  assert.equal(hasThreadDragType([THREAD_DRAG_IDS_MIME]), true)
  assert.equal(hasThreadDragType([THREAD_DRAG_ID_MIME]), true)
  assert.equal(hasThreadDragType(['text/plain', THREAD_DRAG_ID_MIME]), true)
  assert.equal(hasThreadDragType(['text/plain']), false)
})

test('legacy thread IDs are opaque except for array payloads', () => {
  assert.deepEqual(parseThreadDragPayload('"quoted"', 'fallback'), ['"quoted"'])
  assert.deepEqual(parseThreadDragPayload('{"id":"x"}', 'fallback'), ['{"id":"x"}'])
  assert.deepEqual(parseThreadDragPayload('["a",null,"a",42]', 'fallback'), ['a'])
})
