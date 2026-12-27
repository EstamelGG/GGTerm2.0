import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import net from 'node:net'
import test from 'node:test'
import ssh2 from 'ssh2'
import { loadModules } from './load-modules.mjs'

const hostKey = ssh2.utils.generateKeyPairSync('ed25519').private
const supportedMethods = ['publickey', 'keyboard-interactive']

async function startInteractiveServer(t, { password, prompt, echo = false }) {
  const responses = []
  const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
    client.on('authentication', ctx => {
      if (ctx.method !== 'keyboard-interactive') {
        ctx.reject(supportedMethods)
        return
      }
      ctx.prompt([{ prompt, echo }], answers => {
        responses.push(answers)
        if (answers.length === 1 && answers[0] === password) {
          ctx.accept()
          return
        }
        ctx.reject(supportedMethods)
      })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { port: server.address().port, responses }
}

async function startJumpServer(t, { password, targetPort }) {
  const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.password === password) {
        ctx.accept()
        return
      }
      ctx.reject(['password'])
    })
    client.on('tcpip', (accept, reject, info) => {
      if (info.destIP !== '127.0.0.1' || info.destPort !== targetPort) {
        reject()
        return
      }
      const socket = net.connect(info.destPort, info.destIP)
      socket.once('connect', () => {
        const stream = accept()
        stream.pipe(socket)
        socket.pipe(stream)
        stream.once('close', () => socket.destroy())
        socket.once('close', () => stream.destroy())
      })
      socket.once('error', () => reject())
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { port: server.address().port }
}

test('SSH password auth works through a jump host against keyboard-interactive ESXi', {
  timeout: 10000
}, async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const jumpPassword = randomUUID()
  const targetPassword = randomUUID()
  const target = await startInteractiveServer(t, {
    password: targetPassword,
    prompt: 'Password: '
  })
  const jump = await startJumpServer(t, {
    password: jumpPassword,
    targetPort: target.port
  })
  const manager = new SshManager()
  t.after(() => manager.disposeAll())

  const result = await manager.testConnection({
    hops: [
      {
        hostId: 'jump-240',
        alias: '240',
        hostname: '127.0.0.1',
        port: jump.port,
        username: 'root',
        authMethod: 'password',
        password: jumpPassword
      }
    ],
    target: {
      hostId: 'esxi-103',
      alias: 'ESXi 103',
      hostname: '127.0.0.1',
      port: target.port,
      username: 'root',
      authMethod: 'password',
      password: targetPassword
    },
    timeoutMs: 5000
  })

  assert.equal(result.ok, true, result.summary)
  assert.deepEqual(target.responses, [[targetPassword]])
})

test('SSH keyboard-interactive fallback does not answer non-password prompts', {
  timeout: 10000
}, async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const password = randomUUID()
  const target = await startInteractiveServer(t, {
    password,
    prompt: 'Verification code: '
  })
  const manager = new SshManager()
  t.after(() => manager.disposeAll())

  const result = await manager.testConnection({
    hops: [],
    target: {
      hostId: 'otp-host',
      alias: 'OTP Host',
      hostname: '127.0.0.1',
      port: target.port,
      username: 'root',
      authMethod: 'password',
      password
    },
    timeoutMs: 5000
  })

  assert.equal(result.ok, false)
  assert.match(result.summary, /认证失败/)
  assert.deepEqual(target.responses, [[]])
})

test('the jump credential override is scoped to that hop in both the connection and its pool key', {
  timeout: 10000
}, async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')
  const jumpPassword = randomUUID()
  const targetPassword = randomUUID()
  const target = await startInteractiveServer(t, { password: targetPassword, prompt: 'Password: ' })
  const jump = await startJumpServer(t, { password: jumpPassword, targetPort: target.port })
  const gateway = createHostRecord('gateway', {
    alias: 'jump', hostname: '127.0.0.1', port: jump.port, username: 'saved',
    authMethod: 'password',
    accounts: [{ id: 'saved', username: 'saved', authMethod: 'password', password: randomUUID(), isDefault: true }]
  })
  const destination = createHostRecord('destination', {
    alias: 'target', hostname: '127.0.0.1', port: target.port, username: 'target',
    authMethod: 'password', defaultConnectionMode: 'jump',
    accounts: [{ id: 'target', username: 'target', authMethod: 'password', password: targetPassword, isDefault: true }],
    addresses: [{ id: 'main', hostname: '127.0.0.1', port: target.port, isDefault: true }],
    jumpChains: [{ id: 'chain', name: 'jump', addressId: 'main', hopHostIds: [gateway.id], isDefault: true }]
  })
  const manager = new SshManager()
  t.after(() => manager.disposeAll())
  const options = { allHosts: [gateway, destination] }
  const initial = JSON.stringify(options)
  const secretOverride = { hostId: gateway.id, username: '  operator  ', password: jumpPassword }
  const key = manager.buildPoolKey(destination, { ...options, secretOverride })
  assert.ok(key.includes(':operator:password:'))
  assert.ok(!key.includes(jumpPassword) && !key.includes(targetPassword))
  const original = manager.buildPoolKey(destination, options)
  assert.notEqual(key, original)
  assert.equal(manager.buildPoolKey(destination, {
    ...options, secretOverride: { ...secretOverride, hostId: 'other' }
  }), original)
  const result = await manager.openDedicatedClient(destination, { ...options, secretOverride }, 5000)
  assert.equal(result.ok, true, result.error)
  result.close()
  assert.deepEqual(target.responses, [[targetPassword]])
  assert.ok(JSON.stringify(options) === initial)
})
