import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const scope = { threadId: 'thread', messageId: 'turn' }
const publicTools = ['list_hosts', 'get_host_details', 'request_resource_authorization', 'test_host_connection', 'list_folders', 'list_projects']
const deferred = [
  'create_host', 'update_host', 'delete_host', 'move_host_folder',
  'create_folder', 'update_folder', 'delete_folder',
  'create_project', 'update_project', 'delete_project', 'set_project_archived', 'set_asset_pinned'
]
const account = { id: 'a', username: 'ops', authMethod: 'password', isDefault: true }
const markers = /sample-password|sample-key|key-file|hidden-command|private-instructions/

async function fixture(t, options = {}) {
  const load = await loadModules(t)
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { prepareToolsForLoading, getActiveToolNames } = await load('/src/main/agent/tool-loading.ts')
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createHostRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  for (const id of ['target', 'hop', 'outside']) {
    db.insertHost(createHostRecord(id, {
      alias: id, hostname: id + '.invalid', port: 22, username: 'ops', authMethod: 'password',
      accounts: [
        { ...account, password: 'sample-password' },
        { id: 'b', username: 'other', authMethod: 'key', privateKey: 'sample-key', privateKeyPath: 'key-file' }
      ],
      addresses: [{ id: 'addr', hostname: id + '.invalid', port: 22, isDefault: true }],
      jumpChains: id === 'target'
        ? [{ id: 'jump', name: 'Jump', addressId: 'addr', hopHostIds: ['hop'], isDefault: true }]
        : []
    }))
  }
  const gate = new ApprovalGate()
  t.after(() => gate.rejectAllPending())
  const calls = []
  const scopes = []
  const closed = []
  const parts = []
  const audits = []
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed(db.listHosts().map(h => h.id)),
    ...scope, db, initialHosts: db.listHosts().filter(host => host.id !== 'outside'),
    localDirs: [process.cwd()], localFiles: [], hostAccountScope: { target: ['a'], hop: ['b'] },
    approvalGate: gate, approvalPolicy: 'full-auto', userGoal: 'manage assets',
    onDataChanged: event => scopes.push(event), upsertPart: part => parts.push(part),
    onAuditUpdate: audit => audits.push(audit), portForwardManager: { closeForHost: id => closed.push('forward-' + id) },
    sshManager: {
      async testConnection(input) { calls.push(input); return { ok: true, summary: 'connected' } },
      closeShellSessionsForHost: id => closed.push('shell-' + id)
    },
    ...options
  })
  const build = (allowUserChoice = true) => prepareToolsForLoading(createAgentTools(executor, { allowUserChoice }))
  const tools = build()
  let id = 0
  const run = (name, input = {}, toolCallId = 'call-' + id++) =>
    tools[name].execute(tools[name].inputSchema.parse({ reason: 'manage', ...input }), { toolCallId })
  return { build, getActiveToolNames, db, executor, gate, calls, scopes, parts, audits, closed, run, createProjectRecord }
}

test('asset tool names and activation are stable for main, child, remote-only and local runs', async t => {
  for (const allowLocalExecution of [true, false]) {
    const { build, getActiveToolNames } = await fixture(t, { allowLocalExecution })
    for (const allowUserChoice of [true, false]) {
      const tools = build(allowUserChoice)
      const names = Object.keys(tools).filter(name => /_(host|folder|project)|^set_asset_pinned$|^request_resource_authorization$/.test(name))
      assert.deepEqual(names.filter(n => tools[n].deferLoading), deferred)
      assert.deepEqual(names.filter(n => !tools[n].deferLoading), publicTools)
      for (const hasAuthorizedHosts of [true, false]) {
        const active = getActiveToolNames(tools, { hasAuthorizedHosts, hasSubAgents: false, hasBrowserPages: false })
        assert.equal(active.includes('test_host_connection'), hasAuthorizedHosts)
        assert.ok(names.filter(name => name !== 'test_host_connection').every(name => active.includes(name)))
      }
      const secret = tools.test_host_connection.inputSchema.shape.secretId.description
      assert.equal(secret.includes('request_secret'), allowUserChoice)
      assert.equal(tools.request_resource_authorization.description.includes('remote hosts only'), !allowLocalExecution)
    }
  }
})

