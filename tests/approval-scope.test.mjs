import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const scope = { threadId: 'a', messageId: 'm' }

async function fixture(t) {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const gate = new ApprovalGate()
  const parts = []
  const audits = []
  const executions = []
  const executor = overrides => new AgentToolExecutor({
    ...scope, approvalPolicy: 'confirm-all', approvalGate: gate,
    initialHosts: [], localDirs: [], localFiles: [],
    upsertPart: part => parts.push(part),
    onAuditUpdate: entry => audits.push(entry),
    ...overrides
  })
  const call = (agent, overrides = {}) => agent.runGated({
    toolCallId: 'call', toolName: 'list_projects', category: 'readonly',
    hostAlias: '本机', action: '读取项目', reason: '测试',
    execute: async () => {
      executions.push(agent)
      return { ok: true, count: 1 }
    },
    ...overrides
  })
  t.after(() => gate.rejectAllPending())
  return { gate, parts, audits, executions, executor, call }
}

test('approval decisions with repeated provider IDs stay in their own thread and message', async t => {
  const { gate, executor, call, executions } = await fixture(t)
  const otherThread = { ...scope, threadId: 'b' }
  const otherMessage = { ...scope, messageId: 'n' }
  const first = executor(scope)
  const second = executor(otherThread)
  const third = executor(otherMessage)
  const pending = [call(first), call(second), call(third)]
  assert.equal(gate.decide('call', 'approved', undefined), null)
  assert.ok(gate.decide('call', 'approved', otherThread))
  assert.equal(gate.getCachedDecision('call', scope), undefined)
  assert.equal(gate.getCachedDecision('call', otherThread), 'approved')
  assert.equal(gate.approvePending(scope), 1)
  assert.ok(gate.decide('call', 'rejected', otherMessage, '稍后处理'))
  const results = await Promise.all(pending)
  assert.deepEqual(results.map(r => r.ok), [true, true, false])
  assert.match(results[2].error, /稍后处理/)
  assert.deepEqual(executions, [second, first])
  gate.finishRun(otherThread)
  assert.equal(gate.getCachedDecision('call', otherThread), undefined)
  assert.equal(gate.getCachedDecision('call', scope), 'approved')
  gate.clearThread(scope.threadId)
  assert.equal(gate.getCachedDecision('call', otherMessage), undefined)
})

test('child turns with the same provider ID keep distinct approvals, audit IDs and lifetimes', async t => {
  const { gate, parts, audits, executor, call, executions } = await fixture(t)
  const a = executor({ runId: 'child-a' })
  const b = executor({ runId: 'child-b' })
  const c = executor()
  const pending = [call(a), call(b), call(c)]
  const ids = parts.map(p => p.toolCallId)
  assert.equal(new Set(ids).size, 3)
  assert.deepEqual(audits.map(log => log.toolCallId), ids)
  gate.finishRun(scope)
  assert.equal(gate.isActive(ids[2], scope), false)
  assert.equal(gate.isActive(ids[0], scope), true)
  assert.ok(gate.decide(ids[0], 'approved', scope))
  assert.ok(gate.decide(ids[1], 'rejected', scope))
  const results = await Promise.all(pending)
  assert.deepEqual(results.map(r => r.ok), [true, false, false])
  assert.deepEqual(executions, [a])
  gate.finishRun({ ...scope, runId: 'child-a' })
  assert.equal(gate.getCachedDecision(ids[0], scope), undefined)
  assert.equal(gate.getCachedDecision(ids[1], scope), 'rejected')
})

test('identical retries share one decision and execution, ID reuse cannot authorize a different action', async t => {
  const { gate, parts, executor, call, executions } = await fixture(t)
  const agent = executor()
  const one = call(agent)
  const two = call(agent)
  assert.equal(parts.length, 1)
  assert.ok(gate.decide('call', 'approved', scope))
  assert.deepEqual(await one, await two)
  assert.deepEqual(await call(agent), { ok: true, count: 1 })
  for (const change of [
    { hostId: 'another' }, { toolName: 'other' }, { action: '其他操作' },
    { commandText: 'other' }, { execSessionId: 'new' }, { forceApproval: true }
  ]) {
    assert.equal((await call(agent, change)).ok, false)
  }
  assert.equal(executions.length, 1)
  const rejected = call(agent, { toolCallId: 'no' })
  assert.ok(gate.decide('no', 'rejected', scope, '不要执行'))
  assert.deepEqual(await call(agent, { toolCallId: 'no' }), await rejected)
  assert.equal(executions.length, 1)
})

test('cancellation after approval but before dispatch prevents execution and keeps other calls pending', async t => {
  const { gate, executor, call, executions } = await fixture(t)
  const controller = new AbortController()
  const agent = executor({ abortSignal: controller.signal })
  const approved = call(agent)
  const waiting = call(agent, { toolCallId: 'abort' })
  const other = call(executor({ threadId: 'b' }))
  assert.ok(gate.decide('call', 'approved', scope))
  controller.abort()
  assert.equal((await approved).ok, false)
  assert.equal((await waiting).ok, false)
  assert.equal(gate.isActive('call', scope), false)
  assert.equal(gate.isActive('call', { ...scope, threadId: 'b' }), true)
  gate.rejectAllPending()
  assert.equal((await other).ok, false)
  assert.equal(executions.length, 0)
})

