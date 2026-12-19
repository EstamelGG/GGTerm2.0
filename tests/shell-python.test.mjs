import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ssh2 from 'ssh2'
import * as pty from 'node-pty'
import { loadModules } from './load-modules.mjs'

const python = spawnSync('python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim()
const command = python + ' -i'

// Actual SSH transport with disposable credentials, restricted to this interpreter.
async function loopback(t, cwd, env) {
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
      session.on('exec', (accept, reject, info) => {
        if (info.command !== command) return reject()
        const stream = accept()
        const finish = code => {
          if (stream.destroyed) return
          stream.exit(code ?? 1)
          stream.end()
        }
        if (tty) {
          const proc = pty.spawn(python, ['-i'], { cwd, env, name: 'xterm-256color' })
          stream.setEncoding('utf8').on('data', data => proc.write(data))
          proc.onData(data => stream.write(data))
          proc.onExit(({ exitCode }) => finish(exitCode))
          stream.once('close', () => proc.kill())
        } else {
          const proc = spawn(python, ['-i'], { cwd, env })
          stream.pipe(proc.stdin)
          proc.stdout.pipe(stream, { end: false })
          proc.stderr.pipe(stream.stderr, { end: false })
          session.on('signal', (_accept, _reject, info) => proc.kill('SIG' + info.name))
          proc.on('close', finish)
          stream.once('close', () => proc.kill())
        }
      })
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
      await terminal("s = '" + '你好'.repeat(5000) + "'", 'paste')
      await terminal('\r', 'raw')
      const actual = await terminal("print('MATCH', len(s), s=='你好'*5000)\r", 'raw')
      assert.match(actual.output, /MATCH 10000 True/)
    } else {
      t.diagnostic('Interpreter did not advertise bracketed paste')
    }
    manager.closeExecSession(interactive.sessionId)
  })
}
