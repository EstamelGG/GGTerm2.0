import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('thread title generation rejects inability responses and falls back to the user question', async (t) => {
  const load = await loadModules(t)
  const {
    deriveFallbackThreadTitle,
    isThreadTitleGenerationFailure,
    normalizeThreadTitle
  } = await load('/src/main/agent/thread-title.ts')

  for (const text of [
    '无法生成标题，内容不足',
    '无法生成有效标题',
    '内容不足，无法生成标题',
    '无实质内容的单字符输入',
    '很抱歉，无法根据当前内容生成标题',
    'Unable to generate a title'
  ]) {
    assert.equal(isThreadTitleGenerationFailure(text), true, text)
    assert.equal(normalizeThreadTitle(text), null, text)
  }

  assert.equal(isThreadTitleGenerationFailure('无法生成标题的排查'), false)
  assert.equal(normalizeThreadTitle('无法生成标题的排查'), '无法生成标题的排查')
  assert.equal(isThreadTitleGenerationFailure('无实质内容分析'), false)
  assert.equal(normalizeThreadTitle('检查内核版本'), '检查内核版本')

  assert.equal(
    deriveFallbackThreadTitle([
      { role: 'assistant', content: '你好' },
      { role: 'user', content: '检查内核版本' },
      { role: 'user', content: '检查 CPU 核心数' }
    ]),
    '检查内核版本'
  )
  assert.equal(deriveFallbackThreadTitle([{ role: 'user', content: '1' }]), '1')
  assert.equal(
    deriveFallbackThreadTitle([{ role: 'user', content: '/host 检查内核版本' }]),
    '检查内核版本'
  )
  assert.equal(deriveFallbackThreadTitle([{ role: 'user', content: '   ' }]), null)
  assert.equal(deriveFallbackThreadTitle([]), null)
})
