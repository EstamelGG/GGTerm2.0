import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { McpServerConfig, McpTransport } from '@shared/types'
import {
  testMcpServerConnection,
  validateMcpServerConfig
} from '../plugins/mcp-client-manager'
import { mcpCommandPreview, mcpConnectionError, mcpEndpoint } from '../plugins/mcp-preview'
import { isFailure } from './tool-helpers'
import { truncateText, type AgentToolExecutor, type ToolFailure } from './tool-runtime'

function normalizeMcpStringMap(
  input?: Record<string, string>
): Record<string, string> | undefined {
  if (input === undefined) return undefined
  const result: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = rawKey.trim()
    if (!key) continue
    result[key] = String(rawValue ?? '')
  }
  return result
}

function normalizeMcpArgs(input?: string[]): string[] | undefined {
  if (input === undefined) return undefined
  return input.map((item) => item.trim()).filter(Boolean)
}

const CHECK_SUMMARY_BYTES = 2048

async function testForAgent(config: McpServerConfig) {
  const result = await testMcpServerConnection(config)
  if (!result.ok) return { ok: false as const, error: mcpConnectionError(result.error) }

  // The settings panel still needs the full catalog. Only the agent receives
  // this bounded summary, including when a create/update verifies a server.
  const tools = result.tools ?? []
  const sampleNames = tools.slice(0, 5).map(tool => tool.name)
  const summary = {
    ok: true as const,
    toolCount: tools.length,
    sampleNames,
    hasMore: tools.length > sampleNames.length,
    ...(result.serverInfo ? { serverInfo: result.serverInfo } : {})
  }
  const tooLarge = () => Buffer.byteLength(JSON.stringify(summary)) > CHECK_SUMMARY_BYTES
  while (sampleNames.length && tooLarge()) {
    sampleNames.pop()
    summary.hasMore = true
  }
  if (tooLarge()) delete summary.serverInfo
  return summary
}

function summarizeMcpServerForAgent(config: McpServerConfig) {
  const headerNames = Object.keys(config.headers ?? {})
  const url = mcpEndpoint(config.url)
  const envNames = Object.keys(config.env ?? {})
  return {
    id: config.id,
    name: config.name,
    enabled: config.enabled,
    transport: config.transport,
    ...(config.transport === 'stdio'
      ? {
          ...mcpCommandPreview(config),
          ...(config.args?.length ? { argsRedacted: true } : {}),
          envNames
        }
      : {
          url,
          ...(url !== config.url ? { urlRedacted: true } : {}),
          headerNames
        })
  }
}

function describeMcpServerTarget(config: McpServerConfig): string {
  if (config.transport === 'stdio') {
    const { command, args } = mcpCommandPreview(config)
    const commandLine = [command, ...args].join(' ').trim()
    return `stdio: ${truncateText(commandLine, 220)}`
  }
  return `${config.transport}: ${mcpEndpoint(config.url)}`
}

function buildConfig(
  id: string,
  name: string,
  transport: McpTransport,
  input: Partial<McpServerConfig>,
  current?: McpServerConfig
): McpServerConfig {
  const common = { id, name, transport, enabled: input.enabled ?? current?.enabled ?? true }
  // Changing transport families discards fields from the previous transport.
  if (transport === 'stdio') {
    const previous = current?.transport === 'stdio' ? current : undefined
    return {
      ...common,
      command: input.command?.trim() ?? previous?.command ?? '',
      args: normalizeMcpArgs(input.args) ?? [...(previous?.args ?? [])],
      env: normalizeMcpStringMap(input.env) ?? { ...previous?.env }
    }
  }
  const previous = current?.transport !== 'stdio' ? current : undefined
  return {
    ...common,
    url: input.url?.trim() ?? previous?.url ?? '',
    headers: normalizeMcpStringMap(input.headers) ?? { ...previous?.headers }
  }
}

function hasDuplicateName(servers: McpServerConfig[], name: string, exceptId?: string) {
  return servers.some(server =>
    server.id !== exceptId && server.name.trim().toLowerCase() === name.toLowerCase()
  )
}

const serverId = z.string().trim().min(1)
const reason = z.string().trim().min(1).max(300)
const transportSchema = z.enum(['http', 'sse', 'stdio']).optional()
const fieldMap = z.record(z.string(), z.string()).optional()

