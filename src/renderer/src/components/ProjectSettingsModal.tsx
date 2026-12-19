import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DeleteProjectResult } from '@shared/ipc'
import { getHostAccounts } from '@shared/host-utils'
import type { HostRecord, ProjectRecord } from '@shared/types'
import {
  CheckIcon,
  CloseIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  HostNodeIcon,
  PlusIcon
} from './Icons'
import { useDismissable } from '../hooks/useDismissable'

interface ProjectSettingsModalProps {
  open: boolean
  project: ProjectRecord | null
  initialLocalDirs?: string[]
  initialLocalFiles?: string[]
  initialHostIds?: string[]
  hosts: HostRecord[]
  hostPickerOpen: boolean
  pendingHostIds: string[] | null
  onConsumePendingHostIds: () => void
  onClose: () => void
  onPickLocalDir: () => Promise<string | null>
  onPickLocalFiles: () => Promise<string[]>
  onOpenHostPickerForProject: (currentHostIds: string[]) => void
  onDelete: (projectId: string) => Promise<DeleteProjectResult>
  projectThreadCount?: number
  onCreate: (input: {
    name: string
    localDirs: string[]
    localFiles: string[]
    hostIds: string[]
    hostAccountScope?: Record<string, string[]>
  }) => Promise<void>
  onSave: (
    projectId: string,
    patch: {
      name: string
      localDirs: string[]
      localFiles: string[]
      hostIds: string[]
      hostAccountScope?: Record<string, string[]>
    }
  ) => Promise<void>
}

type ProjectSettingsTab = 'folders' | 'hosts'

