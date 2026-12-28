import { translate } from '@shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { HostTraceLocation } from './HostTraceLocation'
import { CircleAlert } from 'lucide-react'
import type { SubAgentStep } from '@shared/types'
import {
  ActivityRingIcon,
  CheckIcon,
  CopyIcon,
  TerminalPromptIcon
} from './Icons'

interface SubAgentStepTraceProps {
  trace: NonNullable<SubAgentStep['trace']>
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
}

type TraceStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'cancelled'

const OUTPUT_MAX_HEIGHT = 'calc(7 * 1.7em + 20px)'
const COMMAND_MAX_HEIGHT = 'calc(6 * 1.7em + 20px)'

function resolveStatus(trace: NonNullable<SubAgentStep['trace']>): TraceStatus {
  if (trace.kind === 'execution') return trace.part.status
  switch (trace.part.status) {
    case 'pending':
    case 'approved':
      return 'running'
    case 'executed':
      return 'completed'
    case 'rejected':
      return 'rejected'
    case 'failed':
      return 'failed'
  }
}

function resolveExitCode(
  part: NonNullable<SubAgentStep['trace']>['part']
): number | undefined {
  if (typeof part.exitCode === 'number') return part.exitCode
  const match = part.resultSummary?.match(/(?:exit|退出码)\s*(\d+)/i)
  return match ? Number(match[1]) : undefined
}

