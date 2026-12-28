import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { asSchema, ToolLoopAgent } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { loadModules } from './load-modules.mjs'

async function fixture(t, onGenerate) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-prompts-'))
  app.getPath = () => dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const { SubAgentManager } = await load('/src/main/agent/subagent-manager.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const runs = new Map()
  const settings = { mcpClients: [] }
  const db = {
    getSettings: () => settings, listHosts: () => [], listFolders: () => [], getThread: () => null,
    upsertSubAgent: run => runs.set(run.id, run), listSubAgents: () => [...runs.values()],
    getThreadProjectScopeState: () => null, saveThreadProjectScopeState() {}
  }
  const mcp = { getCachedBindings: () => ({ tools: [], errors: [] }) }
  const manager = new SubAgentManager(db, mcp)
  t.after(() => manager.disposeAll())
  const config = { baseURL: 'https://example.invalid', modelId: 'fixture', apiKey: 'fixture' }
  const parent = {
    threadId: 't', messageId: 'm', approvalPolicy: 'confirm-all', approvalGate: new ApprovalGate(),
    hosts: [], localDirs: [], localFiles: [], sshManager: {}, localShellManager: {},
    modelDefaults: config, onAuditUpdate() {}, upsertParentPart() {}
  }
  let child
  t.mock.method(ToolLoopAgent.prototype, 'generate', async function ({ messages }) {
    child = { prompt: this.settings.instructions, tools: this.tools, scope: messages[0].content }
    if (onGenerate) return onGenerate(this.tools)
    return { text: 'done' }
  })
  return {
    settings,
    async main(allowLocalExecution, withManager = true, overrides = {}) {
      const runtime = new AgentRuntime(db, {}, {}, null, withManager ? manager : null, mcp)
      t.after(() => runtime.dispose())
      const params = {
        ...parent, allowLocalExecution, config, model: new MockLanguageModelV4(), contextWindow: 64000,
        maxSteps: 10, getApprovalPolicy: () => 'confirm-all', userGoal: 'test',
        history: [], upsertPart() {}, onFirstStepEstimate() {}, ...overrides
      }
      const agent = runtime.createAgent(params)
      const { messages } = await runtime.prepareModelMessages(params, params.model, params.upsertPart)
      return { prompt: agent.settings.instructions, tools: agent.tools, scope: messages[0].content }
    },
    async child(allowLocalExecution) {
      child = undefined
      const result = await manager.spawn(
        { ...parent, allowLocalExecution }, { task: 'test', title: 'child', mode: 'wait' }
      )
      assert.equal(result.ok, true, result.error)
      const stored = runs.get(result.runId)
      assert.equal(stored.allowLocalExecution, allowLocalExecution)
      assert.equal(stored.parentMessageId, parent.messageId)
      assert.equal(stored.approvalPolicy, parent.approvalPolicy)
      return { ...child, result, inbox: manager.drainParentInbox(parent.threadId) }
    }
  }
}

test('local computation requires a confirmed target and cold MCP discovery follows available tools', async t => {
  const f = await fixture(t)
  f.settings.mcpClients = [{ id: 'a', enabled: true, transport: 'stdio' }]
  for (const { prompt, tools, scope } of [await f.main(true), await f.child(true)]) {
    assert.ok(tools.query_tool_result.deferLoading)
    assert.ok(tools.discover_mcp_tools)
    assert.match(prompt, /list_mcp_servers.*discover_mcp_tools.*tool_search/)
    assert.match(prompt, /Call visible tools directly/)
    assert.match(prompt, /close_port_forward for explicit permanent deletion/)
    assert.match(prompt, /update_mcp_server with enabled=true or false/)
    assert.match(prompt, /tool_search.*query_tool_result.*resultId/)
    assert.match(prompt, /contains.*rawOffset/)
    assert.match(prompt, /explicitly confirm.*local execution.*hostId "-1"/i)
    assert.match(prompt, /never send local results to a remote host/i)
    assert.match(scope, /本机执行确认/)
  }
})

test('restricted main and child prompts allow only remote targets and server-side filtering', async t => {
  const f = await fixture(t)
  f.settings.mcpClients = [{ id: 'a', enabled: true, transport: 'stdio' }]
  for (const { prompt, tools, scope } of [await f.main(false), await f.child(false)]) {
    assert.equal(tools.query_tool_result, undefined)
    assert.equal(tools.discover_mcp_tools, undefined)
    assert.doesNotMatch(prompt, /query_tool_result|discover_mcp_tools|"-1"|local exec_command|local sudo|For local commands/)
    assert.match(prompt, /only.*authorized remote host ID/i)
    assert.match(prompt, /filter and paginate at the source/i)
    assert.match(scope, /已禁用本机命令和本地文件操作/)
    assert.doesNotMatch(scope, /本机执行确认|本地目录|本机系统/)
  }
  f.settings.mcpClients[0].transport = 'http'
  for (const { prompt, tools } of [await f.main(false), await f.child(false)]) {
    assert.ok(tools.discover_mcp_tools)
    assert.match(prompt, /discover_mcp_tools/)
    assert.doesNotMatch(prompt, /query_tool_result/)
  }
})

