import { translate } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  CreatePortForwardInput,
  PortForwardCloseResult,
  PortForwardCreateResult
} from '@shared/ipc'
import {
  describePortForwardDirection,
  describePortForwardEndpoint,
  PORT_FORWARD_NAME_MAX_LENGTH
} from '@shared/port-forward'
import type { HostFolder, HostRecord, PortForwardRecord } from '@shared/types'
import { isReducedMotion } from '../utils/motion'
import {
  ActivityRingIcon,
  CheckIcon,
  EditPencilIcon,
  PlusIcon,
  TrashIcon
} from './Icons'
import { PortForwardCreateModal } from './PortForwardCreateModal'

const PORT_FORWARD_CARD_EXIT_MS = 220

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
  onRenameForward: (
    forwardId: string,
    name: string
  ) => Promise<PortForwardCreateResult>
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
  onRenameForward
}: PortForwardPanelProps) {
  const [createOpen, setCreateOpen] = useState(false)
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set())
  const [closingIds, setClosingIds] = useState<Set<string>>(() => new Set())
  const [closingAll, setClosingAll] = useState(false)
  const [deletingSelected, setDeletingSelected] = useState(false)
  const [exitingIds, setExitingIds] = useState<Set<string>>(() => new Set())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [savingNameId, setSavingNameId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const skipBlurSaveRef = useRef(false)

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

  const runningForwards = useMemo(
    () => forwards.filter((item) => item.status === 'active' || item.status === 'starting'),
    [forwards]
  )
  const selectedForwards = useMemo(
    () => forwards.filter((item) => selectedIds.has(item.id)),
    [forwards, selectedIds]
  )
  const busyClosing = closingIds.size > 0 || closingAll || deletingSelected

  useEffect(() => {
    const validIds = new Set(forwards.map((item) => item.id))
    setSelectedIds((previous) => {
      if (previous.size === 0) return previous
      const next = new Set(Array.from(previous).filter((id) => validIds.has(id)))
      return next.size === previous.size ? previous : next
    })
  }, [forwards])

  useEffect(() => {
    if (editingId && !forwards.some((item) => item.id === editingId)) {
      setEditingId(null)
      setEditingName('')
    }
  }, [editingId, forwards])

  const toggleSelected = (forwardId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (next.has(forwardId)) next.delete(forwardId)
      else next.add(forwardId)
      return next
    })
  }

  const handleToggleForward = async (
    forward: PortForwardRecord,
    enabled: boolean
  ) => {
    if (togglingIds.has(forward.id) || closingIds.has(forward.id) || closingAll) return
    setActionError(null)
    setRowErrors((previous) => {
      if (!(forward.id in previous)) return previous
      const next = { ...previous }
      delete next[forward.id]
      return next
    })
    setTogglingIds((previous) => {
      const next = new Set(previous)
      next.add(forward.id)
      return next
    })
    try {
      const result = await onSetEnabled(forward.id, enabled)
      if (!result.ok) {
        setRowErrors((previous) => ({
          ...previous,
          [forward.id]:
            result.error ??
            (enabled ? translate("启用端口映射失败") : translate("停用端口映射失败"))
        }))
      }
    } catch {
      setRowErrors((previous) => ({
        ...previous,
        [forward.id]: enabled ? translate("启用端口映射失败") : translate("停用端口映射失败")
      }))
    } finally {
      setTogglingIds((previous) => {
        const next = new Set(previous)
        next.delete(forward.id)
        return next
      })
    }
  }

  const handleRemoveForwards = async (forwardIds: string[]) => {
    if (!forwardIds.length || closingAll) return
    const targets = forwardIds.filter(
      (id) => !closingIds.has(id) && !exitingIds.has(id) && !togglingIds.has(id)
    )
    if (!targets.length) return
    setActionError(null)
    setClosingIds((previous) => {
      const next = new Set(previous)
      for (const id of targets) next.add(id)
      return next
    })
    setExitingIds((previous) => {
      const next = new Set(previous)
      for (const id of targets) next.add(id)
      return next
    })
    try {
      const exitDelay = isReducedMotion() ? 0 : PORT_FORWARD_CARD_EXIT_MS
      if (exitDelay > 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, exitDelay))
      }
      let firstError: string | null = null
      for (const id of targets) {
        const result = await onCloseForward(id)
        if (!result.ok && !firstError) {
          firstError = result.error ?? translate("删除端口映射失败")
        }
      }
      if (firstError) setActionError(firstError)
      setSelectedIds((previous) => {
        if (previous.size === 0) return previous
        const next = new Set(previous)
        for (const id of targets) next.delete(id)
        return next
      })
    } catch {
      setActionError(translate("删除端口映射失败"))
    } finally {
      setClosingIds((previous) => {
        const next = new Set(previous)
        for (const id of targets) next.delete(id)
        return next
      })
      setExitingIds((previous) => {
        const next = new Set(previous)
        for (const id of targets) next.delete(id)
        return next
      })
    }
  }

  const handleDeleteSelected = async () => {
    if (!selectedForwards.length || busyClosing) return
    setDeletingSelected(true)
    try {
      await handleRemoveForwards(selectedForwards.map((item) => item.id))
    } finally {
      setDeletingSelected(false)
    }
  }

  const handleCloseAll = async () => {
    if (!runningForwards.length || busyClosing) return
    setActionError(null)
    setClosingAll(true)
    try {
      for (const forward of runningForwards) {
        const result = await onSetEnabled(forward.id, false)
        if (!result.ok) {
          setRowErrors((previous) => ({
            ...previous,
            [forward.id]: result.error ?? translate("停用端口映射失败")
          }))
        }
      }
    } catch {
      setActionError(translate("停用端口映射失败"))
    } finally {
      setClosingAll(false)
    }
  }

  const startEditing = (forward: PortForwardRecord) => {
    if (closingAll) return
    skipBlurSaveRef.current = false
    setActionError(null)
    setEditingId(forward.id)
    setEditingName(forward.name ?? '')
  }

  const cancelEditing = () => {
    skipBlurSaveRef.current = true
    setEditingId(null)
    setEditingName('')
    setActionError(null)
  }

  const saveName = async (forward: PortForwardRecord) => {
    if (savingNameId || editingId !== forward.id) return
    const nextName = editingName.trim()
    if (nextName === (forward.name ?? '').trim()) {
      cancelEditing()
      return
    }
    setActionError(null)
    setSavingNameId(forward.id)
    try {
      const result = await onRenameForward(forward.id, nextName)
      if (!result.ok) {
        setActionError(result.error ?? translate("更新转发规则名称失败"))
        return
      }
      cancelEditing()
    } catch {
      setActionError(translate("更新转发规则名称失败"))
    } finally {
      setSavingNameId(null)
    }
  }

  const shownError = actionError ?? externalError

  return (
    <div className="@container mx-auto w-full max-w-[680px] p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 ui-metadata text-[var(--ink-secondary)]">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              runningForwards.length > 0
                ? 'bg-[var(--status-ok-dot)]'
                : 'bg-[var(--ink-secondary)]/40'
            }`}
          />
          <span className="truncate">{translate("端口转发")}</span>
          <span className="font-mono tabular-nums">{forwards.length}</span>
          {loading && <ActivityRingIcon size={10} className="shrink-0" />}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setActionError(null)
              setCreateOpen(true)
            }}
            disabled={hosts.length === 0}
            title={
              hosts.length === 0
                ? translate("请先添加主机资产")
                : translate("添加转发规则")
            }
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 ui-action-label text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-45"
          >
            <PlusIcon size={11} />
            <span>{translate("新增转发")}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCloseAll()}
            disabled={runningForwards.length === 0 || busyClosing}
            title={translate("停用全部运行中的端口转发")}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 ui-action-label text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          >
            {closingAll && <ActivityRingIcon size={10} />}
            <span>{translate("全部关闭")}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteSelected()}
            disabled={selectedForwards.length === 0 || busyClosing}
            aria-label={translate("删除所选端口转发")}
            title={translate("删除所选端口转发")}
            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 ui-action-label transition-colors disabled:cursor-default disabled:opacity-40 ${
              selectedForwards.length > 0
                ? 'text-[var(--status-err-ink)] hover:bg-[var(--status-err-bg)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {deletingSelected ? (
              <ActivityRingIcon size={10} />
            ) : (
              <TrashIcon size={11} />
            )}
            <span className="hidden @[300px]:inline">
              {selectedForwards.length > 0
                ? translate("删除 ({0})", { 0: selectedForwards.length })
                : translate("删除")}
            </span>
            {selectedForwards.length > 0 && (
              <span className="ui-count @[300px]:hidden">{selectedForwards.length}</span>
            )}
          </button>
        </div>
      </div>

      {hosts.length === 0 && (
        <div className="mt-2 rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-4 text-center ui-help-text text-[var(--ink-secondary)]">
          {translate("还没有可用主机，请先在「主机资产」中添加主机。")}
        </div>
      )}

      {shownError && (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-[var(--field-err-border)] bg-[var(--field-err-bg)] px-2.5 py-2 ui-feedback text-[var(--status-err-ink)]"
        >
          {shownError}
        </p>
      )}

      <section className="mt-2" aria-label={translate("转发规则")}>
        {loading && forwards.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--border-hairline)] px-3 py-3 ui-status-label text-[var(--ink-secondary)]">
            <ActivityRingIcon size={12} />
            <span>{translate("读取端口映射…")}</span>
          </div>
        ) : sortedForwards.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-5 text-center ui-help-text text-[var(--ink-secondary)]">
            {hosts.length === 0
              ? translate("添加主机后即可创建转发规则")
              : translate("暂无转发规则，点击右上角「新增转发」开始")}
          </div>
        ) : (
          <div className="-mb-2">
            {sortedForwards.map((forward) => {
              const closing = closingIds.has(forward.id)
              const exiting = exitingIds.has(forward.id)
              const toggling = togglingIds.has(forward.id)
              const savingName = savingNameId === forward.id
              const editing = editingId === forward.id
              const selected = selectedIds.has(forward.id)
              const active = forward.status === 'active'
              const starting = forward.status === 'starting'
              const failed = forward.status === 'error'
              const rowError = rowErrors[forward.id] ?? forward.error
              const hasError = failed || Boolean(rowErrors[forward.id])
              const checked = active || starting
              const displayName = forward.name?.trim() || forward.hostAlias
              const toggleLabel = toggling
                ? translate("正在切换映射状态")
                : checked
                  ? translate("停用映射 {0}", { 0: displayName })
                  : failed
                    ? translate("重试映射 {0}", { 0: displayName })
                    : translate("启用映射 {0}", { 0: displayName })
              return (
                <div
                  key={forward.id}
                  className={`port-forward-card-layout mb-2 ${
                    exiting ? 'port-forward-card-leave' : 'port-forward-card-enter'
                  }`}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div
                      title={rowError || undefined}
                      className={`rounded-xl border p-2.5 transition-colors ${
                        selected
                          ? 'border-[var(--accent)]/55 bg-[var(--bg-elevated)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        aria-label={translate("选择转发规则 {0}", { 0: displayName })}
                        onClick={() => toggleSelected(forward.id)}
                        className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          selected
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-[var(--border-control)] text-transparent hover:border-[var(--accent)]'
                        }`}
                      >
                        <CheckIcon size={9} />
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            title={rowError || undefined}
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
                          >
                            {starting ? (
                              <ActivityRingIcon
                                size={9}
                                className="text-[var(--accent-link)]"
                              />
                            ) : hasError ? (
                              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-err-dot)]" />
                            ) : (
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  active
                                    ? 'bg-[var(--status-ok-dot)]'
                                    : 'bg-[var(--border-control)]'
                                }`}
                              />
                            )}
                          </span>
                          {editing ? (
                            <input
                              autoFocus
                              type="text"
                              value={editingName}
                              readOnly={savingName}
                              aria-busy={savingName}
                              maxLength={PORT_FORWARD_NAME_MAX_LENGTH}
                              placeholder={forward.hostAlias}
                              aria-label={translate("转发规则名称")}
                              onChange={(event) => setEditingName(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.nativeEvent.isComposing || savingName) return
                                if (event.key === 'Enter') {
                                  event.preventDefault()
                                  void saveName(forward)
                                } else if (event.key === 'Escape') {
                                  event.preventDefault()
                                  cancelEditing()
                                }
                              }}
                              onBlur={() => {
                                if (skipBlurSaveRef.current) {
                                  skipBlurSaveRef.current = false
                                  return
                                }
                                void saveName(forward)
                              }}
                              className="h-6 min-w-[90px] flex-1 rounded-md border border-[var(--accent)]/60 bg-[var(--bg-elevated)] px-1.5 ui-field-value text-[var(--ink-primary)] outline-none focus:ring-2 focus:ring-[var(--accent)]/15 read-only:opacity-60"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => startEditing(forward)}
                              disabled={closing || closingAll}
                              title={translate("编辑转发规则名称")}
                              className="group inline-flex min-w-0 max-w-full items-center gap-1 rounded px-0.5 text-left disabled:cursor-default disabled:opacity-60"
                            >
                              <span className="truncate ui-item-title text-[var(--ink-primary)]">
                                {displayName}
                              </span>
                              {savingName ? (
                                <ActivityRingIcon
                                  size={10}
                                  className="shrink-0 text-[var(--ink-secondary)]"
                                />
                              ) : (
                                <EditPencilIcon
                                  size={10}
                                  className="shrink-0 text-[var(--ink-secondary)] opacity-60 transition-opacity group-hover:opacity-100"
                                />
                              )}
                            </button>
                          )}
                          <span className="max-w-full rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-center ui-metadata text-[var(--ink-secondary)]">
                            {describePortForwardDirection(forward.direction)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 ui-status-label text-[var(--ink-secondary)]">
                          <span>{statusLabel(hasError ? 'error' : forward.status)}</span>
                          {forward.name?.trim() && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate">{forward.hostAlias}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <ForwardToggle
                        checked={checked}
                        loading={toggling}
                        disabled={toggling || starting || closing || closingAll || deletingSelected}
                        label={toggleLabel}
                        onChange={(next) => void handleToggleForward(forward, next)}
                      />
                      <button
                        type="button"
                        onClick={() => void handleRemoveForwards([forward.id])}
                        disabled={busyClosing || toggling}
                        aria-label={translate("删除映射 {0}", { 0: displayName })}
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
                    <div className="mt-1 @[300px]:pl-6">
                      <div className="ui-code font-mono text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                        {describePortForwardEndpoint(forward)}
                      </div>
                      {rowError && (
                        <div role="status" className="ui-feedback mt-1 text-[var(--status-err-ink)] [overflow-wrap:anywhere]">
                          {rowError}
                        </div>
                      )}
                    </div>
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
