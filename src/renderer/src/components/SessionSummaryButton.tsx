import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
import type {
  AuditLogEntry,
  ChatMessage,
  DrawerTab,
  HostRecord,
  MessagePart,
  SubAgentRun
} from '@shared/types'
import { getDefaultHostAddress } from '@shared/host-utils'
import {
  formatFallbackUrlTitle,
  parseComposerInput,
  parseStandaloneUrl
} from '@shared/composer-directives'
import { formatBrowserTabTitle } from '@shared/browser-url'
import { useDismissable } from '../hooks/useDismissable'
import { collectActiveSummaryHostIds } from '../utils/summary-active-hosts'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CommandTraceIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  HostNodeIcon,
  ListStatusIcon,
  SubAgentGlyph
} from './Icons'

interface SessionSummaryButtonProps {
  messages: ChatMessage[]
  hosts: HostRecord[]
  sessionTabs: DrawerTab[]
  selectedHostIds: string[]
  selectedLocalDirs: string[]
  selectedLocalFiles: string[]
  subAgents: SubAgentRun[]
  auditLogs: AuditLogEntry[]
  onOpenHost: (hostId: string) => void
  onOpenUrl: (url: string) => void
  onOpenAudit: () => void
  onOpenAuditEntry: (entryId: string) => void
  onOpenSubAgents: (subAgentId?: string) => void
}

interface SummaryHost {
  id: string
  alias: string
  address: string
  commandCount: number
  isActive: boolean
}

interface SummaryPage {
  url: string
  title: string
  host: string
}

const MAX_SUMMARY_COMMANDS = 5
const MAX_VISIBLE_SUB_AGENTS = 5

