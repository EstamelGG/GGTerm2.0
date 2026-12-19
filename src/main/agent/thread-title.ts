import { generateText } from 'ai'
import { buildReasoningProviderOptions, createOpenAICompatibleModel } from './llm-helpers'
import type {
  ComposerPredictionConfig,
  ComposerPredictionMessage
} from './composer-prediction'

const MAX_TITLE_CHARS = 32
const MAX_TITLE_MESSAGE_CHARS = 700
const MAX_TITLE_HISTORY_MESSAGES = 24
const TITLE_HEAD_MESSAGES = 4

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

function normalizeThreadTitle(raw: string): string | null {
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
  if (!text) return null
  if (/^(新对话|新会话|临时对话|未命名会话|会话|对话)$/u.test(text)) return null
  const chars = Array.from(text)
  if (chars.length > MAX_TITLE_CHARS) {
    text = chars.slice(0, MAX_TITLE_CHARS).join('').trim()
  }
  return text.length >= 2 ? text : null
}

export async function summarizeThreadTitle(params: {
  messages: readonly ComposerPredictionMessage[]
  currentTitle?: string
  config: ComposerPredictionConfig
  abortSignal?: AbortSignal
}): Promise<string | null> {
  const history = selectTitleHistory(params.messages)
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
