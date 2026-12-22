import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveMachOUuid, patchMachOBuffer } from '../scripts/patch-mac-uuid.mjs'

function createThinMachO(uuid = Buffer.alloc(16)) {
  const headerSize = 32
  const commandSize = 24
  const buffer = Buffer.alloc(headerSize + commandSize)
  buffer.writeUInt32LE(0xfeedfacf, 0)
  buffer.writeUInt32LE(0x0100000c, 4)
  buffer.writeUInt32LE(0, 8)
  buffer.writeUInt32LE(2, 12)
  buffer.writeUInt32LE(1, 16)
  buffer.writeUInt32LE(commandSize, 20)
  buffer.writeUInt32LE(0, 24)
  buffer.writeUInt32LE(0x1b, headerSize)
  buffer.writeUInt32LE(commandSize, headerSize + 4)
  uuid.copy(buffer, headerSize + 8)
  return buffer
}

test('deriveMachOUuid is stable and separated by app identity', () => {
  const prod = deriveMachOUuid('com.estamelgg.ggterm2:Contents/MacOS/GGTerm2')
  const prodAgain = deriveMachOUuid('com.estamelgg.ggterm2:Contents/MacOS/GGTerm2')
  const dev = deriveMachOUuid('com.estamelgg.ggterm2.dev:Contents/MacOS/Electron')

  assert.deepEqual(prod, prodAgain)
  assert.notDeepEqual(prod, dev)
  assert.equal(prod.length, 16)
  assert.equal(prod[6] >> 4, 5)
  assert.equal(prod[8] >> 6, 2)
})

test('patchMachOBuffer rewrites LC_UUID', () => {
  const buffer = createThinMachO()
  const [uuid] = patchMachOBuffer(buffer, 'com.estamelgg.ggterm2:Contents/MacOS/GGTerm2')

  assert.deepEqual(buffer.subarray(40, 56), uuid)
  assert.notDeepEqual(buffer.subarray(40, 56), Buffer.alloc(16))
})
