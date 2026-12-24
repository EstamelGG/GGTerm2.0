import assert from 'node:assert/strict'
import test, { after, beforeEach } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const { getLanguage, normalizeLanguage, setLanguage, translate } = await loader.load(
  '/src/shared/i18n.ts'
)
const { formatBrowserTabTitle, isPlaceholderBrowserTitle } = await loader.load(
  '/src/shared/browser-url.ts'
)
const { getUserStoppedText, isUserStoppedAssistantMessage } = await loader.load(
  '/src/shared/streaming.ts'
)

beforeEach(() => {
  setLanguage('zh-CN')
})

test('defaults to Chinese and interpolates placeholders', () => {
  assert.equal(getLanguage(), 'zh-CN')
  assert.equal(translate('连接 {0}？', { 0: 'prod' }), '连接 prod？')
  assert.equal(normalizeLanguage('unknown'), 'zh-CN')
})

test('switches to English and falls back to the source key', () => {
  setLanguage('en-US')
  assert.equal(getLanguage(), 'en-US')
  assert.equal(translate('连接 {0}？', { 0: 'prod' }), 'Connect to prod?')
  assert.equal(translate('缺少英文条目的测试文案'), '缺少英文条目的测试文案')

  setLanguage('fr-FR')
  assert.equal(getLanguage(), 'zh-CN')
  assert.equal(translate('连接 {0}？', { 0: 'prod' }), '连接 prod？')
})

test('browser placeholder titles are recognized across locales', () => {
  assert.equal(formatBrowserTabTitle('not-a-url'), '网页')
  for (const title of ['网页', 'Web Page', '新标签页', 'New Tab']) {
    assert.equal(isPlaceholderBrowserTitle(title), true)
  }
  assert.equal(isPlaceholderBrowserTitle('Example'), false)

  setLanguage('en-US')
  assert.equal(formatBrowserTabTitle('not-a-url'), 'Web Page')
  assert.equal(formatBrowserTabTitle('https://example.com/docs'), 'example.com')
})

test('stopped messages are localized while legacy persisted text stays detectable', () => {
  setLanguage('en-US')
  assert.equal(getUserStoppedText(), 'Stopped.')
  const message = (text) => ({
    role: 'assistant',
    isStreaming: false,
    parts: [{ type: 'text', text }]
  })
  assert.equal(isUserStoppedAssistantMessage(message('Stopped.')), true)
  assert.equal(isUserStoppedAssistantMessage(message('已停止执行。')), true)
  assert.equal(isUserStoppedAssistantMessage(message('Still working')), false)

  setLanguage('zh-CN')
  assert.equal(isUserStoppedAssistantMessage(message('Stopped.')), true)
})
