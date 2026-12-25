import { toolSearch, type ToolSet } from 'ai'

export const TOOL_SEARCH_NAME = 'tool_search'

const BROWSER_ADVANCED_TOOL_NAMES = new Set([
  'browser_navigate',
  'browser_history',
  'browser_inspect',
  'browser_query',
  'browser_eval',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_copy',
  'browser_paste',
  'browser_scroll',
  'browser_wait_for',
  'browser_screenshot',
  'browser_release_control'
])

const SFTP_READ_TOOL_NAMES = new Set(['sftp_list', 'sftp_read', 'sftp_download'])

const SUBAGENT_CONTROL_TOOL_NAMES = new Set([
  'message_subagent',
  'wait_subagents',
  'stop_subagent'
])

const DEFERRED_TOOL_NAMES = new Set([
  'create_host',
  'update_host',
  'delete_host',
  'move_host_folder',
  'toggle_host_pin',
  'create_folder',
  'update_folder',
  'delete_folder',
  'create_project',
  'update_project',
  'delete_project',
  'toggle_project_pin',
  'set_project_archived',
  'create_thread',
  'update_thread',
  'delete_thread',
  'create_scheduled_task',
  'update_scheduled_task',
  'delete_scheduled_task',
  'sftp_write',
  'sftp_upload',
  'sftp_mkdir',
  'sftp_remove',
  'sftp_rename',
  'local_write_file',
  'local_mkdir',
  'local_remove',
  'local_rename',
  'local_open_path',
  'local_reveal_path',
  'create_mcp_server',
  'update_mcp_server',
  'delete_mcp_server',
  'test_mcp_server',
  'create_port_forward',
  'update_port_forward',
  'close_port_forward'
])

const SEARCH_ALIASES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/定时|计划|周期|每天|每周|每月|schedule|recurring|cron/i, ['schedule', 'scheduled', 'task']],
  [/主机|host/i, ['host']],
  [/文件夹|目录|folder|directory/i, ['folder']],
  [/项目|project/i, ['project']],
  [/会话|线程|对话|thread|conversation/i, ['thread', 'fork']],
  [/技能|skill/i, ['skill']],
  [/mcp|模型上下文|外部服务|server/i, ['mcp', 'server']],
  [/端口|转发|映射|tunnel|forward/i, ['port', 'forward']],
  [/浏览器|网页|页面|browser|page/i, ['browser', 'page']],
  [/上传|下载|远程文件|sftp|upload|download/i, ['sftp', 'upload', 'download']],
  [/写入|创建目录|删除|重命名|本地文件|local file|write|mkdir|rename|remove/i, [
    'local',
    'write',
    'mkdir',
    'rename',
    'remove',
    'open',
    'reveal'
  ]]
]

function tokenizeSearchText(value: string): string[] {
  return (
    value
      .replace(/([a-z\d])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

function searchDeferredTools({
  query,
  tools
}: {
  query: string
  tools: Array<{ name: string; description?: string }>
}): string[] {
  const normalized = query.replace(/\s+/g, ' ').trim().toLowerCase()
  const terms = new Set(tokenizeSearchText(query).filter((term) => term.length >= 2))
  if (normalized.length >= 2) terms.add(normalized)
  for (const [pattern, aliases] of SEARCH_ALIASES) {
    if (!pattern.test(normalized)) continue
    for (const alias of aliases) terms.add(alias)
  }
  const scored = tools.map((tool) => {
    const name = tool.name.toLowerCase()
    const nameWords = tokenizeSearchText(tool.name)
    const description = (tool.description ?? '').toLowerCase()
    let score = 0
    for (const term of terms) {
      if (name === term) score += 12
      else if (name.includes(term)) score += 4
      else if (nameWords.includes(term)) score += 3
      if (description.includes(term)) score += 1
    }
    if (
      normalized.length >= 3 &&
      (name.includes(normalized) || description.includes(normalized))
    ) {
      score += 4
    }
    return { name: tool.name, score }
  })
  return scored
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .map((item) => item.name)
}

function createToolSearchTool() {
  const searchTool = toolSearch({
    search: searchDeferredTools,
    maxResults: 8
  })
  searchTool.description =
    'Search deferred GGTerm2 built-in and external MCP tools by concise English keywords. Deferred tools are hidden until discovered. Returns up to 8 matches that become available on the next model step; wait for their definitions before calling. If nothing matches, try different or more specific keywords. Never invent or call unlisted tool names.'
  return searchTool
}

export function isDeferredToolName(name: string): boolean {
  return DEFERRED_TOOL_NAMES.has(name) || name.startsWith('mcp_')
}

export function prepareToolsForLoading(tools: ToolSet): ToolSet {
  const prepared: Record<string, unknown> = {}
  for (const [name, definition] of Object.entries(tools)) {
    if (!definition || typeof definition !== 'object') continue
    prepared[name] = isDeferredToolName(name)
      ? { ...definition, deferLoading: true }
      : definition
  }
  prepared[TOOL_SEARCH_NAME] = createToolSearchTool()
  return prepared as ToolSet
}

export interface ToolActivationState {
  hasAuthorizedHosts: boolean
  hasBrowserPages: boolean
  hasSubAgents: boolean
}

export function getActiveToolNames(
  tools: ToolSet,
  state: ToolActivationState
): string[] {
  const active: string[] = []
  for (const name of Object.keys(tools)) {
    if (name === TOOL_SEARCH_NAME || isDeferredToolName(name)) {
      active.push(name)
      continue
    }
    if (BROWSER_ADVANCED_TOOL_NAMES.has(name)) {
      if (state.hasBrowserPages) active.push(name)
      continue
    }
    if (SFTP_READ_TOOL_NAMES.has(name)) {
      if (state.hasAuthorizedHosts) active.push(name)
      continue
    }
    if (SUBAGENT_CONTROL_TOOL_NAMES.has(name)) {
      if (state.hasSubAgents) active.push(name)
      continue
    }
    active.push(name)
  }
  return active
}
