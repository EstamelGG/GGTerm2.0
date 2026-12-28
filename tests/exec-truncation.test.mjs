import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { buildUnifiedExecResult } = await loader.load('/src/main/shell/exec-session-helpers.ts')
const { ShellSessionBuffer } = await loader.load('/src/main/shell/session-buffer.ts')

function session(ptyBuffer = null) {
  return {
    kind: 'local', hostAlias: 'local', id: 'session', closed: false,
    stdoutChunk: '', stderrChunk: '', ptyBuffer, tty: Boolean(ptyBuffer)
  }
}
const read = current => buildUnifiedExecResult(current, Date.now(), 400)

test('pipe truncation is per returned chunk, on stdout and stderr independently of the process outcome', () => {
  const current = session()
  current.stdoutChunk = 'a'.repeat(400)
  current.stderrChunk = '...[Truncated 134 earlier characters]'
  const intact = read(current)
  assert.equal(Object.hasOwn(intact, 'truncated'), false)
  assert.equal(intact.output.length, 400)
  assert.equal(intact.stderr, '...[Truncated 134 earlier characters]')

  current.stdoutChunk = 'begin' + 'x'.repeat(900) + 'end'
  const running = read(current)
  assert.equal(running.truncated, true)
  assert.equal(running.running, true)
  assert.match(running.output, /^begin[\s\S]*end$/)
  assert.equal(Object.hasOwn(read(current), 'truncated'), false)

  current.closed = true
  current.state = 'exited'
  current.exitCode = 13
  current.stderrChunk = 'y'.repeat(401)
  const done = read(current)
  assert.equal(done.truncated, true)
  assert.equal(done.ok, true)
  assert.equal(done.succeeded, false)
  assert.equal(done.exitCode, 13)
  assert.equal(done.output, '')
  assert.match(done.stderr, /\.\.\.\[/)
})

test('PTY truncation tracks lost buffer data even when the remaining sanitized output fits', () => {
  const buffer = new ShellSessionBuffer(16, 500)
  const current = session(buffer)
  buffer.append('\x1b[32m'.repeat(80) + 'kept')
  const sanitized = read(current)
  assert.equal(sanitized.output, 'kept')
  assert.equal(Object.hasOwn(sanitized, 'truncated'), false)
  buffer.append('lost' + '\x1b[32m'.repeat(99) + 'shown')
  const cropped = read(current)
  assert.equal(cropped.output, 'shown')
  assert.equal(cropped.truncated, true)
  buffer.append('ok')
  assert.equal(Object.hasOwn(read(current), 'truncated'), false)
  buffer.append('t'.repeat(498) + '!!')
  const capped = read(current)
  assert.equal(capped.truncated, true)
  assert.ok(capped.output.endsWith('t'.repeat(398) + '!!'))
  buffer.append('lost' + '\x1b[32m'.repeat(100))
  const empty = read(current)
  assert.equal(empty.output, '')
  assert.equal(empty.truncated, true)
})

async function toolsFor(t) {
  const { HostTargetGate } = await loader.load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await loader.load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await loader.load('/src/main/agent/tools.ts')
  const { ApprovalGate } = await loader.load('/src/main/agent/approval-gate.ts')
  const { LocalShellManager } = await loader.load('/src/main/local/local-shell-manager.ts')
  const { SshManager } = await loader.load('/src/main/ssh/ssh-manager.ts')
  const host = { id: 'fixture', hostname: 'localhost', username: 'test', alias: 'fixture' }
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-exec-capture-'))
  const sshManager = new SshManager()
  const localShellManager = new LocalShellManager()
  t.after(() => {
    sshManager.disposeAll()
    localShellManager.disposeAll()
    rmSync(dir, { recursive: true, force: true })
  })
  sshManager.acquirePooledChain = async () => ({
    ok: true, lease: {
      release() {},
      targetClient: {
        exec(command, _, done) {
          const stream = new PassThrough()
          stream.stderr = new PassThrough()
          done(null, stream)
          setImmediate(() => {
            stream.write(command === 'large' ? 'x'.repeat(260000) : 'x'.repeat(500))
            stream.emit('close', 0)
          })
        }
      }
    }
  })
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed([host.id]),
    threadId: 'thread', messageId: 'message', approvalPolicy: 'full-auto', userGoal: 'test',
    db: { listHosts: () => [host], getAuditLogBySessionId: () => null },
    localDirs: [dir], localFiles: [], initialHosts: [host], approvalGate: new ApprovalGate(),
    sshManager, localShellManager, upsertPart() {}
  })
  const tools = createAgentTools(executor)
  return (name, input) => tools[name].execute(
    { reason: 'test', maxChars: 400, ...input }, { toolCallId: name }
  )
}

test('SSH PTY and background commands return the flag on raw tool results', async t => {
  const run = await toolsFor(t)
  for (const [name, command] of [['exec_command', 'pty'], ['run_background_command', 'large']]) {
    const result = await run(name, { command, hostId: 'fixture', tty: name === 'exec_command' })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.truncated, true)
    assert.equal(result.exitCode, 0)
  }
})

test('local shell write_stdin preserves stderr truncation, without adding fields to an intact poll',
  { skip: process.platform === 'win32', timeout: 10000 }, async t => {
    const run = await toolsFor(t)
    const initial = await run('exec_command', {
      hostId: '-1', shell: 'sh', command: 'read line; printf "%0600d" 0 >&2; exit 7', yieldMs: 200
    })
    assert.ok(initial.sessionId, initial.error)
    assert.equal(Object.hasOwn(initial, 'truncated'), false)
    const done = await run('write_stdin', { sessionId: initial.sessionId, chars: 'go\n' })
    assert.equal(done.truncated, true)
    assert.equal(done.exitCode, 7)
    assert.equal(done.succeeded, false)
  })
