import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('accessibility snapshot renders hierarchy, states, values and refs', async (t) => {
  const load = await loadModules(t)
  const { buildAccessibilitySnapshot } = await load(
    '/src/main/browser/accessibility-snapshot.ts'
  )
  const nodes = [
    { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Test' }, childIds: ['2'] },
    { nodeId: '2', role: { value: 'main' }, childIds: ['3', '4', '5'] },
    {
      nodeId: '3',
      role: { value: 'heading' },
      name: { value: 'API Explorer' },
      childIds: ['6'],
      properties: [{ name: 'level', value: { value: 1 } }]
    },
    { nodeId: '6', role: { value: 'StaticText' }, name: { value: 'API Explorer' } },
    {
      nodeId: '4',
      role: { value: 'textbox' },
      name: { value: 'Filter' },
      backendDOMNodeId: 10,
      properties: [{ name: 'focusable', value: { value: true } }]
    },
    {
      nodeId: '5',
      role: { value: 'button' },
      name: { value: 'Search' },
      backendDOMNodeId: 11,
      properties: [
        { name: 'focusable', value: { value: true } },
        { name: 'disabled', value: { value: true } }
      ]
    }
  ]
  const snapshot = buildAccessibilitySnapshot(
    nodes,
    [
      { ref: 'e1', placeholder: 'skin', value: 'skin' },
      { ref: 'e2', disabled: true }
    ],
    new Map([
      [10, 'e1'],
      [11, 'e2']
    ])
  )
  assert.match(snapshot, /- main/)
  assert.match(snapshot, /- heading "API Explorer" \[level=1\]/)
  assert.match(snapshot, /- textbox "Filter" \[ref=e1 placeholder="skin"\]: skin/)
  assert.match(snapshot, /- button "Search" \[ref=e2 disabled\]/)
  assert.equal(snapshot.split('\n').filter((line) => line.includes('API Explorer')).length, 1)
})

test('accessibility snapshot filters subtrees and assigns missing interactive AX refs', async (t) => {
  const load = await loadModules(t)
  const { assignMissingAccessibilityRefs, buildAccessibilitySnapshot } = await load(
    '/src/main/browser/accessibility-snapshot.ts'
  )
  const nodes = [
    { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2', '3'] },
    {
      nodeId: '2',
      role: { value: 'navigation' },
      name: { value: 'Top Nav' },
      childIds: ['4']
    },
    {
      nodeId: '4',
      role: { value: 'link' },
      name: { value: 'Pricing' },
      backendDOMNodeId: 20
    },
    {
      nodeId: '3',
      role: { value: 'main' },
      childIds: ['5', '6']
    },
    {
      nodeId: '5',
      role: { value: 'button' },
      name: { value: 'Deploy Service' },
      backendDOMNodeId: 21
    },
    {
      nodeId: '6',
      role: { value: 'generic' },
      backendDOMNodeId: 22,
      properties: [{ name: 'focusable', value: { value: true } }]
    }
  ]
  const refMap = new Map([[20, 'e1']])
  const added = assignMissingAccessibilityRefs(nodes, refMap, 1)
  assert.equal(added, 1)
  assert.equal(refMap.get(21), 'e2')
  assert.equal(refMap.has(22), false)

  const filtered = buildAccessibilitySnapshot(nodes, [], refMap, { filter: 'deploy' })
  assert.match(filtered, /- main/)
  assert.match(filtered, /- button "Deploy Service" \[ref=e2\]/)
  assert.doesNotMatch(filtered, /Pricing/)

  const scopedNodes = [
    { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2', '3'] },
    { nodeId: '2', role: { value: 'navigation' }, name: { value: 'Huge Sidebar' }, childIds: ['4'] },
    { nodeId: '4', role: { value: 'link' }, name: { value: 'Alliance' }, backendDOMNodeId: 100 },
    { nodeId: '3', role: { value: 'main' }, backendDOMNodeId: 200, childIds: ['5'] },
    { nodeId: '5', role: { value: 'heading' }, name: { value: 'SKINR Listing Details' } }
  ]
  const scoped = buildAccessibilitySnapshot(scopedNodes, [], new Map(), {
    rootBackendNodeId: 200
  })
  assert.match(scoped, /- main/)
  assert.match(scoped, /SKINR Listing Details/)
  assert.doesNotMatch(scoped, /Huge Sidebar/)
  assert.doesNotMatch(scoped, /Alliance/)
})
