import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('inspectLocalPaths classifies dropped files and directories without authorization checks', async t => {
  const load = await loadModules(t)
  const { inspectLocalPaths } = await load('/src/main/local/local-files.ts')
  const root = mkdtempSync(join(tmpdir(), 'ggterm-drop-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'folder')
  const file = join(root, 'notes.txt')
  const missing = join(root, 'missing.txt')
  mkdirSync(directory)
  writeFileSync(file, 'hello', 'utf8')

  const result = await inspectLocalPaths([directory, file, missing])
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.entries.map(entry => [entry.input, entry.kind]),
    [
      [directory, 'directory'],
      [file, 'file'],
      [missing, 'missing']
    ]
  )
})