test('runtime keeps each live approval policy local and rejects stale or forced approvals', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-approval-'))
  app.getPath = () => dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  const runtime = new AgentRuntime(db, {}, {})
  const gate = runtime.approvalGate
  const release = Promise.withResolvers()
  const original = runtime.createAgent.bind(runtime)
  const ready = new Map()
  runtime.createAgent = params => {
    const agent = original({ ...params, onToolsPrepared(tools, executor) {
      params.onToolsPrepared?.(tools, executor)
      ready.get(params.threadId).resolve(tools)
    } })
    agent.stream = async () => {
      await release.promise
      return { fullStream: (async function* () {
        yield { type: 'text-delta', id: 'text', text: 'ok' }
      })() }
    }
    return agent
  }
  const runs = []
  t.after(async () => {
    release.resolve()
    await Promise.allSettled(runs)
    runtime.dispose()
    db.close()
  })
  const launch = (threadId, approvalPolicy) => {
    db.insertThread(createThreadRecord(threadId, {
      title: threadId, projectId: null, localDirs: [], localFiles: [], hostIds: []
    }, db.getSettings()))
    const startup = Promise.withResolvers()
    ready.set(threadId, startup)
    runs.push(runtime.run({
      threadId, messageId: 'm-' + threadId, approvalPolicy,
      config: { baseURL: 'https://example.invalid', modelId: 'test', apiKey: 'fixture' },
      history: [], localDirs: [dir], localFiles: [], hosts: [],
      onPartUpdate() {}, onDelta() {}, onFailure() { startup.reject(new Error('setup failed')) }
    }))
    return startup.promise
  }
  const a = await launch('a', 'confirm-all')
  const b = await launch('b', 'full-auto')
  const strict = { threadId: 'a', messageId: 'm-a' }
  const loose = { threadId: 'b', messageId: 'm-b' }
  const pending = a.list_hosts.execute({}, { toolCallId: 'call' })
  assert.equal(gate.isActive('call', strict), true)
  assert.equal((await b.list_hosts.execute({}, { toolCallId: 'call' })).ok, true)
  assert.equal(runtime.updateApprovalPolicy('a', 'm-b', 'full-auto'), false)
  assert.equal(runtime.updateApprovalPolicy('b', 'm-b', 'confirm-all'), true)
  const other = b.list_hosts.execute({}, { toolCallId: 'next' })
  const forced = gate.waitForDecision({ ...strict, toolCallId: 'forced', forceApproval: true })
  assert.equal(runtime.updateApprovalPolicy('a', 'm-a', 'full-auto'), true)
  assert.equal((await pending).ok, true)
  assert.equal(gate.isActive('forced', strict), true)
  assert.equal(gate.isActive('next', loose), true)
  assert.ok(gate.decide('next', 'rejected', loose))
  assert.equal((await other).ok, false)
  release.resolve()
  await Promise.all(runs)
  assert.equal((await forced).decision, 'rejected')
  assert.equal(runtime.updateApprovalPolicy('a', 'm-a', 'full-auto'), false)
  assert.equal(gate.getCachedDecision('call', strict), undefined)
  assert.equal((await a.list_hosts.execute({}, { toolCallId: 'stale' })).ok, false)
})

test('real subagent turns inherit their parent policy and retain their own approval after parent cleanup', async t => {
  const { ToolLoopAgent } = await import('ai')
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-child-approval-'))
  app.getPath = () => dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { SubAgentManager } = await load('/src/main/agent/subagent-manager.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const gate = new ApprovalGate()
  const runs = new Map()
  const manager = new SubAgentManager({
    getSettings: () => ({}), listHosts: () => [], listFolders: () => [], getThread: () => null,
    upsertSubAgent: run => runs.set(run.id, run), listSubAgents: () => [...runs.values()]
  })
  t.after(() => manager.disposeAll())
  const ready = Promise.withResolvers()
  const parts = []
  const outcomes = []
  t.mock.method(ToolLoopAgent.prototype, 'generate', async function () {
    const result = this.tools.list_hosts.execute({}, { toolCallId: 'repeated-provider-id' })
    if (runs.size === 2) ready.resolve()
    outcomes.push(await result)
    return { text: 'finished' }
  })
  const parent = {
    ...scope, approvalGate: gate, approvalPolicy: 'full-auto', getApprovalPolicy: () => 'confirm-all',
    hosts: [], localDirs: [dir], localFiles: [], sshManager: {}, localShellManager: {},
    modelDefaults: { baseURL: 'https://example.invalid', modelId: 'fixture', apiKey: 'fixture' },
    onAuditUpdate() {},
    upsertParentPart(part) {
      if (part.type === 'approval-request' && part.status === 'pending') parts.push(part)
    }
  }
  const spawn = title => manager.spawn(parent, { title, task: 'test', mode: 'background' })
  const a = await spawn('one')
  const b = await spawn('two')
  const waiting = manager.waitForSubAgents(scope.threadId, [a.runId, b.runId])
  await ready.promise
  assert.equal(parts.length, 2)
  assert.notEqual(parts[0].toolCallId, parts[1].toolCallId)
  gate.finishRun(scope)
  assert.ok(gate.decide(parts[0].toolCallId, 'approved', scope))
  assert.ok(gate.decide(parts[1].toolCallId, 'rejected', scope))
  await waiting
  assert.deepEqual(outcomes.map(result => result.ok).sort(), [false, true])
  for (const part of parts) {
    assert.equal(gate.isActive(part.toolCallId, scope), false)
    assert.equal(gate.getCachedDecision(part.toolCallId, scope), undefined)
  }
})
