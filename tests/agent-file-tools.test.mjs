import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const remote = ['sftp_list', 'sftp_read', 'sftp_write', 'sftp_upload', 'sftp_download', 'sftp_mkdir', 'sftp_remove', 'sftp_rename']
const local = ['local_list_directory', 'local_read_file', 'local_write_file', 'local_mkdir', 'local_remove', 'local_rename', 'local_open_path']
const scope = { threadId: 'files', messageId: 'turn' }

async function fixture(t, policy = 'full-auto') {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { prepareToolsForLoading, getActiveToolNames } = await load('/src/main/agent/tool-loading.ts')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ggterm-file-tools-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'granted')
  mkdirSync(dir)
  const granted = join(root, 'single.txt')
  const outside = join(root, 'other.txt')
  writeFileSync(granted, 'single')
  writeFileSync(outside, 'other')
  const host = {
    id: 'host', alias: 'server', hostname: 'server', username: 'user',
    addresses: ['address', 'primary', 'standby'].map((id, index) =>
      ({ id, hostname: id + '.invalid', port: 22, isDefault: index === 0 })),
    accounts: [{ id: 'a', username: 'user', isDefault: true }, { id: 'b', username: 'other' }]
  }
  const calls = []
  const opened = []
  const parts = []
  const gate = new ApprovalGate()
  t.after(() => gate.rejectAllPending())
  const sshManager = Object.fromEntries([
    'uploadFile', 'downloadFile', 'listDirectory', 'readFile', 'writeFile', 'mkdir', 'removePath', 'renamePath', 'execUnified'
  ].map(name => [name, async (...args) => {
    calls.push([name, ...args])
    return { ok: true, path: args[1], content: 'data', output: 'ok', state: 'exited', succeeded: true }
  }]))
  const build = (allowLocalExecution, allowUserChoice) => prepareToolsForLoading(createAgentTools(
    new AgentToolExecutor({
      hostTargets: HostTargetGate.fixed([host.id]),
      ...scope, userGoal: 'test', allowLocalExecution, initialHosts: [host], hostAccountScope: { host: ['a'] },
      localDirs: [dir], localFiles: [granted], approvalGate: gate, approvalPolicy: policy,
      db: { listHosts: () => [host, { ...host, id: 'outside' }] }, sshManager,
      onOpenLocalPathRequest: request => opened.push(request), upsertPart: part => parts.push(part)
    }), { allowUserChoice }
  ))
  const tools = build()
  let n = 0
  const run = (name, input, toolCallId = 'call-' + n++) => tools[name].execute(
    tools[name].inputSchema.parse({ hostId: 'host', reason: 'test', ...input }), { toolCallId }
  )
  return { build, getActiveToolNames, tools, run, calls, opened, parts, gate, dir, granted, outside,
    shell: (await load('electron')).shell }
}

test('reveal selects an authorized file, never opens it and cannot reuse approval for another mode', async t => {
  const { tools, run, opened, granted, outside, shell, gate } = await fixture(t, 'confirm-all')
  assert.equal(tools.local_reveal_path, undefined)
  shell.showItemInFolder = t.mock.fn()
  shell.openPath = t.mock.fn()
  const reveal = { path: granted, mode: 'reveal' }
  assert.equal((await run('local_open_path', { ...reveal, path: outside })).ok, false)
  const pending = run('local_open_path', reveal, 'locate')
  assert.equal(shell.showItemInFolder.mock.callCount(), 0)
  assert.ok(gate.decide('locate', 'approved', scope))
  assert.equal((await pending).mode, 'reveal')
  assert.equal(shell.showItemInFolder.mock.calls[0].arguments[0], granted)
  const changed = await run('local_open_path', { ...reveal, mode: 'external' }, 'locate')
  assert.equal(changed.status, 'rejected')
  shell.showItemInFolder = () => { throw Error('unavailable') }
  const failed = run('local_open_path', reveal, 'failed')
  assert.ok(gate.decide('failed', 'approved', scope))
  assert.equal((await failed).ok, false)
  assert.equal(shell.openPath.mock.callCount(), 0)
  assert.deepEqual(opened, [])
})

