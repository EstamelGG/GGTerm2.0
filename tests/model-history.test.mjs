import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const basePrepareParams = {
  threadId: 'thread-1',
  messageId: 'message-1',
  config: {
    baseURL: 'http://localhost',
    apiKey: 'fake',
    modelId: 'test-model'
  },
  contextWindow: 128_000,
  approvalPolicy: 'readonly-auto',
  localDirs: [],
  localFiles: [],
  hosts: [],
  onDelta() {},
  onPartUpdate() {},
  onAuditUpdate() {}
}

test('assistant history fallback excludes internal tool and approval records', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const history = [
    {
      id: 'user-1',
      role: 'user',
      parts: [{ id: 'u1', type: 'text', text: '清理日志' }]
    },
    {
      id: 'assistant-1',
      role: 'assistant',
      parts: [
        {
          id: 'a1',
          type: 'text',
          text: '我先检查磁盘状态。\n\n[操作审批：executed] 数据库主机 · journalctl\n原因：检查日志占用\n结果：已返回 500M\n\n[工具执行/exec_command] 数据库主机 · journalctl → 成功'
        },
        {
          id: 'a2',
          type: 'approval-request',
          toolCallId: 'call-1',
          hostId: 'host-1',
          hostAlias: '数据库主机',
          command: 'journalctl --disk-usage',
          reason: '检查日志占用',
          status: 'executed',
          resultSummary: '已返回 500M'
        },
        {
          id: 'a3',
          type: 'execution-badge',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          hostId: 'host-1',
          hostAlias: '数据库主机',
          command: 'journalctl --disk-usage',
          status: 'completed',
          resultSummary: '已返回 500M'
        },
        { id: 'a4', type: 'text', text: '检查完成。' }
      ]
    },
    {
      id: 'user-2',
      role: 'user',
      parts: [{ id: 'u2', type: 'text', text: '继续' }]
    }
  ]

  const { messages } = await runtime.prepareModelMessages(
    {
      ...basePrepareParams,
      history,
      abortSignal: new AbortController().signal
    },
    null,
    () => {}
  )

  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant', 'user']
  )
  const assistantContent =
    typeof messages[1].content === 'string'
      ? messages[1].content
      : JSON.stringify(messages[1].content)
  assert.match(assistantContent, /检查完成/)
  assert.doesNotMatch(assistantContent, /操作审批|工具执行记录|数据库主机|journalctl/)
  assert.doesNotMatch(assistantContent, /工具执行\/exec_command/)
})

test('stored native model transcripts replay tool calls and results in order', async t => {
  const load = await loadModules(t)
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  const transcript = [
    {
      role: 'assistant',
      content: [
        { type: 'text', text: '我先检查。' },
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          input: { hostId: 'host-1', command: 'uptime' }
        }
      ]
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          output: { type: 'json', value: { ok: true, output: 'up 1 day' } }
        }
      ]
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: '检查完成。' }]
    }
  ]
  const history = [
    {
      id: 'user-1',
      role: 'user',
      parts: [{ id: 'u1', type: 'text', text: '检查主机' }]
    },
    {
      id: 'assistant-1',
      role: 'assistant',
      parts: [{ id: 'a1', type: 'text', text: '检查完成。' }]
    },
    {
      id: 'user-2',
      role: 'user',
      parts: [{ id: 'u2', type: 'text', text: '继续' }]
    }
  ]

  const { messages } = await runtime.prepareModelMessages(
    {
      ...basePrepareParams,
      history,
      modelTranscriptsByMessageId: { 'assistant-1': transcript },
      abortSignal: new AbortController().signal
    },
    null,
    () => {}
  )

  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant', 'tool', 'assistant', 'user']
  )
  assert.deepEqual(messages[1], transcript[0])
  assert.deepEqual(messages[2], transcript[1])
  assert.deepEqual(messages[3], transcript[2])
})

