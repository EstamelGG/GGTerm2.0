import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('Markdown code highlighting tokenizes SQL with light and dark palettes', async t => {
  const load = await loadModules(t)
  const { highlightCode } = await load('/src/renderer/src/utils/code-highlight.ts')
  const code = 'ALTER SYSTEM RESET max_wal_size;\nSELECT pg_reload_conf();'
  const lines = await highlightCode('sql', code)

  assert.ok(lines)
  assert.equal(
    lines.map((line) => line.map((token) => token.content).join('')).join('\n'),
    code
  )
  const alter = lines.flat().find((token) => token.content === 'ALTER')
  assert.ok(alter?.light?.color)
  assert.ok(alter?.dark?.color)
  assert.notEqual(alter.light.color, alter.dark.color)
})

test('Markdown code highlighting supports language aliases and falls back safely', async t => {
  const load = await loadModules(t)
  const { highlightCode } = await load('/src/renderer/src/utils/code-highlight.ts')

  const shell = await highlightCode('shell', 'echo "$HOME"')
  assert.ok(shell)
  assert.ok(shell.flat().some((token) => token.light?.color))
  assert.equal(await highlightCode('text', 'plain text'), null)
  assert.equal(await highlightCode('unknown-language', 'SELECT 1;'), null)
  assert.equal(await highlightCode('', 'SELECT 1;'), null)
})
