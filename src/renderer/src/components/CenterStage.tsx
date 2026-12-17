import { useEffect, useMemo, useRef, useState } from 'react'
import {
  FolderOpen,
  Globe,
  Monitor,
  RotateCcw,
  Server,
  ShieldCheck,
  Terminal,
  type LucideIcon
} from 'lucide-react'
import type {
  ApprovalPolicy,
  AuditLogEntry,
  ChatMessage,
  HostRecord,
  MessagePart,
  ModelPreset,
  ProjectRecord,
  ReasoningEffort,
  SendShortcut,
  SubAgentRun,
  ThreadRecord
} from '@shared/types'
import { APPROVAL_POLICY_OPTIONS } from '@shared/approval-policy'
import { getReasoningEffortLabel } from '@shared/reasoning-effort'
import { estimateTextTokens } from '@shared/token-budget'
import {
  ArrowUpIcon,
  BrandMarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  DrawerToggleIcon,
  FolderIcon,
  HostNodeIcon,
  LightbulbPlanIcon,
  PlusIcon,
  PolicyOctagonIcon,
  SidebarToggleIcon,
  SubAgentGlyph,
  TerminalPromptIcon
} from './Icons'
import { ContextCompactionNotice } from './ContextCompactionNotice'
import { MarkdownBlocks } from './MarkdownBlocks'
import { ProcessTrace, type ProcessTraceEntry } from './ProcessTrace'
import { ReasoningTrace } from './ReasoningTrace'
import { ReasoningSlider } from './ReasoningSlider'
import { VirtualMessageList } from './VirtualMessageList'
import { useDismissable } from '../hooks/useDismissable'

interface CenterStageProps {
  activeProject: ProjectRecord | null
  activeThread: ThreadRecord | null
  messages: ChatMessage[]
  hosts: HostRecord[]
  subAgents: SubAgentRun[]
  auditLogs: AuditLogEntry[]
  hasPendingApproval: boolean
  selectedLocalDirs: string[]
  selectedHostIds: string[]
  approvalPolicy: ApprovalPolicy
  models: ModelPreset[]
  selectedModelId: string
  reasoningEffort: ReasoningEffort
  composerDraft: string
  composerFocusSignal: number
  sendShortcut: SendShortcut
  spellCheck: boolean
  showContextUsage: boolean
  sidebarCollapsed: boolean
  drawerCollapsed: boolean
  isSending: boolean
  onExpandSidebar: () => void
  onToggleDrawer: () => void
  onOpenSaveAsProject: () => void
  onComposerDraftChange: (value: string) => void
  onAddLocalDir: (dirPath: string) => void
  onPickLocalDir: () => Promise<string | null>
  onOpenHostPicker: () => void
  onInspectHostMetrics: (hostId: string) => void
  onChangeApprovalPolicy: (policy: ApprovalPolicy) => void
  onChangeModel: (modelId: string) => void
  onChangeReasoningEffort: (effort: ReasoningEffort) => void
  onSendMessage: () => void
  onOpenSubAgentsDrawer: (subAgentId?: string) => void
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenSettings: () => void
  onDecideApproval: (messageId: string, toolCallId: string, decision: 'approve' | 'reject') => void
}

const POLICY_OPTIONS = APPROVAL_POLICY_OPTIONS

const HOME_TIPS: Array<{
  icon: LucideIcon
  title: string
  description: string
  prompt: string
}> = [
  {
    icon: Server,
    title: '主机管理',
    description: '添加、编辑主机，整理地址与分组',
    prompt: '帮我检查所有主机资产，找出配置不完整的主机。'
  },
  {
    icon: ShieldCheck,
    title: '账号与跳板',
    description: '维护登录账号、私钥与多跳链路',
    prompt: '检查现有主机的账号和跳板链配置，指出潜在问题。'
  },
  {
    icon: Terminal,
    title: '执行命令',
    description: '在远端或本机执行命令并查看输出',
    prompt: '查看当前主机的进程、端口和磁盘占用情况。'
  },
  {
    icon: FolderOpen,
    title: '文件管理',
    description: '浏览目录、读取 SFTP 文件、上传下载',
    prompt: '列出当前主机的目录结构，帮我找到最近的日志文件。'
  },
  {
    icon: Globe,
    title: '操作网页',
    description: '打开网页、点击、输入、复制并截图',
    prompt: '打开一个网页并帮我检查页面内容。'
  },
  {
    icon: Monitor,
    title: '资源巡检',
    description: '检查 CPU、内存、磁盘与异常服务',
    prompt: '对所有主机做一次资源巡检，并汇总异常项。'
  }
]