test('runtime captures structured assistant/tool messages from the stream', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  app.getPath = () => '/tmp'
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  runtime.prepareModelMessages = async () => ({
    messages: [],
    estimatedTokens: 0
  })
  runtime.createAgent = () => ({
    stream: async () => ({
      fullStream: (async function* () {
        yield { type: 'start-step' }
        yield { type: 'text-start', id: 't1' }
        yield { type: 'text-delta', id: 't1', text: '我先检查。' }
        yield { type: 'text-end', id: 't1' }
        yield {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          input: { hostId: 'host-1', command: 'uptime' }
        }
        yield {
          type: 'tool-result',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          input: { hostId: 'host-1', command: 'uptime' },
          output: { ok: true, output: 'up 1 day' }
        }
        yield { type: 'finish-step', usage: { inputTokens: 1, outputTokens: 1 } }
        yield {
          type: 'steering-message',
          id: 'steer-1',
          message: { role: 'user', content: '补充要求' }
        }
        yield { type: 'start-step' }
        yield { type: 'text-start', id: 't2' }
        yield { type: 'text-delta', id: 't2', text: '检查完成。' }
        yield { type: 'text-end', id: 't2' }
        yield { type: 'finish-step', usage: { inputTokens: 1, outputTokens: 1 } }
      })()
    })
  })

  const { parts, modelTranscript } = await runtime.run({
    ...basePrepareParams,
    localDirs: ['/tmp'],
    history: [],
    acceptSteering: () => ({ id: 'steer-1', type: 'steering', text: '补充要求' }),
    abortSignal: new AbortController().signal
  })

  assert.deepEqual(
    parts.filter((part) => part.type === 'text').map((part) => part.text),
    ['我先检查。', '检查完成。']
  )
  assert.ok(modelTranscript)
  assert.deepEqual(
    modelTranscript.map((message) => message.role),
    ['assistant', 'tool', 'user', 'assistant']
  )
  assert.deepEqual(modelTranscript[0].content[1], {
    type: 'tool-call',
    toolCallId: 'call-1',
    toolName: 'exec_command',
    input: { hostId: 'host-1', command: 'uptime' }
  })
  assert.deepEqual(modelTranscript[1].content[0], {
    type: 'tool-result',
    toolCallId: 'call-1',
    toolName: 'exec_command',
    output: { type: 'json', value: { ok: true, output: 'up 1 day' } }
  })
  assert.equal(modelTranscript[2].content, '补充要求')
  assert.doesNotMatch(JSON.stringify(modelTranscript), /操作审批/)
})

test('runtime stores model-visible tool output in persisted transcripts', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  app.getPath = () => '/tmp'
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  runtime.prepareModelMessages = async () => ({
    messages: [],
    estimatedTokens: 0
  })
  const rawOutput = {
    ok: true,
    delivery: 'file',
    text: 'x'.repeat(5000),
    outputFile: '/tmp/mcp-result.json',
    outputChars: 5000
  }
  runtime.createAgent = (params) => {
    params.onToolsPrepared?.({
      mcp_eve_get_wallet_journal: {
        toModelOutput: ({ output }) => ({
          type: 'json',
          value: {
            ok: output.ok,
            delivery: output.delivery,
            outputFile: output.outputFile,
            outputChars: output.outputChars
          }
        })
      }
    })
    return {
      stream: async () => ({
        fullStream: (async function* () {
          yield { type: 'start-step' }
          yield {
            type: 'tool-call',
            toolCallId: 'call-mcp',
            toolName: 'mcp_eve_get_wallet_journal',
            input: { character: '2114667364' }
          }
          yield {
            type: 'tool-result',
            toolCallId: 'call-mcp',
            toolName: 'mcp_eve_get_wallet_journal',
            input: { character: '2114667364' },
            output: rawOutput
          }
          yield { type: 'finish-step', usage: { inputTokens: 1, outputTokens: 1 } }
        })()
      })
    }
  }

  const { modelTranscript } = await runtime.run({
    ...basePrepareParams,
    localDirs: ['/tmp'],
    history: [],
    abortSignal: new AbortController().signal
  })

  assert.ok(modelTranscript)
  assert.deepEqual(modelTranscript[1].content[0], {
    type: 'tool-result',
    toolCallId: 'call-mcp',
    toolName: 'mcp_eve_get_wallet_journal',
    output: {
      type: 'json',
      value: {
        ok: true,
        delivery: 'file',
        outputFile: '/tmp/mcp-result.json',
        outputChars: 5000
      }
    }
  })
  assert.doesNotMatch(JSON.stringify(modelTranscript), /xxxxxxxxxx/)
})

test('database stores compressed model transcripts and copies them when forking', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const thread = db.insertThread(
    createThreadRecord(
      'thread-history',
      {
        title: 'history',
        projectId: null,
        localDirs: [],
        localFiles: [],
        hostIds: []
      },
      db.getSettings()
    )
  )
  db.upsertMessage({
    id: 'msg-history',
    threadId: thread.id,
    role: 'assistant',
    parts: [{ id: 'p1', type: 'text', text: '完成' }],
    createdAt: 1
  })
  const transcript = [
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'x'.repeat(6000) },
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          input: { command: 'date' }
        }
      ]
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          output: { type: 'text', value: 'ok' }
        }
      ]
    }
  ]
  db.saveMessageModelTranscript('msg-history', thread.id, transcript)

  assert.deepEqual(
    db.getModelTranscriptsByThread(thread.id)['msg-history'],
    transcript
  )

  const forked = db.forkThread(thread.id)
  assert.ok(forked)
  const forkedMessage = forked.messages[0]
  assert.ok(forkedMessage)
  assert.deepEqual(
    db.getModelTranscriptsByThread(forked.thread.id)[forkedMessage.id],
    transcript
  )
})
