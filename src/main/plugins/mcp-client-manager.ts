import { translate } from '@shared/i18n'
import { createMCPClient, type CallToolResult, type ListToolsResult, type MCPClient } from '@ai-sdk/mcp'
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
  outputSchema?: Record<string, unknown>
  readOnly: boolean
  readOnlyHint?: boolean
  callTool: (input: Record<string, unknown>) => Promise<CallToolResult>
}

export interface McpBindingsResult {
  tools: McpToolBinding[]
  errors: Array<{ serverId: string; serverName: string; error: string }>
}

type ListedMcpTool = ListToolsResult['tools'][number]

interface McpSession {
  signature: string
  controller: AbortController
  client?: MCPClient
  tools?: ListedMcpTool[]
  loading?: Promise<void>
  revision: number
  unsubscribe?: () => void
}

const DISCOVERY_TIMEOUT_MS = 15_000
const MAX_TOOL_PAGES = 100

async function listMcpTools(client: MCPClient, signal?: AbortSignal): Promise<ListedMcpTool[]> {
  const deadline = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)
  const options = { signal: signal ? AbortSignal.any([signal, deadline]) : deadline }
  const seen = new Set<string>()
  const tools = new Map<string, ListedMcpTool>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    options.signal.throwIfAborted()
    const result = await client.listTools({
      ...(cursor !== undefined ? { params: { cursor } } : {}),
      options
    })
    options.signal.throwIfAborted()
    for (const tool of result.tools) {
      if (tool.name.trim() && !tools.has(tool.name)) tools.set(tool.name, tool)
    }
    if (result.nextCursor == null) return [...tools.values()]
    cursor = result.nextCursor
    if (seen.has(cursor)) throw new Error('MCP tools/list returned a repeated cursor')
    seen.add(cursor)
  }
  throw new Error('MCP tools/list exceeded ' + MAX_TOOL_PAGES + ' pages')
}

