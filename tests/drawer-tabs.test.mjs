import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const tabs = [
  { id: 'a', kind: 'new-tab', title: 'A' },
  { id: 'b', kind: 'remote-shell', title: 'B' },
  { id: 'c', kind: 'browser', title: 'C', url: 'https://example.com' }
]

test('drawer tabs reorder before or after the drop target', async (t) => {
  const load = await loadModules(t)
  const { moveDrawerTab } = await load('/src/renderer/src/utils/drawer-tabs.ts')

  assert.deepEqual(
    moveDrawerTab(tabs, 'a', 'c', 'before')?.map((tab) => tab.id),
    ['b', 'a', 'c']
  )
  assert.deepEqual(
    moveDrawerTab(tabs, 'a', 'b', 'after')?.map((tab) => tab.id),
    ['b', 'a', 'c']
  )
  assert.deepEqual(
    moveDrawerTab(tabs, 'c', 'a', 'after')?.map((tab) => tab.id),
    ['a', 'c', 'b']
  )
  assert.equal(moveDrawerTab(tabs, 'a', 'a', 'before'), null)
  assert.equal(moveDrawerTab(tabs, 'a', 'b', 'before'), null)
  assert.equal(moveDrawerTab(tabs, 'missing', 'a', 'before'), null)
})

test('duplicating a browser tab inserts an adjacent copy with a new id', async (t) => {
  const load = await loadModules(t)
  const { duplicateBrowserDrawerTab } = await load(
    '/src/renderer/src/utils/drawer-tabs.ts'
  )

  const result = duplicateBrowserDrawerTab(tabs, 'c', 'copy-c')
  assert.deepEqual(result?.tabs.map((tab) => tab.id), ['a', 'b', 'c', 'copy-c'])
  assert.deepEqual(result?.duplicated, {
    id: 'copy-c',
    kind: 'browser',
    title: 'C',
    url: 'https://example.com'
  })
  assert.equal(duplicateBrowserDrawerTab(tabs, 'a', 'copy-a'), null)
  assert.equal(duplicateBrowserDrawerTab(tabs, 'missing', 'copy'), null)
})

test('tab favicon urls only accept safe image sources', async (t) => {
  const load = await loadModules(t)
  const { sanitizeTabFaviconUrl } = await load('/src/renderer/src/utils/drawer-tabs.ts')

  assert.equal(
    sanitizeTabFaviconUrl('https://example.com/favicon.ico'),
    'https://example.com/favicon.ico'
  )
  assert.equal(
    sanitizeTabFaviconUrl('data:image/png;base64,AAAA'),
    'data:image/png;base64,AAAA'
  )
  assert.equal(sanitizeTabFaviconUrl('javascript:alert(1)'), undefined)
  assert.equal(sanitizeTabFaviconUrl('file:///tmp/favicon.ico'), undefined)
  assert.equal(sanitizeTabFaviconUrl('   '), undefined)
})
