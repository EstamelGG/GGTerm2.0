import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : port)
    })
  })
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

async function reservePort() {
  const server = net.createServer()
  const port = await listen(server)
  await closeServer(server)
  return port
}

function waitForData(stream, expected, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    let received = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`等待数据超时，已收到：${received}`))
    }, timeoutMs)
    const onData = (chunk) => {
      received += chunk.toString('utf8')
      if (received.includes(expected)) {
        cleanup()
        resolve(received)
      }
    }
    const onError = (error) => {
      cleanup()
      reject(error)
    }
    const cleanup = () => {
      clearTimeout(timer)
      stream.removeListener('data', onData)
      stream.removeListener('error', onError)
    }
    stream.on('data', onData)
    stream.on('error', onError)
  })
}

class FakeSshClient extends EventEmitter {
  constructor() {
    super()
    this.closed = false
    this.unforwarded = false
  }

  forwardOut(_srcIP, _srcPort, dstHost, dstPort, callback) {
    const socket = net.connect({ host: dstHost, port: dstPort })
    socket.close = () => socket.destroy()
    socket.once('connect', () => callback(undefined, socket))
    socket.once('error', (error) => callback(error))
    return this
  }

  forwardIn(bindAddress, bindPort, callback) {
    this.bound = { bindAddress, bindPort }
    callback(undefined, bindPort)
    return this
  }

  unforwardIn(_bindAddress, _bindPort, callback) {
    this.unforwarded = true
    callback?.()
    return this
  }
}

test('port forward input normalization and endpoint formatting', async (t) => {
  const load = await loadModules(t)
  const {
    normalizePortForwardInput,
    describePortForwardEndpoint,
    describePortForward
  } = await load('/src/shared/port-forward.ts')

  const local = normalizePortForwardInput({
    hostId: 'host-1',
    direction: 'local',
    bindPort: 8080,
    targetHost: '10.0.0.5',
    targetPort: 80
  })
  assert.equal(local.ok, true)
  assert.equal(local.value.bindAddress, '127.0.0.1')

  assert.equal(
    normalizePortForwardInput({
      hostId: 'host-1',
      direction: 'sideways',
      bindPort: 8080,
      targetHost: '10.0.0.5',
      targetPort: 80
    }).ok,
    false
  )
  assert.equal(
    normalizePortForwardInput({
      hostId: 'host-1',
      direction: 'local',
      bindPort: 0,
      targetHost: '10.0.0.5',
      targetPort: 80
    }).ok,
    false
  )
  assert.equal(
    normalizePortForwardInput({
      hostId: 'host-1',
      direction: 'remote',
      bindPort: 9000,
      targetHost: '',
      targetPort: 3000
    }).ok,
    false
  )

  assert.equal(
    describePortForwardEndpoint({
      bindAddress: '::1',
      bindPort: 8080,
      targetHost: 'example.internal',
      targetPort: 443
    }),
    '[::1]:8080 → example.internal:443'
  )
  assert.equal(
    describePortForward({
      direction: 'local',
      hostAlias: '堡垒机',
      bindAddress: '127.0.0.1',
      bindPort: 8080,
      targetHost: '10.0.0.5',
      targetPort: 80
    }),
    '本机 127.0.0.1:8080 → 堡垒机 → 10.0.0.5:80'
  )
})

