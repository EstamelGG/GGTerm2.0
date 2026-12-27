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

test('host assets pluralize each count independently and keep Chinese units', () => {
  const examples = [
    ['台', 'host'],
    ['台主机', 'host'],
    ['个目录', 'folder'],
    ['个分组', 'group'],
    ['个关联项目', 'linked project'],
    ['条', 'item'],
    ['个活跃 Agent 会话', 'active Agent session']
  ]
  for (const count of [0, 1, 2]) {
    for (const [unit, noun] of examples) {
      const key = '{count} ' + unit
      setLanguage('zh-CN')
      assert.equal(translate(key, { count }), count + ' ' + unit)
      setLanguage('en-US')
      assert.equal(translate(key, { count }), count + ' ' + noun + (count === 1 ? '' : 's'))
    }
  }
})

test('asset import warnings retain singular and plural counts in both languages', async () => {
  const { parseHostAssetsExportPayload } = await loader.load('/src/main/local/host-assets-import.ts')
  const { HOST_ASSETS_EXPORT_VERSION } = await loader.load('/src/main/local/host-assets-export.ts')
  const payload = { formatVersion: HOST_ASSETS_EXPORT_VERSION, folders: [null, null], hosts: [null], projects: [] }
  assert.deepEqual(parseHostAssetsExportPayload(payload).warnings, [
    '有 2 个目录条目格式无效或缺少 id，已跳过',
    '有 1 台主机条目格式无效或缺少 id，已跳过'
  ])
  setLanguage('en-US')
  assert.deepEqual(parseHostAssetsExportPayload(payload).warnings, [
    'Folders skipped due to invalid data or missing IDs: 2',
    'Hosts skipped due to invalid data or missing IDs: 1'
  ])
})

test('web settings keep the startup language until the user changes it', async () => {
  const { getBridge } = await loader.load('/src/renderer/src/state/bridge.ts')
  setLanguage('en-US')
  const bridge = getBridge()
  assert.equal((await bridge.bootstrap()).settings.language, 'en-US')
  assert.equal((await bridge.updateSettings({ theme: 'dark' })).language, 'en-US')

  const saved = await bridge.updateSettings({ language: 'zh-CN' })
  setLanguage(saved.language)
  assert.equal(getLanguage(), 'zh-CN')
  assert.equal((await bridge.bootstrap()).settings.language, 'zh-CN')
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
