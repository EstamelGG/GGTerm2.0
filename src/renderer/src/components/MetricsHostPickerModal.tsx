import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { HostRecord } from '@shared/types'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import { CheckIcon, CloseIcon, HostNodeIcon, SearchIcon } from './Icons'

interface MetricsHostPickerModalProps {
  open: boolean
  hosts: HostRecord[]
  selectedHostIds: string[]
  onClose: () => void
  onApply: (hostIds: string[]) => void
}

export function MetricsHostPickerModal({
  open,
  hosts,
  selectedHostIds,
  onClose,
  onApply
}: MetricsHostPickerModalProps) {
  const [draftIds, setDraftIds] = useState<string[]>(selectedHostIds)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const searchId = useId()
  const overlayZIndex = useOverlayZIndex(open)

  useDismissable({
    open,
    onDismiss: onClose,
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  useEffect(() => {
    if (!open) return
    const availableIds = new Set(hosts.map((host) => host.id))
    setDraftIds(selectedHostIds.filter((id) => availableIds.has(id)))
    setQuery('')
    const timer = window.setTimeout(() => {
      if (document.hasFocus()) searchRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [hosts, open, selectedHostIds])

  const filteredHosts = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    if (!normalizedQuery) return hosts
    return hosts.filter(
      (host) =>
        host.alias.toLowerCase().includes(normalizedQuery) ||
        host.hostname.toLowerCase().includes(normalizedQuery) ||
        host.username.toLowerCase().includes(normalizedQuery)
    )
  }, [hosts, query])

  const draftSet = useMemo(() => new Set(draftIds), [draftIds])
  const allFilteredSelected =
    filteredHosts.length > 0 && filteredHosts.every((host) => draftSet.has(host.id))

  const toggleHost = (hostId: string) => {
    setDraftIds((prev) =>
      prev.includes(hostId) ? prev.filter((id) => id !== hostId) : [...prev, hostId]
    )
  }

  const toggleAllFiltered = () => {
    const visibleIds = filteredHosts.map((host) => host.id)
    if (visibleIds.length === 0) return
    if (allFilteredSelected) {
      const removeIds = new Set(visibleIds)
      setDraftIds((prev) => prev.filter((id) => !removeIds.has(id)))
    } else {
      setDraftIds((prev) => Array.from(new Set([...prev, ...visibleIds])))
    }
  }

  if (!open || overlayZIndex === null) return null

  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/30 p-4"
      style={{ zIndex: overlayZIndex }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="@container flex max-h-[min(560px,84dvh)] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-[15px] font-semibold leading-snug text-[var(--ink-primary)]"
            >
              添加监控项
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--ink-secondary)]">
              选择要添加到性能卡片页的主机 · 可添加 {hosts.length} 台
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭添加监控项弹窗"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="shrink-0 border-b border-[var(--border-panel)] px-4 py-2">
          <div className="relative">
            <label htmlFor={searchId} className="sr-only">
              搜索主机别名、IP 或用户名
            </label>
            <SearchIcon
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
            />
            <input
              id={searchId}
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索可添加的主机"
              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-3 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
            />
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-[12px]">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              className="peer sr-only"
              checked={allFilteredSelected}
              disabled={filteredHosts.length === 0}
              onChange={toggleAllFiltered}
            />
            <span
              aria-hidden="true"
              className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)]/35 peer-disabled:opacity-40 ${
                allFilteredSelected
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-control)] text-transparent'
              }`}
            >
              <CheckIcon size={9} />
            </span>
            <span className="font-medium text-[var(--ink-primary)]">
              {query.trim() ? '全选筛选结果' : '全选'}
            </span>
            <span className="font-mono text-[11.5px] tabular-nums">
              ({filteredHosts.length})
            </span>
          </label>
          <button
            type="button"
            disabled={draftIds.length === 0}
            onClick={() => setDraftIds([])}
            className="rounded px-1.5 py-0.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          >
            清空
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {filteredHosts.length === 0 ? (
            <div className="px-3 py-8 text-center text-[13px] text-[var(--ink-secondary)]">
              {hosts.length === 0 ? '没有可添加的主机' : '未找到匹配的主机'}
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredHosts.map((host) => {
                const checked = draftSet.has(host.id)
                const address = `${host.username}@${host.hostname}:${host.port}`
                return (
                  <label
                    key={host.id}
                    title={`${host.alias} (${address})`}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--bg-hover)] ${
                      checked ? 'bg-[var(--bg-subtle)]/70' : ''
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="peer sr-only"
                      checked={checked}
                      onChange={() => toggleHost(host.id)}
                    />
                    <span
                      aria-hidden="true"
                      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)]/35 ${
                        checked
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'border-[var(--border-control)] text-transparent'
                      }`}
                    >
                      <CheckIcon size={9} />
                    </span>
                    <HostNodeIcon
                      size={12}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {host.alias}
                    </span>
                    <span className="hidden min-w-0 max-w-[220px] flex-1 truncate text-right font-mono text-[11px] text-[var(--ink-secondary)] @[400px]:block">
                      {address}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-panel)] bg-[var(--bg-sidebar)]/40 px-4 py-2.5">
          <span className="hidden text-[11.5px] text-[var(--ink-secondary)] @[380px]:inline">
            确定后生成独立监控卡片
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="h-8 whitespace-nowrap rounded-lg px-3 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={draftIds.length === 0}
              onClick={() => onApply(draftIds)}
              className="h-8 whitespace-nowrap rounded-lg bg-[var(--btn-solid-bg)] px-3.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-[var(--btn-solid-bg)]"
            >
              添加 ({draftIds.length})
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