test('port forward panel shows add button and per-rule switches without inline form', async (t) => {
  const load = await loadModules(t)
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { PortForwardPanel } = await load(
    '/src/renderer/src/components/PortForwardPanel.tsx'
  )
  const host = {
    id: 'host-1',
    alias: '测试主机',
    hostname: '10.0.0.1',
    port: 22,
    username: 'root',
    folderId: null,
    authMethod: 'password',
    isPinned: false,
    activeSubAgentCount: 0,
    lastUsedAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  const html = renderToStaticMarkup(
    React.createElement(PortForwardPanel, {
      hosts: [host],
      folders: [],
      preferredHostIds: [],
      forwards: [
        {
          id: 'pf-1',
          name: 'Confluence + Nessus 反代',
          direction: 'local',
          hostId: host.id,
          hostAlias: host.alias,
          bindAddress: '127.0.0.1',
          bindPort: 8080,
          targetHost: '127.0.0.1',
          targetPort: 80,
          status: 'stopped',
          createdAt: 1
        }
      ],
      loading: false,
      onCreate: async () => ({ ok: true }),
      onSetEnabled: async () => ({ ok: true }),
      onCloseForward: async () => ({ ok: true }),
      onRenameForward: async () => ({ ok: true }),
      onRefresh: () => {}
    })
  )

  assert.match(html, /新增转发/)
  assert.match(html, /全部关闭/)
  assert.match(html, /删除/)
  assert.match(html, /Confluence \+ Nessus 反代/)
  assert.match(html, /role="checkbox"/)
  assert.match(html, /role="switch"/)
  assert.match(html, /aria-checked="false"/)
  assert.match(html, /已停用/)
  assert.doesNotMatch(html, /本机监听地址/)
})

test('port forward manager creates local forwarding, forwards TCP, and cleans up', async (t) => {
  const load = await loadModules(t)
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')

  const echoServer = net.createServer((socket) => socket.pipe(socket))
  const echoPort = await listen(echoServer)
  t.after(() => closeServer(echoServer))

  const localPort = await reservePort()
  const events = []
  const clients = []
  const manager = new PortForwardManager(async () => {
    const client = new FakeSshClient()
    clients.push(client)
    return {
      ok: true,
      client,
      close: () => {
        client.closed = true
      }
    }
  })
  t.after(() => manager.disposeAll())
  manager.subscribe((event) => events.push(event))

  const host = { id: 'host-1', alias: '测试主机' }
  const created = await manager.create(
    host,
    {
      hostId: host.id,
      name: '  初始名称  ',
      direction: 'local',
      bindPort: localPort,
      targetHost: '127.0.0.1',
      targetPort: echoPort
    },
    [host]
  )
  assert.equal(created.ok, true)
  assert.equal(created.forward.status, 'active')
  assert.equal(created.forward.name, '初始名称')
  assert.equal(created.forward.bindPort, localPort)
  assert.deepEqual(
    events.map((event) => event.type),
    ['upsert', 'upsert']
  )
  assert.equal(manager.list().length, 1)

  const duplicate = await manager.create(
    host,
    {
      hostId: host.id,
      direction: 'local',
      bindPort: localPort,
      targetHost: '127.0.0.1',
      targetPort: echoPort
    },
    [host]
  )
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error, /已有活动映射/)

  const renamed = manager.rename(created.forward.id, '  测试隧道  ')
  assert.equal(renamed.ok, true)
  assert.equal(renamed.forward.name, '测试隧道')
  assert.equal(manager.get(created.forward.id)?.name, '测试隧道')
  const cleared = manager.rename(created.forward.id, '   ')
  assert.equal(cleared.ok, true)
  assert.equal(cleared.forward.name, undefined)
  assert.equal(manager.get(created.forward.id)?.name, undefined)

  const clientSocket = net.connect({ host: '127.0.0.1', port: localPort })
  const echoed = waitForData(clientSocket, 'ping-through-forward')
  clientSocket.write('ping-through-forward')
  assert.equal(await echoed, 'ping-through-forward')
  clientSocket.destroy()

  assert.equal(manager.close(created.forward.id), true)
  assert.equal(manager.list().length, 0)
  assert.equal(clients[0].closed, true)
  assert.equal(events.at(-1).type, 'remove')
})