export function ProjectSettingsModal({
  open,
  project,
  initialLocalDirs = [],
  initialLocalFiles = [],
  initialHostIds = [],
  hosts,
  hostPickerOpen,
  pendingHostIds,
  onConsumePendingHostIds,
  onClose,
  onPickLocalDir,
  onPickLocalFiles,
  onOpenHostPickerForProject,
  onDelete,
  projectThreadCount = 0,
  onCreate,
  onSave
}: ProjectSettingsModalProps) {
  const [name, setName] = useState('')
  const [localDirs, setLocalDirs] = useState<string[]>([])
  const [localFiles, setLocalFiles] = useState<string[]>([])
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([])
  const [accountScope, setAccountScope] = useState<Record<string, string[]>>({})
  const [activeTab, setActiveTab] = useState<ProjectSettingsTab>('folders')
  const [nameInvalid, setNameInvalid] = useState(false)
  const [nameShaking, setNameShaking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const shakeTimerRef = useRef<number | null>(null)

  const triggerNameInvalid = () => {
    setNameInvalid(true)
    setNameShaking(false)
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current)
    }
    requestAnimationFrame(() => {
      setNameShaking(true)
      shakeTimerRef.current = window.setTimeout(() => {
        setNameShaking(false)
        shakeTimerRef.current = null
      }, 360)
    })
    nameInputRef.current?.focus()
  }

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setActiveTab('folders')
    setNameInvalid(false)
    setNameShaking(false)
    setDeleteError(null)
    if (project) {
      setName(project.name)
      setLocalDirs(project.localDirs)
      setLocalFiles(project.localFiles ?? [])
      setSelectedHostIds(project.hostIds)
      setAccountScope(project.hostAccountScope ? { ...project.hostAccountScope } : {})
    } else {
      setName('')
      setLocalDirs(initialLocalDirs)
      setLocalFiles(initialLocalFiles)
      setSelectedHostIds(initialHostIds)
      setAccountScope({})
    }
  }, [open, project, initialLocalDirs, initialLocalFiles, initialHostIds])

  useEffect(() => {
    if (pendingHostIds !== null) {
      setSelectedHostIds(pendingHostIds)
      setActiveTab('hosts')
      onConsumePendingHostIds()
    }
  }, [pendingHostIds, onConsumePendingHostIds])

  useDismissable({
    open: open && !hostPickerOpen,
    onDismiss: onClose,
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const selectedHosts = useMemo(() => {
    const byId = new Map(hosts.map((h) => [h.id, h]))
    return selectedHostIds
      .map((id) => byId.get(id))
      .filter((item): item is HostRecord => Boolean(item))
  }, [hosts, selectedHostIds])

  if (!open) return null

  const isCreateMode = project === null

  const toggleHostAccount = (host: HostRecord, accountId: string) => {
    const allIds = getHostAccounts(host).map((a) => a.id)
    const current = accountScope[host.id] && accountScope[host.id]!.length > 0
      ? accountScope[host.id]!
      : allIds
    const exists = current.includes(accountId)
    if (exists && current.length <= 1) return
    const next = exists ? current.filter((id) => id !== accountId) : [...current, accountId]
    setAccountScope((prev) => {
      const copy = { ...prev }
      if (next.length >= allIds.length) {
        delete copy[host.id]
      } else {
        copy[host.id] = next
      }
      return copy
    })
  }

  const handleBrowseDir = async () => {
    const picked = await onPickLocalDir()
    if (picked && !localDirs.includes(picked)) {
      setLocalDirs((prev) => [...prev, picked])
    }
  }

  const handleBrowseFiles = async () => {
    const picked = await onPickLocalFiles()
    if (picked.length === 0) return
    setLocalFiles((prev) => {
      const next = [...prev]
      for (const file of picked) {
        if (file.trim() && !next.includes(file)) next.push(file)
      }
      return next
    })
  }

  const handleSubmit = async () => {
    const trimmedName = name.trim()
    if (!trimmedName) {
      triggerNameInvalid()
      return
    }
    const selectedSet = new Set(selectedHostIds)
    const cleanScope: Record<string, string[]> = {}
    for (const [hostId, ids] of Object.entries(accountScope)) {
      if (selectedSet.has(hostId) && ids.length > 0) {
        cleanScope[hostId] = ids
      }
    }
    const payload = {
      name: trimmedName,
      localDirs,
      localFiles,
      hostIds: selectedHostIds,
      hostAccountScope: Object.keys(cleanScope).length > 0 ? cleanScope : undefined
    }

    setSaving(true)
    try {
      if (isCreateMode) {
        await onCreate(payload)
      } else {
        await onSave(project.id, payload)
      }
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!project) return
    setSaving(true)
    setDeleteError(null)
    try {
      const result = await onDelete(project.id)
      if (!result.deleted) {
        setDeleteError(
          result.reason === 'not-empty'
            ? '项目中仍有会话，无法删除。请先移动或删除其中的会话。'
            : '项目不存在或已被删除。'
        )
        return
      }
      onClose()
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : '删除项目失败')
    } finally {
      setSaving(false)
    }
  }

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const nextTab: ProjectSettingsTab = activeTab === 'folders' ? 'hosts' : 'folders'
    setActiveTab(nextTab)
    requestAnimationFrame(() => {
      document.getElementById(`project-tab-${nextTab}`)?.focus()
    })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-settings-title"
        className="@container flex h-[min(580px,86dvh)] w-full max-w-[600px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pb-3 pt-4">
          <h2
            id="project-settings-title"
            className="text-[17px] font-semibold text-[var(--ink-primary)]"
          >
            {isCreateMode ? '创建项目' : '编辑项目'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 px-5 pb-4">
          <div className="shrink-0 space-y-1.5">
            <label
              htmlFor="project-edit-name"
              className="block text-[13.5px] font-medium text-[var(--ink-primary)]"
            >
              项目名称
              <span className="ml-0.5 text-[var(--status-err-dot)]" aria-hidden="true">
                *
              </span>
            </label>
            <div
              className={`flex h-10 items-center overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] transition-colors focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent)]/20 ${
                nameInvalid ? 'field-invalid' : ''
              } ${nameShaking ? 'field-shake' : ''}`}
            >
              <span className="inline-flex h-full w-10 shrink-0 items-center justify-center border-r border-[var(--border-hairline)] text-[var(--ink-secondary)]">
                <FolderIcon size={15} />
              </span>
              <input
                ref={nameInputRef}
                id="project-edit-name"
                type="text"
                required
                aria-invalid={nameInvalid || undefined}
                autoFocus={isCreateMode}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  if (nameInvalid) setNameInvalid(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleSubmit()
                  }
                }}
                placeholder="输入项目名称"
                className="h-full min-w-0 flex-1 bg-transparent px-3 text-[14.5px] text-[var(--ink-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div
            role="tablist"
            aria-label="项目设置"
            onKeyDown={handleTabListKeyDown}
            className="grid shrink-0 grid-cols-2 gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1"
          >
            <button
              id="project-tab-folders"
              type="button"
              role="tab"
              aria-selected={activeTab === 'folders'}
              aria-controls="project-tabpanel-folders"
              tabIndex={activeTab === 'folders' ? 0 : -1}
              onClick={() => setActiveTab('folders')}
              className={`flex h-8 min-w-0 items-center justify-center gap-2 rounded-lg px-3 text-[13.5px] font-medium transition-colors ${
                activeTab === 'folders'
                  ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-sm ring-1 ring-[var(--border-hairline)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink-primary)]'
              }`}
            >
              <FolderIcon
                size={14}
                className={`shrink-0 ${
                  activeTab === 'folders'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              />
              <span className="truncate">本地资源</span>
              <span
                className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[11.5px] leading-none tabular-nums ${
                  activeTab === 'folders'
                    ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                    : 'bg-[var(--bg-active)] text-[var(--ink-secondary)]'
                }`}
              >
                {localDirs.length + localFiles.length}
              </span>
            </button>

            <button
              id="project-tab-hosts"
              type="button"
              role="tab"
              aria-selected={activeTab === 'hosts'}
              aria-controls="project-tabpanel-hosts"
              tabIndex={activeTab === 'hosts' ? 0 : -1}
              onClick={() => setActiveTab('hosts')}
              className={`flex h-8 min-w-0 items-center justify-center gap-2 rounded-lg px-3 text-[13.5px] font-medium transition-colors ${
                activeTab === 'hosts'
                  ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-sm ring-1 ring-[var(--border-hairline)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink-primary)]'
              }`}
            >
              <HostNodeIcon
                size={14}
                className={`shrink-0 ${
                  activeTab === 'hosts'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              />
              <span className="truncate">远程主机</span>
              <span
                className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[11.5px] leading-none tabular-nums ${
                  activeTab === 'hosts'
                    ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                    : 'bg-[var(--bg-active)] text-[var(--ink-secondary)]'
                }`}
              >
                {selectedHosts.length}
              </span>
            </button>
          </div>

          {activeTab === 'folders' ? (
            <section
              id="project-tabpanel-folders"
              role="tabpanel"
              aria-labelledby="project-tab-folders"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
            >
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {localDirs.length === 0 && localFiles.length === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-2.5 px-6 text-center">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                      <FolderIcon size={18} />
                    </span>
                    <div>
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        暂无本地资源
                      </div>
                      <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                        添加项目关联的本地目录或文件，Agent 只能访问这些已授权资源。
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {localDirs.map((dir) => (
                      <div
                        key={dir}
                        className="flex h-11 items-center justify-between gap-2 px-3 text-[14px]"
                      >
                        <span className="inline-flex min-w-0 items-center gap-2.5 text-[var(--ink-primary)]">
                          <FolderIcon
                            size={15}
                            className="shrink-0 text-[var(--ink-secondary)]"
                          />
                          <span className="truncate font-mono text-[13.5px]" title={dir}>
                            {dir}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setLocalDirs((prev) => prev.filter((d) => d !== dir))}
                          aria-label={`移除 ${dir}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <CloseIcon size={11} />
                        </button>
                      </div>
                    ))}
                    {localFiles.map((file) => (
                      <div
                        key={file}
                        className="flex h-11 items-center justify-between gap-2 px-3 text-[14px]"
                      >
                        <span className="inline-flex min-w-0 items-center gap-2.5 text-[var(--ink-primary)]">
                          <FileTextIcon
                            size={15}
                            className="shrink-0 text-[var(--ink-secondary)]"
                          />
                          <span className="truncate font-mono text-[13.5px]" title={file}>
                            {file}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setLocalFiles((prev) => prev.filter((f) => f !== file))}
                          aria-label={`移除 ${file}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <CloseIcon size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex h-10 w-full shrink-0 divide-x divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={() => void handleBrowseDir()}
                  className="flex min-w-0 flex-1 items-center gap-2 px-3 text-left text-[13.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <FolderPlusIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="truncate">添加文件夹</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleBrowseFiles()}
                  className="flex min-w-0 flex-1 items-center gap-2 px-3 text-left text-[13.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <FileTextIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="truncate">添加本地文件</span>
                </button>
              </div>
            </section>
          ) : (
            <section
              id="project-tabpanel-hosts"
              role="tabpanel"
              aria-labelledby="project-tab-hosts"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
            >
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {selectedHosts.length === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-2.5 px-6 text-center">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                      <HostNodeIcon size={18} />
                    </span>
                    <div>
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        暂无远程主机
                      </div>
                      <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                        选择项目可访问的远程主机，并配置可用账号范围。
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {selectedHosts.map((host) => {
                      const hostAccounts = getHostAccounts(host)
                      const scopedIds = accountScope[host.id]
                      const activeAccountSet = new Set(
                        scopedIds && scopedIds.length > 0
                          ? scopedIds
                          : hostAccounts.map((a) => a.id)
                      )
                      return (
                        <div key={host.id} className="px-3 py-2.5 text-[14px]">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <HostNodeIcon
                                size={14}
                                className="shrink-0 text-[var(--ink-secondary)]"
                              />
                              <span className="truncate font-mono text-[13.5px] text-[var(--ink-primary)]">
                                {host.alias}
                              </span>
                              <span className="truncate font-mono text-[12.5px] text-[var(--ink-secondary)]">
                                {host.hostname}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedHostIds((prev) =>
                                  prev.filter((id) => id !== host.id)
                                )
                              }
                              aria-label={`移除 ${host.alias}`}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              <CloseIcon size={11} />
                            </button>
                          </div>

                          {hostAccounts.length > 1 && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6">
                              {hostAccounts.map((acc) => {
                                const checked = activeAccountSet.has(acc.id)
                                return (
                                  <button
                                    key={acc.id}
                                    type="button"
                                    aria-pressed={checked}
                                    onClick={() => toggleHostAccount(host, acc.id)}
                                    className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[12px] transition-colors ${
                                      checked
                                        ? 'border-[var(--ink-primary)]/30 bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                                        : 'border-[var(--border-hairline)] bg-transparent text-[var(--ink-secondary)] opacity-60 hover:opacity-100'
                                    }`}
                                  >
                                    {checked && <CheckIcon size={10} />}
                                    <span>{acc.username}</span>
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => onOpenHostPickerForProject(selectedHostIds)}
                className="flex h-10 w-full shrink-0 items-center gap-2.5 border-t border-[var(--border-hairline)] px-3 text-left text-[14px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                <PlusIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>选择主机</span>
              </button>
            </section>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between px-5 pb-4 pt-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {!isCreateMode && (
              <button
                type="button"
                disabled={saving || projectThreadCount > 0}
                onClick={() => void handleDelete()}
                title={
                  projectThreadCount > 0
                    ? '仅空项目可删除，请先移动或删除其中的会话'
                    : undefined
                }
                className="h-9 shrink-0 rounded-xl bg-[var(--status-err-bg,rgba(220,38,38,0.1))] px-3.5 text-[14px] font-medium text-[var(--status-err-ink)] transition-colors hover:bg-[var(--status-err-bg-hover,rgba(220,38,38,0.16))] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-[var(--status-err-bg,rgba(220,38,38,0.1))]"
              >
                删除项目
              </button>
            )}
            {deleteError ? (
              <span role="alert" className="min-w-0 text-[12px] leading-snug text-[var(--status-err-ink)]">
                {deleteError}
              </span>
            ) : (
              !isCreateMode &&
              projectThreadCount > 0 && (
                <span className="min-w-0 text-[12px] leading-snug text-[var(--ink-secondary)]">
                  仅空项目可删除
                </span>
              )
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-xl px-3.5 text-[14px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmit()}
              className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-40"
            >
              {isCreateMode ? '创建项目' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
