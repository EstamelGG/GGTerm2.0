import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { DeleteProjectResult } from '@shared/ipc'
import { getHostAccounts } from '@shared/host-utils'
import {
  normalizeProjectCustomCommandName,
  validateProjectCustomCommandName,
  validateProjectCustomCommands
} from '@shared/composer-directives'
import type {
  HostRecord,
  ProjectCustomCommand,
  ProjectRecord
} from '@shared/types'
import {
  CheckIcon,
  CloseIcon,
  CommandTraceIcon,
  EditPencilIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  HostNodeIcon,
  PlusIcon,
  TrashIcon
} from './Icons'
import { MarkdownBlocks } from './MarkdownBlocks'
import { useDismissable } from '../hooks/useDismissable'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'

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
    prompt?: string
    customCommands?: ProjectCustomCommand[]
    localDirs: string[]
    localFiles: string[]
    hostIds: string[]
    hostAccountScope?: Record<string, string[]>
  }) => Promise<void>
  onSave: (
    projectId: string,
    patch: {
      name: string
      prompt?: string
      customCommands?: ProjectCustomCommand[]
      localDirs: string[]
      localFiles: string[]
      hostIds: string[]
      hostAccountScope?: Record<string, string[]>
    }
  ) => Promise<void>
}

type ProjectSettingsTab = 'folders' | 'hosts' | 'prompt' | 'commands'
type PromptEditorMode = 'edit' | 'preview'

