import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModules } from './load-modules.mjs'

test('dialog buttons only submit on request and loading prevents duplicate clicks', async t => {
  const load = await loadModules(t)
  const { Button, IconButton } = await load('/src/renderer/src/components/Button.tsx')
  const action = props => renderToStaticMarkup(createElement(Button, props, 'Save'))
  assert.match(action({}), /type="button"/)
  assert.match(action({ type: 'submit' }), /type="submit"/)
  assert.match(action({ disabled: true }), /disabled=""/)
  const loading = action({ loading: true, disabled: false })
  assert.match(loading, /aria-busy="true"/)
  assert.match(loading, /disabled=""/)
  assert.match(loading, /Save/)
  const close = renderToStaticMarkup(createElement(IconButton, { 'aria-label': 'Close' }, '×'))
  assert.match(close, /aria-label="Close"/)
  assert.match(close, /type="button"/)
})
