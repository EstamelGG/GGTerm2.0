import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('agent can manage MCP servers without exposing saved secrets', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const syncedConfigs = []
  const dataScopes = []
  const executor = new AgentToolExecutor({
    db,
    sshManager: {},
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'test',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'full-auto',
    threadId: 'thread-mcp',
    messageId: 'message-mcp',
    localDirs: [],
    localFiles: [],
    initialHosts: [],
    userGoal: '管理 MCP 服务',
    upsertPart: () => {},
    onDataChanged: (scope) => dataScopes.push(scope),
    mcpClientManager: {
      syncConfigs: (configs) => syncedConfigs.push(configs)
    }
  })
  const tools = createAgentTools(executor)

  assert.ok(tools.list_mcp_servers)
  assert.ok(tools.create_mcp_server)
  assert.ok(tools.update_mcp_server)
  assert.ok(tools.delete_mcp_server)
  assert.ok(tools.test_mcp_server)

  const created = await tools.create_mcp_server.execute(
    {
      name: 'Demo MCP',
      url: 'https://mcp.example.com/v1?token=url-secret',
      headers: { Authorization: 'Bearer header-secret' },
      verify: false,
      reason: '添加测试 MCP'
    },
    { toolCallId: 'mcp-create' }
  )
  assert.equal(created.ok, true)
  assert.equal(created.server.transport, 'http')
  assert.deepEqual(created.server.headerNames, ['Authorization'])
  assert.doesNotMatch(JSON.stringify(created), /url-secret|header-secret/)
  assert.equal(syncedConfigs.length, 1)
  assert.equal(dataScopes.at(-1), 'mcp')

  const stored = db.getSettings().mcpClients[0]
  assert.equal(stored.url, 'https://mcp.example.com/v1?token=url-secret')
  assert.equal(stored.headers.Authorization, 'Bearer header-secret')

  const listed = await tools.list_mcp_servers.execute({}, { toolCallId: 'mcp-list' })
  assert.equal(listed.ok, true)
  assert.equal(listed.total, 1)
  assert.equal(listed.servers[0].id, created.server.id)
  assert.doesNotMatch(JSON.stringify(listed), /url-secret|header-secret/)

  const duplicate = await tools.create_mcp_server.execute(
    {
      name: 'demo mcp',
      command: 'npx',
      verify: false,
      reason: '测试同名拦截'
    },
    { toolCallId: 'mcp-duplicate' }
  )
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error, /同名/)

  const invalid = await tools.create_mcp_server.execute(
    {
      name: 'Invalid MCP',
      url: 'ftp://example.com/mcp',
      verify: false,
      reason: '测试无效地址'
    },
    { toolCallId: 'mcp-invalid' }
  )
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /HTTP/)

  const updated = await tools.update_mcp_server.execute(
    {
      serverId: created.server.id,
      enabled: false,
      url: 'https://mcp.example.com/v2?token=new-url-secret',
      reason: '切换地址并停用'
    },
    { toolCallId: 'mcp-update' }
  )
  assert.equal(updated.ok, true)
  assert.equal(updated.server.enabled, false)
  assert.doesNotMatch(JSON.stringify(updated), /new-url-secret|header-secret/)
  const afterUpdate = db.getSettings().mcpClients[0]
  assert.equal(afterUpdate.url, 'https://mcp.example.com/v2?token=new-url-secret')
  assert.equal(afterUpdate.headers.Authorization, 'Bearer header-secret')

  const replacedHeaders = await tools.update_mcp_server.execute(
    {
      serverId: created.server.id,
      headers: { 'X-API-Key': 'replacement-secret' },
      reason: '替换认证头'
    },
    { toolCallId: 'mcp-replace-headers' }
  )
  assert.equal(replacedHeaders.ok, true)
  assert.deepEqual(replacedHeaders.server.headerNames, ['X-API-Key'])
  assert.doesNotMatch(JSON.stringify(replacedHeaders), /replacement-secret/)
  assert.equal(
    db.getSettings().mcpClients[0].headers['X-API-Key'],
    'replacement-secret'
  )

  const stdio = await tools.create_mcp_server.execute(
    {
      name: 'Local Tools',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-everything'],
      env: { API_KEY: 'env-secret' },
      verify: false,
      reason: '添加本地 stdio MCP'
    },
    { toolCallId: 'mcp-stdio' }
  )
  assert.equal(stdio.ok, true)
  assert.equal(stdio.server.transport, 'stdio')
  assert.deepEqual(stdio.server.envNames, ['API_KEY'])
  assert.doesNotMatch(JSON.stringify(stdio), /env-secret/)

  const missing = await tools.test_mcp_server.execute(
    { serverId: 'mcp-missing' },
    { toolCallId: 'mcp-test-missing' }
  )
  assert.equal(missing.ok, false)

  const deleted = await tools.delete_mcp_server.execute(
    { serverId: created.server.id, reason: '清理测试配置' },
    { toolCallId: 'mcp-delete' }
  )
  assert.equal(deleted.ok, true)
  assert.equal(
    db.getSettings().mcpClients.some((server) => server.id === created.server.id),
    false
  )
  assert.equal(syncedConfigs.length, 5)
  assert.deepEqual(dataScopes, Array(5).fill('mcp'))
})
