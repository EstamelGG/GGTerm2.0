import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('composer prediction keeps the full latest assistant final reply under budget', async (t) => {
  const load = await loadModules(t)
  const { buildComposerPredictionHistory } = await load('/src/main/agent/composer-prediction.ts')

  const latestReply = [
    '关键线索：postgresql.conf 第 129 行覆盖了 shared_buffers。',
    `中间分析：${'甲'.repeat(3000)}MIDDLE_SENTINEL${'乙'.repeat(500)}`,
    '## 下一步',
    '要不要我先把这个调查结论补进工作区那份方案文档里（只更新文档，不动服务器）？'
  ].join('\n')

  const history = buildComposerPredictionHistory([
    { role: 'assistant', content: latestReply }
  ])

  assert.equal(history.length, 1)
  assert.ok(history[0].content.length > 1200)
  assert.equal(history[0].content, latestReply.trim())
  assert.match(history[0].content, /MIDDLE_SENTINEL/)
  assert.match(history[0].content, /要不要我先把这个调查结论补进工作区那份方案文档里/)
})

test('composer prediction trims older long messages to head and tail and respects the total budget', async (t) => {
  const load = await loadModules(t)
  const { buildComposerPredictionHistory } = await load('/src/main/agent/composer-prediction.ts')

  const olderReply = `开头线索：${'甲'.repeat(3000)}OLD_MIDDLE${'乙'.repeat(3000)}结尾约定`
  const history = buildComposerPredictionHistory([
    { role: 'assistant', content: olderReply },
    { role: 'user', content: '先只做调查' },
    { role: 'assistant', content: '最新结论：先补文档。' }
  ])

  assert.equal(history.length, 3)
  const olderContent = history[0].content
  assert.ok(olderContent.length <= 2000)
  assert.match(olderContent, /^开头线索/)
  assert.match(olderContent, /结尾约定$/)
  assert.match(olderContent, /…/)
  assert.doesNotMatch(olderContent, /OLD_MIDDLE/)

  const longHistory = buildComposerPredictionHistory([
    ...Array.from({ length: 7 }, () => ({ role: 'assistant', content: '旧'.repeat(2500) })),
    { role: 'assistant', content: '新'.repeat(8000) }
  ])
  assert.ok(longHistory.reduce((total, message) => total + message.content.length, 0) <= 16000)
  assert.equal(longHistory.at(-1).content, '新'.repeat(8000))
})

test('composer prediction extracts the closing question and rejects assistant echoes', async (t) => {
  const load = await loadModules(t)
  const {
    extractComposerClosingPrompt,
    normalizeComposerPrediction
  } = await load('/src/main/agent/composer-prediction.ts')

  const assistantReply = [
    '调查完成。',
    '',
    '## 下一步',
    '我现在没有再动任何东西。要不要我先把这个调查结论补进工作区那份方案文档里（只更新文档，不动服务器）？'
  ].join('\n')
  const closing = extractComposerClosingPrompt(assistantReply)
  assert.equal(
    closing,
    '要不要我先把这个调查结论补进工作区那份方案文档里（只更新文档，不动服务器）？'
  )

  assert.equal(
    normalizeComposerPrediction('建议回复：好，先补进文档', assistantReply),
    '好，先补进文档'
  )
  assert.equal(normalizeComposerPrediction(closing, assistantReply), null)
  assert.equal(normalizeComposerPrediction('先补进文档', '要不要先补进文档？'), '先补进文档')
  assert.equal(normalizeComposerPrediction('[NONE]', assistantReply), null)
  assert.equal(
    normalizeComposerPrediction('assistant: 先安排 205 的最小试验', assistantReply),
    '先安排 205 的最小试验'
  )
})

test('composer prediction uses the final assistant text part instead of earlier progress updates', async (t) => {
  const load = await loadModules(t)
  const { selectComposerPredictionText } = await load('/src/main/agent/composer-prediction.ts')

  assert.equal(
    selectComposerPredictionText('assistant', ['先说明调查进度', '  ', '最终结论：先补文档']),
    '最终结论：先补文档'
  )
  assert.equal(
    selectComposerPredictionText('assistant', ['只有一条进度说明', '   ']),
    '只有一条进度说明'
  )
  assert.equal(
    selectComposerPredictionText('user', ['第一行', ' 第二行 ']),
    '第一行\n第二行'
  )
})

test('composer prediction only sends the latest eight non-empty messages', async (t) => {
  const load = await loadModules(t)
  const { buildComposerPredictionHistory } = await load('/src/main/agent/composer-prediction.ts')

  const messages = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `消息-${index}`
  }))
  messages.splice(4, 0, { role: 'user', content: '   ' })

  const history = buildComposerPredictionHistory(messages)

  assert.equal(history.length, 8)
  assert.equal(history[0].content, '消息-2')
  assert.equal(history.at(-1).content, '消息-9')
})

test('composer prediction picks a fast model only on the same endpoint and uses its lowest effort', async (t) => {
  const load = await loadModules(t)
  const { findFastPredictionModelPreset } = await load('/src/main/agent/composer-prediction.ts')
  const { resolveFastReasoningEffortForModel } = await load('/src/shared/reasoning-effort.ts')

  const preset = (id, label, modelId, baseURL) => ({
    id,
    label,
    modelId,
    baseURL,
    providerName: 'test',
    contextWindow: 128000
  })
  const presets = [
    preset('remote:deepseek-pro', 'DeepSeek V4 Pro', 'deepseek-v4-pro', 'https://api.deepseek.com/v1/'),
    preset('remote:deepseek-flash', 'DeepSeek V4 Flash', 'deepseek-v4-flash', 'https://api.deepseek.com/v1'),
    preset('remote:other-mini', 'Other Mini', 'other-mini', 'https://other.example/v1')
  ]
  const current = { modelId: 'deepseek-v4-pro', baseURL: 'https://api.deepseek.com/v1' }

  assert.equal(
    findFastPredictionModelPreset(presets, current, 'https://api.deepseek.com/v1')?.id,
    'remote:deepseek-flash'
  )
  assert.equal(
    findFastPredictionModelPreset(
      [presets[2]],
      current,
      'https://api.deepseek.com/v1'
    ),
    null
  )

  assert.equal(
    resolveFastReasoningEffortForModel({ reasoningEfforts: ['none', 'low', 'high'] }),
    'none'
  )
  assert.equal(
    resolveFastReasoningEffortForModel({ reasoningEfforts: ['medium', 'high'] }),
    'medium'
  )
  assert.equal(resolveFastReasoningEffortForModel({}), 'default')
})
