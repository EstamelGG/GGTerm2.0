import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { generateText } from 'ai'
import type { ReasoningEffort } from '@shared/types'

export interface ComposerPredictionMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ComposerPredictionConfig {
  baseURL: string
  apiKey: string
  modelId: string
  providerName?: string
  reasoningEffort?: ReasoningEffort
}

const MAX_PREDICTION_HISTORY = 8
const MAX_PREDICTION_MESSAGE_CHARS = 1_200
const MAX_PREDICTION_CHARS = 140

function truncateForPrompt(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars)}…`
}

function normalizePrediction(raw: string): string | null {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  text = text.replace(/^```[a-zA-Z]*\s*|\s*```$/g, '').trim()
  text = text.replace(/^(建议回复|预测回复|下一句|用户|回复)\s*[:：]\s*/u, '').trim()
  text = text.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
  text = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? ''
  text = text.replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (/^\[?(none|null|n\/a)\]?$/i.test(text) || text === '无') return null
  if (text.length > MAX_PREDICTION_CHARS) {
    text = `${text.slice(0, MAX_PREDICTION_CHARS).trim()}…`
  }
  return text.length >= 2 ? text : null
}

export async function predictNextUserMessage(params: {
  messages: readonly ComposerPredictionMessage[]
  config: ComposerPredictionConfig
  contextLabel?: string
  abortSignal?: AbortSignal
}): Promise<string | null> {
  const history = params.messages
    .filter((message) => message.content.trim().length > 0)
    .slice(-MAX_PREDICTION_HISTORY)
    .map((message) => ({
      role: message.role,
      content: truncateForPrompt(message.content, MAX_PREDICTION_MESSAGE_CHARS)
    }))
  if (history.length === 0) return null

  const provider = createOpenAICompatible({
    name: params.config.providerName ?? 'ggterm-composer-prediction',
    baseURL: params.config.baseURL.trim().replace(/\/+$/, ''),
    apiKey: params.config.apiKey
  })
  const transcript = history
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`)
    .join('\n\n')

  const result = await generateText({
    model: provider(params.config.modelId),
    instructions: [
      'You predict the next message the human user is most likely to send in an infrastructure operations chat.',
      'Output ONLY the predicted user message, in the same language as the conversation.',
      'Keep it concise: one natural follow-up sentence, ideally under 40 Chinese characters or 90 Latin characters.',
      'It can be a confirmation, a useful next step, or a clarifying follow-up grounded in the assistant reply.',
      'Never answer as the assistant. Never include labels, quotes, markdown fences, or explanations.',
      'If no meaningful follow-up is likely, output exactly [NONE].'
    ].join('\n'),
    prompt: `${params.contextLabel ? `会话上下文：${params.contextLabel}\n\n` : ''}最近对话：\n${transcript}\n\n预测用户接下来最可能发送的一条消息：`,
    temperature: 0.4,
    maxOutputTokens: 128,
    maxRetries: 0,
    ...(params.config.reasoningEffort && params.config.reasoningEffort !== 'default'
      ? {
          providerOptions: {
            openaiCompatible: { reasoningEffort: params.config.reasoningEffort }
          }
        }
      : {}),
    ...(params.abortSignal ? { abortSignal: params.abortSignal } : {})
  })

  return normalizePrediction(result.text ?? '')
}
