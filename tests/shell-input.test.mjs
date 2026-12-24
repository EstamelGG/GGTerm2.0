import assert from 'node:assert/strict'
import { Writable } from 'node:stream'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const { ShellInput } = await loader.load('/src/main/shell/shell-input.ts')

test('PTY negotiates bracketed paste across reads and keeps Enter outside one UTF-8 frame', async () => {
  const writes = []
  const writer = new ShellInput(text => writes.push(text), { tty: true })
  await assert.rejects(writer.write('echo 1\n', 'paste'), /未启用/)
  writer.observe('stdout', 'prompt\x1b[?20')
  writer.observe('stdout', '04h')
  await assert.rejects(writer.write('x\x1b[201~y', 'paste'), /控制字符/)
  const text = '中文🙂'.repeat(1001) + '\r\nend'
  const paste = writer.write(text, 'paste')
  const enter = writer.write('\r')
  await Promise.all([paste, enter])
  assert.ok(writes.every(chunk => Buffer.byteLength(chunk) <= 512))
  assert.equal(writes.pop(), '\r')
  assert.equal(writes.join(''), '\x1b[200~' + text.replace('\r\n', '\n') + '\x1b[201~')
  writer.observe('stdout', '\x1b[?2004l')
  await assert.rejects(writer.write('whoami', 'paste'), /未启用/)
  writes.length = 0
  const xterm = '\x1b[200~' + text + '\x1b[201~'
  await writer.write(xterm)
  assert.equal(writes.join(''), xterm)
})

test('pipe backpressure pauses later chunks and queued writes until drain', async () => {
  const writes = []
  let release
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk, _, done) {
      writes.push(chunk.toString())
      if (writes.length === 1) release = done
      else done()
    }
  })
  const writer = new ShellInput(stream, { tty: false })
  const text = '😀你好'.repeat(15000)
  const sending = writer.write(text)
  const queued = writer.write('done')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes.length, 1)
  release()
  await Promise.all([sending, queued])
  assert.equal(writes.join(''), text + 'done')
  assert.equal(stream.listenerCount('drain'), 0)
})

test('closing stops blocked and queued writes, malformed input never reaches another interpreter', async () => {
  const stream = new Writable({ highWaterMark: 1, write() {} })
  const writer = new ShellInput(stream, { tty: false })
  await assert.rejects(writer.write('print(123)', 'code'), /python3 -i/)
  await assert.rejects(writer.write('\ud800'), /Unicode/)
  const blocked = writer.write('a')
  const queued = writer.write('b')
  writer.close()
  await assert.rejects(blocked, { name: 'AbortError' })
  await assert.rejects(queued, { name: 'AbortError' })
  assert.equal(stream.writableLength, 1)
  assert.equal(stream.listenerCount('drain'), 0)
  stream.destroy()
})
