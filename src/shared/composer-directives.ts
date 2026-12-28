import { formatHostMentions } from './host-mentions'
import { translate } from './i18n'
import {
  buildFolderPath,
  getDefaultHostAccount,
  getHostAccounts,
  getHostAddresses,
  resolveHostConnectionTarget
} from './host-utils'
import { getPathDisplayName, isLikelyLocalPath } from './local-path'
import type {
  HostAddress,
  HostFolder,
  HostRecord,
  ProjectCustomCommand
} from './types'

export type BuiltinSlashCommandId =
  | 'host'
  | 'inspect'
  | 'deploy'
  | 'files'
  | 'web'
  | 'plan'
  | 'goal'
  | 'compact'

export type SlashCommandId = BuiltinSlashCommandId | `project:${string}`

export type ComposerMode = 'plan' | 'goal'

export interface SlashCommandDef {
  id: SlashCommandId
  /** Command token without leading slash. */
  command: string
  /** Concise Chinese title shown in autocomplete & home cards. */
  title: string
  /** One-line description of what the command instructs the Agent to do. */
  description: string
  /** Optional short usage hint shown after /command in autocomplete. */
  argHint?: string
  aliases?: string[]
  /** Operational workflow guidance injected into the Agent's per-turn context. */
  promptDirective: string
  /** If true, forces context compaction before generating a reply. */
  forceCompaction?: boolean
  source?: 'system' | 'project'
  projectId?: string
  projectCommandId?: string
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    id: 'host',
    command: 'host',
    title: '主机运维',
    description: '登录远程主机排障、查日志或执行操作，配合 @主机 / @IP',
    argHint: '@主机 任务描述',
    aliases: ['ssh', 'server'],
    promptDirective:
      '聚焦远程主机运维与排障：优先核对目标主机并调用 exec_command / write_stdin 获取真实输出；若引用了未保存的主机且缺少账号凭据，先向用户确认登录信息；缺少密码时调用 request_secret 弹出安全输入框，绝不要让用户在对话里发送明文密码，也不要编造命令结果。'
  },
  {
    id: 'inspect',
    command: 'inspect',
    title: '资源巡检',
    description: '只读检查 CPU、内存、磁盘、关键服务与异常日志',
    argHint: '@主机 可选关注点',
    aliases: ['audit', 'check', 'health'],
    promptDirective:
      '执行只读健康巡检：依次采样负载/CPU、内存、磁盘、关键服务状态与近期错误日志，不执行任何写入或重启变更，最后输出结构化结论与建议。'
  },
  {
    id: 'deploy',
    command: 'deploy',
    title: '部署发布',
    description: '结合本地 @目录 与远程 @主机 核对差异并发布',
    argHint: '@本地目录 @目标主机 发布说明',
    aliases: ['release'],
    promptDirective:
      '按安全发布流程推进：先核对本地目录产物与目标主机现状，明确变更差异和回滚点；上传、改配置与重载服务严格遵守审批策略，变更后执行健康验证。'
  },
  {
    id: 'files',
    command: 'files',
    title: '文件管理',
    description: '浏览、读取或通过 SFTP 上传下载本地与远程文件',
    argHint: '@主机或目录 文件操作',
    aliases: ['sftp', 'file'],
    promptDirective:
      '聚焦文件与配置管理：优先使用 sftp_* 与 local_* 工具列出目录、读取/对比配置或传输文件；执行写入、覆盖或删除前确认目标路径并说明影响。'
  },
  {
    id: 'web',
    command: 'web',
    title: '网页操作',
    description: '用内置浏览器打开页面、检查状态、交互并进行必要的视觉验证',
    argHint: '网址或验证目标',
    aliases: ['browser'],
    promptDirective:
      '使用内置浏览器工具访问并操作目标页面。优先使用 browser_inspect 读取 CDP 可访问性结构树（snapshot）与交互元素 ref（大页面可配合 selector/filter 聚焦），使用 browser_query 查询 DOM 属性、位置与计算样式，使用 browser_click / browser_type / browser_press_key 操作元素。严禁靠截图分析页面或查找元素；仅在已完成 browser_inspect 且确实需要像素级判断（Canvas、图表、图片或复杂视觉回归）时才使用 browser_screenshot。'
  },
  {
    id: 'plan',
    command: 'plan',
    title: '计划模式',
    description: '先只读勘察并输出分步方案与风险点，暂不执行变更',
    argHint: '任务目标',
    promptDirective:
      '计划模式（只读勘察）：本轮仅执行只读探测，禁止执行任何修改、写入、重启或删除操作；请输出清晰的分步执行计划、风险点与回滚方案，等待用户确认后再执行。'
  },
  {
    id: 'goal',
    command: 'goal',
    title: '持续目标',
    description: '拆解目标并自主多步推进，直到验证达成或遇审批阻塞',
    argHint: '最终目标与验收条件',
    promptDirective:
      '目标驱动模式：将任务拆解为可验证步骤，持续调用工具探测、推进并验证结果，直到目标完全达成或遇到需要用户审批/决策的阻塞点，每阶段给出关键证据。'
  },
  {
    id: 'compact',
    command: 'compact',
    title: '压缩上下文',
    description: '立即压缩较早的会话历史以释放上下文窗口',
    argHint: '可选保留重点',
    forceCompaction: true,
    promptDirective:
      '已请求压缩当前会话历史。若用户仅发送了 /compact 而无额外任务，请简短确认上下文已整理并列出当前保留的关键目标与主机状态；若附带了新任务，请直接继续执行。'
  }
]

const SYSTEM_SLASH_COMMAND_NAMES = new Set(
  SLASH_COMMANDS.flatMap((command) => [
    command.command.toLowerCase(),
    ...(command.aliases ?? []).map((alias) => alias.toLowerCase())
  ])
)

