import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('non-command tool results are captured as visible output without replacing streamed output', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createExternalMcpTools } = await load('/src/main/plugins/mcp-agent-tools.ts')

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const parts = []
  const audits = []
  const executor = new AgentToolExecutor({
    db,
    sshManager: {},
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'test',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'full-auto',
    threadId: 'thread-output',
    messageId: 'message-output',
    localDirs: [],
    localFiles: [],
    initialHosts: [],
    userGoal: '检查工具输出',
    upsertPart: (part) => parts.push(part),
    onAuditUpdate: (entry) => audits.push(entry),
    onDataChanged: () => {}
  })

  const mcpTools = createExternalMcpTools(executor, [
    {
      serverId: 'server-1',
      serverName: 'eve',
      name: 'get_history',
      description: '查询历史记录',
      readOnly: true,
      callTool: async () => ({
        content: [{ type: 'text', text: '{"jobs":[{"id":1}]}' }]
      })
    }
  ])
  const mcpResult = await mcpTools.mcp_eve_get_history.execute(
    { character: 2112343155 },
    { toolCallId: 'mcp-history' }
  )
  assert.equal(mcpResult.ok, true)
  assert.equal(mcpResult.isError, false)
  assert.equal(mcpResult.delivery, 'inline')
  assert.equal(mcpResult.format, 'json')
  assert.equal(mcpResult.outputFile, undefined)
  const mcpPart = parts.at(-1)
  assert.equal(mcpPart.resultSummary, '已调用 MCP 工具 get_history')
  assert.equal(mcpPart.liveOutput, '{"jobs":[{"id":1}]}')
  const mcpAudit = audits
    .filter((entry) => entry.toolCallId === 'mcp-history')
    .at(-1)
  assert.ok(mcpAudit)
  assert.equal(mcpAudit.status, 'completed')
  assert.equal(mcpAudit.outputPreview, '已调用 MCP 工具 get_history')
  assert.equal(mcpAudit.output, '{"jobs":[{"id":1}]}')
  assert.equal(mcpAudit.outputSize, '{"jobs":[{"id":1}]}'.length)
  db.insertAuditLog(mcpAudit)
  assert.equal(db.getAuditLogOutput(mcpAudit.id), '{"jobs":[{"id":1}]}')
  const mcpModelOutput = await mcpTools.mcp_eve_get_history.toModelOutput({
    toolCallId: 'mcp-history',
    input: { character: 2112343155 },
    output: mcpResult
  })
  assert.equal(mcpModelOutput.type, 'json')
  assert.deepEqual(mcpModelOutput.value, {
    ok: true,
    isError: false,
    delivery: 'inline',
    format: 'json',
    content: { jobs: [{ id: 1 }] }
  })

  const exactInline = 'x'.repeat(200)
  const exactOverflow = 'y'.repeat(201)
  const boundaryTools = createExternalMcpTools(executor, [
    {
      serverId: 'server-1',
      serverName: 'eve',
      name: 'exact_inline',
      description: '返回 200 字',
      readOnly: true,
      callTool: async () => ({ content: [{ type: 'text', text: exactInline }] })
    },
    {
      serverId: 'server-1',
      serverName: 'eve',
      name: 'exact_overflow',
      description: '返回 201 字',
      readOnly: true,
      callTool: async () => ({ content: [{ type: 'text', text: exactOverflow }] })
    }
  ])
  const exactInlineResult = await boundaryTools.mcp_eve_exact_inline.execute(
    {},
    { toolCallId: 'mcp-exact-inline' }
  )
  assert.equal(exactInlineResult.delivery, 'inline')
  assert.equal(exactInlineResult.outputFile, undefined)
  assert.equal(exactInlineResult.text, exactInline)
  const exactInlineModelOutput =
    await boundaryTools.mcp_eve_exact_inline.toModelOutput({
      toolCallId: 'mcp-exact-inline',
      input: {},
      output: exactInlineResult
    })
  assert.deepEqual(exactInlineModelOutput.value, {
    ok: true,
    isError: false,
    delivery: 'inline',
    format: 'text',
    content: exactInline
  })
  const exactOverflowResult = await boundaryTools.mcp_eve_exact_overflow.execute(
    {},
    { toolCallId: 'mcp-exact-overflow' }
  )
  assert.equal(exactOverflowResult.delivery, 'file')
  assert.ok(exactOverflowResult.outputFile.endsWith('.txt'))
  assert.equal(readFileSync(exactOverflowResult.outputFile, 'utf8'), exactOverflow)
  const exactOverflowModelOutput =
    await boundaryTools.mcp_eve_exact_overflow.toModelOutput({
      toolCallId: 'mcp-exact-overflow',
      input: {},
      output: exactOverflowResult
    })
  assert.equal(exactOverflowModelOutput.type, 'json')
  assert.equal(exactOverflowModelOutput.value.delivery, 'file')
  assert.equal(exactOverflowModelOutput.value.format, 'text')
  assert.equal(exactOverflowModelOutput.value.outputChars, 201)
  assert.equal(
    exactOverflowModelOutput.value.outputFile,
    exactOverflowResult.outputFile
  )
  assert.equal(exactOverflowModelOutput.value.content, undefined)
  rmSync(exactOverflowResult.outputFile, { force: true })

  const largePayload = {
    items: Array.from({ length: 200 }, (_, index) => ({
      id: index,
      name: `item-${index}`,
      value: index * 7
    }))
  }
  const largeText = JSON.stringify(largePayload)
  assert.ok(largeText.length > 4_000)
  const largeTools = createExternalMcpTools(executor, [
    {
      serverId: 'server-1',
      serverName: 'eve',
      name: 'get_large_history',
      description: '查询大段历史记录',
      readOnly: true,
      callTool: async () => ({
        content: [{ type: 'text', text: largeText }]
      })
    }
  ])
  const largeTool = largeTools.mcp_eve_get_large_history
  const largeResult = await largeTool.execute(
    {},
    { toolCallId: 'mcp-large-history' }
  )
  assert.equal(largeResult.ok, true)
  assert.equal(largeResult.delivery, 'file')
  assert.equal(largeResult.format, 'json')
  assert.equal(largeResult.outputChars, largeText.length)
  assert.ok(largeResult.outputFile.endsWith('.json'))
  assert.deepEqual(JSON.parse(readFileSync(largeResult.outputFile, 'utf8')), largePayload)
  const largeAudit = audits
    .filter((entry) => entry.toolCallId === 'mcp-large-history')
    .at(-1)
  assert.equal(largeAudit.output, largeText)
  const modelOutput = await largeTool.toModelOutput({
    toolCallId: 'mcp-large-history',
    input: {},
    output: largeResult
  })
  assert.equal(modelOutput.type, 'json')
  const modelPayload = modelOutput.value
  assert.equal(modelPayload.ok, true)
  assert.equal(modelPayload.isError, false)
  assert.equal(modelPayload.delivery, 'file')
  assert.equal(modelPayload.format, 'json')
  assert.equal(modelPayload.outputFile, largeResult.outputFile)
  assert.equal(modelPayload.outputChars, largeText.length)
  assert.equal(modelPayload.preview, undefined)
  assert.equal(modelPayload.content, undefined)
  assert.match(modelPayload.note, /Python|jq|bash/)
  assert.ok(JSON.stringify(modelPayload).length < largeText.length / 4)
  rmSync(largeResult.outputFile, { force: true })

  await executor.runGated({
    toolName: 'local_read_file',
    toolCallId: 'read-file',
    action: '读取本地文件 /tmp/demo.txt',
    reason: '检查文件内容',
    category: 'readonly',
    hostAlias: '本机',
    audit: false,
    execute: async () => ({
      ok: true,
      path: '/tmp/demo.txt',
      content: 'alpha\nbeta'
    }),
    summarize: () => '已读取 /tmp/demo.txt'
  })
  const readPart = parts.at(-1)
  assert.equal(readPart.resultSummary, '已读取 /tmp/demo.txt')
  assert.equal(readPart.liveOutput, 'alpha\nbeta')

  await executor.runGated({
    toolName: 'sftp_list',
    toolCallId: 'list-dir',
    action: '列出远程目录',
    reason: '检查目录内容',
    category: 'readonly',
    hostAlias: '测试主机',
    audit: false,
    execute: async () => ({
      ok: true,
      path: '/srv',
      entries: [{ name: 'a.txt', size: 10 }],
      total: 1
    }),
    summarize: () => '目录 /srv 共 1 项'
  })
  const listPart = parts.at(-1)
  assert.equal(listPart.resultSummary, '目录 /srv 共 1 项')
  assert.match(listPart.liveOutput, /"name": "a\.txt"/)

  await executor.runGated({
    toolName: 'exec_command',
    toolCallId: 'streamed-command',
    action: '运行命令',
    reason: '检查流式输出',
    category: 'readonly',
    hostAlias: '本机',
    audit: false,
    execute: async (onOutput) => {
      onOutput('stdout', 'streamed line')
      return {
        ok: true,
        state: 'exited',
        succeeded: true,
        running: false,
        exitCode: 0,
        output: 'full output',
        durationMs: 1,
        tty: false,
        hostAlias: '本机'
      }
    },
    summarize: () => '执行完成'
  })
  assert.equal(parts.at(-1).liveOutput, 'streamed line')

  await executor.runGated({
    toolName: 'exec_command',
    toolCallId: 'silent-command',
    action: '运行静默命令',
    reason: '检查无输出命令',
    category: 'readonly',
    hostAlias: '本机',
    audit: false,
    execute: async () => ({
      ok: true,
      state: 'exited',
      succeeded: true,
      running: false,
      exitCode: 0,
      output: '',
      durationMs: 1,
      tty: false,
      hostAlias: '本机'
    }),
    summarize: () => '执行完成'
  })
  assert.equal(parts.at(-1).liveOutput, undefined)

  await executor.runGated({
    toolName: 'browser_screenshot',
    toolCallId: 'screenshot',
    action: '截图',
    reason: '检查图片数据不进入输出文本',
    category: 'readonly',
    hostAlias: '内嵌浏览器',
    audit: false,
    execute: async () => ({
      ok: true,
      path: '/tmp/shot.png',
      imageBase64: 'BASE64_SECRET_VALUE',
      width: 800,
      height: 600
    }),
    summarize: () => '截图完成'
  })
  const screenshotPart = parts.at(-1)
  assert.match(screenshotPart.liveOutput, /"path": "\/tmp\/shot\.png"/)
  assert.doesNotMatch(screenshotPart.liveOutput, /BASE64_SECRET_VALUE/)
})
