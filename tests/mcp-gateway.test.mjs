import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { McpGatewayServer } = await loader.load('/src/main/plugins/mcp-gateway.ts')

const HOST = {
  id: 'host-1',
  alias: 'prod-01',
  hostname: '10.0.0.10',
  port: 22,
  username: 'root',
  folderId: null,
  authMethod: 'key',
  accounts: [
    {
      id: 'acc-1',
      label: 'root',
      username: 'root',
      authMethod: 'key',
      privateKeyPath: '~/.ssh/id_ed25519',
      isDefault: true
    }
  ],
  addresses: [
    { id: 'addr-1', label: 'lan', hostname: '10.0.0.10', port: 22, isDefault: true }
  ],
  jumpChains: [],
  isPinned: false,
  activeSubAgentCount: 0,
  lastUsedAt: 0,
  createdAt: 0,
  updatedAt: 0
}

function parseToolResult(result) {
  const text = result.content?.[0]?.text ?? ''
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }
  return {
    isError: Boolean(result.isError),
    text,
    data
  }
}

function createHarness() {
  const calls = {
    writeFile: [],
    mkdir: [],
    renamePath: [],
    removePath: [],
    testConnection: [],
    execUnified: [],
    listExecSessions: [],
    createForward: [],
    renameForward: [],
    closeForward: []
  }
  const forwards = [
    {
      id: 'pf-active',
      direction: 'local',
      hostId: HOST.id,
      hostAlias: HOST.alias,
      bindAddress: '127.0.0.1',
      bindPort: 8080,
      targetHost: '127.0.0.1',
      targetPort: 80,
      status: 'active',
      createdAt: 1
    },
    {
      id: 'pf-stopped',
      direction: 'remote',
      hostId: HOST.id,
      hostAlias: HOST.alias,
      bindAddress: '127.0.0.1',
      bindPort: 9000,
      targetHost: '127.0.0.1',
      targetPort: 3000,
      status: 'stopped',
      createdAt: 2
    }
  ]
  const db = {
    listHosts: () => [HOST]
  }
  const sshManager = {
    writeFile: async (...args) => {
      calls.writeFile.push(args)
      return { ok: true, path: args[1], bytes: args[2].length }
    },
    mkdir: async (...args) => {
      calls.mkdir.push(args)
      return { ok: true, path: args[1] }
    },
    renamePath: async (...args) => {
      calls.renamePath.push(args)
      return { ok: true, fromPath: args[1], toPath: args[2] }
    },
    removePath: async (...args) => {
      calls.removePath.push(args)
      return { ok: true, path: args[1] }
    },
    testConnection: async (input) => {
      calls.testConnection.push(input)
      return { ok: true, totalMs: 12, steps: [], summary: '连通 · 12ms' }
    },
    execUnified: async (host, command, options) => {
      calls.execUnified.push({ host, command, options })
      return {
        ok: true,
        sessionId: 'remote-exec-1',
        state: 'running',
        running: true,
        output: 'started',
        tty: false
      }
    },
    listExecSessions: (ownerThreadId) => {
      calls.listExecSessions.push(ownerThreadId)
      return [
        {
          sessionId: 'remote-exec-1',
          kind: 'remote',
          hostId: HOST.id,
          hostAlias: HOST.alias,
          command: 'sleep 60',
          tty: false,
          running: true,
          state: 'running',
          succeeded: null,
          createdAt: 1,
          lastActivityAt: 2,
          ownerThreadId
        }
      ]
    }
  }
  const portForwardManager = {
    list: () => forwards,
    create: async (host, input, allHosts, connectTimeoutMs) => {
      calls.createForward.push({ host, input, allHosts, connectTimeoutMs })
      return {
        ok: true,
        forward: {
          id: 'pf-new',
          hostId: host.id,
          hostAlias: host.alias,
          ...input,
          status: 'active',
          createdAt: 3
        }
      }
    },
    close: (forwardId) => {
      calls.closeForward.push(forwardId)
      return forwardId === 'pf-active' || forwardId === 'pf-new'
    },
    rename: (forwardId, name) => {
      calls.renameForward.push({ forwardId, name })
      const forward = forwards.find((item) => item.id === forwardId)
      if (!forward) return { ok: false, error: '端口映射不存在' }
      const trimmed = name.trim()
      const next = { ...forward }
      if (trimmed) next.name = trimmed
      else delete next.name
      return { ok: true, forward: next }
    }
  }
  const gateway = new McpGatewayServer(db, sshManager, portForwardManager)
  const server = gateway.createMcpServer()
  const tools = server._registeredTools
  const call = (name, input = {}) => tools[name].handler(input, {}).then(parseToolResult)
  return { calls, call, tools }
}

