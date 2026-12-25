import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import os from 'node:os'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import {
  buildFolderPath,
  buildTestHopFromHost,
  describeHostForAgent,
  getHostAccounts,
  getHostAddresses,
  getHostJumpChains,
  resolveHostConnectionTarget
} from '@shared/host-utils'
import { nonEmptyErrorMessage } from '@shared/error-message'
import { translate } from '@shared/i18n'
import type {
  HostRecord,
  McpGatewayConfig,
  McpGatewayStatus
} from '@shared/types'
import type { GGTermDatabase } from '../db/database'
import { SHELL_INPUT_MODES } from '../shell/shell-input'
import type { PortForwardManager } from '../ssh/port-forward-manager'
import type { SshManager, SshSftpOptions } from '../ssh/ssh-manager'
import { getEnabledSkills, readSkillContent } from './skills'

const GATEWAY_PATH = '/mcp'
const MAX_GATEWAY_OUTPUT_CHARS = 24_000
const GATEWAY_EXEC_OWNER_ID = 'mcp-gateway'

const gatewayRemoteTargetSchema = {
  addressId: z.string().min(1).optional().describe('Optional address ID override'),
  accountId: z.string().min(1).optional().describe('Optional account ID override'),
  jumpChainId: z
    .string()
    .min(1)
    .optional()
    .describe('Optional jump chain ID override. Omit to use the host default jump chain.'),
  direct: z
    .boolean()
    .optional()
    .describe('Force a direct connection and bypass the default jump chain.'),
  connectTimeoutMs: z
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .optional()
    .describe('Total connection budget in milliseconds, including retries.')
}

interface GatewayRemoteTargetInput {
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
  connectTimeoutMs?: number
}

function buildGatewaySftpOptions(
  input: GatewayRemoteTargetInput,
  allHosts: HostRecord[]
): SshSftpOptions {
  return {
    ...(input.addressId ? { addressId: input.addressId } : {}),
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
    ...(input.direct !== undefined ? { direct: input.direct } : {}),
    ...(input.connectTimeoutMs !== undefined
      ? { connectTimeoutMs: input.connectTimeoutMs }
      : {}),
    allHosts
  }
}

interface GatewaySession {
  transport: StreamableHTTPServerTransport
  server: McpServer
}

function jsonResult(value: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  }
}

function errorResult(error: unknown) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: nonEmptyErrorMessage(error)
      }
    ]
  }
}

function safeStringEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8')
  const rightBuffer = Buffer.from(right, 'utf8')
  if (leftBuffer.length !== rightBuffer.length) return false
  return timingSafeEqual(leftBuffer, rightBuffer)
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1'
  )
}

function networkInterfacePriority(name: string): number {
  if (/^(en\d+|eth\d+|wlan\d+|wi-?fi|以太网)/i.test(name)) return 0
  if (/^(utun|tun|tap|bridge|docker|veth|vmnet|vbox|tailscale|zt)/i.test(name)) return 2
  return 1
}

function listLanAddresses(): string[] {
  const addresses: Array<{ name: string; address: string }> = []
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        addresses.push({ name, address: entry.address })
      }
    }
  }
  addresses.sort(
    (left, right) =>
      networkInterfacePriority(left.name) - networkInterfacePriority(right.name) ||
      left.name.localeCompare(right.name)
  )
  return Array.from(new Set(addresses.map((item) => item.address)))
}

function gatewayUrls(config: McpGatewayConfig): string[] {
  const rawHost = config.host.trim() || '127.0.0.1'
  const host = rawHost.replace(/^\[|\]$/g, '')
  const format = (target: string): string => {
    const formattedHost = target.includes(':') ? `[${target}]` : target
    return `http://${formattedHost}:${config.port}${GATEWAY_PATH}`
  }
  if (host === '0.0.0.0' || host === '::') {
    const addresses = listLanAddresses()
    return addresses.length > 0
      ? addresses.map(format)
      : [format('127.0.0.1')]
  }
  return [format(host)]
}

