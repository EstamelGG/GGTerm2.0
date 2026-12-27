import assert from 'node:assert/strict'
import test from 'node:test'
import { ipcFixture } from './ipc-fixture.mjs'
import { loadModules } from './load-modules.mjs'

function guardHistory(t, db) {
  for (const method of ['decodeMessage', 'listAuditLogs', 'archiveInactiveThreads']) {
    t.mock.method(db, method, () => assert.fail('partial refresh called ' + method))
  }
}

test('MCP and task refresh fetch only named settings, once per batch', async t => {
  const { db, invoke, task } = await ipcFixture(t)
  const mcpClients = [{ id: 's', name: 'demo', enabled: true, transport: 'http', url: 'https://example.invalid/' }]
  db.saveSettings({ mcpClients })
  guardHistory(t, db)
  for (const method of ['listFolders', 'listProjects', 'listHosts', 'listThreads']) {
    t.mock.method(db, method, () => assert.fail('unrelated read of ' + method))
  }
  const settings = t.mock.method(db, 'getSettings')
  const changes = invoke('WORKSPACE_CHANGES', ['mcp', 'scheduledTasks', 'mcp'])
  assert.equal(settings.mock.callCount(), 1)
  assert.deepEqual(Object.keys(changes).sort(), ['mcpClients', 'scheduledTasks'])
  assert.equal(changes.scheduledTasks[0].id, task.id)
  assert.equal(changes.mcpClients[0].id, 's')
  assert.deepEqual(invoke('WORKSPACE_CHANGES', ['scheduledTasks']), { scheduledTasks: changes.scheduledTasks })
  assert.deepEqual(invoke('WORKSPACE_CHANGES', ['mcp']), { mcpClients: changes.mcpClients })
  assert.deepEqual(invoke('WORKSPACE_CHANGES', []), {})
})

test('a mixed refresh picks up project permissions and folder changes without decoding chat history', async t => {
  const { db, invoke, runtime } = await ipcFixture(t)
  const scope = { localDirs: [], localFiles: [], hostIds: [] }
  const project = invoke('PROJECT_CREATE', { ...scope, name: 'fixture' })
  const thread = invoke('THREAD_CREATE', { ...scope, projectId: project.id, title: 'history' })
  db.upsertMessage({ id: 'history', threadId: thread.id, role: 'user', createdAt: 1,
    parts: [{ type: 'text', text: 'not included' }] })
  invoke('PROJECT_UPDATE', project.id, { localDirs: ['/workspace'] })
  runtime.approvalGate.grantTemporaryResources(thread.id, { localFiles: ['/temp'] }, 60000)
  const folder = invoke('FOLDER_CREATE', { name: 'production', parentId: null })
  const host = invoke('HOST_CREATE', { alias: 'example', hostname: 'example.invalid',
    port: 22, username: 'demo', authMethod: 'password', folderId: folder.id })
  invoke('FOLDER_DELETE', folder.id)
  guardHistory(t, db)
  const hosts = t.mock.method(db, 'listHosts')
  const threads = t.mock.method(db, 'listThreads')
  const changes = invoke('WORKSPACE_CHANGES', ['projects', 'threadMetadata', 'hosts', 'folders'])
  assert.equal(hosts.mock.callCount(), 1)
  assert.equal(threads.mock.callCount(), 1)
  assert.deepEqual(changes.folders, [])
  assert.equal(changes.hosts.find(h => h.id === host.id).folderId, null)
  assert.deepEqual(changes.projects[0].localDirs, ['/workspace'])
  assert.deepEqual(changes.threads[0].localDirs, ['/workspace'])
  assert.deepEqual(changes.resourceAuthorizations.map(entry => entry.resourceId).sort(), ['/temp', '/workspace'])
  assert.deepEqual(Object.keys(invoke('WORKSPACE_CHANGES', ['threadMetadata'])).sort(),
    ['resourceAuthorizations', 'threads'])
  assert.deepEqual(Object.keys(invoke('WORKSPACE_CHANGES', ['folders'])).sort(),
    ['folders', 'hosts', 'resourceAuthorizations'])
  assert.deepEqual(Object.keys(invoke('WORKSPACE_CHANGES', ['projects'])).sort(),
    ['projects', 'resourceAuthorizations', 'threads'])
})

test('web preview returns an isolated snapshot for the same scopes', async t => {
  const load = await loadModules(t)
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  const bridge = getBridge()
  const changes = await bridge.getWorkspaceChanges(['mcp', 'folders'])
  assert.deepEqual(Object.keys(changes).sort(), ['folders', 'hosts', 'mcpClients', 'resourceAuthorizations'])
  changes.mcpClients.push({ name: 'local-only' })
  assert.deepEqual((await bridge.getWorkspaceChanges(['mcp'])).mcpClients, [])
})

