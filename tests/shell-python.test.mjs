import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ssh2 from 'ssh2'
import * as pty from 'node-pty'
import { loadModules } from './load-modules.mjs'

const python = spawnSync('python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim()
const command = python + ' -i'

// Actual SSH transport with disposable credentials, restricted to this interpreter.
async function loopback(t, cwd, env, onPtyInput, oneWayMs = 0) {
  const password = randomUUID()
  const server = new ssh2.Server({
    hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private]
  }, client => {
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.password === password) ctx.accept()
      else ctx.reject()
    })
    client.on('session', accept => {
      const session = accept()
      let tty = false
      session.on('pty', accept => { tty = true; accept() })
      const openPython = accept => {
        const stream = accept()
        const finish = code => {
          if (stream.destroyed) return
          stream.exit(code ?? 1)
          stream.end()
        }
        if (tty) {
          const proc = pty.spawn(python, ['-i'], { cwd, env, name: 'xterm-256color' })
          const timers = new Set()
          const deliver = fn => {
            if (!oneWayMs) return fn()
            const timer = setTimeout(() => {
              timers.delete(timer)
              if (!stream.destroyed) fn()
            }, oneWayMs)
            timers.add(timer)
          }
          stream.setEncoding('utf8').on('data', data => deliver(() => {
            onPtyInput?.(data)
            proc.write(data)
          }))
          proc.onData(data => deliver(() => stream.write(data)))
          proc.onExit(({ exitCode }) => finish(exitCode))
          stream.once('close', () => {
            for (const timer of timers) clearTimeout(timer)
            proc.kill()
          })
        } else {
          const proc = spawn(python, ['-i'], { cwd, env })
          stream.pipe(proc.stdin)
          proc.stdout.pipe(stream, { end: false })
          proc.stderr.pipe(stream.stderr, { end: false })
          session.on('signal', (_accept, _reject, info) => proc.kill('SIG' + info.name))
          proc.on('close', finish)
          stream.once('close', () => proc.kill())
        }
      }
      session.on('exec', (accept, reject, info) =>
        info.command === command ? openPython(accept) : reject())
      session.on('shell', (accept, reject) => tty ? openPython(accept) : reject())
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return {
    id: 'loopback', alias: 'loopback', hostname: '127.0.0.1', port: server.address().port,
    accounts: [{ id: 'test', username: 'test', authMethod: 'password', password, isDefault: true }]
  }
}

for (const transport of ['local', 'ssh']) {
  test(transport + ' Python persistent code and PTY input', {
    skip: !python || process.platform === 'win32', timeout: 20000
  }, async t => {
    const load = await loadModules(t)
    const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
    const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
    const cwd = mkdtempSync(join(tmpdir(), 'ggterm-input-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const env = {
      ...process.env, HOME: cwd, PYTHON_HISTORY: join(cwd, 'history'),
      PYTHONSTARTUP: '', PYTHONNOUSERSITE: '1', TERM: 'xterm-256color'
    }
    const host = transport === 'ssh' ? await loopback(t, cwd, env) : null
    const manager = host ? new SshManager() : new LocalShellManager()
    t.after(() => manager.disposeAll())
    const start = (tty) => host
      ? manager.execUnified(host, command, { tty, yieldMs: 350 })
      : manager.execUnified(command, { shell: 'sh', cwd, env, tty, yieldMs: 350 })
    const first = await start()
    assert.ok(first.sessionId, JSON.stringify(first))
    assert.equal(first.tty, false)
    const id = first.sessionId
    const send = (chars, mode = 'code') => manager.writeExecStdin(id, chars, {
      yieldMs: 200, mode, reviewedCode: mode === 'code' ? chars : undefined
    })
    const source = [
      'class Demo:',
      '    def total(self, n):',
      '        result = 0',
      '        for i in range(n):',
      '            if i % 2:',
      '                result += i',
      '',
      '        return result',
      'text = "' + '中文😀'.repeat(20000) + '"',
      "quoted = '''第一行\\n第二行'''",
      'print(Demo().total(10), len(text), text == "中文😀" * 20000)'
    ].join('\r\n')
    const result = await send(source)
    assert.equal(result.output.trim(), '25 60000 True', JSON.stringify(result))
    const next = await send('print(Demo().total(4), text[-3:], quoted)')
    assert.equal(next.output.trim(), '4 中文😀 第一行\n第二行')
    const bad = await send('def broken(:')
    assert.match(bad.stderr, /SyntaxError/)
    assert.match(bad.stderr, /<ggterm>/)
    const waiting = await send("reply = input('Answer: '); print(len(reply))")
    assert.match(waiting.output, /Answer/)
    assert.equal((await send('print(999)')).ok, false)
    assert.equal((await send('hidden-reply\n', 'raw')).output.trim(), '12')
    assert.equal((await send('print(Demo().total(2))')).output.trim(), '1')
    const slow = await send('import time; time.sleep(4)')
    assert.equal(slow.running, true)
    const interrupted = await send('\x03', 'raw')
    assert.match(interrupted.stderr ?? '', /KeyboardInterrupt/, JSON.stringify(interrupted))
    assert.equal((await send('print(Demo().total(4))')).output.trim(), '4')
    const view = manager.getExecSessionView(id)
    assert.match(view.transcript, /class Demo:/)
    assert.ok(!/fromhex|hidden-reply|print\(999\)/.test(view.transcript))
    const done = await send('\x04', 'raw')
    assert.equal(done.exitCode, 0, JSON.stringify(done))

    const interactive = await start(true)
    assert.equal(interactive.tty, true)
    const terminal = (chars, mode) => manager.writeExecStdin(interactive.sessionId, chars, { mode, yieldMs: 150 })
    assert.equal((await terminal('print(123)', 'code')).ok, false)
    if (manager.getExecSessionTail(interactive.sessionId).includes('\x1b[?2004h')) {
      const paste = await terminal('def demo():\n    for i in range(2):\n        pass\n    return 42\n', 'paste')
      assert.ok(paste.ok, JSON.stringify(paste))
      await terminal('\r', 'raw')
      const ran = await terminal("print('RESULT', demo())\r", 'raw')
      assert.match(ran.output, /RESULT 42/)
      const large = await terminal("s = '" + '你好'.repeat(5000) + "'", 'paste')
      assert.ok(large.ok, large.error)
      const entered = await terminal('\r', 'raw')
      assert.ok(entered.ok, entered.error)
      const actual = await terminal("print('MATCH', len(s), s=='你好'*5000)\r", 'raw')
      assert.match(actual.output, /MATCH 10000 True/)
    } else {
      t.diagnostic('Interpreter did not advertise bracketed paste')
    }
    manager.closeExecSession(interactive.sessionId)
  })
}

// Observe the unmodified bytes returned by macOS read(2) before PyREPL decodes
// getpending() calls independently. A stalled reader simulates being descheduled.
// The hook runs only in these disposable interpreters and never changes read sizes.
const startupProbe = `
import _pyrepl.unix_console as console, time, json
_original = console.UnixConsole._UnixConsole__read
_reads = []
_large_reads = 0
_stalls = 0
def _observe(self, n):
    global _large_reads, _stalls
    raw = _original(self, n)
    if raw:
        _reads.append(raw)
        if len(raw) > 100:
            if _stalls and _large_reads % 3 == 0:
                _stalls -= 1
                time.sleep(0.025)
            _large_reads += 1
    return raw
console.UnixConsole._UnixConsole__read = _observe
def _arm(stalls):
    global _stalls, _large_reads, s
    s = None
    _reads.clear()
    _large_reads = 0
    _stalls = stalls
def _report():
    with open('read.json', 'w') as f:
        json.dump(dict(reads=[b.hex() for b in _reads], actual=s, left=_stalls), f)
`

function probeEnvironment(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ggterm-pyrepl-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const probe = join(cwd, 'startup.py')
  writeFileSync(probe, startupProbe)
  const env = {
    ...process.env, HOME: cwd, PYTHON_HISTORY: join(cwd, 'history'),
    PYTHONSTARTUP: probe, PYTHONNOUSERSITE: '1', TERM: 'xterm-256color'
  }
  return { cwd, env }
}

async function probePython(t, load, transport) {
  const { cwd, env } = probeEnvironment(t)
  const received = []
  const host = transport === 'ssh' ? await loopback(t, cwd, env, data => received.push(data)) : null
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const manager = host ? new SshManager() : new LocalShellManager()
  t.after(() => manager.disposeAll())
  const opts = { tty: true, yieldMs: 350 }
  const first = host ? await manager.execUnified(host, command, opts)
    : await manager.execUnified(command, { ...opts, shell: 'sh', cwd, env })
  const id = first.sessionId
  assert.ok(id, JSON.stringify(first))
  assert.match(manager.getExecSessionTail(id), /\x1b\[\?2004h/)
  const sent = []
  const writer = manager.execSessions.get(id).input
  const target = writer.target
  if (host) {
    const write = target.write.bind(target)
    t.mock.method(target, 'write', (chunk, ...rest) => {
      sent.push(chunk)
      return write(chunk, ...rest)
    })
  } else {
    writer.target = chunk => { sent.push(chunk); target(chunk) }
  }
  const send = (text, mode = 'raw') => manager.writeExecStdin(id, text, { mode, yieldMs: 150 })
  const content = '你好'.repeat(5000)
  const input = "s = '" + content + "'"
  const report = join(cwd, 'read.json')
  return async stalls => {
    rmSync(report, { force: true })
    await send('_arm(' + stalls + ')\r')
    sent.length = received.length = 0
    const offset = manager.getExecSessionView(id).offset
    const paste = await send(input, 'paste')
    assert.ok(paste.ok, paste.error)
    const echo = manager.getExecSessionView(id, offset).transcript
    const wire = sent.join('')
    const remote = received.join('')
    const starts = wire.split('\x1b[200~').length - 1
    const ends = wire.split('\x1b[201~').length - 1
    const redraws = echo.split('\x1b[?25h').length - 1
    await send('\r')
    const actual = await send("print('MATCH', len(s), s=='你好'*5000); _report()\r")
    const record = JSON.parse(readFileSync(report, 'utf8'))
    const reads = record.reads.map(chunk => Buffer.from(chunk, 'hex'))
    const raw = Buffer.concat(reads).subarray(0, Buffer.byteLength(wire))
    const split = reads.filter(chunk => chunk.length > 1 && chunk.toString().includes('�'))
    t.diagnostic(JSON.stringify({
      transport, stalls, sent: Buffer.byteLength(wire),
      sshReceived: host ? Buffer.byteLength(remote) : undefined, ptyRead: raw.length,
      starts, ends, redraws, splitReads: split.map(chunk => chunk.length),
      replacements: record.actual.split('�').length - 1, length: record.actual.length
    }))
    assert.equal(record.left, 0)
    assert.equal(starts, ends)
    assert.ok(starts > 0)
    assert.ok(wire.replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '') === input)
    if (host) assert.ok(remote === wire, 'SSH changed the input bytes')
    assert.ok(raw.equals(Buffer.from(wire)), 'the PTY changed the input bytes')
    assert.match(actual.output, /MATCH 10000 True/)
    assert.ok(record.actual === content, 'Python received different Unicode content')
    assert.equal(split.length, 0)
    assert.equal(redraws, ends)
  }
}

const pyrepl314 = python && spawnSync(python, ['-c',
  'import sys; sys.exit(sys.version_info[:2] != (3, 14))']).status === 0

test('macOS PyREPL 3.14 keeps 10,000 CJK characters intact under alternating PTY reader stalls', {
  skip: process.platform !== 'darwin' || !pyrepl314, timeout: 30000
}, async t => {
  const load = await loadModules(t)
  const [local, ssh] = await Promise.all(['local', 'ssh'].map(transport => probePython(t, load, transport)))
  for (const stalls of [0, 7]) {
    const results = await Promise.allSettled([local(stalls), ssh(7 - stalls)])
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
})

test('a delayed SSH shell preserves a raw xterm paste with immediately queued Enter', {
  skip: process.platform !== 'darwin' || !pyrepl314, timeout: 20000
}, async t => {
  const load = await loadModules(t)
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { cwd, env } = probeEnvironment(t)
  const received = []
  const oneWayMs = 40
  const host = await loopback(t, cwd, env, data => received.push(data), oneWayMs)
  const manager = new SshManager()
  t.after(() => manager.disposeAll())
  const shell = await manager.startShellSession(host, { cols: 80, rows: 24 })
  const prompt = async () => {
    let echo = ''
    const deadline = Date.now() + 5000
    while (!/\x1b\[\?2004h[\s\S]*?\x1b\[\?25h/.test(echo)) {
      const part = await shell.readRaw(250)
      echo += part.output
      assert.ok(!part.closed && Date.now() < deadline, 'missing prompt ' + JSON.stringify(echo.slice(-100)))
    }
    return echo
  }
  await prompt()
  await shell.writeInput('_arm(7)\r')
  await prompt()
  received.length = 0
  const content = '你好'.repeat(5000)
  const input = "s = '" + content + "'"
  const start = performance.now()
  const paste = shell.writeInput('\x1b[200~' + input + '\x1b[201~')
  const submitted = shell.writeInput('\r')
  await Promise.all([paste, submitted])
  const elapsed = Math.round(performance.now() - start)
  // Ignore the final redraw caused by Enter, and the next input prompt.
  const echo = (await shell.readRaw(0)).output
  await prompt()
  const wire = received.join('')
  const frames = wire.match(/\x1b\[200~[^\x1b]*\x1b\[201~/g) ?? []
  await shell.writeInput("print('MATCH', len(s), s=='你好'*5000); _report()\r")
  const answer = await prompt()
  const record = JSON.parse(readFileSync(join(cwd, 'read.json'), 'utf8'))
  const reads = record.reads.map(chunk => Buffer.from(chunk, 'hex'))
  t.diagnostic(JSON.stringify({
    oneWayMs, elapsed, frames: frames.length, bytes: Buffer.byteLength(wire),
    length: record.actual?.length, replacements: record.actual?.split('�').length - 1
  }))
  assert.equal(record.left, 0)
  assert.ok(wire === frames.join('') + '\r', 'exactly one Enter after the paste')
  assert.ok(frames.map(part => part.slice(6, -6)).join('') === input)
  assert.ok(Buffer.concat(reads).toString().startsWith(frames.join('')))
  assert.match(answer, /MATCH 10000 True/)
  assert.ok(record.actual === content)
  assert.ok(frames.length > 1 && frames.length <= 32, 'avoid a round trip per 500 bytes')
  assert.ok(frames.every(part => Buffer.byteLength(part) <= 1000))
  assert.equal(echo.split('\x1b[?25h').length - 1, frames.length)

  await shell.writeInput('_arm(1)\r')
  await prompt()
  received.length = 0
  const cancelled = await Promise.allSettled([
    shell.writeInput('\x1b[200~' + input + '\x1b[201~'),
    shell.writeInput('\r'),
    shell.writeInput('\x03')
  ])
  assert.deepEqual(cancelled.map(result => result.status), ['rejected', 'rejected', 'fulfilled'])
  const recovery = await prompt()
  assert.match(received.join(''), /^\x1b\[200~[^\x1b\r]+\x1b\[201~\x03$/)
  assert.match(recovery, /\x1b\[\?25h[\s\S]*KeyboardInterrupt/)
  assert.doesNotMatch(recovery, /Traceback/)
  await shell.writeInput("print('CANCELLED', s is None)\r")
  assert.match(await prompt(), /CANCELLED True/)
})
