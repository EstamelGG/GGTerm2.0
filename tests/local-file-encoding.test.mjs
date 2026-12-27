import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { readLocalFile, writeLocalFile } = await loader.load('/src/main/local/local-files.ts')
const { decodeTextBytes, encodeTextBytes } = await loader.load('/src/shared/local-file-format.ts')

async function testFile(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ggterm-encoding-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'fixture.txt')
}

function bytes(text, encoding, bom) {
  const value = (bom ? '\ufeff' : '') + text
  if (encoding === 'utf16be') return Buffer.from(value, 'utf16le').swap16()
  return Buffer.from(value, encoding)
}

for (const [encoding, bom] of [['utf8', false], ['utf8', true], ['utf16le', true], ['utf16be', true]]) {
  test('editor round-trips ' + encoding + (bom ? ' with BOM' : '') + ' including line endings', async t => {
    const file = await testFile(t)
    for (const [lineEnding, newline] of [['lf', '\n'], ['crlf', '\r\n'], ['cr', '\r']]) {
      const text = '中文🌧️' + newline + 'second'
      const original = bytes(text, encoding, bom)
      await writeFile(file, original)
      const result = await readLocalFile(file)
      assert.equal(result.kind, 'text')
      assert.equal(result.content, text)
      assert.deepEqual(result.textFormat, { encoding, bom, lineEnding })
      const edited = text.replace(newline, '\n') + '\nnew'
      const expected = bytes(text + newline + 'new', encoding, bom)
      const saved = await writeLocalFile(file, edited, undefined, result.textFormat)
      assert.equal(saved.ok, true)
      assert.equal(saved.size, expected.length)
      assert.deepEqual(await readFile(file), expected)
      assert.deepEqual(Buffer.from(encodeTextBytes(edited, result.textFormat)), expected)
    }
  })
}

test('text decoder treats a second BOM as text and rejects incomplete or unknown encodings', () => {
  for (const encoding of ['utf8', 'utf16le', 'utf16be']) {
    const content = '\ufeff正文'
    const decoded = decodeTextBytes(bytes(content, encoding, true))
    assert.equal(decoded.content, content)
    assert.deepEqual(Buffer.from(encodeTextBytes(decoded.content, decoded.textFormat)), bytes(content, encoding, true))
  }
  for (const hex of ['fffe41', 'feff00', 'fffe00d8', 'fffe000041000000', '0000feff00000041', 'ff8041']) {
    assert.equal(decodeTextBytes(Buffer.from(hex, 'hex')).binary, true, hex)
  }
})

test('editor rejects invalid format without replacing the original file', async t => {
  const file = await testFile(t)
  await writeFile(file, 'original')
  for (const textFormat of [
    { encoding: 'zip', bom: false, lineEnding: 'lf' },
    { encoding: 'utf8', bom: 'false', lineEnding: 'lf' },
    { encoding: 'utf8', bom: false, lineEnding: 'unknown' }
  ]) {
    const result = await writeLocalFile(file, 'modified', undefined, textFormat)
    assert.equal(result.ok, false)
    assert.equal(await readFile(file, 'utf8'), 'original')
  }
})

test('legacy editor saves preserve an existing BOM when metadata was omitted', async t => {
  const file = await testFile(t)
  for (const encoding of ['utf8', 'utf16le', 'utf16be']) {
    await writeFile(file, bytes('A', encoding, true))
    const result = await writeLocalFile(file, 'AB')
    assert.equal(result.ok, true)
    assert.deepEqual(await readFile(file), bytes('AB', encoding, true))
  }
})
