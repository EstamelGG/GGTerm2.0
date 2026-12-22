import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('chart drafts normalize cartesian and pie data with validation', async (t) => {
  const load = await loadModules(t)
  const {
    normalizeChartDraft,
    computeNiceScale,
    isCartesianChartDraft,
    summarizeChartForContext
  } = await load('/src/shared/chart.ts')

  const line = normalizeChartDraft({
    kind: 'line',
    title: ' 网络速率 ',
    unit: 'MB/s',
    categories: ['10:00', '10:01', '10:02'],
    series: [
      { name: '上行', values: [1, 2, 1.5], tone: 'red' },
      { values: [3, 4, 3.5] }
    ]
  })
  assert.equal(line.ok, true)
  assert.equal(isCartesianChartDraft(line.value), true)
  assert.equal(line.value.title, '网络速率')
  assert.equal(line.value.series.length, 2)
  assert.equal(line.value.series[0].tone, 'red')
  assert.equal(line.value.series[1].name, '系列 2')
  assert.equal(line.value.unit, 'MB/s')
  assert.match(summarizeChartForContext(line.value), /\[图表\] 网络速率（折线图）/)
  assert.match(summarizeChartForContext(line.value), /上行=\[1, 2, 1\.5\]/)

  const bar = normalizeChartDraft({
    kind: 'bar',
    stacked: true,
    categories: ['A', 'B'],
    series: [{ name: '用量', values: [2, 5] }]
  })
  assert.equal(bar.ok, true)
  assert.equal(bar.value.stacked, true)

  const pie = normalizeChartDraft({
    kind: 'doughnut',
    slices: [
      { label: '已用', value: 620 },
      { label: '空值', value: 0 },
      { label: '剩余', value: 380, tone: 'slate' }
    ]
  })
  assert.equal(pie.ok, true)
  assert.equal(isCartesianChartDraft(pie.value), false)
  assert.equal(pie.value.slices.length, 2)
  assert.equal(pie.value.slices[1].tone, 'slate')

  assert.equal(
    normalizeChartDraft({
      kind: 'line',
      categories: ['A', 'B'],
      series: [{ name: 'S', values: [1] }]
    }).ok,
    false
  )
  assert.equal(
    normalizeChartDraft({
      kind: 'pie',
      slices: [{ label: 'A', value: -1 }]
    }).ok,
    false
  )
  assert.equal(
    normalizeChartDraft({
      kind: 'line',
      stacked: true,
      categories: ['A'],
      series: [{ name: 'S', values: [1] }]
    }).ok,
    false
  )
  assert.equal(
    normalizeChartDraft({
      kind: 'scatter',
      categories: ['A'],
      series: [{ name: 'S', values: [1] }]
    }).ok,
    false
  )

  const scale = computeNiceScale(0, 97, 5)
  assert.equal(scale.min, 0)
  assert.equal(scale.max, 100)
  assert.deepEqual(scale.ticks, [0, 20, 40, 60, 80, 100])
})

test('render_chart tool creates and updates persistent chart parts', async (t) => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { BUILTIN_SKILLS, BUILTIN_SKILLS_VERSION } = await load(
    '/src/main/plugins/builtin-skills.ts'
  )
  const { getTaskActivityLayout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )

  const parts = []
  const executor = new AgentToolExecutor({
    db: {},
    sshManager: {},
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'chart-test',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'readonly-auto',
    threadId: 'thread-chart',
    messageId: 'message-chart',
    localDirs: [],
    localFiles: [],
    initialHosts: [],
    userGoal: '绘制磁盘占用图',
    upsertPart: (part) => {
      const index = parts.findIndex((item) => item.id === part.id)
      if (index === -1) parts.push(part)
      else parts[index] = part
    }
  })
  const tools = createAgentTools(executor)
  assert.ok(tools.render_chart)

  const first = await tools.render_chart.execute(
    {
      chartId: 'disk',
      title: '磁盘占用',
      kind: 'doughnut',
      unit: 'GB',
      slices: [
        { label: '已用', value: 620, tone: 'amber' },
        { label: '剩余', value: 380, tone: 'slate' }
      ]
    },
    { toolCallId: 'chart-call-1' }
  )
  assert.equal(first.ok, true)
  assert.equal(parts.length, 1)
  assert.equal(parts[0].id, 'part-chart-disk')
  assert.equal(parts[0].type, 'chart')
  assert.equal(parts[0].kind, 'doughnut')
  assert.equal(parts[0].slices.length, 2)

  const second = await tools.render_chart.execute(
    {
      chartId: 'disk',
      title: '磁盘占用（更新）',
      kind: 'bar',
      categories: ['/var', '/usr'],
      series: [{ name: '占用', values: [3.2, 3.3], tone: 'blue' }]
    },
    { toolCallId: 'chart-call-2' }
  )
  assert.equal(second.ok, true)
  assert.equal(parts.length, 1)
  assert.equal(parts[0].title, '磁盘占用（更新）')
  assert.equal(parts[0].kind, 'bar')

  const invalid = await tools.render_chart.execute(
    {
      kind: 'pie',
      slices: [{ label: 'A', value: 0 }]
    },
    { toolCallId: 'chart-call-3' }
  )
  assert.equal(invalid.ok, false)

  const layout = getTaskActivityLayout(parts)
  assert.equal(layout.charts.length, 1)
  assert.equal(layout.charts[0].id, 'part-chart-disk')
  assert.equal(layout.timeline[0].type, 'chart')

  assert.equal(BUILTIN_SKILLS_VERSION, 4)
  const skill = BUILTIN_SKILLS.find((item) => item.slug === 'chart-visualization')
  assert.ok(skill)
  assert.match(skill.description, /render_chart|图表/)
})

test('ChartBlock renders line, bar, and pie chart SVG markup', async (t) => {
  const load = await loadModules(t)
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { ChartBlock } = await load('/src/renderer/src/components/ChartBlock.tsx')

  const lineHtml = renderToStaticMarkup(
    React.createElement(ChartBlock, {
      part: {
        id: 'chart-line',
        type: 'chart',
        title: '网速',
        kind: 'line',
        unit: 'MB/s',
        categories: ['10:00', '10:01', '10:02'],
        series: [
          { name: '上行', values: [1, 2, 3], tone: 'red' },
          { name: '下行', values: [4, 5, 4], tone: 'green' }
        ]
      }
    })
  )
  assert.match(lineHtml, /<svg/)
  assert.match(lineHtml, /网速/)
  assert.match(lineHtml, /上行/)

  const pieHtml = renderToStaticMarkup(
    React.createElement(ChartBlock, {
      part: {
        id: 'chart-pie',
        type: 'chart',
        title: '磁盘占用',
        kind: 'doughnut',
        unit: 'GB',
        slices: [
          { label: '已用', value: 620, tone: 'amber' },
          { label: '剩余', value: 380, tone: 'slate' }
        ]
      }
    })
  )
  assert.match(pieHtml, /磁盘占用/)
  assert.match(pieHtml, /62\.0%/)
  assert.match(pieHtml, /总计/)
})
