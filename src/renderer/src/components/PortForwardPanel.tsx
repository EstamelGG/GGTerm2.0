import { translate } from '@shared/i18n'
import { useMemo, useState } from 'react'
import type {
  CreatePortForwardInput,
  PortForwardCloseResult,
  PortForwardCreateResult
} from '@shared/ipc'
import {
  describePortForwardDirection,
  describePortForwardEndpoint
} from '@shared/port-forward'
import type { HostFolder, HostRecord, PortForwardRecord } from '@shared/types'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  PortForwardIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon
} from './Icons'
import { PortForwardCreateModal } from './PortForwardCreateModal'

interface PortForwardPanelProps {
  hosts: HostRecord[]
  folders: HostFolder[]
  preferredHostIds: readonly string[]
  defaultHostId?: string | null
  forwards: PortForwardRecord[]
  loading: boolean
  error?: string | null
  onCreate: (input: CreatePortForwardInput) => Promise<PortForwardCreateResult>
  onSetEnabled: (
    forwardId: string,
    enabled: boolean
  ) => Promise<PortForwardCreateResult>
  onCloseForward: (forwardId: string) => Promise<PortForwardCloseResult>
  onRefresh: () => Promise<void> | void
}

function ForwardToggle({
  checked,
  loading,
  disabled,
  label,
  onChange
}: {
  checked: boolean
  loading: boolean
  disabled: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors disabled:cursor-wait disabled:opacity-55 ${
        checked
          ? 'border-[var(--accent)] bg-[var(--accent)]'
          : 'border-[var(--border-control)] bg-[var(--border-control)]'
      }`}
    >
      <span
        className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white shadow-sm transition-transform"
        style={{ transform: checked ? 'translateX(19px)' : 'translateX(3px)' }}
      >
        {loading ? (
          <ActivityRingIcon size={9} className="text-[var(--ink-secondary)]" />
        ) : null}
      </span>
    </button>
  )
}

function statusLabel(status: PortForwardRecord['status']): string {
  if (status === 'active') return translate("运行中")
  if (status === 'starting') return translate("连接中")
  if (status === 'stopped') return translate("已停用")
  return translate("异常")
}

export function PortForwardPanel({
  hosts,
  folders,
  preferredHostIds,
  defaultHostId = null,
  forwards,
  loading,
  error: externalError = null,
  onCreate,
  onSetEnabled,
  onCloseForward,
  onRefresh
}: PortForwardPanelProps) {
  const [createOpen, setCreateOpen] = useState(false)
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set())
  const [closingId, setClosingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const sortedForwards = useMemo(() => {
    const rank: Record<PortForwardRecord['status'], number> = {
      active: 0,
      starting: 1,
      error: 2,
      stopped: 3
    }
    return [...forwards].sort((left, right) => {
      const statusDiff = rank[left.status] - rank[right.status]
      return statusDiff !== 0 ? statusDiff : right.createdAt - left.createdAt
    })
  }, [forwards])

  const handleToggleForward = async (
    forward: PortForwardRecord,
    enabled: boolean
  ) => {
    if (togglingIds.has(forward.id) || closingId === forward.id) return
    setActionError(null)
    setTogglingIds((previous) => {
      const next = new Set(previous)
      next.add(forward.id)
      return next
    })
    try {
      const result = await onSetEnabled(forward.id, enabled)
      if (!result.ok) {
        setActionError(
          result.error ?? (enabled ? translate("启用端口映射失败") : translate("停用端口映射失败"))
        )
      }
    } catch {
      setActionError(enabled ? translate("启用端口映射失败") : translate("停用端口映射失败"))
    } finally {
      setTogglingIds((previous) => {
        const next = new Set(previous)
        next.delete(forward.id)
        return next
      })
    }
  }

  const handleCloseForward = async (forwardId: string) => {
    if (closingId || togglingIds.has(forwardId)) return
    setActionError(null)
    setClosingId(forwardId)
    try {
      const result = await onCloseForward(forwardId)
      if (!result.ok) setActionError(result.error ?? translate("删除端口映射失败"))
    } catch {
      setActionError(translate("删除端口映射失败"))
    } finally {
      setClosingId(null)
    }
  }

  const shownError = actionError ?? externalError

  return (
    <div className="mx-auto w-full max-w-[680px] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-primary)]">
            <PortForwardIcon size={15} />
          </span>
          <div className="min-w-0">
            <h2 className="text-[14.5px] font-semibold text-[var(--ink-primary)]">{translate("端口转发")}</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">{translate("通过 SSH 主机建立 TCP 端口映射，可单独启用或停用每条规则。")}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setActionError(null)
            setCreateOpen(true)
          }}
          disabled={hosts.length === 0}
          title={hosts.length === 0 ? translate("请先添加主机资产") : translate("添加转发规则")}
          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <PlusIcon size={12} />
          <span>{translate("添加转发规则")}</span>
        </button>
      </div>

      {hosts.length === 0 && (
        <div className="mt-4 rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-5 text-center text-[13px] text-[var(--ink-secondary)]">{translate("还没有可用主机，请先在「主机资产」中添加主机。")}</div>
      )}

      {shownError && (
        <p
          role="alert"
          className="mt-4 rounded-xl border border-[var(--field-err-border)] bg-[var(--field-err-bg)] px-3 py-2.5 text-[12px] leading-snug text-[var(--status-err-ink)]"
        >
          {shownError}
        </p>
      )}

      <section className="mt-5" aria-label={translate("转发规则")}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">{translate("转发规则")}</h3>
            <span className="font-mono text-[11.5px] tabular-nums text-[var(--ink-secondary)]">
              {forwards.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setActionError(null)
              void onRefresh()
            }}
            disabled={loading}
            aria-label={translate("刷新端口映射")}
            title={translate("刷新")}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
          >
            <RefreshIcon size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {loading && forwards.length === 0 ? (
          <div className="mt-2 flex items-center gap-2 rounded-xl border border-[var(--border-hairline)] px-3 py-3 text-[12.5px] text-[var(--ink-secondary)]">
            <ActivityRingIcon size={12} />
            <span>{translate("读取端口映射…")}</span>
          </div>
        ) : sortedForwards.length === 0 ? (
          <div className="mt-2 rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-5 text-center text-[12.5px] text-[var(--ink-secondary)]">
            {hosts.length === 0
              ? translate("添加主机后即可创建转发规则")
              : translate("暂无转发规则，点击右上角「添加转发规则」开始")}
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {sortedForwards.map((forward) => {
              const closing = closingId === forward.id
              const toggling = togglingIds.has(forward.id)
              const active = forward.status === 'active'
              const starting = forward.status === 'starting'
              const failed = forward.status === 'error'
              const checked = active || starting
              const toggleLabel = toggling
                ? translate("正在切换映射状态")
                : checked
                  ? translate("停用映射 {0}", { 0: forward.hostAlias })
                  : failed
                    ? translate("重试映射 {0}", { 0: forward.hostAlias })
                    : translate("启用映射 {0}", { 0: forward.hostAlias })
              return (
                <div
                  key={forward.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {starting ? (
                          <ActivityRingIcon
                            size={11}
                            className="shrink-0 text-[var(--accent-link)]"
                          />
                        ) : failed ? (
                          <AlertCircleIcon
                            size={12}
                            className="shrink-0 text-[var(--status-err-dot)]"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              active
                                ? 'bg-[var(--status-ok-dot)]'
                                : 'bg-[var(--border-control)]'
                            }`}
                          />
                        )}
                        <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {forward.hostAlias}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                          {describePortForwardDirection(forward.direction)}
                        </span>
                        <span className="text-[10.5px] text-[var(--ink-secondary)]">
                          {statusLabel(forward.status)}
                        </span>
                      </div>
                      <div className="mt-1 break-all font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                        {describePortForwardEndpoint(forward)}
                      </div>
                      {forward.error && (
                        <p className="mt-1 text-[11.5px] leading-snug text-[var(--status-err-ink)]">
                          {forward.error}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <ForwardToggle
                        checked={checked}
                        loading={toggling}
                        disabled={toggling || starting || closing}
                        label={toggleLabel}
                        onChange={(next) => void handleToggleForward(forward, next)}
                      />
                      <button
                        type="button"
                        onClick={() => void handleCloseForward(forward.id)}
                        disabled={closingId !== null || toggling}
                        aria-label={translate("删除映射 {0}", { 0: forward.id })}
                        title={translate("删除规则")}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-err-ink)] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {closing ? (
                          <ActivityRingIcon size={11} />
                        ) : (
                          <TrashIcon size={11} />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <PortForwardCreateModal
        open={createOpen}
        hosts={hosts}
        folders={folders}
        preferredHostIds={preferredHostIds}
        defaultHostId={defaultHostId}
        onClose={() => setCreateOpen(false)}
        onCreate={onCreate}
      />
    </div>
  )
}