function normalizeSummaryUrl(rawUrl: string): string | null {
  const normalized = parseStandaloneUrl(rawUrl)
  if (!normalized) return null
  try {
    const url = new URL(normalized)
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

function getAuditStatusColor(entry: AuditLogEntry): string {
  if (entry.status === 'failed' || entry.status === 'rejected') return 'var(--status-err-dot)'
  if (entry.status === 'cancelled') return 'var(--ink-secondary)'
  if (entry.status === 'pending') return 'var(--warning)'
  if (entry.status === 'running') return 'var(--accent)'
  if (typeof entry.exitCode === 'number' && entry.exitCode !== 0) return 'var(--status-warn-dot)'
  return 'var(--status-ok-dot)'
}

function SummarySection({
  title,
  count,
  children
}: {
  title: string
  count: number
  children: ReactNode
}) {
  return (
    <section className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-center justify-between px-1.5 pb-1">
        <h3 className="text-[13.5px] font-semibold text-[var(--ink-secondary)]">{title}</h3>
        <span className="font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
          {count}
        </span>
      </div>
      <div className="space-y-0.5">{children}</div>
    </section>
  )
}

export function SessionSummaryButton({
  messages,
  hosts,
  sessionTabs,
  selectedHostIds,
  selectedLocalDirs,
  selectedLocalFiles,
  subAgents,
  auditLogs,
  onOpenHost,
  onOpenUrl,
  onOpenAudit,
  onOpenAuditEntry,
  onOpenSubAgents
}: SessionSummaryButtonProps) {
  const [open, setOpen] = useState(false)
  const [visibleSubAgentCount, setVisibleSubAgentCount] = useState(MAX_VISIBLE_SUB_AGENTS)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelId = useId()

  useDismissable({
    open,
    onDismiss: () => setOpen(false),
    ignoreRefs: [rootRef]
  })

  const summary = useMemo(() => {
    const hostIds = new Set(selectedHostIds)
    const localDirSet = new Set(selectedLocalDirs)
    const localFileSet = new Set(selectedLocalFiles)
    const pages = new Map<string, { url: string; title: string }>()

    const addPage = (rawUrl: string, rawTitle?: string) => {
      const url = normalizeSummaryUrl(rawUrl)
      if (!url) return
      const title = rawTitle?.trim()
      const fallbackTitle = formatFallbackUrlTitle(url)
      const existing = pages.get(url)
      if (existing) {
        if (
          title &&
          title !== '网页' &&
          title !== '新标签页' &&
          (existing.title === fallbackTitle || existing.title === formatBrowserTabTitle(url))
        ) {
          existing.title = title
        }
        return
      }
      pages.set(url, {
        url,
        title: title && title !== '网页' && title !== '新标签页' ? title : fallbackTitle
      })
    }

    for (const tab of sessionTabs) {
      if (tab.kind === 'browser' && tab.url) {
        addPage(tab.url, tab.title)
      }
    }

    for (const run of subAgents) {
      if (run.hostId) hostIds.add(run.hostId)
    }

    for (const entry of auditLogs) {
      if (entry.hostId) hostIds.add(entry.hostId)
    }

    for (const message of messages) {
      for (const part of message.parts) {
        if (
          (part.type === 'execution-badge' || part.type === 'approval-request') &&
          part.hostId &&
          part.hostAlias !== '本机' &&
          part.hostAlias !== '内嵌浏览器' &&
          part.hostAlias !== '工作区'
        ) {
          hostIds.add(part.hostId)
        }

        if (
          (part.type === 'execution-badge' || part.type === 'approval-request') &&
          (part.toolName?.startsWith('browser_') || part.hostAlias === '内嵌浏览器')
        ) {
          const urlMatch = part.command.match(/https?:\/\/[^\s]+/i)
          if (urlMatch) {
            const title = part.resultSummary?.startsWith('已打开 ')
              ? part.resultSummary.slice('已打开 '.length)
              : undefined
            addPage(urlMatch[0].replace(/[)\]}>,，。；]+$/u, ''), title)
          }
        }
      }

      if (message.role !== 'user') continue
      const rawText = message.parts
        .filter(
          (part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text'
        )
        .map((part) => part.text)
        .join('\n')
      if (!rawText.trim()) continue

      const parsed = parseComposerInput(rawText, hosts, selectedLocalDirs, [], [], selectedLocalFiles)
      for (const mention of parsed.mentions) {
        if (mention.kind === 'host') {
          hostIds.add(mention.hostId)
        } else if (mention.kind === 'local-dir') {
          localDirSet.add(mention.path)
        } else if (mention.kind === 'local-file') {
          localFileSet.add(mention.path)
        } else if (mention.kind === 'url') {
          addPage(mention.url, mention.title)
        }
      }
    }

    const commandCountByHost = new Map<string, number>()
    for (const entry of auditLogs) {
      if (!entry.hostId) continue
      commandCountByHost.set(
        entry.hostId,
        (commandCountByHost.get(entry.hostId) ?? 0) + 1
      )
    }

    const hostsById = new Map(hosts.map((host) => [host.id, host]))
    const activeHostIds = collectActiveSummaryHostIds(messages, subAgents, auditLogs)
    const summaryHosts: SummaryHost[] = Array.from(hostIds)
      .map((hostId): SummaryHost | null => {
        const host = hostsById.get(hostId)
        if (!host) return null
        const address = getDefaultHostAddress(host)
        return {
          id: host.id,
          alias: host.alias,
          address:
            address.port && address.port !== 22
              ? `${address.hostname}:${address.port}`
              : address.hostname,
          commandCount: commandCountByHost.get(host.id) ?? 0,
          isActive: activeHostIds.has(host.id)
        }
      })
      .filter((host): host is SummaryHost => host !== null)
      .sort(
        (a, b) => b.commandCount - a.commandCount || a.alias.localeCompare(b.alias)
      )

    const summaryPages: SummaryPage[] = Array.from(pages.values()).map((page) => ({
      ...page,
      host: formatBrowserTabTitle(page.url)
    }))

    const recentSubAgents = [...subAgents].sort(
      (a, b) => b.updatedAt - a.updatedAt || b.startedAt - a.startedAt
    )

    return {
      hosts: summaryHosts,
      pages: summaryPages,
      localDirs: Array.from(localDirSet),
      localFiles: Array.from(localFileSet),
      subAgents: recentSubAgents,
      commandCount: auditLogs.length,
      recentCommands: auditLogs.slice(0, MAX_SUMMARY_COMMANDS)
    }
  }, [
    messages,
    hosts,
    sessionTabs,
    selectedHostIds,
    selectedLocalDirs,
    selectedLocalFiles,
    subAgents,
    auditLogs
  ])

  const hasActivity = summary.commandCount > 0
  const dynamicRowCount = summary.recentCommands.length
  const itemCount =
    summary.hosts.length +
    summary.pages.length +
    summary.localDirs.length +
    summary.localFiles.length +
    summary.subAgents.length +
    dynamicRowCount

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label="会话摘要"
        aria-expanded={open}
        aria-controls={panelId}
        title="会话摘要"
        className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
          open
            ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        <ListStatusIcon size={15} />
      </button>

      <div
        id={panelId}
        role="dialog"
        aria-label="会话摘要"
        aria-hidden={!open}
        inert={!open}
        className="session-summary-panel absolute right-0 top-[calc(100%+8px)] z-50 w-[min(344px,calc(100vw-24px))] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-[var(--shadow-popover)]"
      >
        {itemCount === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-7 text-center">
            <ListStatusIcon size={18} className="text-[var(--ink-secondary)]" />
            <div className="text-[12px] text-[var(--ink-secondary)]">
              会话中暂无需要关注的信息
            </div>
          </div>
        ) : (
          <div className="max-h-[min(420px,calc(100dvh-120px))] divide-y divide-[var(--border-hairline)] overflow-y-auto pr-0.5">
            {summary.hosts.length > 0 && (
              <SummarySection title="主机" count={summary.hosts.length}>
                {summary.hosts.map((host) => (
                  <button
                    key={host.id}
                    type="button"
                    onClick={() => {
                      setOpen(false)
                      onOpenHost(host.id)
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <HostNodeIcon
                      size={14}
                      className={`shrink-0 transition-colors ${
                        host.isActive
                          ? 'summary-host-active-icon'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    />
                    {host.isActive && <span className="sr-only">活跃中</span>}
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--ink-primary)]">
                      {host.alias}
                      <span className="ml-1.5 font-mono text-[11.5px] font-normal text-[var(--ink-secondary)]">
                        {host.address}
                      </span>
                    </span>
                    {host.commandCount > 0 ? (
                      <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                        {host.commandCount} 次
                      </span>
                    ) : (
                      <ChevronRightIcon
                        size={12}
                        className="shrink-0 text-[var(--ink-secondary)]"
                      />
                    )}
                  </button>
                ))}
              </SummarySection>
            )}

            {summary.pages.length > 0 && (
              <SummarySection title="网页" count={summary.pages.length}>
                {summary.pages.map((page) => (
                  <button
                    key={page.url}
                    type="button"
                    title={page.url}
                    onClick={() => {
                      setOpen(false)
                      onOpenUrl(page.url)
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <GlobeIcon
                      size={14}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span
                      className="min-w-0 flex-1 truncate text-[13px] text-[var(--ink-primary)]"
                    >
                      {page.title}
                    </span>
                    <span
                      className="max-w-[118px] shrink-0 truncate font-mono text-[11px] text-[var(--ink-secondary)]"
                    >
                      {page.host}
                    </span>
                  </button>
                ))}
              </SummarySection>
            )}

            {summary.localDirs.length > 0 && (
              <SummarySection title="本地目录" count={summary.localDirs.length}>
                {summary.localDirs.map((dir) => (
                  <div
                    key={dir}
                    title={dir}
                    className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5"
                  >
                    <FolderIcon
                      size={14}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--ink-primary)]">
                      {dir}
                    </span>
                  </div>
                ))}
              </SummarySection>
            )}

            {summary.localFiles.length > 0 && (
              <SummarySection title="本地文件" count={summary.localFiles.length}>
                {summary.localFiles.map((file) => (
                  <div
                    key={file}
                    title={file}
                    className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5"
                  >
                    <FileTextIcon
                      size={14}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--ink-primary)]">
                      {file}
                    </span>
                  </div>
                ))}
              </SummarySection>
            )}

            {summary.subAgents.length > 0 && (
              <SummarySection title="子代理" count={summary.subAgents.length}>
                {summary.subAgents
                  .slice(0, visibleSubAgentCount)
                  .map((run, index) => (
                    <button
                      key={run.id}
                      type="button"
                      title={run.title}
                      onClick={() => {
                        setOpen(false)
                        onOpenSubAgents(run.id)
                      }}
                      className="flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <SubAgentGlyph variant={index} size={14} />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--ink-primary)]">
                        {run.title}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-[var(--ink-secondary)]">
                        {SUB_AGENT_STATUS_LABELS[run.status]}
                      </span>
                    </button>
                  ))}
                {summary.subAgents.length > visibleSubAgentCount && (
                  <button
                    type="button"
                    onClick={() => setVisibleSubAgentCount(summary.subAgents.length)}
                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <span className="inline-flex h-4 w-4 items-center justify-center" aria-hidden="true">
                      <ChevronDownIcon size={11} />
                    </span>
                    <span>显示另外{summary.subAgents.length - visibleSubAgentCount}条</span>
                  </button>
                )}
              </SummarySection>
            )}

            {hasActivity && (
              <SummarySection title="动态" count={dynamicRowCount}>
                {summary.recentCommands.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    title={entry.summary || entry.command}
                    onClick={() => {
                      setOpen(false)
                      onOpenAuditEntry(entry.id)
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <CommandTraceIcon
                      size={13}
                      className="shrink-0 text-[var(--ink-secondary)]"
                      style={{ color: getAuditStatusColor(entry) }}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--ink-primary)]">
                      {entry.summary || entry.command}
                    </span>
                    <span className="max-w-[72px] shrink-0 truncate text-[11px] text-[var(--ink-secondary)]">
                      {entry.hostAlias}
                    </span>
                  </button>
                ))}

                {summary.commandCount > MAX_SUMMARY_COMMANDS && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false)
                      onOpenAudit()
                    }}
                    className="ml-5 flex w-[calc(100%-1.25rem)] items-center justify-between rounded-lg py-1.5 pl-2 pr-2 text-left text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <span>显示另外{summary.commandCount - summary.recentCommands.length}条</span>
                    <ChevronRightIcon size={11} className="shrink-0" />
                  </button>
                )}

              </SummarySection>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