test('file tools keep their activation, local access restrictions and read schema', async t => {
  const { build, getActiveToolNames } = await fixture(t)
  for (const allowLocal of [true, false]) {
    const tools = build(allowLocal, false)
    const names = Object.keys(tools).filter(name => /^(local_|sftp_|query_tool_result$)/.test(name))
    assert.deepEqual(names, allowLocal
      ? [...remote, ...local, 'query_tool_result']
      : remote.filter(name => !['sftp_download', 'sftp_upload'].includes(name)))
    for (const hasAuthorizedHosts of [true, false]) {
      const active = getActiveToolNames(tools, { hasAuthorizedHosts, hasBrowserPages: false, hasSubAgents: false })
      assert.deepEqual(names.filter(name => active.includes(name) && !tools[name].deferLoading), [
        ...(hasAuthorizedHosts ? ['sftp_list', 'sftp_read', ...(allowLocal ? ['sftp_download'] : [])] : []),
        ...(allowLocal ? local.slice(0, 2) : [])
      ])
    }
    assert.equal(tools.sftp_read.description.includes('sftp_download'), allowLocal)
    for (const name of names.filter(name => ['local_read_file', 'sftp_read'].includes(name))) {
      const schema = tools[name].inputSchema
      const input = { hostId: 'host', path: 'a', reason: 'test', encoding: 'auto', maxBytes: 1024, maxChars: 60_000 }
      assert.equal(schema.safeParse(input).success, true)
      for (const fields of [{ maxBytes: 1023 }, { maxChars: 60_001 }, { maxChars: 499 }, { encoding: 'utf16' }]) {
        assert.equal(schema.safeParse({ ...input, ...fields }).success, false)
      }
    }
  }
})

test('file operations enforce both sides of a transfer and session-scoped file grants', async t => {
  const { run, calls, gate, granted, outside, dir, opened } = await fixture(t)
  for (const name of remote) {
    for (const [invalid, expected] of [
      [{ hostId: 'outside' }, /授权/], [{ accountId: 'b' }, /账号/], [{ secretId: 'invalid' }, /密码/],
      [{ addressId: 'missing' }, /地址不存在/], [{ jumpChainId: 'missing' }, /跳板链不存在/]
    ]) {
      const result = await run(name, { path: 'a', localPath: granted, remotePath: 'a', content: '', fromPath: 'a', toPath: 'b', ...invalid })
      assert.equal(result.ok, false, name)
      assert.match(result.error, expected)
    }
  }
  for (const name of ['sftp_upload', 'sftp_download']) {
    assert.equal((await run(name, { localPath: outside, remotePath: 'target' })).ok, false)
  }
  assert.deepEqual(calls, [])
  assert.equal((await run('local_read_file', { path: granted })).content, 'single')
  assert.equal((await run('local_read_file', { path: '../other.txt', baseDir: dir })).ok, false)
  assert.equal((await run('local_rename', { path: granted, newPath: outside })).ok, false)
  assert.equal((await run('local_open_path', { path: granted, mode: 'editor' })).ok, true)
  assert.deepEqual(opened, [{ path: granted, mode: 'editor' }])
  gate.grantTemporaryResources('other', { localFiles: [outside] }, 60000)
  assert.equal((await run('local_read_file', { path: outside })).ok, false)
  gate.grantTemporaryResources(scope.threadId, { localFiles: [outside] }, 60000)
  assert.equal((await run('local_read_file', { path: outside })).content, 'other')
  assert.equal((await run('sftp_upload', { localPath: granted, remotePath: 'remote' })).ok, true)
  assert.equal((await run('sftp_download', { localPath: 'new/file', remotePath: 'remote' })).ok, true)
  assert.deepEqual(calls.map(([name, host, src, dst]) => [name, host.id, src, dst]), [
    ['uploadFile', 'host', granted, 'remote'], ['downloadFile', 'host', 'remote', join(dir, 'new/file')]
  ])
})