test('port forward manager stops and re-enables a rule without removing it', async (t) => {
  const load = await loadModules(t)
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')

  const echoServer = net.createServer((socket) => socket.pipe(socket))
  const echoPort = await listen(echoServer)
  t.after(() => closeServer(echoServer))
  const localPort = await reservePort()
  const clients = []
  const manager = new PortForwardManager(async () => {
    const client = new FakeSshClient()
    clients.push(client)
    return {
      ok: true,
      client,
      close: () => {
        client.closed = true
      }
    }
  })
  t.after(() => manager.disposeAll())

  const host = { id: 'host-1', alias: '测试主机' }
  const created = await manager.create(
    host,
    {
      hostId: host.id,
      direction: 'local',
      bindPort: localPort,
      targetHost: '127.0.0.1',
      targetPort: echoPort
    },
    [host]
  )
  assert.equal(created.ok, true)
  assert.equal(created.forward.status, 'active')

  const disabled = await manager.setEnabled(created.forward.id, false)
  assert.equal(disabled.ok, true)
  assert.equal(disabled.forward.status, 'stopped')
  assert.equal(manager.list().length, 1)
  assert.equal(manager.get(created.forward.id)?.status, 'stopped')
  assert.equal(clients[0].closed, true)

  const reenabled = await manager.setEnabled(created.forward.id, true)
  assert.equal(reenabled.ok, true)
  assert.equal(reenabled.forward.status, 'active')
  assert.equal(manager.list().length, 1)
  assert.equal(clients.length, 2)

  const clientSocket = net.connect({ host: '127.0.0.1', port: localPort })
  const echoed = waitForData(clientSocket, 'reenabled')
  clientSocket.write('reenabled')
  assert.equal(await echoed, 'reenabled')
  clientSocket.destroy()

  await manager.setEnabled(created.forward.id, false)
  const duplicateWhileStopped = await manager.create(
    host,
    {
      hostId: host.id,
      direction: 'local',
      bindPort: localPort,
      targetHost: '127.0.0.1',
      targetPort: echoPort
    },
    [host]
  )
  assert.equal(duplicateWhileStopped.ok, true)
  assert.equal(manager.list().length, 2)
  assert.equal(manager.close(created.forward.id), true)
  assert.equal(manager.list().length, 1)
})

test('port forward manager keeps a rule in error state when re-enable fails', async (t) => {
  const load = await loadModules(t)
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')
  const localPort = await reservePort()
  let available = true
  const manager = new PortForwardManager(async () => {
    if (!available) return { ok: false, error: '认证失败' }
    const client = new FakeSshClient()
    return {
      ok: true,
      client,
      close: () => {
        client.closed = true
      }
    }
  })
  t.after(() => manager.disposeAll())

  const host = { id: 'host-1', alias: '测试主机' }
  const created = await manager.create(
    host,
    {
      hostId: host.id,
      direction: 'local',
      bindPort: localPort,
      targetHost: '127.0.0.1',
      targetPort: 3000
    },
    [host]
  )
  assert.equal(created.ok, true)
  await manager.setEnabled(created.forward.id, false)

  available = false
  const failed = await manager.setEnabled(created.forward.id, true)
  assert.equal(failed.ok, false)
  assert.match(failed.error, /认证失败/)
  assert.equal(manager.get(created.forward.id)?.status, 'error')
  assert.equal(manager.list().length, 1)

  available = true
  const retried = await manager.setEnabled(created.forward.id, true)
  assert.equal(retried.ok, true)
  assert.equal(retried.forward.status, 'active')
  assert.equal(manager.list().length, 1)
})

test('port forward manager supports remote forwarding back to a local target', async (t) => {
  const load = await loadModules(t)
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')

  const echoServer = net.createServer((socket) => socket.pipe(socket))
  const echoPort = await listen(echoServer)
  t.after(() => closeServer(echoServer))

  const client = new FakeSshClient()
  const manager = new PortForwardManager(async () => ({
    ok: true,
    client,
    close: () => {
      client.closed = true
    }
  }))
  t.after(() => manager.disposeAll())

  const created = await manager.create(
    { id: 'host-1', alias: '测试主机' },
    {
      hostId: 'host-1',
      direction: 'remote',
      bindAddress: '127.0.0.1',
      bindPort: 19001,
      targetHost: '127.0.0.1',
      targetPort: echoPort
    },
    []
  )
  assert.equal(created.ok, true)
  assert.equal(client.bound.bindAddress, '127.0.0.1')
  assert.equal(client.bound.bindPort, 19001)

  const channel = new PassThrough()
  client.emit(
    'tcp connection',
    {
      srcIP: '127.0.0.1',
      srcPort: 50000,
      destIP: '127.0.0.1',
      destPort: 19001
    },
    () => channel,
    () => {}
  )
  const echoed = waitForData(channel, 'remote-ping')
  channel.write('remote-ping')
  assert.equal(await echoed, 'remote-ping')

  assert.equal(manager.close(created.forward.id), true)
  assert.equal(client.unforwarded, true)
  assert.equal(manager.list().length, 0)
})

