import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { loadModules } from './load-modules.mjs'

const hostInput = {
  alias: 'retry-host',
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  authMethod: 'password'
}

const hopInput = {
  alias: 'retry-host',
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  authMethod: 'password'
}

test('TCP retries are capped independently from the SSH handshake and authentication', async t => {
  const load = await loadModules(t)
  const { buildSshConnectAttemptTimeouts, isRetryableSshConnectError } = await load(
    '/src/main/ssh/ssh-manager.ts'
  )
  assert.deepEqual(buildSshConnectAttemptTimeouts(), [5_000, 10_000, 10_000])
  assert.deepEqual(buildSshConnectAttemptTimeouts(10_000), [5_000, 5_000])
  assert.deepEqual(buildSshConnectAttemptTimeouts(60_000), [5_000, 10_000, 10_000])
  assert.deepEqual(buildSshConnectAttemptTimeouts(1_000), [1_000])

  assert.equal(isRetryableSshConnectError('连接超时'), true)
  assert.equal(isRetryableSshConnectError('connect ETIMEDOUT 10.0.0.1:22'), true)
  assert.equal(isRetryableSshConnectError('read ECONNRESET'), true)
  assert.equal(isRetryableSshConnectError('认证失败'), false)
  assert.equal(isRetryableSshConnectError('连接被拒绝'), false)
  assert.equal(isRetryableSshConnectError('域名解析失败'), false)
})

async function timedConnections(t) {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const manager = new SshManager()
  const clients = []
  t.mock.method(ssh2.Client.prototype, 'connect', function (config) {
    assert.equal(config.readyTimeout, 0, 'ssh2 must not run its own timer during TCP')
    clients.push(this)
    return this
  })
  const destroyed = t.mock.method(ssh2.Client.prototype, 'destroy', function () { return this })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  return { manager, clients, destroyed }
}

test('a slow TCP connection still gets the full 60s for SSH on the same socket', async t => {
  const { manager, clients, destroyed } = await timedConnections(t)
  const result = manager.testConnection({ target: hostInput })
  t.mock.timers.tick(4_900)
  clients[0].emit('connect')
  t.mock.timers.tick(25_000)
  clients[0].emit('handshake')
  t.mock.timers.tick(34_900)
  clients[0].emit('ready')
  const connected = await result
  assert.ok(connected.ok, connected.summary)
  assert.equal(connected.totalMs, 64_800)
  t.mock.timers.tick(60_000)
  assert.equal(destroyed.mock.callCount(), 0)
  assert.equal(clients.length, 1)
})

test('SSH handshake and authentication share a single 60s timer without reconnects', async t => {
  const { manager, clients, destroyed } = await timedConnections(t)
  const result = manager.testConnection({ target: hostInput })
  clients[0].emit('connect')
  t.mock.timers.tick(40_000)
  clients[0].emit('handshake')
  t.mock.timers.tick(20_000)
  const failure = (await result).failure
  assert.equal(failure.code, 'timeout')
  assert.match(failure.reason, /SSH 握手或身份认证超时/)
  assert.equal(failure.retryable, false)
  assert.equal(clients.length, 1)
  assert.equal(destroyed.mock.callCount(), 1)
})

test('only TCP stalls retry and an explicit deadline bounds the following SSH wait', async t => {
  const { manager, clients, destroyed } = await timedConnections(t)
  const result = manager.testConnection({ target: hostInput, timeoutMs: 10_000 })
  t.mock.timers.tick(5_000)
  await nextTurn()
  assert.equal(clients.length, 2)
  t.mock.timers.tick(1_000)
  clients[1].emit('connect')
  t.mock.timers.tick(4_000)
  const failure = await result
  assert.equal(failure.totalMs, 10_000)
  assert.match(failure.summary, /SSH 握手或身份认证超时/)
  assert.equal(destroyed.mock.callCount(), 2)
})

test('a forwarded socket gets its own SSH timer after jump authentication and TCP forwarding', async t => {
  const { manager, clients } = await timedConnections(t)
  const { PassThrough } = await import('node:stream')
  const result = manager.testConnection({ hops: [hopInput], target: hostInput })
  clients[0].emit('connect')
  t.mock.timers.tick(45_000)
  clients[0].forwardOut = (_host, _port, _dest, _destPort, done) => done(null, new PassThrough())
  clients[0].emit('ready')
  await nextTurn()
  assert.equal(clients.length, 2)
  t.mock.timers.tick(45_000)
  clients[1].emit('ready')
  const connected = await result
  assert.ok(connected.ok, connected.summary)
  assert.deepEqual(connected.steps.map(step => step.latencyMs), [45_000, 45_000])
})

