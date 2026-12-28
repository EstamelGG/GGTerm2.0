import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { stepCountIs, streamText } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { loadModules } from './load-modules.mjs'

const shell = {
  ok: true, state: 'running', running: true, sessionId: 'live', durationMs: 20,
  exitCode: null, succeeded: null, tty: true, hostAlias: 'server', hostId: 'h'
}
const scope = { threadId: 'thread-a', messageId: 'msg' }
const exec = { hostId: 'h', command: 'probe', reason: 'check', summary: 'inspect' }
const rows = Array.from({ length: 400 }, (_, id) => ({ id, group: id % 2, name: 'record' }))
const text = JSON.stringify(rows)

async function fixture(t, overrides = {}) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-builtin-results-'))
  app.getPath = () => dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { HostTargetGate } = await load('/src/main/agent/host-targets.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { ModelTranscriptCollector } = await load('/src/main/agent/model-transcript.ts')
  const host = { id: 'h', alias: 'server', username: 'test', hostname: 'server' }
  const gate = new ApprovalGate()
  t.after(() => gate.rejectAllPending())
  const parts = []
  const audits = []
  const command = { ...shell, output: text, stderr: 'warning' }
  const sshManager = {
    execUnified: async () => command,
    getExecSession: () => ({ ...shell, kind: 'remote', ownerThreadId: scope.threadId }),
    writeExecStdin: async () => command,
    readFile: async () => ({
      ok: true, path: '/logs.json', encoding: 'utf8', content: text, size: text.length, binary: false
    })
  }
  const executor = new AgentToolExecutor({
    hostTargets: HostTargetGate.fixed([host.id]),
    ...scope, db: { listHosts: () => [host], getAuditLogBySessionId: () => null },
    localDirs: [dir], localFiles: [], approvalGate: gate, sshManager, userGoal: 'inspect',
    approvalPolicy: 'full-auto', initialHosts: [host], upsertPart: part => parts.push(part),
    onAuditUpdate: entry => audits.push(entry), ...overrides
  })
  const tools = createAgentTools(executor)
  const collector = new ModelTranscriptCollector({
    resolveToolOutput: args => tools[args.toolName].toModelOutput?.(args)
  })
  const project = async (output, name = 'exec_command', toolCallId = 'fixture-call') =>
    (await tools[name].toModelOutput({ output, input: {}, toolCallId })).value
  let calls = 0
  const query = input => tools.query_tool_result.execute(input, { toolCallId: 'query-' + calls++ })
  return { dir, tools, collector, project, query, parts, audits, gate, command, load }
}

async function nextStep(tools, collector, name, input) {
  let next
  let raw
  const model = new MockLanguageModelV4({ doStream: async options => {
    next = options.prompt.find(message => message.role === 'tool')
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] })
      if (!next) controller.enqueue({
        type: 'tool-call', toolCallId: 'call', toolName: name, input: JSON.stringify(input)
      })
      controller.enqueue({
        type: 'finish', finishReason: { unified: next ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 30 }, outputTokens: { total: 5 } }
      })
      controller.close()
    } })
    return { stream }
  } })
  const stream = streamText({ model, tools: { [name]: tools[name] }, prompt: 'test', stopWhen: stepCountIs(2) })
  for await (const part of stream.fullStream) {
    if (part.type === 'error') throw part.error
    if (part.type === 'tool-error') throw part.error
    if (part.type === 'tool-call') collector.addToolCall(part)
    if (part.type === 'tool-result') {
      raw = part.output
      await collector.addToolResult(part)
    }
    if (part.type === 'finish-step') collector.finishStep()
  }
  const persisted = JSON.parse(JSON.stringify(collector.finalize()))
  assert.deepEqual(next.content[0].output, persisted[1].content[0].output)
  assert.ok(JSON.stringify(next).length < 4096)
  return { raw, result: next.content[0].output.value }
}

