import { getLanguage, translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import {
  buildFolderPath,
  getDefaultHostAccount,
  getDefaultHostAddress
} from '@shared/host-utils'
import type { AuditLogEntry, HostFolder, HostRecord, ProjectRecord, ThreadRecord } from '@shared/types'
import { getBridge } from '../state/bridge'
import {
  ActivityRingIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  FolderIcon,
  HostNodeIcon,
  TerminalPromptIcon,
  ThreadChatIcon
} from './Icons'
import { RejectionForm } from './RejectionForm'
import { Collapse } from './Collapse'
import { AuditStatusIcon, getAuditStatusMeta } from './AuditStatusMarker'
import { getAuditGroupOptions, groupAuditLogs, type AuditGroupMode } from '../utils/audit-groups'
import { formatCommandDuration } from '../utils/format-duration'
import { formatHostAlias } from '../utils/host-alias'
import { Button, IconButton } from './Button'
import { SettingChoices } from './SettingsControls'

const AUDIT_RENDER_STEP = 20
const AUDIT_FETCH_PAGE_SIZE = 50

function auditEntryMatchesQuery(entry: AuditLogEntry, query: string): boolean {
  if (!query) return true
  return (
    entry.hostAlias.toLowerCase().includes(query) ||
    entry.command.toLowerCase().includes(query) ||
    entry.summary.toLowerCase().includes(query) ||
    Boolean(entry.outputPreview?.toLowerCase().includes(query))
  )
}

interface AuditOutputLoadState {
  key: string
  status: 'loading' | 'ready' | 'error'
  content?: string
  error?: string
}

function CopyTextButton({
  text,
  label,
  className = ''
}: {
  text: string
  label: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = () => {
    if (!navigator.clipboard) return
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true)
        if (timerRef.current !== null) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => {
          setCopied(false)
          timerRef.current = null
        }, 1500)
      })
      .catch(() => {})
  }

  return (
    <IconButton
      onClick={handleCopy}
      aria-label={copied ? translate("已复制") : label}
      title={copied ? translate("已复制") : label}
      className={className}
    >
      {copied ? (
        <CheckIcon size={12} className="text-[var(--status-ok-dot)]" />
      ) : (
        <CopyIcon size={11} />
      )}
    </IconButton>
  )
}

