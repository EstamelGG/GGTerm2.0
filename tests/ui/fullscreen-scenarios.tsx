import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { setLanguage, translate } from '@shared/i18n'
import { ChartBlock } from '@renderer/components/ChartBlock'
import { TopologyDiagram } from '@renderer/components/TopologyDiagram'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'
import { buildElkTopologyRender } from '@renderer/utils/topology-layout'
import type { MessagePart } from '@shared/types'

const chart = {
  id: 'plot', type: 'chart', title: 'Network', caption: 'Last 30 minutes', kind: 'line',
  unit: 'MB/s', categories: ['10:00', '10:10', '10:20', '10:30'],
  series: [
    { name: 'Inbound', values: [2, 4, 3, 8], tone: 'blue' },
    { name: 'Outbound', values: [1, 2, 3, 2], tone: 'green' }
  ]
} satisfies MessagePart
const topology = {
  id: 'map', type: 'topology', title: 'Service dependencies', caption: 'Development network',
  nodes: [
    { id: 'web', label: 'Gateway', kind: 'gateway', status: 'success' },
    { id: 'api', label: 'API', kind: 'server', status: 'success' },
    { id: 'db', label: 'Database', kind: 'database', status: 'warning' }
  ],
  edges: [
    { id: 'a', from: 'web', to: 'api', label: 'HTTPS', direction: 'forward', style: 'solid', status: 'success' },
    { id: 'b', from: 'api', to: 'db', label: 'SQL', direction: 'forward', style: 'solid', status: 'warning' }
  ]
} satisfies MessagePart
const root = createRoot(document.getElementById('root')!)
const params = new URLSearchParams(location.search)
const narrow = Number(params.get('width')) < 600
const preview = params.get('preview')
const html = document.documentElement
const get = (selector: string) => document.querySelector<HTMLElement>(selector)
const button = (label: string) => get('button[aria-label="' + translate(label) + '"]') as HTMLButtonElement
const assert = (ok: unknown, message: string) => { if (!ok) throw Error(message) }
const pause = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
const click = (element: HTMLElement) => flushSync(() => {
  element.focus()
  element.click()
})
const key = (value: string, shiftKey = false, isComposing = false) => flushSync(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key: value, shiftKey, isComposing, bubbles: true, cancelable: true
  }))
})
const layer = () => get('.topology-fullscreen-layer')
function render(host: boolean, nested = false) {
  flushSync(() => root.render(
    <>
      <div data-chat-fullscreen-host={host || undefined} className="relative h-full"
        style={{ width: narrow && host && !preview ? 320 : '100%' }}>
        <ChartBlock part={chart} />
        <TopologyDiagram part={topology} />
      </div>
      <ConfirmDialog open={nested} title="Confirm" confirmLabel="OK" description="Test"
        onConfirm={() => {}} onCancel={() => {}} />
    </>
  ))
}

function checkPanel(host: boolean, close: HTMLElement, title: string) {
  const panel = layer()!
  assert(panel?.getAttribute('role') === 'dialog', 'missing dialog')
  assert(panel.parentElement === (host ? get('[data-chat-fullscreen-host]') : document.body), 'portal target')
  assert(getComputedStyle(panel).position === (host ? 'absolute' : 'fixed'), 'panel positioning')
  assert(document.activeElement === close, 'focus did not enter dialog')
  const heading = panel.querySelector('h2.ui-dialog-title')
  assert(heading?.textContent === title && heading.id === panel.getAttribute('aria-labelledby'), 'heading')
  assert(document.getElementById(panel.getAttribute('aria-describedby')!)?.textContent, 'caption')
  assert(!panel.querySelector('section button'), 'recursive expand trigger')
  const header = panel.querySelector('header')!
  assert(header.scrollWidth <= header.clientWidth + 1, 'header overflow')
}

function checkScaledLabel(selector: string, base: number) {
  const factor = Number(getComputedStyle(html).getPropertyValue('--font-scale'))
  const size = parseFloat(getComputedStyle(layer()!.querySelector(selector)!).fontSize)
  assert(Math.abs(size - base * factor) < 0.01, selector + ' must scale once')
}