export function normalizeProjectCustomCommandName(raw: string): string {
  return raw.trim().replace(/^\/+/, '').toLowerCase()
}

export function validateProjectCustomCommandName(raw: string): string | null {
  const command = normalizeProjectCustomCommandName(raw)
  if (!command) return translate("请输入指令名称")
  if (command.length > 32) return translate("指令名称不能超过 32 个字符")
  if (!/^[a-z][a-z0-9_-]*$/.test(command)) {
    return translate("指令名称需以字母开头，只能包含字母、数字、下划线和连字符")
  }
  if (SYSTEM_SLASH_COMMAND_NAMES.has(command)) {
    return translate("指令 /{0} 与系统指令同名，请更换名称", { 0: command })
  }
  return null
}

export function validateProjectCustomCommands(
  commands: readonly ProjectCustomCommand[]
): string | null {
  const seen = new Set<string>()
  for (const item of commands) {
    const command = normalizeProjectCustomCommandName(item.command ?? '')
    const nameError = validateProjectCustomCommandName(command)
    if (nameError) return nameError
    if (seen.has(command)) return translate("项目内已存在同名指令：/{0}", { 0: command })
    if (!item.prompt?.trim()) return translate("指令 /{0} 缺少提示词", { 0: command })
    seen.add(command)
  }
  return null
}

export function buildProjectSlashCommands(
  commands: readonly ProjectCustomCommand[] | undefined,
  projectId?: string
): SlashCommandDef[] {
  if (!commands?.length) return []
  const result: SlashCommandDef[] = []
  for (const item of commands) {
    const command = normalizeProjectCustomCommandName(item.command)
    if (validateProjectCustomCommandName(command)) continue
    const prompt = item.prompt.trim()
    if (!prompt) continue
    const description =
      item.description?.trim() ||
      prompt.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 120) ||
      '项目自定义指令'
    result.push({
      id: `project:${item.id}`,
      command,
      title: translate("项目指令"),
      description,
      promptDirective: prompt,
      source: 'project',
      ...(projectId ? { projectId } : {}),
      projectCommandId: item.id
    })
  }
  return result
}

/** Commands surfaced on the empty conversation home screen. */
export const HOME_SLASH_COMMAND_IDS: SlashCommandId[] = [
  'host',
  'inspect',
  'deploy',
  'files',
  'web',
  'plan'
]

export interface AutocompleteTrigger {
  start: number
  end: number
  query: string
}

export interface MentionHostCandidate {
  kind: 'host'
  id: string
  insertToken: string
  label: string
  detail: string
  meta?: string
  isSelected: boolean
  host: HostRecord
}

export interface MentionLocalDirCandidate {
  kind: 'local-dir'
  id: string
  insertToken: string
  label: string
  detail: string
}

export interface MentionLocalFileCandidate {
  kind: 'local-file'
  id: string
  insertToken: string
  label: string
  detail: string
}

export interface MentionAdhocHostCandidate {
  kind: 'adhoc-host'
  id: string
  insertToken: string
  label: string
  detail: string
}

export interface MentionActionCandidate {
  kind: 'action'
  id: 'action:add-host' | 'action:add-folder' | 'action:add-file'
  action: 'add-host' | 'add-folder' | 'add-file'
  label: string
  detail: string
}

export type MentionCandidate =
  | MentionHostCandidate
  | MentionLocalDirCandidate
  | MentionLocalFileCandidate
  | MentionAdhocHostCandidate
  | MentionActionCandidate

export interface DraftUrlMention {
  title: string
  url: string
}

export interface ResolvedHostMention {
  kind: 'host'
  raw: string
  start: number
  end: number
  hostId: string
  alias: string
  hostname: string
  port: number
  matchedAddressId?: string
  requestedUsername?: string
  requestedPort?: number
}

export interface ResolvedAdhocHostMention {
  kind: 'adhoc-host'
  raw: string
  start: number
  end: number
  hostname: string
  port?: number
  username?: string
}

export interface ResolvedLocalDirMention {
  kind: 'local-dir'
  raw: string
  start: number
  end: number
  path: string
  isMounted: boolean
}

export interface ResolvedLocalFileMention {
  kind: 'local-file'
  raw: string
  start: number
  end: number
  path: string
  isAttached: boolean
}

export interface ResolvedUrlMention {
  kind: 'url'
  raw: string
  start: number
  end: number
  title: string
  url: string
}

export type ResolvedMention =
  | ResolvedHostMention
  | ResolvedAdhocHostMention
  | ResolvedLocalDirMention
  | ResolvedLocalFileMention
  | ResolvedUrlMention

export interface ParsedComposerInput {
  slashCommand: SlashCommandDef | null
  commandSpan: { start: number; end: number } | null
  /** Prompt text with the leading /command removed (or full text if none). */
  cleanPrompt: string
  /** Effective active modes combining leading /plan|/goal and explicit UI mode toggles. */
  activeModes: ComposerMode[]
  /** All inline @mention occurrences in source order (for bubble highlighting). */
  mentions: ResolvedMention[]
  /** Deduplicated saved host IDs referenced via @mentions. */
  mentionedHostIds: string[]
  hostMentionError?: string
  hasUnresolvedMention?: boolean
  /** Deduplicated local directory paths referenced via @mentions. */
  mentionedLocalDirs: string[]
  /** Deduplicated attached local file paths referenced via @mentions. */
  mentionedLocalFiles: string[]
}

const ASCII_WORD_BEFORE_AT = /[A-Za-z0-9._%+-]/
const ASCII_TOKEN_CHAR = /[A-Za-z0-9._~:/@-]/
const TRAILING_PUNCT_RE = /[.,;:!?)\]}'"`]+$/
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/

