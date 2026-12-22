import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('jump hop selection keeps picker order while removing invalid or duplicate ids', async t => {
  const load = await loadModules(t)
  const { normalizeJumpHopSelection } = await load(
    '/src/renderer/src/utils/jump-chain-hops.ts'
  )
  assert.deepEqual(
    normalizeJumpHopSelection(
      ['host-b', 'missing', 'host-a', 'host-b', '', 'self-host'],
      ['host-a', 'host-b', 'host-c']
    ),
    ['host-b', 'host-a']
  )
})

test('jump hop drag reorder moves hosts up, down, and safely ignores invalid ids', async t => {
  const load = await loadModules(t)
  const { reorderJumpHopIds } = await load('/src/renderer/src/utils/jump-chain-hops.ts')
  assert.deepEqual(reorderJumpHopIds(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b'])
  assert.deepEqual(reorderJumpHopIds(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a'])
  assert.deepEqual(reorderJumpHopIds(['a', 'b', 'c'], 'b', 'b'), ['a', 'b', 'c'])
  assert.deepEqual(reorderJumpHopIds(['a', 'b', 'c'], 'missing', 'a'), ['a', 'b', 'c'])
})
