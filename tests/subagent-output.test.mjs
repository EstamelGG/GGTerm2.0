import assert from 'node:assert/strict'
import test from 'node:test'
import { generateText, stepCountIs } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { loadModules } from './load-modules.mjs'

const steps = Array.from({ length: 24 }, (_, index) => ({
  id: 'step-' + index, label: 'test', status: 'done',
  trace: { kind: 'execution', part: {
    id: 'badge-' + index, type: 'execution-badge', hostId: 'host', hostAlias: 'test',
    command: 'mock', status: 'completed', liveOutput: 'raw-output'.repeat(1200)
  }}
}))
const child = {
  id: 'child', threadId: 'thread', title: 'demo', hostId: 'host', hostAlias: 'test',
  status: 'completed', resultSummary: 'done', steps, startedAt: 1, updatedAt: 2,
  messages: [{ id: 'msg', from: 'parent', kind: 'task', content: 'PRIVATE TASK TEXT' }]
}

async function setup(t, runs = [child]) {
  const load = await loadModules(t)
  const { SubAgentManager } = await load('/src/main/agent/subagent-manager.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { ModelTranscriptCollector } = await load('/src/main/agent/model-transcript.ts')
  const manager = new SubAgentManager({ listSubAgents: () => runs })
  const tools = createAgentTools(new AgentToolExecutor({
    threadId: 'thread', messageId: 'message', initialHosts: [], localDirs: [],
    localFiles: [], subAgentManager: manager, upsertPart() {}
  }))
  const collect = async (toolName, input, output) => {
    const call = { toolName, toolCallId: 'call', input }
    const collector = new ModelTranscriptCollector({
      resolveToolOutput: args => tools[toolName].toModelOutput?.(args)
    })
    collector.addToolCall(call)
    await collector.addToolResult({ ...call, output })
    return collector.finalize()[1].content[0].output
  }
  const query = async (toolName, input = {}) =>
    collect(toolName, input, await tools[toolName].execute(input))
  return { manager, tools, collect, query }
}

async function nextModelStep(tools, toolName, input) {
  let message
  const model = new MockLanguageModelV4({ doGenerate: async options => {
    message = options.prompt.find(item => item.role === 'tool')
    return {
      content: message
        ? [{ type: 'text', text: 'OK' }]
        : [{ type: 'tool-call', toolCallId: 'call', toolName, input: JSON.stringify(input) }],
      finishReason: { unified: message ? 'stop' : 'tool-calls' },
      usage: { inputTokens: { total: 30 }, outputTokens: { total: 5 } }, warnings: []
    }
  } })
  await generateText({ model, prompt: 'fixture', tools, stopWhen: stepCountIs(2) })
  return message
}

test('list and wait send bounded model results identical to their persisted transcripts', async t => {
  const { tools, query, manager } = await setup(t)
  for (const [name, input] of [
    ['list_subagents', {}],
    ['wait_subagents', {}],
    ['wait_subagents', { runIds: ['child'] }]
  ]) {
    const message = await nextModelStep(tools, name, input)
    t.diagnostic(`${name}(${JSON.stringify(input)}) serialized ${JSON.stringify(message).length} characters`)
    assert.ok(JSON.stringify(message).length <= 4096)
    assert.doesNotMatch(JSON.stringify(message), /liveOutput|raw-output|PRIVATE TASK TEXT/)
    const persisted = await query(name, input)
    assert.deepEqual(message.content[0].output, persisted)
    if (name === 'wait_subagents' && !input.runIds) {
      assert.deepEqual(persisted.value.runs, [])
    } else {
      assert.equal(persisted.value.runs[0].runId, 'child')
      assert.equal(persisted.value.runs[0].result, 'done')
      assert.equal(persisted.value.runs[0].lastTraceStepId, 'step-23')
    }
  }
  const evidence = manager.listRuns('thread')[0].steps
  assert.equal(evidence.length, 24)
  assert.equal(evidence.at(-1).trace.part.liveOutput.length, 12000)
})

test('default wait reports just the runs active at the time of the request', async t => {
  const active = { ...child, id: 'active', status: 'running' }
  const { manager } = await setup(t, [child, active])
  const done = Promise.withResolvers()
  const session = { run: active, activePromise: done.promise }
  manager.sessions.set(active.id, session)
  const waiting = manager.waitForSubAgents('thread')
  active.status = 'completed'
  session.activePromise = null
  done.resolve()
  assert.deepEqual((await waiting).runs.map(run => run.runId), ['active'])
  assert.deepEqual((await manager.waitForSubAgents('thread')).runs, [])
  assert.deepEqual((await manager.waitForSubAgents('unrelated', ['child'])).runs, [])
})

test('spawn, message and stop do not leak traces, keep questions and report failures', async t => {
  const { collect } = await setup(t)
  for (const name of ['spawn_subagent', 'message_subagent', 'stop_subagent']) {
    const question = await collect(name, {}, {
      ...child, runId: child.id, ok: true, status: 'paused',
      needsParentReply: true, result: 'which host?'
    })
    assert.equal(question.value.question, 'which host?')
    assert.equal(question.value.needsParentReply, true)
    assert.doesNotMatch(JSON.stringify(question), /liveOutput|raw-output|PRIVATE TASK TEXT/)
    const failure = await collect(name, {}, { ok: false, error: 'failure' })
    assert.deepEqual(failure.value, { ok: false, error: 'failure' })
  }
})

test('long results and multiple children can be read page by page without mixing threads', async t => {
  const text = 'line\n"\t😀'.repeat(900)
  const runs = [
    { ...child, resultSummary: text },
    { ...child, threadId: 'other', id: 'private' },
    ...Array.from({ length: 40 }, (_, i) => ({ ...child, id: String(i) }))
  ]
  const { query } = await setup(t, runs)
  const ids = []
  let offset = 0
  do {
    const page = await query('list_subagents', { offset })
    assert.ok(JSON.stringify(page).length < 3800)
    ids.push(...page.value.runs.map(run => run.runId))
    assert.ok(!page.value.nextOffset || page.value.nextOffset > offset)
    offset = page.value.nextOffset
  } while (offset)
  assert.deepEqual(ids, runs.filter(run => run.threadId === 'thread').map(run => run.id))
  let resultOffset = 0
  let joined = ''
  do {
    const page = await query('list_subagents', { runIds: ['child'], resultOffset })
    assert.ok(JSON.stringify(page).length < 3800)
    const run = page.value.runs[0]
    joined += run.result
    assert.ok(!run.nextResultOffset || run.nextResultOffset > resultOffset)
    resultOffset = run.nextResultOffset
  } while (resultOffset)
  assert.equal(joined, text)
})

test('parent inbox limits duplicate tool content while preserving manual user messages', async t => {
  const load = await loadModules(t)
  const { formatSubAgentInbox } = await load('/src/main/agent/subagent-tools.ts')
  const notifications = Array.from({ length: 50 }, (_, index) => ({
    kind: index === 49 ? 'question' : 'result',
    runId: 'sub-' + String(index).padStart(8, '0'),
    content: 'x'.repeat(8000)
  }))
  const inbox = formatSubAgentInbox(notifications)
  assert.ok(inbox.length < 4096)
  assert.match(inbox, /需回复.*sub-00000049/)
  assert.match(inbox, /list_subagents/)
  const instruction = 'keep '.repeat(900)
  assert.ok(formatSubAgentInbox([
    { kind: 'user_interjection', runId: 'child', content: instruction }
  ]).includes(instruction))
})

test('waiting skips paused children and parent cancellation releases an outstanding wait', async t => {
  const paused = { ...child, status: 'paused' }
  const active = { ...child, id: 'active', status: 'running' }
  const { manager } = await setup(t, [paused, active])
  const pausedJob = Promise.withResolvers()
  manager.sessions.set(paused.id, { run: paused, activePromise: pausedJob.promise })
  const idleWait = manager.waitForSubAgents('thread')
  pausedJob.resolve()
  assert.deepEqual((await idleWait).runs, [])
  const activeJob = Promise.withResolvers()
  manager.sessions.set(active.id, { run: active, activePromise: activeJob.promise })
  const controller = new AbortController()
  const waiting = manager.waitForSubAgents('thread', undefined, 1000, controller.signal)
  controller.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  activeJob.resolve()
})
