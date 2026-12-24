import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import os from 'node:os'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { buildFolderPath, describeHostForAgent } from '@shared/host-utils'
import { nonEmptyErrorMessage } from '@shared/error-message'
import { translate } from '@shared/i18n'
import type {
  HostRecord,
  McpGatewayConfig,
  McpGatewayStatus
} from '@shared/types'
import type { GGTermDatabase } from '../db/database'
import { SHELL_INPUT_MODES } from '../shell/shell-input'
import type { SshManager } from '../ssh/ssh-manager'
import { getEnabledSkills, readSkillContent } from './skills'

const GATEWAY_PATH = '/mcp'
const MAX_GATEWAY_OUTPUT_CHARS = 24_000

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
    private readonly sshManager: SshManager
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
    const server = new McpServer({ name: 'ggterm', version: '2.0.2' })
    const db = this.db
    const sshManager = this.sshManager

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

    return server
  }
}
