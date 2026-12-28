import { generateText } from 'ai'
import {
  deriveThreadTitleFromPrompt,
  expandComposerCommandContext,
  parseComposerInput
} from '@shared/composer-directives'
import { formatHostMentions } from '@shared/host-mentions'
import type { ProjectCustomCommand } from '@shared/types'
import { buildReasoningProviderOptions, createOpenAICompatibleModel } from './llm-helpers'
import type {
  ComposerPredictionConfig,
  ComposerPredictionMessage
} from './composer-prediction'

const MAX_TITLE_CHARS = 32
const MAX_TITLE_MESSAGE_CHARS = 700
const MAX_TITLE_HISTORY_MESSAGES = 24
const TITLE_HEAD_MESSAGES = 4

const UNABLE_TITLE_PATTERNS = [
  /^(?:无法|不能|未能|难以)(?:根据[^，,。.!！\n]{0,20})?(?:有效)?(?:生成|总结|概括|提取|命名|确定)(?:有效)?(?:的)?(?:会话|对话)?标题(?:$|[，,。.!！；;：:\s（(]|因为|由于|内容|信息)/u,
  /^(?:会话|对话|输入|提供(?:的)?)?(?:内容|信息)(?:不足|过少|太少|有限)(?:$|[，,。.!！；;：:\s（(]|无法|不能|难以)/u,
  /^(?:对话|会话|输入)?(?:无实质内容|没有实质内容|无有效内容)(?:$|[，,。.!！；;：:\s（(]|的(?:单字符|输入|内容|对话|信息|提示|问题))/u,
  /^(?:标题)?(?:生成|总结|概括|提取)(?:失败|不可用)/u,
  /^(?:unable|cannot|can't|could not)\s+(?:to\s+)?(?:generate|create|summarize|title)\b/i,
  /^(?:insufficient|not enough)\s+(?:content|information|input)\b/i
]

function truncateTitleInput(content: string): string {
  const trimmed = content.trim()
  if (trimmed.length <= MAX_TITLE_MESSAGE_CHARS) return trimmed
  return `${trimmed.slice(0, MAX_TITLE_MESSAGE_CHARS)}…`
}

function selectTitleHistory(
  messages: readonly ComposerPredictionMessage[]
): ComposerPredictionMessage[] {
  const nonEmpty = messages.filter((message) => message.content.trim().length > 0)
  const tailCount = MAX_TITLE_HISTORY_MESSAGES - TITLE_HEAD_MESSAGES
  const selected =
    nonEmpty.length <= MAX_TITLE_HISTORY_MESSAGES
      ? nonEmpty
      : [...nonEmpty.slice(0, TITLE_HEAD_MESSAGES), ...nonEmpty.slice(-tailCount)]
  return selected.map((message) => ({
    role: message.role,
    content: truncateTitleInput(message.content)
  }))
}

function cleanTitleOutput(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  text = text.replace(/^```[a-zA-Z]*\s*|\s*```$/g, '').trim()
  text = text.replace(/^(会话)?标题\s*[:：]\s*/u, '').trim()
  text = text.replace(/^[#>*\-\s]+/u, '').trim()
  text = text.replace(/^["'“”‘’《》【】\[\]]+|["'“”‘’《》【】\[\]]+$/gu, '').trim()
  text =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  text = text.replace(/\s+/g, ' ').trim()
  text = text.replace(/[。.!！?？:：;；,，、\s]+$/u, '').trim()
  return text
}

function looksLikeUnableTitle(text: string): boolean {
  const candidate = text.replace(/^(?:(?:很|非常)?抱歉|对不起)[，,。.!！:：\s]*/u, '')
  return UNABLE_TITLE_PATTERNS.some((pattern) => pattern.test(candidate))
}

export function isThreadTitleGenerationFailure(raw: string): boolean {
  const text = cleanTitleOutput(raw)
  return Boolean(text) && looksLikeUnableTitle(text)
}

export function isSlashCommandThreadTitle(
  title: string,
  projectCommands: readonly ProjectCustomCommand[] = []
): boolean {
  const trimmed = title.trim()
  if (!/^\/[a-zA-Z][a-zA-Z0-9_-]*$/.test(trimmed)) return false
  return Boolean(
    parseComposerInput(trimmed, [], [], [], [], [], projectCommands).slashCommand
  )
}

export function expandThreadTitleMessageContexts(
  messages: readonly ComposerPredictionMessage[],
  projectCommands: readonly ProjectCustomCommand[] = []
): ComposerPredictionMessage[] {
  return messages.map((message) =>
    message.role === 'user'
      ? {
          ...message,
          content: expandComposerCommandContext(formatHostMentions(message.content), projectCommands)
        }
      : message
  )
}

export function normalizeThreadTitle(raw: string): string | null {
  let text = cleanTitleOutput(raw)
  if (!text) return null
  if (looksLikeUnableTitle(text)) return null
  if (/^(新对话|新会话|临时对话|未命名会话|会话|对话)$/u.test(text)) return null
  const chars = Array.from(text)
  if (chars.length > MAX_TITLE_CHARS) {
    text = chars.slice(0, MAX_TITLE_CHARS).join('').trim()
  }
  return text.length >= 2 ? text : null
}

export function deriveFallbackThreadTitle(
  messages: readonly ComposerPredictionMessage[],
  projectCommands: readonly ProjectCustomCommand[] = []
): string | null {
  const firstUserMessage = messages.find(
    (message) => message.role === 'user' && message.content.trim().length > 0
  )
  if (!firstUserMessage) return null
  const title = deriveThreadTitleFromPrompt(
    firstUserMessage.content,
    [],
    [],
    projectCommands
  )
    .replace(/\s+/g, ' ')
    .trim()
  return title || null
}

export async function summarizeThreadTitle(params: {
  messages: readonly ComposerPredictionMessage[]
  projectCommands?: readonly ProjectCustomCommand[]
  currentTitle?: string
  config: ComposerPredictionConfig
  abortSignal?: AbortSignal
}): Promise<string | null> {
  const contextualMessages = expandThreadTitleMessageContexts(
    params.messages,
    params.projectCommands
  )
  const history = selectTitleHistory(contextualMessages)
  if (history.length === 0) return null

  const model = createOpenAICompatibleModel({
    ...params.config,
    providerName: params.config.providerName ?? 'ggterm-thread-title'
  })
  const transcript = history
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`)
    .join('\n\n')

  const result = await generateText({
    model,
    instructions: [
      'You title infrastructure operations and development conversation threads.',
      'Read the conversation and summarize its overall topic, main systems, and goal into one concise title.',
      'Use the same language as the conversation (Chinese by default).',
      'Prefer 6-18 Chinese characters or at most 8 English words; never exceed 32 characters.',
      'Be specific: mention key hosts, services, systems, or tasks when relevant.',
      'Avoid generic words such as 会话、对话、聊天、问题、助手、总结.',
      "Never explain that a title cannot be generated; if the conversation is too short, reuse a concise version of the user's message.",
      'Output ONLY the title. No quotes, markdown, numbering, labels, explanations, or trailing punctuation.'
    ].join('\n'),
    prompt: `${params.currentTitle ? `当前标题（可能已过时，可改进）：${params.currentTitle}\n\n` : ''}对话记录：\n${transcript}\n\n请输出更新后的简洁标题：`,
    temperature: 0.3,
    maxOutputTokens: 512,
    maxRetries: 0,
    ...buildReasoningProviderOptions(params.config.reasoningEffort),
    ...(params.abortSignal ? { abortSignal: params.abortSignal } : {})
  })

  return normalizeThreadTitle(result.text ?? '')
}
