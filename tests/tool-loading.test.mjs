import assert from 'node:assert/strict'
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
  for (const name of ['sftp_list', 'sftp_read', 'sftp_download']) {
    assert.ok(!baseActive.includes(name), `${name} should wait for an authorized host`)
  }
  for (const name of ['message_subagent', 'wait_subagents', 'stop_subagent']) {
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