function isAsciiWordChar(ch: string | undefined): boolean {
  return Boolean(ch && ASCII_WORD_BEFORE_AT.test(ch))
}

function isAsciiIdentifierChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_-]/.test(ch))
}

function getSlashCommandById(id: SlashCommandId): SlashCommandDef | undefined {
  return SLASH_COMMANDS.find((item) => item.id === id)
}

const COMMAND_LINK_URI_RE = /^ggterm:\/\/command\/([a-z][a-z0-9_-]*)\/?$/i

function findSlashCommandByName(
  name: string,
  projectCommands: readonly ProjectCustomCommand[] = []
): SlashCommandDef | undefined {
  const token = name.trim().replace(/^\/+/, '').toLowerCase()
  if (!token) return undefined
  const builtin = SLASH_COMMANDS.find(
    (item) => item.command === token || item.aliases?.includes(token)
  )
  if (builtin) return builtin
  return buildProjectSlashCommands(projectCommands).find(
    (item) => item.command === token
  )
}

export function parseCommandLinkUrl(url: string): SlashCommandDef | null {
  const match = url.trim().match(COMMAND_LINK_URI_RE)
  if (!match) return null
  return findSlashCommandByName(match[1] ?? '') ?? null
}

export function filterSlashCommands(
  query: string,
  projectCommands: readonly ProjectCustomCommand[] = []
): SlashCommandDef[] {
  const q = query.trim().toLowerCase()
  const commands = [...SLASH_COMMANDS, ...buildProjectSlashCommands(projectCommands)]
  if (!q) return commands
  return commands.filter((def) => {
    if (def.command.startsWith(q) || translate(def.title).toLowerCase().includes(q)) return true
    if (translate(def.description).toLowerCase().includes(q)) return true
    return def.aliases?.some((alias) => alias.startsWith(q)) ?? false
  })
}

export interface SlashCommandGroup {
  id: 'system' | 'project'
  label: string
  commands: SlashCommandDef[]
}

export function groupSlashCommands(
  commands: readonly SlashCommandDef[]
): SlashCommandGroup[] {
  const system = commands.filter((command) => command.source !== 'project')
  const project = commands.filter((command) => command.source === 'project')
  const groups: SlashCommandGroup[] = []
  if (system.length > 0) {
    groups.push({ id: 'system', label: translate("系统指令"), commands: system })
  }
  if (project.length > 0) {
    groups.push({ id: 'project', label: translate("项目指令"), commands: project })
  }
  return groups
}

/**
 * Detects an active `/command` token at the start of the input when the caret is inside it.
 */
export function getSlashTrigger(input: string, caret: number): AutocompleteTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, input.length))
  const beforeCaret = input.slice(0, safeCaret)
  const match = beforeCaret.match(/^(\s*)\/([a-zA-Z0-9_-]*)$/)
  if (!match) return null
  // Ensure there isn't already another non-whitespace character right after caret without space
  const start = match[1]!.length
  let end = safeCaret
  while (end < input.length && !/\s/.test(input[end]!)) {
    end += 1
  }
  return {
    start,
    end,
    query: (match[2] ?? '').toLowerCase()
  }
}

/**
 * Detects an active `@mention` trigger at the current caret position.
 * Works both after whitespace and immediately after CJK text (e.g. `请登陆主机@1.2.3.4`).
 */
export function getMentionTrigger(input: string, caret: number): AutocompleteTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, input.length))
  if (safeCaret === 0) return null
  // Do not conflict with leading `/command` completion
  if (getSlashTrigger(input, safeCaret)) return null

  // Walk backwards from caret until whitespace or newline, recording the earliest valid `@`
  let atIndex = -1
  for (let i = safeCaret - 1; i >= 0; i -= 1) {
    const ch = input[i]!
    if (/\s/.test(ch)) break
    if (ch === '@') {
      const prev = i > 0 ? input[i - 1] : undefined
      if (!isAsciiWordChar(prev)) {
        atIndex = i
        break
      }
    }
  }

  if (atIndex === -1) return null
  const query = input.slice(atIndex + 1, safeCaret)
  if (query.includes('\n')) return null

  return {
    start: atIndex,
    end: safeCaret,
    query
  }
}

function parseUserHostPort(token: string): {
  username?: string
  hostname: string
  port?: number
} | null {
  let rest = token.trim()
  if (!rest) return null
  let username: string | undefined
  const atIdx = rest.indexOf('@')
  if (atIdx > 0 && atIdx < rest.length - 1) {
    const maybeUser = rest.slice(0, atIdx)
    if (/^[A-Za-z0-9._-]+$/.test(maybeUser)) {
      username = maybeUser
      rest = rest.slice(atIdx + 1)
    }
  }

  let port: number | undefined
  const colonIdx = rest.lastIndexOf(':')
  if (colonIdx > 0 && colonIdx < rest.length - 1) {
    const maybePort = rest.slice(colonIdx + 1)
    if (/^\d{1,5}$/.test(maybePort)) {
      const num = Number(maybePort)
      if (num >= 1 && num <= 65535) {
        port = num
        rest = rest.slice(0, colonIdx)
      }
    }
  }

  const hostname = rest.trim()
  if (!hostname) return null
  return { username, hostname, port }
}

function isLikelyHostTarget(token: string): boolean {
  const parsed = parseUserHostPort(token)
  if (!parsed) return false
  const { hostname, username, port } = parsed
  if (IPV4_RE.test(hostname)) return true
  if (hostname.toLowerCase() === 'localhost') return true
  if (DOMAIN_RE.test(hostname)) return true
  if ((username || port !== undefined) && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(hostname)) {
    return true
  }
  return false
}