export function SubAgentStepTrace({
  trace,
  onOpenAuditDrawer,
  onOpenExecSessionView
}: SubAgentStepTraceProps) {
  const [copiedField, setCopiedField] = useState<'command' | 'output' | null>(
    null
  )
  const copyResetTimerRef = useRef<number | null>(null)
  const { part } = trace
  const status = resolveStatus(trace)
  const exitCode = resolveExitCode(part)
  const waitingApproval =
    trace.kind === 'approval' && trace.part.status === 'pending'
  const output = part.resultSummary?.trim() ?? ''
  const liveOutput = (part.liveOutput ?? '').trimEnd()
  const displayOutput =
    status === 'running' ? liveOutput : liveOutput.trim() ? liveOutput : output
  const summary = part.summary?.trim()
  const approvalReason =
    trace.kind === 'approval' ? trace.part.reason.trim() : ''
  const backgroundRunning = status === 'completed' && part.background === true
  const hasNonZeroExit =
    status === 'completed' && typeof exitCode === 'number' && exitCode !== 0
  const showStatus =
    status !== 'completed' || backgroundRunning || hasNonZeroExit
  const statusFailed = status === 'failed' || status === 'rejected'
  const statusLabel = waitingApproval
    ? translate("等待审批")
    : status === 'running'
      ? translate("执行中")
      : status === 'rejected'
        ? translate("已拒绝")
        : status === 'cancelled'
          ? translate("已停止")
          : status === 'failed'
            ? typeof exitCode === 'number'
              ? translate("失败 · exit {0}", { 0: exitCode })
              : translate("失败")
            : backgroundRunning
              ? translate("后台运行中")
              : translate("已结束 · exit {0}", { 0: exitCode ?? translate("未知") })

  useEffect(
    () => () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current)
      }
    },
    []
  )

  const handleCopy = (field: 'command' | 'output', text: string) => {
    if (!text) return
    void navigator.clipboard?.writeText(text)
    setCopiedField(field)
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current)
    }
    copyResetTimerRef.current = window.setTimeout(() => {
      copyResetTimerRef.current = null
      setCopiedField(null)
    }, 1500)
  }

  return (
    <div className="mt-2.5 space-y-2.5">
      <HostTraceLocation hostAlias={part.hostAlias} hostLocation={part.hostLocation} />
      {showStatus && (
        <div
          className={`flex items-center gap-1.5 text-[11px] font-medium ${
            statusFailed
              ? 'text-[var(--status-err-ink)]'
              : 'text-[var(--ink-secondary)]'
          }`}
        >
          {status === 'running' || backgroundRunning ? (
            <ActivityRingIcon size={10} />
          ) : (
            <CircleAlert size={11} />
          )}
          {status === 'failed' ? (
            <button
              type="button"
              onClick={() => onOpenAuditDrawer(part.hostId)}
              title={translate("查看 Agent 命令记录")}
              className="rounded transition-colors hover:text-[var(--ink-primary)]"
            >
              {statusLabel}
            </button>
          ) : (
            <span>{statusLabel}</span>
          )}
        </div>
      )}

      {summary && (
        <div
          title={summary}
          className="break-words text-[12px] font-medium leading-[1.55] text-[var(--ink-primary)]"
        >
          {summary}
        </div>
      )}

      {approvalReason && (
        <p className="break-words text-[11px] leading-[1.65] text-[var(--ink-secondary)]">
          {approvalReason}
        </p>
      )}

      <section aria-label={translate("执行命令")} className="group">
        <div className="mb-1.5 flex h-5 items-center justify-between gap-2">
          <span className="text-[10.5px] font-medium text-[var(--ink-secondary)]">{translate("命令")}</span>
          <button
            type="button"
            onClick={() => handleCopy('command', part.command)}
            aria-label={copiedField === 'command' ? translate("已复制命令") : translate("复制命令")}
            title={copiedField === 'command' ? translate("已复制") : translate("复制命令")}
            className={`inline-flex h-5 w-5 items-center justify-center rounded-md transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
              copiedField === 'command'
                ? 'text-[var(--accent-link)] opacity-100'
                : 'text-[var(--ink-secondary)] opacity-0 group-hover:opacity-100'
            }`}
          >
            {copiedField === 'command' ? (
              <CheckIcon size={11} />
            ) : (
              <CopyIcon size={11} />
            )}
          </button>
        </div>
        <div
          title={part.command}
          className="subagent-step-command-scroll overflow-auto whitespace-pre rounded-[10px] bg-[var(--bg-elevated)] px-3 py-2.5 font-mono text-[11px] leading-[1.7] text-[var(--ink-primary)]"
          style={{ maxHeight: COMMAND_MAX_HEIGHT }}
        >
          <span className="select-none text-[var(--term-prompt)]">$ </span>
          {part.command}
        </div>
      </section>

      {(displayOutput || status === 'running' || status === 'failed') && (
        <section aria-label={translate("执行输出")} className="group">
          <div className="mb-1.5 flex h-5 items-center justify-between gap-2">
            <span className="text-[10.5px] font-medium text-[var(--ink-secondary)]">{translate("输出")}</span>
            {displayOutput && (
              <button
                type="button"
                onClick={() => handleCopy('output', displayOutput.trimEnd())}
                aria-label={copiedField === 'output' ? translate("已复制输出") : translate("复制输出")}
                title={copiedField === 'output' ? translate("已复制") : translate("复制输出")}
                className={`inline-flex h-5 w-5 items-center justify-center rounded-md transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
                  copiedField === 'output'
                    ? 'text-[var(--accent-link)] opacity-100'
                    : 'text-[var(--ink-secondary)] opacity-0 group-hover:opacity-100'
                }`}
              >
                {copiedField === 'output' ? (
                  <CheckIcon size={11} />
                ) : (
                  <CopyIcon size={11} />
                )}
              </button>
            )}
          </div>
          {displayOutput ? (
            <pre
              className="subagent-step-output-scroll overflow-auto whitespace-pre rounded-[10px] bg-[var(--bg-elevated)] px-3 py-2.5 font-mono text-[11px] leading-[1.7] text-[var(--ink-secondary)]"
              style={{ maxHeight: OUTPUT_MAX_HEIGHT }}
            >
              {displayOutput}
            </pre>
          ) : (
            <div className="rounded-[10px] bg-[var(--bg-elevated)] px-3 py-3 text-[11px] text-[var(--ink-secondary)]">
              {status === 'running' ? translate("等待输出…") : translate("没有输出记录")}
            </div>
          )}
        </section>
      )}

      {part.execSessionId && (
        <button
          type="button"
          onClick={() => onOpenExecSessionView(part.execSessionId!)}
          title={translate("查看运行中的终端")}
          className="inline-flex items-center gap-1.5 rounded-md text-[11px] text-[var(--accent-link)] transition-colors hover:text-[var(--ink-primary)]"
        >
          <TerminalPromptIcon size={10} />
          <span>{translate("查看终端")}</span>
        </button>
      )}
    </div>
  )
}
