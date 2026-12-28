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
  'browser_close_popup',
  'browser_release_control'
])

const HOST_REQUIRED_TOOL_NAMES = new Set([
  'test_host_connection', 'sftp_list', 'sftp_read', 'sftp_download'
])

const SUBAGENT_CONTROL_TOOL_NAMES = new Set([
  'list_subagents',
  'message_subagent',
  'wait_subagents',
  'stop_subagent'
])

const DEFERRED_TOOL_NAMES = new Set([
  'query_tool_result',
  'render_topology',
  'render_chart',
  'run_background_command',
  'skill_write',
  'skill_install',
  'fork_thread',
  'create_host',
  'update_host',
  'delete_host',
  'move_host_folder',
  'create_folder',
  'update_folder',
  'delete_folder',
  'create_project',
  'update_project',
  'delete_project',
  'set_asset_pinned',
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
  'create_mcp_server',
  'update_mcp_server',
  'delete_mcp_server',
  'test_mcp_server',
  'create_port_forward',
  'update_port_forward',
  'close_port_forward'
])

// Specific file locations take precedence over a bare directory or folder.
const TOOL_DOMAINS: readonly [RegExp, string][] = [
  [/工具(?:调用)?(?:结果|输出)|(?:命令|浏览器|mcp)\s*结果|已保存(?:的)?(?:日志|结果|输出)|(?:tool|saved|mcp|browser|command) (?:result|output|log)|\bresult\s?id\b/, 'tool_result'],
  [/拓扑|topology/, 'topology'],
  [/图表|折线图|柱状图|饼图|chart/, 'chart'],
  [/后台命令|后台运行|后台任务|background command|run in background/, 'background_command'],
  [/技能|skill/, 'skill'],
  [/定时|计划|周期|每天|每周|每月|schedule|recurring|cron/, 'scheduled_task'],
  [/mcp *(?:服务|server)|模型上下文|外部服务/, 'mcp_server'],
  [/端口|转发|映射|tunnel|forward|\bport\b/, 'port_forward'],
  [/远程|上传|sftp|remote|upload/, 'sftp'],
  [/本机|本地|local|finder|文件管理器|file explorer/, 'local'],
  [/会话|线程|对话|thread|conversation/, 'thread'],
  [/主机|host/, 'host'],
  [/文件夹|目录|folder|directory/, 'folder'],
  [/项目|project/, 'project']
]

const TOOL_ACTIONS: readonly [RegExp, string[]][] = [
  [/所在位置|文件位置|文件管理器|定位|reveal|show in (?:finder|file explorer)/, ['open']],
  [/安装|install/, ['install']],
  [/分支|fork/, ['fork']],
  [/编写|write skill/, ['write']],
  [/重命名|改名|rename/, ['rename', 'update']],
  [/创建|新建|添加|新增|\b(?:create|add|mkdir)\b/, ['create', 'mkdir']],
  [/删除|移除|清除|delete|remove/, ['delete', 'remove', 'close']],
  [/修改|更新|编辑|调整|update|edit|modify/, ['update']],
  [/移动|迁移|move/, ['move']],
  [/归档|archive/, ['archived']],
  [/检测|测试|test/, ['test']],
  [/写入|写文件|write/, ['write']],
  [/上传|upload/, ['upload']],
  [/打开|open/, ['open']]
]

export function searchDeferredTools({
  query,
  tools
}: {
  query: string
  tools: Array<{ name: string; description?: string }>
}): string[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return []
  const exact = tools.find(tool => tool.name.toLowerCase() === normalized)
  if (exact) return [exact.name]

  const words = normalized.replace(/[_-]+/g, ' ')
  const byName = (name: string) => tools.some(tool => tool.name === name) ? [name] : []
  if (normalized === 'toggle_host_pin' || normalized === 'toggle_project_pin') return byName('set_asset_pinned')
  if (normalized === 'local_reveal_path') return byName('local_open_path')
  // A space-separated query may be natural language, including "close port forward".
  const exactWords = tools.find(tool => tool.name.toLowerCase().replace(/_/g, ' ') === words)
  if (exactWords && exactWords.name !== 'close_port_forward') return [exactWords.name]

  const domain = TOOL_DOMAINS.find(([pattern]) => pattern.test(words))?.[1]
  if (domain === 'tool_result') return byName('query_tool_result')
  if (domain === 'chart' || domain === 'topology') return byName('render_' + domain)

  // Never substitute a destructive action for an unavailable state change.
  if (/不要|禁止|勿|保留|不删|别删|\b(?:not|never|without|keep|don't)\b/.test(words)) return []
  const lookup = /查看|列出|查询|读取|浏览|\b(?:list|inspect|view|read|query)\b/.test(words)
  if (lookup && domain) return []
  if (/开启|启用|禁用|暂停|关闭|停止|停用|\b(?:enable|disable|pause|suspend|close|stop|turn (?:on|off))\b/.test(words)) {
    if (domain === 'mcp_server') return byName('update_mcp_server')
    if (domain === 'scheduled_task') return byName('update_scheduled_task')
    return []
  }
  if ((domain === 'host' || domain === 'project') && /置顶|\b(?:un)?pin\b/.test(words)) {
    return byName('set_asset_pinned')
  }
  if (domain === 'background_command') return byName('run_background_command')
  if (domain) {
    const actions = TOOL_ACTIONS.find(([pattern]) => pattern.test(words))?.[1]
    // Lists are already visible. An unsupported verb must not load unrelated
    // mutations (or tools on an external server with a similar name).
    if (!actions) return []
    return tools.filter(({ name }) =>
      !name.startsWith('mcp_') && name.includes(domain) &&
      actions.some(action => name.split('_').includes(action))
    ).map(tool => tool.name)
  }

  // Fall back to keywords only when no built-in domain was identified.
  const terms = new Set(words.match(/[\p{L}\p{N}]{3,}/gu))
  const scored = tools.map(tool => {
    const name = tool.name.toLowerCase()
    const tokens = name.split('_')
    const description = tool.description?.toLowerCase() ?? ''
    let score = 0
    for (const term of terms) {
      if (tokens.includes(term)) score += 4
      else if (description.includes(term)) score += 1
    }
    return { name: tool.name, score }
  })
  // A single generic word in a long description is a poor multi-word match.
  const minimumScore = terms.size > 1 ? 2 : 1
  return scored
    .filter(item => item.score >= minimumScore && item.name !== 'close_port_forward' &&
      (!lookup || item.name.startsWith('mcp_')))
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .map(item => item.name)
}

function createToolSearchTool() {
  const searchTool = toolSearch({
    search: searchDeferredTools,
    maxResults: 8
  })
  searchTool.description =
    'Search deferred built-in and MCP tools by exact name or Chinese/English action and target. Deferred tools are hidden until discovered. Returns up to 8 matches that become available on the next model step; wait for their definitions before calling. If nothing matches, try different or more specific keywords. Never invent or call unlisted tool names.'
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
  // The SDK searches only eligible tools. It applies deferLoading separately.
  return Object.keys(tools).filter(name => {
    if (BROWSER_ADVANCED_TOOL_NAMES.has(name)) return state.hasBrowserPages
    if (HOST_REQUIRED_TOOL_NAMES.has(name)) return state.hasAuthorizedHosts
    if (SUBAGENT_CONTROL_TOOL_NAMES.has(name)) return state.hasSubAgents
    return true
  })
}
