import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'
import {
  buildFolderPath,
  getAncestorFolderIds,
  getDescendantFolderIds
} from '../src/shared/host-utils.ts'

test('folder paths and descendants handle missing parents, unordered rows and cycles', () => {
  const folders = [
    { id: 'b', parentId: 'a', name: 'B' },
    { id: 'a', parentId: null, name: 'A' },
    { id: 'c', parentId: 'b', name: 'C' }
  ]
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  assert.equal(buildFolderPath(byId, 'c'), 'A / B / C')
  assert.equal(buildFolderPath(folders, 'missing', ''), '')
  assert.deepEqual(getAncestorFolderIds(folders, 'c'), ['a', 'b', 'c'])
  byId.get('a').parentId = 'c'
  assert.deepEqual(getDescendantFolderIds(folders, 'a'), new Set(['a', 'b', 'c']))
  assert.equal(buildFolderPath(folders, 'c'), 'A / B / C')
})

for (const storage of ['SQLite', 'web']) {
  test(`${storage} moves only exclusive resources and applies edits at the destination`, async t => {
    const load = await loadModules(t)
    const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
    const { GGTermDatabase } = await load('/src/main/db/database.ts')
    const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
    const db = new GGTermDatabase(':memory:')
    t.after(() => db.close())
    const api = storage === 'web' ? getBridge() : {
      createProject: input => db.insertProject(createProjectRecord(input.name, input)),
      createThread: input => db.insertThread(createThreadRecord(input.title, input, db.getSettings())),
      updateThread: (id, patch) => db.updateThread(id, patch),
      moveThreadsToProject: input => db.moveThreadsToProject(input.threadIds, input.projectId),
      bootstrap: () => ({ projects: db.listProjects() })
    }
    const blank = { localDirs: [], localFiles: [], hostIds: [] }
    const source = await api.createProject({ name: 'source', ...blank })
    const target = await api.createProject({ name: 'target', ...blank })
    const project = async id => (await api.bootstrap()).projects.find(item => item.id === id)
    const shared = { projectId: source.id, localDirs: ['/shared'], hostIds: ['h'] }
    const first = await api.createThread({
      ...shared, title: 'first', localFiles: ['/old'], hostAccountScope: { h: ['a', 'b'] }
    })
    const second = await api.createThread({
      ...shared, title: 'second', localFiles: [], hostAccountScope: { h: ['b'] }
    })
    assert.equal(await api.updateThread(first.id, { projectId: 'missing' }), null)
    await api.updateThread(first.id, {
      projectId: target.id, localFiles: ['/new'], hostAccountScope: { h: ['c'] }
    })
    const old = await project(source.id)
    assert.deepEqual(old.localDirs, ['/shared'])
    assert.deepEqual(old.localFiles, [])
    assert.deepEqual(old.hostAccountScope, { h: ['b'] })
    const next = await project(target.id)
    assert.deepEqual(next.localFiles, ['/new'])
    assert.deepEqual(next.hostAccountScope, { h: ['c'] })

    const moved = await api.moveThreadsToProject({
      threadIds: [second.id, second.id, first.id], projectId: target.id
    })
    assert.equal(moved.threads.length, 2)
    assert.deepEqual((await project(source.id)).hostIds, [])
    assert.deepEqual((await project(target.id)).hostAccountScope, { h: ['c', 'b'] })
    const again = await api.moveThreadsToProject({ threadIds: [second.id], projectId: target.id })
    assert.deepEqual(again.projects, [])
  })
}
