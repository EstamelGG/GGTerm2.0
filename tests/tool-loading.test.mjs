import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { generateText, stepCountIs, tool } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import { loadModules } from './load-modules.mjs'

test('tool loading defers low-frequency tools and activates context-dependent tools dynamically', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { createExternalMcpTools } = await load('/src/main/plugins/mcp-agent-tools.ts')
  const {
    TOOL_SEARCH_NAME,
    getActiveToolNames,
    isDeferredToolName,
    prepareToolsForLoading
  } = await load('/src/main/agent/tool-loading.ts')

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const executor = new AgentToolExecutor({
    db,
    sshManager: {},
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'test',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'full-auto',
    threadId: 'thread-tool-loading',
    messageId: 'message-tool-loading',
    localDirs: [],
    localFiles: [],
    initialHosts: [],
    userGoal: '测试工具加载',
    upsertPart: () => {},
    onAuditUpdate: () => {},
    onDataChanged: () => {},
    subAgentManager: {
      listRuns: () => [],
      listAvailableModels: () => [],
      spawn: async () => ({}),
      sendMessageToSubAgent: async () => ({}),
      waitForSubAgents: async () => ({}),
      stopSubAgent: async () => ({})
    }
  })

  const rawTools = {
    ...createAgentTools(executor),
    ...createExternalMcpTools(executor, [
      {
        serverId: 'server-1',
        serverName: 'eve',
        name: 'get_history',
        description: '查询历史记录',
        readOnly: true,
        callTool: async () => ({ content: [{ type: 'text', text: '{}' }] })
      }
    ])
  }
  const tools = prepareToolsForLoading(rawTools)

  assert.ok(tools[TOOL_SEARCH_NAME])
  assert.match(tools[TOOL_SEARCH_NAME].description, /deferred/i)
  assert.match(tools[TOOL_SEARCH_NAME].description, /next model step/i)
  assert.equal(isDeferredToolName('mcp_eve_get_history'), true)
  assert.equal(isDeferredToolName('create_scheduled_task'), true)
  assert.equal(isDeferredToolName('exec_command'), false)
  assert.equal(isDeferredToolName('list_mcp_servers'), false)

  for (const name of [
    'create_host',
    'create_scheduled_task',
    'create_port_forward',
    'create_mcp_server',
    'local_write_file',
    'mcp_eve_get_history'
  ]) {
    assert.equal(tools[name].deferLoading, true, `${name} should be deferred`)
  }
  for (const name of [
    'exec_command',
    'list_hosts',
    'list_scheduled_tasks',
    'list_port_forwards',
    'list_mcp_servers',
    'browser_list_tabs',
    'browser_open'
  ]) {
    assert.notEqual(tools[name].deferLoading, true, `${name} should stay loaded`)
  }

  const baseActive = getActiveToolNames(tools, {
    hasAuthorizedHosts: false,
    hasBrowserPages: false,
    hasSubAgents: false
  })
  assert.ok(baseActive.includes(TOOL_SEARCH_NAME))
  assert.ok(baseActive.includes('browser_list_tabs'))
  assert.ok(baseActive.includes('browser_open'))
  assert.ok(baseActive.includes('list_mcp_servers'))
  assert.ok(baseActive.includes('list_scheduled_tasks'))
  assert.ok(baseActive.includes('list_port_forwards'))

  const browserAdvanced = Object.keys(rawTools).filter(
    (name) =>
      name.startsWith('browser_') &&
      name !== 'browser_list_tabs' &&
      name !== 'browser_open'
  )
  assert.ok(browserAdvanced.includes('browser_inspect'))
  for (const name of browserAdvanced) {
    assert.ok(!baseActive.includes(name), `${name} should wait for an open page`)
  }
  for (const name of ['test_host_connection', 'sftp_list', 'sftp_read', 'sftp_download']) {
    assert.ok(!baseActive.includes(name), `${name} should wait for an authorized host`)
  }
  for (const name of ['list_subagents', 'message_subagent', 'wait_subagents', 'stop_subagent']) {
    assert.ok(!baseActive.includes(name), `${name} should wait for a subagent`)
  }
  assert.ok(baseActive.includes('spawn_subagent'))

  for (const name of [
    TOOL_SEARCH_NAME,
    'create_host',
    'create_scheduled_task',
    'create_port_forward',
    'mcp_eve_get_history'
  ]) {
    assert.ok(baseActive.includes(name), `${name} must remain searchable via tool_search`)
  }

  const fullActive = getActiveToolNames(tools, {
    hasAuthorizedHosts: true,
    hasBrowserPages: true,
    hasSubAgents: true
  })
  for (const name of browserAdvanced) {
    assert.ok(fullActive.includes(name), `${name} should activate when a page is open`)
  }
  for (const name of [
    'test_host_connection',
    'list_subagents',
    'sftp_list',
    'sftp_read',
    'sftp_download',
    'message_subagent',
    'wait_subagents',
    'stop_subagent'
  ]) {
    assert.ok(fullActive.includes(name), `${name} should activate when its runtime exists`)
  }
})

