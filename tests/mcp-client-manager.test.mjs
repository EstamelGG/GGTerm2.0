import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader([{
  name: 'offline-mcp-client',
  enforce: 'pre',
  transform(code, id) {
    if (id.endsWith('/mcp-client-manager.ts')) {
      return code.replace("from '@ai-sdk/mcp'", "from 'virtual:offline-mcp'")
    }
  },
  resolveId: id => id === 'virtual:offline-mcp' ? '\0offline-mcp' : null,
  load: id => id === '\0offline-mcp' ? `
    export let open
    export function setOpen(fn) { open = fn }
    export function createMCPClient(options) { return open(options) }
  ` : null
}])
after(() => loader.close())
const { setOpen } = await loader.load('virtual:offline-mcp')
const { McpClientManager, testMcpServerConnection } = await loader.load('/src/main/plugins/mcp-client-manager.ts')

function config(id) {
  return { id, name: id, enabled: true, transport: 'http', url: 'https://' + id + '.invalid/' }
}

function mockClient(t, name) {
  const listeners = new Set()
  return {
    serverInfo: { name },
    close: t.mock.fn(async () => {}),
    listTools: t.mock.fn(async () => ({ tools: [{ name }] })),
    callTool: t.mock.fn(async ({ name }) => ({ content: [{ type: 'text', text: name }] })),
    onNotification(callback) {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    changeTools() {
      for (const listener of listeners) listener({ method: 'notifications/tools/list_changed' })
    }
  }
}

function fixture(t, configs, open) {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline fixture') })
  const connect = t.mock.fn(open)
  setOpen(connect)
  const manager = new McpClientManager(() => configs)
  t.after(() => manager.disposeAll())
  return { manager, connect }
}

test('MCP connection test and bindings paginate identically, hints cannot grant read-only permissions', async t => {
  const configs = [config('server')]
  const clients = []
  const { manager, connect } = fixture(t, configs, async () => {
    const client = mockClient(t, 'server')
    client.listTools = t.mock.fn(async ({ params } = {}) =>
      params?.cursor === 'p2'
        ? { tools: [{ name: 'second', annotations: { readOnlyHint: true } }] }
        : { tools: [{ name: 'first' }], nextCursor: 'p2' }
    )
    clients.push(client)
    return client
  })
  const probe = await testMcpServerConnection(configs[0])
  assert.deepEqual(probe.tools.map(tool => tool.name), ['first', 'second'])
  assert.equal(probe.tools[1].readOnly, true)
  assert.equal(clients[0].close.mock.callCount(), 1)
  const { tools } = await manager.getBindings()
  assert.deepEqual(tools.map(tool => tool.name), ['first', 'second'])
  assert.equal(tools[1].readOnly, false)
  assert.equal((await tools[1].callTool({})).content[0].text, 'second')
  assert.equal(manager.getCachedBindings().tools.length, 2)
  assert.equal(connect.mock.callCount(), 2)
})

test('cached preview performs no I/O and a selected client connects without starting unrelated servers', async t => {
  const configs = [config('a'), config('b'), { ...config('disabled'), enabled: false }]
  const { manager, connect } = fixture(t, configs, async options =>
    mockClient(t, new URL(options.transport.url).hostname)
  )
  assert.deepEqual(manager.getCachedBindings(), { tools: [], errors: [] })
  assert.equal(connect.mock.callCount(), 0)
  const selected = await manager.getBindings(['b'])
  assert.deepEqual(selected.tools.map(tool => tool.serverId), ['b'])
  assert.deepEqual(manager.getCachedBindings().tools.map(tool => tool.serverId), ['b'])
  assert.equal(connect.mock.callCount(), 1)
})

test('settings show only enabled tool metadata and share in-flight discovery with the agent', async t => {
  const configs = [config('docs'), { ...config('off'), enabled: false }, config('other')]
  const client = mockClient(t, 'docs')
  client.listTools = t.mock.fn(async () => ({
    tools: [{ name: 'find', description: 'Search docs', inputSchema: { type: 'object' } }]
  }))
  const { manager, connect } = fixture(t, configs, async () => client)
  assert.equal((await manager.getServerTools('off')).ok, false)
  assert.equal((await manager.getServerTools('missing')).ok, false)
  assert.equal(connect.mock.callCount(), 0)
  const [catalog, bindings] = await Promise.all([manager.getServerTools('docs'), manager.getBindings(['docs'])])
  assert.deepEqual(catalog.tools, [{ name: 'find', description: 'Search docs', readOnly: false }])
  assert.equal(typeof bindings.tools[0].callTool, 'function')
  assert.deepEqual(await manager.getServerTools('docs'), catalog)
  assert.equal(connect.mock.callCount(), 1)
  assert.equal(client.listTools.mock.callCount(), 1)
  assert.equal(client.callTool.mock.callCount(), 0)
  client.changeTools()
  client.listTools = t.mock.fn(async () => ({ tools: [] }))
  assert.deepEqual((await manager.getServerTools('docs')).tools, [])
  assert.equal(client.listTools.mock.callCount(), 1)
})

test('turning off an MCP server during discovery discards its catalog', async t => {
  const configs = [config('docs')]
  const client = mockClient(t, 'docs')
  const pending = Promise.withResolvers()
  client.listTools = () => pending.promise
  const { manager } = fixture(t, configs, async () => client)
  const catalog = manager.getServerTools('docs')
  await nextTurn()
  configs[0].enabled = false
  manager.syncConfigs(configs)
  pending.resolve({ tools: [{ name: 'late' }] })
  const result = await catalog
  assert.equal(result.ok, false)
  assert.equal(result.tools, undefined)
  assert.equal(client.close.mock.callCount(), 1)
  assert.deepEqual(manager.getCachedBindings().tools, [])
})

test('parallel discovery shares pending opens and exposes ready tools while another server is slow', async t => {
  const slow = Promise.withResolvers()
  const { manager, connect } = fixture(t, [config('slow'), config('fast')], async options =>
    options.transport.url.includes('slow') ? slow.promise : mockClient(t, 'fast')
  )
  const first = manager.getBindings()
  const second = manager.getBindings()
  await nextTurn()
  assert.equal(connect.mock.callCount(), 2)
  assert.deepEqual(manager.getCachedBindings().tools.map(tool => tool.name), ['fast'])
  slow.resolve(mockClient(t, 'slow'))
  for (const result of await Promise.all([first, second])) {
    assert.deepEqual(result.tools.map(tool => tool.name), ['slow', 'fast'])
  }
})

test('repeated cursors fail bounded discovery without caching a partial catalog', async t => {
  const client = mockClient(t, 'broken')
  client.listTools = t.mock.fn(async () => ({ tools: [{ name: 'x' }], nextCursor: 'repeat' }))
  const { manager } = fixture(t, [config('broken'), config('good')], async options =>
    options.transport.url.includes('broken') ? client : mockClient(t, 'good')
  )
  const result = await manager.getBindings()
  assert.deepEqual(result.tools.map(tool => tool.name), ['good'])
  assert.equal(result.errors.length, 1)
  assert.equal(client.listTools.mock.callCount(), 2)
  assert.equal(client.close.mock.callCount(), 1)
  assert.deepEqual(manager.getCachedBindings().tools.map(tool => tool.name), ['good'])
})

test('a changed or disabled server rejects stale bindings and closes late arrivals once', async t => {
  const configs = [config('server')]
  const opening = Promise.withResolvers()
  const old = mockClient(t, 'old')
  const live = mockClient(t, 'live')
  const { manager } = fixture(t, configs, async options =>
    options.transport.url.includes('server') ? opening.promise : live
  )
  const pending = manager.getBindings()
  configs[0] = { ...configs[0], url: 'https://replacement.invalid/' }
  manager.syncConfigs(configs)
  const { tools: [tool] } = await manager.getBindings()
  opening.resolve(old)
  assert.deepEqual((await pending).tools, [])
  assert.equal(old.close.mock.callCount(), 1)
  assert.equal(old.listTools.mock.callCount(), 0)
  assert.equal(manager.getCachedBindings().tools[0].name, 'live')
  configs[0] = { ...configs[0], enabled: false }
  manager.syncConfigs(configs)
  await assert.rejects(tool.callTool({}))
  assert.equal(live.close.mock.callCount(), 1)
  assert.equal(live.callTool.mock.callCount(), 0)
})

test('catalog change invalidates old handles and disconnect never replays a submitted operation', async t => {
  const first = mockClient(t, 'first')
  const second = mockClient(t, 'fresh connection')
  const clients = [first, second]
  const { manager, connect } = fixture(t, [config('test')], async () => clients.shift())
  const { tools: [original] } = await manager.getBindings()
  first.listTools = t.mock.fn(async () => ({ tools: [{ name: 'updated' }] }))
  first.changeTools()
  assert.deepEqual(manager.getCachedBindings().tools, [])
  await assert.rejects(original.callTool({}))
  const { tools: [updated] } = await manager.getBindings()
  assert.equal(updated.name, 'updated')
  first.callTool = t.mock.fn(async () => { throw new Error('Connection closed') })
  await assert.rejects(updated.callTool({}), /Connection closed/)
  assert.equal(first.callTool.mock.callCount(), 1)
  assert.equal(connect.mock.callCount(), 1)
  assert.deepEqual(manager.getCachedBindings().tools, [])
  assert.equal((await manager.getBindings()).tools[0].name, 'fresh connection')
  assert.equal(second.callTool.mock.callCount(), 0)
})

test('dispose during listing cannot resurrect a connection or return callable handles', async t => {
  const client = mockClient(t, 'late')
  const listed = Promise.withResolvers()
  client.listTools = () => listed.promise
  const { manager, connect } = fixture(t, [config('server')], async () => client)
  const pending = manager.getBindings()
  await nextTurn()
  await manager.disposeAll()
  listed.resolve({ tools: [{ name: 'late' }] })
  assert.deepEqual((await pending).tools, [])
  assert.deepEqual(manager.getCachedBindings().tools, [])
  assert.deepEqual((await manager.getBindings()).tools, [])
  assert.equal(client.close.mock.callCount(), 1)
  assert.equal(connect.mock.callCount(), 1)
})

test('stdio exit invalidates a dormant session without touching a newer connection', async t => {
  const configs = [{ id: 's', enabled: true, name: 's', transport: 'stdio', command: 'offline-fixture' }]
  const transports = []
  const closed = t.mock.fn()
  const { manager } = fixture(t, configs, async ({ transport }) => {
    transports.push(transport)
    transport.onclose = closed
    return mockClient(t, 'tool')
  })
  const { tools: [first] } = await manager.getBindings()
  transports[0].onclose()
  assert.equal(closed.mock.callCount(), 1)
  assert.deepEqual(manager.getCachedBindings().tools, [])
  await assert.rejects(first.callTool({}))
  await manager.getBindings()
  transports[0].onclose()
  assert.equal(manager.getCachedBindings().tools.length, 1)
})

test('a JSON-RPC input error does not evict concurrent tools from the same session', async t => {
  const client = mockClient(t, 'server')
  const { manager } = fixture(t, [config('test')], async () => client)
  const { tools: [tool] } = await manager.getBindings()
  client.callTool = async () => { throw Object.assign(new Error('Invalid params'), { code: -32602 }) }
  await assert.rejects(tool.callTool({}), /Invalid params/)
  assert.equal(client.close.mock.callCount(), 0)
  assert.equal(manager.getCachedBindings().tools.length, 1)
})

test('tool discovery caps unbounded unique cursors and invalidates an in-flight catalog change', async t => {
  let count = 0
  const infinite = mockClient(t, 'infinite')
  infinite.listTools = async () => ({ tools: [], nextCursor: String(++count) })
  const changing = mockClient(t, 'changing')
  changing.listTools = async () => {
    changing.changeTools()
    return { tools: [{ name: 'stale' }] }
  }
  const { manager } = fixture(t, [config('infinite'), config('changing')], async options =>
    options.transport.url.includes('infinite') ? infinite : changing
  )
  const result = await manager.getBindings()
  assert.equal(count, 100)
  assert.equal(result.errors.length, 2)
  assert.deepEqual(result.tools, [])
  assert.deepEqual(manager.getCachedBindings().tools, [])
})
