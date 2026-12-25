import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('thread export bundle contains complete debug data', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const { aiDebugStore } = await load('/src/main/agent/ai-debug-store.ts')
  const {
    THREAD_EXPORT_FORMAT,
    THREAD_EXPORT_VERSION,
    buildThreadExportBundle,
    buildThreadExportFileName,
    sanitizeThreadExportFilename
  } = await load('/src/main/thread-export.ts')

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const threadId = 'thread-export-test'
  t.after(() => aiDebugStore.clear(threadId))

  const project = db.insertProject(
    createProjectRecord('project-debug', {
      name: '调试项目',
      prompt: '始终保留原始命令输出用于排查',
      localDirs: [],
      localFiles: [],
      hostIds: []
    })
  )
  const thread = db.insertThread(
    createThreadRecord(
      threadId,
      {
        title: '排查: MCP/导出? 会话',
        projectId: project.id,
        localDirs: ['/tmp/work'],
        localFiles: ['/tmp/work/input.json'],
        hostIds: ['host-1']
      },
      db.getSettings()
    )
  )
  db.insertThread(
    createThreadRecord(
      'thread-other',
      {
        title: '其他会话',
        projectId: null,
        localDirs: [],
        localFiles: [],
        hostIds: []
      },
      db.getSettings()
    )
  )

  db.upsertMessage({
    id: 'msg-user',
    threadId,
    role: 'user',
    parts: [{ id: 'user-text', type: 'text', text: '帮我排查这个 JSON 输出' }],
    createdAt: 100
  })
  db.upsertMessage({
    id: 'msg-assistant',
    threadId,
    role: 'assistant',
    parts: [
      { id: 'reasoning', type: 'reasoning', text: '先检查工具输出', isComplete: true },
      { id: 'text', type: 'text', text: '已定位问题。' },
      {
        id: 'badge',
        type: 'execution-badge',
        toolCallId: 'call-1',
        toolName: 'exec_command',
        hostId: 'host-1',
        hostAlias: '测试主机',
        command: 'jq . /tmp/work/input.json',
        status: 'completed',
        resultSummary: '输出有效',
        output: '{"ok":true}'
      }
    ],
    createdAt: 200,
    status: 'completed'
  })

  const transcript = [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'exec_command',
          input: { command: 'jq . /tmp/work/input.json' }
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
          output: { type: 'text', value: '{"ok":true}' }
        }
      ]
    }
  ]
  db.saveMessageModelTranscript('msg-assistant', threadId, transcript)

  db.upsertSubAgent({
    id: 'sub-1',
    threadId,
    title: '日志子代理',
    hostId: 'host-1',
    hostAlias: '测试主机',
    status: 'completed',
    steps: [{ id: 'step-1', label: '检查日志', status: 'done' }],
    resultSummary: '发现异常',
    messages: [
      {
        id: 'sub-msg-1',
        from: 'subagent',
        kind: 'result',
        content: '发现异常',
        createdAt: 300
      }
    ],
    startedAt: 250,
    updatedAt: 350
  })
  db.upsertSubAgent({
    id: 'sub-other',
    threadId: 'thread-other',
    title: '其他会话子代理',
    hostId: 'host-1',
    hostAlias: '测试主机',
    status: 'completed',
    steps: [],
    startedAt: 250,
    updatedAt: 350
  })

  for (let index = 0; index < 205; index += 1) {
    db.insertAuditLog(
      {
        id: `audit-${index}`,
        threadId,
        hostId: 'host-1',
        hostAlias: '测试主机',
        timestamp: '12:00',
        command: `echo ${index}`,
        summary: `命令 ${index}`,
        category: 'readonly',
        status: 'completed',
        outputPreview: `preview ${index}`,
        output: `full output ${index}`
      },
      1_000 + index
    )
  }
  db.insertAuditLog(
    {
      id: 'audit-other',
      threadId: 'thread-other',
      hostId: 'host-1',
      hostAlias: '测试主机',
      timestamp: '12:00',
      command: 'echo other',
      summary: '其他会话',
      category: 'readonly',
      status: 'completed',
      output: 'other output'
    },
    5_000
  )

  db.saveContextSummary(threadId, 'prefix-hash', '压缩后的历史摘要', 1, 25)
  const debugRound = aiDebugStore.startRound({
    threadId,
    messageId: 'msg-assistant',
    kind: 'model',
    stepNumber: 1,
    instructions: 'test instructions',
    messages: [{ role: 'user', content: 'test' }]
  })
  aiDebugStore.updateRound(debugRound.id, {
    status: 'completed',
    text: 'debug round output',
    finishReason: 'stop'
  })

  const environment = {
    appVersion: '2.0.3',
    platform: 'darwin',
    arch: 'arm64',
    electronVersion: '45.8.0',
    nodeVersion: '24.0.0'
  }
  const bundle = buildThreadExportBundle(db, threadId, environment, {
    pendingMessages: [
      { id: 'pending-1', mode: 'queue', content: '稍后继续检查', imageCount: 0 }
    ]
  })

  assert.ok(bundle)
  assert.equal(bundle.format, THREAD_EXPORT_FORMAT)
  assert.equal(bundle.version, THREAD_EXPORT_VERSION)
  assert.equal(bundle.environment.appVersion, '2.0.3')
  assert.equal(bundle.thread.id, thread.id)
  assert.equal(bundle.thread.title, '排查: MCP/导出? 会话')
  assert.equal(bundle.project.id, project.id)
  assert.equal(bundle.project.prompt, '始终保留原始命令输出用于排查')
  assert.equal(bundle.contextSummary.summaryText, '压缩后的历史摘要')
  assert.equal(bundle.counts.messages, 2)
  assert.equal(bundle.counts.modelTranscripts, 1)
  assert.equal(bundle.counts.subAgents, 1)
  assert.equal(bundle.counts.auditLogs, 205)
  assert.equal(bundle.counts.aiDebugRounds, 1)
  assert.equal(bundle.counts.pendingMessages, 1)
  assert.equal(bundle.pendingMessages[0].content, '稍后继续检查')

  assert.equal(bundle.messages[0].parts[0].text, '帮我排查这个 JSON 输出')
  assert.equal(bundle.messages[1].parts[0].type, 'reasoning')
  assert.equal(bundle.messages[1].parts[2].output, '{"ok":true}')
  assert.deepEqual(bundle.modelTranscripts['msg-assistant'], transcript)
  assert.equal(bundle.subAgents.length, 1)
  assert.equal(bundle.subAgents[0].id, 'sub-1')
  assert.equal(bundle.subAgents[0].messages[0].content, '发现异常')
  assert.equal(bundle.auditLogs.length, 205)
  assert.equal(bundle.auditLogs[0].id, 'audit-0')
  assert.equal(bundle.auditLogs[0].output, 'full output 0')
  assert.equal(bundle.auditLogs.at(-1).id, 'audit-204')
  assert.equal(bundle.auditLogs.at(-1).output, 'full output 204')
  assert.ok(bundle.auditLogs.every((entry) => entry.id !== 'audit-other'))
  assert.equal(bundle.aiDebugRounds.length, 1)
  assert.equal(bundle.aiDebugRounds[0].text, 'debug round output')

  assert.equal(buildThreadExportBundle(db, 'missing-thread', environment), null)
  const fileName = buildThreadExportFileName(
    '排查: MCP/导出? 会话',
    threadId,
    new Date('2026-12-25T12:34:56.000Z')
  )
  assert.equal(fileName, 'GGTerm2-thread-排查_ MCP_导出_ 会话-2026-12-25T12-34-56.json')
  assert.equal(sanitizeThreadExportFilename('', 'thread/a:b'), 'thread_a_b')
  assert.equal(sanitizeThreadExportFilename('CON', threadId), '_CON')
})
