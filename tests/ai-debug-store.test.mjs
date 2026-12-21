import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AiDebugStore,
  normalizeAiDebugUsage
} from '../src/main/agent/ai-debug-store.ts'

test('stores model rounds, truncates huge payloads, and filters by thread', () => {
  const store = new AiDebugStore()
  const started = store.startRound({
    threadId: 'thread-a',
    messageId: 'message-a',
    kind: 'model',
    stepNumber: 1,
    modelId: 'model-x',
    instructions: 'x'.repeat(40_000),
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'user', content: { type: 'image', mediaType: 'image/png', image: 'a'.repeat(5000) } }
    ],
    activeTools: ['exec_command', 'browser_inspect']
  })
  store.updateRound(started.id, {
    status: 'completed',
    text: 'final answer',
    usage: {
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      inputTokenDetails: { cacheReadTokens: 20 },
      outputTokenDetails: { reasoningTokens: 10 }
    },
    finishReason: 'stop',
    toolCalls: [
      { toolCallId: 't1', toolName: 'exec_command', input: { command: 'uptime' } }
    ],
    toolResults: [
      { toolCallId: 't1', toolName: 'exec_command', output: { ok: true } }
    ]
  })
  store.startRound({ threadId: 'thread-b', kind: 'judge' })

  const summaries = store.listSummaries('thread-a')
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].status, 'completed')
  assert.equal(summaries[0].preview, 'final answer')
  assert.equal(summaries[0].toolCallCount, 1)
  assert.equal(summaries[0].toolResultCount, 1)
  assert.deepEqual(summaries[0].usage, {
    inputTokens: 120,
    outputTokens: 30,
    totalTokens: 150,
    reasoningTokens: 10,
    cachedInputTokens: 20
  })

  const full = store.getRound(started.id)
  assert.ok(full.instructions.includes('已截断'))
  assert.ok(full.messages[1].content.image.includes('image/png'))
  assert.ok(!full.messages[1].content.image.includes('aaaa'))

  assert.equal(store.listSummaries().length, 2)
  store.clear('thread-a')
  assert.equal(store.listSummaries().length, 1)
  assert.equal(store.listSummaries()[0].threadId, 'thread-b')
})

test('records judge parse failures with raw output for debugging', () => {
  const store = new AiDebugStore()
  const judge = store.startRound({
    threadId: 'thread-a',
    kind: 'judge',
    judge: {
      toolName: 'browser_click',
      action: '点击网页元素 「on」',
      reason: '勾选开机连接',
      category: 'mutation'
    }
  })
  store.updateRound(judge.id, {
    status: 'completed',
    judge: { rawOutput: 'not valid json', parsed: null, parseFailed: true }
  })
  const summary = store.listSummaries('thread-a')[0]
  assert.equal(summary.judgeParseFailed, true)
  assert.match(summary.preview, /解析失败/)
  assert.equal(store.getRound(judge.id).judge.rawOutput, 'not valid json')
})

test('normalizes missing usage fields safely', () => {
  assert.equal(normalizeAiDebugUsage(null), undefined)
  assert.deepEqual(normalizeAiDebugUsage({ inputTokens: 10 }), { inputTokens: 10 })
})
