import assert from 'node:assert/strict'
import test from 'node:test'
import { MockLanguageModelV4 } from 'ai/test'
import { loadModules } from './load-modules.mjs'

const history = Array.from({ length: 7 }, (_, index) => ({
  id: String(index),
  role: index % 2 ? 'assistant' : 'user',
  parts: [{ type: 'text', id: String(index), text: 'turn-' + index + ' 内容'.repeat(100) }]
}))

async function setup(t) {
  const load = await loadModules(t)
  const { parseComposerInput } = await load('/src/shared/composer-directives.ts')
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const parts = []
  const summaries = []
  const controller = new AbortController()
  const prepare = (text, overrides = {}) => runtime.prepareModelMessages({
    history, contextWindow: 128, localDirs: [], localFiles: [], hosts: [],
    approvalPolicy: 'readonly-auto', config: { apiKey: 'fake' },
    abortSignal: controller.signal, onContextSummary: summary => summaries.push(summary),
    ...overrides
  }, new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop' },
      usage: { inputTokens: { total: 100 }, outputTokens: { total: 4 } },
      warnings: []
    })
  }), part => parts.push(part))
  return { parts, summaries, controller, prepare, parseComposerInput }
}

test('automatic compaction updates one row, preserves recent turns and reuses the summary', async t => {
  const { prepare, parts, summaries } = await setup(t)
  const { messages } = await prepare('saved summary')
  assert.deepEqual(parts.map(part => part.status), ['running', 'completed'])
  assert.equal(parts[0].id, parts[1].id)
  assert.equal(parts[1].manual, false)
  assert.ok(parts[1].afterTokens < parts[1].beforeTokens)
  assert.equal(summaries.length, 1)
  assert.match(messages[0].content, /saved summary/)
  assert.doesNotMatch(JSON.stringify(messages), /turn-0/)
  assert.match(messages.at(-1).content, /turn-6/)
  const again = await prepare('unused', { contextWindow: 128000, contextSummary: summaries[0] })
  assert.deepEqual(again.messages, messages)
  assert.equal(parts.length, 2)
})

test('manual compaction works below the threshold and skips insufficient history', async t => {
  const { prepare, parts, parseComposerInput } = await setup(t)
  const manual = { contextWindow: 128000, parsedDirective: parseComposerInput('/compact') }
  await prepare('unused', { ...manual, history: history.slice(0, 1) })
  assert.equal(parts.length, 0)
  await prepare('summary', manual)
  assert.deepEqual(parts.map(part => part.status), ['running', 'completed'])
  assert.equal(parts[1].manual, true)
})

test('an empty summary keeps the original history and reports failure', async t => {
  const { prepare, parts, summaries } = await setup(t)
  const { messages } = await prepare('  ')
  assert.deepEqual(parts.map(part => part.status), ['running', 'failed'])
  assert.match(parts[1].error, /模型未返回上下文摘要/)
  assert.match(messages[0].content, /turn-0/)
  assert.equal(summaries.length, 0)
})

test('cancelling compaction settles the running row without saving a summary', async t => {
  const { prepare, parts, summaries, controller } = await setup(t)
  const pending = prepare('unused')
  controller.abort()
  await assert.rejects(pending)
  assert.deepEqual(parts.map(part => part.status), ['running', 'stopped'])
  assert.equal(parts[0].id, parts[1].id)
  assert.equal(summaries.length, 0)
})

test('context compaction includes slash command instructions for earlier turns', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const commandHistory = [
    {
      id: 'u0',
      role: 'user',
      parts: [{ type: 'text', id: 'p0', text: '/home_pc' }]
    },
    ...history.slice(1)
  ]
  let capturedPrompt = ''
  await runtime.prepareModelMessages(
    {
      history: commandHistory,
      contextWindow: 128,
      localDirs: [],
      localFiles: [],
      hosts: [],
      approvalPolicy: 'readonly-auto',
      config: { apiKey: 'fake' },
      projectCommands: [
        {
          id: 'cmd-home-pc',
          command: 'home_pc',
          prompt: '检查家里电脑的在线状态、磁盘空间和关键服务。'
        }
      ]
    },
    new MockLanguageModelV4({
      doGenerate: async (options) => {
        capturedPrompt = JSON.stringify(options.prompt)
        return {
          content: [{ type: 'text', text: '压缩后的摘要' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 100 }, outputTokens: { total: 4 } },
          warnings: []
        }
      }
    }),
    () => {}
  )
  assert.match(capturedPrompt, /检查家里电脑的在线状态/)
})

