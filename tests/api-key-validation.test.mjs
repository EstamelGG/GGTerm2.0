import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('valid API keys remain accepted', async (t) => {
  const load = await loadModules(t)
  const { getApiKeyValidationError } = await load('/src/shared/api-key.ts')

  assert.equal(getApiKeyValidationError(''), null)
  assert.equal(getApiKeyValidationError('sk-live_1234567890.abc+/='), null)
})

test('corrupted API keys explain how to recover without exposing the key', async (t) => {
  const load = await loadModules(t)
  const { getApiKeyValidationError } = await load('/src/shared/api-key.ts')

  const message = getApiKeyValidationError(`\uFFFDsk-secret-value`)
  assert.match(message ?? '', /U\+FFFD/)
  assert.match(message ?? '', /重新复制原始 API Key/)
  assert.equal(message?.includes('secret-value'), false)
})

test('non-ASCII and whitespace characters are rejected before model requests', async (t) => {
  const load = await loadModules(t)
  const { getApiKeyValidationError } = await load('/src/shared/api-key.ts')
  const { discoverAvailableModels } = await load('/src/shared/model-discovery.ts')

  assert.match(getApiKeyValidationError('sk-密钥') ?? '', /第 4 个字符无效/)
  assert.match(getApiKeyValidationError('sk-live invalid') ?? '', /第 8 个字符无效/)

  const result = await discoverAvailableModels({
    apiBaseURL: 'https://api.example.com/v1',
    apiKey: 'sk-密钥'
  })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /第 4 个字符无效/)
})
