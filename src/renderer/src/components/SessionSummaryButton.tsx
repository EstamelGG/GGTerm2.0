import { translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import { IconButton } from './Button'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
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
import { formatBrowserTabTitle, isPlaceholderBrowserTitle } from '@shared/browser-url'
import { useDismissable } from '../hooks/useDismissable'
import { collectActiveSummaryHostIds } from '../utils/summary-active-hosts'
import { formatHostAlias } from '../utils/host-alias'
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
import { Collapse } from './Collapse'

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

const MAX_VISIBLE_SUMMARY_ITEMS = 5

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
  collapsed,
  onToggleCollapsed,
  children
}: {
  title: string
  count: number
  collapsed: boolean
  onToggleCollapsed: () => void
  children: ReactNode
}) {
  return (
    <section className="py-3 first:pt-0 last:pb-0">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={onToggleCollapsed}
        title={collapsed ? translate("展开{0}", { 0: title }) : translate("收起{0}", { 0: title })}
        className="mb-0.5 flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-0.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="inline-flex min-w-0 items-center gap-1">
          <ChevronDownIcon
            size={11}
            className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ${
              collapsed ? '-rotate-90' : 'rotate-0'
            }`}
          />
          <span className="truncate ui-section-title text-[var(--ink-secondary)]">
            {title}
          </span>
        </span>
        <span className="shrink-0 font-mono ui-count tabular-nums text-[var(--ink-secondary)]">
          {count}
        </span>
      </button>
      <Collapse open={!collapsed} lightweight unmountWhenClosed durationMs={180}>
        <div className="space-y-0.5">{children}</div>
      </Collapse>
    </section>
  )
}

function SummaryOverflowButton({
  remaining,
  expanded,
  onToggle
}: {
  remaining: number
  expanded: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left ui-action-label text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
    >
      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
        <ChevronDownIcon
          size={11}
          className={`transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
        />
      </span>
      <span
        key={expanded ? 'collapse' : `expand-${remaining}`}
        className="lightweight-text-enter"
      >
        {expanded ? translate("收起") : translate("显示其他{0}个", { 0: remaining })}
      </span>
    </button>
  )
}