type GroupableProcessPart =
  | Extract<MessagePart, { type: 'execution-badge' }>
  | Extract<MessagePart, { type: 'approval-request' }>

type AssistantBlock =
  | { kind: 'process'; key: string; entries: ProcessTraceEntry[] }
  | { kind: 'part'; key: string; part: MessagePart }

function isGroupableProcessPart(part: MessagePart): part is GroupableProcessPart {
  if (part.type === 'execution-badge') return true
  return (
    part.type === 'approval-request' &&
    (part.status === 'executed' || part.status === 'failed' || part.status === 'rejected')
  )
}

function toProcessEntry(part: GroupableProcessPart): ProcessTraceEntry {
  return part.type === 'execution-badge'
    ? { kind: 'execution', part }
    : { kind: 'approval', part }
}

function groupMessageParts(parts: MessagePart[]): AssistantBlock[] {
  const blocks: AssistantBlock[] = []
  for (const part of parts) {
    if (isGroupableProcessPart(part)) {
      const previous = blocks[blocks.length - 1]
      if (previous?.kind === 'process') {
        previous.entries.push(toProcessEntry(part))
      } else {
        blocks.push({
          kind: 'process',
          key: `process-${part.id}`,
          entries: [toProcessEntry(part)]
        })
      }
      continue
    }
    blocks.push({ kind: 'part', key: part.id, part })
  }
  return blocks
}