test('workspace edits preserve stored credentials without granting access or including them in summaries', async t => {
  const { run, db, parts, audits, closed, executor } = await fixture(t)
  const listed = await run('list_hosts')
  assert.ok(listed.hosts.every(h => !h.addresses && !h.accounts && !h.notes))
  const update = await run('update_host', { hostId: 'outside', accounts: [account] })
  assert.equal(update.ok, true)
  assert.equal(update.host.authorized, false)
  assert.equal(db.listHosts().find(h => h.id === 'outside').accounts[0].password, 'sample-password')
  const details = await run('get_host_details', { hostId: 'target' })
  assert.deepEqual(details.host.allowedAccountIds, ['a'])
  assert.equal((await run('test_host_connection', { hostId: 'outside' })).ok, false)
  assert.doesNotMatch(JSON.stringify([listed, details, update, parts, audits]), markers)
  const removed = await run('delete_host', { hostId: 'target' })
  assert.equal(removed.ok, true)
  assert.equal(executor.isHostAuthorized('target'), false)
  assert.deepEqual(closed, ['forward-target', 'shell-target'])
})

test('target and jump hosts use only authorized accounts and preserve connection overrides', async t => {
  const { run, executor, calls } = await fixture(t)
  const check = input => run('test_host_connection', { hostId: 'target', ...input })
  for (const invalid of [{ accountId: 'b' }, { addressId: 'bad' }, { jumpChainId: 'bad' }, { secretId: 'missing' }]) {
    assert.equal((await check(invalid)).ok, false)
  }
  assert.equal((await check({ jumpChainId: 'jump', timeoutMs: 1200, connectTimeoutMs: 1800 })).ok, true)
  assert.equal(calls[0].target.username, 'ops')
  assert.deepEqual(calls[0].hops.map(h => h.username), ['other'])
  assert.equal(calls[0].timeoutMs, 1800)
  executor.deps.hostAccountScope.hop = ['removed']
  assert.equal((await check({ jumpChainId: 'jump' })).ok, false)
  executor.removeAuthorizedHost('hop')
  assert.equal((await check({ jumpChainId: 'jump' })).ok, false)
  assert.equal((await check({ direct: true })).ok, true)
  assert.deepEqual(calls[1].hops, [])
  assert.equal(calls.length, 2)
})

test('approval and retry identities include data omitted from host, folder and project previews', async t => {
  const { run, db, parts, audits } = await fixture(t)
  const folder = (await run('create_folder', { name: 'first' })).folder
  const other = (await run('create_folder', { name: 'other' })).folder
  const project = (await run('create_project', { name: 'first' })).project
  for (const [name, input, change] of [
    ['get_host_details', { hostId: 'target' }, { hostId: 'hop' }],
    ['update_host', { hostId: 'outside', accounts: [{ ...account, password: 'sample-password' }] }, { accounts: [{ ...account, password: 'changed' }] }],
    ['test_host_connection', { hostId: 'target', direct: true }, { direct: false }],
    ['create_folder', { name: 'child', parentId: folder.id }, { parentId: other.id }],
    ['update_project', { projectId: project.id, hostIds: ['hop'] }, { hostIds: ['target'] }],
    ['list_projects', { includeArchived: false }, { includeArchived: true }]
  ]) {
    const result = await run(name, input, name)
    assert.equal(result.ok, true, name)
    assert.deepEqual(await run(name, input, name), result, name)
    assert.equal((await run(name, { ...input, ...change }, name)).status, 'rejected', name)
  }
  assert.equal(db.listFolders().length, 3)
  assert.doesNotMatch(JSON.stringify([parts, audits]), markers)
})

test('connection and resource approvals recheck the host before execution', async t => {
  const { run, gate, executor, calls, scopes, db } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const test = run('test_host_connection', { hostId: 'target' }, 'probe')
  executor.removeAuthorizedHost('target')
  assert.ok(gate.decide('probe', 'approved', scope))
  assert.equal((await test).ok, false)
  assert.deepEqual(calls, [])
  const pending = run('request_resource_authorization', { hostIds: ['outside'] }, 'request')
  db.updateHost('outside', { hostname: 'other.invalid' })
  assert.ok(gate.decide('request', 'approved', scope))
  assert.equal((await pending).ok, false)
  assert.equal(executor.isHostAuthorized('outside'), false)
  assert.deepEqual(scopes, [])
  const again = run('request_resource_authorization', { hostIds: ['target'] }, 'again')
  assert.ok(gate.decide('again', 'approved', scope))
  assert.equal((await again).ok, true)
  assert.deepEqual(scopes, [{ kind: 'threadMetadata', threadId: scope.threadId }])
})

