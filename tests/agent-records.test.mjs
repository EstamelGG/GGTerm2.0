import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('agent host records preserve default selection and exclude credentials from summaries', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const executor = new AgentToolExecutor({
    db, initialHosts: [], localDirs: [], localFiles: [], threadId: 'test',
    approvalPolicy: 'full-auto', approvalGate: new ApprovalGate(), upsertPart: () => {}
  })
  const tools = createAgentTools(executor)
  const result = await tools.create_host.execute({
    alias: ' test ', hostname: ' example.invalid ', reason: 'test',
    accounts: [
      { id: 'a', username: 'one', authMethod: 'password', password: 'fixture-password' },
      { id: 'b', username: 'two', authMethod: 'key', privateKey: 'fixture-key', isDefault: true },
      { id: 'c', username: 'three', authMethod: 'key', isDefault: true }
    ],
    addresses: [{ id: 'address', hostname: 'example.invalid' }]
  }, { toolCallId: 'create' })
  assert.equal(result.ok, true)
  assert.equal(result.host.alias, 'test')
  assert.equal(result.host.defaultAddressId, 'address')
  assert.equal(result.host.defaultAccountId, 'b')
  assert.equal(result.host.authorized, false)
  assert.doesNotMatch(JSON.stringify(result), /fixture-password|fixture-key/)
  const [host] = db.listHosts()
  assert.deepEqual(host.accounts.map(account => account.isDefault), [false, true, false])
  assert.equal(host.accounts[0].password, 'fixture-password')
  assert.equal(host.accounts[1].privateKey, 'fixture-key')
  assert.equal(host.port, 22)
})
