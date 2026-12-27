import { useMemo, type ReactNode } from 'react'
import { translate } from '@shared/i18n'
import { formatBrowserTabTitle, normalizeBrowserUrl } from '@shared/browser-url'
import { SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
import type { AuditLogEntry, DrawerTabKind, HostRecord, SubAgentRun } from '@shared/types'
import { formatHostAlias } from '../utils/host-alias'
import {
  BackgroundTasksIcon,
  CommandTraceIcon,
  FolderIcon,
  GlobeIcon,
  MetricsPulseIcon,
  PortForwardIcon,
  SearchIcon,
  SubAgentGlyph,
  SubAgentTreeIcon,
  TerminalPromptIcon
} from './Icons'

type ToolKind = Exclude<DrawerTabKind, 'new-tab'>

const toolOrder: Record<DrawerLauncherProps['contextMode'], ToolKind[]> = {
  session: ['terminal', 'background-tasks', 'subagents', 'files', 'browser', 'port-forward', 'metrics'],
  asset: ['terminal', 'port-forward', 'metrics', 'audit']
}

export const DRAWER_TOOL_ICON_CLASS: Record<ToolKind, string> = {
  subagents: 'text-[var(--icon-subagent)]',
  terminal: 'text-[var(--icon-remote-shell)]',
  files: 'text-[var(--icon-folder)]',
  browser: 'text-[var(--icon-browser)]',
  'port-forward': 'text-[var(--icon-port-forward)]',
  metrics: 'text-[var(--icon-metrics)]',
  audit: 'text-[var(--icon-audit)]',
  'background-tasks': 'text-[var(--accent)]'
}

function SearchResult({ name, icon, label, onClick }: {
  name: string
  icon?: ReactNode
  label: string
  onClick: () => void
}) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2 py-2 text-left">
      {icon}
      <span title={name} className={`ui-item-title min-w-0 flex-1 truncate text-[var(--ink-primary)] ${icon ? '' : 'font-mono'}`}>
        {name}
      </span>
      <span className="ui-metadata shrink-0 text-[var(--ink-secondary)]">{label}</span>
    </button>
  )
}

interface DrawerLauncherProps {
  contextMode: 'asset' | 'session'
  searchQuery: string
  setSearchQuery: (query: string) => void
  resourceDirs: string[]
  resourceFiles: string[]
  resourceHosts: HostRecord[]
  subAgents: SubAgentRun[]
  mergedDrawerAuditLogs: AuditLogEntry[]
  tileCounts: Partial<Record<ToolKind, number>>
  onOpenToolInTab: (kind: ToolKind, options?: { url: string; title: string }) => void
  onOpenSubAgentConversation?: (id: string) => void
  onOpenTerminal: (host: HostRecord) => void
  onOpenAudit: (id: string) => void
}

