import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

async function fixture(t) {
  const load = await loadModules(t)
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const projects = [{ id: 'p', name: 'Workspace' }, { id: 'old', isArchived: true }]
  const threads = [
    { id: 'current', title: 'Active', projectId: 'p' }, { id: 'next', projectId: 'p' },
    { id: 'hidden', projectId: 'p', isArchived: true }, { id: 'another', projectId: 'old' }
  ]
  const db = {
    getProject: t.mock.fn(id => projects.find(p => p.id === id) ?? null),
    getThread: t.mock.fn(id => threads.find(row => row.id === id) ?? null),
    listProjects: t.mock.fn(() => projects),
    listThreads: t.mock.fn(() => threads),
    getSettings: () => ({ scheduledTasks: [{ id: 'task' }] })
  }
  const tools = createAgentTools({ deps: { db, threadId: 'current' }, runGated: action => action.execute() })
  const run = (name, input) => tools[name].execute({ reason: 'test', ...input }, { toolCallId: name })
  return { run, db }
}

test('project, thread and schedule mutations use keyed lookups and retain missing-record errors', async t => {
  const { run, db } = await fixture(t)
  for (const name of [
    'update_project', 'delete_project', 'set_project_archived',
    'create_thread', 'update_thread', 'list_threads', 'create_scheduled_task', 'update_scheduled_task'
  ]) {
    const result = await run(name, { projectId: 'missing', threadId: 'current', taskId: 'task' })
    assert.deepEqual(result, { ok: false, error: '项目不存在：missing' }, name)
  }
  assert.deepEqual(await run('set_asset_pinned', { id: 'missing', kind: 'project', pinned: true }),
    { ok: false, error: '项目不存在：missing' })
  for (const name of ['update_thread', 'fork_thread', 'delete_thread']) {
    assert.deepEqual(await run(name, { threadId: 'none' }), { ok: false, error: '会话不存在：none' }, name)
  }
  assert.match((await run('delete_thread', { threadId: 'current' })).error, /不能删除当前/)
  assert.equal(db.getProject.mock.callCount(), 9)
  assert.equal(db.getThread.mock.callCount(), 5)
  assert.equal(db.listProjects.mock.callCount(), 0)
  assert.equal(db.listThreads.mock.callCount(), 0)
})

test('project and thread lists retain archive filtering, counts, pagination and nonempty deletion guard', async t => {
  const { run, db } = await fixture(t)
  const result = await run('list_threads', { projectId: ' p ', limit: 1 })
  assert.deepEqual(result.threads.map(row => row.id), ['current'])
  assert.equal(result.total, 2)
  assert.equal(result.currentThreadId, 'current')
  assert.equal(db.listProjects.mock.callCount(), 0)
  assert.equal((await run('list_threads', { projectId: 'p', includeArchived: true })).total, 3)
  assert.deepEqual((await run('list_projects')).projects, [{ id: 'p', name: 'Workspace', threadCount: 3 }])
  assert.equal((await run('list_projects', { includeArchived: true })).projects.length, 2)
  assert.match((await run('delete_project', { projectId: 'p' })).error, /仍有 3 个会话/)
})

test('creating and renaming a project thread on SQLite retains its authorized resources without list scans', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord } = await load('/src/shared/records.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  db.insertProject(createProjectRecord('p', { name: 'Project', localDirs: ['/workspace'], hostIds: [] }))
  const threads = t.mock.method(db, 'listThreads')
  const projects = t.mock.method(db, 'listProjects')
  const changes = []
  const tools = createAgentTools(new AgentToolExecutor({
    onDataChanged: scope => changes.push(scope),
    db, threadId: 'active', messageId: 'turn', initialHosts: [], localDirs: ['/workspace'], localFiles: [],
    approvalPolicy: 'full-auto', approvalGate: new ApprovalGate(), upsertPart: () => {}
  }))
  const created = await tools.create_thread.execute(
    { projectId: 'p', title: 'start', reason: 'create' }, { toolCallId: 'create' }
  )
  assert.equal(created.ok, true, created.error)
  assert.deepEqual(created.thread.localDirs, ['/workspace'])
  const updated = await tools.update_thread.execute(
    { threadId: created.thread.id, title: 'renamed', reason: 'rename' }, { toolCallId: 'rename' }
  )
  assert.equal(updated.ok, true, updated.error)
  assert.deepEqual(changes, [
    { kind: 'threadHistory', threadId: created.thread.id, includeProjects: true },
    { kind: 'threadMetadata', threadId: created.thread.id }
  ])
  const row = db.getThread(created.thread.id)
  assert.equal(row.projectId, 'p')
  assert.equal(row.title, 'renamed')
  assert.deepEqual(row.localDirs, ['/workspace'])
  assert.equal(threads.mock.callCount(), 0)
  assert.equal(projects.mock.callCount(), 0)
})
