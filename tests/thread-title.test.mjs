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

test('slash command instructions are included in title summary and fallback input', async (t) => {
  const load = await loadModules(t)
  const {
    deriveThreadTitleFromPrompt,
    expandComposerCommandContext
  } = await load('/src/shared/composer-directives.ts')
  const {
    deriveFallbackThreadTitle,
    expandThreadTitleMessageContexts,
    isSlashCommandThreadTitle
  } = await load('/src/main/agent/thread-title.ts')

  const projectCommands = [
    {
      id: 'cmd-home-pc',
      command: 'home_pc',
      description: '家里电脑巡检',
      prompt: '检查家里电脑的在线状态、磁盘空间和关键服务，发现异常时给出处理建议。'
    }
  ]

  const expanded = expandComposerCommandContext('/home_pc', projectCommands)
  assert.match(expanded, /\/home_pc/)
  assert.match(expanded, /检查家里电脑的在线状态/)

  const withArgs = expandComposerCommandContext('/home_pc 只看磁盘', projectCommands)
  assert.match(withArgs, /检查家里电脑的在线状态/)
  assert.match(withArgs, /用户补充：只看磁盘/)

  assert.equal(expandComposerCommandContext('普通消息', projectCommands), '普通消息')
  assert.equal(
    deriveThreadTitleFromPrompt('/home_pc', [], [], projectCommands),
    '家里电脑巡检'
  )
  assert.equal(deriveThreadTitleFromPrompt('/inspect'), '资源巡检')
  assert.equal(
    deriveThreadTitleFromPrompt('/home_pc 只看磁盘', [], [], projectCommands),
    '只看磁盘'
  )
  assert.equal(
    deriveFallbackThreadTitle([{ role: 'user', content: '/home_pc' }], projectCommands),
    '家里电脑巡检'
  )
  assert.equal(isSlashCommandThreadTitle('/home_pc', projectCommands), true)
  assert.equal(isSlashCommandThreadTitle('/missing', projectCommands), false)

  const summaryMessages = expandThreadTitleMessageContexts(
    [
      { role: 'user', content: '/home_pc' },
      { role: 'assistant', content: '已完成巡检' }
    ],
    projectCommands
  )
  assert.match(summaryMessages[0].content, /检查家里电脑的在线状态/)
  assert.equal(summaryMessages[1].content, '已完成巡检')
})