test('only a main agent can prompt for credentials and delegate, children pause and report blockers', async t => {
  const f = await fixture(t)
  const main = await f.main(true)
  assert.ok(main.tools.request_secret && main.tools.spawn_subagent && main.tools.ask_user_choice)
  assert.match(main.prompt, /call request_secret/)
  assert.match(main.prompt, /spawn_subagent/)
  assert.match(main.prompt, /ask_user_choice/)
  const alone = await f.main(true, false)
  assert.equal(alone.tools.spawn_subagent, undefined)
  assert.doesNotMatch(alone.prompt, /spawn_subagent|wait_subagents|subagent controls/)
  const child = await f.child(true)
  assert.ok(child.tools.report_to_parent)
  for (const tool of ['request_secret', 'ask_user_choice', 'spawn_subagent', 'message_subagent']) {
    assert.equal(child.tools[tool], undefined)
    assert.ok(!child.prompt.includes(tool), tool)
  }
  assert.match(child.prompt, /report_to_parent.*kind="question".*credentials.*main agent.*take over/i)
  assert.match(child.prompt, /never.*passwords.*secret handles/i)
  assert.match(child.prompt, /report_to_parent.*kind="progress"/)
  assert.match(child.prompt, /report_to_parent.*kind="result"/)
})

test('a child reporting missing credentials pauses until the main agent replies', async t => {
  const question = 'SSH authentication is required. Please take over this step.'
  const f = await fixture(t, async tools => {
    await tools.report_to_parent.execute({ kind: 'question', message: question })
    return { text: '' }
  })
  const { result, inbox } = await f.child(false)
  assert.equal(result.needsParentReply, true)
  assert.equal(result.status, 'paused')
  assert.equal(result.result, question)
  assert.deepEqual(inbox.map(({ kind, content }) => [kind, content]), [['question', question]])
})

async function modelDefinition(tool) {
  const schema = await asSchema(tool.inputSchema)
  return { description: tool.description, parameters: await schema.jsonSchema }
}

test('command, authorization and SFTP definitions reflect the local execution policy', async t => {
  const f = await fixture(t)
  for (const { tools } of [await f.main(false), await f.child(false)]) {
    for (const name of ['exec_command', 'run_background_command']) {
      const definition = await modelDefinition(tools[name])
      assert.match(definition.description, /authorized remote/i)
      assert.match(definition.parameters.properties.hostId.description, /authorized remote host ID/i)
      assert.doesNotMatch(definition.parameters.properties.hostId.description, /"-1"/)
      assert.doesNotMatch(JSON.stringify(definition), /local |local-machine|outputFile/i)
    }
    for (const name of ['request_secret', 'write_stdin', 'close_exec_session', 'sftp_read']) {
      if (!tools[name]) continue
      const definition = await modelDefinition(tools[name])
      assert.doesNotMatch(JSON.stringify(definition), /local |local-machine|sftp_download/i)
    }
    assert.match(tools.request_resource_authorization.description, /omit localDirs and localFiles/i)
  }
  const { tools } = await f.main(true)
  for (const name of ['exec_command', 'run_background_command']) {
    const { parameters } = await modelDefinition(tools[name])
    assert.match(parameters.properties.hostId.description, /"-1".*explicitly confirms local execution/i)
    assert.match(parameters.properties.cwd.description, /authorized directory/)
  }
  assert.match(tools.sftp_read.description, /sftp_download/)
})

test('child remote and interactive schemas refer credential requests to the parent', async t => {
  const f = await fixture(t)
  for (const allowLocal of [true, false]) {
    const child = await f.child(allowLocal)
    const main = await f.main(allowLocal)
    for (const name of [
      'exec_command', 'run_background_command', 'write_stdin', 'test_host_connection',
      'create_port_forward', ...Object.keys(child.tools).filter(name => name.startsWith('sftp_'))
    ]) {
      const childTool = await modelDefinition(child.tools[name])
      const mainTool = await modelDefinition(main.tools[name])
      assert.doesNotMatch(JSON.stringify(childTool), /request_secret/, name)
      assert.match(childTool.parameters.properties.secretId.description, /omit.*report_to_parent/i, name)
      assert.match(mainTool.parameters.properties.secretId.description, /request_secret/, name)
      assert.deepEqual(childTool.parameters.required, mainTool.parameters.required, name)
    }
    assert.match(child.tools.write_stdin.description, /report_to_parent/)
    assert.match(main.tools.write_stdin.description, /request_secret/)
  }
})

test('the model receives the selected ID while the persisted draft retains its alias and address binding', async t => {
  const f = await fixture(t)
  const text = '@{ecology-0001|host-2597284a|lan|192.0.2.12|2222} 查看 CPU'
  const hosts = [{
    id: 'host-2597284a', alias: 'ecology-0001', username: 'ops', hostname: '192.0.2.11', port: 22,
    addresses: [{ id: 'lan', hostname: '192.0.2.12', port: 2222, isDefault: true }]
  }]
  const { parseComposerInput } = await (await loadModules(t))('/src/shared/composer-directives.ts')
  const history = [{ id: 'user', role: 'user', parts: [{ type: 'text', text }] }]
  const { scope } = await f.main(true, true, { hosts, history, parsedDirective: parseComposerInput(text, hosts) })
  assert.match(scope, /@host-2597284a 查看 CPU/)
  assert.match(scope, /hostId: host-2597284a/)
  assert.match(scope, /addressId: lan/)
  assert.doesNotMatch(scope, /ecology-0001|@\{/)
  assert.equal(history[0].parts[0].text, text)
})
