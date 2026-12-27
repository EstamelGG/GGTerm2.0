import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ToolLoopAgent } from 'ai'
import { loadModules } from './load-modules.mjs'

async function fixture(t, generate) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-child-budget-'))
  app.getPath = () => dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { SubAgentManager } = await load('/src/main/agent/subagent-manager.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const models = [
    ['alpha', 64000], ['beta', 64000], ['small', 6000], ['tiny', 512]
  ].map(([id, contextWindow]) => ({
    id: 'preset-' + id, modelId: id, label: id, contextWindow, contextWindowSource: 'api'
  }))
  const runs = new Map()
  const manager = new SubAgentManager({
    getSettings: () => ({ discoveredModels: models, contextWindow: 128000 }),
    listHosts: () => [], listFolders: () => [], getThread: () => null,
    upsertSubAgent: run => runs.set(run.id, run), listSubAgents: () => [...runs.values()]
  })
  t.after(() => manager.disposeAll())
  const requests = []
  const parent = {
    threadId: 'child-budget', messageId: 'turn', approvalGate: new ApprovalGate(),
    approvalPolicy: 'full-auto', getApprovalPolicy: () => 'confirm-all',
    hosts: [], localDirs: [], localFiles: [], sshManager: {}, localShellManager: {},
    modelDefaults: {
      baseURL: 'https://example.invalid', modelId: 'parent', apiKey: 'fixture', contextWindow: 6000
    },
    onAuditUpdate() {},
    upsertParentPart(part) {
      if (part.type === 'approval-request' && part.status === 'pending') requests.push(part)
    }
  }
  t.mock.method(ToolLoopAgent.prototype, 'generate', async function ({ messages }) {
    const step = (stepNumber, extra = [], toolResults = []) => this.settings.prepareStep({
      messages: [...messages, ...extra], stepNumber, steps: stepNumber ? [{ toolResults }] : []
    })
    return generate({ step, tools: this.tools, parent, requests, messages })
  })
  const spawn = modelId => manager.spawn(parent, { title: 'test', task: 'check the scope', modelId })
  return { spawn, parent, manager, requests }
}

const longResult = length => ({
  role: 'tool', content: [{
    type: 'tool-result', toolName: 'probe', toolCallId: 'probe',
    output: { type: 'text', value: 'x'.repeat(length) }
  }]
})

test('child budgets use the actual preset, inherited window and explicit endpoint fallback', async t => {
  const seen = []
  const { spawn } = await fixture(t, async ({ step }) => {
    seen.push(await step(0))
    return { text: 'done' }
  })
  for (const id of ['alpha', 'preset-small', undefined, 'remote:custom', 'tiny']) {
    const result = await spawn(id)
    if (id === 'tiny') {
      assert.equal(result.status, 'failed')
      assert.match(result.error, /上下文预算/)
    } else assert.equal(result.ok, true, result.error)
  }
  assert.deepEqual(seen.map(entry => entry.activeTools.length > 0), [true, false, false, true])
  for (const entry of seen.slice(1, 3)) {
    assert.ok(entry.maxOutputTokens > 0 && entry.maxOutputTokens <= 1500)
    assert.match(entry.messages[0].content, /check the scope/)
    assert.match(entry.messages.at(-1).content, /上下文/)
  }
})

test('child step budget counts discovered schemas and long tool chains without discarding evidence', async t => {
  const { spawn } = await fixture(t, async ({ step, tools, messages }) => {
    tools.mcp_a_large = { ...tools.delete_thread, description: 'large definition '.repeat(5000) }
    const initial = await step(0)
    assert.ok(initial.activeTools.includes('tool_search'))
    const evidence = longResult(144000)
    const before = await step(1, [evidence])
    assert.ok(before.activeTools.length > 0)
    const discovery = [{ toolName: 'tool_search', output: { tools: [{ name: 'mcp_a_large' }] } }]
    for (const prepared of [await step(2, [evidence], discovery), await step(3, [evidence])]) {
      assert.deepEqual(prepared.activeTools, [])
      assert.equal(prepared.messages[0], messages[0])
      assert.equal(prepared.messages[1], evidence)
      assert.match(prepared.messages.at(-1).content, /上下文/)
      assert.ok(prepared.maxOutputTokens > 0 && prepared.maxOutputTokens <= 7680)
    }
    const final = await step(39)
    assert.deepEqual(final.activeTools, [])
    assert.match(final.messages.at(-1).content, /步数上限/)
    await assert.rejects(step(4, [longResult(300000)]), /上下文预算/)
    const screenshots = Array.from({ length: 64 }, () => ({ type: 'image', image: 'AA==' }))
    await assert.rejects(step(5, [{ role: 'user', content: screenshots }]), /上下文预算/)
    return { text: 'done' }
  })
  const result = await spawn('alpha')
  assert.equal(result.ok, true, result.error)
})

test('child usage calibration stays per model and normal calls still await parent approval', async t => {
  const { spawn, requests } = await fixture(t, async ({ step, tools, parent }) => {
    const first = await step(0)
    assert.ok(first.activeTools.includes('list_hosts'))
    const pending = tools.list_hosts.execute({}, { toolCallId: 'same-id' })
    const request = requests.at(-1)
    assert.ok(request)
    assert.ok(parent.approvalGate.decide(request.toolCallId, 'approved', parent))
    assert.equal((await pending).ok, true)
    await step(1, [longResult(148000)])
    return { text: 'done', steps: [{ usage: { inputTokens: 60000 } }] }
  })
  assert.equal((await spawn('alpha')).ok, true)
  const calibrated = await spawn('alpha')
  assert.equal(calibrated.status, 'failed')
  assert.match(calibrated.error, /上下文预算/)
  assert.equal((await spawn('beta')).ok, true)
  assert.equal(requests.length, 3)
})

test('a resumed child recalculates its budget after switching models and resets discovery', async t => {
  const visible = []
  const { spawn, manager, parent } = await fixture(t, async ({ step, tools }) => {
    tools.mcp_child_probe = { ...tools.delete_thread, description: 'schema'.repeat(45000) }
    visible.push((await step(0)).activeTools.length > 0)
    const after = await step(1, [], [{
      toolName: 'tool_search', output: { tools: [{ name: 'mcp_child_probe' }] }
    }])
    assert.deepEqual(after.activeTools, [])
    return { text: 'step complete' }
  })
  const initial = await spawn('alpha')
  assert.equal(initial.ok, true, initial.error)
  for (const modelId of ['small', 'alpha']) {
    const result = await manager.sendMessageToSubAgent(parent, {
      runId: initial.runId, modelId, message: 'continue with the selected model'
    })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.modelId, modelId)
  }
  assert.deepEqual(visible, [true, false, true])
})
