import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const text = id => ({ type: 'text', id, text: id })
const command = (id, status) => ({
  type: 'execution-badge', id, toolName: 'exec_command', command: 'uptime', status
})
const reasoning = { type: 'reasoning', id: 'r', text: 'not public', isComplete: false }

test('updates stay in chronological order, only the final reply stays outside the summary', async t => {
  const load = await loadModules(t)
  const { getTaskActivityLayout: layout, formatTaskDuration } = await load('/src/renderer/src/components/TaskActivity.tsx')
  const parts = [text('first'), reasoning]
  assert.equal(layout(parts).status, '正在思考问题')
  assert.deepEqual(layout(parts).answer, [text('first')])
  assert.deepEqual(layout([...parts, text('answer')]).steps, [text('first')])
  parts.push(command('a', 'running'), command('b', 'running'), command('c', 'running'))
  const live = layout(parts)
  assert.equal(live.status, '正在思考问题')
  assert.equal(live.steps[1].running, 3)
  assert.deepEqual(live.steps.map(step => step.id), ['first', 'a'])
  for (const part of parts.slice(2)) part.status = 'completed'
  parts.push(text('second'), command('d', 'failed'), text('answer'), text('continued'))
  const done = layout(parts)
  assert.deepEqual(done.steps.map(step => step.id), ['first', 'a', 'second', 'd'])
  assert.equal(done.steps[1].entries.length, 3)
  assert.equal(done.failedCount, 1)
  assert.equal(done.status, '正在生成回复')
  assert.deepEqual(done.answer, [text('answer'), text('continued')])
  assert.equal(formatTaskDuration(36000), '36秒')
})

test('plain replies have no summary, approvals and compaction keep their own status', async t => {
  const load = await loadModules(t)
  const { getTaskActivityLayout: layout } = await load('/src/renderer/src/components/TaskActivity.tsx')
  assert.deepEqual(layout([reasoning, text('reply')]).steps, [])
  const update = text('first')
  const approval = { type: 'approval-request', id: 'p', status: 'pending', command: 'uptime' }
  assert.equal(layout([update, approval]).status, '等待确认')
  const compact = { type: 'context-compaction', id: 'c', status: 'running' }
  assert.equal(layout([update, compact]).status, '正在思考问题')
  const approved = layout([update, { ...approval, status: 'approved' }])
  assert.equal(approved.steps[1].running, 1)
  assert.equal(approved.status, '正在思考问题')
})

test('provider reuse of text and reasoning IDs across steps cannot merge the answer into an update', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-activity-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  app.getPath = () => dir
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  runtime.prepareModelMessages = async () => ({ messages: [] })
  runtime.createAgent = ({ upsertPart }) => ({
    stream: async () => ({
      fullStream: (async function* () {
        yield { type: 'reasoning-delta', id: 'r', text: 'one' }
        yield { type: 'reasoning-end', id: 'r' }
        yield { type: 'text-delta', id: 'txt-0', text: 'before' }
        yield { type: 'text-end', id: 'txt-0' }
        upsertPart(command('a', 'completed'))
        yield { type: 'finish-step', usage: {} }
        yield { type: 'reasoning-delta', id: 'r', text: 'two' }
        yield { type: 'reasoning-end', id: 'r' }
        yield { type: 'text-delta', id: 'txt-0', text: 'after' }
        yield { type: 'text-delta', id: 'txt-0', text: '!' }
      })()
    })
  })
  const { parts } = await runtime.run({
    config: { baseURL: 'http://localhost', modelId: 'test', apiKey: 'test' },
    localDirs: [dir], history: [], onPartUpdate() {}, onDelta() {}
  })
  assert.deepEqual(parts.map(part => part.text ?? part.command), ['one', 'before', 'uptime', 'two', 'after!'])
  assert.equal(new Set(parts.map(part => part.id)).size, parts.length)
})

test('topology diagrams stay in chronological order without merging process groups across them', async t => {
  const load = await loadModules(t)
  const { getTaskActivityLayout: layout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )
  const topology = {
    type: 'topology',
    id: 'topo',
    title: '拓扑',
    nodes: [{ id: 'a', label: 'A' }],
    edges: []
  }
  const parts = [
    text('before'),
    command('first', 'completed'),
    topology,
    command('second', 'completed'),
    text('after')
  ]
  const result = layout(parts)
  assert.deepEqual(
    result.timeline.map((step) => step.type),
    ['text', 'process', 'topology', 'process']
  )
  assert.deepEqual(
    result.steps.map((step) => step.type),
    ['text', 'process', 'process']
  )
  assert.equal(result.steps[1].entries.length, 1)
  assert.equal(result.steps[2].entries.length, 1)
  assert.deepEqual(result.answer, [text('after')])
  assert.deepEqual(result.topologies, [topology])
})

