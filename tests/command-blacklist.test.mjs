import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('command blacklist compiles keywords into bounded case-insensitive regexes', async t => {
  const load = await loadModules(t)
  const {
    DEFAULT_COMMAND_BLACKLIST,
    findBlacklistedCommandMatch,
    normalizeCommandBlacklist
  } = await load('/src/shared/command-blacklist.ts')
  const match = (command, blacklist = DEFAULT_COMMAND_BLACKLIST) =>
    findBlacklistedCommandMatch(command, blacklist)

  assert.equal(match('ls -la'), null)
  assert.equal(match('echo rm -rf /tmp/x'), 'rm')
  assert.equal(match('rm -rf /tmp/x'), 'rm')
  assert.equal(match('ls && sudo /bin/rm -f x'), 'rm')
  assert.equal(match('rmote --help'), null)
  assert.equal(match('confirm --help'), null)
  assert.equal(match('bash -lc "echo ok; shutdown -h now"'), 'shutdown')
  assert.equal(match('echo $(rm -rf x)'), 'rm')
  assert.equal(match('echo `rm -rf x`'), 'rm')
  assert.equal(match('mkfs.ext4 /dev/sda'), 'mkfs')
  assert.equal(match('timeout -s KILL 5 rm -f x'), 'rm')
  assert.equal(match('env FOO=1 rm -f x'), 'rm')
  assert.equal(match('ls | xargs rm'), 'rm')
  assert.equal(match('cmd /c "del C:\\\\temp\\\\x"'), 'del')
  assert.equal(match('C:\\\\Windows\\\\System32\\\\format.com C:'), 'format')
  assert.equal(
    match('powershell -Command "Remove-Item C:\\\\temp -Recurse"'),
    'remove-item'
  )
  assert.equal(match('git reset --hard HEAD~1', ['git reset --hard']), 'git reset --hard')
  assert.equal(match('git   reset   --hard HEAD~1', ['git reset --hard']), 'git reset --hard')
  assert.equal(match('echo git reset --hard', ['git reset --hard']), 'git reset --hard')
  assert.equal(match('xxrmxx'), null)
  assert.equal(match('fooXbar', ['foo.bar']), null)
  assert.equal(match('foo.bar --flag', ['foo.bar']), 'foo.bar')
  assert.deepEqual(
    normalizeCommandBlacklist([' rm ', 'RM', ' shutdown   now ', 'mkfs*', '']),
    ['rm', 'shutdown now', 'mkfs']
  )
})

test('blacklisted commands force approval even in full-auto mode', async t => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const gate = new ApprovalGate()
  const parts = []
  let executions = 0
  const executor = new AgentToolExecutor({
    db: { getSettings: () => ({ commandBlacklist: ['rm'] }) },
    approvalGate: gate,
    approvalPolicy: 'full-auto',
    threadId: 'thread',
    messageId: 'message',
    initialHosts: [],
    localDirs: [],
    localFiles: [],
    upsertPart: (part) => parts.push(part)
  })
  const run = (toolCallId, commandText) =>
    executor.runGated({
      toolName: 'exec_command',
      toolCallId,
      category: 'mutation',
      hostAlias: '本机',
      action: commandText,
      commandText,
      reason: '测试命令审批',
      audit: false,
      execute: async () => {
        executions += 1
        return { ok: true }
      }
    })

  await run('tool-safe', 'echo hello')
  assert.equal(executions, 1)
  assert.equal(parts.some((part) => part.type === 'approval-request'), false)

  const scope = { threadId: 'thread', messageId: 'message' }
  const pending = run('tool-danger', 'sudo rm -rf /tmp/example')
  for (let index = 0; index < 20 && !gate.isActive('tool-danger', scope); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  assert.equal(gate.isActive('tool-danger', scope), true)
  assert.equal(executions, 1)
  const approval = parts.findLast((part) => part.type === 'approval-request')
  assert.match(approval.reason, /命中命令黑名单「rm」/)
  assert.equal(approval.status, 'pending')

  assert.equal(gate.approvePending(scope), 0)
  assert.equal(gate.isActive('tool-danger', scope), true)
  const context = gate.decide('tool-danger', 'approved', {
    threadId: 'thread',
    messageId: 'message'
  })
  assert.ok(context)
  await pending
  assert.equal(executions, 2)
})