test('tool_search exposes deferred matches on the next model step', async (t) => {
  const load = await loadModules(t)
  const { getActiveToolNames, prepareToolsForLoading } = await load(
    '/src/main/agent/tool-loading.ts'
  )
  const makeTool = (name, description) =>
    tool({
      description,
      inputSchema: z.object({}),
      execute: async () => ({ ok: true })
    })
  const tools = prepareToolsForLoading({
    list_hosts: makeTool('list_hosts', 'List configured hosts'),
    create_scheduled_task: makeTool(
      'create_scheduled_task',
      'Create a scheduled recurring task'
    ),
    mcp_eve_get_assets: makeTool('mcp_eve_get_assets', 'Fetch EVE character assets')
  })
  const activeTools = getActiveToolNames(tools, {
    hasAuthorizedHosts: false,
    hasBrowserPages: false,
    hasSubAgents: false
  })
  const modelToolNames = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      modelToolNames.push((options.tools ?? []).map((item) => item.name))
      if (modelToolNames.length === 1) {
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'search-scheduled-task',
              toolName: 'tool_search',
              input: JSON.stringify({ query: 'create scheduled task' })
            }
          ],
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: { total: 10 }, outputTokens: { total: 4 } },
          warnings: []
        }
      }
      return {
        content: [{ type: 'text', text: 'done' }],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 2 } },
        warnings: []
      }
    }
  })

  const result = await generateText({
    model,
    prompt: 'create a scheduled task',
    tools,
    stopWhen: stepCountIs(3),
    prepareStep: () => ({ activeTools })
  })

  assert.equal(result.text, 'done')
  assert.equal(modelToolNames.length, 2)
  assert.ok(modelToolNames[0].includes('tool_search'))
  assert.ok(modelToolNames[0].includes('list_hosts'))
  assert.ok(!modelToolNames[0].includes('create_scheduled_task'))
  assert.ok(!modelToolNames[0].includes('mcp_eve_get_assets'))
  assert.ok(modelToolNames[1].includes('create_scheduled_task'))
  assert.ok(!modelToolNames[1].includes('mcp_eve_get_assets'))
})