interface CustomCommandEditorState {
  originalId: string | null
  id: string
  command: string
  description: string
  prompt: string
}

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
  const [prompt, setPrompt] = useState('')
  const [promptMode, setPromptMode] = useState<PromptEditorMode>('edit')
  const [customCommands, setCustomCommands] = useState<ProjectCustomCommand[]>([])
  const [customCommandEditor, setCustomCommandEditor] =
    useState<CustomCommandEditorState | null>(null)
  const [customCommandTouched, setCustomCommandTouched] = useState({
    name: false,
    prompt: false
  })
  const [localDirs, setLocalDirs] = useState<string[]>([])
  const [localFiles, setLocalFiles] = useState<string[]>([])
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([])
  const [accountScope, setAccountScope] = useState<Record<string, string[]>>({})
  const [activeTab, setActiveTab] = useState<ProjectSettingsTab>('folders')
  const [nameInvalid, setNameInvalid] = useState(false)
  const [nameShaking, setNameShaking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const customCommandNameRef = useRef<HTMLInputElement>(null)
  const customCommandPromptRef = useRef<HTMLTextAreaElement>(null)
  const shakeTimerRef = useRef<number | null>(null)
  const overlayZIndex = useOverlayZIndex(open)
  const customCommandModalZIndex = useOverlayZIndex(open && customCommandEditor !== null)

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
    setPromptMode('edit')
    setNameInvalid(false)
    setNameShaking(false)
    setSaveError(null)
    setDeleteError(null)
    setCustomCommandEditor(null)
    setCustomCommandTouched({ name: false, prompt: false })
    if (project) {
      setName(project.name)
      setPrompt(project.prompt ?? '')
      setCustomCommands((project.customCommands ?? []).map((item) => ({ ...item })))
      setLocalDirs(project.localDirs)
      setLocalFiles(project.localFiles ?? [])
      setSelectedHostIds(project.hostIds)
      setAccountScope(project.hostAccountScope ? { ...project.hostAccountScope } : {})
    } else {
      setName('')
      setPrompt('')
      setCustomCommands([])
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
    open: open && !hostPickerOpen && customCommandEditor === null,
    onDismiss: onClose,
    closeOnOutsideClick: false,
    restoreFocus: true
  })
  useDismissable({
    open: open && customCommandEditor !== null,
    onDismiss: () => {
      setCustomCommandTouched({ name: false, prompt: false })
      setSaveError(null)
      setCustomCommandEditor(null)
    },
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const customCommandValidation = useMemo(() => {
    if (!customCommandEditor) return { name: null, prompt: null }
    const command = normalizeProjectCustomCommandName(customCommandEditor.command)
    const nameError =
      validateProjectCustomCommandName(command) ??
      (customCommands.some(
        (item) =>
          item.id !== customCommandEditor.originalId &&
          normalizeProjectCustomCommandName(item.command) === command
      )
        ? `项目内已存在同名指令：/${command}`
        : null)
    return {
      name: nameError,
      prompt: customCommandEditor.prompt.trim() ? null : '请输入指令提示词'
    }
  }, [customCommandEditor, customCommands])

  const visibleCustomCommandNameError = customCommandTouched.name
    ? customCommandValidation.name
    : null
  const visibleCustomCommandPromptError = customCommandTouched.prompt
    ? customCommandValidation.prompt
    : null

  const selectedHosts = useMemo(() => {
    const byId = new Map(hosts.map((h) => [h.id, h]))
    return selectedHostIds
      .map((id) => byId.get(id))
      .filter((item): item is HostRecord => Boolean(item))
  }, [hosts, selectedHostIds])

  if (!open || overlayZIndex === null) return null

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

  const openAddCustomCommand = () => {
    setCustomCommandTouched({ name: false, prompt: false })
    setSaveError(null)
    setCustomCommandEditor({
      originalId: null,
      id: `pcmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      command: '',
      description: '',
      prompt: ''
    })
  }

  const openEditCustomCommand = (command: ProjectCustomCommand) => {
    setCustomCommandTouched({ name: false, prompt: false })
    setSaveError(null)
    setCustomCommandEditor({
      originalId: command.id,
      id: command.id,
      command: command.command,
      description: command.description ?? '',
      prompt: command.prompt
    })
  }

  const cancelCustomCommandEdit = () => {
    setCustomCommandTouched({ name: false, prompt: false })
    setSaveError(null)
    setCustomCommandEditor(null)
  }

  const commitCustomCommand = () => {
    if (!customCommandEditor) return
    setCustomCommandTouched({ name: true, prompt: true })
    if (customCommandValidation.name) {
      customCommandNameRef.current?.focus()
      return
    }
    if (customCommandValidation.prompt) {
      customCommandPromptRef.current?.focus()
      return
    }
    const command = normalizeProjectCustomCommandName(customCommandEditor.command)
    const prompt = customCommandEditor.prompt.trim()
    const description = customCommandEditor.description.trim()
    const next: ProjectCustomCommand = {
      id: customCommandEditor.originalId ?? customCommandEditor.id,
      command,
      ...(description ? { description } : {}),
      prompt
    }
    setCustomCommands((previous) =>
      customCommandEditor.originalId
        ? previous.map((item) =>
            item.id === customCommandEditor.originalId ? next : item
          )
        : [...previous, next]
    )
    setCustomCommandTouched({ name: false, prompt: false })
    setSaveError(null)
    setCustomCommandEditor(null)
  }

  const removeCustomCommand = (commandId: string) => {
    setCustomCommands((previous) => previous.filter((item) => item.id !== commandId))
    if (customCommandEditor?.originalId === commandId) {
      setCustomCommandEditor(null)
      setCustomCommandTouched({ name: false, prompt: false })
    }
  }

  const handleSubmit = async () => {
    const trimmedName = name.trim()
    if (!trimmedName) {
      triggerNameInvalid()
      return
    }
    if (customCommandEditor) {
      setSaveError('请先保存或取消正在编辑的自定义指令')
      return
    }
    const commandError = validateProjectCustomCommands(customCommands)
    if (commandError) {
      setSaveError(commandError)
      setActiveTab('commands')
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
      prompt: prompt.trim().length > 0 ? prompt : '',
      customCommands: customCommands.map((item) => ({ ...item })),
      localDirs,
      localFiles,
      hostIds: selectedHostIds,
      hostAccountScope: Object.keys(cleanScope).length > 0 ? cleanScope : undefined
    }

    setSaving(true)
    setSaveError(null)
    try {
      if (isCreateMode) {
        await onCreate(payload)
      } else {
        await onSave(project.id, payload)
      }
      onClose()
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存项目失败')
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
    const order: ProjectSettingsTab[] = ['folders', 'hosts', 'prompt', 'commands']
    const currentIndex = order.indexOf(activeTab)
    const delta = event.key === 'ArrowRight' ? 1 : -1
    const nextTab = order[(currentIndex + delta + order.length) % order.length]!
    setActiveTab(nextTab)
    requestAnimationFrame(() => {
      document.getElementById(`project-tab-${nextTab}`)?.focus()
    })
  }

  const hasPrompt = prompt.trim().length > 0

  return createPortal(
    <div
      className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/25 p-4"
      style={{ zIndex: overlayZIndex }}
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
            className="grid shrink-0 grid-cols-4 gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1"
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

            <button
              id="project-tab-prompt"
              type="button"
              role="tab"
              aria-selected={activeTab === 'prompt'}
              aria-controls="project-tabpanel-prompt"
              tabIndex={activeTab === 'prompt' ? 0 : -1}
              onClick={() => setActiveTab('prompt')}
              className={`flex h-8 min-w-0 items-center justify-center gap-2 rounded-lg px-3 text-[13.5px] font-medium transition-colors ${
                activeTab === 'prompt'
                  ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-sm ring-1 ring-[var(--border-hairline)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink-primary)]'
              }`}
            >
              <FileTextIcon
                size={14}
                className={`shrink-0 ${
                  activeTab === 'prompt'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              />
              <span className="truncate">提示词</span>
              {hasPrompt && (
                <span
                  aria-label="已配置项目提示词"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    activeTab === 'prompt'
                      ? 'bg-[var(--accent)]'
                      : 'bg-[var(--ink-secondary)]'
                  }`}
                />
              )}
            </button>

            <button
              id="project-tab-commands"
              type="button"
              role="tab"
              aria-selected={activeTab === 'commands'}
              aria-controls="project-tabpanel-commands"
              tabIndex={activeTab === 'commands' ? 0 : -1}
              onClick={() => setActiveTab('commands')}
              className={`flex h-8 min-w-0 items-center justify-center gap-2 rounded-lg px-2 text-[13.5px] font-medium transition-colors ${
                activeTab === 'commands'
                  ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-sm ring-1 ring-[var(--border-hairline)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink-primary)]'
              }`}
            >
              <CommandTraceIcon
                size={14}
                className={`shrink-0 ${
                  activeTab === 'commands'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              />
              <span className="truncate">指令</span>
              <span
                className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[11.5px] leading-none tabular-nums ${
                  activeTab === 'commands'
                    ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                    : 'bg-[var(--bg-active)] text-[var(--ink-secondary)]'
                }`}
              >
                {customCommands.length}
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
          ) : activeTab === 'hosts' ? (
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
          ) : activeTab === 'prompt' ? (
            <section
              id="project-tabpanel-prompt"
              role="tabpanel"
              aria-labelledby="project-tab-prompt"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
            >
              <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-2.5">
                <div className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setPromptMode('edit')}
                    className={`rounded-md px-2.5 py-0.5 text-[12px] font-medium transition-colors ${
                      promptMode === 'edit'
                        ? 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => setPromptMode('preview')}
                    className={`rounded-md px-2.5 py-0.5 text-[12px] font-medium transition-colors ${
                      promptMode === 'preview'
                        ? 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    预览
                  </button>
                </div>

                <div className="flex items-center gap-2.5 text-[11.5px] text-[var(--ink-secondary)]">
                  <span className="font-mono tabular-nums">
                    {prompt.trim().length} 字符
                  </span>
                  {hasPrompt && (
                    <button
                      type="button"
                      onClick={() => setPrompt('')}
                      className="rounded px-1.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {promptMode === 'edit' ? (
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder={
                    '输入项目级提示词（支持 Markdown），例如：\n- 环境架构与主机分工约定\n- 变更前必须执行的检查步骤\n- 回答格式、语言或禁止操作规范'
                  }
                  spellCheck={false}
                  className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[13px] leading-[1.65] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]/70 focus:outline-none"
                />
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3 text-[13.5px] leading-relaxed text-[var(--ink-primary)]">
                  {hasPrompt ? (
                    <MarkdownBlocks content={prompt} />
                  ) : (
                    <div className="flex h-full min-h-[140px] items-center justify-center text-[13px] text-[var(--ink-secondary)]">
                      暂无项目级提示词，切换到「编辑」输入 Markdown 内容
                    </div>
                  )}
                </div>
              )}

              <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                该项目下所有会话及子代理自动携带此提示词；会话移入自动生效，移出后自动移除。
              </div>
            </section>
          ) : (
            <section
              id="project-tabpanel-commands"
              role="tabpanel"
              aria-labelledby="project-tab-commands"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
            >
              <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-3">
                {customCommands.length === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-2.5 px-6 text-center">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                      <CommandTraceIcon size={18} />
                    </span>
                    <div>
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        暂无自定义指令
                      </div>
                      <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                        添加项目专用指令后，可在输入框中通过 / 指令名快速调用。
                      </div>
                    </div>
                  </div>
                ) : customCommands.length > 0 ? (
                  <div className="space-y-2">
                    {customCommands.map((item) => {
                      const promptPreview = item.prompt.replace(/\s+/g, ' ')
                      return (
                        <div
                          key={item.id}
                          className="flex items-start justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--accent-link)]">
                                /{item.command}
                              </span>
                              {item.description && (
                                <span className="truncate text-[12px] text-[var(--ink-secondary)]">
                                  {item.description}
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-1 truncate text-[12px] text-[var(--ink-secondary)]"
                              title={item.prompt}
                            >
                              {promptPreview}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditCustomCommand(item)}
                              aria-label={`编辑指令 /${item.command}`}
                              title="编辑"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              <EditPencilIcon size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeCustomCommand(item.id)}
                              aria-label={`删除指令 /${item.command}`}
                              title="删除"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err-ink)]"
                            >
                              <TrashIcon size={12} />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                onClick={openAddCustomCommand}
                className="flex h-10 w-full shrink-0 items-center gap-2.5 border-t border-[var(--border-hairline)] px-3 text-left text-[14px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                <PlusIcon size={14} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>添加自定义指令</span>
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
            {saveError ? (
              <span role="alert" className="min-w-0 text-[12px] leading-snug text-[var(--status-err-ink)]">
                {saveError}
              </span>
            ) : deleteError ? (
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
      {customCommandEditor &&
        customCommandModalZIndex !== null &&
        createPortal(
          <div
            className="app-no-drag fixed inset-0 flex items-center justify-center bg-black/35 p-4"
            style={{ zIndex: customCommandModalZIndex }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) cancelCustomCommandEdit()
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="project-command-dialog-title"
              className="@container flex max-h-[min(600px,88dvh)] w-full max-w-[600px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <div className="flex shrink-0 items-center justify-between px-5 pb-3 pt-4">
                <h2
                  id="project-command-dialog-title"
                  className="text-[16px] font-semibold text-[var(--ink-primary)]"
                >
                  {customCommandEditor.originalId ? '编辑自定义指令' : '添加自定义指令'}
                </h2>
                <button
                  type="button"
                  onClick={cancelCustomCommandEdit}
                  aria-label="关闭"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <CloseIcon size={14} />
                </button>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 pb-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="project-command-name"
                    className="block text-[13px] font-medium text-[var(--ink-primary)]"
                  >
                    指令名称
                  </label>
                  <div className="flex items-start gap-2.5">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div
                        className={`flex h-10 items-center overflow-hidden rounded-xl border bg-[var(--bg-canvas)] transition-colors focus-within:ring-2 ${
                          visibleCustomCommandNameError
                            ? 'border-[var(--status-err-dot)] focus-within:ring-[var(--status-err-dot)]/15'
                            : 'border-[var(--border-hairline)] focus-within:border-[var(--accent)] focus-within:ring-[var(--accent)]/20'
                        }`}
                      >
                        <span className="pl-3 font-mono text-[14px] text-[var(--accent-link)]">
                          /
                        </span>
                        <input
                          ref={customCommandNameRef}
                          id="project-command-name"
                          type="text"
                          autoFocus
                          value={customCommandEditor.command}
                          aria-invalid={Boolean(visibleCustomCommandNameError)}
                          aria-describedby={
                            visibleCustomCommandNameError
                              ? 'project-command-name-error'
                              : 'project-command-name-help'
                          }
                          onChange={(event) => {
                            setCustomCommandEditor((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    command: event.target.value
                                      .replace(/^\//, '')
                                      .toLowerCase()
                                  }
                                : prev
                            )
                            setCustomCommandTouched((prev) =>
                              prev.name ? prev : { ...prev, name: true }
                            )
                            setSaveError(null)
                          }}
                          onBlur={() =>
                            setCustomCommandTouched((prev) =>
                              prev.name ? prev : { ...prev, name: true }
                            )
                          }
                          placeholder="deploy_web"
                          spellCheck={false}
                          className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]/60 focus:outline-none"
                        />
                      </div>
                      <div
                        id="project-command-name-help"
                        className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]"
                      >
                        以字母开头，支持字母、数字、下划线和连字符，最多 32 个字符；不可与系统指令重名。
                      </div>
                    </div>
                    <div
                      aria-live="polite"
                      className="flex min-h-10 w-[160px] shrink-0 items-center text-[11.5px] leading-[1.35] text-[var(--ink-secondary)]"
                    >
                      {visibleCustomCommandNameError ? (
                        <span
                          id="project-command-name-error"
                          role="alert"
                          className="text-[var(--status-err-ink)]"
                        >
                          {visibleCustomCommandNameError}
                        </span>
                      ) : (
                        <span className="tabular-nums">
                          {normalizeProjectCustomCommandName(customCommandEditor.command).length}/32
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="project-command-description"
                    className="block text-[13px] font-medium text-[var(--ink-primary)]"
                  >
                    简短说明
                    <span className="ml-1 font-normal text-[var(--ink-secondary)]">
                      （可选）
                    </span>
                  </label>
                  <input
                    id="project-command-description"
                    type="text"
                    value={customCommandEditor.description}
                    maxLength={120}
                    onChange={(event) => {
                      setCustomCommandEditor((prev) =>
                        prev ? { ...prev, description: event.target.value } : prev
                      )
                      setSaveError(null)
                    }}
                    placeholder="显示在 / 指令列表中"
                    className="h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[13.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]/60 focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="project-command-prompt"
                    className="block text-[13px] font-medium text-[var(--ink-primary)]"
                  >
                    指令提示词
                  </label>
                  <div className="flex items-start gap-2.5">
                    <textarea
                      ref={customCommandPromptRef}
                      id="project-command-prompt"
                      value={customCommandEditor.prompt}
                      rows={7}
                      aria-invalid={Boolean(visibleCustomCommandPromptError)}
                      aria-describedby={
                        visibleCustomCommandPromptError
                          ? 'project-command-prompt-error'
                          : undefined
                      }
                      onChange={(event) => {
                        setCustomCommandEditor((prev) =>
                          prev ? { ...prev, prompt: event.target.value } : prev
                        )
                        setCustomCommandTouched((prev) =>
                          prev.prompt ? prev : { ...prev, prompt: true }
                        )
                        setSaveError(null)
                      }}
                      onBlur={() =>
                        setCustomCommandTouched((prev) =>
                          prev.prompt ? prev : { ...prev, prompt: true }
                        )
                      }
                      placeholder="例如：按项目部署流程发布 Web 服务，先检查目标主机现状与变更差异，再执行上传和服务重载，并验证健康状态。"
                      spellCheck={false}
                      className={`min-h-[160px] min-w-0 flex-1 resize-none rounded-xl border bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[13px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]/60 focus:outline-none focus:ring-2 ${
                        visibleCustomCommandPromptError
                          ? 'border-[var(--status-err-dot)] focus:ring-[var(--status-err-dot)]/15'
                          : 'border-[var(--border-hairline)] focus:border-[var(--accent)] focus:ring-[var(--accent)]/20'
                      }`}
                    />
                    <div
                      aria-live="polite"
                      className="min-h-[160px] w-[160px] shrink-0 pt-2.5 text-[11.5px] leading-[1.35] text-[var(--ink-secondary)]"
                    >
                      {visibleCustomCommandPromptError ? (
                        <span
                          id="project-command-prompt-error"
                          role="alert"
                          className="text-[var(--status-err-ink)]"
                        >
                          {visibleCustomCommandPromptError}
                        </span>
                      ) : (
                        <span className="tabular-nums">
                          {customCommandEditor.prompt.length} 字符
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-hairline)] px-5 py-3">
                <button
                  type="button"
                  onClick={cancelCustomCommandEdit}
                  className="h-9 rounded-xl px-3.5 text-[13.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={commitCustomCommand}
                  className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                >
                  保存指令
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>,
    document.body
  )
}