test('external MCP tool calls use a dedicated category, wording, and icon', async t => {
  const load = await loadModules(t)
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { getTaskActivityLayout: layout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )
  const {
    ProcessTrace,
    getProcessCategory,
    getProcessCategoryIcon,
    getProcessCategoryLabel
  } = await load('/src/renderer/src/components/ProcessTrace.tsx')
  const { PluginGridIcon } = await load('/src/renderer/src/components/Icons.tsx')

  const mcpPart = (id, name) => ({
    id,
    type: 'execution-badge',
    toolName: `mcp_demo_${name}`,
    hostId: '',
    hostAlias: 'MCP · demo',
    command: `调用外部 MCP demo/${name} {}`,
    summary: `调用 MCP 工具 ${name}`,
    status: 'completed',
    resultSummary: 'ok'
  })
  const otherPart = {
    id: 'other-1',
    type: 'execution-badge',
    toolName: 'create_project',
    hostId: '',
    hostAlias: '工作区',
    command: '创建项目',
    summary: '创建项目',
    status: 'completed',
    resultSummary: 'ok'
  }

  const first = mcpPart('mcp-1', 'get_ship')
  const second = mcpPart('mcp-2', 'get_location')
  assert.equal(getProcessCategory({ kind: 'execution', part: first }), 'mcp')
  assert.equal(getProcessCategoryIcon('mcp'), PluginGridIcon)
  assert.equal(getProcessCategoryLabel('mcp', 3, false), '调用了 3 次 MCP 工具')
  assert.equal(getProcessCategoryLabel('mcp', 1, true), '正在调用 MCP 工具')

  const result = layout([first, second, otherPart])
  assert.equal(result.steps[0].type, 'process')
  assert.deepEqual(result.steps[0].segments, [
    { category: 'mcp', count: 2, running: 0 },
    { category: 'workspace', count: 1, running: 0 }
  ])

  const html = renderToStaticMarkup(
    React.createElement(ProcessTrace, {
      entries: [{ kind: 'execution', part: first }],
      onOpenAuditDrawer: () => {},
      onOpenExecSessionView: () => {}
    })
  )
  assert.match(html, /<svg/)
  assert.match(html, /已调用/)
  assert.match(html, /MCP 工具 get_ship/)
  assert.doesNotMatch(html, /已执行/)
})

test('background task operations use a dedicated category, wording, and icon', async t => {
  const load = await loadModules(t)
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { getTaskActivityLayout: layout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )
  const {
    ProcessTrace,
    getProcessCategory,
    getProcessCategoryIcon,
    getProcessCategoryLabel
  } = await load('/src/renderer/src/components/ProcessTrace.tsx')
  const { BackgroundTasksIcon } = await load('/src/renderer/src/components/Icons.tsx')

  const part = (id, toolName, background = false) => ({
    id,
    type: 'execution-badge',
    toolName,
    hostId: '',
    hostAlias: '本机',
    command: toolName === 'write_stdin' ? '读取命令会话输出' : '后台持续 ping 223.5.5.5',
    summary: toolName === 'write_stdin' ? '读取命令会话输出' : '后台持续 ping 223.5.5.5',
    status: 'completed',
    background,
    resultSummary: '运行中'
  })

  const start = part('bg-start', 'run_background_command', true)
  const poll = part('bg-poll', 'write_stdin', true)
  const foregroundPoll = part('fg-poll', 'write_stdin')

  assert.equal(getProcessCategory({ kind: 'execution', part: start }), 'background')
  assert.equal(getProcessCategory({ kind: 'execution', part: poll }), 'background')
  assert.equal(getProcessCategory({ kind: 'execution', part: foregroundPoll }), 'command')
  assert.equal(getProcessCategoryIcon('background'), BackgroundTasksIcon)
  assert.equal(getProcessCategoryLabel('background', 2, false), '已处理 2 个后台任务')
  assert.equal(getProcessCategoryLabel('background', 1, true), '正在处理后台任务')

  const result = layout([start, poll])
  assert.deepEqual(result.steps[0].segments, [
    { category: 'background', count: 2, running: 0 }
  ])

  const html = renderToStaticMarkup(
    React.createElement(ProcessTrace, {
      entries: [{ kind: 'execution', part: start }],
      defaultExpanded: true,
      onOpenAuditDrawer: () => {},
      onOpenExecSessionView: () => {}
    })
  )
  assert.match(html, /<svg/)
  assert.match(html, /命令已转后台/)
  assert.match(html, /后台任务/)
})