test('drawer uses current scope and only live temporary grants for this session', async t => {
  const load = await loadModules(t)
  const { getSessionAuthorizations } = await load('/src/shared/workspace-authorizations.ts')
  const scope = { id: 'chat', hostIds: [], localDirs: [], localFiles: ['/current'] }
  const temporary = { threadId: 'chat', resourceId: '/temp', kind: 'directory', source: 'temporary' }
  const grants = [
    temporary,
    { ...temporary, resourceId: '/old', source: 'granted' },
    { ...temporary, resourceId: '/foreign', threadId: 'other' },
    { ...temporary, resourceId: '/expired', expiresAt: Date.now() - 1 },
    { ...temporary, resourceId: '/shared' },
    { ...temporary, resourceId: '/shared' }
  ]
  const result = getSessionAuthorizations(scope, [], grants, '/temp')
  assert.deepEqual(result.map(e => [e.resourceId, e.source]).sort(), [
    ['/current', 'granted'], ['/shared', 'temporary'], ['/temp', 'session-temp']
  ])
  const updated = getSessionAuthorizations({ ...scope, localDirs: ['/current-dir'] }, [], [], '/temp')
  assert.deepEqual(updated.map(e => e.resourceId), ['/current-dir', '/current'])
})

test('targeted metadata refresh reads only affected thread records and their current permissions', async t => {
  const { db, invoke, runtime } = await ipcFixture(t)
  const create = title => invoke('THREAD_CREATE', { title, hostIds: [], localDirs: [], localFiles: [] })
  const a = create('one')
  const b = create('two')
  const c = create('untouched')
  invoke('THREAD_UPDATE', a.id, { title: 'edited', localDirs: ['/scope'] })
  runtime.approvalGate.grantTemporaryResources(b.id, { localFiles: ['/one-time'] }, 60000)
  runtime.approvalGate.grantTemporaryResources(c.id, { localFiles: ['/private'] }, 60000)
  guardHistory(t, db)
  for (const method of ['listThreads', 'listProjects', 'listMessagesByThread', 'getSettings']) {
    t.mock.method(db, method, () => assert.fail('unrelated read of ' + method))
  }
  const selected = t.mock.method(db, 'listThreadsByIds')
  const change = threadId => ({ kind: 'threadMetadata', threadId })
  const result = invoke('WORKSPACE_CHANGES', [change(a.id), change(b.id), change(a.id), change('removed')])
  assert.deepEqual(Object.keys(result), ['threadPatch'])
  assert.deepEqual(selected.mock.calls.map(c => c.arguments), [[[a.id, b.id, 'removed']]])
  assert.deepEqual(result.threadPatch.threads.map(r => r.title).sort(), ['edited', 'two'])
  assert.deepEqual(result.threadPatch.resourceAuthorizations.map(r => r.resourceId).sort(), ['/one-time', '/scope'])
})

test('only explicitly requested histories are read, once per thread even in mixed batches', async t => {
  const { db, invoke } = await ipcFixture(t)
  const create = title => invoke('THREAD_CREATE', { title, hostIds: [], localDirs: [], localFiles: [] })
  const a = create('one')
  const b = create('two')
  for (const thread of [a, b]) {
    db.upsertMessage({ id: thread.title, threadId: thread.id, role: 'user', createdAt: 1,
      parts: [{ type: 'text', text: thread.title }] })
  }
  const read = t.mock.method(db, 'listMessagesByThread')
  t.mock.method(db, 'listMessagesForBootstrap', () => assert.fail('read all histories'))
  const history = { kind: 'threadHistory', threadId: a.id }
  const metadata = { kind: 'threadMetadata', threadId: b.id }
  const mixed = invoke('WORKSPACE_CHANGES', ['mcp', history, metadata, history, { ...history, threadId: 'deleted' }])
  assert.equal(mixed.threadPatch.threads.length, 2)
  assert.equal(mixed.changedHistories[a.id][0].id, 'one')
  assert.deepEqual(Object.keys(mixed.changedHistories), [a.id])
  assert.deepEqual(mixed.mcpClients, [])
  assert.deepEqual(read.mock.calls.map(c => c.arguments), [[a.id]])
  const assets = invoke('WORKSPACE_CHANGES', ['folders', metadata])
  assert.deepEqual(assets.threadPatch.threads.map(t => t.id), [b.id])
  assert.equal('resourceAuthorizations' in assets.threadPatch, false)
  assert.deepEqual(assets.resourceAuthorizations, [])
  const projects = invoke('WORKSPACE_CHANGES', [{ ...history, includeProjects: true }, metadata])
  assert.equal('threadPatch' in projects, false)
  assert.deepEqual(projects.projects, [])
  assert.equal(projects.threads.length, 2)
  assert.deepEqual(read.mock.calls.map(c => c.arguments), [[a.id], [a.id]])
})
