import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { MockLanguageModelV3 } from 'ai/test'
import { createServer } from 'vite'
import { prepareShellReview } from '../src/main/agent/shell-review.ts'
import { ExecTranscript } from '../src/main/shell/exec-transcript.ts'

test('terminal snapshot is bounded, non-consuming and retains the last prompt', () => {
  const log = new ExecTranscript()
  log.append('old\n'.repeat(300000))
  log.append('\x1b[33mContinue? [Y/n]\x1b[0m')
  const tail = log.recentOutput()
  assert.ok(tail.length <= 16384)
  assert.equal(tail, log.recentOutput())
  const review = prepareShellReview({
    command: 'setup', recentOutput: tail, input: '\r', hostAlias: 'test', goal: '', reason: ''
  })
  assert.ok(review.recentOutput.length <= 4096)
  assert.ok(review.recentOutput.endsWith('Continue? [Y/n]'))
  assert.equal(review.input, '\r')
})

test('mask command credentials, terminal secrets and duplicate values in review metadata', () => {
  const review = prepareShellReview({
    command: 'TOKEN=secretOne setup --password "secret Two" https://user:secretThree@example.test',
    recentOutput: [
      'Authorization: Bearer secretFour',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nsecretFive\n-----END OPENSSH PRIVATE KEY-----',
      '{"api_key":"secretSix"}',
      'Cookie: auth=secretSeven',
      '[sudo] password for tester: '
    ].join('\n'),
    input: 'secretEight\n',
    hostAlias: 'test',
    goal: 'use secretEight',
    reason: 'using secretOne',
    summary: 'using secret Two'
  })
  assert.doesNotMatch(JSON.stringify(review), /secret/i)
  assert.equal(review.input, '[已脱敏]')
})

test('preserve a long input beyond the UI preview and remove repeated credentials', () => {
  const review = prepareShellReview({
    command: 'curl -H "Authorization: Bearer protectedValue" https://example.test',
    recentOutput: 'Rotate token? [Y/n]',
    input: 'n\n' + ' '.repeat(160) + 'echo marker\n',
    hostAlias: 'test',
    goal: 'use protectedValue',
    reason: 'use protectedValue'
  })
  assert.doesNotMatch(JSON.stringify(review), /protectedValue/)
  assert.match(review.command, /example.test/)
  assert.ok(review.input.endsWith('echo marker\n'))
})

test('agent shell policy and review payload', async (t) => {
  const server = await createServer({
    configFile: false,
    ssr: { noExternal: ['electron'] },
    plugins: [{
      name: 'mock-electron',
      enforce: 'pre',
      resolveId: id => id === 'electron' ? '\0mock-electron' : null,
      load: id => id === '\0mock-electron' ? 'export const app = {}, shell = {}' : null
    }],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true }
  })
  t.after(() => server.close())
  const { AgentToolExecutor } = await server.ssrLoadModule('/src/main/agent/tool-runtime.ts')
  const { ApprovalGate } = await server.ssrLoadModule('/src/main/agent/approval-gate.ts')
  const { createAgentTools } = await server.ssrLoadModule('/src/main/agent/tools.ts')
  const model = new MockLanguageModelV3({
    doGenerate: {
      content: [{ type: 'text', text: '{"needsApproval":false,"reason":"test"}' }],
      finishReason: { unified: 'stop' }, usage: { inputTokens: {}, outputTokens: {} }, warnings: []
    }
  })
  const calls = []
  const audits = []
  const parts = []
  const approvals = []
  const gate = new ApprovalGate()
  gate.waitForDecision = async (request) => {
    approvals.push(request)
    return 'rejected'
  }
  const result = { ok: true, exitCode: 0, output: '', durationMs: 1 }
  const manager = (kind) => ({
    getExecSession: id => id === kind ? {
      sessionId: id, kind, hostAlias: kind, ownerThreadId: 'thread', command: 'setup --token privateValue'
    } : null,
    getExecSessionTail: () => kind === 'local' ? 'Update now? [Y/n]' : '请输入密码：',
    writeExecStdin: async (id, input) => { calls.push(input); return result },
    execUnified: async command => { calls.push(command); return result }
  })
  const executor = new AgentToolExecutor({
    initialHosts: [], localDirs: [process.cwd()], localFiles: [], threadId: 'thread',
    approvalPolicy: 'readonly-auto', approvalGate: gate, model, userGoal: 'test',
    localShellManager: manager('local'), sshManager: manager('remote'),
    upsertPart: part => parts.push(part), onAuditUpdate: entry => audits.push(entry)
  })
  const tools = createAgentTools(executor)
  let id = 0
  const send = (sessionId, chars) => tools.write_stdin.execute(
    { sessionId, chars }, { toolCallId: String(++id) }
  )
  const exec = (command, hostId = '-1') => tools.exec_command.execute(
    { command, hostId, cwd: process.cwd(), summary: 'test', reason: 'test' }, { toolCallId: String(++id) }
  )
  await send('local', 'n\n')
  await send('remote', 'hiddenValue\n')
  assert.deepEqual(calls, ['n\n', 'hiddenValue\n'])
  const prompts = JSON.stringify(model.doGenerateCalls)
  const prompt = model.doGenerateCalls[0].prompt.find(message => message.role === 'user')
  assert.ok(prompt.content[0].text.includes('"input":"n\\n"'))
  assert.match(prompts, /setup --token/)
  assert.match(prompts, /Update now/)
  assert.match(prompts, /请输入密码/)
  assert.doesNotMatch(JSON.stringify([prompts, parts, audits]), /privateValue|hiddenValue/)
  assert.doesNotMatch(JSON.stringify([parts, audits]), /Update now/)
  const count = audits.length
  await send('local', '')
  assert.equal(audits.length, count)
  await exec('ls')
  assert.equal(model.doGenerateCalls.length, 2)
  await exec('setup --token privateValue')
  assert.equal(model.doGenerateCalls.length, 3)
  assert.equal(calls.at(-1), 'setup --token privateValue')
  assert.doesNotMatch(JSON.stringify([model.doGenerateCalls, parts, audits]), /privateValue/)
  executor.deps.approvalPolicy = 'confirm-all'
  await exec('ls')
  await send('local', 'y\n')
  assert.equal(approvals.length, 2)
  assert.equal(calls.length, 5)
  executor.deps.approvalPolicy = 'full-auto'
  await exec('setup')
  await send('local', 'y\n')
  assert.equal(approvals.length, 2)
  assert.equal(model.doGenerateCalls.length, 3)
  assert.deepEqual(calls.slice(-2), ['setup', 'y\n'])
  assert.equal((await exec('ls', '')).ok, false)
  assert.equal((await send('unknown', 'y')).ok, false)
})