test('local, SFTP and SSH mutations only execute after scoped approval and use restricted accounts', async t => {
  const { run, calls, gate, parts, dir } = await fixture(t, 'confirm-all')
  const path = join(dir, 'new.txt')
  const write = run('local_write_file', { path: 'new.txt', baseDir: dir, content: 'text' }, 'local')
  assert.equal(existsSync(path), false)
  assert.ok(gate.decide('local', 'approved', scope))
  assert.equal((await write).ok, true)
  assert.equal(readFileSync(path, 'utf8'), 'text')
  const input = { path: '/file', content: 'data', accountId: 'a', addressId: 'address', direct: false, connectTimeoutMs: 1010 }
  const pending = run('sftp_write', input, 'deny')
  assert.ok(gate.decide('deny', 'rejected', scope))
  assert.equal((await pending).ok, false)
  for (const name of ['sftp_write', 'exec_command', 'run_background_command']) {
    const count = calls.length
    const promise = run(name, { ...input, command: 'pwd', summary: 'inspect' }, name)
    assert.equal(calls.length, count)
    assert.ok(parts.some(part => part.type === 'approval-request' && part.toolCallId === name))
    assert.ok(gate.decide(name, 'approved', scope))
    assert.equal((await promise).ok, true)
    const [method, host, ...args] = calls[count]
    assert.equal(method, name === 'sftp_write' ? 'writeFile' : 'execUnified')
    const options = args.at(-1)
    assert.deepEqual(options.allHosts, [host])
    assert.deepEqual(host.accounts.map(a => a.id), ['a'])
    for (const key of ['accountId', 'addressId', 'direct', 'connectTimeoutMs']) assert.equal(options[key], input[key])
  }
})

test('SFTP and local directory operations keep path defaults, rename order and recursive flags', async t => {
  const { run, calls, dir } = await fixture(t)
  for (const [name, input] of [
    ['sftp_list', {}],
    ['sftp_mkdir', { path: 'a/b' }],
    ['sftp_rename', { fromPath: 'a/b', toPath: 'a/c' }],
    ['sftp_remove', { path: 'a/c' }]
  ]) {
    assert.equal((await run(name, input)).ok, true, name)
  }
  assert.deepEqual(calls.map(([name, , ...args]) => [name, ...args.slice(0, -1)]), [
    ['listDirectory', '.'], ['mkdir', 'a/b', true], ['renamePath', 'a/b', 'a/c'], ['removePath', 'a/c', false]
  ])
  assert.equal((await run('local_mkdir', { path: 'a/b' })).ok, true)
  assert.equal((await run('local_list_directory', {})).path, dir)
  assert.equal((await run('local_rename', { path: 'a/b', newPath: 'a/c' })).ok, true)
  assert.equal((await run('local_remove', { path: 'a' })).ok, false)
  assert.equal(existsSync(join(dir, 'a/c')), true)
  assert.equal((await run('local_remove', { path: 'a', recursive: true })).ok, true)
  assert.equal(existsSync(join(dir, 'a')), false)
})

test('a reused approval ID cannot claim success for different content or a different destination', async t => {
  const { run, calls, dir, gate } = await fixture(t, 'confirm-all')
  for (const [tool, input, changed] of [
    ['local_write_file', { path: 'result.txt', content: 'aa' }, { content: 'bb' }],
    ['sftp_write', { path: '/result.txt', content: 'aa' }, { content: 'bb' }],
    ['exec_command', { command: 'pwd', summary: 'inspect', addressId: 'primary' }, { addressId: 'standby' }],
    ['run_background_command', { command: 'pwd', summary: 'inspect', addressId: 'primary' }, { addressId: 'standby' }]
  ]) {
    const pending = run(tool, input, tool)
    const other = run(tool, { ...input, ...changed }, tool)
    assert.ok(gate.decide(tool, 'approved', scope))
    assert.equal((await pending).ok, true, tool)
    assert.equal((await other).status, 'rejected', tool)
    assert.equal((await run(tool, input, tool)).ok, true, tool)
    assert.equal((await run(tool, { ...input, ...changed }, tool)).status, 'rejected', tool)
  }
  assert.equal(readFileSync(join(dir, 'result.txt'), 'utf8'), 'aa')
  assert.deepEqual(calls.map(call => call[0]), ['writeFile', 'execUnified', 'execUnified'])
})

test('transfers recheck temporary local access after approval', async t => {
  const { run, outside, gate, calls } = await fixture(t, 'confirm-all')
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  gate.grantTemporaryResources(scope.threadId, { localFiles: [outside] }, 60_000)
  const pending = ['sftp_upload', 'sftp_download'].map(name =>
    run(name, { localPath: outside, remotePath: '/tmp/fixture' }, name))
  Date.now.mock.mockImplementation(() => now + 61_000)
  for (const name of ['sftp_upload', 'sftp_download']) assert.ok(gate.decide(name, 'approved', scope))
  for (const result of await Promise.all(pending)) assert.equal(result.ok, false)
  assert.deepEqual(calls, [])
})
