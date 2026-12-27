import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const folder = (id, parentId = null) => ({ id, name: id.toUpperCase(), parentId })
const folders = [
  folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d'),
  folder('x', 'y'), folder('y', 'x'), folder('z', 'x'), folder('self', 'self'),
  folder('orphan', 'missing')
]

test('folder parent validation rejects cycles and missing parents but allows repairs', async t => {
  const load = await loadModules(t)
  const { isValidFolderParent } = await load('/src/shared/host-utils.ts')
  for (const parent of ['a', 'b', 'c', 'missing', '', 'x', 'z', 'self', 'orphan']) {
    assert.equal(isValidFolderParent(folders, 'a', parent), false, parent)
  }
  assert.equal(isValidFolderParent(folders, 'a', 'd'), true)
  assert.equal(isValidFolderParent(folders, 'new', 'b'), true)
  assert.equal(isValidFolderParent(folders, 'x', null), true)
  assert.equal(isValidFolderParent(folders, 'x', 'c'), true)
})

test('folder index makes legacy cycles and orphans reachable once without changing persisted rows', async t => {
  const load = await loadModules(t)
  const { buildFolderIndex, buildFolderPath, indexHostIdsByFolder } = await load('/src/shared/host-utils.ts')
  const original = structuredClone(folders)
  const { byId, byParent } = buildFolderIndex(folders)
  const visited = new Set()
  const queue = [...byParent.get(null)]
  for (const row of queue) {
    assert.ok(!visited.has(row.id))
    visited.add(row.id)
    queue.push(...(byParent.get(row.id) ?? []))
  }
  assert.deepEqual(visited, new Set(folders.map(row => row.id)))
  assert.deepEqual(folders, original)
  assert.equal(buildFolderPath(byId, 'c'), 'A / B / C')
  assert.equal(buildFolderPath(byId, 'self'), 'SELF')
  assert.equal(buildFolderPath(byId, 'orphan'), 'ORPHAN')
  assert.match(buildFolderPath(byId, 'z'), /X \/ Z$/)

  const grouped = indexHostIdsByFolder(byId, [
    { id: 'first', folderId: 'c' }, { id: 'second', folderId: 'a' },
    { id: 'third', folderId: 'b' }, { id: 'fourth', folderId: 'z' },
    { id: 'fifth', folderId: null }
  ])
  assert.deepEqual(grouped.get('a'), ['first', 'second', 'third'])
  assert.deepEqual(grouped.get('b'), ['first', 'third'])
  assert.deepEqual(grouped.get('x'), ['fourth'])
})

test('folder index preserves sibling order and accepts child-first input', async t => {
  const load = await loadModules(t)
  const { buildFolderIndex } = await load('/src/shared/host-utils.ts')
  const rows = [folder('c', 'a'), folder('a'), folder('d'), folder('b', 'a')]
  const { byParent } = buildFolderIndex(rows)
  assert.deepEqual(byParent.get('a'), [rows[0], rows[3]])
  assert.deepEqual(byParent.get(null), [rows[1], rows[2]])
})