/**
 * Returns the normalized HTTP(S) URL if the entire trimmed clipboard text is a standalone URL.
 */
export function parseStandaloneUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return parsed.href
  } catch {
    return null
  }
}

/**
 * Builds a concise fallback display title from a URL before/when remote HTML title fetching fails.
 */
export function formatFallbackUrlTitle(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.host.replace(/^www\./i, '')
    const cleanPath = parsed.pathname.replace(/\/+$/, '')
    const combined = cleanPath && cleanPath !== '/' ? `${host}${cleanPath}` : host
    return combined.length > 44 ? `${combined.slice(0, 43)}…` : combined
  } catch {
    const stripped = rawUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
    return stripped.length > 44 ? `${stripped.slice(0, 43)}…` : stripped || rawUrl
  }
}

/**
 * Cleans a fetched page title so it stays single-line, compact, and safe inside `[Title](url)`.
 */
export function sanitizeUrlMentionTitle(rawTitle: string | undefined, fallbackUrl: string): string {
  const cleaned = (rawTitle ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return formatFallbackUrlTitle(fallbackUrl)
  return cleaned.length > 44 ? `${cleaned.slice(0, 43).trimEnd()}…` : cleaned
}

interface HostMatch {
  host: HostRecord
  matchedAddress?: HostAddress
  requestedUsername?: string
  requestedPort?: number
}

// Keep the ID inside the draft so copying, queuing, editing or resuming a message
// cannot silently reassign a selected alias to another record.
function tokenField(value: string): string {
  return value.replace(/[%{}|@\r\n]/g, char => encodeURIComponent(char))
}

export function hostMentionToken(host: HostRecord, address?: HostAddress, username?: string): string {
  const fields = [host.alias, host.id]
  if (address) fields.push(address.id, address.hostname, String(address.port))
  if (username) fields.push(username)
  return '{' + fields.map(tokenField).join('|') + '}'
}

function readHostToken(token: string, hosts: readonly HostRecord[]): HostMatch | undefined {
  const fields = token.slice(1, -1).split('|')
  if (![2, 5, 6].includes(fields.length)) return
  const host = hosts.find(h => tokenField(h.id) === fields[1])
  if (!host || tokenField(host.alias) !== fields[0]) return
  if (fields.length === 2) return { host }
  const matchedAddress = getHostAddresses(host).find(a => tokenField(a.id) === fields[2])
  if (!matchedAddress || tokenField(matchedAddress.hostname) !== fields[3] ||
      String(matchedAddress.port) !== fields[4]) return
  const requestedUsername = fields[5] && getHostAccounts(host).find(a => tokenField(a.username) === fields[5])?.username
  if (fields.length === 6 && !requestedUsername) return
  return { host, matchedAddress, requestedUsername }
}

export function bindHostMentions(raw: string, parsed: ParsedComposerInput, hosts: readonly HostRecord[]): string {
  let result = raw
  for (const mention of [...parsed.mentions].reverse()) {
    if (mention.kind !== 'host' || mention.raw.startsWith('@{')) continue
    const host = hosts.find(h => h.id === mention.hostId)
    if (!host) continue
    const address = getHostAddresses(host).find(a => a.id === mention.matchedAddressId)
    const token = hostMentionToken(host, address, mention.requestedUsername)
    result = result.slice(0, mention.start) + '@' + token + result.slice(mention.end)
  }
  return result
}

function matchHostByToken(token: string, hosts: readonly HostRecord[]): HostMatch | 'ambiguous' | null {
  const byId = hosts.find(host => host.id === token)
  if (byId) return { host: byId }
  const normalized = token.toLowerCase()
  const parsed = parseUserHostPort(token)
  const matches: HostMatch[] = []
  for (const host of hosts) {
    const addresses = parsed ? getHostAddresses(host).filter(addr =>
      addr.hostname.toLowerCase() === parsed.hostname.toLowerCase() &&
      (parsed.port === undefined || addr.port === parsed.port)
    ) : []
    if (addresses.length) {
      for (const address of addresses) {
        matches.push({ host, matchedAddress: address, requestedUsername: parsed?.username, requestedPort: parsed?.port })
      }
    } else if (host.alias.toLowerCase() === normalized) {
      // An endpoint-shaped alias must never shadow a different literal address.
      if (isLikelyHostTarget(token) || /^host-[a-f0-9]{8}$/i.test(token)) return 'ambiguous'
      matches.push({ host })
    }
  }
  if (matches.length > 1) return 'ambiguous'
  return matches[0] ?? null
}

/**
 * Returns grouped `@` autocomplete candidates (hosts, local dirs/files, and optional ad-hoc IP/host).
 */
function resolveHostGroupLabel(
  host: HostRecord,
  foldersById: ReadonlyMap<string, HostFolder>
): string {
  const folderLabel = buildFolderPath(foldersById, host.folderId, '')
  return folderLabel || translate("未分组")
}

export function getMentionCandidates(
  query: string,
  hosts: readonly HostRecord[],
  localDirs: readonly string[],
  selectedHostIds: readonly string[] = [],
  localFiles: readonly string[] = [],
  folders: readonly HostFolder[] = []
): MentionCandidate[] {
  const q = query.trim().toLowerCase()
  const selectedSet = new Set(selectedHostIds)
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]))

  const scoredHosts: Array<{ score: number; item: MentionHostCandidate }> = []
  for (const host of hosts) {
    const addresses = getHostAddresses(host)
    const accounts = getHostAccounts(host)
    const defaultAddr = resolveHostConnectionTarget(host).address
    const aliasLower = host.alias.toLowerCase()
    const groupLabel = resolveHostGroupLabel(host, foldersById)
    const groupLower = groupLabel.toLowerCase()

    const matchedAddr = q
      ? addresses.find(addr =>
          addr.hostname.toLowerCase() === q || `${addr.hostname}:${addr.port}`.toLowerCase() === q
        ) ?? addresses.find(
          (addr) =>
            addr.hostname.toLowerCase().includes(q) ||
            `${addr.hostname}:${addr.port}`.toLowerCase().includes(q)
        )
      : undefined
    const matchedAccount = q
      ? accounts.find((acc) => acc.username.toLowerCase().includes(q))
      : undefined

    const matches =
      !q ||
      aliasLower.includes(q) ||
      Boolean(matchedAddr) ||
      groupLower.includes(q) ||
      Boolean(matchedAccount)

    if (!matches) continue

    let score = 0
    if (q && (aliasLower === q || matchedAddr?.hostname.toLowerCase() === q)) score += 100
    else if (q && (aliasLower.startsWith(q) || matchedAddr?.hostname.toLowerCase().startsWith(q)))
      score += 60
    if (selectedSet.has(host.id)) score += 30
    if (host.isPinned) score += 15

    const shownAddr = matchedAddr ?? defaultAddr
    scoredHosts.push({
      score,
      item: {
        kind: 'host',
        id: host.id,
        insertToken: hostMentionToken(host, matchedAddr),
        label: host.alias,
        detail: `${shownAddr.hostname}:${shownAddr.port}`,
        meta: groupLabel,
        isSelected: selectedSet.has(host.id),
        host
      }
    })
  }

  scoredHosts.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return (b.item.host.lastUsedAt ?? 0) - (a.item.host.lastUsedAt ?? 0)
  })

  const hostCandidates = scoredHosts.slice(0, 8).map((entry) => entry.item)

  const dirCandidates: MentionLocalDirCandidate[] = localDirs
    .filter(
      (dir) => !q || dir.toLowerCase().includes(q) || getPathDisplayName(dir).toLowerCase().includes(q)
    )
    .slice(0, 5)
    .map((dir) => ({
      kind: 'local-dir',
      id: dir,
      insertToken: dir,
      label: getPathDisplayName(dir),
      detail: dir
    }))

  const fileCandidates: MentionLocalFileCandidate[] = localFiles
    .filter(
      (file) =>
        !q ||
        file.toLowerCase().includes(q) ||
        getPathDisplayName(file).toLowerCase().includes(q)
    )
    .slice(0, 5)
    .map((file) => ({
      kind: 'local-file',
      id: file,
      insertToken: file,
      label: getPathDisplayName(file),
      detail: file
    }))

  const result: MentionCandidate[] = [...hostCandidates, ...dirCandidates, ...fileCandidates]

  // If the user typed an IP / hostname / user@host not already matched verbatim, offer ad-hoc reference
  const cleanedQuery = query.trim().replace(TRAILING_PUNCT_RE, '')
  if (cleanedQuery && isLikelyHostTarget(cleanedQuery) && !matchHostByToken(cleanedQuery, hosts)) {
    result.push({
      kind: 'adhoc-host',
      id: `adhoc:${cleanedQuery}`,
      insertToken: cleanedQuery,
      label: cleanedQuery,
      detail: translate("未保存主机 · 发送后由 Agent 核对并引导连接")
    })
  }

  const showAddHostAction =
    !q ||
    result.length === 0 ||
    translate("添加远程主机 host ssh server").includes(q) ||
    q.includes('主机') ||
    q.includes('添加')
  const showAddFolderAction =
    !q ||
    result.length === 0 ||
    translate("添加本地文件夹 目录 folder dir").includes(q) ||
    q.includes('目录') ||
    q.includes('添加')
  const showAddFileAction =
    !q ||
    result.length === 0 ||
    translate("添加本地文件 file attach").includes(q) ||
    q.includes('文件') ||
    q.includes('添加')

  if (showAddHostAction) {
    result.push({
      kind: 'action',
      id: 'action:add-host',
      action: 'add-host',
      label: translate("添加远程主机"),
      detail: translate("选择或新建 SSH 主机并引用")
    })
  }
  if (showAddFolderAction) {
    result.push({
      kind: 'action',
      id: 'action:add-folder',
      action: 'add-folder',
      label: translate("添加本地文件夹"),
      detail: translate("选择本地目录挂载并引用")
    })
  }
  if (showAddFileAction) {
    result.push({
      kind: 'action',
      id: 'action:add-file',
      action: 'add-file',
      label: translate("添加本地文件"),
      detail: translate("选择单个或多个本地文件并引用")
    })
  }

  return result
}