test('port forward manager removes failed starts and can close all mappings for a host', async (t) => {
  const load = await loadModules(t)
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')

  const events = []
  let available = false
  const client = new FakeSshClient()
  const manager = new PortForwardManager(async () =>
    available
      ? {
          ok: true,
          client,
          close: () => {
            client.closed = true
          }
        }
      : { ok: false, error: '认证失败' }
  )
  t.after(() => manager.disposeAll())
  manager.subscribe((event) => events.push(event))

  const failed = await manager.create(
    { id: 'host-1', alias: '测试主机' },
    {
      hostId: 'host-1',
      direction: 'remote',
      bindPort: 19002,
      targetHost: '127.0.0.1',
      targetPort: 3000
    },
    []
  )
  assert.equal(failed.ok, false)
  assert.match(failed.error, /认证失败/)
  assert.equal(manager.list().length, 0)
  assert.deepEqual(
    events.map((event) => event.type),
    ['upsert', 'remove']
  )

  available = true
  const created = await manager.create(
    { id: 'host-1', alias: '测试主机' },
    {
      hostId: 'host-1',
      direction: 'remote',
      bindPort: 19002,
      targetHost: '127.0.0.1',
      targetPort: 3000
    },
    []
  )
  assert.equal(created.ok, true)
  assert.equal(manager.list().length, 1)
  assert.equal(manager.closeForHost('host-1'), 1)
  assert.equal(manager.list().length, 0)
  assert.equal(client.unforwarded, true)
  assert.equal(client.closed, true)
  assert.equal(manager.closeForHost('missing-host'), 0)
})

test('agent can list, create, and close port forwards on an authorized host', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const host = db.insertHost(
    createHostRecord('host-agent', {
      alias: '测试主机',
      hostname: '127.0.0.1',
      port: 22,
      username: 'root',
      authMethod: 'key',
      accounts: [{ id: 'acc', username: 'root', authMethod: 'key', isDefault: true }],
      addresses: [{ id: 'addr', hostname: '127.0.0.1', port: 22, isDefault: true }],
      jumpChains: []
    })
  )
  const client = new FakeSshClient()
  const manager = new PortForwardManager(async () => ({
    ok: true,
    client,
    close: () => {
      client.closed = true
    }
  }))
  t.after(() => manager.disposeAll())
  const executor = new AgentToolExecutor({
    db,
    sshManager: {},
    localShellManager: {},
    portForwardManager: manager,
    browserController: null,
    browserOwnerKey: 'test',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'full-auto',
    threadId: 'thread-agent',
    messageId: 'message-agent',
    localDirs: [],
    localFiles: [],
    initialHosts: [host],
    userGoal: '测试端口转发',
    upsertPart: () => {}
  })
  const tools = createAgentTools(executor)
  assert.ok(tools.list_port_forwards)
  assert.ok(tools.create_port_forward)
  assert.ok(tools.update_port_forward)
  assert.ok(tools.close_port_forward)

  const created = await tools.create_port_forward.execute(
    {
      hostId: host.id,
      name: '远程测试映射',
      direction: 'remote',
      bindAddress: '127.0.0.1',
      bindPort: 19003,
      targetHost: '127.0.0.1',
      targetPort: 3000,
      reason: '测试创建远程映射'
    },
    { toolCallId: 'pf-create' }
  )
  assert.equal(created.ok, true)
  assert.equal(created.forward.status, 'active')
  assert.equal(created.forward.hostId, host.id)
  assert.equal(created.forward.name, '远程测试映射')

  const listed = await tools.list_port_forwards.execute(
    { hostId: host.id },
    { toolCallId: 'pf-list' }
  )
  assert.equal(listed.ok, true)
  assert.equal(listed.total, 1)
  assert.equal(listed.forwards[0].id, created.forward.id)
  assert.equal(listed.forwards[0].name, '远程测试映射')

  const updated = await tools.update_port_forward.execute(
    {
      forwardId: created.forward.id,
      name: '新的用途说明',
      reason: '编辑映射名称'
    },
    { toolCallId: 'pf-update' }
  )
  assert.equal(updated.ok, true)
  assert.equal(updated.forward.name, '新的用途说明')

  const closed = await tools.close_port_forward.execute(
    { forwardId: created.forward.id, reason: '测试停止映射' },
    { toolCallId: 'pf-close' }
  )
  assert.equal(closed.ok, true)
  assert.equal(manager.list().length, 0)
  assert.equal(client.unforwarded, true)
})