for (const name of ['exec_command', 'run_background_command', 'write_stdin', 'local_read_file', 'sftp_read']) {
  test(name + ' saves once, keeps raw UI data and sends the same queryable reference on replay', async t => {
    const { tools, dir, collector, query, parts } = await fixture(t)
    const path = join(dir, 'logs.json')
    writeFileSync(path, text)
    const input = {
      local_read_file: { path, reason: 'inspect', maxChars: 60000 },
      sftp_read: { path: '/logs.json', hostId: 'h', reason: 'inspect', maxChars: 60000 },
      write_stdin: { sessionId: 'live', chars: '' }
    }[name] ?? exec
    const { raw, result } = await nextStep(tools, collector, name, input)
    assert.equal(raw.output ?? raw.content, text)
    assert.equal(raw.outputFile, undefined)
    assert.ok(parts.some(part => part.liveOutput?.includes('record')))
    assert.equal(result.delivery, 'file')
    assert.equal(result.format, 'json')
    assert.equal(result.outputBytes, Buffer.byteLength(text))
    assert.equal(readFileSync(result.outputFile, 'utf8'), text)
    assert.deepEqual(readdirSync(dirname(result.outputFile)), [result.resultId])
    assert.match(result.note, /query_tool_result/)
    if (raw.running) {
      for (const field of [...Object.keys(shell), 'stderr']) assert.equal(result[field], raw[field], field)
    } else {
      assert.equal(result.encoding, raw.encoding)
      assert.equal(result.path, raw.path)
    }
    const page = await query({ resultId: result.resultId, where: { field: 'id', equals: 399 } })
    assert.deepEqual(page.rows, [rows.at(-1)])
  })
}

test('short built-in results keep their original structure beyond the MCP boundary', async t => {
  const { dir, project } = await fixture(t)
  for (const length of [0, 200, 201, 2000]) {
    const command = { ...shell, output: 'a'.repeat(length) }
    assert.deepEqual(await project(command), command)
    const file = { ok: true, content: 'b'.repeat(length), encoding: 'utf8', truncated: false }
    assert.deepEqual(await project(file, 'sftp_read'), file)
  }
  assert.equal(existsSync(join(dir, 'resource-library')), false)
})

test('no artifact is published for a pending or rejected command', async t => {
  const { dir, tools, project, gate } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const pending = tools.exec_command.execute(exec, { toolCallId: 'rejected' })
  assert.equal(existsSync(join(dir, 'resource-library')), false)
  assert.ok(gate.decide('rejected', 'rejected', scope))
  const raw = await pending
  assert.equal(raw.ok, false)
  assert.deepEqual(await project(raw), raw)
  assert.equal(existsSync(join(dir, 'resource-library')), false)
})

test('local restrictions and storage failure keep process controls and safe recovery advice', async t => {
  for (const disabled of [true, false]) {
    const { project, dir } = await fixture(t, { allowLocalExecution: !disabled })
    const root = join(dir, 'resource-library')
    if (!disabled) writeFileSync(root, 'blocked')
    const raw = {
      ...shell, ok: false, running: false, state: 'failed', succeeded: false, exitCode: 2,
      output: 'line\n'.repeat(6000), error: 'failed to open port', errorKind: 'transport'
    }
    const value = await project(raw)
    for (const key of ['ok', 'running', 'state', 'exitCode', 'succeeded', 'sessionId', 'error', 'errorKind']) {
      assert.equal(value[key], raw[key])
    }
    assert.equal(value.truncated, true)
    assert.equal(value.unavailable, true)
    assert.match(value.note, /do not.*rerun/i)
    assert.doesNotMatch(JSON.stringify(value), /outputFile|resultId|query_tool_result/)
    assert.ok(JSON.stringify(value).length < 4096)
    if (disabled) assert.equal(existsSync(root), false)
  }
})

test('source truncation is never presented as a complete or queryable file', async t => {
  const { project, query, load } = await fixture(t)
  const { capturePipeOutput } = await load('/src/main/shell/types.ts')
  const { ShellSessionBuffer } = await load('/src/main/shell/session-buffer.ts')
  const pty = new ShellSessionBuffer()
  pty.append('x'.repeat(8000))
  for (const raw of [
    { ...shell, ...capturePipeOutput(text, 5000) },
    { ...shell, ...pty.takeAgentOutput(5000) },
    { ...shell, truncated: true, output: '', stderr: '...[Truncated 134 earlier characters]\n' + 'x'.repeat(5000) },
    { ok: true, truncated: true, content: text.slice(0, 5000), encoding: 'utf8' }
  ]) {
    const value = await project(raw, raw.content ? 'sftp_read' : 'exec_command')
    assert.equal(value.truncated, true)
    assert.match(value.resultId, /\.partial\.txt$/)
    assert.match(value.note, /source.*truncated/i)
    assert.doesNotMatch(value.note, /query_tool_result/)
    assert.equal((await query({ resultId: value.resultId, rawOffset: 0 })).ok, false)
    assert.equal(readFileSync(value.outputFile, 'utf8'), raw.output || raw.content || raw.stderr)
  }
  const literal = '...[Truncated 134 earlier characters]\n' + 'x'.repeat(5000)
  const saved = await project({ ...shell, output: literal })
  assert.equal(saved.truncated, undefined)
  assert.equal((await query({ resultId: saved.resultId, rawOffset: 0 })).text, literal.slice(0, 500))
})