function getSubAgentShortStatus(status: SubAgentRun['status']): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'waiting-approval':
      return '待确认'
    case 'completed':
      return '已完成'
    case 'paused':
      return '已暂停'
    case 'failed':
      return '异常'
  }
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}K`
  return String(value)
}

export function CenterStage({
  activeProject,
  activeThread,
  messages,
  hosts,
  subAgents,
  auditLogs,
  hasPendingApproval,
  selectedLocalDirs,
  selectedHostIds,
  approvalPolicy,
  models,
  selectedModelId,
  reasoningEffort,
  composerDraft,
  composerFocusSignal,
  sendShortcut,
  spellCheck,
  showContextUsage,
  sidebarCollapsed,
  drawerCollapsed,
  isSending,
  onExpandSidebar,
  onToggleDrawer,
  onOpenSaveAsProject,
  onComposerDraftChange,
  onAddLocalDir,
  onPickLocalDir,
  onOpenHostPicker,
  onInspectHostMetrics,
  onChangeApprovalPolicy,
  onChangeModel,
  onChangeReasoningEffort,
  onSendMessage,
  onOpenSubAgentsDrawer,
  onOpenAuditDrawer,
  onOpenSettings,
  onDecideApproval
}: CenterStageProps) {
  const [policyPopoverOpen, setPolicyPopoverOpen] = useState(false)
  const [modelPopoverOpen, setModelPopoverOpen] = useState(false)
  const [modelPickerView, setModelPickerView] = useState<'effort' | 'models'>('effort')
  const [modelPreviewIndex, setModelPreviewIndex] = useState<number | null>(null)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [planMode, setPlanMode] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composerAreaRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
  }, [composerDraft])

  const activeProjectId = activeProject?.id ?? null
  const activeThreadId = activeThread?.id ?? null

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [activeProjectId, activeThreadId, composerFocusSignal])

  useDismissable({
    open: plusMenuOpen,
    onDismiss: () => setPlusMenuOpen(false),
    ignoreRefs: [composerAreaRef]
  })
  useDismissable({
    open: policyPopoverOpen,
    onDismiss: () => setPolicyPopoverOpen(false),
    ignoreRefs: [composerAreaRef]
  })
  useDismissable({
    open: modelPopoverOpen,
    onDismiss: () => {
      setModelPopoverOpen(false)
      setModelPickerView('effort')
      setModelPreviewIndex(null)
    },
    ignoreRefs: [composerAreaRef]
  })

  const currentPolicy =
    POLICY_OPTIONS.find((item) => item.value === approvalPolicy) ?? POLICY_OPTIONS[0]!
  const currentModel = models.find((m) => m.id === selectedModelId) ?? models[0]
  const reasoningEfforts = currentModel?.reasoningEfforts ?? []
  const selectedEffortLabel = getReasoningEffortLabel(reasoningEffort)
  const selectedEffortIndex =
    reasoningEffort === 'default'
      ? -1
      : reasoningEfforts.findIndex(
          (effort) => effort.toLowerCase() === reasoningEffort.toLowerCase()
        )
  const hasExplicitEffort = selectedEffortIndex >= 0
  const previewEffort =
    modelPreviewIndex !== null && modelPreviewIndex >= 0
      ? reasoningEfforts[modelPreviewIndex]
      : undefined
  const popoverEffortLabel = previewEffort
    ? getReasoningEffortLabel(previewEffort)
    : selectedEffortLabel
  const popoverEffortKey = previewEffort ?? reasoningEffort
  const popoverHasExplicitEffort = previewEffort !== undefined || hasExplicitEffort
  const showEffortInTrigger = reasoningEfforts.length > 0 || reasoningEffort !== 'default'
  const canSend = composerDraft.trim().length > 0 && !isSending

  const contextUsage = useMemo(() => {
    const windowSize = currentModel?.contextWindow ?? 0
    if (windowSize <= 0) return null
    let used = estimateTextTokens(composerDraft)
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type === 'text') {
          used += estimateTextTokens(part.text)
        } else if (part.type === 'approval-request') {
          used += estimateTextTokens(part.command)
        } else if (part.type === 'subagent-summary') {
          used += estimateTextTokens(part.label)
        } else if (part.type === 'reasoning') {
          used += estimateTextTokens(part.text)
        } else if (part.type === 'context-compaction') {
          used += estimateTextTokens(part.summary ?? '')
        }
      }
    }
    return {
      used,
      windowSize,
      percent:
        used > 0 ? Math.min(100, Math.max(1, Math.round((used / windowSize) * 100))) : 0
    }
  }, [composerDraft, currentModel, messages])

  const threadAudits = activeThread
    ? auditLogs.filter((a) => a.threadId === activeThread.id)
    : []
  const threadSubAgents = activeThread
    ? subAgents.filter((run) => run.threadId === activeThread.id)
    : []

  const handleCopyCommand = (id: string, command: string) => {
    void navigator.clipboard?.writeText(command)
    setCopiedId(id)
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500)
  }

  const handlePickLocalFolder = async () => {
    setPlusMenuOpen(false)
    const picked = await onPickLocalDir()
    if (picked) {
      onAddLocalDir(picked)
    }
  }

  const handleTipClick = (prompt: string) => {
    onComposerDraftChange(prompt)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(prompt.length, prompt.length)
    })
  }

  const headerTitle = activeThread
    ? activeThread.title
    : activeProject
      ? activeProject.name
      : '临时对话'

  const canOfferSaveAsProject = !activeProject

  return (
    <main className="@container flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
      <header className="app-drag-region relative flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-panel)] px-2.5 @[440px]:px-3.5">
        <div className="app-no-drag flex min-w-0 items-center gap-1.5">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={onExpandSidebar}
              aria-label="展开左侧边栏"
              title="展开侧边栏 (⌘B)"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <SidebarToggleIcon size={15} />
            </button>
          )}

          <div className="flex min-w-0 items-center gap-1 px-1 text-[14.5px] font-semibold text-[var(--ink-primary)]">
            {activeProject && activeThread && (
              <span className="hidden shrink-0 font-normal text-[var(--ink-secondary)] @[500px]:inline">
                {activeProject.name} /
              </span>
            )}
            <span className="truncate">{headerTitle}</span>
          </div>

          {canOfferSaveAsProject && (
            <button
              type="button"
              onClick={onOpenSaveAsProject}
              className="inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-2.5 text-[13px] font-medium leading-none text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              存为项目
            </button>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1">
          {drawerCollapsed && (
            <button
              type="button"
              onClick={onToggleDrawer}
              aria-label="展开右侧面板"
              title="展开右侧面板"
              className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <DrawerToggleIcon size={15} />
              {hasPendingApproval && (
                <span
                  aria-label="有待确认步骤"
                  className="absolute right-1 top-1 h-[6px] w-[6px] rounded-full bg-[var(--accent)]"
                />
              )}
            </button>
          )}
        </div>
      </header>

      {messages.length === 0 ? (
        <div className="flex-1 overflow-y-auto px-3.5 @[480px]:px-6">
          <div className="mx-auto flex min-h-full max-w-[700px] flex-col items-center justify-center py-10 text-center">
            <div className="text-[var(--accent)]">
              <BrandMarkIcon size={40} />
            </div>
            <h1 className="mt-3 text-[24px] font-semibold tracking-tight text-[var(--ink-primary)] @[440px]:text-[28px]">
              {activeProject ? activeProject.name : '发生什么事了'}
            </h1>

            <div className="mt-8 w-full max-w-[640px] text-left">
              <div className="mb-2 px-1 text-[12px] font-medium text-[var(--ink-secondary)]">
                常用操作
              </div>
              <div className="grid gap-2 @[520px]:grid-cols-2">
                {HOME_TIPS.map((tip) => {
                  const Icon = tip.icon
                  return (
                    <button
                      key={tip.title}
                      type="button"
                      onClick={() => handleTipClick(tip.prompt)}
                      className="group flex w-full items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)]">
                        <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium leading-snug text-[var(--ink-primary)]">
                          {tip.title}
                        </span>
                        <span className="mt-0.5 block text-[12px] leading-snug text-[var(--ink-secondary)]">
                          {tip.description}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      ) : (
            <VirtualMessageList
              items={messages}
              itemKey={(m) => m.id}
              resetKey={activeThread?.id ?? (activeProject?.id ? `draft:${activeProject.id}` : 'draft:temp')}
              className="min-h-0 flex-1 px-3.5 @[480px]:px-6"
              contentClassName="max-w-[700px]"
              paddingTop={18}
              paddingBottom={28}
              renderItem={(msg) => {
                if (msg.role === 'user') {
                  const text = msg.parts
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n')
                  return (
                    <div key={msg.id} className="history-item flex justify-end pb-4 @[480px]:pb-5">
                      <div className="max-w-[82%] rounded-2xl bg-[var(--bg-bubble)] px-4 py-2 text-[14px] leading-[1.6] text-[var(--ink-primary)]">
                        {text}
                      </div>
                    </div>
                  )
                }

                return (
                  <article key={msg.id} className="history-item space-y-3 pb-4 @[480px]:pb-5">
                  {msg.isStreaming && msg.parts.length === 0 && (
                    <div className="inline-flex items-center gap-2 text-[14px] text-[var(--ink-secondary)]">
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 animate-pulse rounded-full"
                        style={{ backgroundColor: 'var(--accent)' }}
                      />
                      <span>正在思考…</span>
                    </div>
                  )}
                  {groupMessageParts(msg.parts).map((block) => {
                    if (block.kind === 'process') {
                      return (
                        <ProcessTrace
                          key={block.key}
                          entries={block.entries}
                          onOpenAuditDrawer={onOpenAuditDrawer}
                        />
                      )
                    }

                    const { part } = block

                    if (part.type === 'reasoning') {
                      return (
                        <ReasoningTrace
                          key={part.id}
                          text={part.text}
                          isComplete={part.isComplete}
                        />
                      )
                    }

                    if (part.type === 'context-compaction') {
                      return <ContextCompactionNotice key={part.id} part={part} />
                    }

                    if (part.type === 'subagent-summary') {
                      const latestCmd = threadAudits.find((a) => a.category === 'readonly')
                      return (
                        <div key={part.id} className="space-y-1 text-[14px] text-[var(--ink-secondary)]">
                          {latestCmd && (
                            <button
                              type="button"
                              onClick={() => onOpenAuditDrawer(latestCmd.hostId)}
                              className="flex max-w-full items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-[var(--ink-primary)]"
                            >
                              <TerminalPromptIcon size={13} className="shrink-0" />
                              <span className="truncate font-mono text-[13.5px]">
                                已运行 {latestCmd.command}
                              </span>
                            </button>
                          )}

                          {threadSubAgents.map((run, idx) => (
                            <button
                              key={run.id}
                              type="button"
                              onClick={() => onOpenSubAgentsDrawer(run.id)}
                              className="flex max-w-full items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-[var(--ink-primary)]"
                            >
                              <SubAgentGlyph variant={idx} size={13} />
                              <span className="truncate">
                                {run.title} · <span className="font-mono text-[13px]">{run.hostAlias}</span>{' '}
                                ({getSubAgentShortStatus(run.status)})
                              </span>
                            </button>
                          ))}
                        </div>
                      )
                    }

                    if (part.type === 'text') {
                      return (
                        <MarkdownBlocks
                          key={part.id}
                          content={part.text}
                          isStreaming={msg.isStreaming}
                        />
                      )
                    }

                    if (part.type === 'approval-request') {
                      if (part.status === 'approved') {
                        return (
                          <div
                            key={part.id}
                            className="inline-flex items-center gap-2 rounded-lg bg-[var(--bg-subtle)] px-3 py-1.5 text-[13.5px] text-[var(--ink-secondary)]"
                          >
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 animate-pulse rounded-full"
                              style={{ backgroundColor: 'var(--accent)' }}
                            />
                            <span>
                              已批准，正在执行{' '}
                              <code className="font-mono text-[var(--ink-primary)]">
                                {part.command}
                              </code>
                            </span>
                          </div>
                        )
                      }

                      return (
                        <div
                          key={part.id}
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[13.5px]">
                            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: 'var(--accent)' }}
                              />
                              <span>等待确认</span>
                            </span>
                            {part.hostId ? (
                              <button
                                type="button"
                                onClick={() => onInspectHostMetrics(part.hostId)}
                                className="font-mono text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                              >
                                {part.hostAlias}
                              </button>
                            ) : (
                              <span className="font-mono text-[13px] text-[var(--ink-secondary)]">
                                {part.hostAlias}
                              </span>
                            )}
                          </div>

                          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-subtle)] px-3 py-2">
                            <code className="overflow-x-auto font-mono text-[14px] text-[var(--ink-primary)]">
                              {part.command}
                            </code>
                            <button
                              type="button"
                              onClick={() => handleCopyCommand(part.id, part.command)}
                              aria-label="复制待确认命令"
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              {copiedId === part.id ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                            </button>
                          </div>

                          <div className="mt-3 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onDecideApproval(msg.id, part.toolCallId, 'approve')}
                              className="rounded-lg bg-[var(--btn-solid-bg)] px-3 py-1.5 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                            >
                              批准
                            </button>
                            <button
                              type="button"
                              onClick={() => onDecideApproval(msg.id, part.toolCallId, 'reject')}
                              className="rounded-lg bg-[var(--bg-subtle)] px-3 py-1.5 text-[13.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                            >
                              拒绝
                            </button>
                          </div>
                        </div>
                      )
                    }

                    return null
                  })}
                  </article>
                )
              }}
            />
      )}

      {/* Clean Codex floating composer without upper host/folder shelf */}
      <div className="shrink-0 px-3 pb-3 pt-1.5 @[480px]:px-6 @[480px]:pb-4" ref={composerAreaRef}>
        <div className="relative mx-auto max-w-[700px]">
          {plusMenuOpen && (
            <div
              role="menu"
              aria-label="添加上下文与模式"
              className="absolute bottom-[calc(100%+8px)] left-0 z-40 flex w-56 flex-col gap-0.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => void handlePickLocalFolder()}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <FolderIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="font-medium text-[var(--ink-primary)]">文件夹</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusMenuOpen(false)
                  onOpenHostPicker()
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <HostNodeIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="font-medium text-[var(--ink-primary)]">远程主机</span>
              </button>

              <div className="my-1 border-t border-[var(--border-hairline)]" />

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={planMode}
                onClick={() => {
                  setPlanMode((prev) => !prev)
                  setPlusMenuOpen(false)
                }}
                className="flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2.5">
                  <LightbulbPlanIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="font-medium text-[var(--ink-primary)]">计划模式</span>
                </span>
                {planMode && (
                  <CheckIcon size={14} className="shrink-0 text-[var(--accent-link)]" />
                )}
              </button>
            </div>
          )}

          <div
            className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 pb-2.5 pt-3"
            style={{ boxShadow: 'var(--shadow-composer)' }}
          >
            {planMode && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex h-5 items-center gap-1 rounded-md bg-[var(--accent-soft-bg)] px-1.5 text-[12px] font-medium text-[var(--accent-soft-ink)]">
                  <LightbulbPlanIcon size={11} />
                  <span>计划模式</span>
                  <button
                    type="button"
                    onClick={() => setPlanMode(false)}
                    aria-label="关闭计划模式"
                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded hover:bg-black/10"
                  >
                    <CloseIcon size={8} />
                  </button>
                </span>
              </div>
            )}

            <label htmlFor="composer-input" className="sr-only">
              输入运维或部署指令
            </label>
            <textarea
              id="composer-input"
              ref={textareaRef}
              rows={1}
              value={composerDraft}
              spellCheck={spellCheck}
              onChange={(e) => onComposerDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                const modifierPressed = e.metaKey || e.ctrlKey
                const shouldSend =
                  sendShortcut === 'mod-enter' ? modifierPressed : !e.shiftKey
                if (!shouldSend) return
                e.preventDefault()
                if (canSend) onSendMessage()
              }}
              placeholder="随心输入"
              className="max-h-40 min-h-[26px] w-full resize-none bg-transparent text-[15px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:outline-none"
            />

            <div className="mt-2 flex items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setPlusMenuOpen((open) => !open)
                    setPolicyPopoverOpen(false)
                    setModelPopoverOpen(false)
                  }}
                  aria-expanded={plusMenuOpen}
                  aria-label="添加文件夹、远程主机或切换计划模式"
                  title="添加"
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                    plusMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <PlusIcon size={15} />
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setPolicyPopoverOpen((open) => !open)
                      setModelPopoverOpen(false)
                      setPlusMenuOpen(false)
                    }}
                    aria-expanded={policyPopoverOpen}
                    aria-label={`审批策略：${currentPolicy.label}`}
                    title={`审批策略：${currentPolicy.label}`}
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      color:
                        approvalPolicy === 'full-auto'
                          ? 'var(--status-warn-text)'
                          : 'var(--ink-secondary)'
                    }}
                  >
                    <PolicyOctagonIcon size={14} className="shrink-0 @[440px]:hidden" />
                    <span className="hidden @[440px]:inline">{currentPolicy.label}</span>
                    <ChevronDownIcon size={11} className="hidden shrink-0 @[440px]:inline" />
                  </button>

                  {policyPopoverOpen && (
                    <div
                      role="menu"
                      className="absolute bottom-9 left-0 z-30 flex w-72 max-w-[calc(100vw-32px)] flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 @[440px]:w-80"
                      style={{ boxShadow: 'var(--shadow-popover)' }}
                    >
                      {POLICY_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={opt.value === approvalPolicy}
                          onClick={() => {
                            onChangeApprovalPolicy(opt.value)
                            setPolicyPopoverOpen(false)
                          }}
                          className={`block w-full rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                            opt.value === approvalPolicy
                              ? 'bg-[var(--bg-active)]'
                              : 'hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {opt.label}
                          </div>
                          <div className="mt-0.5 text-[12px] leading-snug text-[var(--ink-secondary)]">
                            {opt.hint}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {showContextUsage &&
                  contextUsage &&
                  (messages.length > 0 || composerDraft.trim().length > 0) && (
                    <span
                      title={`上下文约 ${formatTokenCount(contextUsage.used)} / ${formatTokenCount(contextUsage.windowSize)} tokens`}
                      className="hidden h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] tabular-nums @[540px]:inline-flex"
                      style={{
                        color:
                          contextUsage.percent >= 90
                            ? 'var(--status-err-ink)'
                            : contextUsage.percent >= 75
                              ? 'var(--status-warn-text)'
                              : 'var(--ink-secondary)'
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background:
                            contextUsage.percent >= 90
                              ? 'var(--status-err-dot)'
                              : contextUsage.percent >= 75
                                ? 'var(--status-warn-dot)'
                                : 'var(--ink-secondary)'
                        }}
                      />
                      <span>上下文 {contextUsage.percent}%</span>
                    </span>
                  )}
                <div className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setModelPopoverOpen((open) => !open)
                      setModelPickerView('effort')
                      setModelPreviewIndex(null)
                      setPolicyPopoverOpen(false)
                      setPlusMenuOpen(false)
                    }}
                    aria-expanded={modelPopoverOpen}
                    aria-label={`当前模型：${currentModel?.label ?? '模型'}${currentModel?.providerName ? `（${currentModel.providerName}）` : ''}，思维强度：${selectedEffortLabel}`}
                    title={`模型：${currentModel?.label ?? '模型'}${currentModel?.providerName ? ` · ${currentModel.providerName}` : ''} · 思维强度：${selectedEffortLabel}`}
                    className="model-capsule inline-flex h-7 min-w-0 max-w-[260px] shrink items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-medium @[480px]:px-3 @[480px]:text-[13px]"
                  >
                    <span className="min-w-0 truncate">
                      {currentModel?.label ?? '模型'}
                    </span>
                    {currentModel?.providerName && (
                      <span className="hidden min-w-0 truncate font-normal opacity-85 @[560px]:inline">
                        · {currentModel.providerName}
                      </span>
                    )}
                    {showEffortInTrigger && (
                      <span className="shrink-0 text-[var(--ink-secondary)]">
                        {selectedEffortLabel}
                      </span>
                    )}
                  </button>

                  {modelPopoverOpen && (
                    <div
                      role="dialog"
                      aria-label="模型与思维强度"
                      className="absolute bottom-9 right-0 z-30 w-64 max-w-[calc(100vw-32px)] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5"
                      style={{ boxShadow: 'var(--shadow-popover)' }}
                    >
                      {modelPickerView === 'models' ? (
                        <>
                          <div className="flex items-center justify-between">
                            <button
                              type="button"
                              onClick={() => setModelPickerView('effort')}
                              aria-label="返回思维强度"
                              title="返回"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              <ChevronLeftIcon size={12} />
                            </button>
                            <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                              选择模型
                            </span>
                            <span className="h-6 w-6" aria-hidden="true" />
                          </div>

                          <div
                            role="menu"
                            aria-label="可用模型"
                            className="mt-1.5 max-h-60 space-y-0.5 overflow-y-auto pr-0.5"
                          >
                            {models.map((model) => {
                              const active = model.id === selectedModelId
                              const metadata = [model.providerName, model.modelId]
                                .filter(Boolean)
                                .join(' · ')
                              return (
                                <button
                                  key={model.id}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={active}
                                  onClick={() => {
                                    onChangeModel(model.id)
                                    setModelPickerView('effort')
                                    setModelPreviewIndex(null)
                                  }}
                                  className={`flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                                    active
                                      ? 'bg-[var(--bg-active)]'
                                      : 'hover:bg-[var(--bg-hover)]'
                                  }`}
                                >
                                  <span className="min-w-0 flex-1">
                                    <span
                                      className={`block truncate text-[12.5px] leading-tight ${
                                        active
                                          ? 'font-semibold text-[var(--ink-primary)]'
                                          : 'text-[var(--ink-primary)]'
                                      }`}
                                    >
                                      {model.label}
                                    </span>
                                    {metadata && (
                                      <span className="block truncate text-[10.5px] leading-tight text-[var(--ink-secondary)]">
                                        {metadata}
                                      </span>
                                    )}
                                  </span>
                                  {active && (
                                    <CheckIcon
                                      size={12}
                                      className="shrink-0 text-[var(--accent-link)]"
                                    />
                                  )}
                                </button>
                              )
                            })}
                            {models.length === 0 && (
                              <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-3 text-center text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                                {'暂无可用模型，'}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModelPopoverOpen(false)
                                    onOpenSettings()
                                  }}
                                  aria-label="前往设置扫描接口模型"
                                  className="inline rounded-sm font-medium text-[var(--accent-link)] underline-offset-2 transition-colors hover:text-[var(--accent)] hover:underline focus-visible:outline-none focus-visible:underline"
                                >
                                  请先在设置中扫描接口模型
                                </button>
                                {'。'}
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setModelPickerView('models')}
                            title="切换模型"
                            aria-label={`当前模型：${currentModel?.label ?? '未选择模型'}，思维强度：${popoverEffortLabel}，点击切换模型`}
                            className="mx-auto flex w-fit max-w-full flex-col items-center justify-center rounded-lg px-2 py-1 text-center transition-colors hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)]"
                          >
                            <span className="inline-flex h-[22px] items-center justify-center overflow-hidden">
                              <span
                                key={popoverEffortKey}
                                className="reasoning-effort-label text-[16px] font-semibold leading-[22px] tracking-[-0.02em]"
                                style={{
                                  color: popoverHasExplicitEffort
                                    ? 'var(--accent-link)'
                                    : 'var(--ink-primary)'
                                }}
                              >
                                {popoverEffortLabel}
                              </span>
                            </span>
                            <span className="mt-0.5 flex min-w-0 max-w-full items-center justify-center gap-1 text-[12.5px] font-semibold leading-[18px] text-[var(--ink-secondary)]">
                              <span
                                className={
                                  currentModel?.providerName
                                    ? 'max-w-[calc(100%-20px)] shrink-0 truncate'
                                    : 'min-w-0 truncate'
                                }
                              >
                                {currentModel?.label ?? '未选择模型'}
                              </span>
                              {currentModel?.providerName && (
                                <span className="min-w-0 truncate opacity-80">
                                  · {currentModel.providerName}
                                </span>
                              )}
                              <ChevronRightIcon
                                size={12}
                                className="shrink-0 opacity-80"
                              />
                            </span>
                          </button>

                          {reasoningEfforts.length > 0 ? (
                            <div className="mt-1.5 flex items-center gap-1">
                              <ReasoningSlider
                                efforts={reasoningEfforts}
                                selectedIndex={hasExplicitEffort ? selectedEffortIndex : -1}
                                selectedLabel={selectedEffortLabel}
                                onSelect={onChangeReasoningEffort}
                                onPreviewChange={setModelPreviewIndex}
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  setModelPreviewIndex(null)
                                  onChangeReasoningEffort('default')
                                }}
                                aria-label="恢复默认思维强度"
                                aria-pressed={!popoverHasExplicitEffort}
                                title="恢复默认（由服务端决定）"
                                className="reasoning-default-button"
                              >
                                <RotateCcw size={14} strokeWidth={1.9} aria-hidden="true" />
                              </button>
                            </div>
                          ) : (
                            <div className="mt-2 rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                              当前模型未提供思维强度可选项，将使用服务端默认值。
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={onSendMessage}
                  disabled={!canSend}
                  aria-label="发送消息"
                  title={
                    sendShortcut === 'mod-enter'
                      ? '发送 (Ctrl/⌘ + Enter)'
                      : '发送 (Enter)'
                  }
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:bg-[var(--bg-hover)] disabled:text-[var(--ink-secondary)]"
                >
                  <ArrowUpIcon size={14} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}
