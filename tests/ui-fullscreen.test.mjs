import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModules } from './load-modules.mjs'

function renderFigure(component, part) {
  const inline = renderToStaticMarkup(createElement(component, { part }))
  assert.match(inline, /<h3[^>]+ui-card-title/)
  assert.match(inline, /aria-haspopup="dialog"/)
  assert.doesNotMatch(inline, /role="dialog"/)
  const graphic = renderToStaticMarkup(createElement(component, { part, displayMode: 'modal' }))
  assert.doesNotMatch(graphic, /<header|<button|role="dialog"/)
  return graphic
}

test('all five chart types reuse the card and keep SVG labels in the enlarged view', async t => {
  const load = await loadModules(t)
  const { ChartBlock } = await load('/src/renderer/src/components/ChartBlock.tsx')
  for (const kind of ['line', 'area', 'bar', 'pie', 'doughnut']) {
    const data = kind === 'pie' || kind === 'doughnut'
      ? { slices: [{ label: 'A', value: 1 }, { label: 'B', value: 2 }] }
      : { categories: ['A', 'B'], series: [{ name: 'Total', values: [1, 2] }] }
    const html = renderFigure(ChartBlock, { id: kind, type: 'chart', kind, ...data })
    assert.match(html, /<svg[^>]+role="img"/)
    if (kind === 'doughnut') {
      assert.match(html, /ui-chart-value/)
      assert.match(html, /ui-chart-label/)
    } else if (kind !== 'pie') {
      assert.match(html, /ui-chart-tick/)
    }
    assert.match(html, />A</)
  }
})

test('topology keeps node and link markup while the fullscreen viewport scales geometry', async t => {
  const load = await loadModules(t)
  const { TopologyDiagram } = await load('/src/renderer/src/components/TopologyDiagram.tsx')
  const part = {
    id: 'topology', type: 'topology',
    nodes: [
      { id: 'one', label: 'Gateway', kind: 'gateway' },
      { id: 'two', label: 'Backend', kind: 'server', detail: 'example.invalid' }
    ],
    edges: [{ from: 'one', to: 'two', label: 'HTTP', direction: 'forward', style: 'dashed' }]
  }
  const html = renderFigure(TopologyDiagram, part)
  assert.match(html, /Gateway/)
  assert.match(html, /example\.invalid/)
  assert.match(html, /HTTP/)
  assert.match(html, /marker-end=/)
  assert.match(html, /ui-diagram-node/)
  assert.match(html, /ui-diagram-detail/)
  assert.match(html, /ui-diagram-edge/)
  const zoomed = renderToStaticMarkup(createElement(TopologyDiagram, { part, displayMode: 'modal', scale: 1.25 }))
  assert.match(zoomed, /transform:scale\(1\.25\)/)
  assert.equal(renderToStaticMarkup(createElement(TopologyDiagram, {
    part: { ...part, nodes: [], edges: [] }
  })), '')
})
