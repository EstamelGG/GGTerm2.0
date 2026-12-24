import { getLanguage, translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type ReactNode
} from 'react'
import {
  Activity,
  AtSign,
  FolderOpen,
  FolderPlus,
  Globe,
  Lightbulb,
  ListPlus,
  Minimize2,
  Rocket,
  RotateCcw,
  Server,
  ServerCog,
  Sparkles,
  Target,
  type LucideIcon
} from 'lucide-react'
import { isSubAgentActive, SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
import type {
  ApprovalPolicy,
  AuditLogEntry,
  ChatMessage,
  DrawerTab,
  HostFolder,
  HostRecord,
  ImageAttachmentInput,
  MessagePart,
  ModelPreset,
  PendingMessage,
  PendingMessageAction,
  ProjectCustomCommand,
  ProjectRecord,
  ReasoningEffort,
  SendShortcut,
  SubAgentRun,
  ThreadRecord
} from '@shared/types'
import { APPROVAL_POLICY_OPTIONS } from '@shared/approval-policy'
import { AUTO_COMPACTION_WARNING_RATIO } from '@shared/context-window'
import type {
  ComposerPredictCancelInput,
  ComposerPredictInput,
  ComposerPredictResult,
  ContextUsageProfile,
  SecretResponsePayload,
  SecretResponseResult,
  UserChoiceResponsePayload,
  UserChoiceResponseResult
} from '@shared/ipc'
import {
  getReasoningEffortColor,
  getReasoningEffortLabel
} from '@shared/reasoning-effort'
import { isUserStoppedAssistantMessage } from '@shared/streaming'
import { estimateTextTokens } from '@shared/token-budget'
import {
  applyAutocompleteInsertion,
  expandDraftUrlMentions,
  filterSlashCommands,
  formatFallbackUrlTitle,
  getMentionCandidates,
  getMentionTrigger,
  getSlashTrigger,
  groupSlashCommands,
  HOME_SLASH_COMMAND_IDS,
  parseComposerInput,
  parseStandaloneUrl,
  sanitizeUrlMentionTitle,
  SLASH_COMMANDS,
  type BuiltinSlashCommandId,
  type ComposerMode,
  type DraftUrlMention,
  type MentionCandidate,
  type ResolvedMention,
  type SlashCommandDef
} from '@shared/composer-directives'
import {
  ActivityRingIcon,
  ArrowUpIcon,
  BrandMarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EditPencilIcon,
  FileTextIcon,
  FolderIcon,
  HostNodeIcon,
  LightbulbPlanIcon,
  PaperclipIcon,
  PlayIcon,
  PlusIcon,
  PolicyOctagonIcon,
  SubAgentGlyph,
  TargetGoalIcon
} from './Icons'
import { renderComposerBackdrop } from './ComposerBackdrop'
import { ConversationScrollbar } from './ConversationScrollbar'
import { ImageLightbox, type ImageLightboxSource } from './ImageLightbox'
import { MarkdownBlocks } from './MarkdownBlocks'
import { ModelChangeNotice } from './ModelChangeNotice'
import { DrawerExpandButton, SidebarExpandButton } from './PaneToggleButtons'
import { PendingApprovalPanel, type PendingApprovalItem } from './PendingApprovalPanel'
import { ReasoningSlider } from './ReasoningSlider'
import { SessionSummaryButton } from './SessionSummaryButton'
import { AiDebugTool } from './AiDebugTool'
import { TaskActivity } from './TaskActivity'
import { UserChoiceCard } from './UserChoiceCard'
import { SecretPromptPanel, SecretRequestCard } from './SecretRequest'
import { VirtualMessageList } from './VirtualMessageList'
import { useDismissable } from '../hooks/useDismissable'
import { getBridge } from '../state/bridge'
import {
  fileToImageAttachment,
  MAX_IMAGE_ATTACHMENTS
} from '../utils/image-attachments'
import { buildConversationTurns } from '../utils/conversation-turns'
import { continueOrderedList } from '../utils/composer-list-continuation'
import { createComposerPredictionRequestId } from '../utils/composer-prediction'
import { formatHostAlias } from '../utils/host-alias'

interface CenterStageProps {
  activeProject: ProjectRecord | null
  activeThread: ThreadRecord | null
  messages: ChatMessage[]
  contextUsageProfile: ContextUsageProfile | null
  integratedTitleBar: boolean
  enteringMessageId?: string | null
  hosts: HostRecord[]
  folders: HostFolder[]
  sessionTabs: DrawerTab[]
  subAgents: SubAgentRun[]
  auditLogs: AuditLogEntry[]
  hasPendingApproval: boolean
  selectedLocalDirs: string[]
  selectedLocalFiles: string[]
  selectedHostIds: string[]
  approvalPolicy: ApprovalPolicy
  models: ModelPreset[]
  selectionChanges?: ThreadRecord['modelChanges']
  selectedModelId: string
  reasoningEffort: ReasoningEffort
  composerDraft: string
  composerFocusSignal: number
  sendShortcut: SendShortcut
  spellCheck: boolean
  showContextUsage: boolean
  sidebarCollapsed: boolean
  drawerCollapsed: boolean
  hasUnseenDrawerTab?: boolean
  hasActiveLocalShell?: boolean
  hasActiveBackgroundTasks?: boolean
  isSending: boolean
  onStopExecution: () => Promise<{ ok?: boolean } | void> | void
  onResumeExecution: (activeModes?: ComposerMode[]) => Promise<void> | void
  onExpandSidebar: () => void
  onToggleDrawer: () => void
  onOpenSaveAsProject: () => void
  onComposerDraftChange: (value: string) => void
  onAddLocalDir: (dirPath: string) => void
  onAddLocalFiles: (filePaths: string[]) => void
  onAddLocalResources: (dirs: string[], files: string[]) => void
  onPickLocalDir: () => Promise<string | null>
  onPickLocalFiles: () => Promise<string[]>
  onOpenHostPicker: (onConfirmed?: (pickedAliases: string[]) => void) => void
  onFetchUrlTitle: (url: string) => Promise<{ ok: boolean; url: string; title: string }>
  onOpenUrl: (url: string) => void
  onOpenHostShell: (hostId: string) => void
  onChangeApprovalPolicy: (policy: ApprovalPolicy) => void
  onChangeModel: (modelId: string) => void
  onChangeReasoningEffort: (effort: ReasoningEffort) => void
  pendingMessages?: PendingMessage[]
  onPendingAction: (id: string, action: PendingMessageAction, content?: string) => void
  onSendMessage: (
    contentOverride?: string,
    activeModes?: ComposerMode[],
    images?: ImageAttachmentInput[],
    editMessageId?: string,
    mode?: 'steer' | 'queue'
  ) => void
  onOpenSubAgentsDrawer: (subAgentId?: string) => void
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenAuditEntry: (entryId: string) => void
  onOpenExecSessionView: (sessionId: string) => void
  onOpenSettings: () => void
  onDecideApprovals: (
    items: Array<{ messageId: string; toolCallId: string }>,
    decision: 'approve' | 'reject',
    rejectionReason?: string
  ) => Promise<void> | void
  onRespondUserChoice: (
    messageId: string,
    toolCallId: string,
    payload: UserChoiceResponsePayload
  ) => Promise<UserChoiceResponseResult>
  onRespondSecret: (
    messageId: string,
    toolCallId: string,
    payload: SecretResponsePayload
  ) => Promise<SecretResponseResult>
  onPredictComposer: (input: ComposerPredictInput) => Promise<ComposerPredictResult>
  onCancelComposerPrediction?: (
    input: ComposerPredictCancelInput
  ) => Promise<{ ok: boolean }> | void
  execSessionViewerId?: string | null
}

const POLICY_OPTIONS = APPROVAL_POLICY_OPTIONS

const COMMAND_ICONS: Record<BuiltinSlashCommandId, LucideIcon> = {
  host: Server,
  inspect: Activity,
  deploy: Rocket,
  files: FolderOpen,
  web: Globe,
  plan: Lightbulb,
  goal: Target,
  compact: Minimize2
}

function getCommandIcon(id: SlashCommandDef['id']): LucideIcon {
  if (id.startsWith('project:')) return Sparkles
  return COMMAND_ICONS[id as BuiltinSlashCommandId] ?? Sparkles
}

const HOME_COMMANDS = HOME_SLASH_COMMAND_IDS.map(
  (id) => SLASH_COMMANDS.find((c) => c.id === id)!
).filter(Boolean)

function makeUniqueUrlTitle(
  baseTitle: string,
  url: string,
  existing: readonly DraftUrlMention[]
): string {
  const existingSameUrl = existing.find((item) => item.url === url && item.title === baseTitle)
  if (existingSameUrl) return baseTitle
  const taken = new Set(existing.filter((item) => item.url !== url).map((item) => item.title))
  if (!taken.has(baseTitle)) return baseTitle
  let index = 2
  while (taken.has(`${baseTitle} ${index}`)) {
    index += 1
  }
  return `${baseTitle} ${index}`
}

function renderHighlightedUserMessage(
  text: string,
  hosts: readonly HostRecord[],
  localDirs: readonly string[],
  localFiles: readonly string[],
  onOpenHostShell: (hostId: string) => void,
  keyPrefix = 'user',
  projectCommands: readonly ProjectCustomCommand[] = []
): ReactNode {
  const parsed = parseComposerInput(
    text,
    hosts,
    localDirs,
    [],
    [],
    localFiles,
    projectCommands
  )
  const spans: Array<
    | { start: number; end: number; kind: 'command'; title: string }
    | {
        start: number
        end: number
        kind: 'mention'
        mention: Exclude<ResolvedMention, { kind: 'url' }>
      }
  > = []

  if (parsed.commandSpan && parsed.slashCommand) {
    spans.push({
      start: parsed.commandSpan.start,
      end: parsed.commandSpan.end,
      kind: 'command',
      title: translate(parsed.slashCommand.title)
    })
  }
  for (const mention of parsed.mentions) {
    if (mention.kind === 'url') continue
    spans.push({
      start: mention.start,
      end: mention.end,
      kind: 'mention',
      mention
    })
  }

  if (spans.length === 0) return text
  spans.sort((a, b) => a.start - b.start)

  const nodes: ReactNode[] = []
  let cursor = 0
  spans.forEach((span, idx) => {
    if (span.start < cursor) return
    if (span.start > cursor) {
      nodes.push(text.slice(cursor, span.start))
    }
    const rawSlice = text.slice(span.start, span.end)
    if (span.kind === 'command') {
      nodes.push(
        <span
          key={`${keyPrefix}-cmd-${idx}`}
          title={span.title}
          className="rounded-[5px] bg-[var(--accent-soft-bg)] px-1 py-0.5 font-medium text-[var(--accent-soft-ink)]"
        >
          {rawSlice}
        </span>
      )
    } else if (span.mention.kind === 'host') {
      const m = span.mention
      nodes.push(
        <span
          key={`${keyPrefix}-mention-${idx}`}
          role="button"
          tabIndex={0}
          onClick={() => {
            if (window.getSelection()?.toString()) return
            onOpenHostShell(m.hostId)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onOpenHostShell(m.hostId)
            }
          }}
          title={`${m.alias} (${m.hostname}:${m.port})`}
          className="cursor-pointer select-text rounded-[5px] bg-[var(--accent-soft-bg)] px-1 py-0.5 font-medium text-[var(--accent-soft-ink)] transition-opacity hover:opacity-85"
        >
          {rawSlice}
        </span>
      )
    } else {
      const title =
        span.mention.kind === 'adhoc-host'
          ? translate("未保存主机：{0}{1}", { 0: span.mention.hostname, 1: span.mention.port ? `:${span.mention.port}` : '' })
          : span.mention.path
      nodes.push(
        <span
          key={`${keyPrefix}-mention-${idx}`}
          title={title}
          className="rounded-[5px] bg-[var(--accent-soft-bg)] px-1 py-0.5 font-medium text-[var(--accent-soft-ink)]"
        >
          {rawSlice}
        </span>
      )
    }
    cursor = span.end
  })

  if (cursor < text.length) {
    nodes.push(text.slice(cursor))
  }
  return nodes
}