test('project summaries exclude private instructions and commands while retaining bound resources', async t => {
  const { db, run, createProjectRecord, audits, parts } = await fixture(t)
  db.insertProject(createProjectRecord('private', {
    name: 'private', prompt: 'private-instructions', localDirs: [], hostIds: ['target'],
    customCommands: [{ id: 'test', command: 'demo', prompt: 'hidden-command' }]
  }))
  const listed = await run('list_projects')
  assert.deepEqual(listed.projects[0].hostIds, ['target'])
  assert.equal(listed.projects[0].threadCount, 0)
  const pinned = await run('set_asset_pinned', { kind: 'project', id: 'private', pinned: true })
  assert.equal(pinned.project.isPinned, true)
  assert.doesNotMatch(JSON.stringify([listed, pinned, audits, parts]), markers)
  assert.equal(db.getProject('private').prompt, 'private-instructions')
})

test('explicit project and thread bindings cannot grant additional host accounts', async t => {
  const { run, executor, db } = await fixture(t)
  for (const name of ['create_thread', 'create_project']) {
    const input = { hostIds: ['target'], name: 'test', title: 'test' }
    for (const denied of [
      { hostIds: ['outside'] },
      { localDirs: ['unapproved'] },
      { hostAccountScope: { target: ['missing'] } },
      { hostAccountScope: { target: ['b'] } }
    ]) {
      assert.equal((await run(name, { ...input, ...denied })).ok, false, name)
    }
    const created = await run(name, input)
    assert.equal(created.ok, true, created.error)
    const row = created.project ?? created.thread
    assert.deepEqual(row.hostAccountScope, { target: ['a'] })
    const key = created.project ? 'projectId' : 'threadId'
    const update = name.replace('create', 'update')
    const clear = () => run(update, { [key]: row.id, hostAccountScope: null })
    assert.equal((await clear()).ok, false)
    const previous = executor.deps.hostAccountScope
    executor.deps.hostAccountScope = undefined
    assert.equal((await clear()).ok, true)
    const persisted = created.project ? db.getProject(row.id) : db.getThread(row.id)
    assert.equal(persisted.hostAccountScope, undefined)
    executor.deps.hostAccountScope = previous
  }
})

test('folder moves, jump chain checks and cascading deletes preserve host records', async t => {
  const { run, db } = await fixture(t)
  const parent = (await run('create_folder', { name: 'parent' })).folder.id
  const child = (await run('create_folder', { name: 'child', parentId: parent })).folder.id
  assert.equal((await run('update_folder', { folderId: parent, parentId: child })).ok, false)
  assert.equal((await run('move_host_folder', { hostId: 'outside', folderId: 'none' })).ok, false)
  assert.equal((await run('move_host_folder', { hostId: 'outside', folderId: child })).ok, true)
  assert.match((await run('get_host_details', { hostId: 'outside' })).host.folderPath, /parent.*child/)
  for (const [addressId, hop] of [['wrong', 'hop'], ['addr', 'missing'], ['addr', 'target']]) {
    const jumpChains = [{ addressId, name: 'new', hopHostIds: [hop] }]
    assert.equal((await run('update_host', { hostId: 'target', jumpChains })).ok, false)
  }
  assert.equal((await run('delete_folder', { folderId: parent })).ok, true)
  assert.deepEqual(db.listFolders(), [])
  assert.equal(db.listHosts().find(host => host.id === 'outside').folderId, null)
})

test('editing account metadata cannot restore a credential replaced while waiting for approval', async t => {
  const { run, gate, db } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const pending = run('update_host', { hostId: 'outside', accounts: [{ ...account, label: 'new' }] }, 'edit')
  db.updateHost('outside', { accounts: [{ ...account, password: 'replacement' }] })
  assert.ok(gate.decide('edit', 'approved', scope))
  assert.equal((await pending).ok, false)
  assert.equal(db.listHosts().find(h => h.id === 'outside').accounts[0].password, 'replacement')
})

test('unarchiving a project restores project-archived conversations and leaves manual archives intact', async t => {
  const { run, db, build } = await fixture(t)
  const { project } = await run('create_project', { name: 'Archive' })
  const projectId = project.id
  const first = (await run('create_thread', { title: 'manual', projectId })).thread
  const second = (await run('create_thread', { title: 'project', projectId })).thread
  await run('update_thread', { threadId: first.id, isArchived: true })
  const archived = await run('set_project_archived', { projectId, archived: true })
  assert.deepEqual(archived.archivedThreadIds, [second.id])
  assert.equal(archived.project.threadCount, 2)
  assert.equal((await run('list_projects')).projects.length, 0)
  await run('set_project_archived', { projectId, archived: false })
  assert.equal(db.getThread(first.id).isArchived, true)
  assert.equal(db.getThread(second.id).isArchived, false)
  assert.match(build().set_project_archived.description, /archived with the project/i)
})

