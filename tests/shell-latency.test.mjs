import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import ssh2 from 'ssh2'
import { loadModules } from './load-modules.mjs'

const hostKey = ssh2.utils.generateKeyPairSync('ed25519').private

async function startShellServer(t, password) {
  const shellStreams = []
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === password) {
        ctx.accept()
        return
      }
      ctx.reject(['password'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (acceptPty) => acceptPty())
        session.on('shell', (acceptShell) => {
          shellStreams.push(acceptShell())
        })
        session.on('exec', (acceptExec) => {
          const stream = acceptExec()
          setTimeout(() => {
            if (stream.writable) {
              stream.exit(0)
              stream.end()
            }
          }, 5)
        })
      })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    for (const stream of shellStreams) stream.destroy()
    server.close()
  })
  return { port: server.address().port }
}

test('remote shell latency probe uses the live session and rejects after disconnect', {
  timeout: 10000
}, async (t) => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const password = randomUUID()
  const server = await startShellServer(t, password)
  const manager = new SshManager()
  t.after(() => manager.disposeAll())
  const host = {
    id: 'host-live-shell',
    alias: 'Live Shell',
    hostname: '127.0.0.1',
    port: server.port,
    username: 'root',
    folderId: null,
    authMethod: 'password',
    addresses: [
      {
        id: 'addr-live',
        hostname: '127.0.0.1',
        port: server.port,
        isDefault: true
      }
    ],
    accounts: [
      {
        id: 'acc-live',
        username: 'root',
        authMethod: 'password',
        password,
        isDefault: true
      }
    ],
    isPinned: false,
    activeSubAgentCount: 0,
    lastUsedAt: 0,
    createdAt: 0,
    updatedAt: 0
  }

  const session = await manager.startShellSession(host, { cols: 80, rows: 24 })
  assert.equal(typeof session.measureLatency, 'function')
  const latencyMs = await session.measureLatency()
  assert.equal(Number.isInteger(latencyMs), true)
  assert.ok(latencyMs >= 0)

  session.close()
  assert.equal(session.isClosed(), true)
  await assert.rejects(session.measureLatency(), /已断开/)
})
