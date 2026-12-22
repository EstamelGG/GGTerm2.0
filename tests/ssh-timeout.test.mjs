import assert from 'node:assert/strict'
import test from 'node:test'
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

test('SSH connection retry schedule uses 5s, 15s, and 30s within a total budget', async t => {
  const load = await loadModules(t)
  const { buildSshConnectAttemptTimeouts, isRetryableSshConnectError } = await load(
    '/src/main/ssh/ssh-manager.ts'
  )
  assert.deepEqual(buildSshConnectAttemptTimeouts(), [5_000, 15_000, 30_000])
  assert.deepEqual(buildSshConnectAttemptTimeouts(10_000), [5_000, 5_000])
  assert.deepEqual(buildSshConnectAttemptTimeouts(60_000), [5_000, 15_000, 40_000])
  assert.deepEqual(buildSshConnectAttemptTimeouts(1_000), [1_000])

  assert.equal(isRetryableSshConnectError('连接超时'), true)
  assert.equal(isRetryableSshConnectError('connect ETIMEDOUT 10.0.0.1:22'), true)
  assert.equal(isRetryableSshConnectError('read ECONNRESET'), true)
  assert.equal(isRetryableSshConnectError('认证失败'), false)
  assert.equal(isRetryableSshConnectError('连接被拒绝'), false)
  assert.equal(isRetryableSshConnectError('域名解析失败'), false)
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
  assert.ok(calls[1] > 14_000 && calls[1] <= 15_000)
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
