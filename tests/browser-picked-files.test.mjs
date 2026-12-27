import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('browser editor preserves UTF-16BE, BOM and newlines through the bridge', async t => {
  const load = await loadModules(t)
  const { registerPickedDirectory } = await load('/src/renderer/src/state/browser-picked-directories.ts')
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  const bridge = getBridge()
  const bytes = [254, 255, 0, 65, 0, 13, 0, 10]
  let file = new File([Uint8Array.from(bytes)], 'sample.txt')
  const root = await registerPickedDirectory({
    name: 'fixtures',
    kind: 'directory',
    getFileHandle: async () => ({
      kind: 'file',
      getFile: async () => file,
      createWritable: async () => ({
        write: async data => { file = new File([data], file.name) },
        close: async () => {}
      })
    })
  })
  const result = await bridge.readLocalFile(file.name, root)
  assert.deepEqual(result.textFormat, { encoding: 'utf16be', bom: true, lineEnding: 'crlf' })
  const written = await bridge.writeLocalFile(file.name, 'A\nB', root, result.textFormat)
  assert.equal(written.ok, true)
  assert.deepEqual(Array.from(await file.bytes()), [...bytes, 0, 66])
  const fallback = await bridge.writeLocalFile(file.name, 'A\n', root)
  assert.equal(fallback.ok, true)
  assert.deepEqual(Array.from(await file.bytes()), bytes)
  file = new File([Uint8Array.of(0xfe, 0xff, 0x01)], file.name)
  assert.equal((await bridge.readLocalFile(file.name, root)).kind, 'binary')
  assert.equal((await bridge.writeLocalFile(file.name, 'B', root)).ok, false)
})