test('creation, branching and edits notify the affected thread and preserve project refresh on moves', async t => {
  const { run, scopes } = await fixture(t)
  const { project } = await run('create_project', { name: 'group' })
  const first = (await run('create_thread', { title: 'original' })).thread
  const unbound = (await run('fork_thread', { threadId: first.id })).thread
  await run('update_thread', { threadId: first.id, projectId: project.id })
  const fork = await run('fork_thread', { threadId: first.id, title: 'branch' }, 'fork')
  assert.equal((await run('fork_thread', { threadId: first.id, title: 'other' }, 'fork')).status, 'rejected')
  await run('update_thread', { threadId: fork.thread.id, title: 'renamed' })
  assert.deepEqual(scopes, [
    'projects',
    { kind: 'threadHistory', threadId: first.id, includeProjects: false },
    { kind: 'threadHistory', threadId: unbound.id, includeProjects: false },
    'projects',
    { kind: 'threadHistory', threadId: fork.thread.id, includeProjects: true },
    { kind: 'threadMetadata', threadId: fork.thread.id }
  ])
})

test('project rename preserves resources edited by another run while approval is pending', async t => {
  const { run, db, createProjectRecord, gate } = await fixture(t, { approvalPolicy: 'confirm-all' })
  db.insertProject(createProjectRecord('changing', { name: 'before', localDirs: [], hostIds: ['target'] }))
  const rename = run('update_project', { projectId: 'changing', name: 'after' }, 'rename')
  db.updateProject('changing', { hostIds: ['hop'], hostAccountScope: { hop: ['b'] } })
  assert.ok(gate.decide('rename', 'approved', scope))
  assert.equal((await rename).ok, true)
  const saved = db.getProject('changing')
  assert.equal(saved.name, 'after')
  assert.deepEqual(saved.hostAccountScope, { hop: ['b'] })
  assert.deepEqual(saved.hostIds, ['hop'])
})

test('commands, transfers and mappings never receive unrestricted jump accounts', async t => {
  const { run, executor } = await fixture(t)
  const seen = []
  function inspect(host, records) {
    seen.push([host, records])
    return { ok: true }
  }
  executor.deps.sshManager.execUnified = async (host, command, opts) =>
    ({ ...inspect(host, opts.allHosts), state: 'exited', exitCode: 0, output: '', durationMs: 1 })
  executor.deps.sshManager.listDirectory = async (host, path, opts) =>
    ({ ...inspect(host, opts.allHosts), entries: [] })
  executor.deps.portForwardManager.create = async (host, rule, hosts) => inspect(host, hosts)
  const check = () => Promise.all([
    run('exec_command', { hostId: 'target', command: 'pwd', summary: 'inspect' }),
    run('sftp_list', { hostId: 'target', path: '.' }),
    run('create_port_forward', { hostId: 'target', direction: 'local', bindPort: 8000, targetHost: 'localhost', targetPort: 80 })
  ])
  assert.ok((await check()).every(result => result.ok))
  assert.equal(seen.length, 3)
  for (const [host, authorized] of seen) {
    assert.deepEqual(host.accounts.map(account => account.id), ['a'])
    assert.deepEqual(authorized.find(h => h.id === 'hop').accounts.map(account => account.id), ['b'])
    assert.equal(authorized.some(h => h.id === 'outside'), false)
  }
  executor.deps.hostAccountScope.hop = ['removed']
  assert.deepEqual(executor.listHostsForExecution().map(host => host.id), ['target'])
  assert.ok((await check()).every(result => !result.ok && /账号/.test(result.error)))
  assert.equal(seen.length, 3)
})

test('changing the approved jump account during the wait stops dispatch across SSH tools', async t => {
  const { run, db, gate, calls, executor } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const unexpected = async () => { calls.push('unexpected'); return { ok: true } }
  executor.deps.sshManager.execUnified = unexpected
  executor.deps.sshManager.listDirectory = unexpected
  const tests = [
    ['exec_command', { command: 'pwd', summary: 'inspect' }],
    ['sftp_list', { path: '.' }],
    ['test_host_connection', {}]
  ]
  const pending = tests.map(([tool, input]) => run(tool, { hostId: 'target', ...input }, tool))
  const hop = db.listHosts().find(host => host.id === 'hop')
  db.updateHost('hop', { accounts: hop.accounts.filter(account => account.id === 'a') })
  for (const [tool] of tests) assert.ok(gate.decide(tool, 'approved', scope))
  for (const result of await Promise.all(pending)) {
    assert.equal(result.ok, false)
    assert.match(result.error, /账号/)
  }
  assert.deepEqual(calls, [])
})

