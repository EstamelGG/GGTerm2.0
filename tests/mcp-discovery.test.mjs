import assert from 'node:assert/strict'
import test from 'node:test'
import { generateText, stepCountIs } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { loadModules } from './load-modules.mjs'

test('a cold MCP server is discovered explicitly and only its selected tool reaches the next step', async t => {
  const load = await loadModules(t)
  const { attachMcpDiscovery } = await load('/src/main/plugins/mcp-agent-tools.ts')
  const { getActiveToolNames, prepareToolsForLoading } = await load('/src/main/agent/tool-loading.ts')
  const requests = []
  const calls = []
  const manager = {
    async getBindings(ids) {
      requests.push(ids)
      return {
        tools: ['metrics', 'unrelated'].map(name => ({
          serverId: 'a', serverName: 'alpha', name, readOnly: false,
          callTool: async () => {
            calls.push(name)
            return { content: [{ type: 'text', text: 'answer' }] }
          }
        })), errors: []
      }
    }
  }
  const executor = {
    deps: {
      mcpClientManager: manager,
      db: { getSettings: () => ({ mcpClients: ['a','b'].map(id => ({ id, name: id, enabled: true, transport: 'http' })) }) }
    },
    runGated: options => options.execute()
  }
  const tools = prepareToolsForLoading({})
  attachMcpDiscovery(tools, executor, [])
  assert.deepEqual(requests, [])
  const script = [
    ['discover_mcp_tools', { serverId: 'a' }],
    ['tool_search', { query: 'mcp_alpha_metrics' }],
    ['mcp_alpha_metrics', {}]
  ]
  const seen = []
  const model = new MockLanguageModelV4({
    doGenerate: async options => {
      const action = script[seen.length]
      seen.push(options.tools.map(tool => tool.name))
      return {
        content: action ? [{
          type: 'tool-call', toolName: action[0], toolCallId: String(seen.length),
          input: JSON.stringify(action[1])
        }] : [{ type: 'text', text: 'done' }],
        finishReason: { unified: action ? 'tool-calls' : 'stop' },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 4 } }, warnings: []
      }
    }
  })
  await generateText({
    model, tools, prompt: 'metrics from alpha', stopWhen: stepCountIs(4),
    prepareStep: () => ({ activeTools: getActiveToolNames(tools, {}) })
  })
  assert.deepEqual(requests, [['a']])
  assert.equal(seen[0].includes('mcp_alpha_metrics'), false)
  assert.equal(seen[1].includes('mcp_alpha_metrics'), false)
  assert.ok(seen[2].includes('mcp_alpha_metrics'))
  assert.equal(seen[2].includes('mcp_alpha_unrelated'), false)
  assert.deepEqual(calls, ['metrics'])
})

test('duplicate MCP tool names keep the selected binding name in approval and audit records', async t => {
  const load = await loadModules(t)
  const { attachMcpDiscovery } = await load('/src/main/plugins/mcp-agent-tools.ts')
  const approvals = []
  const executor = {
    deps: {
      mcpClientManager: {},
      db: { getSettings: () => ({ mcpClients: ['a', 'b'].map(id => ({ id, enabled: true, transport: 'http' })) }) }
    },
    runGated: options => {
      approvals.push(options.toolName)
      return options.execute()
    }
  }
  const tools = {}
  attachMcpDiscovery(tools, executor, ['a', 'b'].map(serverId => ({
    serverId, serverName: 'same', name: 'lookup', readOnly: false,
    callTool: async () => ({ content: [{ type: 'text', text: serverId }] })
  })))
  const result = await tools.mcp_same_lookup_2.execute({}, { toolCallId: 'b' })
  assert.equal(result.text, 'b')
  assert.deepEqual(approvals, ['mcp_same_lookup_2'])
})

test('discovery rechecks configuration after approval and while fetching tools', async t => {
  const load = await loadModules(t)
  const { attachMcpDiscovery } = await load('/src/main/plugins/mcp-agent-tools.ts')
  let server = { id: 'a', name: 'demo', enabled: true, transport: 'http', url: 'https://example.invalid' }
  const actions = []
  let calls = 0
  const tools = {}
  attachMcpDiscovery(tools, {
    deps: {
      db: { getSettings: () => ({ mcpClients: [server] }) },
      mcpClientManager: { async getBindings() {
        calls++
        server = { ...server, enabled: false }
        return { tools: [{ serverId: 'a', name: 'expired' }], errors: [] }
      } }
    },
    runGated: options => { actions.push(options); return options.execute }
  }, [])
  const start = id => tools.discover_mcp_tools.execute({ serverId: 'a' }, { toolCallId: id })
  const pending = await start('first')
  server = { ...server, transport: 'stdio', command: 'fixture' }
  assert.equal((await pending()).ok, false)
  assert.equal(calls, 0)
  const fetch = await start('second')
  assert.equal((await fetch()).ok, false)
  assert.equal(calls, 1)
  assert.deepEqual(Object.keys(tools), ['discover_mcp_tools'])
  assert.notDeepEqual(actions[0].callIdentity, actions[1].callIdentity)
})

test('MCP execution keeps real input but strips credentials from audit and transport errors', async t => {
  const load = await loadModules(t)
  const { createExternalMcpTools } = await load('/src/main/plugins/mcp-agent-tools.ts')
  const args = {
    count: 2, request: { token: 'token-credential', url: 'https://demo.invalid/opaque-credential?other=123' },
    items: [{ headers: { Authorization: 'Bearer private-credential' } }, { apiKey: 'key-credential' }],
    argv: ['--flag', 'plain-credential']
  }
  let operation
  const tools = createExternalMcpTools({
    deps: { threadId: 't' }, runGated: options => { operation = options; return options.execute() }
  }, [{
    name: 'read', serverId: 'one', serverName: 'demo',
    callTool: async input => {
      assert.deepEqual(input, args)
      throw Error('401 https://demo.invalid/error-credential')
    }
  }])
  const result = await tools.mcp_demo_read.execute(args, { toolCallId: 'test' })
  assert.equal(result.ok, false)
  assert.match(result.error, /authentication/)
  assert.match(operation.action, /"count":2/)
  assert.doesNotMatch(JSON.stringify([operation.action, result]), /-credential/)
  assert.deepEqual(operation.callIdentity[2], args)
})