/**
 * Replaces the active trigger range `[start, end)` with the chosen token and ensures clean spacing.
 */
export function applyAutocompleteInsertion(
  text: string,
  trigger: AutocompleteTrigger,
  inserted: string
): { nextText: string; nextCaret: number } {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  const needsTrailingSpace = after.length === 0 || !/^\s/.test(after)
  const suffix = needsTrailingSpace ? ' ' : ''
  const nextText = `${before}${inserted}${suffix}${after}`
  const nextCaret = before.length + inserted.length + suffix.length
  return { nextText, nextCaret }
}

/**
 * Parses a composer message into optional leading `/command`, inline `@mentions`, and clean prompt.
 * Handles CJK-adjacent mentions like `/host 请登陆主机@1.2.3.4查看系统登陆日志` and URL mentions `[Title](url)`.
 */
export function parseComposerInput(
  raw: string,
  hosts: readonly HostRecord[] = [],
  localDirs: readonly string[] = [],
  explicitModes: readonly ComposerMode[] = [],
  draftUrlMentions: readonly DraftUrlMention[] = [],
  localFiles: readonly string[] = [],
  projectCommands: readonly ProjectCustomCommand[] = []
): ParsedComposerInput {
  let slashCommand: SlashCommandDef | null = null
  let commandSpan: { start: number; end: number } | null = null
  let cleanPrompt = raw.trim()
  let scanOffset = 0

  const leadingMatch = raw.match(/^(\s*)(\/([a-zA-Z][a-zA-Z0-9_-]*))(?=\s|$)/)
  if (leadingMatch) {
    const def = findSlashCommandByName(leadingMatch[3]!, projectCommands)
    if (def) {
      slashCommand = def
      const start = leadingMatch[1]!.length
      const end = start + leadingMatch[2]!.length
      commandSpan = { start, end }
      cleanPrompt = raw.slice(end).trim()
      scanOffset = end
    }
  }

  const modeSet = new Set<ComposerMode>(explicitModes)
  if (slashCommand?.id === 'plan') modeSet.add('plan')
  if (slashCommand?.id === 'goal') modeSet.add('goal')

  // Prepare longest-first exact match tables for URL titles, aliases & mounted localDirs
  const sortedUrlMentions = [...draftUrlMentions]
    .filter((u) => u.title.trim().length > 0 && u.url.trim().length > 0)
    .sort((a, b) => b.title.length - a.title.length)
  const sortedDirs = [...localDirs]
    .filter((d) => d.trim().length > 0)
    .sort((a, b) => b.length - a.length)
  const sortedFiles = [...localFiles]
    .filter((file) => file.trim().length > 0)
    .sort((a, b) => b.length - a.length)
  const sortedHostsByAlias = [...hosts]
    .filter((h) => h.alias.trim().length > 0)
    .sort((a, b) => b.alias.length - a.alias.length)

  const mentions: ResolvedMention[] = []
  let hostMentionError: string | undefined
  let hasUnresolvedMention = false
  let i = scanOffset

  while (i < raw.length) {
    if (raw[i] === '[') {
      const markdownUrlMatch = raw
        .slice(i)
        .match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/i)
      if (markdownUrlMatch) {
        const end = i + markdownUrlMatch[0].length
        mentions.push({
          kind: 'url',
          raw: raw.slice(i, end),
          start: i,
          end,
          title: markdownUrlMatch[1]!,
          url: markdownUrlMatch[2]!
        })
        i = end
        continue
      }
      i += 1
      continue
    }

    if (raw[i] !== '@') {
      i += 1
      continue
    }

    const prev = i > 0 ? raw[i - 1] : undefined
    if (isAsciiWordChar(prev) && raw[i + 1] !== '{') {
      i += 1
      continue
    }

    const afterAt = raw.slice(i + 1)
    if (!afterAt || /^\s/.test(afterAt)) {
      i += 1
      continue
    }

    let matchedMention: ResolvedMention | null = null

    if (afterAt.startsWith('{')) {
      const token = afterAt.match(/^\{[^{}\r\n]*\}/)?.[0]
      const bound = token && readHostToken(token, hosts)
      if (!bound || !token) {
        hostMentionError = '主机引用已失效或被修改，请从 @ 列表重新选择主机。'
        i += 1 + (token?.length ?? 1)
        continue
      }
      const addr = bound.matchedAddress ?? resolveHostConnectionTarget(bound.host).address
      const end = i + token.length + 1
      matchedMention = {
        kind: 'host', raw: raw.slice(i, end), start: i, end,
        hostId: bound.host.id, alias: bound.host.alias, hostname: addr.hostname, port: addr.port,
        matchedAddressId: bound.matchedAddress?.id, requestedUsername: bound.requestedUsername
      }
    }

    // 0a. Active draft URL mentions `@Title` (resolved while editing in composer)
    if (!matchedMention && sortedUrlMentions.length > 0) {
      for (const entry of sortedUrlMentions) {
        if (afterAt.startsWith(entry.title)) {
          const nextChar = afterAt[entry.title.length]
          if (!nextChar || !isAsciiIdentifierChar(nextChar)) {
            const end = i + 1 + entry.title.length
            matchedMention = {
              kind: 'url',
              raw: raw.slice(i, end),
              start: i,
              end,
              title: entry.title,
              url: entry.url
            }
            break
          }
        }
      }
    }

    // 0b. Raw `@https://...` URL mention
    if (!matchedMention && /^https?:\/\//i.test(afterAt)) {
      const rawUrlMatch = afterAt.match(/^https?:\/\/[^\s<>"'\u4e00-\u9fff]+/i)
      if (rawUrlMatch) {
        const cleanedUrl = rawUrlMatch[0]!.replace(TRAILING_PUNCT_RE, '')
        const parsedUrl = parseStandaloneUrl(cleanedUrl)
        if (parsedUrl) {
          const end = i + 1 + cleanedUrl.length
          matchedMention = {
            kind: 'url',
            raw: raw.slice(i, end),
            start: i,
            end,
            title: formatFallbackUrlTitle(parsedUrl),
            url: parsedUrl
          }
        }
      }
    }

    // 1. Try attached localFiles (longest prefix match)
    if (!matchedMention) {
      for (const file of sortedFiles) {
        if (afterAt.startsWith(file)) {
          const nextChar = afterAt[file.length]
          if (!nextChar || !isAsciiIdentifierChar(nextChar)) {
            const end = i + 1 + file.length
            matchedMention = {
              kind: 'local-file',
              raw: raw.slice(i, end),
              start: i,
              end,
              path: file,
              isAttached: true
            }
            break
          }
        }
      }
    }

    // 2. Try mounted localDirs (longest prefix match)
    if (!matchedMention) {
      for (const dir of sortedDirs) {
        if (afterAt.startsWith(dir)) {
          const nextChar = afterAt[dir.length]
          if (!isAsciiIdentifierChar(nextChar)) {
            const end = i + 1 + dir.length
            matchedMention = {
              kind: 'local-dir',
              raw: raw.slice(i, end),
              start: i,
              end,
              path: dir,
              isMounted: true
            }
            break
          }
        }
      }
    }

    // A manual reference must match a whole name. A CJK suffix can be
    // another host name, and '@user@address' is a single target.
    if (!matchedMention) {
      const lower = afterAt.toLowerCase()
      const alias = sortedHostsByAlias.find(h =>
        lower.startsWith(h.alias.toLowerCase()) &&
        /^(?:$|[\s,，。；;、！!?？)）])/.test(afterAt.slice(h.alias.length))
      )
      let j = i + 1
      while (j < raw.length && ASCII_TOKEN_CHAR.test(raw[j]!)) j++
      const ascii = raw.slice(i + 1, j).replace(TRAILING_PUNCT_RE, '')
      const exactId = ascii && hosts.some(h => h.id === ascii)
      const rawToken = alias && !exactId ? afterAt.slice(0, alias.alias.length) : ascii
      if (rawToken.length > 0) {
        const end = i + 1 + rawToken.length
        const hostMatch = matchHostByToken(rawToken, hosts)
        if (hostMatch === 'ambiguous' ||
            (hostMatch && !alias && /[\p{L}\p{N}]/u.test(raw[end] ?? ''))) {
          hostMentionError = '主机引用不唯一或名称不完整，请从 @ 列表选择具体主机。'
          i = end
          continue
        }
        if (hostMatch) {
          const addr = hostMatch.matchedAddress ?? resolveHostConnectionTarget(hostMatch.host).address
          matchedMention = {
            kind: 'host',
            raw: raw.slice(i, end),
            start: i,
            end,
            hostId: hostMatch.host.id,
            alias: hostMatch.host.alias,
            hostname: addr.hostname,
            port: addr.port,
            matchedAddressId: hostMatch.matchedAddress?.id,
            requestedUsername: hostMatch.requestedUsername,
            requestedPort: hostMatch.requestedPort
          }
        } else if (isLikelyLocalPath(rawToken)) {
          const isMounted = localDirs.some((dir) => dir === rawToken)
          matchedMention = {
            kind: 'local-dir',
            raw: raw.slice(i, end),
            start: i,
            end,
            path: rawToken,
            isMounted
          }
        } else if (isLikelyHostTarget(rawToken)) {
          const parsedHost = parseUserHostPort(rawToken)!
          matchedMention = {
            kind: 'adhoc-host',
            raw: raw.slice(i, end),
            start: i,
            end,
            hostname: parsedHost.hostname,
            port: parsedHost.port,
            username: parsedHost.username
          }
        }
      }
    }

    if (matchedMention) {
      mentions.push(matchedMention)
      i = matchedMention.end
    } else {
      hasUnresolvedMention = true
      i += 1
    }
  }

  const mentionedHostIds = Array.from(
    new Set(
      mentions
        .filter((m): m is ResolvedHostMention => m.kind === 'host')
        .map((m) => m.hostId)
    )
  )
  const mentionedLocalDirs = Array.from(
    new Set(
      mentions
        .filter((m): m is ResolvedLocalDirMention => m.kind === 'local-dir' && m.isMounted)
        .map((m) => m.path)
    )
  )
  const mentionedLocalFiles = Array.from(
    new Set(
      mentions
        .filter(
          (m): m is ResolvedLocalFileMention =>
            m.kind === 'local-file' && m.isAttached
        )
        .map((m) => m.path)
    )
  )

  return {
    slashCommand,
    commandSpan,
    cleanPrompt,
    activeModes: Array.from(modeSet),
    mentions,
    mentionedHostIds,
    ...(hostMentionError ? { hostMentionError } : {}),
    ...(hasUnresolvedMention ? { hasUnresolvedMention } : {}),
    mentionedLocalDirs,
    mentionedLocalFiles
  }
}