export function createMcpManagementTools(executor: AgentToolExecutor): ToolSet {
  const { db } = executor.deps
  const allowLocalExecution = executor.deps.allowLocalExecution !== false
  const stdioDisabled = { ok: false, error: '此任务已关闭本机命令，无法管理本机 MCP 服务' } as const

  function findServer(id: string, servers = db.getSettings().mcpClients): McpServerConfig | ToolFailure {
    const server = servers.find(item => item.id === id)
    if (!server) return { ok: false, error: `MCP 服务不存在：${id}` }
    if (!allowLocalExecution && server.transport === 'stdio') return stdioDisabled
    return server
  }

  function saveServers(mcpClients: McpServerConfig[]) {
    const saved = db.saveSettings({ mcpClients })
    executor.deps.mcpClientManager?.syncConfigs(saved.mcpClients)
    executor.notifyDataChanged('mcp')
  }

  // The UI or another run may have edited this server while approval was pending.
  function serversAfterApproval(approved: McpServerConfig): McpServerConfig[] | ToolFailure {
    const servers = db.getSettings().mcpClients
    const latest = findServer(approved.id, servers)
    if (isFailure(latest)) return latest
    if (!isDeepStrictEqual(latest, approved)) {
      return { ok: false, error: 'MCP 服务配置已改变，请重新检查配置后再操作' }
    }
    return servers
  }

  return {
    list_mcp_servers: tool({
      description:
        'List external MCP servers configured in GGTerm2. Returns transport, endpoint/command, enabled state, and header/env field names without exposing saved secret values.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_mcp_servers',
          toolCallId,
          abortSignal,
          action: '读取外部 MCP 服务配置',
          reason: '查看当前已配置的 MCP 服务，以便添加、修改或排查',
          category: 'readonly',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const servers = db.getSettings().mcpClients
              .filter(server => allowLocalExecution || server.transport !== 'stdio')
              .map(summarizeMcpServerForAgent)
            return { ok: true, total: servers.length, servers }
          },
          summarize: (value) =>
            `共 ${Array.isArray(value.servers) ? value.servers.length : 0} 个 MCP 服务`
        })
      }
    }),
    create_mcp_server: tool({
      description:
        'Configure an MCP server. The connection is tested after saving by default. New tools become available on the next turn. ' +
        (allowLocalExecution ? 'Use http or sse for URLs and stdio for commands.' : 'Only http and sse are available.'),
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe('Display name for the MCP server'),
        enabled: z.boolean().optional().describe('Whether the server is enabled; defaults to true'),
        transport: transportSchema,
        url: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('HTTP or HTTPS endpoint for http/sse transport'),
        headers: fieldMap
          .describe('HTTP headers, such as Authorization. Values are stored but never echoed back.'),
        command: z.string().trim().min(1).optional().describe('Executable for stdio transport'),
        args: z.array(z.string()).optional().describe('Arguments for the stdio command'),
        env: fieldMap
          .describe('Environment variables for stdio. Values are stored but never echoed back.'),
        verify: z
          .boolean()
          .optional()
          .describe('Test the connection after saving; defaults to true'),
        reason
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const transport: McpTransport =
          input.transport ??
          (input.command?.trim() && !input.url?.trim() ? 'stdio' : 'http')
        if (!allowLocalExecution && transport === 'stdio') return stdioDisabled
        const id = `mcp-${randomUUID().slice(0, 8)}`
        const config = buildConfig(id, input.name.trim(), transport, input)
        const validationError = validateMcpServerConfig(config)
        if (validationError) return { ok: false, error: validationError } satisfies ToolFailure
        if (hasDuplicateName(db.getSettings().mcpClients, config.name)) {
          return {
            ok: false,
            error: `已存在同名 MCP 服务「${config.name}」，请改用 update_mcp_server`
          } satisfies ToolFailure
        }
        const shouldVerify = input.verify ?? true
        const state = config.enabled ? '已保存并启用' : '已保存，当前未启用'
        return executor.runGated({
          toolName: 'create_mcp_server',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `添加 MCP 服务「${config.name}」(${describeMcpServerTarget(config)})`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const servers = db.getSettings().mcpClients
            if (hasDuplicateName(servers, config.name)) {
              return { ok: false, error: `已存在同名 MCP 服务「${config.name}」` }
            }
            saveServers([...servers, config])
            const connectionTest = shouldVerify
              ? await testForAgent(config)
              : undefined
            return {
              ok: true,
              server: summarizeMcpServerForAgent(config),
              ...(connectionTest ? { connectionTest } : {}),
              message:
                connectionTest && !connectionTest.ok
                  ? `配置${state}，连接测试失败：${connectionTest.error ?? '未知错误'}。`
                  : `MCP 服务配置${state}。${config.enabled ? '新增工具将在下一轮对话中加载。' : ''}`
            }
          },
          summarize: (value) =>
            value.ok && 'server' in value
              ? value.connectionTest && !value.connectionTest.ok
                ? `已保存 MCP 服务 ${value.server.name}，连接测试失败`
                : `已添加 MCP 服务 ${value.server.name}`
              : '添加 MCP 服务失败'
        })
      }
    }),
    update_mcp_server: tool({
      description:
        'Update an existing external MCP server by serverId or enable/disable it. Omit unchanged fields, especially redacted URLs and arguments. When headers or env are provided they replace that entire map; omit them to keep saved secret values. Set verify=true to test the connection after saving.',
      inputSchema: z.object({
        serverId,
        name: z.string().trim().min(1).max(100).optional(),
        enabled: z.boolean().optional(),
        transport: transportSchema,
        url: z.string().trim().min(1).optional(),
        headers: fieldMap,
        command: z.string().trim().min(1).optional(),
        args: z.array(z.string()).optional(),
        env: fieldMap,
        verify: z.boolean().optional(),
        reason
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const settings = db.getSettings()
        const current = findServer(input.serverId, settings.mcpClients)
        if (isFailure(current)) return current
        if (input.args?.some(arg => arg.includes('[redacted]')) || input.command === '[redacted]' ||
            (input.url?.endsWith('/…') && input.url === mcpEndpoint(current.url) && input.url !== current.url)) {
          return { ok: false, error: '请省略无需更改的地址、命令和参数，不能用脱敏预览覆盖配置。' } satisfies ToolFailure
        }
        const name = input.name?.trim() ?? current.name
        if (hasDuplicateName(settings.mcpClients, name, current.id)) {
          return {
            ok: false,
            error: `已存在同名 MCP 服务「${name}」`
          } satisfies ToolFailure
        }
        const transport = input.transport ?? current.transport
        if (!allowLocalExecution && transport === 'stdio') return stdioDisabled
        const next = buildConfig(current.id, name, transport, input, current)
        const validationError = validateMcpServerConfig(next)
        if (validationError) return { ok: false, error: validationError } satisfies ToolFailure
        const shouldVerify = input.verify === true
        return executor.runGated({
          toolName: 'update_mcp_server',
          toolCallId,
          callIdentity: { input, next },
          abortSignal,
          action: `${next.enabled ? '更新' : '停用'} MCP 服务「${next.name}」(${describeMcpServerTarget(next)})`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const servers = serversAfterApproval(current)
            if (isFailure(servers)) return servers
            if (hasDuplicateName(servers, next.name, current.id)) {
              return { ok: false, error: `已存在同名 MCP 服务「${next.name}」` }
            }
            saveServers(servers.map(server => server.id === current.id ? next : server))
            const connectionTest = shouldVerify
              ? await testForAgent(next)
              : undefined
            return {
              ok: true,
              server: summarizeMcpServerForAgent(next),
              ...(connectionTest ? { connectionTest } : {}),
              message:
                connectionTest && !connectionTest.ok
                  ? `配置已保存，但连接测试失败：${connectionTest.error ?? '未知错误'}`
                  : 'MCP 服务配置已更新并生效'
            }
          },
          summarize: (value) =>
            value.ok && 'server' in value
              ? value.connectionTest && !value.connectionTest.ok
                ? `已更新 MCP 服务 ${value.server.name}，连接测试失败`
                : `已更新 MCP 服务 ${value.server.name}`
              : '更新 MCP 服务失败'
        })
      }
    }),
    delete_mcp_server: tool({
      description:
        'Delete an external MCP server configuration by serverId. Its MCP tools stop being available on the next conversation turn.',
      inputSchema: z.object({
        serverId,
        reason
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const current = findServer(input.serverId)
        if (isFailure(current)) return current
        return executor.runGated({
          toolName: 'delete_mcp_server',
          toolCallId,
          callIdentity: { input, current },
          abortSignal,
          action: `删除 MCP 服务「${current.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: 'MCP',
          audit: false,
          execute: async () => {
            const servers = serversAfterApproval(current)
            if (isFailure(servers)) return servers
            saveServers(servers.filter(server => server.id !== current.id))
            return {
              ok: true,
              deleted: summarizeMcpServerForAgent(current),
              message: 'MCP 服务已删除；其工具将在下一轮对话中不再可用'
            }
          },
          summarize: (value) =>
            value.ok && 'deleted' in value
              ? `已删除 MCP 服务 ${value.deleted.name}`
              : '删除 MCP 服务失败'
        })
      }
    }),
    test_mcp_server: tool({
      description:
        'Test a saved MCP server by serverId. Returns a count and up to five sample names, not callable bindings. Use discover_mcp_tools on an enabled server to find bindings.',
      inputSchema: z.object({
        serverId
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const current = findServer(input.serverId)
        if (isFailure(current)) return current
        return executor.runGated({
          toolName: 'test_mcp_server',
          toolCallId,
          callIdentity: { input, current },
          abortSignal,
          action: `测试 MCP 服务「${current.name}」`,
          reason: '验证 MCP 服务地址和认证配置是否可用',
          category: current.transport === 'stdio' ? 'mutation' : 'readonly',
          hostAlias: 'MCP',
          audit: current.transport === 'stdio',
          execute: async () => {
            const servers = serversAfterApproval(current)
            if (isFailure(servers)) return servers
            const result = await testForAgent(current)
            return {
              ...result,
              server: summarizeMcpServerForAgent(current)
            }
          },
          summarize: (value) =>
            value.ok ? `MCP 服务 ${current.name} 连接正常` : `MCP 服务 ${current.name} 连接失败`
        })
      }
    })
  }
}
