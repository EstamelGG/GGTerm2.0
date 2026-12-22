import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('browser shortcuts map reload, navigation, address focus and zoom per platform', async (t) => {
  const load = await loadModules(t)
  const { resolveBrowserShortcut } = await load('/src/shared/browser-shortcuts.ts')

  assert.equal(
    resolveBrowserShortcut({ key: 'r', metaKey: true }, 'darwin'),
    'reload'
  )
  assert.equal(
    resolveBrowserShortcut({ key: 'R', metaKey: true, shiftKey: true }, 'darwin'),
    'hard-reload'
  )
  assert.equal(
    resolveBrowserShortcut({ key: 'r', ctrlKey: true }, 'win32'),
    'reload'
  )
  assert.equal(resolveBrowserShortcut({ key: 'r', ctrlKey: true }, 'darwin'), null)
  assert.equal(resolveBrowserShortcut({ key: 'F5' }, 'win32'), 'reload')
  assert.equal(resolveBrowserShortcut({ key: 'F5', shiftKey: true }, 'win32'), 'hard-reload')

  assert.equal(
    resolveBrowserShortcut({ key: 'l', metaKey: true }, 'darwin'),
    'focus-address'
  )
  assert.equal(
    resolveBrowserShortcut({ key: '[', metaKey: true }, 'darwin'),
    'back'
  )
  assert.equal(
    resolveBrowserShortcut({ key: ']', metaKey: true }, 'darwin'),
    'forward'
  )
  assert.equal(
    resolveBrowserShortcut({ key: 'ArrowLeft', altKey: true }, 'win32'),
    'back'
  )
  assert.equal(
    resolveBrowserShortcut({ key: 'ArrowRight', altKey: true }, 'win32'),
    'forward'
  )

  for (const [key, action] of [
    ['+', 'zoom-in'],
    ['=', 'zoom-in'],
    ['-', 'zoom-out'],
    ['0', 'zoom-reset']
  ]) {
    assert.equal(
      resolveBrowserShortcut({ key, metaKey: true }, 'darwin'),
      action
    )
    assert.equal(
      resolveBrowserShortcut({ key, ctrlKey: true }, 'win32'),
      action
    )
  }
  assert.equal(resolveBrowserShortcut({ key: 'c', metaKey: true }, 'darwin'), null)
  assert.equal(resolveBrowserShortcut({ key: 'r' }, 'darwin'), null)
})
