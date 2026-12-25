import { translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostFolder, HostRecord } from '@shared/types'
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  FolderOpenIcon,
  HostNodeIcon,
  SearchIcon
} from './Icons'
import { Collapse } from './Collapse'
import { Modal } from './Modal'

interface HostPickerModalProps {
  open: boolean
  hosts: HostRecord[]
  folders: HostFolder[]
  initialSelectedHostIds: string[]
  preferredHostIds?: readonly string[]
  title?: string
  selectionMode?: 'single' | 'multi'
  confirmLabel?: string
  hostEditorOpen?: boolean
  newlyCreatedHostId?: string | null
  onConsumeNewlyCreatedHostId?: () => void
  onClose: () => void
  onConfirm: (hostIds: string[]) => void
  onOpenCreateHost?: () => void
}

type FolderScope = 'all' | 'selected' | 'ungrouped' | string

function getDescendantIds(folders: HostFolder[], rootId: string): Set<string> {
  const ids = new Set<string>([rootId])
  let added = true
  while (added) {
    added = false
    for (const f of folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id)
        added = true
      }
    }
  }
  return ids
}

function getFolderPath(folders: HostFolder[], folderId: string | null): string {
  if (!folderId) return translate("未分组")
  const byId = new Map(folders.map((f) => [f.id, f]))
  const parts: string[] = []
  let cur = byId.get(folderId)
  while (cur) {
    parts.unshift(cur.name)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return parts.join(' / ') || translate("未分组")
}

export function HostPickerModal({
  open,
  hosts,
  folders,
  initialSelectedHostIds,
  preferredHostIds = [],
  title = translate("选择主机"),
  selectionMode = 'multi',
  confirmLabel = translate("确定"),
  hostEditorOpen = false,
  newlyCreatedHostId = null,
  onConsumeNewlyCreatedHostId,
  onClose,
  onConfirm,
  onOpenCreateHost
}: HostPickerModalProps) {
  const { language } = useI18n()
  const isSingle = selectionMode === 'single'
  const [draftIds, setDraftIds] = useState<string[]>(initialSelectedHostIds)
  const [scope, setScope] = useState<FolderScope>('all')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    'folder-prod': true,
    'folder-prod-east': true
  })
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setDraftIds(initialSelectedHostIds)
    setScope('all')
    setQuery('')
    setTimeout(() => {
      if (!document.hasFocus()) return
      searchRef.current?.focus({ preventScroll: true })
    }, 0)
  }, [open, initialSelectedHostIds])

  useEffect(() => {
    if (!open || !newlyCreatedHostId) return
    setDraftIds((prev) =>
      prev.includes(newlyCreatedHostId) ? prev : [...prev, newlyCreatedHostId]
    )
    onConsumeNewlyCreatedHostId?.()
  }, [open, newlyCreatedHostId, onConsumeNewlyCreatedHostId])

  const draftSet = useMemo(() => new Set(draftIds), [draftIds])

  const folderHostIdsMap = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const f of folders) {
      const descendants = getDescendantIds(folders, f.id)
      map.set(
        f.id,
        hosts.filter((h) => h.folderId !== null && descendants.has(h.folderId)).map((h) => h.id)
      )
    }
    return map
  }, [folders, hosts])

  const filteredHosts = useMemo(() => {
    const q = query.trim().toLowerCase()
    const allowedFolders =
      scope !== 'all' && scope !== 'selected' && scope !== 'ungrouped'
        ? getDescendantIds(folders, scope)
        : null
    const preferredRank = new Map(preferredHostIds.map((hostId, index) => [hostId, index]))

    return [...hosts]
      .sort((a, b) => {
        const aRank = preferredRank.get(a.id)
        const bRank = preferredRank.get(b.id)
        if (aRank !== undefined || bRank !== undefined) {
          if (aRank === undefined) return 1
          if (bRank === undefined) return -1
          if (aRank !== bRank) return aRank - bRank
        }
        return b.lastUsedAt - a.lastUsedAt
      })
      .filter((h) => {
        if (scope === 'selected' && !draftSet.has(h.id)) return false
        if (scope === 'ungrouped' && h.folderId !== null) return false
        if (allowedFolders && (!h.folderId || !allowedFolders.has(h.folderId))) return false
        if (!q) return true
        return (
          h.alias.toLowerCase().includes(q) ||
          h.hostname.toLowerCase().includes(q) ||
          h.username.toLowerCase().includes(q) ||
          getFolderPath(folders, h.folderId).toLowerCase().includes(q)
        )
      })
  }, [hosts, folders, scope, query, draftSet, preferredHostIds, language])

  const allVisibleSelected =
    filteredHosts.length > 0 && filteredHosts.every((h) => draftSet.has(h.id))

  const toggleOne = (hostId: string) => {
    if (isSingle) {
      setDraftIds([hostId])
      return
    }
    setDraftIds((prev) =>
      prev.includes(hostId) ? prev.filter((id) => id !== hostId) : [...prev, hostId]
    )
  }

  const toggleAllVisible = () => {
    const visibleIds = filteredHosts.map((h) => h.id)
    if (visibleIds.length === 0) return
    if (allVisibleSelected) {
      const removeSet = new Set(visibleIds)
      setDraftIds((prev) => prev.filter((id) => !removeSet.has(id)))
    } else {
      setDraftIds((prev) => Array.from(new Set([...prev, ...visibleIds])))
    }
  }

  const toggleFolderBatch = (folderId: string) => {
    const ids = folderHostIdsMap.get(folderId) ?? []
    if (ids.length === 0) return
    const allChecked = ids.every((id) => draftSet.has(id))
    if (allChecked) {
      const removeSet = new Set(ids)
      setDraftIds((prev) => prev.filter((id) => !removeSet.has(id)))
    } else {
      setDraftIds((prev) => Array.from(new Set([...prev, ...ids])))
    }
  }

  const renderFolderTree = (parentId: string | null) => {
    const children = folders.filter((f) => f.parentId === parentId)
    return children.map((folder) => {
      const hasChildren = folders.some((f) => f.parentId === folder.id)
      const isExpanded = Boolean(expanded[folder.id])
      const isActive = scope === folder.id
      const ids = folderHostIdsMap.get(folder.id) ?? []
      const selectedCount = ids.filter((id) => draftSet.has(id)).length

      return (
        <div key={folder.id}>
          <div
            className={`group flex h-8 items-center rounded-lg text-[13px] transition-colors ${
              isActive
                ? 'bg-[var(--accent-soft-bg)] font-medium text-[var(--accent-soft-ink)]'
                : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <button
              type="button"
              onClick={() => setExpanded((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))}
              aria-label={isExpanded ? translate("折叠 {0}", { 0: folder.name }) : translate("展开 {0}", { 0: folder.name })}
              className={`inline-flex h-full w-6 shrink-0 items-center justify-center text-[var(--ink-secondary)] ${
                hasChildren ? '' : 'invisible'
              }`}
            >
              <ChevronRightIcon
                size={11}
                className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${isExpanded ? 'rotate-90' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                setScope(folder.id)
                if (hasChildren) {
                  setExpanded((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))
                }
              }}
              title={folder.name}
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1 text-left"
            >
              {isExpanded && hasChildren ? (
                <FolderOpenIcon size={13} className="shrink-0" />
              ) : (
                <FolderIcon size={13} className="shrink-0 opacity-80" />
              )}
              <span className="truncate">{folder.name}</span>
            </button>

            <button
              type="button"
              onClick={() => toggleFolderBatch(folder.id)}
              title={
                isSingle
                  ? translate("「{0}」下共 {1} 台主机", { 0: folder.name, 1: ids.length })
                  : selectedCount === ids.length && ids.length > 0
                    ? translate("取消全选「{0}」", { 0: folder.name })
                    : translate("全选「{0}」下全部 {1} 台主机", { 0: folder.name, 1: ids.length })
              }
              disabled={isSingle}
              className={`mr-1 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md px-1.5 font-mono text-[11.5px] leading-none tabular-nums transition-colors ${
                selectedCount > 0
                  ? 'font-medium text-[var(--accent-soft-ink)]'
                  : 'text-[var(--ink-secondary)]'
              } ${
                isSingle
                  ? 'cursor-default'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {!isSingle && selectedCount > 0
                ? `${selectedCount}/${ids.length}`
                : ids.length}
            </button>
          </div>

          {hasChildren && (
            <Collapse open={isExpanded}>
              <div className="ml-[11px] mt-0.5 space-y-0.5 border-l border-[var(--border-hairline)] pl-2">
                {renderFolderTree(folder.id)}
              </div>
            </Collapse>
          )}
        </div>
      )
    })
  }

  const currentScopeLabel =
    scope === 'all'
      ? translate("全部主机")
      : scope === 'selected'
        ? translate("已选主机")
        : scope === 'ungrouped'
          ? translate("未分组")
          : getFolderPath(folders, scope)

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!hostEditorOpen}
      ariaLabelledBy="host-picker-title"
      className="@container flex h-[min(580px,84dvh)] max-w-[760px] flex-col overflow-clip"
    >
        {/* Header & Search */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-panel)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <h2
              id="host-picker-title"
              className="whitespace-nowrap text-[15px] font-semibold text-[var(--ink-primary)]"
            >
              {title}
            </h2>
            <span className="whitespace-nowrap font-mono text-[13px] tabular-nums text-[var(--ink-secondary)]">
              {isSingle ? (translate("单选 ·") + " ") : ''}{(translate("已选") + " ")}{draftIds.length} / {hosts.length}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={translate("关闭主机选择器")}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-panel)] px-4 py-2">
          <div className="relative flex-1">
            <label htmlFor="host-picker-search" className="sr-only">{translate("搜索主机别名、IP、用户名或文件夹")}</label>
            <SearchIcon
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
            />
            <input
              id="host-picker-search"
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={translate("搜索主机或目录")}
              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-3 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
            />
          </div>
          {onOpenCreateHost && (
            <button
              type="button"
              onClick={onOpenCreateHost}
              className="h-8 shrink-0 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >{translate("+ 新主机")}</button>
          )}
        </div>

        {/* Two-pane folder tree + host checklist */}
        <div className="flex min-h-0 flex-1 flex-col overflow-clip @[520px]:flex-row">
          <aside
            aria-label={translate("按文件夹筛选主机")}
            className="flex max-h-40 shrink-0 flex-col border-b border-[var(--border-panel)] bg-[var(--bg-sidebar)]/60 p-2.5 select-none @[520px]:max-h-none @[520px]:w-[228px] @[520px]:border-b-0 @[520px]:border-r"
          >
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13.5px] transition-colors ${
                  scope === 'all'
                    ? 'bg-[var(--accent-soft-bg)] font-medium text-[var(--accent-soft-ink)]'
                    : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span>{translate("全部主机")}</span>
                <span className="font-mono text-[12px] leading-none tabular-nums opacity-80">
                  {hosts.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setScope('selected')}
                className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13.5px] transition-colors ${
                  scope === 'selected'
                    ? 'bg-[var(--accent-soft-bg)] font-medium text-[var(--accent-soft-ink)]'
                    : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span>{translate("已选主机")}</span>
                <span className="font-mono text-[12px] leading-none tabular-nums opacity-80">
                  {draftIds.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setScope('ungrouped')}
                className={`flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[13.5px] transition-colors ${
                  scope === 'ungrouped'
                    ? 'bg-[var(--accent-soft-bg)] font-medium text-[var(--accent-soft-ink)]'
                    : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span>{translate("未分组")}</span>
                <span className="font-mono text-[12px] leading-none tabular-nums opacity-80">
                  {hosts.filter((h) => h.folderId === null).length}
                </span>
              </button>
            </div>

            <div className="my-2 border-t border-[var(--border-panel)]" />

            <div className="flex-1 space-y-0.5 overflow-y-auto [scrollbar-gutter:stable]">
              {renderFolderTree(null)}
            </div>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-panel)] px-3 text-[13px]">
              {isSingle ? (
                <div className="inline-flex min-w-0 items-center gap-2 text-[var(--ink-secondary)]">
                  <span className="truncate font-medium text-[var(--ink-primary)]">
                    {currentScopeLabel}
                  </span>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums">
                    ({filteredHosts.length})
                  </span>
                </div>
              ) : (
                <label className="relative inline-flex min-w-0 cursor-pointer items-center gap-2 text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={allVisibleSelected}
                    onChange={toggleAllVisible}
                    disabled={filteredHosts.length === 0}
                  />
                  <span
                    aria-hidden="true"
                    className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)]/35 peer-disabled:opacity-40 ${
                      allVisibleSelected
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border-[var(--border-control)] bg-[var(--bg-elevated)] text-transparent'
                    }`}
                  >
                    <CheckIcon size={10} />
                  </span>
                  <span className="truncate font-medium text-[var(--ink-primary)]">
                    {currentScopeLabel}
                  </span>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums">
                    ({filteredHosts.length})
                  </span>
                </label>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-2 py-1.5 [scrollbar-gutter:stable]">
              {filteredHosts.length === 0 ? (
                <div className="p-8 text-center text-[13.5px] text-[var(--ink-secondary)]">
                  {scope === 'selected' ? translate("未选主机") : translate("无匹配主机")}
                </div>
              ) : (
                <div className="space-y-2">
                  {Array.from(
                    filteredHosts.reduce((groups, host) => {
                      const pathLabel = getFolderPath(folders, host.folderId)
                      const list = groups.get(pathLabel) ?? []
                      list.push(host)
                      groups.set(pathLabel, list)
                      return groups
                    }, new Map<string, HostRecord[]>())
                  ).map(([folderLabel, groupHosts]) => (
                    <div key={folderLabel}>
                      <div className="flex items-center gap-1.5 px-1.5 py-1 text-[12.5px] font-medium text-[var(--ink-secondary)]">
                        <FolderOpenIcon size={12} className="shrink-0" />
                        <span className="truncate">{folderLabel}</span>
                        <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
                          ({groupHosts.length})
                        </span>
                      </div>
                      <div className="ml-[11px] space-y-0.5 border-l border-[var(--border-hairline)] pl-2.5">
                        {groupHosts.map((host) => {
                          const checked = draftSet.has(host.id)
                          const addr = `${host.username}@${host.hostname}:${host.port}`
                          return (
                            <label
                              key={host.id}
                              className={`relative flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13.5px] transition-colors hover:bg-[var(--bg-hover)] ${
                                checked ? 'bg-[var(--bg-active)]' : ''
                              }`}
                            >
                              <input
                                type={isSingle ? 'radio' : 'checkbox'}
                                name={isSingle ? 'host-picker-single-selection' : undefined}
                                className="peer sr-only"
                                checked={checked}
                                onChange={() => toggleOne(host.id)}
                              />
                              <span
                                aria-hidden="true"
                                className={`inline-flex h-4 w-4 shrink-0 items-center justify-center border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)]/35 ${
                                  isSingle ? 'rounded-full' : 'rounded-[4px]'
                                } ${
                                  checked
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                                    : 'border-[var(--border-control)] bg-[var(--bg-elevated)] text-transparent'
                                }`}
                              >
                                {isSingle ? (
                                  checked && (
                                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-ink)]" />
                                  )
                                ) : (
                                  <CheckIcon size={10} />
                                )}
                              </span>
                              <HostNodeIcon
                                size={13}
                                className="shrink-0 text-[var(--ink-secondary)]"
                              />
                              <span
                                title={host.alias}
                                className="min-w-0 flex-1 truncate whitespace-nowrap font-mono font-medium text-[var(--ink-primary)]"
                              >
                                {host.alias}
                              </span>
                              <span
                                title={addr}
                                className="hidden min-w-0 flex-1 truncate whitespace-nowrap font-mono text-[12.5px] text-[var(--ink-secondary)] @[420px]:block"
                              >
                                {addr}
                              </span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-[var(--border-panel)] bg-[var(--bg-sidebar)]/40 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-8 whitespace-nowrap rounded-lg px-3 text-[13.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >{translate("取消")}</button>
          <button
            type="button"
            onClick={() => onConfirm(draftIds)}
            disabled={isSingle && draftIds.length !== 1}
            className="h-8 whitespace-nowrap rounded-lg bg-[var(--btn-solid-bg)] px-3.5 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {confirmLabel} ({draftIds.length})
          </button>
        </div>
    </Modal>
  )
}
