import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('parallel approvals keep rejection reasons scoped to the correct tool and audit record', async t => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const approvalGate = new ApprovalGate()
  const scope = { threadId: 'thread', messageId: 'message' }
  const parts = []
  const audits = []
  const executed = []
  const executor = new AgentToolExecutor({
    ...scope, approvalGate, approvalPolicy: 'confirm-all',
    initialHosts: [], localDirs: [], localFiles: [],
    upsertPart: part => parts.push(part),
    onAuditUpdate: entry => audits.push(entry)
  })
  const run = toolCallId => executor.runGated({
    toolCallId, toolName: 'list_projects', category: 'readonly', hostAlias: '本机',
    action: '读取项目', reason: '原始操作理由',
    execute: async () => {
      executed.push(toolCallId)
      return { ok: true }
    }
  })
  const pending = ['one', 'two', 'three'].map(run)
  assert.equal(approvalGate.decide('one', 'rejected', { ...scope, threadId: 'other' }, 'wrong'), null)
  approvalGate.decide('two', 'rejected', scope, '  \n ')
  approvalGate.decide('three', 'approved', scope, 'ignored')
  approvalGate.decide('one', 'rejected', scope, '  请使用已有记录  ')
  assert.equal(approvalGate.decide('one', 'approved', scope), null)
  const [first, second, approved] = await Promise.all(pending)
  assert.deepEqual(executed, ['three'])
  assert.equal(approved.ok, true)
  assert.equal(first.error, '用户已拒绝执行该操作。拒绝原因：请使用已有记录')
  assert.equal(second.error, '用户已拒绝执行该操作')
  for (const [toolCallId, outcome] of [['one', first], ['two', second]]) {
    const part = parts.findLast(item => item.toolCallId === toolCallId)
    assert.equal(part.status, 'rejected')
    assert.equal(part.reason, '原始操作理由')
    assert.equal(part.resultSummary, outcome.error)
    assert.equal(audits.findLast(item => item.toolCallId === toolCallId).outputPreview, outcome.error)
  }
  assert.doesNotMatch(JSON.stringify([parts, audits]), /ignored|wrong/)
})

test('a stopped approval has no user reason and cannot be decided afterwards', async t => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const gate = new ApprovalGate()
  const controller = new AbortController()
  const waiting = gate.waitForDecision({ toolCallId: 'cancelled' }, controller.signal)
  controller.abort()
  assert.deepEqual(await waiting, { decision: 'rejected' })
  assert.equal(gate.decide('cancelled', 'rejected', undefined, 'late'), null)
})