test('host config and other built-in operations use dedicated categories and icons', async t => {
  const load = await loadModules(t)
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { getTaskActivityLayout: layout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )
  const {
    ProcessTrace,
    getProcessCategory,
    getProcessCategoryIcon,
    getProcessCategoryLabel
  } = await load('/src/renderer/src/components/ProcessTrace.tsx')
  const {
    AuditShieldIcon,
    ClockTaskIcon,
    HostNodeIcon,
    LightbulbPlanIcon,
    PortForwardIcon,
    SettingsGearIcon
  } = await load('/src/renderer/src/components/Icons.tsx')

  const entry = (toolName) => ({
    kind: 'execution',
    part: {
      id: `part-${toolName}`,
      type: 'execution-badge',
      toolName,
      hostId: '',
      hostAlias: '主机资产',
      command: '读取主机与连接配置列表',
      status: 'completed',
      resultSummary: '共 2 台主机'
    }
  })

  const pin = entry('set_asset_pinned')
  assert.equal(getProcessCategory(pin), 'workspace')
  pin.part.hostId = 'web'
  assert.equal(getProcessCategory(pin), 'host')
  assert.equal(getProcessCategory(entry('toggle_host_pin')), 'host')
  assert.equal(getProcessCategory(entry('toggle_project_pin')), 'workspace')
  assert.equal(getProcessCategory(entry('local_reveal_path')), 'read')
  assert.equal(getProcessCategory(entry('local_open_path')), 'read')
  assert.equal(getProcessCategory(entry('list_hosts')), 'host')
  assert.equal(getProcessCategory(entry('get_host_details')), 'host')
  assert.equal(getProcessCategory(entry('test_host_connection')), 'host')
  assert.equal(getProcessCategory(entry('create_folder')), 'host')
  assert.equal(getProcessCategoryIcon('host'), HostNodeIcon)
  assert.equal(getProcessCategoryLabel('host', 2, false), '执行了 2 次主机配置操作')

  assert.equal(getProcessCategory(entry('create_project')), 'workspace')
  assert.equal(getProcessCategory(entry('create_thread')), 'workspace')
  assert.equal(getProcessCategoryIcon('workspace'), SettingsGearIcon)
  assert.equal(getProcessCategoryLabel('workspace', 1, false), '执行了 1 次工作区操作')

  assert.equal(getProcessCategory(entry('create_scheduled_task')), 'automation')
  assert.equal(getProcessCategory(entry('list_scheduled_tasks')), 'automation')
  assert.equal(getProcessCategoryIcon('automation'), ClockTaskIcon)
  assert.equal(getProcessCategoryLabel('automation', 1, false), '执行了 1 次计划任务操作')

  assert.equal(getProcessCategory(entry('skill_list')), 'skill')
  assert.equal(getProcessCategory(entry('skill_read')), 'skill')
  assert.equal(getProcessCategoryIcon('skill'), LightbulbPlanIcon)

  assert.equal(getProcessCategory(entry('create_port_forward')), 'network')
  assert.equal(getProcessCategoryIcon('network'), PortForwardIcon)

  assert.equal(getProcessCategory(entry('request_resource_authorization')), 'permission')
  assert.equal(getProcessCategoryIcon('permission'), AuditShieldIcon)

  assert.equal(getProcessCategory(entry('create_mcp_server')), 'mcp')
  assert.equal(getProcessCategory(entry('unknown_extension_tool')), 'other')

  const result = layout([
    entry('list_hosts').part,
    entry('test_host_connection').part,
    entry('create_project').part
  ])
  assert.deepEqual(result.steps[0].segments, [
    { category: 'host', count: 2, running: 0 },
    { category: 'workspace', count: 1, running: 0 }
  ])

  const html = renderToStaticMarkup(
    React.createElement(ProcessTrace, {
      entries: [entry('list_hosts')],
      onOpenAuditDrawer: () => {},
      onOpenExecSessionView: () => {}
    })
  )
  assert.match(html, /<svg/)
  assert.match(html, /已执行/)
  assert.match(html, /读取主机与连接配置列表/)
  assert.doesNotMatch(html, /其他操作/)

  const mcpManagementHtml = renderToStaticMarkup(
    React.createElement(ProcessTrace, {
      entries: [entry('create_mcp_server')],
      onOpenAuditDrawer: () => {},
      onOpenExecSessionView: () => {}
    })
  )
  assert.match(mcpManagementHtml, /已执行/)
  assert.doesNotMatch(mcpManagementHtml, /已调用/)
})

test('collapsed trace rows distinguish recorded destinations from current inventory by ID', async t => {
  const load = await loadModules(t)
  const { createElement: element } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { ProcessTrace } = await load('/src/renderer/src/components/ProcessTrace.tsx')
  const { HostTraceProvider } = await load('/src/renderer/src/components/HostTraceLocation.tsx')
  const hosts = ['a', 'b'].map(id => ({ id, alias: 'same', hostname: id + '.invalid', port: 22, folderId: 'sub' }))
  const folders = [{ id: 'root', name: 'site' }, { id: 'sub', name: 'team', parentId: 'root' }]
  const row = (hostId, hostLocation) => ({
    kind: 'execution',
    part: { ...command(hostId, 'completed'), toolName: 'test_host_connection', hostId, hostAlias: 'same', hostLocation }
  })
  const html = renderToStaticMarkup(element(HostTraceProvider, { hosts, folders }, element(ProcessTrace, {
    entries: [
      row('a', { hostname: '2001:db8::10', port: 2200, folderPath: 'old / rack' }),
      row('b'), row('deleted'), { kind: 'execution', part: command('local', 'completed') }
    ]
  })))
  assert.match(html, /\[2001:db8::10\]:2200/)
  assert.match(html, /old \/ rack \/ same/)
  assert.doesNotMatch(html, /a\.invalid/)
  assert.match(html, /site \/ team \/ same/)
  assert.match(html, /b\.invalid:22/)
  assert.equal(html.split('当前资产').length - 1, 1)
})