const CONTEXT_RING_RADIUS = 5
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS
const AUTO_COMPACTION_WARNING_PERCENT = Math.ceil(AUTO_COMPACTION_WARNING_RATIO * 100)

function formatCompactTokenCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  }
  if (value >= 100_000) {
    return `${Math.round(value / 1000)}K`
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}K`
  }
  return String(value)
}

function formatContextShare(tokens: number, totalUsed: number): string {
  if (tokens <= 0 || totalUsed <= 0) return '0%'
  const percent = (tokens / totalUsed) * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

function formatMessageTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const time = date.toLocaleTimeString(getLanguage(), {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  if (sameDay) return time
  if (date.getFullYear() === now.getFullYear()) {
    return translate("{0}月{1}日 {2}", { 0: date.getMonth() + 1, 1: date.getDate(), 2: time })
  }
  return translate("{0}年{1}月{2}日 {3}", { 0: date.getFullYear(), 1: date.getMonth() + 1, 2: date.getDate(), 3: time })
}

function formatMessageFullTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(getLanguage(), { hour12: false })
}

export function CenterStage({
  activeProject,
  activeThread,
  messages,
  contextUsageProfile,
  integratedTitleBar,
  enteringMessageId = null,
  hosts,
  folders,
  sessionTabs,
  subAgents,
  auditLogs,
  hasPendingApproval,
  selectedLocalDirs,
  selectedLocalFiles,
  selectedHostIds,
  approvalPolicy,
  models,
  selectionChanges,
  selectedModelId,
  reasoningEffort,
  composerDraft,
  composerFocusSignal,
  sendShortcut,
  spellCheck,
  showContextUsage,
  sidebarCollapsed,
  drawerCollapsed,
  hasUnseenDrawerTab = false,
  hasActiveLocalShell = false,
  hasActiveBackgroundTasks = false,
  isSending,
  onStopExecution,
  onResumeExecution,
  onExpandSidebar,
  onToggleDrawer,
  onOpenSaveAsProject,
  onComposerDraftChange,
  onAddLocalDir,
  onAddLocalFiles,
  onAddLocalResources,
  onPickLocalDir,
  onPickLocalFiles,
  onOpenHostPicker,
  onFetchUrlTitle,
  onOpenUrl,
  onOpenHostShell,
  onChangeApprovalPolicy,
  onChangeModel,
  onChangeReasoningEffort,
  pendingMessages = [],
  onPendingAction,
  onSendMessage,
  onOpenSubAgentsDrawer,
  onOpenAuditDrawer,
  onOpenAuditEntry,
  onOpenExecSessionView,
  onOpenSettings,
  onDecideApprovals,
  onRespondUserChoice,
  onRespondSecret,
  onPredictComposer,
  onCancelComposerPrediction
}: CenterStageProps) {
  const { language } = useI18n()
  const [policyPopoverOpen, setPolicyPopoverOpen] = useState(false)
  const [modelPopoverOpen, setModelPopoverOpen] = useState(false)
  const [modelPickerView, setModelPickerView] = useState<'effort' | 'models'>('effort')
  const [modelPreviewIndex, setModelPreviewIndex] = useState<number | null>(null)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [planMode, setPlanMode] = useState(false)
  const [goalMode, setGoalMode] = useState(false)
  const [caretPos, setCaretPos] = useState(0)
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [draftUrlMentions, setDraftUrlMentions] = useState<DraftUrlMention[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [editingMessage, setEditingMessage] = useState<{
    threadId: string
    messageId: string
    previousDraft: string
    previousImages: ImageAttachmentInput[]
    previousUrlMentions: DraftUrlMention[]
  } | null>(null)
  const [imagePreview, setImagePreview] = useState<ImageLightboxSource | null>(null)
  const [decidingToolCalls, setDecidingToolCalls] = useState<Set<string>>(() => new Set())
  const [pendingImages, setPendingImages] = useState<ImageAttachmentInput[]>([])
  const [imageError, setImageError] = useState<string | null>(null)
  const [isFileDragActive, setIsFileDragActive] = useState(false)
  const [replyPrediction, setReplyPrediction] = useState<{
    key: string
    text: string
  } | null>(null)
  const [predictionDismissedKey, setPredictionDismissedKey] = useState<string | null>(null)
  const [predictionLoading, setPredictionLoading] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [pinToBottomSignal, setPinToBottomSignal] = useState(0)
  const [editingPendingId, setEditingPendingId] = useState<string | null>(null)
  const [pendingEditDraft, setPendingEditDraft] = useState('')

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pendingEditInputRef = useRef<HTMLTextAreaElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const composerAreaRef = useRef<HTMLDivElement>(null)
  const modelPopoverRef = useRef<HTMLDivElement>(null)
  const copiedResetTimerRef = useRef<number | null>(null)
  const composerDraftRef = useRef(composerDraft)
  composerDraftRef.current = composerDraft
  const fileDragDepthRef = useRef(0)
  const draftUrlMentionsRef = useRef(draftUrlMentions)
  draftUrlMentionsRef.current = draftUrlMentions
  const onPredictComposerRef = useRef(onPredictComposer)
  onPredictComposerRef.current = onPredictComposer
  const onCancelComposerPredictionRef = useRef(onCancelComposerPrediction)
  onCancelComposerPredictionRef.current = onCancelComposerPrediction

  useEffect(() => {
    return () => {
      if (copiedResetTimerRef.current !== null) {
        window.clearTimeout(copiedResetTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!editingPendingId) return
    if (!pendingMessages.some((item) => item.id === editingPendingId)) {
      setEditingPendingId(null)
      setPendingEditDraft('')
    }
  }, [editingPendingId, pendingMessages])

  useEffect(() => {
    if (!editingPendingId) return
    const input = pendingEditInputRef.current
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [editingPendingId])

  const startPendingEdit = (item: PendingMessage) => {
    setEditingPendingId(item.id)
    setPendingEditDraft(item.content)
  }

  const cancelPendingEdit = () => {
    setEditingPendingId(null)
    setPendingEditDraft('')
  }

  const savePendingEdit = (id: string) => {
    const trimmed = pendingEditDraft.trim()
    if (!trimmed) return
    onPendingAction(id, 'edit', trimmed)
    cancelPendingEdit()
  }

  const lastChatMessage = messages[messages.length - 1]
  const latestUserMessage = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message?.role === 'user') return message
    }
    return null
  }, [messages])
  const lastAssistantMessage =
    lastChatMessage?.role === 'assistant' ? lastChatMessage : null
  const lastAssistantText = lastAssistantMessage
    ? lastAssistantMessage.parts
        .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text.trim())
        .filter(Boolean)
        .join('\n')
    : ''
  const followStreamingSignal = useMemo(() => {
    if (!lastAssistantMessage?.isStreaming) return ''
    return lastAssistantMessage.parts
      .map((part) => {
        if (part.type === 'topology' || part.type === 'chart') return ''
        if (part.type === 'text' || part.type === 'reasoning') {
          return `${part.type}:${part.id}:${part.text.length}:${part.type === 'reasoning' ? Number(part.isComplete) : 0}`
        }
        if (part.type === 'execution-badge') {
          return `${part.type}:${part.id}:${part.status}:${part.liveOutput?.length ?? 0}`
        }
        if (part.type === 'approval-request') {
          return `${part.type}:${part.id}:${part.status}`
        }
        return `${part.type}:${part.id}`
      })
      .filter(Boolean)
      .join('|')
  }, [lastAssistantMessage])
  const hasActiveSubAgent = subAgents.some(isSubAgentActive)
  const predictionContextKey =
    activeThread?.id &&
    lastAssistantMessage &&
    !lastAssistantMessage.isStreaming &&
    !isSending &&
    !hasActiveSubAgent &&
    !hasPendingApproval &&
    lastAssistantText.length > 0 &&
    lastAssistantMessage.status !== 'failed'
      ? `${activeThread.id}:${lastAssistantMessage.id}:${lastAssistantText.length}:${lastAssistantMessage.parts.length}:${lastAssistantMessage.completedAt ?? 0}:${selectedModelId}:${reasoningEffort}`
      : null

  useEffect(() => {
    if (!composerDraft && draftUrlMentionsRef.current.length > 0) {
      setDraftUrlMentions([])
    }
  }, [composerDraft])
  const slashListRef = useRef<HTMLDivElement>(null)
  const mentionListRef = useRef<HTMLDivElement>(null)

  const syncComposerTextarea = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
    if (backdropRef.current) {
      backdropRef.current.scrollTop = el.scrollTop
    }
  }, [])

  useLayoutEffect(() => {
    syncComposerTextarea()
  }, [composerDraft, syncComposerTextarea])

  const effectiveCaret = Math.min(caretPos, composerDraft.length)
  const slashTrigger = useMemo(
    () => getSlashTrigger(composerDraft, effectiveCaret),
    [composerDraft, effectiveCaret]
  )
  const mentionTrigger = useMemo(
    () => (slashTrigger ? null : getMentionTrigger(composerDraft, effectiveCaret)),
    [composerDraft, effectiveCaret, slashTrigger]
  )

  const slashQuery = slashTrigger?.query ?? null
  const mentionQuery = mentionTrigger?.query ?? null

  useEffect(() => {
    setSlashIndex(0)
    setSlashDismissed(false)
  }, [slashQuery])

  useEffect(() => {
    setMentionIndex(0)
    setMentionDismissed(false)
  }, [mentionQuery])

  const slashMatches = useMemo(
    () =>
      slashTrigger !== null
        ? filterSlashCommands(slashTrigger.query, activeProject?.customCommands)
        : [],
    [slashTrigger, activeProject?.customCommands, language]
  )
  const slashGroups = useMemo(() => {
    let optionIndex = 0
    return groupSlashCommands(slashMatches).map((group) => ({
      ...group,
      items: group.commands.map((command) => ({
        command,
        optionIndex: optionIndex++
      }))
    }))
  }, [slashMatches, language])
  const mentionMatches = useMemo(
    () =>
      mentionTrigger !== null
        ? getMentionCandidates(
            mentionTrigger.query,
            hosts,
            selectedLocalDirs,
            selectedHostIds,
            selectedLocalFiles,
            folders
          )
        : [],
    [
      mentionTrigger,
      hosts,
      selectedLocalDirs,
      selectedLocalFiles,
      selectedHostIds,
      folders,
      language
    ]
  )

  const slashMenuOpen = slashTrigger !== null && !slashDismissed && slashMatches.length > 0
  const mentionMenuOpen =
    !slashMenuOpen && mentionTrigger !== null && !mentionDismissed && mentionMatches.length > 0
  const safeSlashIndex = slashMatches.length > 0 ? Math.min(slashIndex, slashMatches.length - 1) : 0
  const safeMentionIndex =
    mentionMatches.length > 0 ? Math.min(mentionIndex, mentionMatches.length - 1) : 0

  useEffect(() => {
    if (!slashMenuOpen) return
    const item = slashListRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${safeSlashIndex}"]`
    )
    item?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [slashMenuOpen, safeSlashIndex])

  useEffect(() => {
    if (!mentionMenuOpen) return
    const item = mentionListRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${safeMentionIndex}"]`
    )
    item?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [mentionMenuOpen, safeMentionIndex])

  useEffect(() => {
    if (!predictionContextKey || !activeThread?.id) {
      setPredictionLoading(false)
      return
    }
    if (predictionDismissedKey === predictionContextKey) {
      setPredictionLoading(false)
      return
    }
    let cancelled = false
    let requestStarted = false
    let settled = false
    const requestId = createComposerPredictionRequestId()
    const timer = window.setTimeout(() => {
      if (cancelled) return
      requestStarted = true
      setPredictionLoading(true)
      void onPredictComposerRef
        .current({ threadId: activeThread.id, requestId })
        .then((result) => {
          if (cancelled) return
          setPredictionLoading(false)
          const suggestion = result.ok ? result.suggestion?.trim() : ''
          if (suggestion) {
            setReplyPrediction({ key: predictionContextKey, text: suggestion })
          } else {
            setReplyPrediction((prev) => (prev?.key === predictionContextKey ? null : prev))
          }
        })
        .catch(() => {
          if (!cancelled) setPredictionLoading(false)
        })
        .finally(() => {
          settled = true
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      setPredictionLoading(false)
      if (requestStarted && !settled) {
        void onCancelComposerPredictionRef.current?.({ requestId })
      }
    }
  }, [
    predictionContextKey,
    predictionDismissedKey,
    activeThread?.id,
    reasoningEffort,
    selectedModelId
  ])

  const visiblePrediction =
    replyPrediction &&
    predictionContextKey &&
    replyPrediction.key === predictionContextKey &&
    composerDraft.length === 0 &&
    pendingImages.length === 0 &&
    !slashMenuOpen &&
    !mentionMenuOpen &&
    !isSending
      ? replyPrediction.text
      : null
  const showPredictionLoading =
    predictionLoading &&
    composerDraft.length === 0 &&
    pendingImages.length === 0 &&
    !slashMenuOpen &&
    !mentionMenuOpen &&
    !isSending &&
    !visiblePrediction

  const activeModes = useMemo<ComposerMode[]>(() => {
    const list: ComposerMode[] = []
    if (planMode) list.push('plan')
    if (goalMode) list.push('goal')
    return list
  }, [planMode, goalMode])

  const parsedDraft = useMemo(
    () =>
      parseComposerInput(
        composerDraft,
        hosts,
        selectedLocalDirs,
        activeModes,
        draftUrlMentions,
        selectedLocalFiles,
        activeProject?.customCommands ?? []
      ),
    [
      composerDraft,
      hosts,
      selectedLocalDirs,
      selectedLocalFiles,
      activeModes,
      draftUrlMentions,
      activeProject?.customCommands
    ]
  )

  const activeProjectId = activeProject?.id ?? null
  const activeThreadId = activeThread?.id ?? null

  useEffect(() => {
    setPendingImages([])
    setImageError(null)
  }, [activeProjectId, activeThreadId])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!document.hasFocus()) return
      if (
        composerFocusSignal === 0 &&
        document.activeElement &&
        document.activeElement !== document.body
      ) {
        return
      }
      const el = textareaRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      const end = el.value.length
      el.setSelectionRange(end, end)
      setCaretPos(end)
    })
    return () => cancelAnimationFrame(frame)
  }, [composerFocusSignal])

  useDismissable({
    open: slashMenuOpen,
    onDismiss: () => setSlashDismissed(true),
    ignoreRefs: [composerAreaRef]
  })
  useDismissable({
    open: mentionMenuOpen,
    onDismiss: () => setMentionDismissed(true),
    ignoreRefs: [composerAreaRef]
  })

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
  const selectedEffortColor = hasExplicitEffort
    ? getReasoningEffortColor(reasoningEfforts, reasoningEffort)
    : undefined
  const popoverEffortKey = previewEffort ?? reasoningEffort
  const popoverHasExplicitEffort = previewEffort !== undefined || hasExplicitEffort
  const showEffortInTrigger = reasoningEfforts.length > 0 || reasoningEffort !== 'default'
  const canSend = (composerDraft.trim().length > 0 || pendingImages.length > 0) && !isSending
  const isAgentRunning =
    messages.some((message) => Boolean(message.isStreaming)) ||
    (isSending && Boolean(activeThread?.id))
  const isSessionActive = isAgentRunning || hasActiveSubAgent
  const canEditLastUserMessage =
    Boolean(activeThread && latestUserMessage) &&
    !isSending &&
    !isAgentRunning &&
    !hasPendingApproval &&
    !hasActiveSubAgent
  const isEditingHistory =
    editingMessage !== null && editingMessage.threadId === activeThread?.id
  const canResumeStopped =
    isUserStoppedAssistantMessage(lastAssistantMessage) &&
    !isAgentRunning &&
    !hasActiveSubAgent &&
    !isSending &&
    composerDraft.trim().length === 0 &&
    pendingImages.length === 0

  useEffect(() => {
    if (!editingMessage) return
    if (
      editingMessage.threadId !== activeThread?.id ||
      latestUserMessage?.id !== editingMessage.messageId
    ) {
      setEditingMessage(null)
    }
  }, [activeThread?.id, editingMessage, latestUserMessage?.id])

  useEffect(() => {
    if (!isAgentRunning) setStopping(false)
  }, [isAgentRunning])

  useEffect(() => {
    if (!stopping) return
    const timer = window.setTimeout(() => setStopping(false), 4000)
    return () => window.clearTimeout(timer)
  }, [stopping])

  const handleStopExecution = async () => {
    if (stopping || !isAgentRunning) return
    setStopping(true)
    try {
      const result = await onStopExecution()
      if (result && result.ok === false) setStopping(false)
    } catch {
      setStopping(false)
    }
  }

  const handleResumeExecution = () => {
    if (!canResumeStopped) return
    void onResumeExecution(activeModes.length > 0 ? activeModes : undefined)
  }

  const contextUsage = useMemo(() => {
    const windowSize = currentModel?.contextWindow ?? 0
    if (windowSize <= 0) return null
    const compactedMessageIds = new Set(contextUsageProfile?.compactedMessageIds ?? [])
    const buckets = {
      system: contextUsageProfile?.systemPromptTokens ?? 0,
      toolDefinitions: contextUsageProfile?.toolDefinitionTokens ?? 0,
      historySummary: contextUsageProfile?.historySummaryTokens ?? 0,
      conversation: 0,
      tools: 0,
      subagents: 0,
      draft: estimateTextTokens(composerDraft) + pendingImages.length * 1024
    }
    for (const message of messages) {
      if (compactedMessageIds.has(message.id)) continue
      for (const part of message.parts) {
        if (part.type === 'text' || part.type === 'steering') {
          buckets.conversation += estimateTextTokens(part.text)
          if (part.type === 'steering') buckets.conversation += (part.images?.length ?? 0) * 1024
        } else if (part.type === 'image') {
          buckets.conversation += 1024
        } else if (part.type === 'execution-badge') {
          const statusLabel =
            part.status === 'completed'
              ? translate("成功")
              : part.status === 'running'
                ? translate("运行中")
                : translate("失败")
          const toolLabel = part.toolName ? `/${part.toolName}` : ''
          const section = [
            translate("工具执行记录{0}：{1} · {2} → {3}", { 0: toolLabel, 1: part.hostAlias, 2: part.command, 3: statusLabel }),
            part.resultSummary?.trim()
              ? translate("执行结果：{0}", { 0: part.resultSummary.trim().slice(0, 1200) })
              : ''
          ]
            .filter(Boolean)
            .join('\n')
          buckets.tools += estimateTextTokens(section)
        } else if (part.type === 'approval-request') {
          if (part.status === 'pending') continue
          if (part.status === 'approved') {
            if (part.resultSummary?.trim()) {
              buckets.tools += estimateTextTokens(
                translate("已批准操作记录：{0} · {1} → {2}", { 0: part.hostAlias, 1: part.command, 2: part.resultSummary.trim() })
              )
            }
            continue
          }
          const statusLabel =
            part.status === 'executed'
              ? translate("已执行")
              : part.status === 'rejected'
                ? translate("已拒绝")
                : translate("失败")
          buckets.tools += estimateTextTokens(
            [
              translate("操作记录（{0}）：{1} · {2}", { 0: statusLabel, 1: part.hostAlias, 2: part.command }),
              part.reason?.trim() ? translate("原因：{0}", { 0: part.reason.trim() }) : '',
              part.resultSummary?.trim() ? translate("结果：{0}", { 0: part.resultSummary.trim() }) : ''
            ]
              .filter(Boolean)
              .join('\n')
          )
        } else if (part.type === 'user-choice-request') {
          const section = [
            translate("[用户选择：{0}] {1}", { 0: part.status, 1: part.question }),
            ...part.options.map((option) => `- ${option.label}`),
            part.status === 'answered' && part.answer
              ? translate("回答：{0}{1}", { 0: part.isCustom ? translate("{0}：", { 0: part.otherLabel || translate("其他") }) : '', 1: part.answer })
              : ''
          ]
            .filter(Boolean)
            .join('\n')
          buckets.tools += estimateTextTokens(section)
        } else if (part.type === 'secret-request') {
          buckets.conversation += estimateTextTokens(
            [part.title ?? '', part.question, part.hostAlias ?? '', part.username ?? '']
              .filter(Boolean)
              .join(' ')
          )
        } else if (part.type === 'subagent-summary') {
          buckets.subagents += estimateTextTokens(translate("[子任务摘要] {0}", { 0: part.label }))
        }
      }
    }
    const categories = [
      {
        key: 'system',
        label: translate("系统提示"),
        tokens: buckets.system,
        color: 'var(--context-system)'
      },
      {
        key: 'toolDefinitions',
        label: translate("工具定义"),
        tokens: buckets.toolDefinitions,
        color: 'var(--context-tool-definition)'
      },
      {
        key: 'historySummary',
        label: translate("历史摘要"),
        tokens: buckets.historySummary,
        color: 'var(--context-summary)'
      },
      {
        key: 'conversation',
        label: translate("对话内容"),
        tokens: buckets.conversation,
        color: 'var(--context-conversation)'
      },
      {
        key: 'tools',
        label: translate("工具调用"),
        tokens: buckets.tools,
        color: 'var(--context-tool-call)'
      },
      {
        key: 'subagents',
        label: translate("子任务摘要"),
        tokens: buckets.subagents,
        color: 'var(--context-subagent)'
      },
      {
        key: 'draft',
        label: translate("输入草稿"),
        tokens: buckets.draft,
        color: 'var(--context-draft)'
      }
    ]
    const used = categories.reduce((sum, item) => sum + item.tokens, 0)
    return {
      used,
      windowSize,
      categories,
      percent:
        used > 0 ? Math.min(100, Math.max(1, Math.round((used / windowSize) * 100))) : 0
    }
  }, [
    composerDraft,
    contextUsageProfile,
    currentModel,
    messages,
    pendingImages.length,
    language
  ])

  const contextUsageTone =
    contextUsage === null
      ? 'normal'
      : contextUsage.percent >= 90
        ? 'critical'
        : contextUsage.percent >= AUTO_COMPACTION_WARNING_PERCENT
          ? 'warning'
          : 'normal'
  const contextUsageColor =
    contextUsageTone === 'critical'
      ? 'var(--status-err-ink)'
      : contextUsageTone === 'warning'
        ? 'var(--warning)'
        : 'var(--ink-secondary)'
  const contextMeterVisible = Boolean(
    showContextUsage &&
      contextUsage &&
      (messages.length > 0 ||
        composerDraft.trim().length > 0 ||
        pendingImages.length > 0)
  )
  const visibleContextCategories =
    contextUsage?.categories.filter((item) => item.tokens > 0) ?? []

  const threadSubAgents = activeThread
    ? subAgents.filter((run) => run.threadId === activeThread.id)
    : []
  const pendingApprovals = useMemo(() => {
    const items: PendingApprovalItem[] = []
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type === 'approval-request' && part.status === 'pending') {
          items.push({
            partId: part.id,
            messageId: message.id,
            toolCallId: part.toolCallId,
            command: part.command,
            hostAlias: part.hostAlias,
            ...(part.hostId ? { hostId: part.hostId } : {}),
            ...(part.summary ? { summary: part.summary } : {}),
            ...(part.reason ? { reason: part.reason } : {})
          })
        }
      }
    }
    return items
  }, [messages])

  const pendingSecretRequest = useMemo(() => {
    for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
      const message = messages[messageIndex]
      if (!message || message.role !== 'assistant') continue
      for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
        const part = message.parts[partIndex]
        if (part?.type === 'secret-request' && part.status === 'pending') {
          return { messageId: message.id, part }
        }
      }
    }
    return null
  }, [messages])

  const handleCopyCommand = (id: string, command: string) => {
    void navigator.clipboard?.writeText(command)
    setCopiedId(id)
    if (copiedResetTimerRef.current !== null) {
      window.clearTimeout(copiedResetTimerRef.current)
    }
    copiedResetTimerRef.current = window.setTimeout(() => {
      copiedResetTimerRef.current = null
      setCopiedId((prev) => (prev === id ? null : prev))
    }, 1500)
  }

  const handlePickLocalFolder = async () => {
    setPlusMenuOpen(false)
    const picked = await onPickLocalDir()
    if (picked) {
      onAddLocalDir(picked)
      insertResourceLinks([picked])
    }
  }

  const handlePickLocalFiles = async () => {
    setPlusMenuOpen(false)
    const picked = await onPickLocalFiles()
    if (picked.length > 0) {
      onAddLocalFiles(picked)
      insertResourceLinks(picked)
    }
  }

  const focusComposerAt = (nextCaret: number) => {
    setCaretPos(nextCaret)
    requestAnimationFrame(() => {
      if (!document.hasFocus()) return
      const el = textareaRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }

  const insertResourceLinks = (paths: string[]) => {
    if (paths.length === 0) return
    const insertedTokens = paths.join(' ')
    const currentDraft = composerDraftRef.current
    const textarea = textareaRef.current
    const focused = textarea && document.activeElement === textarea
    const start = focused
      ? (textarea.selectionStart ?? currentDraft.length)
      : currentDraft.length
    const end = focused
      ? (textarea.selectionEnd ?? currentDraft.length)
      : currentDraft.length
    const before = currentDraft.slice(0, start)
    const after = currentDraft.slice(end)
    const leading = before && !/\s$/.test(before) ? ' ' : ''
    const hasExistingWhitespace = after.length > 0 && /^\s/.test(after)
    const trailing = hasExistingWhitespace ? '' : ' '
    const inserted = `${leading}${insertedTokens}${trailing}`
    onComposerDraftChange(`${before}${inserted}${after}`)
    setMentionDismissed(true)
    focusComposerAt(
      start +
        leading.length +
        insertedTokens.length +
        trailing.length +
        (hasExistingWhitespace ? 1 : 0)
    )
  }

  const insertSlashCommand = (def: SlashCommandDef) => {
    setSlashDismissed(true)
    setMentionDismissed(true)
    setPlusMenuOpen(false)
    setPolicyPopoverOpen(false)
    setModelPopoverOpen(false)

    if (slashTrigger) {
      const { nextText, nextCaret } = applyAutocompleteInsertion(
        composerDraft,
        slashTrigger,
        `/${def.command}`
      )
      onComposerDraftChange(nextText)
      focusComposerAt(nextCaret)
      return
    }

    // Clicked from home screen card: prepend or replace leading /command without losing user's prompt
    const prefix = `/${def.command} `
    let nextText: string
    if (parsedDraft.commandSpan) {
      const tail = composerDraft.slice(parsedDraft.commandSpan.end).replace(/^\s+/, '')
      nextText = `${prefix}${tail}`
    } else if (composerDraft.trim().length > 0) {
      nextText = `${prefix}${composerDraft.trimStart()}`
    } else {
      nextText = prefix
    }
    onComposerDraftChange(nextText)
    focusComposerAt(prefix.length)
  }

  const insertMentionCandidate = (candidate: MentionCandidate) => {
    if (!mentionTrigger) return
    const triggerSnapshot = mentionTrigger
    const draftSnapshot = composerDraft
    setMentionDismissed(true)

    if (candidate.kind === 'action') {
      const insertPicked = (items: string[]) => {
        if (!items.length) return
        const inserted = items.join(' ')
        const currentDraft = composerDraftRef.current
        if (currentDraft === draftSnapshot) {
          const { nextText, nextCaret } = applyAutocompleteInsertion(
            currentDraft,
            triggerSnapshot,
            `${inserted} `
          )
          onComposerDraftChange(nextText)
          focusComposerAt(nextCaret)
        } else {
          // The user may have edited the draft while the picker was open.
          const sep = currentDraft && !/\s$/.test(currentDraft) ? ' ' : ''
          const nextText = `${currentDraft}${sep}${inserted} `
          onComposerDraftChange(nextText)
          focusComposerAt(nextText.length)
        }
      }

      if (candidate.action === 'add-folder') {
        void onPickLocalDir().then((picked) => {
          if (!picked) return
          onAddLocalDir(picked)
          insertPicked([picked])
        })
      } else if (candidate.action === 'add-file') {
        void onPickLocalFiles().then((pickedFiles) => {
          if (!pickedFiles.length) return
          onAddLocalFiles(pickedFiles)
          insertPicked(pickedFiles)
        })
      } else if (candidate.action === 'add-host') {
        onOpenHostPicker(insertPicked)
      }
      return
    }

    const { nextText, nextCaret } = applyAutocompleteInsertion(
      composerDraft,
      triggerSnapshot,
      `@${candidate.insertToken}`
    )
    onComposerDraftChange(nextText)
    focusComposerAt(nextCaret)
  }

  const isImageFile = (file: File) =>
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)

  const addImageFiles = async (files: File[]) => {
    const imageFiles = files.filter(isImageFile)
    if (imageFiles.length === 0) return
    const available = Math.max(0, MAX_IMAGE_ATTACHMENTS - pendingImages.length)
    if (available === 0) {
      setImageError(translate("最多添加 {0} 张图片", { 0: MAX_IMAGE_ATTACHMENTS }))
      return
    }
    const selected = imageFiles.slice(0, available)
    const results = await Promise.allSettled(selected.map(fileToImageAttachment))
    const attachments = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : []
    )
    const firstError = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    if (attachments.length > 0) {
      setPendingImages((prev) => [...prev, ...attachments].slice(0, MAX_IMAGE_ATTACHMENTS))
    }
    setImageError(
      imageFiles.length > available
        ? translate("最多添加 {0} 张图片", { 0: MAX_IMAGE_ATTACHMENTS })
        : firstError
          ? firstError.reason instanceof Error
            ? firstError.reason.message
            : translate("图片添加失败")
          : null
    )
  }

  const handleDroppedFiles = async (files: File[]) => {
    const bridge = getBridge()
    const fileByInput = new Map<string, File>()
    const inputPaths: string[] = []
    for (const file of files) {
      const path = (
        bridge.getPathForFile(file) ||
        (file as File & { path?: string }).path ||
        ''
      ).trim()
      if (!path || fileByInput.has(path)) continue
      fileByInput.set(path, file)
      inputPaths.push(path)
    }
    if (inputPaths.length === 0) {
      setImageError(translate("无法读取拖入文件的本机路径，请使用桌面端"))
      return
    }

    try {
      const inspected = await bridge.inspectLocalPaths(inputPaths)
      if (!inspected.ok) {
        setImageError(inspected.error ?? translate("无法识别拖入的本机文件或目录"))
        return
      }
      const dirs: string[] = []
      const localFiles: string[] = []
      const mentionPaths: string[] = []
      const imageFiles: File[] = []
      for (const entry of inspected.entries) {
        if (entry.kind === 'directory') {
          dirs.push(entry.path)
          mentionPaths.push(entry.path)
        } else if (entry.kind === 'file') {
          localFiles.push(entry.path)
          mentionPaths.push(entry.path)
          const source = fileByInput.get(entry.input)
          if (source && isImageFile(source)) imageFiles.push(source)
        }
      }
      const uniqueMentions = Array.from(new Set(mentionPaths))
      if (uniqueMentions.length === 0) {
        setImageError(translate("仅支持添加本机文件或目录"))
        return
      }
      setImageError(null)
      onAddLocalResources(Array.from(new Set(dirs)), Array.from(new Set(localFiles)))
      insertResourceLinks(uniqueMentions)
      if (imageFiles.length > 0) {
        void addImageFiles(imageFiles)
      }
    } catch (error) {
      setImageError(
        error instanceof Error ? error.message : translate("读取拖入资源失败")
      )
    }
  }

  const handleImageInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    void addImageFiles(files)
  }

  const removePendingImage = (index: number) => {
    setPendingImages((prev) => prev.filter((_, itemIndex) => itemIndex !== index))
    setImageError(null)
  }

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedImageFiles = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (pastedImageFiles.length > 0) {
      e.preventDefault()
      void addImageFiles(pastedImageFiles)
      return
    }

    const pastedText = e.clipboardData?.getData('text/plain') ?? ''
    if (!pastedText) return

    const el = e.currentTarget
    const selStart = el.selectionStart ?? composerDraft.length
    const selEnd = el.selectionEnd ?? selStart

    // Hydrate copied messages containing `[Title](https://...)` back into clean `@Title` mentions
    const persistedUrlRe = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi
    if (persistedUrlRe.test(pastedText)) {
      e.preventDefault()
      persistedUrlRe.lastIndex = 0
      const hydratedEntries: DraftUrlMention[] = []
      const hydratedText = pastedText.replace(
        persistedUrlRe,
        (_full, rawTitle: string, rawUrl: string) => {
          const title = makeUniqueUrlTitle(
            sanitizeUrlMentionTitle(rawTitle, rawUrl),
            rawUrl,
            [...draftUrlMentionsRef.current, ...hydratedEntries]
          )
          hydratedEntries.push({ title, url: rawUrl })
          return `@${title}`
        }
      )
      if (hydratedEntries.length > 0) {
        setDraftUrlMentions((prev) => [...prev, ...hydratedEntries])
      }
      const nextText = composerDraft.slice(0, selStart) + hydratedText + composerDraft.slice(selEnd)
      const nextCaret = selStart + hydratedText.length
      setMentionDismissed(true)
      onComposerDraftChange(nextText)
      focusComposerAt(nextCaret)
      return
    }

    const normalizedUrl = parseStandaloneUrl(pastedText)
    if (!normalizedUrl) return

    e.preventDefault()
    // Avoid double `@@` if user typed `@` right before pasting a URL
    const replaceStart =
      selStart > 0 &&
      composerDraft[selStart - 1] === '@' &&
      !(selStart >= 2 && /[A-Za-z0-9._%+-]/.test(composerDraft[selStart - 2]!))
        ? selStart - 1
        : selStart

    const initialTitle = makeUniqueUrlTitle(
      formatFallbackUrlTitle(normalizedUrl),
      normalizedUrl,
      draftUrlMentionsRef.current
    )

    setDraftUrlMentions((prev) => {
      if (prev.some((item) => item.title === initialTitle && item.url === normalizedUrl)) {
        return prev
      }
      return [...prev, { title: initialTitle, url: normalizedUrl }]
    })

    const { nextText, nextCaret } = applyAutocompleteInsertion(
      composerDraft,
      { start: replaceStart, end: selEnd, query: '' },
      `@${initialTitle}`
    )
    setMentionDismissed(true)
    onComposerDraftChange(nextText)
    focusComposerAt(nextCaret)

    void onFetchUrlTitle(normalizedUrl).then((result) => {
      if (!result?.title) return
      const sanitized = sanitizeUrlMentionTitle(result.title, normalizedUrl)
      const finalTitle = makeUniqueUrlTitle(sanitized, normalizedUrl, draftUrlMentionsRef.current)
      if (finalTitle === initialTitle) return

      const currentDraft = composerDraftRef.current
      const oldToken = `@${initialTitle}`
      const tokenIdx = currentDraft.indexOf(oldToken)
      if (tokenIdx === -1) return

      setDraftUrlMentions((prev) => [
        ...prev.filter((item) => !(item.url === normalizedUrl && item.title === initialTitle)),
        { title: finalTitle, url: normalizedUrl }
      ])

      const newToken = `@${finalTitle}`
      const updatedDraft =
        currentDraft.slice(0, tokenIdx) +
        newToken +
        currentDraft.slice(tokenIdx + oldToken.length)
      const activeCaret = textareaRef.current?.selectionStart ?? updatedDraft.length
      const delta = newToken.length - oldToken.length
      const adjustedCaret =
        activeCaret > tokenIdx + oldToken.length
          ? activeCaret + delta
          : activeCaret > tokenIdx
            ? tokenIdx + newToken.length
            : activeCaret

      onComposerDraftChange(updatedDraft)
      setCaretPos(Math.max(0, Math.min(adjustedCaret, updatedDraft.length)))
      requestAnimationFrame(() => {
        const node = textareaRef.current
        if (!node || document.activeElement !== node) return
        const pos = Math.max(0, Math.min(adjustedCaret, updatedDraft.length))
        node.setSelectionRange(pos, pos)
      })
    })
  }

  const handleStartEditMessage = (message: ChatMessage) => {
    if (
      !activeThread ||
      !canEditLastUserMessage ||
      message.role !== 'user' ||
      message.id !== latestUserMessage?.id
    ) {
      return
    }
    const text = message.parts
      .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
    const images: ImageAttachmentInput[] = message.parts
      .filter((part): part is Extract<MessagePart, { type: 'image' }> => part.type === 'image')
      .map((part) => ({
        data: part.data,
        mediaType: part.mediaType,
        ...(part.name ? { name: part.name } : {})
      }))

    setEditingMessage({
      threadId: activeThread.id,
      messageId: message.id,
      previousDraft: composerDraft,
      previousImages: pendingImages,
      previousUrlMentions: draftUrlMentions
    })
    setDraftUrlMentions([])
    setPendingImages(images)
    setImageError(null)
    setReplyPrediction(null)
    setPlusMenuOpen(false)
    setPolicyPopoverOpen(false)
    setModelPopoverOpen(false)
    onComposerDraftChange(text)
    focusComposerAt(text.length)
  }

  const handleCancelEditMessage = () => {
    if (!editingMessage) return
    const { previousDraft, previousImages, previousUrlMentions } = editingMessage
    setEditingMessage(null)
    setPendingImages(previousImages)
    setDraftUrlMentions(previousUrlMentions)
    setImageError(null)
    onComposerDraftChange(previousDraft)
    focusComposerAt(previousDraft.length)
  }

  const handleSubmitMessage = (mode: 'steer' | 'queue' = 'steer') => {
    if (!canSend) return
    setSlashDismissed(true)
    setMentionDismissed(true)
    const expanded = expandDraftUrlMentions(composerDraft, draftUrlMentions)
    const editMessageId = isEditingHistory ? editingMessage?.messageId : undefined
    setDraftUrlMentions([])
    onSendMessage(
      expanded,
      activeModes.length > 0 ? activeModes : undefined,
      pendingImages.length > 0 ? pendingImages : undefined,
      editMessageId,
      mode
    )
    setEditingMessage(null)
    setPinToBottomSignal((value) => value + 1)
    setPendingImages([])
    setImageError(null)
    setCaretPos(0)
  }

  const handleApproval = async (
    items: PendingApprovalItem[],
    decision: 'approve' | 'reject',
    rejectionReason?: string
  ) => {
    const actionable = items.filter(item => !decidingToolCalls.has(item.toolCallId))
    if (actionable.length === 0) return
    const ids = new Set(actionable.map((item) => item.toolCallId))
    setDecidingToolCalls((prev) => new Set([...prev, ...ids]))
    try {
      await onDecideApprovals(
        actionable.map(({ messageId, toolCallId }) => ({ messageId, toolCallId })),
        decision,
        rejectionReason
      )
    } finally {
      setDecidingToolCalls((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
    }
  }

  const headerTitle = activeThread
    ? activeThread.title
    : activeProject
      ? activeProject.name
      : translate("临时对话")
  const messageListResetKey =
    activeThread?.id ?? (activeProject?.id ? `draft:${activeProject.id}` : 'draft:temp')
  const renderUserContent = (text: string, userImages: ImageAttachmentInput[] = []) => (
    <>
      {userImages.length > 0 && (
        <div className="flex w-full max-w-[82%] flex-nowrap items-center justify-end gap-2 overflow-x-auto pb-0.5">
          {userImages.map((image, index) => {
            const src = `data:${image.mediaType};base64,${image.data}`
            const alt = image.name ?? translate("图片附件")
            return (
              <button
                key={index}
                type="button"
                onClick={() => setImagePreview({ src, alt })}
                title={translate("点击查看大图")}
                aria-label={translate("查看大图：{0}", { 0: alt })}
                className="shrink-0 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <img
                  src={src}
                  alt={alt}
                  draggable={false}
                  className="h-20 w-28 object-contain"
                />
              </button>
            )
          })}
        </div>
      )}
      {text.length > 0 && (
        <div className="flex w-full justify-end">
          <div className="max-w-[82%] select-text break-words rounded-2xl bg-[var(--bg-bubble)] px-4 py-2 text-[14px] leading-[1.6] text-[var(--ink-primary)]">
            <MarkdownBlocks
              content={text}
              renderPlainText={(segment, keyPrefix) =>
                renderHighlightedUserMessage(
                  segment,
                  hosts,
                  selectedLocalDirs,
                  selectedLocalFiles,
                  onOpenHostShell,
                  keyPrefix,
                  activeProject?.customCommands ?? []
                )
              }
            />
          </div>
        </div>
      )}
    </>
  )

  const modelChanges = useMemo(
    () => new Map(selectionChanges?.map((change) => [change.after, change])),
    [selectionChanges]
  )
  const initialChange = modelChanges.get(0)
  const initialNotice = initialChange && (
    <div className="w-full py-4"><ModelChangeNotice change={initialChange} /></div>
  )
  const conversationTurns = useMemo(() => buildConversationTurns(messages), [messages, language])

  const canOfferSaveAsProject = !activeProject

  return (
    <main className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={`app-drag-region relative flex shrink-0 items-center justify-between px-2.5 @[440px]:px-3.5 ${
        integratedTitleBar ? 'mac-pane-title h-10 gap-2' : 'h-11'
      } ${drawerCollapsed ? '' : 'border-b border-[var(--border-panel)]'}`}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {sidebarCollapsed && !integratedTitleBar && (
            <SidebarExpandButton onClick={onExpandSidebar} />
          )}

          <div className="flex min-w-0 flex-1 items-center gap-1 px-1 text-[14.5px] font-semibold text-[var(--ink-primary)]">
            {activeProject && activeThread && (
              <span className="hidden max-w-[45%] shrink-0 truncate font-normal text-[var(--ink-secondary)] @[500px]:inline">
                {activeProject.name} /
              </span>
            )}
            <span className="min-w-0 flex-1 truncate" title={headerTitle}>{headerTitle}</span>
          </div>

          {canOfferSaveAsProject && (
            <button
              type="button"
              onClick={onOpenSaveAsProject}
              className="inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-2.5 text-[13px] font-medium leading-none text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >{translate("存为项目")}</button>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1">
          <AiDebugTool
            threadId={activeThread?.id ?? null}
            threadTitle={activeThread?.title ?? headerTitle}
          />
          <SessionSummaryButton
            key={activeThread?.id ?? activeProject?.id ?? 'draft'}
            messages={messages}
            hosts={hosts}
            sessionTabs={sessionTabs}
            selectedHostIds={selectedHostIds}
            selectedLocalDirs={selectedLocalDirs}
            selectedLocalFiles={selectedLocalFiles}
            subAgents={subAgents}
            auditLogs={auditLogs}
            onOpenHost={onOpenHostShell}
            onOpenUrl={onOpenUrl}
            onOpenAuditEntry={onOpenAuditEntry}
            onOpenSubAgents={(subAgentId) => onOpenSubAgentsDrawer(subAgentId)}
          />
          {drawerCollapsed && (
            <DrawerExpandButton
              onClick={onToggleDrawer}
              hasPendingApproval={hasPendingApproval}
              hasUnseenDrawerTab={hasUnseenDrawerTab}
              hasActiveLocalShell={hasActiveLocalShell}
              hasActiveBackgroundTasks={hasActiveBackgroundTasks}
            />
          )}
        </div>
      </header>

      <div
        className="relative flex min-h-0 flex-1 flex-col"
        data-chat-fullscreen-host="true"
      >
      {messages.length === 0 ? (
        <div className="flex-1 overflow-y-auto px-3.5 @[480px]:px-6">
          <div className="mx-auto flex min-h-full max-w-[700px] flex-col items-center justify-center py-10 text-center">
            <div className="text-[var(--accent)]">
              <BrandMarkIcon size={40} />
            </div>
            <h1 className="mt-3 text-[24px] font-semibold tracking-tight text-[var(--ink-primary)] @[440px]:text-[28px]">
              {activeProject ? activeProject.name : translate("发生什么事了")}
            </h1>

            <div className="mt-8 w-full max-w-[640px] text-left">
              <div className="mb-2 px-1 text-[12px] font-medium text-[var(--ink-secondary)]">{translate("常用操作")}</div>
              <div className="grid gap-2 @[520px]:grid-cols-2">
                {HOME_COMMANDS.map((cmd) => {
                  const Icon = getCommandIcon(cmd.id)
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      onClick={() => insertSlashCommand(cmd)}
                      className="group flex w-full items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)]">
                        <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 text-[13px] font-medium leading-snug text-[var(--ink-primary)]">
                          <span className="font-mono text-[12.5px] text-[var(--accent-link)]">
                            /{cmd.command}
                          </span>
                          <span>{translate(cmd.title)}</span>
                        </span>
                        <span className="mt-0.5 block text-[12px] leading-snug text-[var(--ink-secondary)]">
                          {translate(cmd.description)}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
            {initialNotice}
          </div>
        </div>
      ) : (
            <VirtualMessageList
              key={messageListResetKey}
              items={messages}
              itemKey={(m) => m.id}
              resetKey={messageListResetKey}
              className={`px-3.5 @[480px]:px-6 ${
                drawerCollapsed ? '[mask-image:linear-gradient(to_bottom,transparent,#000_18px)]' : ''
              }`}
              contentClassName="max-w-[700px]"
              paddingTop={18}
              paddingBottom={28}
              pinToBottomSignal={pinToBottomSignal}
              followStreamingSignal={followStreamingSignal}
              renderOverlay={(context) => (
                <>
                  <ConversationScrollbar
                    turns={conversationTurns}
                    offsets={context.offsets}
                    scrollTop={context.scrollTop}
                    viewportHeight={context.viewportHeight}
                    totalHeight={context.totalHeight}
                    onJump={(offset) => context.scrollToOffset(Math.max(0, offset - 12))}
                  />
                  {(!context.isAtBottom || !context.isFollowing) &&
                    context.totalHeight > context.viewportHeight + 24 && (
                      <div className="pointer-events-none absolute inset-x-0 bottom-2 z-20 flex justify-center">
                        <button
                          type="button"
                          onClick={context.scrollToBottom}
                          aria-label={context.isAtBottom ? translate("继续跟随") : translate("回到底部")}
                          title={context.isAtBottom ? translate("继续跟随") : translate("回到底部")}
                          className="scroll-bottom-button-enter pointer-events-auto inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          style={{ boxShadow: 'var(--shadow-composer)' }}
                        >
                          <ChevronDownIcon size={15} />
                        </button>
                      </div>
                    )}
                </>
              )}
              renderItem={(msg, index) => {
                if (msg.role === 'user') {
                  const text = msg.parts
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n')
                  const userImages = msg.parts.filter(
                    (p): p is Extract<MessagePart, { type: 'image' }> => p.type === 'image'
                  )
                  const isCopied = copiedId === msg.id
                  const isLatestUserMessage = latestUserMessage?.id === msg.id
                  const isEditingThisMessage =
                    isEditingHistory && editingMessage?.messageId === msg.id
                  return (
                    <div
                      key={msg.id}
                      className={`history-item group flex flex-col items-end gap-1.5 pb-4 @[480px]:pb-5 ${
                        enteringMessageId === msg.id ? 'user-message-enter' : ''
                      }`}
                    >
                      {index === 0 && initialNotice}
                      {renderUserContent(text, userImages)}
                      {(text.length > 0 || userImages.length > 0) && (
                        <div className="flex w-full items-center justify-end gap-1.5">
                          {isLatestUserMessage && (
                            <button
                              type="button"
                              onClick={() => handleStartEditMessage(msg)}
                              disabled={!canEditLastUserMessage || isEditingThisMessage}
                              aria-label={
                                isEditingThisMessage ? translate("正在编辑上一条消息") : translate("编辑上一条消息")
                              }
                              title={
                                isEditingThisMessage
                                  ? translate("正在编辑")
                                  : canEditLastUserMessage
                                    ? translate("编辑并重新发送")
                                    : translate("当前不可编辑")
                              }
                              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
                                isEditingThisMessage
                                  ? 'text-[var(--accent-link)] opacity-100'
                                  : canEditLastUserMessage
                                    ? 'text-[var(--ink-secondary)] opacity-0 group-hover:opacity-100'
                                    : 'cursor-not-allowed text-[var(--ink-secondary)] opacity-0 group-hover:opacity-35'
                              }`}
                            >
                              <EditPencilIcon size={11} />
                            </button>
                          )}
                          {text.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleCopyCommand(msg.id, text)}
                              aria-label={isCopied ? translate("已复制消息") : translate("复制消息")}
                              title={isCopied ? translate("已复制") : translate("复制")}
                              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
                                isCopied
                                  ? 'text-[var(--accent-link)] opacity-100'
                                  : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isCopied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
                            </button>
                          )}
                          <span
                            title={translate("发送时间：{0}", { 0: formatMessageFullTimestamp(msg.createdAt) })}
                            className="text-[11px] leading-none tabular-nums text-[var(--ink-secondary)] opacity-65"
                          >
                            {formatMessageTimestamp(msg.createdAt)}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                }

                const assistantText = msg.parts
                  .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
                  .map((p) => p.text.trim())
                  .filter(Boolean)
                  .join('\n\n')
                const modelChange = modelChanges.get(index + 1)
                const isAssistantCopied = copiedId === msg.id
                const hasAssistantContinuation = messages[index + 1]?.role === 'assistant'
                const assistantCompletedAt = !msg.isStreaming
                  ? msg.completedAt ?? msg.createdAt
                  : null
                return (
                  <article
                    key={msg.id}
                    className="history-item group select-text space-y-3 pb-4 @[480px]:pb-5"
                  >
                  <TaskActivity
                    message={msg}
                    onSelectCommand={insertSlashCommand}
                    onOpenAuditDrawer={onOpenAuditDrawer}
                    onOpenExecSessionView={onOpenExecSessionView}
                    renderSteering={(part) => (
                      <div key={part.id} className="flex flex-col items-end gap-1.5">
                        {renderUserContent(part.text, part.images)}
                        <span className="text-[11px] text-[var(--ink-secondary)]">{translate("已引导当前任务")}</span>
                      </div>
                    )}
                    renderSubAgents={(part) => {
                      const partRuns =
                        part.runIds.length > 0
                          ? threadSubAgents.filter((run) => part.runIds.includes(run.id))
                          : threadSubAgents
                      return (
                        <div key={part.id} className="space-y-1 text-[13.5px] text-[var(--ink-secondary)]">
                          {partRuns.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => onOpenSubAgentsDrawer()}
                              className="flex max-w-full items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-[var(--ink-primary)]"
                            >
                              <SubAgentGlyph variant={0} size={13} />
                              <span className="truncate">{part.label}</span>
                            </button>
                          ) : (
                            partRuns.map((run, idx) => (
                              <button
                                key={run.id}
                                type="button"
                                onClick={() => onOpenSubAgentsDrawer(run.id)}
                                className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden rounded-md py-0.5 text-left transition-colors hover:text-[var(--ink-primary)]"
                              >
                                <SubAgentGlyph variant={idx} size={13} />
                                <span className="min-w-0 flex-1 truncate">
                                  {run.title}
                                  {run.modelLabel || run.modelId ? (
                                    <span className="ml-1.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                                      {run.modelLabel || run.modelId}
                                    </span>
                                  ) : null}
                                  {' · '}
                                  <span className="font-mono text-[12.5px]">{formatHostAlias(run.hostAlias)}</span>{' '}
                                  ({translate(SUB_AGENT_STATUS_LABELS[run.status])})
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      )
                    }}
                    renderUserChoice={(part) => (
                      <UserChoiceCard
                        key={part.id}
                        part={part}
                        onRespond={(payload) =>
                          onRespondUserChoice(msg.id, part.toolCallId, payload)
                        }
                      />
                    )}
                    renderSecretRequest={(part) => (
                      <SecretRequestCard key={part.id} part={part} />
                    )}
                  />
                  {!msg.isStreaming &&
                    !hasAssistantContinuation &&
                    (assistantText.length > 0 || assistantCompletedAt !== null) && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      {assistantText.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleCopyCommand(msg.id, assistantText)}
                          aria-label={isAssistantCopied ? translate("已复制回复") : translate("复制回复")}
                          title={isAssistantCopied ? translate("已复制") : translate("复制回复")}
                          className={`inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] leading-none transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 ${
                            isAssistantCopied
                              ? 'text-[var(--accent-link)] opacity-100'
                              : 'text-[var(--ink-secondary)] opacity-60 group-hover:opacity-100'
                          }`}
                        >
                          {isAssistantCopied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
                          <span>{isAssistantCopied ? translate("已复制") : translate("复制")}</span>
                        </button>
                      )}
                      {assistantCompletedAt !== null && (
                        <span
                          title={translate("回复完成时间：{0}", { 0: formatMessageFullTimestamp(assistantCompletedAt) })}
                          className="text-[11px] leading-none tabular-nums text-[var(--ink-secondary)] opacity-65"
                        >
                          {formatMessageTimestamp(assistantCompletedAt)}
                        </span>
                      )}
                    </div>
                  )}
                  {modelChange && <ModelChangeNotice change={modelChange} />}
                  </article>
                )
              }}
            />
      )}
      </div>

      <PendingApprovalPanel
        key={`approvals-${activeThread?.id}`}
        approvals={pendingApprovals}
        decidingToolCalls={decidingToolCalls}
        copiedId={copiedId}
        onDecide={handleApproval}
        onCopyCommand={handleCopyCommand}
        onOpenHostShell={onOpenHostShell}
      />
      <SecretPromptPanel
        part={pendingSecretRequest?.part ?? null}
        onSubmit={(value) =>
          pendingSecretRequest
            ? onRespondSecret(
                pendingSecretRequest.messageId,
                pendingSecretRequest.part.toolCallId,
                { value }
              )
            : Promise.resolve({ accepted: false, error: translate("该密码请求已失效。") })
        }
        onCancel={() =>
          pendingSecretRequest
            ? onRespondSecret(
                pendingSecretRequest.messageId,
                pendingSecretRequest.part.toolCallId,
                { cancelled: true }
              )
            : undefined
        }
      />

      {/* Clean Codex floating composer without upper host/folder shelf */}
      <div className="shrink-0 px-3 pb-3 pt-1.5 @[480px]:px-6 @[480px]:pb-4" ref={composerAreaRef}>
        <div className="relative mx-auto max-w-[700px]">
          {pendingMessages.length > 0 && (
            <div aria-label={translate("待处理消息")} aria-live="polite" className="mb-2 max-h-32 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1">
              {pendingMessages.map(item => {
                const modeLabel = { steer: translate("等待引导"), queue: translate("已排队"), paused: translate("已暂停") }[item.mode]
                if (editingPendingId === item.id) {
                  return (
                    <div key={item.id} className="flex items-center gap-1.5 px-2 py-1 text-[13px]">
                      <span className="shrink-0 text-[var(--ink-secondary)]">{modeLabel}</span>
                      <textarea
                        ref={pendingEditInputRef}
                        rows={1}
                        aria-label={translate("编辑待处理消息")}
                        value={pendingEditDraft}
                        onChange={(event) => setPendingEditDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing) return
                          if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault()
                            savePendingEdit(item.id)
                          } else if (event.key === 'Escape') {
                            event.preventDefault()
                            cancelPendingEdit()
                          }
                        }}
                        className="min-w-0 flex-1 resize-none rounded-md border border-[var(--accent)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[12.5px] leading-5 text-[var(--ink-primary)] outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => savePendingEdit(item.id)}
                        disabled={!pendingEditDraft.trim()}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--accent-link)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      >{translate("保存")}</button>
                      <button
                        type="button"
                        onClick={cancelPendingEdit}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >{translate("取消")}</button>
                    </div>
                  )
                }
                return (
                  <div key={item.id} className="flex items-center gap-2 px-2 py-1 text-[13px]">
                    <span className="shrink-0 text-[var(--ink-secondary)]">{modeLabel}</span>
                    <span className="min-w-0 flex-1 truncate" title={item.content}>{item.content}</span>
                    {item.imageCount > 0 && (
                      <span className="shrink-0 text-[11.5px] text-[var(--ink-secondary)]">
                        {item.imageCount}{(" " + translate("张图片"))}</span>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={translate("编辑待处理消息")}
                        title={translate("编辑")}
                        onClick={() => startPendingEdit(item)}
                        className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                      >
                        <EditPencilIcon size={11} />
                        <span>{translate("编辑")}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={translate("立即发送待处理消息")}
                        title={translate("立即发送")}
                        onClick={() => onPendingAction(item.id, 'send-now')}
                        className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11.5px] text-[var(--accent-link)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <PlayIcon size={11} />
                        <span>{translate("立即发送")}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={translate("删除待处理消息")}
                        title={translate("删除")}
                        onClick={() => onPendingAction(item.id, 'remove')}
                        className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-err-ink)]"
                      >
                        <CloseIcon size={12} />
                        <span>{translate("删除")}</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {plusMenuOpen && (
            <div
              role="menu"
              aria-label={translate("添加上下文与模式")}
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
                <span className="font-medium text-[var(--ink-primary)]">{translate("文件夹")}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => void handlePickLocalFiles()}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <FileTextIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="font-medium text-[var(--ink-primary)]">{translate("本地文件")}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusMenuOpen(false)
                  onOpenHostPicker((pickedAliases) => {
                    insertResourceLinks(pickedAliases)
                  })
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <HostNodeIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="font-medium text-[var(--ink-primary)]">{translate("远程主机")}</span>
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
                  <span className="font-medium text-[var(--ink-primary)]">{translate("计划模式")}</span>
                </span>
                {planMode && (
                  <CheckIcon size={14} className="shrink-0 text-[var(--accent-link)]" />
                )}
              </button>

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={goalMode}
                onClick={() => {
                  setGoalMode((prev) => !prev)
                  setPlusMenuOpen(false)
                }}
                className="flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2.5">
                  <TargetGoalIcon size={15} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="font-medium text-[var(--ink-primary)]">{translate("后台目标")}</span>
                </span>
                {goalMode && (
                  <CheckIcon size={14} className="shrink-0 text-[var(--accent-link)]" />
                )}
              </button>
            </div>
          )}

          {slashMenuOpen && (
            <div
              role="listbox"
              aria-label={translate("斜杠指令")}
              onMouseDown={(e) => e.preventDefault()}
              className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-40 overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3 py-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                <span>{translate("Agent 指令")}</span>
                <span className="font-mono">{translate("↑↓ 选择 · Enter / Tab 插入 · Esc 关闭")}</span>
              </div>
              <div ref={slashListRef} className="max-h-[320px] overflow-y-auto p-1">
                {slashGroups.map((group, groupIndex) => (
                  <div
                    key={group.id}
                    role="group"
                    aria-label={translate(group.label)}
                    className={
                      groupIndex > 0
                        ? 'mt-1 border-t border-[var(--border-hairline)]/70 pt-1'
                        : ''
                    }
                  >
                    <div className="px-2 pb-0.5 pt-1 text-[10.5px] font-semibold tracking-wide text-[var(--ink-secondary)]/80">
                      {translate(group.label)}
                    </div>
                    {group.items.map(({ command: def, optionIndex }) => {
                      const Icon = getCommandIcon(def.id)
                      const active = optionIndex === safeSlashIndex
                      return (
                        <button
                          key={def.id}
                          type="button"
                          role="option"
                          data-option-index={optionIndex}
                          aria-selected={active}
                          onMouseEnter={() => setSlashIndex(optionIndex)}
                          onClick={() => insertSlashCommand(def)}
                          className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors ${
                            active ? 'bg-[var(--bg-hover)]' : ''
                          }`}
                        >
                          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                            <Icon size={12} strokeWidth={1.8} aria-hidden="true" />
                          </span>
                          <span className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--accent-link)]">
                            /{def.command}
                          </span>
                          {def.source !== 'project' && (
                            <span className="shrink-0 text-[13px] font-medium text-[var(--ink-primary)]">
                              {translate(def.title)}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate text-right text-[11.5px] text-[var(--ink-secondary)]">
                            {translate(def.description)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}

          {mentionMenuOpen && (
            <div
              role="listbox"
              aria-label={translate("@ 引用主机、目录或文件")}
              onMouseDown={(e) => e.preventDefault()}
              className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-40 overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3 py-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                <span>{translate("@ 引用主机、目录与文件")}</span>
                <span className="font-mono">{translate("↑↓ 选择 · Enter / Tab 插入 · Esc 关闭")}</span>
              </div>
              <div ref={mentionListRef} className="max-h-[280px] overflow-y-auto p-1">
                {mentionMatches.map((item, idx) => {
                  const active = idx === safeMentionIndex
                  const prevItem = idx > 0 ? mentionMatches[idx - 1] : undefined
                  const showActionDivider =
                    item.kind === 'action' && prevItem !== undefined && prevItem.kind !== 'action'
                  return (
                    <div key={`${item.kind}:${item.id}`}>
                      {showActionDivider && (
                        <div className="my-1 border-t border-[var(--border-hairline)]" />
                      )}
                      <button
                        type="button"
                        role="option"
                        data-option-index={idx}
                        aria-selected={active}
                        onMouseEnter={() => setMentionIndex(idx)}
                        onClick={() => insertMentionCandidate(item)}
                        className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors ${
                          item.kind === 'host' ? 'py-1' : 'py-2'
                        } ${
                          active ? 'bg-[var(--bg-hover)]' : ''
                        }`}
                      >
                        <span
                          className={`inline-flex shrink-0 items-center justify-center rounded-md ${
                            item.kind === 'host' ? 'h-5 w-5' : 'h-6 w-6'
                          } ${
                            item.kind === 'action'
                              ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                              : item.kind === 'adhoc-host'
                                ? 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]'
                                : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                          }`}
                        >
                          {item.kind === 'action' ? (
                            item.action === 'add-host' ? (
                              <ServerCog size={13} strokeWidth={1.8} aria-hidden="true" />
                            ) : item.action === 'add-file' ? (
                              <FileTextIcon size={13} strokeWidth={1.8} aria-hidden="true" />
                            ) : (
                              <FolderPlus size={13} strokeWidth={1.8} aria-hidden="true" />
                            )
                          ) : item.kind === 'host' ? (
                            <Server size={13} strokeWidth={1.8} aria-hidden="true" />
                          ) : item.kind === 'local-dir' ? (
                            <FolderOpen size={13} strokeWidth={1.8} aria-hidden="true" />
                          ) : item.kind === 'local-file' ? (
                            <FileTextIcon size={13} strokeWidth={1.8} aria-hidden="true" />
                          ) : (
                            <AtSign size={13} strokeWidth={1.8} aria-hidden="true" />
                          )}
                        </span>
                        {item.kind === 'host' ? (
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                title={`@${item.label}`}
                                className="min-w-0 truncate font-mono text-[13px] font-medium leading-[15px] text-[var(--ink-primary)]"
                              >
                                @{item.label}
                              </span>
                              {item.isSelected && (
                                <span className="shrink-0 rounded bg-[var(--accent-soft-bg)] px-1.5 py-px text-[10px] font-medium leading-none text-[var(--accent-soft-ink)]">{translate("当前会话")}</span>
                              )}
                            </span>
                            <span className="mt-px flex min-w-0 items-center gap-2 text-[11px] leading-[14px] text-[var(--ink-secondary)]">
                              <span title={item.meta} className="min-w-0 truncate">
                                {item.meta}
                              </span>
                              <span
                                title={item.detail}
                                className="ml-auto shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums"
                              >
                                {item.detail}
                              </span>
                            </span>
                          </span>
                        ) : (
                          <>
                            <span
                              className={`shrink-0 text-[13px] font-medium ${
                                item.kind === 'action'
                                  ? 'text-[var(--accent-link)]'
                                  : 'font-mono text-[var(--ink-primary)]'
                              }`}
                            >
                              {item.kind === 'action' ? item.label : `@${item.label}`}
                            </span>
                            <span
                              className={`min-w-0 flex-1 truncate text-right text-[12px] text-[var(--ink-secondary)] ${
                                item.kind === 'action' ? '' : 'font-mono'
                              }`}
                            >
                              {item.detail}
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          <div
            className={`relative rounded-2xl border bg-[var(--bg-elevated)] px-3.5 pb-2.5 pt-3 ${
              isFileDragActive
                ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft-bg)]'
                : isSessionActive
                  ? 'composer-frame-running border-transparent'
                  : 'border-[var(--border-hairline)]'
            }`}
            style={{ boxShadow: 'var(--shadow-composer)' }}
            onDragEnter={(event) => {
              if (!Array.from(event.dataTransfer.types).includes('Files')) return
              event.preventDefault()
              fileDragDepthRef.current += 1
              setIsFileDragActive(true)
            }}
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.types).includes('Files')) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
              }
            }}
            onDragLeave={(event) => {
              if (!Array.from(event.dataTransfer.types).includes('Files')) return
              fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1)
              if (fileDragDepthRef.current === 0) setIsFileDragActive(false)
            }}
            onDrop={(event) => {
              const hasFiles = Array.from(event.dataTransfer.types).includes('Files')
              const files = Array.from(event.dataTransfer.files)
              if (files.length === 0) {
                for (const item of Array.from(event.dataTransfer.items)) {
                  if (item.kind !== 'file') continue
                  const file = item.getAsFile()
                  if (file) files.push(file)
                }
              }
              if (!hasFiles && files.length === 0) return
              event.preventDefault()
              fileDragDepthRef.current = 0
              setIsFileDragActive(false)
              if (files.length > 0) void handleDroppedFiles(files)
            }}
          >
            {isFileDragActive && (
              <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--accent-soft-bg)]/90 px-4 text-center text-[12.5px] font-medium text-[var(--accent-soft-ink)]">{translate("释放以添加本机文件或目录")}</div>
            )}
            {isEditingHistory && editingMessage && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-subtle)] px-2 py-1.5 text-[12px] text-[var(--ink-secondary)]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <EditPencilIcon size={12} className="shrink-0 text-[var(--accent-link)]" />
                  <span className="shrink-0 font-medium text-[var(--ink-primary)]">{translate("编辑上一条消息")}</span>
                  <span className="truncate">{translate("发送后替换上一轮提问与回复，旧内容不会进入上下文")}</span>
                </span>
                <button
                  type="button"
                  onClick={handleCancelEditMessage}
                  aria-label={translate("取消编辑")}
                  title={translate("取消编辑")}
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <CloseIcon size={9} />
                </button>
              </div>
            )}
            {(planMode || goalMode) && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                {planMode && (
                  <span className="inline-flex h-5 items-center gap-1 rounded-md bg-[var(--accent-soft-bg)] px-1.5 text-[12px] font-medium text-[var(--accent-soft-ink)]">
                    <LightbulbPlanIcon size={11} />
                    <span>{translate("计划模式")}</span>
                    <button
                      type="button"
                      onClick={() => setPlanMode(false)}
                      aria-label={translate("关闭计划模式")}
                      className="inline-flex h-3.5 w-3.5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <CloseIcon size={8} />
                    </button>
                  </span>
                )}
                {goalMode && (
                  <span className="inline-flex h-5 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 text-[12px] font-medium text-[var(--ink-primary)]">
                    <TargetGoalIcon size={11} />
                    <span>{translate("后台目标")}</span>
                    <button
                      type="button"
                      onClick={() => setGoalMode(false)}
                      aria-label={translate("关闭后台目标")}
                      className="inline-flex h-3.5 w-3.5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <CloseIcon size={8} />
                    </button>
                  </span>
                )}
              </div>
            )}

            {pendingImages.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {pendingImages.map((image, index) => (
                  <div
                    key={`${image.name ?? 'image'}-${index}`}
                    className="group relative h-16 w-16 overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]"
                  >
                    <img
                      src={`data:${image.mediaType};base64,${image.data}`}
                      alt={image.name ?? translate("待发送图片")}
                      title={image.name ?? translate("待发送图片")}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => removePendingImage(index)}
                      aria-label={translate("移除图片")}
                      title={translate("移除图片")}
                      className="absolute right-1 top-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white opacity-70 transition-opacity hover:opacity-100"
                    >
                      <CloseIcon size={8} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {imageError && (
              <div className="mb-2 text-[12px] text-[var(--status-err-ink)]">{imageError}</div>
            )}

            <label htmlFor="composer-input" className="sr-only">{translate("输入运维或部署指令")}</label>
            <div className="relative">
              <div
                ref={backdropRef}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[var(--ink-primary)] select-none"
              >
                {renderComposerBackdrop(composerDraft, parsedDraft)}
              </div>
              {visiblePrediction && (
                <div
                  aria-hidden="true"
                  title={visiblePrediction}
                  className="pointer-events-none absolute inset-0 z-[9] flex items-center gap-2 overflow-hidden whitespace-nowrap text-[14px] leading-relaxed"
                >
                  <span className="min-w-0 flex-1 truncate text-[var(--ink-secondary)] opacity-55">
                    {visiblePrediction}
                  </span>
                  <span className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[var(--ink-secondary)]">{translate("Tab 填入")}</span>
                </div>
              )}
              <textarea
                id="composer-input"
                ref={textareaRef}
                rows={1}
                value={composerDraft}
                spellCheck={spellCheck}
                onChange={(e) => {
                  onComposerDraftChange(e.target.value)
                  setCaretPos(e.target.selectionStart ?? e.target.value.length)
                }}
                onPaste={handlePaste}
                onCompositionUpdate={() => syncComposerTextarea()}
                onCompositionEnd={(event) => {
                  onComposerDraftChange(event.currentTarget.value)
                  setCaretPos(
                    event.currentTarget.selectionStart ?? event.currentTarget.value.length
                  )
                }}
                onScroll={(e) => {
                  if (backdropRef.current) {
                    backdropRef.current.scrollTop = e.currentTarget.scrollTop
                  }
                }}
                onClick={(e) => setCaretPos(e.currentTarget.selectionStart ?? composerDraft.length)}
                onKeyUp={(e) => setCaretPos(e.currentTarget.selectionStart ?? composerDraft.length)}
                onSelect={(e) => setCaretPos(e.currentTarget.selectionStart ?? composerDraft.length)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (slashMenuOpen) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setSlashIndex((prev) => (prev + 1) % slashMatches.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setSlashIndex((prev) => (prev - 1 + slashMatches.length) % slashMatches.length)
                      return
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setSlashDismissed(true)
                      return
                    }
                    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                      e.preventDefault()
                      const selected = slashMatches[safeSlashIndex]
                      if (selected) insertSlashCommand(selected)
                      return
                    }
                  }

                  if (mentionMenuOpen) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setMentionIndex((prev) => (prev + 1) % mentionMatches.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setMentionIndex(
                        (prev) => (prev - 1 + mentionMatches.length) % mentionMatches.length
                      )
                      return
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setMentionDismissed(true)
                      return
                    }
                    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                      e.preventDefault()
                      const selected = mentionMatches[safeMentionIndex]
                      if (selected) insertMentionCandidate(selected)
                      return
                    }
                  }

                  if (e.key === 'Escape' && visiblePrediction) {
                    e.preventDefault()
                    setPredictionDismissedKey(predictionContextKey)
                    setReplyPrediction(null)
                    return
                  }

                  if (
                    e.key === 'Tab' &&
                    !e.shiftKey &&
                    !e.altKey &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    visiblePrediction
                  ) {
                    e.preventDefault()
                    const suggestion = visiblePrediction
                    setReplyPrediction(null)
                    onComposerDraftChange(suggestion)
                    setCaretPos(suggestion.length)
                    requestAnimationFrame(() => {
                      const el = textareaRef.current
                      if (!el) return
                      el.focus({ preventScroll: true })
                      el.setSelectionRange(suggestion.length, suggestion.length)
                    })
                    return
                  }

                  if (e.key !== 'Enter') return
                  if (isAgentRunning && e.altKey && !e.shiftKey) {
                    e.preventDefault()
                    handleSubmitMessage('queue')
                    return
                  }
                  const modifierPressed = e.metaKey || e.ctrlKey
                  const shouldSend =
                    sendShortcut === 'mod-enter' ? modifierPressed : !e.shiftKey
                  if (!shouldSend) {
                    const el = e.currentTarget
                    const continuation = continueOrderedList(
                      el.value,
                      el.selectionStart,
                      el.selectionEnd
                    )
                    if (!continuation) return
                    e.preventDefault()
                    onComposerDraftChange(continuation.value)
                    focusComposerAt(continuation.caret)
                    return
                  }
                  e.preventDefault()
                  handleSubmitMessage()
                }}
                placeholder={
                  visiblePrediction
                    ? ''
                    : isEditingHistory
                      ? translate("修改消息后重新发送")
                      : isAgentRunning
                        ? translate("发送以引导当前任务，或按 Alt/⌥ + Enter 排队")
                        : translate("输入任务，/ 选择指令，@ 引用主机、目录或文件")
                }
                className="composer-textarea-overlay relative z-10 block max-h-40 min-h-[26px] w-full resize-none bg-transparent text-[14px] leading-relaxed focus:outline-none"
              />
            </div>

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
                  aria-label={translate("添加文件夹、本地文件、远程主机或切换计划模式")}
                  title={translate("添加")}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                    plusMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <PlusIcon size={15} />
                </button>

                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
                  multiple
                  className="hidden"
                  onChange={handleImageInputChange}
                />
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  aria-label={translate("上传图片")}
                  title={translate("上传图片（也支持直接粘贴）")}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <PaperclipIcon size={15} />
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
                    aria-label={translate("审批策略：{0}", { 0: translate(currentPolicy.label) })}
                    title={translate("审批策略：{0}", { 0: translate(currentPolicy.label) })}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[13px] font-medium transition-colors ${
                      policyPopoverOpen
                        ? 'bg-[var(--bg-active)]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    style={{
                      color:
                        approvalPolicy === 'full-auto'
                          ? 'var(--warning)'
                          : 'var(--ink-secondary)'
                    }}
                  >
                    <PolicyOctagonIcon size={14} className="shrink-0 @[440px]:hidden" />
                    <span className="hidden @[440px]:inline">{translate(currentPolicy.label)}</span>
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
                            {translate(opt.label)}
                          </div>
                          <div className="mt-0.5 text-[12px] leading-snug text-[var(--ink-secondary)]">
                            {translate(opt.hint)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {contextMeterVisible && contextUsage && (
                  <span
                    role="meter"
                    tabIndex={0}
                    aria-label={translate("上下文占用 {0}%：{1}", { 0: contextUsage.percent, 1: visibleContextCategories
                      .map(
                        (item) =>
                          `${item.label} ${formatContextShare(item.tokens, contextUsage.used)}`
                      )
                      .join(translate("，")) })}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={contextUsage.percent}
                    className="group relative hidden h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] tabular-nums @[540px]:inline-flex"
                    style={{ color: contextUsageColor }}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      className="shrink-0 -rotate-90"
                      aria-hidden="true"
                    >
                      <circle
                        cx="6"
                        cy="6"
                        r={CONTEXT_RING_RADIUS}
                        fill="none"
                        stroke="currentColor"
                        strokeOpacity="0.14"
                        strokeWidth="2"
                      />
                      {contextUsage.percent > 0 && (
                        <circle
                          cx="6"
                          cy="6"
                          r={CONTEXT_RING_RADIUS}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeDasharray={CONTEXT_RING_CIRCUMFERENCE}
                          strokeDashoffset={
                            CONTEXT_RING_CIRCUMFERENCE *
                            (1 - contextUsage.percent / 100)
                          }
                        />
                      )}
                    </svg>
                    <span
                      role="tooltip"
                      className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 w-[246px] -translate-x-1/2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5 text-left text-[12px] leading-snug text-[var(--ink-primary)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                      style={{ boxShadow: 'var(--shadow-popover)' }}
                    >
                      <span className="flex items-center justify-between gap-3">
                        <span className="text-[var(--ink-secondary)]">{translate("上下文窗口")}</span>
                        <span className="text-[10.5px] tabular-nums text-[var(--ink-secondary)]">{(translate("约") + " ")}{formatCompactTokenCount(contextUsage.used)} /{' '}
                          {formatCompactTokenCount(contextUsage.windowSize)}
                        </span>
                      </span>
                      <span className="mt-0.5 block text-[15px] font-semibold leading-5">{translate("已用")}{' '}
                        <span
                          className={
                            contextUsageTone === 'normal' ? undefined : 'font-medium'
                          }
                          style={
                            contextUsageTone === 'normal'
                              ? undefined
                              : { color: contextUsageColor }
                          }
                        >
                          {contextUsage.percent}%
                        </span>
                      </span>
                      <span className="mt-2 flex h-1.5 w-full items-center gap-[3px]">
                        {visibleContextCategories.map((item) => (
                          <span
                            key={item.key}
                            aria-hidden="true"
                            className="block h-full min-w-[3px] rounded-full transition-[flex-grow] duration-300 ease-out"
                            style={{
                              flexGrow: item.tokens,
                              flexBasis: 0,
                              backgroundColor: item.color
                            }}
                          />
                        ))}
                      </span>
                      <span className="mt-2 block space-y-1">
                        {visibleContextCategories.map((item) => (
                          <span
                            key={item.key}
                            className="flex items-center justify-between gap-2 text-[11.5px] leading-[18px]"
                          >
                            <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: item.color }}
                              />
                              {item.label}
                            </span>
                            <span className="shrink-0 tabular-nums text-[var(--ink-primary)]">
                              {formatContextShare(item.tokens, contextUsage.used)}
                            </span>
                          </span>
                        ))}
                      </span>
                    </span>
                  </span>
                )}
                {showPredictionLoading && (
                  <span
                    role="status"
                    aria-label={translate("正在预测下一句")}
                    title={translate("正在预测下一句")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--ink-secondary)]"
                  >
                    <ActivityRingIcon size={12} />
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
                    aria-label={translate("当前模型：{0}{1}，思维强度：{2}", { 0: currentModel?.label ?? translate("模型"), 1: currentModel?.providerName ? translate("（{0}）", { 0: currentModel.providerName }) : '', 2: selectedEffortLabel })}
                    title={translate("模型：{0}{1} · 思维强度：{2}", { 0: currentModel?.label ?? translate("模型"), 1: currentModel?.providerName ? ` · ${currentModel.providerName}` : '', 2: selectedEffortLabel })}
                    className="model-capsule inline-flex h-7 min-w-0 max-w-[260px] shrink items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-medium @[480px]:px-3 @[480px]:text-[13px]"
                  >
                    <span className="min-w-0 truncate">
                      {currentModel?.label ?? translate("模型")}
                    </span>
                    {currentModel?.providerName && (
                      <span className="hidden min-w-0 truncate font-normal opacity-85 @[560px]:inline">
                        · {currentModel.providerName}
                      </span>
                    )}
                    {showEffortInTrigger && (
                      <span
                        className={`shrink-0 transition-colors duration-200 ${
                          selectedEffortColor ? '' : 'text-[var(--ink-secondary)]'
                        }`}
                        style={
                          selectedEffortColor ? { color: selectedEffortColor } : undefined
                        }
                      >
                        {selectedEffortLabel}
                      </span>
                    )}
                  </button>

                  {modelPopoverOpen && (
                    <div
                      ref={modelPopoverRef}
                      role="dialog"
                      aria-label={translate("模型与思维强度")}
                      className="absolute bottom-9 right-0 z-30 w-64 max-w-[calc(100vw-32px)] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5"
                      style={{ boxShadow: 'var(--shadow-popover)' }}
                    >
                      {modelPickerView === 'models' ? (
                        <>
                          <div className="flex items-center justify-between">
                            <button
                              type="button"
                              onClick={() => setModelPickerView('effort')}
                              aria-label={translate("返回思维强度")}
                              title={translate("返回")}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                            >
                              <ChevronLeftIcon size={12} />
                            </button>
                            <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">{translate("选择模型")}</span>
                            <span className="h-6 w-6" aria-hidden="true" />
                          </div>

                          <div
                            role="menu"
                            aria-label={translate("可用模型")}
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
                                {translate("暂无可用模型，")}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModelPopoverOpen(false)
                                    onOpenSettings()
                                  }}
                                  aria-label={translate("前往设置扫描接口模型")}
                                  className="inline rounded-sm font-medium text-[var(--accent-link)] underline-offset-2 transition-colors hover:text-[var(--accent)] hover:underline focus-visible:outline-none focus-visible:underline"
                                >{translate("请先在设置中扫描接口模型")}</button>
                                {translate("。")}
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setModelPickerView('models')}
                            title={translate("切换模型")}
                            aria-label={translate("当前模型：{0}，思维强度：{1}，点击切换模型", { 0: currentModel?.label ?? translate("未选择模型"), 1: popoverEffortLabel })}
                            className="mx-auto flex w-fit max-w-full flex-col items-center justify-center rounded-lg px-2 py-1 text-center transition-colors hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)]"
                          >
                            <span className="inline-flex h-[22px] items-center justify-center overflow-hidden">
                              <span
                                key={popoverEffortKey}
                                className="reasoning-effort-label text-[16px] font-semibold leading-[22px] tracking-[-0.02em]"
                                style={{
                                  color: popoverHasExplicitEffort
                                    ? 'var(--reasoning-live-color, var(--accent-link))'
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
                                {currentModel?.label ?? translate("未选择模型")}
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
                                colorTargetRef={modelPopoverRef}
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  setModelPreviewIndex(null)
                                  onChangeReasoningEffort('default')
                                }}
                                aria-label={translate("恢复默认思维强度")}
                                aria-pressed={!popoverHasExplicitEffort}
                                title={translate("恢复默认（由服务端决定）")}
                                className="reasoning-default-button"
                              >
                                <RotateCcw size={14} strokeWidth={1.9} aria-hidden="true" />
                              </button>
                            </div>
                          ) : (
                            <div className="mt-2 rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">{translate("当前模型未提供思维强度可选项，将使用服务端默认值。")}</div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {isAgentRunning && canSend && (
                  <button
                    type="button"
                    aria-label={translate("排队发送")}
                    title={translate("当前任务完成后发送 (Alt/⌥ + Enter)")}
                    onClick={() => handleSubmitMessage('queue')}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    <ListPlus size={16} />
                    <span className="hidden @[480px]:inline">{translate("排队")}</span>
                  </button>
                )}
                {isAgentRunning && (
                  <button
                    type="button"
                    onClick={() => void handleStopExecution()}
                    disabled={stopping}
                    aria-label={translate("停止执行")}
                    title={translate("停止执行")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--btn-solid-bg)] text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-70"
                  >
                    {stopping ? (
                      <ActivityRingIcon size={13} />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="block h-2.5 w-2.5 rounded-[2px] bg-current"
                      />
                    )}
                  </button>
                )}
                {canResumeStopped ? (
                  <button
                    type="button"
                    onClick={handleResumeExecution}
                    aria-label={translate("继续上一条指令")}
                    title={translate("继续上一条指令")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
                  >
                    <PlayIcon size={14} />
                  </button>
                ) : (!isAgentRunning || canSend) && (
                  <button
                    type="button"
                    onClick={() => handleSubmitMessage()}
                    disabled={!canSend}
                    aria-label={isAgentRunning ? translate("引导当前任务") : isEditingHistory ? translate("编辑并重新发送") : translate("发送消息")}
                    title={`${isAgentRunning ? translate("引导当前任务") : isEditingHistory ? translate("编辑并重新发送") : translate("发送")} (${sendShortcut === 'mod-enter' ? 'Ctrl/⌘ + Enter' : 'Enter'})`}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:bg-[var(--bg-hover)] disabled:text-[var(--ink-secondary)]"
                  >
                    <ArrowUpIcon size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <ImageLightbox image={imagePreview} onClose={() => setImagePreview(null)} />
    </main>
  )
}
