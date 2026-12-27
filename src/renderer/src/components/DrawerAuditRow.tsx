import { useEffect, useState } from 'react'
import { translate } from '@shared/i18n'
import type { AuditLogEntry } from '@shared/types'
import { formatCommandDuration } from '../utils/format-duration'
import { formatHostAlias } from '../utils/host-alias'
import { AuditStatusIcon, getAuditStatusMeta } from './AuditStatusMarker'
import { Button, IconButton } from './Button'
import { Collapse } from './Collapse'
import { ActivityRingIcon, CheckIcon, ChevronRightIcon, CopyIcon, TerminalPromptIcon } from './Icons'

export interface AuditOutputState {
  key: string
  status: 'loading' | 'ready' | 'error'
  content?: string
  error?: string
}

export function getAuditOutputKey(entry: AuditLogEntry): string {
  return `${entry.status}:${entry.sessionId ?? ''}:${entry.durationMs ?? ''}:${entry.outputSize ?? ''}`
}

interface DrawerAuditRowProps {
  entry: AuditLogEntry
  expanded: boolean
  outputState?: AuditOutputState
  onExpand: (expanded: boolean) => void
  onViewTerminal: (sessionId: string) => void
}

export function DrawerAuditRow({ entry, expanded, outputState, onExpand, onViewTerminal }: DrawerAuditRowProps) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'error' | null>(null)
  useEffect(() => {
    if (!copyStatus) return
    const timer = window.setTimeout(() => setCopyStatus(null), 1500)
    return () => window.clearTimeout(timer)
  }, [copyStatus])

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(entry.command)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('error')
    }
  }

  const isPending = entry.status === 'pending'
  const isRunning = entry.status === 'running'
  const isExpanded = isPending || expanded
  const outputKey = getAuditOutputKey(entry)
  const hasCurrentOutput = outputState?.key === outputKey
  const fullOutput =
    hasCurrentOutput && outputState?.status === 'ready'
      ? outputState.content ?? ''
      : undefined
  const isLoadingOutput =
    !isPending &&
    !isRunning &&
    (!hasCurrentOutput || outputState?.status === 'loading')
  const outputError =
    !isPending &&
    !isRunning &&
    hasCurrentOutput &&
    outputState?.status === 'error'
      ? outputState.error ?? translate("无法读取完整输出")
      : null
  const displayOutput =
    fullOutput !== undefined ? fullOutput || entry.outputPreview : entry.outputPreview
  const backgroundSessionId = entry.sessionId
  const isBackgroundSession = backgroundSessionId !== undefined
  const statusMeta = getAuditStatusMeta(entry)

  return (
    <div
      data-audit-entry-id={entry.id}
      className="px-3.5 py-2.5"
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={() => onExpand(!isExpanded)}
        className="flex w-full items-start justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-1 items-start gap-1.5">
          <ChevronRightIcon
            size={12}
            className={`mt-1 shrink-0 text-[var(--ink-secondary)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isExpanded ? 'rotate-90' : ''
            }`}
          />
          <div className="min-w-0 flex-1">
            <div title={entry.summary} className="truncate ui-item-title text-[var(--ink-primary)]">
              {entry.summary}
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-2 ui-metadata text-[var(--ink-secondary)]">
              <span className="shrink-0 whitespace-nowrap tabular-nums">
                {entry.timestamp}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono"
                title={formatHostAlias(entry.hostAlias)}
              >
                {formatHostAlias(entry.hostAlias)}
              </span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span
            className="inline-flex items-center gap-1 whitespace-nowrap ui-status-label"
            style={{ color: statusMeta.color }}
            title={statusMeta.label}
          >
            <AuditStatusIcon entry={entry} size={15} />
            <span>{statusMeta.label}</span>
          </span>
          {entry.durationMs !== undefined && entry.durationMs > 0 && (
            <span className="whitespace-nowrap ui-metadata tabular-nums text-[var(--ink-secondary)]">
              {isBackgroundSession ? (translate("等待") + " ") : ''}
              {formatCommandDuration(entry.durationMs)}
            </span>
          )}
        </div>
      </button>

      <Collapse open={isExpanded}>
        <div className="ml-4 mt-2 space-y-2 rounded-lg bg-[var(--bg-subtle)] p-2.5 ui-body">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <code className="ui-code min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[var(--ink-primary)]">
              $ {entry.command}
            </code>
            <IconButton
              onClick={copyCommand}
              aria-label={translate("复制命令")}
            >
              {copyStatus === 'copied' ? (
                <CheckIcon size={11} />
              ) : (
                <CopyIcon size={11} />
              )}
            </IconButton>
          </div>
          {copyStatus === 'error' && (
            <div role="alert" className="ui-feedback text-[var(--status-err-ink)]">{translate("复制失败")}</div>
          )}
          {isLoadingOutput && (
            <div className="inline-flex items-center gap-1 ui-status-label text-[var(--ink-secondary)]">
              <ActivityRingIcon size={9} />
              <span>{translate("正在加载完整输出...")}</span>
            </div>
          )}
          {outputError && (
            <div className="ui-feedback [overflow-wrap:anywhere] text-[var(--status-err-ink)]">{translate("完整输出读取失败：")}{outputError}
            </div>
          )}
          {displayOutput && (
            <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg-canvas)] px-2 py-1.5 font-mono ui-code text-[var(--ink-secondary)]">
              {displayOutput}
            </pre>
          )}
          {isPending && (
            <div className="pt-1 ui-feedback text-[var(--status-warn-text)]">{translate("请在输入框上方的审批卡中处理")}</div>
          )}
          {isRunning && (
            <div className="inline-flex items-center gap-1 pt-1 ui-status-label text-[var(--ink-secondary)]">
              <ActivityRingIcon size={9} />
              <span>{translate("命令正在执行中...")}</span>
            </div>
          )}
          {backgroundSessionId && (
            <Button
              compact
              variant="ghost"
              onClick={() => onViewTerminal(backgroundSessionId)}
            >
              <TerminalPromptIcon size={11} />
              <span>{translate("在终端查看")}</span>
            </Button>
          )}
        </div>
      </Collapse>
    </div>
  )
}