function configSignature(config: McpServerConfig): string {
  return JSON.stringify({
    name: config.name,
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

async function connectClient(
  config: McpServerConfig,
  signal?: AbortSignal,
  onDisconnect?: () => void
): Promise<MCPClient> {
  const transport = config.transport === 'stdio'
    ? new StdioMCPTransport({
        command: config.command?.trim() ?? '',
        args: (config.args ?? []).filter((arg) => arg.length > 0),
        env: config.env ?? {}
      })
    : {
        type: config.transport,
        url: (config.url ?? '').trim(),
        headers: config.headers ?? {}
      }
  const client = await createMCPClient({
    transport,
    protocolVersionDiscovery: false,
    initializationOptions: { timeout: DISCOVERY_TIMEOUT_MS, signal },
    clientName: 'GGTerm2',
    version: '2.0.4'
  })
  if (onDisconnect && transport instanceof StdioMCPTransport) {
    const closeClient = transport.onclose
    transport.onclose = () => {
      closeClient?.()
      onDisconnect()
    }
  }
  return client
}

function describeTools(
  config: McpServerConfig, client: MCPClient, listed: ListedMcpTool[]
): McpServerConnectionTestResult {
  return {
    ok: true,
    tools: listed.map(tool => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      readOnly: tool.annotations?.readOnlyHint === true
    })),
    serverInfo: {
      name: client.serverInfo?.name ?? config.name,
      ...(client.serverInfo?.version ? { version: client.serverInfo.version } : {})
    }
  }
}

export async function testMcpServerConnection(
  config: McpServerConfig
): Promise<McpServerConnectionTestResult> {
  const validationError = validateMcpServerConfig(config)
  if (validationError) return { ok: false, error: validationError }

  let client: MCPClient | null = null
  try {
    client = await connectClient(config)
    return describeTools(config, client, await listMcpTools(client))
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
  private disposed = false

  constructor(private readonly getConfigs: () => McpServerConfig[]) {}

  private async closeSession(id: string, session: McpSession): Promise<void> {
    if (this.sessions.get(id) !== session) return
    this.sessions.delete(id)
    session.controller.abort(new Error(translate("会话已断开")))
    session.unsubscribe?.()
    await session.client?.close().catch(() => {})
  }

  private async load(config: McpServerConfig, session: McpSession): Promise<void> {
    const { signal } = session.controller
    if (!session.client) {
      const client = await connectClient(config, signal, () => {
        void this.closeSession(config.id, session)
      })
      if (signal.aborted) {
        await client.close().catch(() => {})
        signal.throwIfAborted()
      }
      session.client = client
      session.unsubscribe = client.onNotification?.(notification => {
        if (notification.method !== 'notifications/tools/list_changed') return
        session.revision++
        session.tools = undefined
      })
    }
    const revision = session.revision
    const tools = await listMcpTools(session.client, signal)
    signal.throwIfAborted()
    if (revision !== session.revision) throw new Error('MCP tools/list changed during discovery')
    session.tools = tools
  }

  private async ensureSession(config: McpServerConfig): Promise<McpSession> {
    let session = this.sessions.get(config.id)
    if (!session) {
      session = { signature: configSignature(config), controller: new AbortController(), revision: 0 }
      this.sessions.set(config.id, session)
    }
    if (session.tools) return session
    session.loading ??= this.load(config, session)
    const pending = session.loading
    try {
      await pending
      return session
    } catch (error) {
      await this.closeSession(config.id, session)
      throw error
    } finally {
      if (session.loading === pending) session.loading = undefined
    }
  }

  // The settings page shares discovery with the agent, but receives only display metadata.
  async getServerTools(serverId: string): Promise<McpServerConnectionTestResult> {
    const unavailable = { ok: false, error: translate("会话已断开") }
    if (this.disposed) return unavailable
    const all = this.getConfigs()
    this.syncConfigs(all)
    const config = all.find(item => item.id === serverId && item.enabled)
    if (!config) return unavailable
    const error = validateMcpServerConfig(config)
    if (error) return { ok: false, error }
    try {
      const session = await this.ensureSession(config)
      if (this.sessions.get(serverId) !== session || !session.client || !session.tools) return unavailable
      return describeTools(config, session.client, session.tools)
    } catch (error) {
      return { ok: false, error: nonEmptyErrorMessage(error) }
    }
  }

  private bindings(config: McpServerConfig, session?: McpSession): McpToolBinding[] {
    const client = session?.client
    const tools = session?.tools
    if (!client || !tools || !session) return []
    if (session.signature !== configSignature(config) || this.sessions.get(config.id) !== session) {
      return []
    }

    return tools.map(tool => ({
      serverId: config.id,
      serverName: config.name,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      // Server annotations are display hints, not an authorization decision.
      readOnly: false,
      readOnlyHint: tool.annotations?.readOnlyHint === true,
      callTool: async input => {
        const current = this.getConfigs().find(item => item.id === config.id)
        if (
          this.sessions.get(config.id) !== session ||
          session.tools !== tools ||
          !current?.enabled ||
          configSignature(current) !== session.signature
        ) {
          throw new Error(translate("会话已断开"))
        }
        try {
          return await client.callTool({ name: tool.name, arguments: input, options: { timeout: 60_000 } })
        } catch (error) {
          // JSON-RPC errors describe one call. A lost transport invalidates the session,
          // but a submitted operation must never be retried automatically.
          if (typeof (error as { code?: unknown } | null)?.code !== 'number') {
            void this.closeSession(config.id, session)
          }
          throw error
        }
      }
    }))
  }

  private configs(all: McpServerConfig[], serverIds?: readonly string[]): {
    configs: McpServerConfig[]
    errors: McpBindingsResult['errors']
  } {
    const selected = serverIds && new Set(serverIds)
    const configs: McpServerConfig[] = []
    const errors: McpBindingsResult['errors'] = []
    for (const config of all) {
      if (!config.enabled || (selected && !selected.has(config.id))) continue
      const error = validateMcpServerConfig(config)
      if (error) errors.push({ serverId: config.id, serverName: config.name || config.id, error })
      else configs.push(config)
    }
    return { configs, errors }
  }

  /** A preview never establishes or closes a transport. */
  getCachedBindings(serverIds?: readonly string[]): McpBindingsResult {
    if (this.disposed) return { tools: [], errors: [] }
    const { configs, errors } = this.configs(this.getConfigs(), serverIds)
    return {
      tools: configs.flatMap(config => this.bindings(config, this.sessions.get(config.id))),
      errors
    }
  }

  async getBindings(serverIds?: readonly string[]): Promise<McpBindingsResult> {
    if (this.disposed) return { tools: [], errors: [] }
    const all = this.getConfigs()
    this.syncConfigs(all)
    const { configs, errors } = this.configs(all, serverIds)
    const sessions = await Promise.allSettled(configs.map(config => this.ensureSession(config)))
    const tools: McpToolBinding[] = []
    for (const [index, result] of sessions.entries()) {
      const config = configs[index]!
      if (result.status === 'fulfilled') {
        tools.push(...this.bindings(config, result.value))
      } else {
        errors.push({
          serverId: config.id,
          serverName: config.name,
          error: nonEmptyErrorMessage(result.reason)
        })
      }
    }
    return { tools, errors }
  }

  syncConfigs(nextConfigs: McpServerConfig[]): void {
    const byId = new Map(nextConfigs.map(config => [config.id, config]))
    for (const [id, session] of this.sessions) {
      const config = byId.get(id)
      if (!config?.enabled || validateMcpServerConfig(config) || configSignature(config) !== session.signature) {
        void this.closeSession(id, session)
      }
    }
  }

  async disposeAll(): Promise<void> {
    this.disposed = true
    await Promise.all([...this.sessions].map(([id, session]) => this.closeSession(id, session)))
  }
}