test('a manual connection shares the Agent handshake without inheriting a shorter timeout', async t => {
  const { manager, clients, destroyed } = await timedConnections(t)
  const host = { ...hostInput, id: 'test', password: 'local-only' }
  const agent = manager.acquirePooledChain(host, {}, Infinity)
  const short = manager.acquirePooledChain(host, {}, 1_000)
  await nextTurn()
  assert.equal(clients.length, 2)
  for (const client of clients) client.emit('connect')
  const phases = []
  const manual = manager.acquirePooledChain(host, {
    onConnectProgress: progress => phases.push(progress.phase)
  }, Infinity)
  assert.deepEqual(phases, ['handshake'])
  t.mock.timers.tick(1_000)
  assert.equal((await short).failure.code, 'timeout')
  assert.equal(destroyed.mock.callCount(), 1)
  clients[0].emit('handshake')
  t.mock.timers.tick(32_000)
  clients[0].emit('ready')
  const results = await Promise.all([agent, manual])
  assert.deepEqual(phases, ['handshake', 'authentication', 'shell'])
  for (const result of results) {
    assert.ok(result.ok, result.error)
    assert.equal(result.lease.targetClient, clients[0])
    result.lease.release()
  }
  manager.disposeAll()
})

test('SSH connection reports each real retry attempt once and stays silent for non-retryable failures', async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const host = createHostRecord('host-shell-retry', hostInput)

  const manager = new SshManager()
  const retries = []
  let calls = 0
  manager.connectClient = async () => {
    calls += 1
    if (calls < 3) throw new Error('连接超时')
    return { end() {} }
  }
  const result = await manager.openDedicatedClient(
    host,
    {
      allHosts: [host],
      onConnectRetry: (attempt, totalAttempts) => retries.push([attempt, totalAttempts])
    },
    50_000
  )
  assert.equal(result.ok, true)
  assert.equal(calls, 3)
  assert.deepEqual(retries, [
    [2, 3],
    [3, 3]
  ])
  result.close()

  const authManager = new SshManager()
  const authRetries = []
  authManager.connectClient = async () => {
    throw new Error('All configured authentication methods failed')
  }
  const authResult = await authManager.openDedicatedClient(
    host,
    {
      allHosts: [host],
      onConnectRetry: (attempt, totalAttempts) => authRetries.push([attempt, totalAttempts])
    },
    50_000
  )
  assert.equal(authResult.ok, false)
  assert.match(authResult.error, /认证失败/)
  assert.deepEqual(authRetries, [])
})

test('SSH connection retries only retryable failures within the requested budget', async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const host = createHostRecord('host-retry', hostInput)

  const manager = new SshManager()
  const calls = []
  manager.connectClient = async (_config, timeoutMs) => {
    calls.push(timeoutMs)
    if (calls.length === 1) throw new Error('连接超时')
    return { end() {} }
  }
  const retried = await manager.openDedicatedClient(host, { allHosts: [host] }, 20_000)
  assert.equal(retried.ok, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0], 5_000)
  assert.ok(calls[1] > 9_000 && calls[1] <= 10_000)
  retried.close()

  const authManager = new SshManager()
  const authCalls = []
  authManager.connectClient = async (_config, timeoutMs) => {
    authCalls.push(timeoutMs)
    throw new Error('All configured authentication methods failed')
  }
  const authFailed = await authManager.openDedicatedClient(host, { allHosts: [host] }, 20_000)
  assert.equal(authFailed.ok, false)
  assert.equal(authCalls.length, 1)
  assert.match(authFailed.error, /认证失败/)
})

test('connection test retries transient timeout and reports the successful attempt', async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const manager = new SshManager()
  let calls = 0
  manager.connectClient = async () => {
    calls += 1
    if (calls === 1) throw new Error('连接超时')
    return { end() {} }
  }
  const result = await manager.testConnection({
    target: hopInput,
    hops: [],
    timeoutMs: 20_000
  })
  assert.equal(result.ok, true)
  assert.equal(calls, 2)
  assert.match(result.summary, /第 2 次尝试/)
})

test('structured SSH failures identify the failing stage, hop and reason', async t => {
  const load = await loadModules(t)
  const { createSshFailure, formatSshFailure } = await load('/src/shared/ssh-errors.ts')

  const hopAuth = createSshFailure({
    error: new Error('All configured authentication methods failed'),
    stage: 'hop_connect',
    hopIndex: 0,
    hopCount: 2,
    hopAlias: 'PG-240',
    endpoint: '10.240.0.1:22',
    username: 'root'
  })
  assert.equal(hopAuth.code, 'auth_failed')
  assert.equal(hopAuth.stage, 'hop_connect')
  assert.equal(hopAuth.retryable, false)
  assert.equal(
    formatSshFailure(hopAuth),
    '跳板 1「PG-240」（root@10.240.0.1:22）认证失败'
  )

  const targetTimeout = createSshFailure({
    error: new Error('connect ETIMEDOUT 10.204.0.1:22'),
    stage: 'target_connect',
    hostAlias: 'PG-204',
    endpoint: '10.204.0.1:22',
    username: 'root'
  })
  assert.equal(targetTimeout.code, 'timeout')
  assert.equal(targetTimeout.retryable, true)
  assert.equal(
    formatSshFailure(targetTimeout),
    '目标主机「PG-204」（root@10.204.0.1:22）连接超时'
  )

  const targetForward = createSshFailure({
    error: new Error('connect ECONNREFUSED 10.204.0.1:22'),
    stage: 'target_forward',
    fromAlias: 'PG-240',
    hostAlias: 'PG-204',
    endpoint: '10.204.0.1:22',
    username: 'root'
  })
  assert.equal(targetForward.code, 'connection_refused')
  assert.equal(
    formatSshFailure(targetForward),
    '跳板「PG-240」无法转发到目标主机「PG-204」（root@10.204.0.1:22）：连接被拒绝'
  )
})