function AuditLogOutputView({ entry }: { entry: AuditLogEntry }) {
  const [expanded, setExpanded] = useState(false)
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [outputState, setOutputState] = useState<AuditOutputLoadState | null>(null)
  const loadPromiseRef = useRef<{ key: string; promise: Promise<string> } | null>(null)
  const copyFeedbackTimerRef = useRef<number | null>(null)
  const outputKey = `${entry.id}:${entry.status}:${entry.outputSize ?? ''}:${entry.outputPreview ?? ''}`
  const currentState = outputState?.key === outputKey ? outputState : null

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    setExpanded(false)
    setOutputState(null)
    setCopying(false)
    setCopied(false)
    setCopyFailed(false)
    loadPromiseRef.current = null
  }, [outputKey])

  const loadOutput = (): Promise<string> => {
    if (currentState?.status === 'ready') return Promise.resolve(currentState.content ?? '')
    if (loadPromiseRef.current?.key === outputKey) return loadPromiseRef.current.promise
    setOutputState({ key: outputKey, status: 'loading' })
    const promise = getBridge()
      .getAuditLogOutput(entry.id)
      .then((result) => {
        if (!result.ok) throw new Error(result.error ?? translate("无法读取命令输出"))
        const content = result.output ?? ''
        setOutputState({ key: outputKey, status: 'ready', content })
        return content
      })
      .catch((error) => {
        setOutputState({
          key: outputKey,
          status: 'error',
          error: error instanceof Error ? error.message : translate("无法读取命令输出")
        })
        throw error
      })
      .finally(() => {
        if (loadPromiseRef.current?.promise === promise) loadPromiseRef.current = null
      })
    loadPromiseRef.current = { key: outputKey, promise }
    return promise
  }

  const toggleExpanded = () => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (currentState?.status === 'loading' || currentState?.status === 'ready') return
    void loadOutput().catch(() => {})
  }

  const copyOutput = async () => {
    if (copying) return
    setCopying(true)
    setCopyFailed(false)
    try {
      const content = await loadOutput()
      if (!navigator.clipboard) throw new Error(translate("剪贴板不可用"))
      await navigator.clipboard.writeText(content)
      setCopied(true)
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyFeedbackTimerRef.current = null
      }, 1500)
    } catch {
      setCopyFailed(true)
      setExpanded(true)
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setCopyFailed(false)
        copyFeedbackTimerRef.current = null
      }, 1800)
    } finally {
      setCopying(false)
    }
  }

  const displayedOutput = currentState?.status === 'ready' ? currentState.content ?? '' : ''

  return (
    <div className="mt-2">
      <div className="flex items-center justify-between gap-2">
        <Button
          compact
          variant="ghost"
          aria-expanded={expanded}
          onClick={toggleExpanded}
          className="-ml-2 min-w-0"
        >
          <TerminalPromptIcon size={11} className="shrink-0" />
          <span>{translate("输出")}</span>
          {entry.outputSize !== undefined && entry.outputSize > 0 && (
            <span className="ui-count truncate opacity-65">
              · {entry.outputSize.toLocaleString(getLanguage())}{(" " + translate("字符"))}</span>
          )}
          <ChevronRightIcon
            size={10}
            className={`shrink-0 transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
          />
        </Button>
        <IconButton
          onClick={() => void copyOutput()}
          disabled={copying}
          aria-label={
            copied
              ? translate("已复制命令输出")
              : copyFailed
                ? translate("复制命令输出失败")
                : translate("复制命令输出")
          }
          title={
            copied
              ? translate("已复制命令输出")
              : copyFailed
                ? translate("复制命令输出失败")
                : translate("复制命令输出")
          }
          className="opacity-60 hover:opacity-100"
        >
          {copying ? (
            <ActivityRingIcon size={10} />
          ) : copied ? (
            <CheckIcon size={12} className="text-[var(--status-ok-dot)]" />
          ) : copyFailed ? (
            <CloseIcon size={10} className="text-[var(--status-err-ink)]" />
          ) : (
            <CopyIcon size={11} />
          )}
        </IconButton>
      </div>
      {expanded && (
        <div className="mt-2 overflow-hidden rounded-xl bg-[var(--bg-subtle)] ring-1 ring-[var(--border-hairline)]">
          {!currentState || currentState.status === 'loading' ? (
            <div className="inline-flex items-center gap-2 px-3.5 py-3 ui-status-label text-[var(--ink-secondary)]">
              <ActivityRingIcon size={9} />
              <span>{translate("正在加载命令输出…")}</span>
            </div>
          ) : currentState.status === 'error' ? (
            <div className="px-3.5 py-3 ui-feedback text-[var(--status-err-ink)]">{translate("读取输出失败：")}{currentState.error}
            </div>
          ) : displayedOutput.trim().length > 0 ? (
            <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono ui-code text-[var(--ink-primary)]">
              {displayedOutput}
            </pre>
          ) : (
            <div className="px-3.5 py-3 ui-help-text text-[var(--ink-secondary)]">{translate("无输出")}</div>
          )}
        </div>
      )}
    </div>
  )
}

function AuditLogEntryRow({
  entry,
  hostIdentity,
  contextLabel = null,
  onDecideAuditApproval
}: {
  entry: AuditLogEntry
  hostIdentity: string
  contextLabel?: string | null
  onDecideAuditApproval: (entry: AuditLogEntry, decision: 'approve' | 'reject', reason?: string) => Promise<void>
}) {
  const [rejecting, setRejecting] = useState(false)
  const [deciding, setDeciding] = useState(false)
  const decide = async (decision: 'approve' | 'reject', reason?: string) => {
    if (deciding) return
    setDeciding(true)
    try {
      await onDecideAuditApproval(entry, decision, reason)
    } finally {
      setDeciding(false)
    }
  }
  const statusMeta = getAuditStatusMeta(entry)

  return (
    <div className="group/audit px-4 py-3 transition-colors hover:bg-[var(--bg-hover)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate ui-item-title text-[var(--ink-primary)]">
            {entry.summary}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 ui-metadata text-[var(--ink-secondary)]">
            <span className="shrink-0 tabular-nums">{entry.timestamp}</span>
            {contextLabel && (
              <>
                <span className="opacity-40">·</span>
                <span
                  title={contextLabel}
                  className="inline-flex min-w-0 items-center gap-1"
                >
                  <FolderIcon size={9} className="shrink-0 opacity-70" />
                  <span className="truncate">{contextLabel}</span>
                </span>
              </>
            )}
            <span className="opacity-40">·</span>
            <span className="truncate font-mono" title={hostIdentity}>
              {hostIdentity}
            </span>
            {entry.durationMs !== undefined && entry.durationMs > 0 && (
              <>
                <span className="opacity-40">·</span>
                <span className="shrink-0 tabular-nums">{formatCommandDuration(entry.durationMs)}</span>
              </>
            )}
          </div>
        </div>
        <span
          role="img"
          aria-label={statusMeta.label}
          title={statusMeta.label}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-transform duration-200 group-hover/audit:scale-110"
        >
          <AuditStatusIcon entry={entry} size={18} />
        </span>
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
        <span aria-hidden="true" className="shrink-0 font-mono ui-code text-[var(--ink-secondary)] opacity-50">
          $
        </span>
        <code
          title={entry.command}
          className="no-scrollbar min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono ui-code text-[var(--ink-secondary)] transition-colors group-hover/audit:text-[var(--ink-primary)]"
        >
          {entry.command}
        </code>
        <CopyTextButton
          text={entry.command}
          label={translate("复制命令")}
          className="-my-0.5 opacity-55 transition-[color,background-color,opacity] group-hover/audit:opacity-100 focus-visible:opacity-100"
        />
      </div>
      {entry.status !== 'pending' && entry.status !== 'running' && (
        <AuditLogOutputView entry={entry} />
      )}
      <Collapse open={entry.status === 'pending'} collapseDown durationMs={240} unmountWhenClosed>
        <RejectionForm
          open={rejecting}
          disabled={deciding}
          onCancel={() => setRejecting(false)}
          onConfirm={reason => void decide('reject', reason)}
        />
        {!rejecting && (
          <div className="mt-2.5 flex items-center gap-1.5">
            <Button
              compact
              variant="primary"
              disabled={deciding}
              onClick={() => void decide('approve')}
            >
              {translate("批准")}
            </Button>
            <Button
              compact
              variant="outline"
              disabled={deciding}
              onClick={() => setRejecting(true)}
            >
              {translate("拒绝")}
            </Button>
          </div>
        )}
      </Collapse>
    </div>
  )
}

export interface AuditViewProps {
  active: boolean
  hosts: HostRecord[]
  foldersById: ReadonlyMap<string, HostFolder>
  projects: ProjectRecord[]
  threads: ThreadRecord[]
  auditLogs: AuditLogEntry[]
  onDecideAuditApproval: (entry: AuditLogEntry, decision: 'approve' | 'reject', reason?: string) => Promise<void>
}

export function AuditView({
  active,
  hosts,
  foldersById,
  projects,
  threads,
  auditLogs,
  onDecideAuditApproval
}: AuditViewProps) {
  const { language } = useI18n()
  const [auditQuery, setAuditQuery] = useState('')
  const [auditGroupMode, setAuditGroupMode] = useState<AuditGroupMode>('none')
  const [expandedAuditGroupKeys, setExpandedAuditGroupKeys] = useState<Record<string, boolean>>({})
  const [auditVisibleCounts, setAuditVisibleCounts] = useState<Record<string, number>>({})
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([])
  const [auditTotal, setAuditTotal] = useState(0)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditLoadingMore, setAuditLoadingMore] = useState(false)
  const [auditHasMore, setAuditHasMore] = useState(false)
  const [auditLoadError, setAuditLoadError] = useState<string | null>(null)
  const [auditReloadNonce, setAuditReloadNonce] = useState(0)
  const normalizedAuditQuery = auditQuery.trim().toLowerCase()
  const auditScrollRef = useRef<HTMLDivElement>(null)
  const auditRequestSeqRef = useRef(0)
  const auditLoadedOffsetRef = useRef(0)
  const seenAuditPropIdsRef = useRef<Set<string> | null>(null)

  useEffect(() => {
    setExpandedAuditGroupKeys({})
    setAuditVisibleCounts({})
  }, [auditGroupMode])

  useEffect(() => {
    setAuditVisibleCounts({})
  }, [normalizedAuditQuery])

  useEffect(() => {
    if (!active) return
    const seq = ++auditRequestSeqRef.current
    let cancelled = false
    const timer = window.setTimeout(
      () => {
        setAuditLoading(true)
        setAuditLoadingMore(false)
        setAuditLoadError(null)
        setAuditEntries([])
        setAuditTotal(0)
        setAuditHasMore(false)
        auditLoadedOffsetRef.current = 0
        void getBridge()
          .listAuditLogs({
            limit: AUDIT_FETCH_PAGE_SIZE,
            offset: 0,
            ...(normalizedAuditQuery ? { query: normalizedAuditQuery } : {})
          })
          .then((result) => {
            if (cancelled || seq !== auditRequestSeqRef.current) return
            if (!result.ok) throw new Error(result.error || translate("读取操作审计失败"))
            auditLoadedOffsetRef.current = result.entries.length
            setAuditEntries(result.entries)
            setAuditTotal(result.total)
            setAuditHasMore(result.entries.length < result.total)
          })
          .catch((error) => {
            if (cancelled || seq !== auditRequestSeqRef.current) return
            setAuditLoadError(error instanceof Error ? error.message : translate("读取操作审计失败"))
          })
          .finally(() => {
            if (!cancelled && seq === auditRequestSeqRef.current) setAuditLoading(false)
          })
      },
      normalizedAuditQuery ? 160 : 0
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [active, normalizedAuditQuery, auditReloadNonce])

  useEffect(() => {
    const propIds = new Set(auditLogs.map((entry) => entry.id))
    const previousPropIds = seenAuditPropIdsRef.current
    seenAuditPropIdsRef.current = propIds
    if (!previousPropIds || !active) return
    const newEntries = auditLogs.filter((entry) => !previousPropIds.has(entry.id))
    const propById = new Map(auditLogs.map((entry) => [entry.id, entry]))
    setAuditEntries((current) => {
      let changed = false
      let next = current.map((entry) => {
        const updated = propById.get(entry.id)
        if (updated && updated !== entry) {
          changed = true
          return updated
        }
        return entry
      })
      if (newEntries.length > 0) {
        const existingIds = new Set(next.map((entry) => entry.id))
        const additions = newEntries.filter(
          (entry) =>
            !existingIds.has(entry.id) &&
            auditEntryMatchesQuery(entry, normalizedAuditQuery)
        )
        if (additions.length > 0) {
          next = [...additions, ...next]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [auditLogs, active, normalizedAuditQuery])

  const loadMoreAuditLogs = useCallback(async () => {
    if (auditLoading || auditLoadingMore || !auditHasMore) return
    const seq = auditRequestSeqRef.current
    setAuditLoadingMore(true)
    try {
      const result = await getBridge().listAuditLogs({
        limit: AUDIT_FETCH_PAGE_SIZE,
        offset: auditLoadedOffsetRef.current,
        ...(normalizedAuditQuery ? { query: normalizedAuditQuery } : {})
      })
      if (seq !== auditRequestSeqRef.current) return
      if (!result.ok) throw new Error(result.error || translate("读取操作审计失败"))
      auditLoadedOffsetRef.current += result.entries.length
      setAuditEntries((current) => {
        const existingIds = new Set(current.map((entry) => entry.id))
        const additions = result.entries.filter((entry) => !existingIds.has(entry.id))
        return [...current, ...additions]
      })
      setAuditTotal(result.total)
      setAuditHasMore(auditLoadedOffsetRef.current < result.total)
    } catch (error) {
      if (seq === auditRequestSeqRef.current) {
        setAuditLoadError(error instanceof Error ? error.message : translate("读取操作审计失败"))
      }
    } finally {
      if (seq === auditRequestSeqRef.current) setAuditLoadingMore(false)
    }
  }, [auditHasMore, auditLoading, auditLoadingMore, normalizedAuditQuery])

  const handleAuditScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 240) {
      void loadMoreAuditLogs()
    }
  }

  const auditGroups = useMemo(
    () => groupAuditLogs(auditEntries, auditGroupMode, threads, projects),
    [auditEntries, auditGroupMode, threads, projects, language]
  )
  const auditHostsById = useMemo(
    () => new Map(hosts.map((host) => [host.id, host])),
    [hosts]
  )
  const auditThreadsById = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread])),
    [threads]
  )
  const auditProjectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects]
  )

  const formatHostAddress = (hostname: string, port?: number) =>
    port && port !== 22 ? `${hostname}:${port}` : hostname

  const resolveAuditHostIdentity = (entry: AuditLogEntry) => {
    const host = entry.hostId ? auditHostsById.get(entry.hostId) : undefined
    if (!host) return formatHostAlias(entry.hostAlias, translate("未知主机"))
    const address = getDefaultHostAddress(host)
    const account = getDefaultHostAccount(host)
    return `${account.username}@${formatHostAddress(address.hostname, address.port)}`
  }

  const renderAuditShowMore = (groupKey: string, shown: number, total: number) => {
    const remaining = total - shown
    if (remaining <= 0) return null
    return (
      <Button
        compact
        variant="subtle"
        aria-label={translate("显示更多，还剩 {0} 条", { 0: remaining })}
        onClick={() =>
          setAuditVisibleCounts((prev) => ({
            ...prev,
            [groupKey]: Math.min(total, (prev[groupKey] ?? AUDIT_RENDER_STEP) + AUDIT_RENDER_STEP)
          }))
        }
        className="w-full"
      >
        <span>{translate("显示更多")}</span>
        <span className="font-mono ui-count opacity-70">{(translate("剩余") + " ")}{remaining}
        </span>
      </Button>
    )
  }

  if (!active) return null

  return (
    <div
      ref={auditScrollRef}
      onScroll={handleAuditScroll}
      className="flex-1 overflow-y-auto px-5 py-5 [overflow-anchor:none] [scrollbar-gutter:stable]"
    >
      <div className="mx-auto max-w-[780px] space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <label htmlFor="full-audit-search" className="sr-only">{translate("搜索主机、摘要、命令行或输出")}</label>
          <input
            id="full-audit-search"
            type="search"
            value={auditQuery}
            onChange={(e) => setAuditQuery(e.target.value)}
            placeholder={translate("搜索主机、命令或输出")}
            className="h-8 min-w-[180px] flex-1 max-w-xs rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 ui-field-value text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
          />
          {auditLoading && (
            <span
              role="status"
              className="inline-flex shrink-0 items-center gap-1.5 ui-status-label text-[var(--ink-secondary)]"
            >
              <ActivityRingIcon size={9} />
              <span>{normalizedAuditQuery ? translate("正在搜索…") : translate("正在加载…")}</span>
            </span>
          )}
          {!auditLoading && auditTotal > 0 && (
            <span className="shrink-0 ui-count text-[var(--ink-secondary)]">{(translate("已加载") + " ")}{auditEntries.length}{(" " + translate("/ 共") + " ")}{auditTotal}{(" " + translate("条"))}</span>
          )}
          <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <span className="ui-field-label text-[var(--ink-secondary)]">{translate("分组")}</span>
            <SettingChoices
              label={translate("审计分组方式")}
              value={auditGroupMode}
              options={getAuditGroupOptions()}
              onChange={({ value }) => setAuditGroupMode(value)}
            />
          </div>
        </div>

        {auditLoadError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--status-err-dot)]/25 bg-[var(--status-err-bg)] px-3.5 py-2.5 ui-feedback text-[var(--status-err-ink)]">
            <span>{translate("读取审计记录失败：")}{auditLoadError}</span>
            <Button
              compact
              variant="danger"
              onClick={() => setAuditReloadNonce((value) => value + 1)}
            >
              {translate("重试")}
            </Button>
          </div>
        )}

        {auditLoading && auditEntries.length === 0 ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border-hairline)] px-4 py-10 ui-status-label text-[var(--ink-secondary)]">
            <ActivityRingIcon size={12} />
            <span>{normalizedAuditQuery ? translate("正在搜索审计记录…") : translate("正在加载操作审计…")}</span>
          </div>
        ) : auditGroups.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-hairline)] px-4 py-10 text-center ui-help-text text-[var(--ink-secondary)]">
            {auditLoadError
              ? translate("暂时无法读取操作审计记录")
              : normalizedAuditQuery
                ? translate("未找到匹配的审计记录")
                : translate("暂无操作审计记录")}
          </div>
        ) : auditGroupMode === 'none' ? (
          (() => {
            const group = auditGroups[0]!
            const shown = Math.min(
              group.entries.length,
              auditVisibleCounts[group.key] ?? AUDIT_RENDER_STEP
            )
            return (
              <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-xl border border-[var(--border-hairline)]">
                {group.entries.slice(0, shown).map((entry) => (
                  <AuditLogEntryRow
                    key={entry.id}
                    entry={entry}
                    hostIdentity={resolveAuditHostIdentity(entry)}
                    onDecideAuditApproval={onDecideAuditApproval}
                  />
                ))}
                {renderAuditShowMore(group.key, shown, group.entries.length)}
              </div>
            )
          })()
        ) : (
          <div className="space-y-3">
            {auditGroups.map((group) => {
              const GroupIcon =
                auditGroupMode === 'host'
                  ? HostNodeIcon
                  : auditGroupMode === 'project'
                    ? FolderIcon
                    : ThreadChatIcon
              const isExpanded = Boolean(expandedAuditGroupKeys[group.key])
              const shown = Math.min(
                group.entries.length,
                auditVisibleCounts[group.key] ?? AUDIT_RENDER_STEP
              )
              const groupHost =
                auditGroupMode === 'host' && group.entries[0]?.hostId
                  ? auditHostsById.get(group.entries[0].hostId)
                  : undefined
              const groupFolderPath = groupHost
                ? groupHost.folderId
                  ? buildFolderPath(foldersById, groupHost.folderId, '') || translate("未分组")
                  : translate("未分组")
                : null
              const groupAddress = groupHost ? getDefaultHostAddress(groupHost) : null
              const groupEndpoint = groupAddress
                ? formatHostAddress(groupAddress.hostname, groupAddress.port)
                : null
              return (
                <section
                  key={group.key}
                  className="overflow-hidden rounded-xl border border-[var(--border-hairline)]"
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedAuditGroupKeys((prev) => ({
                        ...prev,
                        [group.key]: !prev[group.key]
                      }))
                    }
                    className="flex w-full items-center justify-between gap-3 bg-[var(--bg-subtle)] px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span className="inline-flex min-w-0 flex-1 items-center gap-2">
                      <ChevronRightIcon
                        size={11}
                        className={`shrink-0 text-[var(--ink-secondary)] transition-transform duration-200 ${
                          isExpanded ? 'rotate-90' : ''
                        }`}
                      />
                      <GroupIcon
                        size={13}
                        className="shrink-0 text-[var(--ink-secondary)]"
                      />
                      <span className="truncate ui-item-title text-[var(--ink-primary)]">
                        {group.label}
                      </span>
                      {groupFolderPath && (
                        <span
                          title={translate("所属分组：{0}", { 0: groupFolderPath })}
                          className="inline-flex min-w-0 max-w-[190px] shrink-0 items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 ui-metadata text-[var(--ink-secondary)] ring-1 ring-[var(--border-hairline)]"
                        >
                          <FolderIcon size={9} className="shrink-0" />
                          <span className="truncate">{groupFolderPath}</span>
                        </span>
                      )}
                      {groupEndpoint && (
                        <span
                          title={groupEndpoint}
                          className="min-w-0 truncate font-mono ui-metadata text-[var(--ink-secondary)]"
                        >
                          {groupEndpoint}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 ui-count text-[var(--ink-secondary)]">
                      {group.entries.length}{(" " + translate("条"))}</span>
                  </button>
                  <Collapse open={isExpanded}>
                    <div className="divide-y divide-[var(--border-hairline)]">
                      {group.entries.slice(0, shown).map((entry) => {
                        const thread = entry.threadId
                          ? auditThreadsById.get(entry.threadId)
                          : undefined
                        const project = thread?.projectId
                          ? auditProjectsById.get(thread.projectId)
                          : undefined
                        const contextLabel =
                          auditGroupMode === 'host'
                            ? thread
                              ? `${project?.name ?? translate("临时对话")} / ${
                                  thread.title || translate("未命名会话")
                                }`
                              : translate("未关联会话")
                            : null
                        return (
                          <AuditLogEntryRow
                            key={entry.id}
                            entry={entry}
                            hostIdentity={resolveAuditHostIdentity(entry)}
                            contextLabel={contextLabel}
                            onDecideAuditApproval={onDecideAuditApproval}
                          />
                        )
                      })}
                      {renderAuditShowMore(group.key, shown, group.entries.length)}
                    </div>
                  </Collapse>
                </section>
              )
            })}
          </div>
        )}
        {auditHasMore && (
          <div className="flex justify-center pt-1">
            <Button
              compact
              variant="outline"
              onClick={() => void loadMoreAuditLogs()}
              loading={auditLoadingMore}
            >
              <span>
                {auditLoadingMore
                  ? translate("正在加载…")
                  : translate("加载更多（已加载 {0} / 共 {1} 条）", { 0: auditEntries.length, 1: auditTotal })}
              </span>
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