test('MCP Gateway registers the first-priority SSH and port-forward tools', () => {
  const { tools } = createHarness()
  for (const name of [
    'list_port_forwards',
    'create_port_forward',
    'update_port_forward',
    'close_port_forward',
    'sftp_write',
    'sftp_mkdir',
    'sftp_rename',
    'sftp_remove',
    'test_host_connection',
    'list_exec_sessions'
  ]) {
    assert.ok(tools[name], `expected MCP tool ${name} to be registered`)
  }
  assert.equal(tools.sftp_remove.annotations.destructiveHint, true)
  assert.equal(tools.list_port_forwards.annotations.readOnlyHint, true)
  assert.equal(tools.close_port_forward.annotations.destructiveHint, true)
  assert.match(tools.close_port_forward.description, /permanently delete/)
  assert.match(tools.create_port_forward.description, /restart/)
  const schema = tools.create_port_forward.inputSchema
  const fields = schema.shape ?? schema
  assert.ok(fields.accountId && fields.jumpChainId && fields.connectTimeoutMs)
  assert.equal(fields.reason, undefined)
  assert.equal(fields.secretId, undefined)
  assert.equal(fields.targetPort.safeParse(65536).success, false)
  assert.equal(fields.name.safeParse('n'.repeat(101)).success, false)
})

test('port forward tools list active rules, create tunnels and close them', async () => {
  const { call, calls } = createHarness()

  const listed = await call('list_port_forwards')
  assert.equal(listed.isError, false)
  assert.equal(listed.data.total, 1)
  assert.equal(listed.data.forwards[0].id, 'pf-active')

  const filtered = await call('list_port_forwards', { hostId: HOST.id })
  assert.equal(filtered.data.total, 1)
  const missingHost = await call('list_port_forwards', { hostId: 'missing' })
  assert.equal(missingHost.isError, true)

  const created = await call('create_port_forward', {
    hostId: HOST.id,
    name: '数据库隧道',
    direction: 'local',
    bindPort: 5432,
    targetHost: '127.0.0.1',
    targetPort: 5432,
    connectTimeoutMs: 12_000
  })
  assert.equal(created.isError, false)
  assert.equal(created.data.ok, true)
  assert.equal(calls.createForward.length, 1)
  assert.equal(calls.createForward[0].input.bindPort, 5432)
  assert.equal(calls.createForward[0].input.name, '数据库隧道')
  assert.equal(calls.createForward[0].connectTimeoutMs, 12_000)
  assert.equal(calls.createForward[0].allHosts.length, 1)

  const updated = await call('update_port_forward', {
    forwardId: 'pf-active',
    name: '改名后的隧道'
  })
  assert.equal(updated.isError, false)
  assert.equal(updated.data.ok, true)
  assert.equal(updated.data.forward.name, '改名后的隧道')
  assert.equal(calls.renameForward[0].forwardId, 'pf-active')
  assert.equal(calls.renameForward[0].name, '改名后的隧道')

  const updatedMissing = await call('update_port_forward', {
    forwardId: 'pf-missing',
    name: 'x'
  })
  assert.equal(updatedMissing.isError, false)
  assert.equal(updatedMissing.data.ok, false)

  const closed = await call('close_port_forward', { forwardId: 'pf-active' })
  assert.equal(closed.isError, false)
  assert.deepEqual(closed.data, { ok: true, forwardId: 'pf-active' })
  const missingForward = await call('close_port_forward', { forwardId: 'pf-missing' })
  assert.equal(missingForward.isError, true)
})

