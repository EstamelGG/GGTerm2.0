import type { ReactNode } from 'react'
import { getLanguage, translate } from '@shared/i18n'
import { parseComposerInput, type ResolvedMention, type SlashCommandDef } from '@shared/composer-directives'
import { SUB_AGENT_STATUS_LABELS } from '@shared/subagent-status'
import type { UserChoiceResponsePayload, UserChoiceResponseResult } from '@shared/ipc'
import type {
  ChatMessage,
  HostRecord,
  ImageAttachmentInput,
  MessagePart,
  ProjectCustomCommand,
  SubAgentRun,
  ThreadRecord
} from '@shared/types'
import { Button, IconButton } from './Button'
import { CheckIcon, CopyIcon, EditPencilIcon, SubAgentGlyph } from './Icons'
import type { ImageLightboxSource } from './ImageLightbox'
import { MarkdownBlocks } from './MarkdownBlocks'
import { ModelChangeNotice } from './ModelChangeNotice'
import { TaskActivity } from './TaskActivity'
import { UserChoiceCard } from './UserChoiceCard'
import { SecretRequestCard } from './SecretRequest'
import { formatHostAlias } from '../utils/host-alias'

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

interface ChatMessageViewProps {
  msg: ChatMessage
  hosts: HostRecord[]
  selectedLocalDirs: string[]
  selectedLocalFiles: string[]
  projectCommands?: ProjectCustomCommand[]
  threadSubAgents: SubAgentRun[]
  initialNotice?: ReactNode
  modelChange?: NonNullable<ThreadRecord['modelChanges']>[number]
  entering: boolean
  isLatestUserMessage: boolean
  canEditLastUserMessage: boolean
  isEditingThisMessage: boolean
  hasAssistantContinuation: boolean
  copiedId: string | null
  handleStartEditMessage: (msg: ChatMessage) => void
  handleCopyCommand: (id: string, text: string) => void
  insertSlashCommand: (command: SlashCommandDef) => void
  setImagePreview: (image: ImageLightboxSource) => void
  onOpenHostShell: (id: string) => void
  onOpenSubAgentsDrawer: (id?: string) => void
  onOpenAuditDrawer: (hostId?: string) => void
  onOpenExecSessionView: (sessionId: string) => void
  onRespondUserChoice: (
    messageId: string,
    toolCallId: string,
    payload: UserChoiceResponsePayload
  ) => Promise<UserChoiceResponseResult>
}

export function ChatMessageView({
  msg,
  hosts,
  selectedLocalDirs,
  selectedLocalFiles,
  projectCommands,
  threadSubAgents,
  initialNotice,
  modelChange,
  entering,
  isLatestUserMessage,
  canEditLastUserMessage,
  isEditingThisMessage,
  hasAssistantContinuation,
  copiedId,
  handleStartEditMessage,
  handleCopyCommand,
  insertSlashCommand,
  setImagePreview,
  onOpenHostShell,
  onOpenSubAgentsDrawer,
  onOpenAuditDrawer,
  onOpenExecSessionView,
  onRespondUserChoice
}: ChatMessageViewProps) {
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
          <div className="min-w-0 max-w-[94%] @[480px]:max-w-[82%] select-text break-words rounded-2xl bg-[var(--bg-bubble)] px-4 py-2 ui-message text-[var(--ink-primary)]">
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
                  projectCommands
                )
              }
            />
          </div>
        </div>
      )}
    </>
  )

  if (msg.role === 'user') {
    const text = msg.parts
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const userImages = msg.parts.filter(
      (p): p is Extract<MessagePart, { type: 'image' }> => p.type === 'image'
    )
    const isCopied = copiedId === msg.id
    return (
      <div
        className={`history-item group flex flex-col items-end gap-1.5 pb-4 @[480px]:pb-5 ${
          entering ? 'user-message-enter' : ''
        }`}
      >
        {initialNotice}
        {renderUserContent(text, userImages)}
        {(text.length > 0 || userImages.length > 0) && (
          <div className="flex w-full items-center justify-end gap-1.5">
            {isLatestUserMessage && (
              <IconButton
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
                className={isEditingThisMessage
                  ? 'text-[var(--accent-link)]'
                  : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}
              >
                <EditPencilIcon size={11} />
              </IconButton>
            )}
            {text.length > 0 && (
              <IconButton
                onClick={() => handleCopyCommand(msg.id, text)}
                aria-label={isCopied ? translate("已复制消息") : translate("复制消息")}
                title={isCopied ? translate("已复制") : translate("复制")}
                className={isCopied
                  ? 'text-[var(--accent-link)]'
                  : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}
              >
                {isCopied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
              </IconButton>
            )}
            <span
              title={translate("发送时间：{0}", { 0: formatMessageFullTimestamp(msg.createdAt) })}
              className="ui-metadata tabular-nums text-[var(--ink-secondary)] opacity-65"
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
  const isAssistantCopied = copiedId === msg.id
  const assistantCompletedAt = !msg.isStreaming
    ? msg.completedAt ?? msg.createdAt
    : null
  return (
    <article
      className="history-item group min-w-0 select-text space-y-3 pb-4 @[480px]:pb-5"
    >
      <TaskActivity
        message={msg}
        onSelectCommand={insertSlashCommand}
        onOpenAuditDrawer={onOpenAuditDrawer}
        onOpenExecSessionView={onOpenExecSessionView}
        renderSteering={(part) => (
          <div key={part.id} className="flex flex-col items-end gap-1.5">
            {renderUserContent(part.text, part.images)}
            <span className="ui-status-label text-[var(--ink-secondary)]">{translate("已引导当前任务")}</span>
          </div>
        )}
        renderSubAgents={(part) => {
          const partRuns =
            part.runIds.length > 0
              ? threadSubAgents.filter((run) => part.runIds.includes(run.id))
              : threadSubAgents
          return (
            <div key={part.id} className="space-y-1 ui-item-title text-[var(--ink-secondary)]">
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
                        <span className="ml-1.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono ui-metadata text-[var(--ink-secondary)]">
                          {run.modelLabel || run.modelId}
                        </span>
                      ) : null}
                      {' · '}
                      <span className="font-mono ui-metadata">{formatHostAlias(run.hostAlias)}</span>{' '}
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
        <div data-density="dense" className="flex items-center gap-1.5 pt-0.5">
          {assistantText.length > 0 && (
            <Button
              compact
              variant="ghost"
              onClick={() => handleCopyCommand(msg.id, assistantText)}
              aria-label={isAssistantCopied ? translate("已复制回复") : translate("复制回复")}
              title={isAssistantCopied ? translate("已复制") : translate("复制回复")}
              className={isAssistantCopied
                ? 'text-[var(--accent-link)]'
                : 'opacity-60 group-hover:opacity-100 focus-visible:opacity-100'}
            >
              {isAssistantCopied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
              <span>{isAssistantCopied ? translate("已复制") : translate("复制")}</span>
            </Button>
          )}
          {assistantCompletedAt !== null && (
            <span
              title={translate("回复完成时间：{0}", { 0: formatMessageFullTimestamp(assistantCompletedAt) })}
              className="ui-metadata tabular-nums text-[var(--ink-secondary)] opacity-65"
            >
              {formatMessageTimestamp(assistantCompletedAt)}
            </span>
          )}
        </div>
      )}
      {modelChange && <ModelChangeNotice change={modelChange} />}
    </article>
  )
}
