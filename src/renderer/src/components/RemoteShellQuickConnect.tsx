import { translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildFolderIndex, buildFolderPath } from '@shared/host-utils'
import type { HostFolder, HostRecord } from '@shared/types'
import {
  CloseIcon,
  HostNodeIcon,
  PinIcon,
  SearchIcon,
  TerminalPromptIcon
} from './Icons'
import { HostPickerModal } from './HostPickerModal'

interface RemoteShellQuickConnectProps {
  hosts: HostRecord[]
  folders?: HostFolder[]
  preferredHostIds?: string[]
  onConnect: (hostId: string) => void | Promise<void>
}

const QUICK_CONNECT_LIMIT = 8

export function RemoteShellQuickConnect({
  hosts,
  folders = [],
  preferredHostIds = [],
  onConnect
}: RemoteShellQuickConnectProps) {
  const { language } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [hostPickerOpen, setHostPickerOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!document.hasFocus()) return
    inputRef.current?.focus()
  }, [])

  const { byId } = useMemo(() => buildFolderIndex(folders), [folders])
  const folderPathById = useMemo(
    () =>
      new Map(
        hosts.map((host) => [
          host.id,
          buildFolderPath(byId, host.folderId)
        ])
      ),
    [hosts, byId, language]
  )

  const preferredOrder = useMemo(
    () => new Map(preferredHostIds.map((hostId, index) => [hostId, index])),
    [preferredHostIds]
  )

  const orderedHosts = useMemo(() => {
    return [...hosts].sort((left, right) => {
      const leftPreferred = preferredOrder.get(left.id)
      const rightPreferred = preferredOrder.get(right.id)
      if (leftPreferred !== undefined || rightPreferred !== undefined) {
        if (leftPreferred === undefined) return 1
        if (rightPreferred === undefined) return -1
        return leftPreferred - rightPreferred
      }
      if (left.isPinned !== right.isPinned) return left.isPinned ? -1 : 1
      if (left.lastUsedAt !== right.lastUsedAt) return right.lastUsedAt - left.lastUsedAt
      return left.alias.localeCompare(right.alias, 'zh-CN')
    })
  }, [hosts, preferredOrder])

  const normalizedQuery = query.trim().toLowerCase()
  const filteredHosts = useMemo(() => {
    if (!normalizedQuery) return orderedHosts
    const terms = normalizedQuery.split(/\s+/).filter(Boolean)
    return orderedHosts.filter((host) => {
      const haystack = [
        host.alias,
        host.hostname,
        host.username,
        folderPathById.get(host.id) ?? ''
      ]
        .join('\n')
        .toLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
  }, [orderedHosts, normalizedQuery, folderPathById])

  const visibleHosts = normalizedQuery
    ? filteredHosts
    : filteredHosts.slice(0, QUICK_CONNECT_LIMIT)

  useEffect(() => {
    setActiveIndex(0)
  }, [normalizedQuery, hosts.length])

  const connectHost = (host: HostRecord) => {
    onConnect(host.id)
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--term-bg)] text-[var(--term-ink)]">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[560px] flex-col px-4 py-5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--term-header-bg)] text-[var(--term-muted)]">
            <TerminalPromptIcon size={17} />
          </span>
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold text-[var(--term-ink)]">{translate("快速连接")}</h2>
            <p className="mt-0.5 text-[12px] text-[var(--term-muted)]">{translate("搜索主机别名、IP 或分组，回车打开独立终端标签页")}</p>
          </div>
        </div>

        <div className="relative mt-4">
          <SearchIcon
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--term-muted)]"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (visibleHosts.length > 0) {
                  setActiveIndex((current) => (current + 1) % visibleHosts.length)
                }
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (visibleHosts.length > 0) {
                  setActiveIndex(
                    (current) => (current - 1 + visibleHosts.length) % visibleHosts.length
                  )
                }
                return
              }
              if (event.key === 'Enter') {
                const target = visibleHosts[activeIndex]
                if (target) {
                  event.preventDefault()
                  connectHost(target)
                }
              }
            }}
            placeholder={translate("搜索主机、IP 或分组")}
            aria-label={translate("搜索主机并快速连接")}
            className="h-9 w-full rounded-xl border border-[var(--term-border)] bg-[var(--term-input-bg)] pl-9 pr-9 text-[13px] text-[var(--term-ink)] outline-none placeholder:text-[var(--term-muted)] focus:border-[var(--accent)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              aria-label={translate("清空搜索")}
              className="absolute right-2.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)]"
            >
              <CloseIcon size={10} />
            </button>
          )}
        </div>

        <div className="mt-3 flex min-h-0 flex-1 flex-col">
          <div className="mb-1.5 flex items-center justify-between px-1 text-[11.5px] text-[var(--term-muted)]">
            <span>{normalizedQuery ? translate("匹配主机") : translate("全部主机 · 置顶与最近使用")}</span>
            <span className="font-mono tabular-nums">
              {normalizedQuery ? filteredHosts.length : hosts.length}
            </span>
          </div>

          {hosts.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-[var(--term-border)] px-4 py-10 text-[12.5px] text-[var(--term-muted)]">{translate("暂无主机")}</div>
          ) : visibleHosts.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-[var(--term-border)] px-4 py-10 text-[12.5px] text-[var(--term-muted)]">{translate("没有匹配的主机")}</div>
          ) : (
            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
              {visibleHosts.map((host, index) => {
                const active = index === activeIndex
                const preferred = preferredOrder.has(host.id)
                const folderPath = folderPathById.get(host.id) ?? translate("未分组")
                return (
                  <button
                    key={host.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => connectHost(host)}
                    data-quick-connect-host-id={host.id}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      active
                        ? 'bg-[var(--bg-hover)]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--term-header-bg)] text-[var(--term-muted)]">
                      <HostNodeIcon size={13} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-[var(--term-ink)]">
                          {host.alias}
                        </span>
                        {host.isPinned && (
                          <PinIcon
                            size={10}
                            className="shrink-0 text-[var(--term-muted)]"
                          />
                        )}
                        {preferred && (
                          <span className="shrink-0 rounded bg-[var(--accent-soft-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-soft-ink)]">{translate("本会话")}</span>
                        )}
                      </span>
                      <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[11.5px] text-[var(--term-muted)]">
                        <span className="truncate font-mono">
                          {host.hostname}:{host.port}
                        </span>
                        <span className="shrink-0 text-[var(--term-border)]">·</span>
                        <span className="truncate">{folderPath}</span>
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {!normalizedQuery && filteredHosts.length > QUICK_CONNECT_LIMIT && (
            <button
              type="button"
              onClick={() => setHostPickerOpen(true)}
              className="mt-2 h-8 shrink-0 rounded-lg text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)]"
            >{translate("查看全部主机（{0}）", { 0: filteredHosts.length })}
            </button>
          )}
        </div>

        <div className="mt-2 shrink-0 px-1 text-center text-[11px] text-[var(--term-muted)]">{translate("↑↓ 选择 · Enter 连接 · 每个主机使用独立标签页")}</div>
      </div>
      <HostPickerModal
        open={hostPickerOpen}
        hosts={hosts}
        folders={folders}
        initialSelectedHostIds={[]}
        preferredHostIds={preferredHostIds}
        title={translate("选择要连接的主机")}
        selectionMode="single"
        confirmLabel={translate("连接")}
        onClose={() => setHostPickerOpen(false)}
        onConfirm={(hostIds) => {
          const host = hosts.find((item) => item.id === hostIds[0])
          setHostPickerOpen(false)
          if (host) connectHost(host)
        }}
      />
    </div>
  )
}