async function checkChart(host: boolean) {
  const trigger = button('全屏查看图表')
  click(trigger)
  const close = button('关闭全屏图表')
  checkPanel(host, close, chart.title)
  const svg = layer()!.querySelector<SVGSVGElement>('svg[role=img]')!
  assert(getComputedStyle(svg.querySelector('text.ui-chart-tick')!).fontSize === '10.5px', 'chart tick size')
  checkScaledLabel('.ui-figure-legend', 11)
  const box = svg.getBoundingClientRect()
  flushSync(() => svg.dispatchEvent(new PointerEvent('pointermove', {
    clientX: box.left + box.width / 2, bubbles: true
  })))
  await pause()
  assert(svg.parentElement!.textContent?.includes('MB/s'), 'chart tooltip')
  key('Tab', true)
  assert(document.activeElement === layer()!.querySelector('[tabindex="0"]'), 'chart viewport focus')
  key('Tab')
  assert(document.activeElement === close, 'chart tab loop')
  key('Escape', false, true)
  assert(layer(), 'IME escape closed chart')
  render(host, true)
  key('Escape')
  await pause()
  assert(layer() && !layer()!.classList.contains('topology-fullscreen-exit'), 'escape leaked from nested dialog')
  render(host)
  await pause()
  assert(document.activeElement === close, 'nested focus restore')
  key('Escape')
  await pause()
  assert(!layer() && document.activeElement === trigger, 'chart close and focus restore')
}

async function checkTopology(host: boolean) {
  const trigger = button('全屏查看拓扑图')
  click(trigger)
  const close = button('关闭全屏拓扑图')
  checkPanel(host, close, topology.title)
  checkScaledLabel('.ui-diagram-node', 12)
  assert(getComputedStyle(layer()!.querySelector('.ui-diagram-edge')!).fontSize === '10.5px', 'edge size')
  const minus = button('缩小拓扑图')
  const plus = button('放大拓扑图')
  const reset = button('重置缩放')
  const viewport = layer()!.querySelector<HTMLElement>('[tabindex="0"]')!
  viewport.focus()
  key('Tab')
  assert(document.activeElement === minus, 'zoom tab loop')
  key('Tab', true)
  assert(document.activeElement === viewport, 'reverse zoom tab loop')
  for (let i = 0; i < 6; i++) click(plus)
  assert(reset.textContent === '250%' && plus.disabled, 'maximum zoom')
  assert(layer()!.querySelector('[style*="scale(2.5)"]'), 'missing geometry transform')
  // Reduced motion still uses a brief CSS transition. Finish it before measuring layout.
  viewport.getAnimations({ subtree: true }).forEach(animation => animation.finish())
  assert(viewport.scrollWidth > viewport.clientWidth, 'enlarged topology clipped')
  viewport.scrollLeft = 20
  assert(viewport.scrollLeft > 0, 'cannot pan topology')
  click(reset)
  assert(reset.textContent === '100%', 'reset zoom')
  click(minus)
  click(minus)
  assert(reset.textContent === '50%' && minus.disabled, 'minimum zoom')
  click(close)
  await pause()
  assert(!layer() && document.activeElement === trigger, 'topology close and focus restore')
  click(trigger)
  assert(button('重置缩放').textContent === '100%', 'zoom was carried to next visit')
  key('Escape')
  await pause()
  assert(!layer(), 'topology escape')
}

async function run() {
  html.dataset.reduceMotion = 'true'
  html.dataset.theme = narrow ? 'dark' : 'light'
  html.dataset.fontSize = narrow ? 'large' : 'standard'
  setLanguage(narrow ? 'en-US' : 'zh-CN')
  // Avoid measuring or capturing a layout that is about to be replaced.
  await buildElkTopologyRender(topology.nodes, topology.edges, [])
  if (preview) {
    render(true)
    click(button(preview === 'chart' ? '全屏查看图表' : '全屏查看拓扑图'))
    return
  }
  for (const host of [true, false]) {
    render(host)
    await checkChart(host)
    await checkTopology(host)
  }
  html.dataset.reduceMotion = 'false'
  const trigger = button('全屏查看图表')
  click(trigger)
  click(button('关闭全屏图表'))
  assert(layer()?.classList.contains('topology-fullscreen-exit'), 'missing exit transition')
  click(trigger)
  await pause(230)
  assert(layer()?.classList.contains('topology-fullscreen-enter'), 'reopened figure closed by stale timer')
  key('Escape')
  await pause(230)
  assert(!layer(), 'animated close')
  click(trigger)
  click(button('关闭全屏图表'))
  root.unmount()
  assert(!layer(), 'stale portal after unmount')
}

try {
  await run()
  html.dataset.uiTest = 'passed'
} catch (error) {
  html.dataset.uiTest = String(error)
}
