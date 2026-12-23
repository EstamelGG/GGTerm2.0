import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('browser popups allow web urls and blank auth windows but reject local schemes', async (t) => {
  const load = await loadModules(t)
  const { isAllowedBrowserPopupUrl } = await load(
    '/src/main/browser/browser-popup-policy.ts'
  )

  assert.equal(isAllowedBrowserPopupUrl('about:blank'), true)
  assert.equal(isAllowedBrowserPopupUrl(''), true)
  assert.equal(isAllowedBrowserPopupUrl('https://accounts.example.com/auth'), true)
  assert.equal(isAllowedBrowserPopupUrl('http://localhost:8080/passkey'), true)
  assert.equal(isAllowedBrowserPopupUrl('javascript:alert(1)'), false)
  assert.equal(isAllowedBrowserPopupUrl('file:///etc/passwd'), false)
  assert.equal(isAllowedBrowserPopupUrl('data:text/html,test'), false)
  assert.equal(isAllowedBrowserPopupUrl('not a url'), false)
})
