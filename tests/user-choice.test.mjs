import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const choiceContext = {
  threadId: 'thread-1',
  messageId: 'message-1',
  toolCallId: 'tool-1',
  question: '要检查哪个目标？',
  options: [
    { id: 'option-1', label: '本机' },
    { id: 'option-2', label: 'Wireguard' }
  ],
  allowOther: true
}

test('user choice gate resolves a selected option and supports custom input', async t => {
  const load = await loadModules(t)
  const { UserChoiceGate } = await load('/src/main/agent/user-choice-gate.ts')
  const gate = new UserChoiceGate()
  const pending = gate.waitForResponse(choiceContext)
  assert.equal(gate.isActive('tool-1'), true)
  assert.equal(
    gate.respond({
      threadId: 'other-thread',
      messageId: 'message-1',
      toolCallId: 'tool-1',
      selectedOptionId: 'option-1'
    }).accepted,
    false
  )
  const selected = gate.respond({
    threadId: 'thread-1',
    messageId: 'message-1',
    toolCallId: 'tool-1',
    selectedOptionId: 'option-2'
  })
  assert.equal(selected.accepted, true)
  assert.equal(selected.answer, 'Wireguard')
  assert.deepEqual(await pending, {
    outcome: 'answered',
    answer: 'Wireguard',
    selectedOptionId: 'option-2',
    isCustom: false
  })
  assert.equal(
    gate.respond({
      threadId: 'thread-1',
      messageId: 'message-1',
      toolCallId: 'tool-1',
      selectedOptionId: 'option-1'
    }).answer,
    'Wireguard'
  )

  const customPending = gate.waitForResponse({
    ...choiceContext,
    toolCallId: 'tool-2',
    allowOther: true
  })
  const custom = gate.respond({
    threadId: 'thread-1',
    messageId: 'message-1',
    toolCallId: 'tool-2',
    customText: '  全部已授权主机  '
  })
  assert.equal(custom.accepted, true)
  assert.equal(custom.isCustom, true)
  assert.equal(custom.answer, '全部已授权主机')
  assert.deepEqual(await customPending, {
    outcome: 'answered',
    answer: '全部已授权主机',
    isCustom: true
  })
})

test('user choice gate rejects invalid answers and settles pending choices on abort', async t => {
  const load = await loadModules(t)
  const { UserChoiceGate } = await load('/src/main/agent/user-choice-gate.ts')
  const gate = new UserChoiceGate()
  const noOtherPending = gate.waitForResponse({
    ...choiceContext,
    toolCallId: 'tool-no-other',
    allowOther: false
  })
  const noOther = gate.respond({
    threadId: 'thread-1',
    messageId: 'message-1',
    toolCallId: 'tool-no-other',
    customText: '不允许'
  })
  assert.equal(noOther.accepted, false)
  assert.match(noOther.error, /不支持自由输入/)
  assert.equal(gate.isActive('tool-no-other'), true)
  gate.rejectAllPending()
  assert.deepEqual(await noOtherPending, { outcome: 'cancelled' })
  assert.equal(
    gate.respond({
      threadId: 'thread-1',
      messageId: 'message-1',
      toolCallId: 'tool-no-other',
      selectedOptionId: 'option-1'
    }).accepted,
    false
  )

  const controller = new AbortController()
  const pending = gate.waitForResponse(
    { ...choiceContext, toolCallId: 'tool-abort' },
    controller.signal
  )
  controller.abort()
  assert.deepEqual(await pending, { outcome: 'cancelled' })
  assert.equal(gate.isActive('tool-abort'), false)
})

test('task activity merges adjacent command and host operations with category counts', async t => {
  const load = await loadModules(t)
  const { getTaskActivityLayout: layout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )
  const commands = Array.from({ length: 4 }, (_, index) => ({
    id: `cmd-${index}`,
    type: 'execution-badge',
    toolName: 'exec_command',
    hostAlias: '本机',
    command: `echo ${index}`,
    status: 'completed'
  }))
  const hostOperation = {
    id: 'host-1',
    type: 'execution-badge',
    toolName: 'list_hosts',
    hostAlias: '主机资产',
    command: '读取主机列表',
    status: 'completed'
  }
  const merged = layout([...commands.slice(0, 2), hostOperation, ...commands.slice(2)])
  assert.equal(merged.steps.length, 1)
  assert.equal(merged.steps[0].type, 'process')
  assert.deepEqual(merged.steps[0].segments, [
    { category: 'command', count: 4, running: 0 },
    { category: 'host', count: 1, running: 0 }
  ])
  assert.equal(merged.steps[0].entries.length, 5)

  const pendingChoice = {
    id: 'choice-1',
    type: 'user-choice-request',
    toolCallId: 'tool-choice',
    question: '选择检查目标',
    options: choiceContext.options,
    allowOther: true,
    status: 'pending'
  }
  const waiting = layout([pendingChoice])
  assert.equal(waiting.status, '等待你的选择')
  assert.equal(waiting.steps[0].type, 'user-choice-request')
})

test('ask_user_choice renders a persistent card, waits for input and returns the answer', async t => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { UserChoiceGate } = await load('/src/main/agent/user-choice-gate.ts')
  const gate = new UserChoiceGate()
  const parts = []
  const executor = new AgentToolExecutor({
    db: {},
    sshManager: {},
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'thread-1',
    approvalGate: new ApprovalGate(),
    userChoiceGate: gate,
    model: {},
    approvalPolicy: 'readonly-auto',
    threadId: 'thread-1',
    messageId: 'message-1',
    localDirs: [],
    localFiles: [],
    initialHosts: [],
    userGoal: '',
    upsertPart: (part) => parts.push(part)
  })
  const tools = createAgentTools(executor)
  const ask = tools.ask_user_choice
  assert.ok(ask)
  const running = ask.execute(
    {
      title: '检查目标',
      question: '要检查哪个目标？',
      options: [
        { label: '本机', description: '检查本机 shell 历史' },
        { label: 'Wireguard', recommended: true }
      ],
      allowOther: true,
      otherLabel: '其他主机'
    },
    {
      toolCallId: 'tool-choice',
      messages: [],
      abortSignal: new AbortController().signal
    }
  )
  await Promise.resolve()
  assert.equal(parts.length, 1)
  assert.equal(parts[0].type, 'user-choice-request')
  assert.equal(parts[0].status, 'pending')
  assert.equal(parts[0].allowOther, true)
  assert.equal(parts[0].options[0].id, 'option-1')
  const response = gate.respond({
    threadId: 'thread-1',
    messageId: 'message-1',
    toolCallId: 'tool-choice',
    customText: '10.0.0.8'
  })
  assert.equal(response.accepted, true)
  const result = await running
  assert.equal(result.ok, true)
  assert.equal(result.answer, '10.0.0.8')
  assert.equal(result.isCustom, true)
  assert.equal(parts.length, 2)
  assert.equal(parts[1].status, 'answered')
  assert.equal(parts[1].answer, '10.0.0.8')
  assert.equal(parts[1].isCustom, true)
})
