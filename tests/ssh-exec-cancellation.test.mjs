import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import { PassThrough } from 'node:stream'
import test, { after } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { SshManager } = await loader.load('/src/main/ssh/ssh-manager.ts')
const { createHostRecord } = await loader.load('/src/shared/records.ts')
const host = createHostRecord('host', {
  alias: 'fixture', hostname: 'localhost', port: 22, username: 'fixture', authMethod: 'password'
})

function channel(t) {
  const stream = new PassThrough()
  stream.stderr = new PassThrough()
  stream.signal = t.mock.fn()
  stream.close = t.mock.fn()
  return stream
}

function fixture(t) {
  const manager = new SshManager()
  t.after(() => manager.disposeAll())
  const client = new EventEmitter()
  const cleanup = t.mock.fn()
  const opened = Promise.withResolvers()
  manager.openChain = t.mock.fn(() => opened.promise)
  const leases = []
  const createLease = manager.createLease.bind(manager)
  manager.createLease = entry => {
    const lease = createLease(entry)
    lease.release = t.mock.fn(lease.release)
    lease.invalidate = t.mock.fn(lease.invalidate)
    leases.push(lease)
    return lease
  }
  const connect = () => opened.resolve({ ok: true, chain: { targetClient: client, cleanup } })
  return { manager, client, cleanup, connect, leases }
}

function checkReleased(leases, count) {
  assert.equal(leases.length, count)
  for (const lease of leases) {
    assert.equal(lease.release.mock.callCount(), 1)
    assert.equal(lease.invalidate.mock.callCount(), 0)
  }
}

test('pre-cancelled SSH command never starts opening a connection', async t => {
  const { manager } = fixture(t)
  const result = await manager.execUnified(host, 'cancelled', { abortSignal: AbortSignal.abort() })
  assert.equal(result.state, 'terminated')
  assert.equal(result.errorKind, 'aborted')
  assert.equal(manager.openChain.mock.callCount(), 0)
})

test('aborting one waiter never dispatches its command or disconnects a shared SSH client', async t => {
  const { manager, client, connect, cleanup, leases } = fixture(t)
  const controller = new AbortController()
  const commands = []
  client.exec = (command, _, callback) => {
    commands.push(command)
    const stream = channel(t)
    callback(null, stream)
    setImmediate(() => stream.emit('close', 0))
  }
  const cancelled = manager.execUnified(host, 'cancelled', { abortSignal: controller.signal })
  const other = manager.execUnified(host, 'other')
  controller.abort()
  connect()
  const [first, second] = await Promise.all([cancelled, other])
  assert.deepEqual(commands, ['other'])
  assert.equal(first.state, 'terminated')
  assert.equal(first.errorKind, 'aborted')
  assert.equal(second.succeeded, true)
  assert.equal(manager.openChain.mock.callCount(), 1)
  assert.equal(cleanup.mock.callCount(), 0)
  checkReleased(leases, 2)
})

test('abort after SSH dispatch returns an unknown outcome and closes a late channel', async t => {
  const { manager, client, connect, leases } = fixture(t)
  const controller = new AbortController()
  const stream = channel(t)
  const dispatched = Promise.withResolvers()
  client.exec = (_, __, callback) => dispatched.resolve(callback)
  connect()
  const pending = manager.execUnified(host, 'in flight', { abortSignal: controller.signal })
  const callback = await dispatched.promise
  controller.abort()
  const result = await Promise.race([pending, nextTurn()])
  callback(null, stream)
  await nextTurn()
  assert.equal(result?.state, 'unknown')
  assert.equal(result.succeeded, null)
  assert.equal(result.errorKind, 'aborted')
  assert.equal(stream.signal.mock.calls[0].arguments[0], 'KILL')
  assert.equal(stream.close.mock.callCount(), 1)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  checkReleased(leases, 1)
})

test('SSH stream abort only requests termination and preserves completed results', async t => {
  const { manager, client, connect, leases } = fixture(t)
  connect()
  for (const abortBeforeClose of [true, false]) {
    const controller = new AbortController()
    const stream = channel(t)
    client.exec = (_, __, callback) => callback(null, stream)
    const pending = manager.execUnified(host, 'test', { abortSignal: controller.signal })
    await nextTurn()
    if (abortBeforeClose) controller.abort()
    stream.emit('close', 0)
    const result = await pending
    controller.abort()
    assert.equal(result.state, abortBeforeClose ? 'unknown' : 'exited')
    assert.equal(result.succeeded, abortBeforeClose ? null : true)
    assert.equal(result.errorKind, abortBeforeClose ? 'aborted' : undefined)
    assert.equal(stream.close.mock.callCount(), abortBeforeClose ? 1 : 0)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  }
  checkReleased(leases, 2)
})

test('aborting a stalled SSH connection returns before the late lease arrives', async t => {
  const { manager, client, leases, connect } = fixture(t)
  const controller = new AbortController()
  client.exec = t.mock.fn()
  const pending = manager.execUnified(host, 'cancelled', { abortSignal: controller.signal })
  controller.abort()
  const result = await Promise.race([pending, nextTurn()])
  connect()
  await nextTurn()
  assert.equal(result?.state, 'terminated')
  assert.equal(result.errorKind, 'aborted')
  assert.equal(client.exec.mock.callCount(), 0)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  checkReleased(leases, 1)
})