test('SFTP write, mkdir, rename and remove tools forward options over SSH', async () => {
  const { call, calls } = createHarness()

  const written = await call('sftp_write', {
    hostId: HOST.id,
    path: '/tmp/config.txt',
    content: 'hello',
    addressId: 'addr-1',
    connectTimeoutMs: 8_000
  })
  assert.equal(written.isError, false)
  assert.equal(calls.writeFile[0][0], HOST)
  assert.equal(calls.writeFile[0][1], '/tmp/config.txt')
  assert.equal(calls.writeFile[0][2], 'hello')
  assert.equal(calls.writeFile[0][3], 'utf8')
  assert.equal(calls.writeFile[0][4].addressId, 'addr-1')
  assert.equal(calls.writeFile[0][4].connectTimeoutMs, 8_000)
  assert.equal(calls.writeFile[0][4].allHosts.length, 1)

  await call('sftp_mkdir', { hostId: HOST.id, path: '/tmp/app' })
  assert.equal(calls.mkdir[0][2], true)

  const renamed = await call('sftp_rename', {
    hostId: HOST.id,
    fromPath: '/tmp/app/a',
    toPath: '/tmp/app/b'
  })
  assert.equal(renamed.isError, false)
  assert.equal(calls.renamePath[0][1], '/tmp/app/a')
  assert.equal(calls.renamePath[0][2], '/tmp/app/b')

  const removed = await call('sftp_remove', { hostId: HOST.id, path: '/tmp/app/a' })
  assert.equal(removed.isError, false)
  assert.equal(calls.removePath[0][2], false)

  const missing = await call('sftp_write', {
    hostId: 'missing',
    path: '/tmp/a',
    content: 'x'
  })
  assert.equal(missing.isError, true)
})

test('test_host_connection resolves the host target and passes connection options', async () => {
  const { call, calls } = createHarness()

  const result = await call('test_host_connection', {
    hostId: HOST.id,
    addressId: 'addr-1',
    accountId: 'acc-1',
    connectTimeoutMs: 10_000
  })
  assert.equal(result.isError, false)
  assert.equal(result.data.ok, true)
  assert.equal(calls.testConnection.length, 1)
  assert.equal(calls.testConnection[0].target.hostname, '10.0.0.10')
  assert.equal(calls.testConnection[0].target.username, 'root')
  assert.equal(calls.testConnection[0].timeoutMs, 10_000)
  assert.deepEqual(calls.testConnection[0].hops, [])

  const badAddress = await call('test_host_connection', {
    hostId: HOST.id,
    addressId: 'missing-address'
  })
  assert.equal(badAddress.isError, true)
  assert.equal(calls.testConnection.length, 1)
})

test('MCP exec sessions are tagged for discovery by list_exec_sessions', async () => {
  const { call, calls } = createHarness()

  await call('exec_remote_command', { hostId: HOST.id, command: 'sleep 60' })
  assert.equal(calls.execUnified.length, 1)
  const ownerThreadId = calls.execUnified[0].options.ownerThreadId
  assert.equal(ownerThreadId, 'mcp-gateway')

  const listed = await call('list_exec_sessions')
  assert.equal(listed.isError, false)
  assert.equal(calls.listExecSessions[0], 'mcp-gateway')
  assert.equal(listed.data.sessions.length, 1)
  assert.equal(listed.data.sessions[0].sessionId, 'remote-exec-1')
  assert.equal(listed.data.sessions[0].hostId, HOST.id)
})

test('get_thread reads only the requested tail and preserves chronological tie order before filtering', async t => {
  const { GGTermDatabase } = await loader.load('/src/main/db/database.ts')
  const { createThreadRecord } = await loader.load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const threadId = 'recent'
  db.insertThread(createThreadRecord(threadId,
    { projectId: null, title: 'recent', localDirs: [], localFiles: [], hostIds: [] }, db.getSettings()))
  for (let i = 0; i < 1000; i++) {
    db.upsertMessage({ id: 'row-' + i, threadId, createdAt: 1, role: 'assistant', parts: [
      { id: 'content', type: i === 998 ? 'reasoning' : 'text', text: String(i) }
    ] })
  }
  const decode = t.mock.method(db, 'decodeMessage')
  t.mock.method(db, 'listMessagesByThread', () => assert.fail('read entire conversation'))
  t.mock.method(db, 'listThreads', () => assert.fail('read all threads'))
  const server = new McpGatewayServer(db, {}, {}).createMcpServer()
  const handler = server._registeredTools.get_thread.handler
  const result = parseToolResult(await handler({ threadId, messageLimit: 3 }, {}))
  assert.equal(result.isError, false, result.text)
  assert.deepEqual(result.data.messages.map(message => message.text), ['997', '999'])
  assert.equal(decode.mock.callCount(), 3)
  assert.equal(db.updateThread(threadId, { isUnread: true }).isUnread, true)
})