test('explicit pin targets stay idempotent, isolated by asset kind and subject to approval', async t => {
  const { run, build, db, executor, gate, scopes, parts, createProjectRecord } =
    await fixture(t, { approvalPolicy: 'confirm-all' })
  const tools = build()
  assert.equal(tools.toggle_project_pin, undefined)
  assert.equal(tools.toggle_host_pin, undefined)
  const id = 'outside'
  db.insertProject(createProjectRecord(id, { name: 'project', localDirs: [], hostIds: [] }))
  const host = { kind: 'host', id, pinned: true }
  const project = { kind: 'project', id, pinned: true }
  const pin = (input, call) => run('set_asset_pinned', input, call)
  const approve = async (input, call) => {
    const result = pin(input, call)
    assert.ok(gate.decide(call, 'approved', scope))
    return result
  }
  const schema = tools.set_asset_pinned.inputSchema
  assert.equal(schema.safeParse({ kind: 'host', id, reason: 'test' }).success, false)
  assert.equal(schema.safeParse({ ...host, kind: 'folder', reason: 'test' }).success, false)
  const denied = pin(host, 'deny')
  assert.ok(gate.decide('deny', 'rejected', scope))
  assert.equal((await denied).ok, false)
  assert.equal(executor.getHostAny(id).isPinned, false)
  assert.equal((await approve(host, 'h')).host.isPinned, true)
  assert.equal((await approve(host, 'again')).host.isPinned, true)
  assert.equal((await pin(project, 'h')).status, 'rejected')
  assert.equal((await pin({ ...host, pinned: false }, 'h')).status, 'rejected')
  assert.equal(db.getProject(id).isPinned, false)
  assert.equal((await approve(project, 'p')).project.isPinned, true)
  assert.equal((await approve(project, 'repeat')).project.isPinned, true)
  assert.equal((await approve({ ...host, pinned: false }, 'unpin')).host.isPinned, false)
  assert.equal(db.getProject(id).isPinned, true)
  assert.equal(executor.isHostAuthorized(id), false)
  assert.deepEqual(scopes, ['hosts', 'hosts', 'projects', 'projects', 'hosts'])
  assert.doesNotMatch(JSON.stringify(parts), markers)
})

test('host trace records the selected endpoint and full folder path before approval, without credentials', async t => {
  const { run, gate, executor, calls, db, parts } = await fixture(t)
  const parent = (await run('create_folder', { name: 'site' })).folder.id
  const child = (await run('create_folder', { name: 'team', parentId: parent })).folder.id
  db.moveHostFolder('outside', child)
  db.updateHost('outside', {
    addresses: [
      { id: 'main', hostname: 'main.invalid', port: 22, isDefault: true },
      { id: 'alt', hostname: '192.0.2.15', port: 2222, isDefault: false }
    ]
  })
  executor.grantLongTermResources({ hostIds: ['outside'] })
  executor.deps.approvalPolicy = 'confirm-all'
  const pending = run('test_host_connection', { hostId: 'outside', addressId: 'alt' }, 'location')
  const location = { folderPath: 'site / team', hostname: '192.0.2.15', port: 2222 }
  assert.equal(parts.at(-1).status, 'pending')
  assert.deepEqual(parts.at(-1).hostLocation, location)
  assert.ok(gate.decide('location', 'approved', scope))
  assert.equal((await pending).ok, true)
  assert.equal(calls[0].target.hostname, location.hostname)
  assert.equal(calls[0].target.port, location.port)
  db.moveHostFolder('outside', null)
  assert.equal(parts.at(-1).status, 'executed')
  assert.deepEqual(parts.at(-1).hostLocation, location)
  assert.doesNotMatch(JSON.stringify(parts), markers)
  executor.deps.approvalPolicy = 'full-auto'
  await run('get_host_details', { hostId: 'outside' })
  assert.equal(parts.at(-1).hostId, 'outside')
  assert.deepEqual(parts.at(-1).hostLocation, { folderPath: '', hostname: 'main.invalid', port: 22 })
  await run('list_hosts')
  assert.equal(parts.at(-1).hostLocation, undefined)
})