export function DrawerLauncher({
  contextMode,
  searchQuery,
  setSearchQuery,
  resourceDirs,
  resourceFiles,
  resourceHosts,
  subAgents,
  mergedDrawerAuditLogs,
  tileCounts,
  onOpenToolInTab,
  onOpenSubAgentConversation,
  onOpenTerminal,
  onOpenAudit
}: DrawerLauncherProps) {
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return null
    return {
      dirs: resourceDirs.filter((dir) => dir.toLowerCase().includes(q)),
      files: resourceFiles.filter((file) => file.toLowerCase().includes(q)),
      hosts: resourceHosts.filter(
        (h) => h.alias.toLowerCase().includes(q) || h.hostname.toLowerCase().includes(q)
      ),
      subAgents: subAgents.filter(
        (s) => s.title.toLowerCase().includes(q) || s.hostAlias.toLowerCase().includes(q)
      ),
      audits: mergedDrawerAuditLogs.filter(
        (a) =>
          a.command.toLowerCase().includes(q) ||
          a.summary.toLowerCase().includes(q) ||
          a.hostAlias.toLowerCase().includes(q)
      )
    }
  }, [
    searchQuery,
    resourceDirs,
    resourceFiles,
    resourceHosts,
    subAgents,
    mergedDrawerAuditLogs
  ])

  const tools = {
    'terminal': { title: translate("终端"), Icon: TerminalPromptIcon },
    'background-tasks': { title: translate("后台任务"), Icon: BackgroundTasksIcon },
    'subagents': { title: translate("子代理"), Icon: SubAgentTreeIcon },
    'files': { title: translate("资源目录"), Icon: FolderIcon },
    'browser': { title: translate("网页"), Icon: GlobeIcon },
    'port-forward': { title: translate("端口转发"), Icon: PortForwardIcon },
    'metrics': { title: translate("性能卡片"), Icon: MetricsPulseIcon },
    'audit': { title: translate("Agent 命令记录"), Icon: CommandTraceIcon }
  }
  const launcherTiles = toolOrder[contextMode].map(kind => ({ kind, ...tools[kind] }))

  return (
    <div className="mx-auto flex min-h-full max-w-[380px] flex-col justify-center px-5 pb-12">
      <form
        className="relative shrink-0"
        onSubmit={(e) => {
          e.preventDefault()
          if (contextMode !== 'session') return
          const normalized = normalizeBrowserUrl(searchQuery)
          if (normalized) {
            setSearchQuery('')
            onOpenToolInTab('browser', {
              url: normalized,
              title: formatBrowserTabTitle(normalized)
            })
          }
        }}
      >
        <label htmlFor="drawer-quick-search" className="sr-only">
          {contextMode === 'session' ? translate("搜索或输入网址") : translate("搜索")}
        </label>
        <SearchIcon
          size={14}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
        />
        <input
          id="drawer-quick-search"
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={contextMode === 'session' ? translate("搜索或输入网址") : translate("搜索")}
          className="w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2 pl-9 pr-3.5 ui-field-value text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
        />
      </form>

      {searchResults ? (
        <div className="mt-4 divide-y divide-[var(--border-hairline)]">
          {searchResults.dirs.length === 0 &&
          searchResults.files.length === 0 &&
          searchResults.hosts.length === 0 &&
          searchResults.subAgents.length === 0 &&
          searchResults.audits.length === 0 ? (
            <p className="py-4 text-center ui-help-text text-[var(--ink-secondary)]">{translate("无匹配结果")}</p>
          ) : (
            <>
              {searchResults.dirs.map((dir) => (
                <SearchResult key={dir} name={dir} label={translate("目录")} onClick={() => onOpenToolInTab('files')} />
              ))}
              {searchResults.files.map((file) => (
                <SearchResult key={file} name={file} label={translate("文件")} onClick={() => onOpenToolInTab('files')} />
              ))}
              {searchResults.hosts.map((host) => (
                <SearchResult key={host.id} name={host.alias} label="Shell" onClick={() => onOpenTerminal(host)} />
              ))}
              {searchResults.subAgents.map((run, idx) => (
                <SearchResult
                  key={run.id}
                  name={run.title}
                  icon={<SubAgentGlyph variant={idx} size={13} />}
                  label={translate(SUB_AGENT_STATUS_LABELS[run.status])}
                  onClick={() => onOpenSubAgentConversation?.(run.id)}
                />
              ))}
              {searchResults.audits.slice(0, 4).map((audit) => (
                <button
                  key={audit.id}
                  type="button"
                  onClick={() => onOpenAudit(audit.id)}
                  className="block w-full py-2 text-left"
                >
                  <div className="truncate font-mono ui-code text-[var(--ink-primary)]">
                    {audit.command}
                  </div>
                  <div className="ui-metadata [overflow-wrap:anywhere] text-[var(--ink-secondary)]">
                    {formatHostAlias(audit.hostAlias)} · {audit.summary}
                  </div>
                </button>
              ))}
            </>
          )}
        </div>
      ) : (
        <div className="mt-5">
          <div className="grid grid-cols-2 gap-2">
            {launcherTiles.map(({ kind, title, Icon }) => {
              const count = tileCounts[kind]
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => onOpenToolInTab(kind)}
                  className="flex min-w-0 flex-col items-start gap-2.5 rounded-2xl bg-[var(--bg-subtle)] p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex w-full items-center justify-between">
                    <Icon
                      size={15}
                      className={DRAWER_TOOL_ICON_CLASS[kind]}
                    />
                    {count !== undefined && (
                      <span
                        className={`font-mono ui-count tabular-nums ${
                          count === 0
                            ? 'text-[var(--ink-secondary)]'
                            : 'font-semibold text-[var(--accent)]'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </div>
                  <span className="[overflow-wrap:anywhere] ui-action-label text-[var(--ink-primary)]">
                    {title}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
