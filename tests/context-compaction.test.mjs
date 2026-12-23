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