function SummaryItemList<T>({
  items,
  getKey,
  renderItem,
  expanded,
  onToggle
}: {
  items: readonly T[]
  getKey: (item: T) => string
  renderItem: (item: T, index: number) => ReactNode
  expanded: boolean
  onToggle: () => void
}) {
  const primaryItems = items.slice(0, MAX_VISIBLE_SUMMARY_ITEMS)
  const extraItems = items.slice(MAX_VISIBLE_SUMMARY_ITEMS)

  return (
    <>
      {primaryItems.map((item, index) => (
        <Fragment key={getKey(item)}>{renderItem(item, index)}</Fragment>
      ))}
      {extraItems.length > 0 && (
        <>
          <Collapse open={expanded} lightweight unmountWhenClosed durationMs={200}>
            <div className="space-y-0.5">
              {extraItems.map((item, index) => (
                <Fragment key={getKey(item)}>
                  {renderItem(item, MAX_VISIBLE_SUMMARY_ITEMS + index)}
                </Fragment>
              ))}
            </div>
          </Collapse>
          <SummaryOverflowButton
            remaining={extraItems.length}
            expanded={expanded}
            onToggle={onToggle}
          />
        </>
      )}
    </>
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
  onOpenAuditEntry,
  onOpenSubAgents
}: SessionSummaryButtonProps) {
  const { language } = useI18n()
  const [open, setOpen] = useState(false)
  const [expandedSummarySections, setExpandedSummarySections] = useState<Set<string>>(
    () => new Set()
  )
  const [collapsedSummarySections, setCollapsedSummarySections] = useState<Set<string>>(
    () => new Set()
  )
  const rootRef = useRef<HTMLDivElement>(null)
  const panelId = useId()

  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) panelRef.current?.focus({ preventScroll: true })
  }, [open])

  useDismissable({
    open,
    restoreFocus: true,
    onDismiss: () => setOpen(false),
    ignoreRefs: [rootRef]
  })

  useEffect(() => {
    if (!open) {
      setExpandedSummarySections((prev) => (prev.size === 0 ? prev : new Set()))
      setCollapsedSummarySections((prev) => (prev.size === 0 ? prev : new Set()))
    }
  }, [open])

  const toggleSummarySection = (sectionKey: string) => {
    setExpandedSummarySections((prev) => {
      const next = new Set(prev)
      if (next.has(sectionKey)) next.delete(sectionKey)
      else next.add(sectionKey)
      return next
    })
  }

  const toggleSummarySectionCollapsed = (sectionKey: string) => {
    setCollapsedSummarySections((prev) => {
      const next = new Set(prev)
      if (next.has(sectionKey)) next.delete(sectionKey)
      else next.add(sectionKey)
      return next
    })
  }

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
          !isPlaceholderBrowserTitle(title) &&
          (isPlaceholderBrowserTitle(existing.title) || existing.title === fallbackTitle)
        ) {
          existing.title = title
        }
        return
      }
      pages.set(url, {
        url,
        title: title && !isPlaceholderBrowserTitle(title) ? title : fallbackTitle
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
            const title = part.resultSummary?.startsWith((translate("已打开") + " "))
              ? part.resultSummary.slice((translate("已打开") + " ").length)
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
      commands: auditLogs
    }
  }, [
    messages,
    hosts,
    sessionTabs,
    selectedHostIds,
    selectedLocalDirs,
    selectedLocalFiles,
    subAgents,
    auditLogs,
    language
  ])

  const hasActivity = summary.commandCount > 0
  const itemCount =
    summary.hosts.length +
    summary.pages.length +
    summary.localDirs.length +
    summary.localFiles.length +
    summary.subAgents.length +
    summary.commandCount

  return (
    <div ref={rootRef} className="flex">
      <IconButton
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        aria-label={translate("会话摘要")}
        aria-expanded={open}
        aria-controls={panelId}
        title={translate("会话摘要")}
        className={open ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]' : undefined}
      >
        <ListStatusIcon size={15} />
      </IconButton>

      <div
        id={panelId}
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-label={translate("会话摘要")}
        aria-hidden={!open}
        inert={!open}
        style={open ? { transitionProperty: 'clip-path, opacity' } : undefined}
        className="session-summary-panel absolute right-2 top-[calc(100%+8px)] z-50 w-[min(344px,calc(100%-16px))] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-[var(--shadow-popover)]"
      >
        {itemCount === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-7 text-center">
            <ListStatusIcon size={18} className="text-[var(--ink-secondary)]" />
            <div className="ui-help-text text-[var(--ink-secondary)]">{translate("会话中暂无需要关注的信息")}</div>
          </div>
        ) : (
          <div className="max-h-[min(420px,calc(100dvh-120px))] divide-y divide-[var(--border-hairline)] overflow-y-auto pr-0.5">
            {summary.hosts.length > 0 && (
              <SummarySection
                title={translate("主机")}
                count={summary.hosts.length}
                collapsed={collapsedSummarySections.has('hosts')}
                onToggleCollapsed={() => toggleSummarySectionCollapsed('hosts')}
              >
                <SummaryItemList
                  items={summary.hosts}
                  getKey={(host) => host.id}
                  expanded={expandedSummarySections.has('hosts')}
                  onToggle={() => toggleSummarySection('hosts')}
                  renderItem={(host) => (
                    <button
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
                      {host.isActive && <span className="sr-only">{translate("活跃中")}</span>}
                      <span className="min-w-0 flex-1 truncate ui-item-title text-[var(--ink-primary)]">
                        {host.alias}
                        <span className="ml-1.5 font-mono ui-metadata font-normal text-[var(--ink-secondary)]">
                          {host.address}
                        </span>
                      </span>
                      {host.commandCount > 0 ? (
                        <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono ui-count tabular-nums text-[var(--ink-secondary)]">
                          {host.commandCount}{(" " + translate("次"))}</span>
                      ) : (
                        <ChevronRightIcon
                          size={12}
                          className="shrink-0 text-[var(--ink-secondary)]"
                        />
                      )}
                    </button>
                  )}
                />
              </SummarySection>
            )}

            {summary.pages.length > 0 && (
              <SummarySection
                title={translate("网页")}
                count={summary.pages.length}
                collapsed={collapsedSummarySections.has('pages')}
                onToggleCollapsed={() => toggleSummarySectionCollapsed('pages')}
              >
                <SummaryItemList
                  items={summary.pages}
                  getKey={(page) => page.url}
                  expanded={expandedSummarySections.has('pages')}
                  onToggle={() => toggleSummarySection('pages')}
                  renderItem={(page) => (
                    <button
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
                      <span className="min-w-0 flex-1 truncate ui-item-title text-[var(--ink-primary)]">
                        {page.title}
                      </span>
                      <span className="max-w-[118px] shrink-0 truncate font-mono ui-metadata text-[var(--ink-secondary)]">
                        {page.host}
                      </span>
                    </button>
                  )}
                />
              </SummarySection>
            )}

            {summary.localDirs.length > 0 && (
              <SummarySection
                title={translate("本地目录")}
                count={summary.localDirs.length}
                collapsed={collapsedSummarySections.has('local-dirs')}
                onToggleCollapsed={() => toggleSummarySectionCollapsed('local-dirs')}
              >
                <SummaryItemList
                  items={summary.localDirs}
                  getKey={(dir) => dir}
                  expanded={expandedSummarySections.has('local-dirs')}
                  onToggle={() => toggleSummarySection('local-dirs')}
                  renderItem={(dir) => (
                    <div
                      title={dir}
                      className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5"
                    >
                      <FolderIcon
                        size={14}
                        className="shrink-0 text-[var(--ink-secondary)]"
                      />
                      <span className="min-w-0 flex-1 truncate font-mono ui-inline-code text-[var(--ink-primary)]">
                        {dir}
                      </span>
                    </div>
                  )}
                />
              </SummarySection>
            )}

            {summary.localFiles.length > 0 && (
              <SummarySection
                title={translate("本地文件")}
                count={summary.localFiles.length}
                collapsed={collapsedSummarySections.has('local-files')}
                onToggleCollapsed={() => toggleSummarySectionCollapsed('local-files')}
              >
                <SummaryItemList
                  items={summary.localFiles}
                  getKey={(file) => file}
                  expanded={expandedSummarySections.has('local-files')}
                  onToggle={() => toggleSummarySection('local-files')}
                  renderItem={(file) => (
                    <div
                      title={file}
                      className="flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5"
                    >
                      <FileTextIcon
                        size={14}
                        className="shrink-0 text-[var(--ink-secondary)]"
                      />
                      <span className="min-w-0 flex-1 truncate font-mono ui-inline-code text-[var(--ink-primary)]">
                        {file}
                      </span>
                    </div>
                  )}
                />
              </SummarySection>
            )}

            {summary.subAgents.length > 0 && (
              <SummarySection
                title={translate("子代理")}
                count={summary.subAgents.length}
                collapsed={collapsedSummarySections.has('sub-agents')}
                onToggleCollapsed={() => toggleSummarySectionCollapsed('sub-agents')}
              >
                <SummaryItemList
                  items={summary.subAgents}
                  getKey={(run) => run.id}
                  expanded={expandedSummarySections.has('sub-agents')}
                  onToggle={() => toggleSummarySection('sub-agents')}
                  renderItem={(run, index) => (
                    <button
                      type="button"
                      title={run.title}
                      onClick={() => {
                        setOpen(false)
                        onOpenSubAgents(run.id)
                      }}
                      className="flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <SubAgentGlyph variant={index} size={14} />
                      <span className="min-w-0 flex-1 truncate ui-item-title text-[var(--ink-primary)]">
                        {run.title}
                      </span>
                      <span className="shrink-0 ui-status-label text-[var(--ink-secondary)]">
                        {translate(SUB_AGENT_STATUS_LABELS[run.status])}
                      </span>
                    </button>
                  )}
                />
              </SummarySection>
            )}

            {hasActivity && (
              <SummarySection
                title={translate("动态")}
                count={summary.commandCount}
                collapsed={collapsedSummarySections.has('commands')}
                onToggleCollapsed={() => toggleSummarySectionCollapsed('commands')}
              >
                <SummaryItemList
                  items={summary.commands}
                  getKey={(entry) => entry.id}
                  expanded={expandedSummarySections.has('commands')}
                  onToggle={() => toggleSummarySection('commands')}
                  renderItem={(entry) => (
                    <button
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
                      <span className="min-w-0 flex-1 truncate ui-item-title text-[var(--ink-primary)]">
                        {entry.summary || entry.command}
                      </span>
                      <span className="max-w-[72px] shrink-0 truncate ui-metadata text-[var(--ink-secondary)]">
                        {formatHostAlias(entry.hostAlias)}
                      </span>
                    </button>
                  )}
                />
              </SummarySection>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
