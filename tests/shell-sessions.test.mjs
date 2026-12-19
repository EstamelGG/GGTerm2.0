import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('local pipe yields, accepts input, drains both streams and archives once', {
  skip: process.platform === 'win32'
}, async t => {
  const load = await loadModules(t)
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const manager = new LocalShellManager()
  t.after(() => manager.disposeAll())
  const events = []
  manager.setExecSessionObserver((view, threadId) => events.push([view.running, threadId]))
  const options = { shell: 'sh', tty: false, ownerThreadId: 't' }
  const quick = await manager.execUnified('printf quick', options)
  assert.equal(quick.output, 'quick')
  assert.equal(quick.sessionId, undefined)
  assert.deepEqual(events, [])

  const result = await manager.execUnified('read line; printf "%s" "$line"; printf err >&2', {
    ...options, yieldMs: 200
  })
  assert.equal(result.running, true)
  assert.equal(manager.listExecSessions('t').length, 1)
  assert.deepEqual(manager.listExecSessions('other'), [])
  const id = result.sessionId
  const done = await manager.writeExecStdin(id, 'answer\n')
  assert.equal(done.exitCode, 0)
  assert.equal(done.output, 'answer')
  assert.equal(done.stderr, 'err')
  assert.equal(manager.getExecSession(id), null)
  assert.deepEqual(events, [[true, 't'], [false, 't']])
  const view = manager.getExecSessionView(id)
  assert.match(view.transcript, /answer/)
  assert.match(view.transcript, /err/)
  assert.equal(manager.getExecSessionView(id, view.offset).transcript, '')
})

test('SSH cancellation releases once, wakes pending reads and preserves the PTY transcript', async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const manager = new SshManager()
  t.after(() => manager.disposeAll())
  const channel = new PassThrough()
  channel.stderr = new PassThrough()
  const writes = []
  channel.write = text => { writes.push(text); return true }
  channel.close = () => channel.emit('close', null)
  let released = 0
  manager.acquirePooledChain = async () => ({
    ok: true,
    lease: {
      targetClient: { exec: (_cmd, _options, done) => done(null, channel) },
      release: () => { released++ }
    }
  })
  const controller = new AbortController()
  const host = { id: 'h', alias: 'test' }
  const { sessionId } = await manager.execUnified(host, 'example', {
    tty: true, yieldMs: 200, abortSignal: controller.signal
  })
  channel.emit('data', 'hello')
  channel.stderr.emit('data', ' world')
  assert.equal(manager.getExecSessionTail(sessionId), 'hello world')
  const waiting = manager.writeExecStdin(sessionId, 'x')
  controller.abort()
  const done = await waiting
  assert.equal(done.hostId, 'h')
  assert.equal(done.running, false)
  assert.equal(done.output, 'hello world')
  assert.deepEqual(writes, ['x', '\x03'])
  assert.equal(released, 1)
  assert.equal(manager.getExecSessionView(sessionId, 5).transcript, ' world')
  assert.equal(manager.closeExecSession(sessionId), false)
})