test('automatic, reused and manual summaries preserve the first retained user message and images', async t => {
  const { prepare, summaries, parseComposerInput } = await setup(t)
  const withImages = history.map((message, index) => ({
    ...message,
    parts: [4, 6].includes(index)
      ? [...message.parts, {
          type: 'image', id: 'img-' + index, mediaType: 'image/png',
          name: 'file-' + index + '.png', data: index === 4 ? 'AQID' : 'BAUG'
        }]
      : message.parts
  }))
  const attachments = result => result.messages.flatMap(message =>
    Array.isArray(message.content)
      ? message.content.filter(part => part.type === 'file').map(part => part.data.data)
      : []
  )
  const automatic = await prepare('summary', { history: withImages })
  assert.deepEqual(attachments(automatic), ['AQID', 'BAUG'])
  assert.match(automatic.messages[0].content[0].text, /summary[\s\S]*turn-4[\s\S]*file-4\.png/)
  const reused = await prepare('unused', {
    history: withImages, contextWindow: 128000, contextSummary: summaries[0]
  })
  assert.deepEqual(reused.messages, automatic.messages)
  const manual = await prepare('manual', {
    history: withImages, contextWindow: 128000, parsedDirective: parseComposerInput('/compact')
  })
  assert.deepEqual(attachments(manual), ['BAUG'])
  assert.match(manual.messages[0].content[0].text, /manual[\s\S]*turn-6[\s\S]*file-6\.png/)
  assert.deepEqual(attachments(await prepare('', { history: withImages })), ['AQID', 'BAUG'])
  assert.deepEqual(summaries.map(summary => summary.compactedMessageCount), [4, 6])
})

test('short history counts dynamic scope, system, visible tools, image cost and output reserve', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text: 'summary' }], finishReason: { unified: 'stop' },
      usage: { inputTokens: { total: 50 }, outputTokens: { total: 2 } }, warnings: []
    }
  })
  const short = history.slice(0, 3)
  const params = {
    history: short, contextWindow: 8192, localDirs: [], localFiles: [], hosts: [],
    approvalPolicy: 'readonly-auto', config: { apiKey: 'test', modelId: 'one' }
  }
  const parts = []
  const prepare = (params, fixedInput = 0) => runtime.prepareModelMessages(
    params, model, part => parts.push(part), [], [], fixedInput
  )
  const plain = await prepare(params)
  const scoped = await prepare({ ...params, localDirs: ['a'.repeat(300)] }, 800)
  assert.ok(scoped.estimatedTokens > plain.estimatedTokens + 800)
  assert.equal(parts.length, 0)
  const withImages = [...short]
  withImages[2] = { ...short[2], parts: [...short[2].parts, {
    type: 'image', id: 'photo', mediaType: 'image/png', data: 'AQID'
  }] }
  await prepare({ ...params, history: withImages }, 4000)
  assert.deepEqual(parts.map(part => part.status), ['running', 'completed'])
  assert.equal(parts[1].compactedMessageCount, 2)
  const imageEstimate = (await prepare({ ...params, history: withImages })).estimatedTokens
  assert.ok(imageEstimate >= plain.estimatedTokens + 1024)
  assert.equal(parts[0].beforeTokens, imageEstimate + 4000)
  assert.ok(parts[0].beforeTokens < Math.floor(params.contextWindow * 0.78))
})

test('only context overflows retry with progressively smaller prefixes and commit once', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const params = {
    history, contextWindow: 128, localDirs: [], localFiles: [], hosts: [],
    approvalPolicy: 'readonly-auto', config: { apiKey: 'test', modelId: 'one' }
  }
  for (const [failure, attempts, succeeds] of [
    ['maximum context length exceeded', 3, true],
    ['context_length_exceeded', 3, false],
    ['invalid API key', 1, false]
  ]) {
    const chunks = [], parts = [], saved = []
    const model = new MockLanguageModelV4({ doGenerate: async options => {
      chunks.push((JSON.stringify(options.prompt).match(/turn-\d/g) ?? []).length)
      if (!succeeds || chunks.length < attempts) throw new Error(failure)
      return {
        content: [{ type: 'text', text: 'compact' }], finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 50 }, outputTokens: { total: 2 } }, warnings: []
      }
    } })
    const result = await runtime.prepareModelMessages({
      ...params, onContextSummary: summary => saved.push(summary)
    }, model, part => parts.push(part))
    assert.deepEqual(chunks, [4, 3, 2].slice(0, attempts))
    assert.equal(new Set(parts.map(part => part.id)).size, 1)
    assert.equal(saved.length, succeeds ? 1 : 0)
    if (succeeds) {
      assert.equal(saved[0].compactedMessageCount, 2)
      assert.equal(parts.at(-1).compactedMessageCount, 2)
      assert.match(result.messages[0].content, /compact[\s\S]*turn-2/)
    } else {
      assert.equal(parts.at(-1).status, 'failed')
      assert.match(result.messages[0].content, /turn-0/)
    }
  }
})

