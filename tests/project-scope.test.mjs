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

test('project prompt persists, migrates legacy DBs, and follows thread project moves', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { DatabaseSync } = await import('node:sqlite')
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const {
    composeSystemPromptWithProject,
    resolveThreadProjectPrompt
  } = await load('/src/main/agent/llm-helpers.ts')

  const dir = mkdtempSync(join(tmpdir(), 'ggterm-project-prompt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacyDbPath = join(dir, 'legacy.sqlite')
  const raw = new DatabaseSync(legacyDbPath)
  raw.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      local_dirs_json TEXT NOT NULL DEFAULT '[]',
      local_files_json TEXT NOT NULL DEFAULT '[]',
      host_ids_json TEXT NOT NULL DEFAULT '[]',
      host_account_scope_json TEXT NOT NULL DEFAULT '{}',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO projects (id, name, created_at, updated_at) VALUES ('legacy-p', 'Legacy', 1, 1);
  `)
  raw.close()

  const db = new GGTermDatabase(legacyDbPath)
  t.after(() => db.close())

  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const projA = db.insertProject(
    createProjectRecord('proj-a', { name: 'Prod Cluster', prompt: '## 生产规范\n- 严禁直接重启', ...blank })
  )
  const projB = db.insertProject(
    createProjectRecord('proj-b', { name: 'Staging', prompt: '测试环境允许重建容器', ...blank })
  )
  assert.equal(db.listProjects().find(p => p.id === 'legacy-p')?.prompt, undefined)
  assert.equal(db.listProjects().find(p => p.id === projA.id)?.prompt, '## 生产规范\n- 严禁直接重启')

  const thread = db.insertThread(
    createThreadRecord('t-1', { title: '排查', projectId: projA.id, ...blank }, db.getSettings())
  )
  const basePrompt = 'BASE_SYSTEM_PROMPT'

  const promptInA = composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id))
  assert.match(promptInA, /Prod Cluster/)
  assert.match(promptInA, /严禁直接重启/)

  // Move to project B: project B prompt takes effect, project A prompt is completely gone.
  db.moveThreadsToProject([thread.id], projB.id)
  const promptInB = composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id))
  assert.match(promptInB, /Staging/)
  assert.match(promptInB, /测试环境允许重建容器/)
  assert.doesNotMatch(promptInB, /严禁直接重启/)

  // Move out of project: exact byte-identical base prompt with zero project instructions.
  db.moveThreadsToProject([thread.id], null)
  const promptOutside = composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id))
  assert.equal(promptOutside, basePrompt)

  // Clearing project prompt removes it from DB and runtime.
  db.moveThreadsToProject([thread.id], projA.id)
  db.updateProject(projA.id, { prompt: '   ' })
  assert.equal(db.listProjects().find(p => p.id === projA.id)?.prompt, undefined)
  assert.equal(composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id)), basePrompt)
})

test('explicit project resource updates persist to all project threads only', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const project = db.insertProject(
    createProjectRecord('proj-a', { name: 'Office', ...blank, hostIds: ['host-a'] })
  )
  const otherProject = db.insertProject(
    createProjectRecord('proj-b', { name: 'Other', ...blank })
  )
  const inProject = db.insertThread(
    createThreadRecord('thread-a', { title: 'A', projectId: project.id, ...blank, hostIds: ['host-a'] }, db.getSettings())
  )
  const inProjectTwo = db.insertThread(
    createThreadRecord('thread-b', { title: 'B', projectId: project.id, ...blank, hostIds: ['host-a'] }, db.getSettings())
  )
  const outside = db.insertThread(
    createThreadRecord('thread-c', { title: 'C', projectId: otherProject.id, ...blank }, db.getSettings())
  )

  db.updateProject(project.id, {
    localDirs: ['/project'],
    localFiles: ['/project/file.txt'],
    hostIds: ['host-a', 'host-b'],
    hostAccountScope: { 'host-b': ['ops'] }
  })

  const threads = new Map(db.listThreads().map((thread) => [thread.id, thread]))
  for (const id of [inProject.id, inProjectTwo.id]) {
    const thread = threads.get(id)
    assert.deepEqual(thread.localDirs, ['/project'])
    assert.deepEqual(thread.localFiles, ['/project/file.txt'])
    assert.deepEqual(thread.hostIds, ['host-a', 'host-b'])
    assert.deepEqual(thread.hostAccountScope, { 'host-b': ['ops'] })
  }
  assert.deepEqual(threads.get(outside.id).hostIds, [])
  assert.deepEqual(threads.get(outside.id).localDirs, [])
})

test('existing project threads reconcile project resources on database open', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-project-scope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'workspace.sqlite')
  const first = new GGTermDatabase(dbPath)
  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const project = first.insertProject(
    createProjectRecord('proj-a', { name: 'Office', ...blank, hostIds: ['host-a'] })
  )
  const thread = first.insertThread(
    createThreadRecord('thread-a', { title: 'A', projectId: project.id, ...blank, hostIds: ['host-b'] }, first.getSettings())
  )
  assert.deepEqual(first.listThreads().find((item) => item.id === thread.id).hostIds, ['host-b'])
  first.close()

  const reopened = new GGTermDatabase(dbPath)
  t.after(() => reopened.close())
  const reconciled = reopened.listThreads().find((item) => item.id === thread.id)
  assert.deepEqual(reconciled.hostIds, ['host-a', 'host-b'])
})