test('persists port forward rules in the encrypted database', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const rule = {
    id: 'pf-saved',
    name: '数据库隧道',
    direction: 'local',
    hostId: 'host-1',
    hostAlias: '测试主机',
    bindAddress: '127.0.0.1',
    bindPort: 5432,
    targetHost: '10.0.0.5',
    targetPort: 5432,
    addressId: 'addr-1',
    accountId: 'acc-1',
    jumpChainId: 'jump-1',
    direct: false,
    enabled: true,
    createdAt: 100,
    updatedAt: 200
  }
  db.savePortForward(rule)
  assert.deepEqual(db.listPortForwards(), [rule])

  db.savePortForward({ ...rule, name: undefined, enabled: false, updatedAt: 300 })
  const updated = db.listPortForwards()[0]
  assert.equal(updated.name, undefined)
  assert.equal(updated.enabled, false)
  assert.equal(updated.updatedAt, 300)
  assert.equal(updated.addressId, 'addr-1')
  assert.equal(updated.direct, false)

  db.savePortForward({ ...rule, id: 'pf-other-host', hostId: 'host-2', name: '另一条' })
  db.deletePortForward('pf-saved')
  assert.deepEqual(
    db.listPortForwards().map((item) => item.id),
    ['pf-other-host']
  )
  db.deletePortForwardsForHost('host-2')
  assert.deepEqual(db.listPortForwards(), [])
})

test('restores persisted port forwards on restart and keeps enabled rules active', async (t) => {
  const load = await loadModules(t)
  const { PortForwardManager } = await load('/src/main/ssh/port-forward-manager.ts')

  const records = new Map()
  const persistence = {
    save: (rule) => records.set(rule.id, structuredClone(rule)),
    delete: (forwardId) => records.delete(forwardId)
  }
  const host = { id: 'host-1', alias: '测试主机' }
  const makeClient = () => {
    const client = new FakeSshClient()
    return {
      ok: true,
      client,
      close: () => {
        client.closed = true
      }
    }
  }

  const manager = new PortForwardManager(async () => makeClient(), persistence)
  const active = await manager.create(
    host,
    {
      hostId: host.id,
      name: '启用规则',
      direction: 'remote',
      bindPort: 19004,
      targetHost: '127.0.0.1',
      targetPort: 3000
    },
    [host]
  )
  const stopped = await manager.create(
    host,
    {
      hostId: host.id,
      name: '停用规则',
      direction: 'remote',
      bindPort: 19005,
      targetHost: '127.0.0.1',
      targetPort: 3000
    },
    [host]
  )
  assert.equal(active.ok, true)
  assert.equal(stopped.ok, true)
  await manager.setEnabled(stopped.forward.id, false)
  manager.rename(active.forward.id, '改名后的规则')

  assert.equal(records.size, 2)
  assert.equal(records.get(active.forward.id).enabled, true)
  assert.equal(records.get(active.forward.id).name, '改名后的规则')
  assert.equal(records.get(stopped.forward.id).enabled, false)

  manager.disposeAll()
  assert.equal(records.size, 2)

  const restored = new PortForwardManager(async () => makeClient(), persistence)
  t.after(() => restored.disposeAll())
  restored.restore(Array.from(records.values()), [host])

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (restored.get(active.forward.id)?.status === 'active') break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }

  assert.equal(restored.list().length, 2)
  const restoredActive = restored.get(active.forward.id)
  assert.equal(restoredActive?.name, '改名后的规则')
  assert.equal(restoredActive?.status, 'active')
  assert.equal(restored.get(stopped.forward.id)?.status, 'stopped')

  restored.close(stopped.forward.id)
  restored.close(active.forward.id)
  assert.equal(records.size, 0)
})