test('normal jump-chain connections report whether the hop or target failed', async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const { PassThrough } = await import('node:stream')

  const hop = createHostRecord('hop-240', {
    alias: 'PG-240',
    hostname: '10.240.0.1',
    port: 22,
    username: 'root',
    authMethod: 'password',
    password: 'secret'
  })
  const target = createHostRecord('target-204', {
    alias: 'PG-204',
    hostname: '10.204.0.1',
    port: 22,
    username: 'root',
    authMethod: 'password',
    password: 'secret',
    addresses: [
      {
        id: 'addr-204',
        label: '管理地址',
        hostname: '10.204.0.1',
        port: 22,
        isDefault: true
      }
    ],
    jumpChains: [
      {
        id: 'jump-240',
        name: '经 240',
        addressId: 'addr-204',
        hopHostIds: ['hop-240'],
        isDefault: true
      }
    ]
  })

  const hopAuthManager = new SshManager()
  hopAuthManager.connectClient = async () => {
    throw new Error('All configured authentication methods failed')
  }
  const hopAuth = await hopAuthManager.openDedicatedClient(
    target,
    { allHosts: [hop, target] },
    1_000
  )
  assert.equal(hopAuth.ok, false)
  assert.equal(hopAuth.failure?.code, 'auth_failed')
  assert.equal(hopAuth.failure?.stage, 'hop_connect')
  assert.equal(hopAuth.failure?.hopAlias, 'PG-240')
  assert.match(hopAuth.error, /跳板 1「PG-240」/)
  assert.match(hopAuth.error, /认证失败/)

  const targetAuthManager = new SshManager()
  let targetAuthCalls = 0
  targetAuthManager.connectClient = async () => {
    targetAuthCalls += 1
    if (targetAuthCalls === 1) {
      return {
        end() {},
        forwardOut(_bindHost, _bindPort, _dstHost, _dstPort, callback) {
          callback(null, new PassThrough())
        }
      }
    }
    throw new Error('All configured authentication methods failed')
  }
  const targetAuth = await targetAuthManager.openDedicatedClient(
    target,
    { allHosts: [hop, target] },
    1_000
  )
  assert.equal(targetAuth.ok, false)
  assert.equal(targetAuth.failure?.code, 'auth_failed')
  assert.equal(targetAuth.failure?.stage, 'target_connect')
  assert.equal(targetAuth.failure?.hostAlias, 'PG-204')
  assert.match(targetAuth.error, /目标主机「PG-204」/)
  assert.match(targetAuth.error, /认证失败/)

  const forwardManager = new SshManager()
  forwardManager.connectClient = async () => ({
    end() {},
    forwardOut(_bindHost, _bindPort, _dstHost, _dstPort, callback) {
      callback(new Error('connect ECONNREFUSED 10.204.0.1:22'))
    }
  })
  const forward = await forwardManager.openDedicatedClient(
    target,
    { allHosts: [hop, target] },
    1_000
  )
  assert.equal(forward.ok, false)
  assert.equal(forward.failure?.code, 'connection_refused')
  assert.equal(forward.failure?.stage, 'target_forward')
  assert.equal(forward.failure?.fromAlias, 'PG-240')
  assert.equal(forward.failure?.hostAlias, 'PG-204')
  assert.match(forward.error, /跳板「PG-240」无法转发到目标主机「PG-204」/)
  assert.match(forward.error, /连接被拒绝/)
})

test('execTimeoutMs terminates a running command and marks it as timed out', async t => {
  const load = await loadModules(t)
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const manager = new LocalShellManager()
  const startedAt = Date.now()
  const result = await manager.execUnified('sleep 2', {
    shell: 'sh',
    cwd: process.cwd(),
    yieldMs: 5_000,
    execTimeoutMs: 200
  })
  assert.equal(result.ok, false)
  assert.equal(result.state, 'failed')
  assert.equal(result.errorKind, 'timeout')
  assert.match(result.error, /命令执行超时/)
  assert.ok(Date.now() - startedAt < 1_500)
})