function normalizeConfig(config: McpGatewayConfig): McpGatewayConfig {
  return {
    enabled: Boolean(config.enabled),
    host: config.host.trim() || '127.0.0.1',
    port: Number.isInteger(config.port) && config.port > 0 && config.port <= 65535
      ? config.port
      : 3927,
    authToken: config.authToken.trim()
  }
}

function configSignature(config: McpGatewayConfig): string {
  return JSON.stringify(config)
}

function findHost(hosts: HostRecord[], hostId: string): HostRecord | null {
  return hosts.find((host) => host.id === hostId.trim()) ?? null
}

export class McpGatewayServer {
  private httpServer: Server | null = null
  private sessions = new Map<string, GatewaySession>()
  private config: McpGatewayConfig | null = null
  private status: McpGatewayStatus = {
    running: false,
    host: '127.0.0.1',
    port: 3927
  }
  private operation: Promise<void> = Promise.resolve()

  constructor(
    private readonly db: GGTermDatabase,
    private readonly sshManager: SshManager,
    private readonly portForwardManager?: PortForwardManager
  ) {}

  getStatus(): McpGatewayStatus {
    return {
      ...this.status,
      sessions: this.sessions.size,
      lanAddresses: listLanAddresses()
    }
  }

  restart(config: McpGatewayConfig): Promise<McpGatewayStatus> {
    const normalized = normalizeConfig(config)
    this.operation = this.operation
      .catch(() => {})
      .then(() => this.applyConfig(normalized))
      .catch((error) => {
        const urls = gatewayUrls(normalized)
        this.status = {
          running: false,
          host: normalized.host,
          port: normalized.port,
          url: urls[0],
          urls,
          error: translate("MCP 服务启动失败：{0}", { 0: nonEmptyErrorMessage(error) })
        }
      })
    return this.operation.then(() => this.getStatus())
  }

  async dispose(): Promise<void> {
    this.config = null
    await this.operation.catch(() => {})
    await this.stopListening()
    this.status = {
      running: false,
      host: this.status.host,
      port: this.status.port
    }
  }

