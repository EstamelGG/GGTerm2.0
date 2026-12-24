import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const [{ ExecTranscript, isPythonRepl }, { ShellSessionBuffer }] = await Promise.all([
  loader.load('/src/main/shell/exec-transcript.ts'),
  loader.load('/src/main/shell/session-buffer.ts')
])

test('incremental reads cross the history limit without replaying the entire window', () => {
  const log = new ExecTranscript()
  log.append('a'.repeat(1_000_000))
  const cursor = log.offset
  log.append('新输出')
  assert.equal(log.read(cursor).transcript, '新输出')
  assert.equal(log.read(log.offset).transcript, '')
  assert.equal(log.read(0).transcript.length, 1_000_000)
  assert.equal(log.read(0).offset, 1_000_003)
  log.append('😀' + 'b'.repeat(999_999))
  assert.equal(log.read().transcript, 'b'.repeat(999_999))
})

test('confirmation with missing, split or native echo is shown exactly once', () => {
  for (const chunks of [['Abort.\r\n'], ['n', '\r\nAbort.\r\n'], ['\r\nAbort.\r\n']]) {
    const log = new ExecTranscript()
    log.append('Continue? [Y/n] ')
    const cursor = log.offset
    log.noteInput('n\n')
    for (const chunk of chunks) log.append(chunk)
    log.finish()
    assert.equal(log.read(cursor).transcript, 'n\r\nAbort.\r\n')
  }
  const silent = new ExecTranscript()
  silent.append('Continue? [Y/n] ')
  silent.noteInput('n\r')
  silent.finish()
  assert.equal(silent.read().transcript, 'Continue? [Y/n] n\r\n')
})

test('never fabricate hidden inputs, credentials, or cursor movement', () => {
  for (const prompt of ['Password: ', '验证码：', 'Token: ', 'PIN [Y/n] ', '']) {
    const log = new ExecTranscript()
    log.append(prompt)
    for (const text of ['secret\n', '\x1b[A', 'n\r']) log.noteInput(text)
    log.finish()
    assert.equal(log.read().transcript, prompt)
  }
})

test('only standalone Python REPLs qualify for code input, explicit PTYs keep native echo', () => {
  assert.equal(isPythonRepl('/usr/bin/python3.11 -i'), true)
  assert.equal(isPythonRepl('python3 -i'), true)
  assert.equal(isPythonRepl('python3 -i script.py'), false)
  assert.equal(isPythonRepl('python3 -i | cat'), false)
  const log = new ExecTranscript('python3 -i', true)
  log.append('>>> ')
  log.noteInput('1+1\n')
  log.append('1+1\r\n2\r\n>>> ')
  assert.equal(log.read().transcript, '>>> 1+1\r\n2\r\n>>> ')
})

test('pipe replay interleaves Python lines, split prompts and blank submissions', () => {
  const log = new ExecTranscript('python3 -i')
  log.append('Python\n>>> ')
  const after = log.offset
  log.noteInput('for i in range(2):\n    print(i)\n')
  log.append('..')
  log.append('. ... ')
  log.noteInput('\n')
  log.append('0\n1\n>>> ')
  log.noteInput('import math\nmath.sqrt(-1)\n')
  log.append('>>> Traceback\nValueError\n>>> ')
  assert.equal(
    log.read(after).transcript,
    'for i in range(2):\n...     print(i)\n... \n0\n1\n>>> import math\n>>> math.sqrt(-1)\nTraceback\nValueError\n>>> '
  )
  log.noteInput('getpass.getpass()\nsecret\n')
  log.append('Password: ')
  log.noteInput('more-secret\n')
  log.append('\n>>> ')
  assert.ok(!log.read().transcript.includes('secret'))
})

test('literal prompt text in stdout does not consume a pending Python line', () => {
  const log = new ExecTranscript('python3 -i')
  log.append('>>> ', 'stderr')
  log.noteInput('print(">>> ")\n2+2\n')
  log.append('>>> \n', 'stdout')
  log.append('>>> ', 'stderr')
  log.append('4\n', 'stdout')
  assert.equal(log.read().transcript, '>>> print(">>> ")\n>>> \n>>> 2+2\n4\n')
})

test('terminal drains after exit and preserves split UTF-8, surrogate pairs and ANSI', async () => {
  const buffer = new ShellSessionBuffer(1000, 0)
  const value = 'a'.repeat(199) + '😀中文\x1b[31mRED\x1b[0m'
  for (const byte of Buffer.from(value)) buffer.append(Buffer.from([byte]))
  buffer.markClosed()
  const first = await buffer.readRaw(0, 200)
  const last = await buffer.readRaw(0, 200)
  assert.equal(first.closed, false)
  assert.equal(first.output.length, 199)
  assert.equal(last.closed, true)
  assert.equal(first.output + last.output, value)
})
