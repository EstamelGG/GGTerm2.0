import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import ssh2 from 'ssh2'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { SshManager } = await loader.load('/src/main/ssh/ssh-manager.ts')
const { NO_SUCH_FILE, PERMISSION_DENIED, FAILURE } = ssh2.utils.sftp.STATUS_CODE
const missing = Object.assign(new Error('No such file'), { code: NO_SUCH_FILE })
const denied = Object.assign(new Error('Permission denied'), { code: PERMISSION_DENIED })
const generic = Object.assign(new Error('Failure'), { code: FAILURE })
const exists = Object.assign(new Error('Already exists'), { code: 'EEXIST' })
const file = { isDirectory: () => false }
const directory = { isDirectory: () => true }

async function runMkdir(path, recursive, statResponses, mkdirError) {
  const manager = new SshManager()
  const operations = []
  const sftp = {
    stat(target, callback) {
      operations.push('stat ' + target)
      const response = statResponses.shift()
      assert.ok(response, 'unexpected stat on ' + target)
      if (response instanceof Error) callback(response)
      else callback(undefined, response)
    },
    mkdir(target, callback) {
      operations.push('mkdir ' + target)
      callback(mkdirError)
    },
    end() { operations.push('end') }
  }
  manager.acquirePooledChain = async () => ({
    ok: true,
    lease: {
      targetClient: { sftp: callback => callback(null, sftp) },
      release: () => operations.push('release')
    }
  })
  const result = await manager.mkdir({}, path, recursive)
  assert.deepEqual(operations.splice(-2), ['end', 'release'])
  return { result, operations }
}

test('mkdir accepts an existing directory and rejects a regular file at the same path', async () => {
  for (const entry of [directory, file]) {
    const { result, operations } = await runMkdir('/dir', false, [entry])
    assert.deepEqual(operations, ['stat /dir'])
    assert.equal(result.ok, entry === directory)
    if (!result.ok) assert.match(result.error, /目标不是目录.*\/dir/)
  }
})

test('recursive mkdir stops at the first non-directory segment', async () => {
  const { result, operations } = await runMkdir('/a/b/c', true, [directory, file, missing])
  assert.equal(result.ok, false)
  assert.match(result.error, /目标不是目录.*\/a\/b/)
  assert.deepEqual(operations, ['stat /a', 'stat /a/b'])
})

test('mkdir never attempts a write after stat fails for reasons other than a missing path', async () => {
  for (const error of [denied, generic]) {
    const { result, operations } = await runMkdir('dir', true, [error])
    assert.deepEqual(operations, ['stat dir'])
    assert.equal(result.ok, false)
    if (error === denied) assert.equal(result.failure.code, 'permission_denied')
  }
})

test('mkdir creates missing segments and preserves a server refusal', async () => {
  const created = await runMkdir('a/b', true, [missing, missing])
  assert.deepEqual(created.operations, ['stat a', 'mkdir a', 'stat a/b', 'mkdir a/b'])
  assert.equal(created.result.ok, true)
  const refused = await runMkdir('a', false, [missing], denied)
  assert.equal(refused.result.ok, false)
  assert.equal(refused.result.failure.code, 'permission_denied')
  assert.deepEqual(refused.operations, ['stat a', 'mkdir a'])
})

test('mkdir checks the winner of a creation race, including ambiguous SFTP v3 failures', async () => {
  for (const error of [exists, generic]) {
    for (const entry of [directory, file, missing]) {
      const { result, operations } = await runMkdir('dir', true, [missing, entry], error)
      assert.deepEqual(operations, ['stat dir', 'mkdir dir', 'stat dir'])
      assert.equal(result.ok, entry === directory)
      if (entry === file) assert.match(result.error, /目标不是目录/)
      if (entry === missing) assert.equal(result.error, error.message)
    }
  }
})
