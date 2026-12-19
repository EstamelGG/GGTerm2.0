import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const settings = {
  discoveredModels: ['a', 'b', 'c'].map(modelId => ({
    id: 'remote:' + modelId, label: modelId.toUpperCase(), modelId,
    reasoningEfforts: modelId === 'c' ? [] : ['low', 'high'],
    contextWindow: 128000, baseURL: 'http://localhost', providerName: 'test'
  })),
  selectedModelId: 'remote:a',
  reasoningEffort: 'high'
}
const blank = { title: 'test', localDirs: [], localFiles: [], hostIds: [] }

for (const storage of ['SQLite', 'web']) {
  test(storage + ' records only effective model and effort changes at each turn boundary', async t => {
    const load = await loadModules(t)
    const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
    const { GGTermDatabase } = await load('/src/main/db/database.ts')
    const { createThreadRecord } = await load('/src/shared/records.ts')
    const db = new GGTermDatabase(':memory:')
    t.after(() => db.close())
    const api = storage === 'web' ? getBridge() : {
      updateSettings: patch => db.saveSettings(patch),
      createThread: input => db.insertThread(createThreadRecord('thread', input, db.getSettings())),
      updateThread: (id, patch) => db.updateThread(id, patch),
      forkThread: id => db.forkThread(id),
      sendMessage: ({ threadId, content }) => {
        for (const role of ['user', 'assistant']) {
          db.upsertMessage({ id: content + role, threadId, role, parts: [], createdAt: Date.now() })
        }
      }
    }
    await api.updateSettings(settings)
    const { id } = await api.createThread(blank)
    const change = async patch => (await api.updateThread(id, patch)).modelChanges
    const initial = await change({ reasoningEffort: 'low' })
    assert.equal(initial[0].after, 0)
    assert.deepEqual(await change({ reasoningEffort: 'high' }), [])
    await api.sendMessage({ threadId: id, content: 'one' })
    await change({ modelId: 'remote:b' })
    const combined = await change({ reasoningEffort: 'low' })
    assert.equal(combined.length, 1)
    assert.equal(combined[0].after, 2)
    assert.deepEqual(combined[0].from, { id: 'remote:a', label: 'A', effort: 'high' })
    assert.deepEqual(combined[0].to, { id: 'remote:b', label: 'B', effort: 'low' })
    assert.deepEqual(await change({ title: 'renamed' }), combined)
    await api.sendMessage({ threadId: id, content: 'two' })
    const next = await change({ modelId: 'remote:c' })
    assert.equal(next[1].after, 4)
    assert.equal(next[1].to.effort, 'default')
    assert.deepEqual((await api.forkThread(id)).thread.modelChanges, next)
    assert.deepEqual(await change({ modelId: 'remote:b', reasoningEffort: 'low' }), combined)
  })
}

test('editing the last turn combines changes at the new boundary without altering the fork', async t => {
  const load = await loadModules(t)
  const { modelChangesForEdit, recordModelChange } = await load('/src/shared/model-selection.ts')
  const b = { modelId: 'remote:b', reasoningEffort: 'high' }
  const thread = { ...b, modelChanges: recordModelChange({}, b, settings, 2) }
  thread.modelChanges = recordModelChange(thread, { ...b, reasoningEffort: 'low' }, settings, 4)
  const changes = modelChangesForEdit(thread, 2)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].after, 2)
  assert.equal(changes[0].from.label, 'A')
  assert.equal(changes[0].to.effort, 'low')
  assert.equal(thread.modelChanges.length, 2)
})
