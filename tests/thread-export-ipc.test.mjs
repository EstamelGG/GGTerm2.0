import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, basename } from 'node:path'
import test from 'node:test'
import { ipcFixture } from './ipc-fixture.mjs'

async function setup(t) {
  const { dir, invoke, db, load } = await ipcFixture(t)
  const { dialog, handlers } = await load('electron')
  const { IPC_CHANNELS } = await load('/src/shared/ipc.ts')
  const thread = invoke('THREAD_CREATE', {
    title: 'secret-host', projectId: null, localFiles: [], localDirs: [], hostIds: []
  })
  const id = thread.id
  db.upsertMessage({
    id: 'reply', threadId: id, role: 'assistant', createdAt: 1,
    parts: [{ id: '1', type: 'text', text: 'answer' }, { id: '2', type: 'reasoning', text: 'private' }]
  })
  const filePath = join(dir, 'result.json')
  const sender = new EventEmitter()
  const run = (action, owner, ...args) => handlers.get(IPC_CHANNELS[action])({ sender: owner }, id, ...args)
  const start = (...args) => run('THREAD_EXPORT', sender, ...args)
  const cancel = (owner = sender) => run('THREAD_EXPORT_CANCEL', owner)
  return { start, cancel, sender, dialog, filePath, invoke, id, dir }
}

test('IPC defaults to sharing without private title and requires explicit diagnostic selection', async t => {
  const { start, sender, dialog, filePath } = await setup(t)
  dialog.showSaveDialog = t.mock.fn(async () => ({ canceled: false, filePath }))
  assert.equal((await start('unknown')).ok, false)
  assert.equal(dialog.showSaveDialog.mock.callCount(), 0)
  assert.equal((await start()).ok, true)
  assert.doesNotMatch(basename(dialog.showSaveDialog.mock.calls[0].arguments[0].defaultPath), /secret-host/)
  assert.doesNotMatch(readFileSync(filePath, 'utf8'), /private|secret-host/)
  assert.equal((await start('diagnostic')).ok, true)
  const saved = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(saved.thread.title, 'secret-host')
  assert.equal(saved.messages[0].parts[1].text, 'private')
  assert.equal(sender.listenerCount('destroyed'), 0)
})

test('IPC cancellation belongs to the initiating window and a pending picker cannot revive a deleted thread', async t => {
  const { start, cancel, sender, dialog, filePath, invoke, id } = await setup(t)
  let picker = Promise.withResolvers()
  dialog.showSaveDialog = () => picker.promise
  const pending = start()
  assert.equal((await start()).ok, false)
  assert.equal(cancel(new EventEmitter()), false)
  assert.equal(cancel(), true)
  picker.resolve({ filePath })
  assert.deepEqual(await pending, { ok: false, canceled: true })
  assert.equal(cancel(), false)
  picker = Promise.withResolvers()
  const second = start('diagnostic')
  sender.emit('destroyed')
  picker.resolve({ filePath })
  assert.equal((await second).canceled, true)
  picker = Promise.withResolvers()
  const last = start()
  assert.equal((await invoke('THREAD_DELETE', id)).deleted, true)
  picker.resolve({ filePath })
  assert.equal((await last).ok, false)
  assert.equal(existsSync(filePath), false)
})

test('closing the owner or deleting the thread during final file sync prevents publication', async t => {
  const { start, sender, dialog, filePath, invoke, id, dir } = await setup(t)
  dialog.showSaveDialog = async () => ({ filePath })
  const original = await open(filePath, 'wx')
  await original.writeFile('existing')
  await original.close()
  const proto = Object.getPrototypeOf(original)
  const sync = proto.sync
  let onSync
  t.mock.method(proto, 'sync', async function () {
    const syncing = sync.call(this)
    onSync()
    await syncing
  })
  let deletion
  for (onSync of [() => sender.emit('destroyed'), () => { deletion = invoke('THREAD_DELETE', id) }]) {
    const result = await start('diagnostic')
    if (deletion) assert.ok((await deletion).deleted)
    assert.deepEqual(result, { ok: false, canceled: true })
    assert.equal(readFileSync(filePath, 'utf8'), 'existing')
    assert.deepEqual(readdirSync(dir).filter(file => file.endsWith('.part')), [])
    assert.equal(sender.listenerCount('destroyed'), 0)
  }
})
