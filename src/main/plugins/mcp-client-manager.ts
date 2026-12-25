import { translate } from '@shared/i18n'
import { createMCPClient, type CallToolResult, type MCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import { nonEmptyErrorMessage } from '@shared/error-message'
import type {
  McpServerConfig,
  McpServerConnectionTestResult
} from '@shared/types'

export interface McpToolBinding {
  serverId: string
  serverName: string
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  readOnly: boolean
  callTool: (input: Record<string, unknown>) => Promise<CallToolResult>
}

export interface McpBindingsResult {
  tools: McpToolBinding[]
  errors: Array<{ serverId: string; serverName: string; error: string }>
}

interface ListedMcpTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
  }
}

interface McpSession {
  signature: string
  client: MCPClient
  tools: ListedMcpTool[]
}

function configSignature(config: McpServerConfig): string {
  return JSON.stringify({
    transport: config.transport,
    url: config.url ?? '',
    headers: config.headers ?? {},
    command: config.command ?? '',
    args: config.args ?? [],
    env: config.env ?? {}
  })
}

export function validateMcpServerConfig(config: McpServerConfig): string | null {
  if (!config.id?.trim()) return translate("MCP 配置缺少 ID")
  if (!config.name?.trim()) return translate("请填写 MCP 服务名称")
  if (config.transport === 'stdio') {
    if (!config.command?.trim()) return translate("stdio 模式需要填写启动命令")
    return null
  }
  if (!config.url?.trim()) return translate("HTTP/SSE 模式需要填写服务地址")
  try {
    const url = new URL(config.url.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return translate("MCP 地址必须使用 HTTP 或 HTTPS")
    }
  } catch {
    return translate("请输入有效的 MCP 服务地址")
  }
  return null
}

async function connectClient(config: McpServerConfig): Promise<MCPClient> {
  if (config.transport === 'stdio') {
    const transport = new StdioMCPTransport({
      command: config.command?.trim() ?? '',
      args: (config.args ?? []).filter((arg) => arg.length > 0),
      env: config.env ?? {}
    })
    return createMCPClient({
      transport,
      protocolVersionDiscovery: false,
      initializationOptions: { timeout: 15_000 },
      clientName: 'GGTerm2',
      version: '2.0.3'
    })
  }
  return createMCPClient({
    transport: {
      type: config.transport,
      url: (config.url ?? '').trim(),
      headers: config.headers ?? {}
    },
    protocolVersionDiscovery: false,
    initializationOptions: { timeout: 15_000 },
    clientName: 'GGTerm2',
    version: '2.0.3'
  })
}

export async function testMcpServerConnection(
  config: McpServerConfig
): Promise<McpServerConnectionTestResult> {
  const validationError = validateMcpServerConfig(config)
  if (validationError) return { ok: false, error: validationError }

  let client: MCPClient | null = null
  try {
    client = await connectClient(config)
    const listed = await client.listTools()
    const tools = (listed.tools ?? []).map((tool) => ({
      name: String(tool.name),
      ...(tool.description ? { description: tool.description } : {}),
      readOnly: tool.annotations?.readOnlyHint === true
    }))
    return {
      ok: true,
      tools,
      serverInfo: {
        name: client.serverInfo?.name ?? config.name,
        ...(client.serverInfo?.version ? { version: client.serverInfo.version } : {})
      }
    }
  } catch (error) {
    return { ok: false, error: nonEmptyErrorMessage(error) }
  } finally {
    if (client) {
      await client.close().catch(() => {})
    }
  }
}

export class McpClientManager {
  private readonly sessions = new Map<string, McpSession>()
  private readonly pending = new Map<
    string,
    { signature: string; promise: Promise<McpSession> }
  >()
  private disposed = false

  constructor(private readonly getConfigs: () => McpServerConfig[]) {}

  private async ensureSession(config: McpServerConfig): Promise<McpSession> {
    const signature = configSignature(config)
    const existing = this.sessions.get(config.id)
    if (existing && existing.signature === signature) return existing
    if (existing) {
      this.sessions.delete(config.id)
      await existing.client.close().catch(() => {})
    }

    const pending = this.pending.get(config.id)
    if (pending && pending.signature === signature) {
      return pending.promise
    }

    const promise = (async (): Promise<McpSession> => {
      const client = await connectClient(config)
      if (this.disposed) {
        await client.close().catch(() => {})
        throw new Error(translate("MCP 客户端管理器已关闭"))
      }
      try {
        const listed = await client.listTools()
        return {
          signature,
          client,
          tools: (listed.tools ?? []) as unknown as ListedMcpTool[]
        }
      } catch (error) {
        await client.close().catch(() => {})
        throw error
      }
    })()

    this.pending.set(config.id, { signature, promise })
    try {
      const session = await promise
      if (!this.disposed) this.sessions.set(config.id, session)
      return session
    } finally {
      if (this.pending.get(config.id)?.promise === promise) {
        this.pending.delete(config.id)
      }
    }
  }

  async getBindings(): Promise<McpBindingsResult> {
    const enabledConfigs = this.getConfigs().filter((config) => config.enabled)
    const configs: McpServerConfig[] = []
    const errors: McpBindingsResult['errors'] = []
    for (const config of enabledConfigs) {
      const validationError = validateMcpServerConfig(config)
      if (validationError) {
        errors.push({
          serverId: config.id,
          serverName: config.name || config.id,
          error: validationError
        })
      } else {
        configs.push(config)
      }
    }
    const enabledIds = new Set(configs.map((config) => config.id))

    for (const [id, session] of this.sessions) {
      const config = configs.find((item) => item.id === id)
      if (!config || !enabledIds.has(id) || configSignature(config) !== session.signature) {
        this.sessions.delete(id)
        void session.client.close().catch(() => {})
      }
    }

    const tools: McpToolBinding[] = []
    for (const config of configs) {
      try {
        const session = await this.ensureSession(config)
        for (const listedTool of session.tools) {
          const toolName = String(listedTool.name ?? '').trim()
          if (!toolName) continue
          tools.push({
            serverId: config.id,
            serverName: config.name,
            name: toolName,
            description: listedTool.description,
            inputSchema:
              listedTool.inputSchema && typeof listedTool.inputSchema === 'object'
                ? (listedTool.inputSchema as Record<string, unknown>)
                : undefined,
            readOnly: listedTool.annotations?.readOnlyHint === true,
            callTool: (input) =>
              session.client.callTool({
                name: toolName,
                arguments: input,
                options: { timeout: 60_000 }
              })
          })
        }
      } catch (error) {
        errors.push({
          serverId: config.id,
          serverName: config.name,
          error: nonEmptyErrorMessage(error)
        })
      }
    }
    return { tools, errors }
  }

  syncConfigs(nextConfigs: McpServerConfig[]): void {
    const byId = new Map(nextConfigs.map((config) => [config.id, config]))
    for (const [id, session] of this.sessions) {
      const config = byId.get(id)
      if (!config || !config.enabled || configSignature(config) !== session.signature) {
        this.sessions.delete(id)
        void session.client.close().catch(() => {})
      }
    }
  }

  async disposeAll(): Promise<void> {
    this.disposed = true
    const sessions = Array.from(this.sessions.values())
    this.sessions.clear()
    await Promise.all(sessions.map((session) => session.client.close().catch(() => {})))
  }
}