test('simultaneous stdout and stderr are independently recoverable, and call IDs can repeat', async t => {
  const { project, query } = await fixture(t)
  const raw = {
    ...shell, output: 'stdout\n'.repeat(5000), stderr: 'stderr\n'.repeat(5000),
    state: 'exited', exitCode: 7, succeeded: false, running: false
  }
  const [saved, replay] = await Promise.all([project(raw), project(raw)])
  assert.deepEqual(saved, replay)
  assert.equal(saved.exitCode, 7)
  assert.equal(saved.succeeded, false)
  for (const field of ['output', 'stderr']) {
    const result = await query({ resultId: saved.resultId, path: [field], limit: 1 })
    assert.deepEqual(result.rows, [raw[field].split('\n')[0]])
  }
  const other = await project({ ...raw, output: 'different\n'.repeat(8000) })
  assert.notEqual(other.resultId, saved.resultId)
  assert.ok(JSON.stringify(saved).length < 4096)
})

test('bounded raw excerpts recover single long lines, binary encodings and exact numeric text', async t => {
  const { project, query } = await fixture(t)
  const line = 'a'.repeat(499) + '🙂' + 'b'.repeat(4100)
  const output = await project({ ...shell, output: line })
  const first = await query({ resultId: output.resultId, rawOffset: 0 })
  assert.equal(first.text, 'a'.repeat(499))
  const next = await query({ resultId: output.resultId, rawOffset: first.nextRawOffset })
  assert.ok(next.text.startsWith('🙂'))
  assert.equal((await query({ resultId: output.resultId, rawOffset: 500 })).ok, false)
  const across = 'a'.repeat(65535) + '🙂' + '文'.repeat(30000)
  const { resultId } = await project({ ...shell, output: across })
  const middle = await query({ resultId, rawOffset: 65530 })
  assert.equal(middle.text, across.slice(65530, 66030))
  assert.equal(middle.totalChars, across.length)
  assert.equal(middle.nextRawOffset, 66030)
  const end = await query({ resultId, rawOffset: across.length - 1 })
  assert.equal(end.text, '文')
  assert.equal(end.nextRawOffset, undefined)
  assert.equal((await query({ resultId, rawOffset: across.length + 1 })).ok, false)
  const binary = await project({
    ok: true, binary: true, encoding: 'base64', content: Buffer.alloc(6000, 255).toString('base64')
  }, 'local_read_file')
  assert.equal(binary.encoding, 'base64')
  assert.equal((await query({ resultId: binary.resultId, rawOffset: 0 })).text, '/'.repeat(500))
  const json = '{"id":9007199254740993,"padding":"' + 'a'.repeat(7000) + '"}'
  const precise = await project({ ...shell, output: json })
  assert.equal((await query({ resultId: precise.resultId })).ok, false)
  assert.equal((await query({ resultId: precise.resultId, rawOffset: 0 })).text, json.slice(0, 500))
  assert.equal((await query({ resultId: precise.resultId, rawOffset: 0, offset: 1 })).ok, false)
})

test('a large command keeps its audit and execution state while the model sees only its reference', async t => {
  const { tools, collector, command, audits, parts, query } = await fixture(t)
  const marker = 'ERROR worker timeout job=17'
  const logs = 'some record\n'.repeat(1800)
  command.output = logs + marker + '\n' + logs
  command.state = 'exited'
  command.running = false
  command.succeeded = false
  command.exitCode = 2
  delete command.sessionId
  const { result, raw } = await nextStep(tools, collector, 'exec_command', { ...exec, maxChars: 60000 })
  assert.equal(result.succeeded, false)
  assert.equal(result.exitCode, 2)
  assert.equal(raw.output, command.output)
  assert.equal(readFileSync(result.outputFile, 'utf8'), command.output)
  assert.equal(JSON.stringify(result).includes(marker), false)
  assert.ok(parts.some(part => part.exitCode === 2 && part.liveOutput?.includes('some record')))
  assert.ok(audits.length > 0)
  assert.ok(!JSON.stringify(audits).includes(result.resultId))
  const errors = await query({ resultId: result.resultId, contains: 'ERROR', limit: 5 })
  assert.equal(errors.total, 3601)
  assert.deepEqual(errors.rows, [marker])
})
