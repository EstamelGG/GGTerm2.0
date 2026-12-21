import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldRelinquishBrowserViewFocus } from '../src/renderer/src/utils/browser-view-focus.ts'

test('active unlocked browser views keep focus while the user clicks into the guest page', () => {
  assert.equal(shouldRelinquishBrowserViewFocus(true, false), false)
})

test('inactive or agent-locked browser views relinquish focus', () => {
  assert.equal(shouldRelinquishBrowserViewFocus(false, false), true)
  assert.equal(shouldRelinquishBrowserViewFocus(true, true), true)
  assert.equal(shouldRelinquishBrowserViewFocus(false, true), true)
})