/**
 * Formats parsed `/command`, active modes, and `@mentions` into structured lines
 * injected into the Agent's per-turn context preamble (keeps static system prompt cache-warm).
 */
export function buildComposerDirectiveLines(parsed: ParsedComposerInput): string[] {
  const lines: string[] = []

  if (parsed.slashCommand) {
    const commandLabel =
      parsed.slashCommand.source === 'project'
        ? translate("项目自定义指令")
        : parsed.slashCommand.title
    lines.push(
      translate("- 生效指令：/{0}（{1}）", { 0: parsed.slashCommand.command, 1: commandLabel }),
      ("  " + translate("执行要求：{0}", { 0: parsed.slashCommand.promptDirective }))
    )
  }

  // Append active mode directives if toggled via UI without matching slash command
  for (const mode of parsed.activeModes) {
    if (parsed.slashCommand?.id === mode) continue
    const modeDef = getSlashCommandById(mode)
    if (modeDef) {
      lines.push(
        translate("- 生效模式：{0}（/{1}）", { 0: modeDef.title, 1: modeDef.command }),
        ("  " + translate("执行要求：{0}", { 0: modeDef.promptDirective }))
      )
    }
  }

  return lines
}

/**
 * Expands a stored user message with its slash-command / mode instructions so
 * summaries can understand tasks initiated with commands like `/home_pc`.
 */