test('live step budget tracks tool discovery and ends a long tool chain without dropping user data', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const { estimateTextTokens } = await load('/src/shared/token-budget.ts')
  const { contextBudget } = await load('/src/main/agent/context-compactor.ts')
  const db = {
    getThread: () => null, listHosts: () => [],
    getThreadProjectScopeState: () => null, saveThreadProjectScopeState: () => {}
  }
  const runtime = new AgentRuntime(db, {}, {}, null, {
    hasRuns: () => false,
    drainParentInbox: () => [],
    listRuns: () => assert.fail('must not decode archived runs during tool selection')
  })
  const config = { modelId: 'one', baseURL: 'https://example.invalid', apiKey: 'test' }
  let initial
  const contextWindow = 64000
  const agent = runtime.createAgent({
    config, contextWindow, model: new MockLanguageModelV4(), maxSteps: 20,
    threadId: 'test', messageId: 'msg', approvalPolicy: 'confirm-all',
    getApprovalPolicy: () => 'confirm-all', hosts: [], localDirs: [], localFiles: [],
    userGoal: 'test', upsertPart() {}, onFirstStepEstimate: tokens => { initial = tokens }
  })
  const messages = [{ role: 'user', content: 'test' }]
  const prepare = (stepNumber, overrides = {}) => agent.settings.prepareStep({
    messages, steps: [], stepNumber, ...overrides
  })
  const first = await prepare(0)
  const tools = agent.tools
  const toolTokens = await runtime.budgets.estimateToolDefinitionTokens(tools, first.activeTools)
  const afterDiscovery = await runtime.budgets.estimateToolDefinitionTokens(
    tools, first.activeTools, new Set(['delete_thread'])
  )
  assert.ok(afterDiscovery > toolTokens)
  assert.ok(toolTokens > 0)
  const systemTokens = estimateTextTokens(agent.settings.instructions)
  assert.equal(initial, systemTokens + toolTokens + estimateTextTokens('test'))

  const stepMessages = [...messages, { role: 'tool', content: [{
    type: 'tool-result', toolName: 'probe', toolCallId: 'probe',
    output: { type: 'text', value: 'x'.repeat(Math.floor(3.8 * (
      contextWindow - systemTokens - toolTokens - contextBudget(contextWindow).outputReserve - 32
    ))) }
  }] }]
  const before = await prepare(1, { messages: stepMessages })
  assert.ok(before.activeTools.length > 0)
  const discovered = await prepare(2, {
    messages: stepMessages, steps: [{ toolResults: [{
      toolName: 'tool_search', output: { tools: [{ name: 'delete_thread' }] }
    }] }]
  })
  assert.deepEqual(discovered.activeTools, [])
  assert.equal(discovered.messages[0], messages[0])
  assert.match(discovered.messages.at(-1).content, /上下文/)
  assert.ok(discovered.maxOutputTokens > 0)
  await assert.rejects(prepare(3, {
    messages: [{ role: 'user', content: 'x'.repeat(300000) }]
  }), /上下文预算/)
})

test('usage calibration for one model does not affect another model or endpoint', async t => {
  const load = await loadModules(t)
  const { AgentBudgets } = await load('/src/main/agent/step-budget.ts')
  const budgets = new AgentBudgets()
  const first = { modelId: 'one', baseURL: 'https://example.invalid' }
  const a = budgets.compactorFor(first)
  a.recordProviderUsage(1000, 2000)
  assert.equal(budgets.compactorFor({ ...first }).estimateStep([], 1000), 1500)
  assert.equal(budgets.compactorFor({ ...first, modelId: 'two' }).estimateStep([], 1000), 1000)
  assert.equal(budgets.compactorFor({ ...first, baseURL: 'other' }).estimateStep([], 1000), 1000)
})

test('a truncated summary is never saved, even when the model returned partial content', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const summaries = [], parts = []
  const model = new MockLanguageModelV4({ doGenerate: {
    content: [{ type: 'text', text: 'partial summary' }], finishReason: { unified: 'length' },
    usage: { inputTokens: { total: 50 }, outputTokens: { total: 15 } }, warnings: []
  } })
  const result = await runtime.prepareModelMessages({
    history, contextWindow: 128, localDirs: [], localFiles: [], hosts: [],
    approvalPolicy: 'confirm-all', config: { apiKey: 'test' },
    onContextSummary: summary => summaries.push(summary)
  }, model, part => parts.push(part))
  assert.equal(summaries.length, 0)
  assert.equal(parts.at(-1).status, 'failed')
  assert.match(result.messages[0].content, /turn-0/)
  assert.doesNotMatch(JSON.stringify(result.messages), /partial summary/)
  assert.equal(model.doGenerateCalls.length, 3)
})