test('deferred search ranks matching domains and actions first in Chinese and English', async t => {
  const load = await loadModules(t)
  const { searchDeferredTools, isDeferredToolName } = await load('/src/main/agent/tool-loading.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const executor = new AgentToolExecutor({ initialHosts: [] })
  const tools = Object.entries(createAgentTools(executor))
    .filter(([name]) => isDeferredToolName(name))
    .map(([name, definition]) => ({ name, description: definition.description }))
  tools.push(
    { name: 'mcp_project_delete_thread', description: 'External MCP tool delete_thread' },
    { name: 'mcp_data_pull', description: 'Read customer billing records' }
  )
  const queries = [
    ['删除会话', 'delete conversation', 'delete_thread'],
    ['创建对话', 'create thread', 'create_thread'],
    ['修改会话', 'edit thread', 'update_thread'],
    ['新增主机', 'add host', 'create_host'],
    ['移除主机', 'remove host', 'delete_host'],
    ['修改主机', 'update host', 'update_host'],
    ['创建文件夹', 'create folder', 'create_folder'],
    ['删除文件夹', 'delete folder', 'delete_folder'],
    ['新建项目', 'create project', 'create_project'],
    ['归档项目', 'archive project', 'set_project_archived'],
    ['置顶项目', 'pin project', 'set_asset_pinned'],
    ['取消置顶主机', 'unpin host', 'set_asset_pinned'],
    ['新增定时任务', 'create scheduled task', 'create_scheduled_task'],
    ['删除计划任务', 'delete schedule', 'delete_scheduled_task'],
    ['修改周期任务', 'edit recurring task', 'update_scheduled_task'],
    ['创建端口转发', 'create port forwarding', 'create_port_forward'],
    ['永久删除端口映射', 'delete tunnel', 'close_port_forward'],
    ['测试 MCP 服务', 'test mcp server', 'test_mcp_server'],
    ['删除外部服务', 'delete MCP server', 'delete_mcp_server'],
    ['重命名本地文件', 'rename local file', 'local_rename'],
    ['创建本地目录', 'create local directory', 'local_mkdir'],
    ['删除远程文件', 'remove remote file', 'sftp_remove'],
    ['创建远程目录', 'remote mkdir', 'sftp_mkdir'],
    ['上传文件', 'upload file', 'sftp_upload'],
    ['新建图表', 'draw chart', 'render_chart'],
    ['网络拓扑', 'network topology', 'render_topology'],
    ['后台命令', 'background command', 'run_background_command'],
    ['安装技能', 'install skill', 'skill_install'],
    ['编写技能', 'write skill', 'skill_write'],
    ['分支会话', 'fork conversation', 'fork_thread'],
    ['筛选工具结果', 'query tool result', 'query_tool_result'],
    ['按主机统计 MCP 结果', 'group MCP results by host', 'query_tool_result'],
    ['在已保存的日志中搜索', 'search saved logs', 'query_tool_result'],
    ['提取浏览器结果', 'filter browser output', 'query_tool_result'],
    ['按 resultId 取原文', 'inspect result ID', 'query_tool_result']
  ]
  assert.equal(isDeferredToolName('query_tool_result'), true)
  assert.ok(tools.some(tool => tool.name === 'query_tool_result'))
  const search = query => searchDeferredTools({ query, tools })
  for (const [chinese, english, expected] of queries) {
    for (const query of [chinese, english]) assert.equal(search(query)[0], expected, query)
  }
  for (const name of ['delete_thread', 'mcp_project_delete_thread', 'query_tool_result']) {
    assert.deepEqual(search('  ' + name.toUpperCase() + '  '), [name])
  }
  assert.ok(!search('删除会话').some(name => name.startsWith('local_')))
  assert.equal(search('customer billing')[0], 'mcp_data_pull')
  assert.equal(search('mcp data pull')[0], 'mcp_data_pull')
  assert.equal(search('mcp project delete thread')[0], 'mcp_project_delete_thread')
  assert.deepEqual(search(''), [])
  assert.deepEqual(search('no-such-capability-xyz'), [])
  for (const query of ['暂时停用端口映射', '关闭端口映射', '停止转发但保留规则', '停用端口映射，不要删除',
    'disable tunnel', 'close port forward', 'stop forwarding without deleting the rule',
    'do not delete the tunnel', '查看定时任务', '列出端口映射', '查看项目', '查看已启用的 MCP 服务',
    'list skills', 'show scheduled tasks', '查看后台任务', 'list background commands', 'stop background command']) {
    assert.deepEqual(search(query), [], query)
  }
  for (const query of ['启用 MCP 服务', '停用 MCP 服务', 'disable MCP server', 'turn off the MCP server']) {
    assert.deepEqual(search(query), ['update_mcp_server'], query)
  }
  assert.deepEqual(search('close_port_forward'), ['close_port_forward'])
  assert.deepEqual(search('停用定时任务'), ['update_scheduled_task'])
  assert.deepEqual(search('toggle_host_pin'), ['set_asset_pinned'])
  assert.deepEqual(search('toggle_project_pin'), ['set_asset_pinned'])
  assert.deepEqual(search('local_reveal_path'), ['local_open_path'])
  assert.deepEqual(search('打开本地文件位置'), ['local_open_path'])
  assert.deepEqual(search('show in Finder'), ['local_open_path'])
  assert.deepEqual(search('打开本地文件'), ['local_open_path'])
  assert.deepEqual(searchDeferredTools({ query: '修改项目', tools: [{ name: 'update_host' }] }), [])
})

test('first-step definitions stay within budget without connecting to cold servers', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const { SubAgentManager } = await load('/src/main/agent/subagent-manager.ts')
  const db = new GGTermDatabase(':memory:')
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-profile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  app.getPath = () => dir
  const getBindings = t.mock.fn()
  const manager = { getBindings, getCachedBindings: () => ({ tools: [], errors: [] }) }
  const runtime = new AgentRuntime(db, {}, {}, null, new SubAgentManager(db), manager)
  t.after(() => { runtime.dispose(); db.close() })
  const estimate = await runtime.getContextUsageProfile()
  t.diagnostic('First-step definition token estimate ' + estimate.toolDefinitionTokens)
  assert.equal(getBindings.mock.callCount(), 0)
  assert.ok(estimate.toolDefinitionTokens > 0)
  assert.ok(estimate.toolDefinitionTokens <= 5000, 'estimated definition tokens: ' + estimate.toolDefinitionTokens)

  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { prepareToolsForLoading } = await load('/src/main/agent/tool-loading.ts')
  const { createThreadRecord, createHostRecord } = await load('/src/shared/records.ts')
  const executor = runtime.createToolDefinitionExecutor()
  const threadId = executor.deps.threadId
  db.insertHost(createHostRecord('web', {
    alias: 'web', hostname: 'web.invalid', port: 22, username: 'ops', authMethod: 'password'
  }))
  db.insertThread(createThreadRecord(threadId, { title: 'test' }, db.getSettings()))
  const tools = prepareToolsForLoading(createAgentTools(executor))
  async function checkVisibility(hostIds, hasHistory, canConnect = hostIds.length > 0) {
    const preview = await runtime.getContextUsageProfile({ threadId, hostIds })
    let names
    const model = new MockLanguageModelV4({ doGenerate: async options => {
      names = options.tools.map(t => t.name)
      return { content: [{ type: 'text', text: 'done' }], finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] }
    } })
    await generateText({ model, tools, prompt: 'test', prepareStep: () => ({
      activeTools: runtime.activeToolNames(tools, executor)
    }) })
    assert.equal(names.includes('test_host_connection'), canConnect)
    assert.equal(names.includes('list_subagents'), hasHistory)
    assert.equal(preview.toolDefinitionTokens, await runtime.budgets.estimateToolDefinitionTokens(tools, names))
    if (!canConnect && !hasHistory) assert.equal(names.length, 24)
  }
  await checkVisibility([], false)
  executor.grantLongTermResources({ hostIds: ['web'] })
  await checkVisibility(['web'], false)
  executor.removeAuthorizedHost('web')
  await checkVisibility([], false)
  executor.grantTemporaryResources({ hostIds: ['web'] }, 60000)
  await checkVisibility([], false, true)
  runtime.approvalGate.clearThread(threadId)
  await checkVisibility([], false)
  const hostAccountScope = { web: ['removed-account'] }
  db.updateThread(threadId, { hostAccountScope, hostIds: ['web'] })
  executor.deps.hostAccountScope = hostAccountScope
  executor.grantLongTermResources({ hostIds: ['web'] })
  await checkVisibility(['web'], false, false)
  executor.removeAuthorizedHost('web')
  db.upsertSubAgent({ id: 'done', threadId, title: 'past', hostId: '', hostAlias: '',
    status: 'completed', steps: [], startedAt: 1, updatedAt: 2 })
  await checkVisibility([], true)
  assert.equal(getBindings.mock.callCount(), 0)
})
