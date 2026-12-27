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

function pythonPty(writes) {
  const writer = new ShellInput(text => writes.push(text), { tty: true, python: true })
  writer.observe('stdout', '\x1b[?2004h\x1b[?25l>>> \x1b[?2')
  writer.observe('stdout', '5h')
  return writer
}

test('PyREPL waits for each complete redraw before another Unicode frame or Enter', { timeout: 3000 }, async t => {
  const writes = []
  const writer = pythonPty(writes)
  const accepted = t.mock.fn()
  const input = '中文😀x\r\n'.repeat(105)
  const paste = writer.write(input, 'paste', accepted)
  const enter = writer.write('\r')
  t.after(async () => {
    writer.close()
    await Promise.allSettled([paste, enter])
  })
  const nextTurn = () => new Promise(resolve => setImmediate(resolve))
  await nextTurn()
  assert.equal(writes.length, 1)
  for (let i = 0; writes[i] !== '\r'; i++) {
    assert.match(writes[i], /^\x1b\[200~[^\x1b]+\x1b\[201~$/)
    assert.ok(Buffer.byteLength(writes[i]) <= 512)
    writer.observe('stdout', '\x1b[30;120H\x1b[?25l中\x1b[?25')
    await nextTurn()
    assert.equal(writes.length, i + 1)
    writer.observe('stdout', 'h')
    await nextTurn()
  }
  await Promise.all([paste, enter])
  assert.equal(writes.pop(), '\r')
  assert.ok(writes.length > 1)
  assert.equal(writes.map(chunk => chunk.slice(6, -6)).join(''), input.replaceAll('\r\n', '\n'))
  assert.equal(accepted.mock.callCount(), 1)
})

test('a missing PyREPL redraw blocks queued Enter until an explicit interrupt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const writes = []
  const writer = pythonPty(writes)
  const pending = Promise.allSettled([writer.write('你好'.repeat(300), 'paste'), writer.write('\r')])
  t.mock.timers.tick(5000)
  assert.deepEqual((await pending).map(item => item.status), ['rejected', 'rejected'])
  assert.equal(writes.length, 1)
  await writer.write('\x03')
  assert.equal(writes.at(-1), '\x03')
})

test('losing bracketed paste or closing during a PyREPL redraw stops pending input', async () => {
  for (const close of [true, false]) {
    const writes = []
    const writer = pythonPty(writes)
    const pending = Promise.allSettled([writer.write('你好'.repeat(300), 'paste'), writer.write('\r')])
    if (close) writer.close()
    else writer.observe('stdout', '\x1b[?2004l')
    assert.deepEqual((await pending).map(item => item.status), ['rejected', 'rejected'])
    assert.equal(writes.length, 1)
  }
})

test('a Python terminal without cursor redraw signals still receives one paste frame', async () => {
  const writes = []
  const writer = new ShellInput(text => writes.push(text), { tty: true, python: true })
  writer.observe('stdout', '\x1b[?2004h>>> ')
  const text = '中文😀'.repeat(200)
  await writer.write(text, 'paste')
  assert.equal(writes.join(''), '\x1b[200~' + text + '\x1b[201~')
})

test('Ctrl+C cancels a delayed PyREPL paste and any queued Enter before submission', {
  timeout: 3000
}, async t => {
  for (const delayed of [false, true]) {
    const writes = []
    const writer = new ShellInput(text => {
      writes.push(text)
      if (text.startsWith('\x1b[200~')) {
        setImmediate(() => writer.observe('stdout', '\x1b[?25lpartial\x1b[?25h'))
      }
    }, { tty: true, python: true })
    t.after(() => writer.close())
    writer.observe('stdout', '\x1b[?2004h\x1b[?25l>>> \x1b[?25h')
    const first = delayed ? writer.write('y') : null
    const paste = writer.write('你好'.repeat(1000), 'paste')
    const enter = writer.write('\r')
    const cancel = writer.write('\x03')
    const result = await Promise.allSettled([paste, enter, cancel])
    await first
    assert.deepEqual(result.map(item => item.status), ['rejected', 'rejected', 'fulfilled'])
    assert.equal(writes.at(-1), '\x03')
    assert.ok(!writes.includes('\r'))
    assert.equal(writes.filter(text => text.startsWith('\x1b[200~')).length, delayed ? 0 : 1)
  }
})

test('one raw xterm frame remains one frame for ordinary shells and is paced for PyREPL', {
  timeout: 3000
}, async t => {
  const content = '中文😀\r\n'.repeat(200)
  const frame = '\x1b[200~' + content + '\x1b[201~'
  for (const pyrepl of [false, true]) {
    const writes = []
    const writer = new ShellInput(text => {
      writes.push(text)
      if (text.endsWith('\x1b[201~')) setImmediate(() => writer.observe('stdout', '\x1b[?25ltext\x1b[?25h'))
    }, { tty: true })
    t.after(() => writer.close())
    const prompt = '\x1b[?2004h\x1b[?1h\x1b=\x1b[?25l' +
      (pyrepl ? '>>> ' : 'user@host $ ') + '\x1b[?12l\x1b[?25h'
    for (const char of prompt) writer.observe('stdout', char)
    await Promise.all([writer.write(frame), writer.write('\r')])
    assert.equal(writes.pop(), '\r')
    if (!pyrepl) {
      assert.equal(writes.join(''), frame)
    } else {
      assert.ok(writes.length > 1)
      for (const part of writes) assert.match(part, /^\x1b\[200~[^\x1b]+\x1b\[201~$/)
      assert.equal(writes.map(part => part.slice(6, -6)).join(''), content)
      writer.observe('stdout', '\x1b[?2004l\x1b[?2004h')
      writes.length = 0
      await writer.write(frame)
      assert.equal(writes.join(''), frame)
    }
  }
})