  private async applyConfig(config: McpGatewayConfig): Promise<void> {
    if (
      this.config &&
      configSignature(this.config) === configSignature(config) &&
      (this.httpServer || !config.enabled)
    ) {
      return
    }

    await this.stopListening()
    this.config = config
    if (!config.enabled) {
      const urls = gatewayUrls(config)
      this.status = {
        running: false,
        host: config.host,
        port: config.port,
        url: urls[0],
        urls
      }
      return
    }
    if (!isLoopbackHost(config.host) && !config.authToken) {
      const urls = gatewayUrls(config)
      this.status = {
        running: false,
        host: config.host,
        port: config.port,
        url: urls[0],
        urls,
        error: translate("监听非本机地址时必须设置访问令牌")
      }
      return
    }

    await new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const server = createServer((req, res) => {
        void this.handleHttpRequest(req, res)
      })
      server.once('error', (error) => {
        this.httpServer = null
        this.status = {
          running: false,
          host: config.host,
          port: config.port,
          error: translate("MCP 服务启动失败：{0}", { 0: nonEmptyErrorMessage(error) })
        }
        finish()
      })
      server.listen(config.port, config.host, () => {
        const urls = gatewayUrls(config)
        this.httpServer = server
        this.status = {
          running: true,
          host: config.host,
          port: config.port,
          url: urls[0],
          urls
        }
        finish()
      })
    })
  }

  private async stopListening(): Promise<void> {
    const server = this.httpServer
    this.httpServer = null
    const sessions = Array.from(this.sessions.values())
    this.sessions.clear()
    await Promise.all(
      sessions.map(async (session) => {
        await session.transport.close().catch(() => {})
        await session.server.close().catch(() => {})
      })
    )
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const token = this.config?.authToken.trim() ?? ''
    if (!token) return true
    const authorization = req.headers.authorization
    const bearer =
      typeof authorization === 'string' && authorization.toLowerCase().startsWith('bearer ')
        ? authorization.slice(7).trim()
        : ''
    if (bearer && safeStringEqual(bearer, token)) return true
    const direct = req.headers['x-ggterm-token']
    if (typeof direct === 'string' && safeStringEqual(direct.trim(), token)) return true
    return false
  }

  private async handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Mcp-Session-Id, Mcp-Protocol-Version'
      )
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
        })
        res.end()
        return
      }

      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      if (pathname !== GATEWAY_PATH) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'Not found' }))
        return
      }
      if (!this.isAuthorized(req)) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return
      }

      const rawSessionId = req.headers['mcp-session-id']
      const sessionId = typeof rawSessionId === 'string' ? rawSessionId : undefined

      if (req.method === 'POST') {
        if (sessionId) {
          const entry = this.sessions.get(sessionId)
          if (!entry) {
            res.writeHead(404, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: 'MCP session not found' }))
            return
          }
          await entry.transport.handleRequest(req, res)
          return
        }

        let server: McpServer | null = null
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableJsonResponse: true,
          onsessioninitialized: (id) => {
            if (server) this.sessions.set(id, { transport, server })
          },
          onsessionclosed: (id) => {
            const closed = this.sessions.get(id)
            this.sessions.delete(id)
            if (closed) void closed.server.close().catch(() => {})
          }
        })
        server = this.createMcpServer()
        transport.onclose = () => {
          const id = transport.sessionId
          if (id) this.sessions.delete(id)
        }
        await server.connect(transport)
        await transport.handleRequest(req, res)
        return
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        if (!sessionId) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing Mcp-Session-Id header' }))
          return
        }
        const entry = this.sessions.get(sessionId)
        if (!entry) {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'MCP session not found' }))
          return
        }
        await entry.transport.handleRequest(req, res)
        return
      }

      res.writeHead(405, {
        Allow: 'GET, POST, DELETE, OPTIONS',
        'content-type': 'application/json'
      })
      res.end(JSON.stringify({ error: 'Method not allowed' }))
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' })
      }
      res.end(
        JSON.stringify({
          error: translate("MCP 请求处理失败：{0}", { 0: nonEmptyErrorMessage(error) })
        })
      )
    }
  }

  private createMcpServer(): McpServer {
    const server = new McpServer({ name: 'ggterm', version: '2.0.3' })
    const db = this.db
    const sshManager = this.sshManager
    const portForwardManager = this.portForwardManager

    server.registerTool(
      'list_hosts',
      {
        title: 'List hosts',
        description:
          'List configured SSH hosts with lightweight identity and group info only: id, alias, folder, and pin state. Call get_host_details with a hostId to inspect a specific host\'s addresses, accounts (without secrets), jump chains, and notes.',
        inputSchema: {},
        annotations: { readOnlyHint: true }
      },
      async () => {
        try {
          const allHosts = db.listHosts()
          const folders = db.listFolders()
          const folderLookup = new Map(folders.map((folder) => [folder.id, folder]))
          return jsonResult({
            ok: true,
            hosts: allHosts.map((host) => ({
              id: host.id,
              alias: host.alias,
              folderId: host.folderId,
              folderPath: buildFolderPath(folderLookup, host.folderId, translate("未分组")),
              isPinned: host.isPinned
            })),
            folders: folders.map((folder) => ({
              id: folder.id,
              name: folder.name,
              parentId: folder.parentId
            }))
          })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'get_host_details',
      {
        title: 'Get host details',
        description:
          'Get full connection configuration for a single host: addresses, accounts (without secrets), jump chains, notes, folder, and pin state. Call list_hosts first to find the hostId.',
        inputSchema: {
          hostId: z.string().min(1)
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const folders = db.listFolders()
          const folderLookup = new Map(folders.map((folder) => [folder.id, folder]))
          return jsonResult({
            ok: true,
            host: {
              ...describeHostForAgent(host, allHosts),
              folderId: host.folderId,
              folderPath: buildFolderPath(folderLookup, host.folderId, translate("未分组")),
              isPinned: host.isPinned
            }
          })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'list_projects',
      {
        title: 'List projects',
        description: 'List GGTerm2 workspace projects and their attached resources.',
        inputSchema: {},
        annotations: { readOnlyHint: true }
      },
      async () => {
        try {
          return jsonResult({ ok: true, projects: db.listProjects() })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'list_threads',
      {
        title: 'List threads',
        description: 'List GGTerm2 conversation threads with basic metadata.',
        inputSchema: {
          projectId: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional()
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const limit = input.limit ?? 50
          const threads = db
            .listThreads()
            .filter((thread) => !input.projectId || thread.projectId === input.projectId)
            .slice(0, limit)
            .map((thread) => ({
              id: thread.id,
              title: thread.title,
              projectId: thread.projectId,
              hostIds: thread.hostIds,
              localDirs: thread.localDirs,
              localFiles: thread.localFiles,
              isPinned: thread.isPinned,
              isArchived: Boolean(thread.isArchived),
              updatedAt: thread.updatedAt
            }))
          return jsonResult({ ok: true, threads })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'get_thread',
      {
        title: 'Get thread',
        description:
          'Read a GGTerm2 conversation thread and its recent text messages.',
        inputSchema: {
          threadId: z.string().min(1),
          messageLimit: z.number().int().min(1).max(100).optional()
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const thread = db.listThreads().find((item) => item.id === input.threadId)
          if (!thread) return errorResult(translate("会话不存在：{0}", { 0: input.threadId }))
          const limit = input.messageLimit ?? 20
          const messages = db
            .listMessagesByThread(thread.id)
            .slice(-limit)
            .map((message) => ({
              id: message.id,
              role: message.role,
              createdAt: message.createdAt,
              text: message.parts
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('\n')
                .trim()
            }))
            .filter((message) => message.text)
          return jsonResult({
            ok: true,
            thread: {
              id: thread.id,
              title: thread.title,
              projectId: thread.projectId,
              hostIds: thread.hostIds,
              localDirs: thread.localDirs,
              localFiles: thread.localFiles,
              updatedAt: thread.updatedAt
            },
            messages
          })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'exec_remote_command',
      {
        title: 'Execute remote command',
        description:
          'Execute one command on a configured remote host over SSH. Returns output, exit code, and a sessionId when the command is still running.',
        inputSchema: {
          hostId: z.string().min(1),
          command: z.string().min(1),
          tty: z.boolean().optional().describe('Default false. Keep false for python3 -i code submissions.'),
          cwd: z.string().optional(),
          yieldMs: z.number().int().min(200).max(60_000).optional(),
          connectTimeoutMs: z.number().int().min(1_000).max(60_000).optional(),
          execTimeoutMs: z.number().int().min(1_000).max(300_000).optional()
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.execUnified(host, input.command, {
            tty: input.tty,
            cwd: input.cwd,
            yieldMs: input.yieldMs ?? 15_000,
            connectTimeoutMs: input.connectTimeoutMs,
            execTimeoutMs: input.execTimeoutMs,
            maxChars: MAX_GATEWAY_OUTPUT_CHARS,
            ownerThreadId: GATEWAY_EXEC_OWNER_ID,
            allHosts
          })
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'remote_session_input',
      {
        title: 'Interact with remote command session',
        description:
          'Write stdin to or poll a remote command session created by exec_remote_command.',
        inputSchema: {
          sessionId: z.string().min(1),
          chars: z.string().optional(),
          mode: z.enum(SHELL_INPUT_MODES).optional().describe(
            'raw for keystrokes (default), paste for bracketed PTY paste, code for complete Python source on non-PTY python3 -i.'
          ),
          yieldMs: z.number().int().min(100).max(60_000).optional()
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          const result = await sshManager.writeExecStdin(
            input.sessionId,
            input.chars ?? '',
            {
              mode: input.mode,
              yieldMs: input.yieldMs ?? 5_000,
              maxChars: MAX_GATEWAY_OUTPUT_CHARS
            }
          )
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'close_remote_session',
      {
        title: 'Close remote command session',
        description: 'Close a remote command session created by exec_remote_command.',
        inputSchema: {
          sessionId: z.string().min(1)
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          const closed = sshManager.closeExecSession(input.sessionId)
          return jsonResult({ ok: closed, sessionId: input.sessionId })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'list_exec_sessions',
      {
        title: 'List remote command sessions',
        description:
          'List active remote command sessions started through this MCP Gateway. Use the returned sessionId with remote_session_input or close_remote_session.',
        inputSchema: {},
        annotations: { readOnlyHint: true }
      },
      async () => {
        try {
          const sessions = sshManager
            .listExecSessions(GATEWAY_EXEC_OWNER_ID)
            .map((session) => ({
              sessionId: session.sessionId,
              kind: session.kind,
              hostId: session.hostId,
              hostAlias: session.hostAlias,
              command: session.command,
              cwd: session.cwd,
              tty: session.tty,
              ...(session.backgroundTask ? { backgroundTask: true } : {}),
              ...(session.label ? { label: session.label } : {}),
              running: session.running,
              createdAt: session.createdAt,
              lastActivityAt: session.lastActivityAt
            }))
          return jsonResult({ ok: true, sessions })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'test_host_connection',
      {
        title: 'Test host connection',
        description:
          'Test SSH connectivity and authentication for a configured host, optionally using a specific address, account, or jump chain. Connection attempts use safe retries within timeoutMs/connectTimeoutMs.',
        inputSchema: {
          hostId: z.string().min(1),
          ...gatewayRemoteTargetSchema,
          timeoutMs: z
            .number()
            .int()
            .min(1_000)
            .max(60_000)
            .optional()
            .describe('Connection budget in milliseconds, including safe retries.')
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          if (
            input.addressId &&
            !getHostAddresses(host).some((address) => address.id === input.addressId)
          ) {
            return errorResult(translate("地址不存在：{0}", { 0: input.addressId }))
          }
          if (
            input.accountId &&
            !getHostAccounts(host).some((account) => account.id === input.accountId)
          ) {
            return errorResult(translate("账号不存在：{0}", { 0: input.accountId }))
          }
          if (
            input.jumpChainId &&
            !getHostJumpChains(host).some((chain) => chain.id === input.jumpChainId)
          ) {
            return errorResult(translate("跳板链不存在：{0}", { 0: input.jumpChainId }))
          }
          const target = resolveHostConnectionTarget(host, {
            addressId: input.addressId,
            accountId: input.accountId,
            jumpChainId: input.jumpChainId,
            direct: input.direct
          })
          const hostById = new Map(allHosts.map((item) => [item.id, item]))
          const hopHostIds = target.jumpChain?.hopHostIds ?? []
          const missingHopIds = hopHostIds.filter((hostId) => !hostById.has(hostId))
          if (missingHopIds.length > 0) {
            return errorResult(
              translate("跳板链所需的跳板主机不存在：{0}", {
                0: missingHopIds.join('、')
              })
            )
          }
          const result = await sshManager.testConnection({
            target: buildTestHopFromHost(host, {
              address: target.address,
              account: target.account
            }),
            hops: hopHostIds.map((hostId) => buildTestHopFromHost(hostById.get(hostId)!)),
            timeoutMs: input.connectTimeoutMs ?? input.timeoutMs
          })
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'sftp_list',
      {
        title: 'List remote directory',
        description: 'List a remote directory over SFTP on a configured host.',
        inputSchema: {
          hostId: z.string().min(1),
          path: z.string().min(1),
          connectTimeoutMs: z.number().int().min(1_000).max(60_000).optional()
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.listDirectory(host, input.path, {
            allHosts,
            connectTimeoutMs: input.connectTimeoutMs
          })
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'sftp_read',
      {
        title: 'Read remote file',
        description: 'Read a remote file over SFTP on a configured host.',
        inputSchema: {
          hostId: z.string().min(1),
          path: z.string().min(1),
          maxBytes: z.number().int().min(1024).max(4 * 1024 * 1024).optional(),
          connectTimeoutMs: z.number().int().min(1_000).max(60_000).optional()
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.readFile(host, input.path, 'auto', {
            allHosts,
            connectTimeoutMs: input.connectTimeoutMs,
            maxBytes: input.maxBytes ?? 512 * 1024
          })
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'sftp_write',
      {
        title: 'Write remote file',
        description: 'Write text or base64-decoded content to a remote file over SFTP.',
        inputSchema: {
          hostId: z.string().min(1),
          path: z.string().min(1),
          content: z.string(),
          encoding: z.enum(['utf8', 'base64']).optional(),
          ...gatewayRemoteTargetSchema
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.writeFile(
            host,
            input.path,
            input.content,
            input.encoding ?? 'utf8',
            buildGatewaySftpOptions(input, allHosts)
          )
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'sftp_mkdir',
      {
        title: 'Create remote directory',
        description: 'Create a directory on a remote host over SFTP.',
        inputSchema: {
          hostId: z.string().min(1),
          path: z.string().min(1),
          recursive: z.boolean().optional().describe('Create missing parent directories. Default true.'),
          ...gatewayRemoteTargetSchema
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.mkdir(
            host,
            input.path,
            input.recursive ?? true,
            buildGatewaySftpOptions(input, allHosts)
          )
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'sftp_rename',
      {
        title: 'Rename remote path',
        description: 'Rename or move a remote file or directory over SFTP.',
        inputSchema: {
          hostId: z.string().min(1),
          fromPath: z.string().min(1),
          toPath: z.string().min(1),
          ...gatewayRemoteTargetSchema
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.renamePath(
            host,
            input.fromPath,
            input.toPath,
            buildGatewaySftpOptions(input, allHosts)
          )
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'sftp_remove',
      {
        title: 'Remove remote path',
        description:
          'Remove a remote file or directory over SFTP. Set recursive=true to remove a non-empty directory.',
        inputSchema: {
          hostId: z.string().min(1),
          path: z.string().min(1),
          recursive: z
            .boolean()
            .optional()
            .describe('Recursively remove a non-empty directory. Default false.'),
          ...gatewayRemoteTargetSchema
        },
        annotations: { readOnlyHint: false, destructiveHint: true }
      },
      async (input) => {
        try {
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await sshManager.removePath(
            host,
            input.path,
            input.recursive ?? false,
            buildGatewaySftpOptions(input, allHosts)
          )
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'list_skills',
      {
        title: 'List enabled skills',
        description: 'List skills enabled in GGTerm2.',
        inputSchema: {},
        annotations: { readOnlyHint: true }
      },
      async () => {
        try {
          const skills = await getEnabledSkills(db.getSettings())
          return jsonResult({
            ok: true,
            skills: skills.map((skill) => ({
              name: skill.name,
              description: skill.description,
              path: skill.path
            }))
          })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'read_skill',
      {
        title: 'Read skill',
        description:
          'Read the SKILL.md of an enabled skill, or a relative reference file inside that skill directory.',
        inputSchema: {
          name: z.string().min(1),
          file: z.string().optional()
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          const result = await readSkillContent(db.getSettings(), input.name, input.file)
          return result.ok ? jsonResult(result) : errorResult(result.error ?? translate("读取技能失败"))
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'list_port_forwards',
      {
        title: 'List port forwards',
        description:
          'List active or failed TCP port forwarding mappings in GGTerm2. Pass hostId to filter a specific host.',
        inputSchema: {
          hostId: z.string().min(1).optional()
        },
        annotations: { readOnlyHint: true }
      },
      async (input) => {
        try {
          if (!portForwardManager) {
            return errorResult(translate("当前运行环境未启用端口转发管理"))
          }
          if (input.hostId) {
            const host = findHost(db.listHosts(), input.hostId)
            if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          }
          const forwards = portForwardManager
            .list()
            .filter((item) => item.status !== 'stopped')
            .filter((item) => !input.hostId || item.hostId === input.hostId)
          return jsonResult({ ok: true, total: forwards.length, forwards })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'create_port_forward',
      {
        title: 'Create port forward',
        description:
          'Create a TCP port forwarding mapping on an SSH host. direction="local" listens on this computer and forwards through the SSH host to targetHost:targetPort as seen from that host (ssh -L). direction="remote" makes the SSH host listen on bindAddress:bindPort and forward incoming connections to targetHost:targetPort reachable from this computer (ssh -R). Use 127.0.0.1 for bindAddress unless the user explicitly wants LAN exposure. Optionally set a short name describing what the mapping is used for. The mapping stays active until closed or the app exits.',
        inputSchema: {
          hostId: z.string().min(1).describe('SSH host ID that carries the tunnel.'),
          name: z
            .string()
            .trim()
            .max(100)
            .optional()
            .describe('Optional short rule name describing what this forwarding is used for.'),
          direction: z
            .enum(['local', 'remote'])
            .describe('local = local listener to remote target; remote = remote listener to local target.'),
          bindAddress: z
            .string()
            .trim()
            .min(1)
            .max(255)
            .optional()
            .describe('Listener address (default 127.0.0.1). Use 0.0.0.0 only when explicitly requested.'),
          bindPort: z.number().int().min(1).max(65535).describe('Listener port.'),
          targetHost: z
            .string()
            .trim()
            .min(1)
            .max(255)
            .describe('Target host resolved from the side that receives the forwarded connection.'),
          targetPort: z.number().int().min(1).max(65535).describe('Target port.'),
          ...gatewayRemoteTargetSchema
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          if (!portForwardManager) {
            return errorResult(translate("当前运行环境未启用端口转发管理"))
          }
          const allHosts = db.listHosts()
          const host = findHost(allHosts, input.hostId)
          if (!host) return errorResult(translate("主机不存在：{0}", { 0: input.hostId }))
          const result = await portForwardManager.create(
            host,
            {
              hostId: host.id,
              ...(input.name?.trim() ? { name: input.name.trim() } : {}),
              direction: input.direction,
              ...(input.bindAddress ? { bindAddress: input.bindAddress } : {}),
              bindPort: input.bindPort,
              targetHost: input.targetHost,
              targetPort: input.targetPort,
              ...(input.addressId ? { addressId: input.addressId } : {}),
              ...(input.accountId ? { accountId: input.accountId } : {}),
              ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
              ...(input.direct !== undefined ? { direct: input.direct } : {})
            },
            allHosts,
            input.connectTimeoutMs
          )
          return jsonResult(result)
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'update_port_forward',
      {
        title: 'Update port forward name',
        description:
          'Update the display name/description of an existing TCP port forwarding mapping. Pass an empty name to clear it. This does not restart or interrupt the tunnel.',
        inputSchema: {
          forwardId: z.string().min(1),
          name: z
            .string()
            .trim()
            .max(100)
            .describe('New rule name describing what the mapping is used for. Pass an empty string to clear the name.')
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          if (!portForwardManager) {
            return errorResult(translate("当前运行环境未启用端口转发管理"))
          }
          return jsonResult(portForwardManager.rename(input.forwardId, input.name))
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    server.registerTool(
      'close_port_forward',
      {
        title: 'Close port forward',
        description:
          'Stop and remove a TCP port forwarding mapping created in GGTerm2. Requires the mapping ID returned by list_port_forwards or create_port_forward.',
        inputSchema: {
          forwardId: z.string().min(1)
        },
        annotations: { readOnlyHint: false }
      },
      async (input) => {
        try {
          if (!portForwardManager) {
            return errorResult(translate("当前运行环境未启用端口转发管理"))
          }
          if (!portForwardManager.close(input.forwardId)) {
            return errorResult(translate("端口映射不存在或已停止"))
          }
          return jsonResult({ ok: true, forwardId: input.forwardId })
        } catch (error) {
          return errorResult(error)
        }
      }
    )

    return server
  }
}