export function expandComposerCommandContext(
  raw: string,
  projectCommands: readonly ProjectCustomCommand[] = []
): string {
  const parsed = parseComposerInput(raw, [], [], [], [], [], projectCommands)
  const directiveLines = buildComposerDirectiveLines(parsed)
  if (directiveLines.length === 0) return raw
  const supplement = parsed.cleanPrompt.trim()
  return supplement
    ? translate("{0}\n\n用户补充：{1}", { 0: directiveLines.join('\n'), 1: supplement })
    : directiveLines.join('\n')
}

export function buildTurnDirectiveLines(
  parsed: ParsedComposerInput,
  hostsById: ReadonlyMap<string, HostRecord>
): string[] {
  const lines = buildComposerDirectiveLines(parsed)

  if (parsed.mentions.length > 0) {
    const seen = new Set<string>()
    const mentionLines: string[] = []
    for (const mention of parsed.mentions) {
      const dedupeKey =
        mention.kind === 'host'
          ? `host:${mention.hostId}:${mention.matchedAddressId ?? ''}:${mention.requestedUsername ?? ''}`
          : mention.kind === 'adhoc-host'
            ? `adhoc:${mention.username ?? ''}@${mention.hostname}:${mention.port ?? ''}`
            : mention.kind === 'url'
              ? `url:${mention.url}`
              : mention.kind === 'local-file'
                ? `file:${mention.path}`
                : `dir:${mention.path}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      if (mention.kind === 'host') {
        const host = hostsById.get(mention.hostId)
        const defaultAcc = host ? getDefaultHostAccount(host) : undefined
        const extras: string[] = [
          `hostId: ${mention.hostId}`,
          translate("地址: {0}:{1}", { 0: mention.hostname, 1: mention.port })
        ]
        if (mention.matchedAddressId) extras.push(`addressId: ${mention.matchedAddressId}`)
        if (mention.requestedUsername) extras.push(translate("指定账号: {0}", { 0: mention.requestedUsername }))
        else if (defaultAcc) extras.push(translate("默认账号: {0}", { 0: defaultAcc.username }))
        mentionLines.push(("  " + translate("- {0} -> 已保存主机（{1}）", { 0: formatHostMentions(mention.raw, 'id'), 1: extras.join(translate("，")) })))
      } else if (mention.kind === 'adhoc-host') {
        const targetDesc = [
          mention.username ? translate("账号: {0}", { 0: mention.username }) : null,
          translate("地址: {0}{1}", { 0: mention.hostname, 1: mention.port ? `:${mention.port}` : '' })
        ]
          .filter(Boolean)
          .join(translate("，"))
        mentionLines.push(
          ("  " + translate("- {0} -> 未保存的远程主机（{1}）。当前资产库未匹配到该地址；如需登录，请先确认是否已有相近主机，若确实未建档且消息中未提供登录凭据，请先询问账号与认证方式；需要密码时调用 request_secret 弹出安全输入框，不要让用户在对话里提供明文密码（若已提供完整凭据，可调用 create_host 建档，但需要用户将该主机加入当前会话授权后才能连接），不要编造输出。", { 0: mention.raw, 1: targetDesc }))
        )
      } else if (mention.kind === 'url') {
        mentionLines.push(
          ("  " + translate("- @{0} -> 网页链接：{1}（可使用 browser_open / browser_navigate 访问查看页面内容）", { 0: mention.title, 1: mention.url }))
        )
      } else if (mention.kind === 'local-file') {
        mentionLines.push(
          ("  " + translate("- {0} -> 已授权本地文件 {1}（可使用 local_read_file 读取）", { 0: mention.raw, 1: mention.path }))
        )
      } else {
        mentionLines.push(
          ("  " + translate("- {0} -> 本地路径 {1}{2}", { 0: mention.raw, 1: mention.path, 2: mention.isMounted ? translate("（已挂载目录）") : translate("（未挂载路径，请先确认权限或目录）") }))
        )
      }
    }

    if (mentionLines.length > 0) {
      lines.push(translate("- 本轮显式引用（@）："), ...mentionLines)
    }
  }

  return lines
}

/**
 * Expands composer draft `@Title` URL mentions into self-contained `[Title](url)` markers before send/persist.
 */
export function expandDraftUrlMentions(
  raw: string,
  draftUrlMentions: readonly DraftUrlMention[]
): string {
  if (!raw || draftUrlMentions.length === 0) return raw
  const parsed = parseComposerInput(raw, [], [], [], draftUrlMentions)
  const urlSpans = parsed.mentions.filter(
    (m): m is ResolvedUrlMention => m.kind === 'url' && m.raw.startsWith('@')
  )
  if (urlSpans.length === 0) return raw

  let output = ''
  let cursor = 0
  for (const span of urlSpans) {
    if (span.start < cursor) continue
    output += raw.slice(cursor, span.start)
    output += `[${span.title}](${span.url})`
    cursor = span.end
  }
  output += raw.slice(cursor)
  return output
}

/**
 * Generates a concise thread title from user composer text (stripping leading `/cmd` when args exist).
 */
export function deriveThreadTitleFromPrompt(
  raw: string,
  hosts: readonly HostRecord[] = [],
  localDirs: readonly string[] = [],
  projectCommands: readonly ProjectCustomCommand[] = []
): string {
  const parsed = parseComposerInput(raw, hosts, localDirs, [], [], [], projectCommands)
  const cleanPrompt = formatHostMentions(parsed.cleanPrompt).replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi,
    '$1'
  ).trim()
  if (cleanPrompt) return cleanPrompt.slice(0, 26)
  if (parsed.slashCommand) {
    const description = parsed.slashCommand.description.trim()
    if (
      parsed.slashCommand.source === 'project' &&
      description &&
      description !== '项目自定义指令'
    ) {
      return description.slice(0, 26)
    }
    if (parsed.slashCommand.source === 'project') {
      const promptLine = parsed.slashCommand.promptDirective
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean)
      if (promptLine) return promptLine.slice(0, 26)
    }
    return parsed.slashCommand.title.slice(0, 26)
  }
  return raw
    .trim()
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi, '$1')
    .slice(0, 26)
}
