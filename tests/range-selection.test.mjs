import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveSelectionRange, toggleSelection } from '../src/renderer/src/hooks/useRangeSelection.ts'

function row(key, { hidden = false, width = 100, height = 32, connected = true } = {}) {
  return {
    dataset: { key }, isConnected: connected,
    closest: selector => hidden && selector === '[aria-hidden="true"]' ? {} : null,
    getBoundingClientRect: () => ({ width, height })
  }
}

const keyOf = element => element.dataset.key
const select = (rows, anchor, target) =>
  resolveSelectionRange(rows, keyOf, anchor, target, target?.dataset.key ?? 'fallback')

test('Shift selects visible siblings in DOM order regardless of direction', () => {
  const a = row('a'), b = row('b'), c = row('c')
  const rows = [a, row('collapsed', { hidden: true }), b, row(null), row('zero', { height: 0 }), c]
  assert.deepEqual(select(rows, a, c), { anchor: a, keys: ['a', 'b', 'c'] })
  assert.deepEqual(select(rows, c, a), { anchor: c, keys: ['a', 'b', 'c'] })
  assert.deepEqual(select(rows, b, b), { anchor: b, keys: ['b'] })
})

test('sidebar anchor uses the clicked DOM occurrence of a pinned thread', () => {
  const pinned = row('thread:x'), repeat = row('thread:x'), end = row('thread:y')
  const rows = [pinned, row('project:p'), repeat, end]
  assert.deepEqual(select(rows, repeat, end).keys, ['thread:x', 'thread:y'])
  assert.deepEqual(select(rows, pinned, repeat).keys, ['thread:x', 'project:p', 'thread:x'])
})

test('a filtered, collapsed or detached anchor restarts at the target, a missing target preserves the anchor', () => {
  const target = row('target'), other = row('other'), hidden = row('hidden', { hidden: true })
  const detached = row('detached', { connected: false })
  const rows = [hidden, detached, other, target]
  for (const anchor of [null, hidden, detached, row('filtered')]) {
    assert.deepEqual(select(rows, anchor, target), { anchor: target, keys: ['target'] })
  }
  assert.deepEqual(select(rows, other, null), { anchor: other, keys: ['fallback'] })
  assert.deepEqual(select(rows, other, hidden), { anchor: hidden, keys: ['hidden'] })
})

test('Ctrl/Cmd can seed an empty multi-selection from the active item and then toggle independently', () => {
  const first = toggleSelection(new Set(), 'b', () => 'a')
  assert.deepEqual([...first], ['a', 'b'])
  const second = toggleSelection(first, 'c', () => 'ignored')
  assert.deepEqual([...second], ['a', 'b', 'c'])
  assert.deepEqual([...toggleSelection(second, 'b')], ['a', 'c'])
  assert.deepEqual([...first], ['a', 'b'])
  assert.deepEqual([...toggleSelection(new Set(), 'a', () => 'a')], ['a'])
})
