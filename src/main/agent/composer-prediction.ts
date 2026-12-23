import { generateText } from 'ai'
import type { ModelPreset, ReasoningEffort } from '@shared/types'
import { buildReasoningProviderOptions, createOpenAICompatibleModel } from './llm-helpers'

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
const MAX_LATEST_ASSISTANT_CHARS = 8_000
const MAX_OLDER_MESSAGE_CHARS = 2_000
const MAX_PREDICTION_TOTAL_CHARS = 16_000
const MAX_PREDICTION_CHARS = 140
const TRUNCATION_MARKER = '\n…\n'
const HEAD_RATIO = 0.35
const FAST_MODEL_HINT_PATTERN = /\b(?:flash|mini|fast|haiku|lite|small|turbo|nano)\b/i

function truncateForPrompt(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  const available = maxChars - TRUNCATION_MARKER.length
  if (available <= 0) {
    return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`
  }
  const headChars = Math.floor(available * HEAD_RATIO)
  const tailChars = available - headChars
  return `${trimmed.slice(0, headChars).trimEnd()}${TRUNCATION_MARKER}${trimmed
    .slice(-tailChars)
    .trimStart()}`
}

function normalizeForComparison(text: string): string {
  return text.replace(/[\s"'“”‘’`*_~]/g, '').toLowerCase()
}

export function extractComposerClosingPrompt(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
  for (
    let index = paragraphs.length - 1;
    index >= Math.max(0, paragraphs.length - 4);
    index -= 1
  ) {
    const paragraph = paragraphs[index] ?? ''
    const sentences = paragraph
      .split(/(?<=[。！？!?])|\n+/u)
      .map((sentence) => sentence.trim())
      .filter(Boolean)
    for (let sentenceIndex = sentences.length - 1; sentenceIndex >= 0; sentenceIndex -= 1) {
      const sentence = sentences[sentenceIndex] ?? ''
      if (/[？?]$/.test(sentence)) return sentence
    }
    if (
      index === paragraphs.length - 1 &&
      /^(?:下一步|建议|可选|接下来)/.test(paragraph) &&
      paragraph.length <= 800
    ) {
      return paragraph
    }
  }
  return ''
}

export function normalizeComposerPrediction(raw: string, latestAssistantText = ''): string | null {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  text = text.replace(/^```[a-zA-Z]*\s*|\s*```$/g, '').trim()
  text = text
    .replace(
      /^(?:建议回复|预测回复|下一句|用户|回复|assistant|user|suggested reply|prediction)\s*[:：]\s*/iu,
      ''
    )
    .trim()
  text = text.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
  text = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? ''
  text = text.replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (/^\[?(none|null|n\/a)\]?$/i.test(text) || text === '无') return null
  const closingPrompt = extractComposerClosingPrompt(latestAssistantText)
  if (closingPrompt.length >= 6) {
    const normalizedClosing = normalizeForComparison(closingPrompt)
    const normalizedText = normalizeForComparison(text)
    const echoesWholePrompt =
      normalizedText === normalizedClosing ||
      (normalizedText.length >= 12 &&
        normalizedClosing.includes(normalizedText) &&
        normalizedClosing.length - normalizedText.length <= 8)
    const echoesAssistantOffer =
      /^(?:要不要我|需要我|我可以|我来帮你|我可以帮)/u.test(text) &&
      /^(?:要不要我|需要我|我可以|我来帮你|我可以帮)/u.test(closingPrompt)
    if (echoesWholePrompt || echoesAssistantOffer) {
      return null
    }
  }
  if (text.length > MAX_PREDICTION_CHARS) {
    text = `${text.slice(0, MAX_PREDICTION_CHARS).trim()}…`
  }
  return text.length >= 2 ? text : null
}

export function buildComposerPredictionHistory(
  messages: readonly ComposerPredictionMessage[]
): ComposerPredictionMessage[] {
  const nonEmpty = messages
    .filter((message) => message.content.trim().length > 0)
    .slice(-MAX_PREDICTION_HISTORY)
  const selected: ComposerPredictionMessage[] = []
  let remainingChars = MAX_PREDICTION_TOTAL_CHARS
  for (let index = nonEmpty.length - 1; index >= 0 && remainingChars > 0; index -= 1) {
    const message = nonEmpty[index]
    if (!message) continue
    const isLatestAssistant = index === nonEmpty.length - 1 && message.role === 'assistant'
    const perMessageLimit = isLatestAssistant
      ? MAX_LATEST_ASSISTANT_CHARS
      : MAX_OLDER_MESSAGE_CHARS
    const content = truncateForPrompt(
      message.content,
      Math.min(perMessageLimit, remainingChars)
    )
    if (!content) continue
    selected.unshift({ role: message.role, content })
    remainingChars -= content.length
  }
  return selected
}

export function selectComposerPredictionText(
  role: 'user' | 'assistant',
  textParts: readonly string[]
): string {
  const normalized = textParts.map((part) => part.trim()).filter(Boolean)
  return role === 'assistant' ? normalized.at(-1) ?? '' : normalized.join('\n')
}

function normalizeBaseURL(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

export function findFastPredictionModelPreset(
  presets: readonly ModelPreset[],
  current: { modelId: string; baseURL: string; providerName?: string },
  fallbackBaseURL: string
): ModelPreset | null {
  const currentModelId = current.modelId.trim().toLowerCase()
  const currentBaseURL = normalizeBaseURL(current.baseURL || fallbackBaseURL)
  const currentProviderName = current.providerName?.trim().toLowerCase() ?? ''
  if (!currentModelId || !currentBaseURL) return null
  return (
    presets.find((preset) => {
      const presetBaseURL = normalizeBaseURL(preset.baseURL || fallbackBaseURL)
      const presetProviderName = preset.providerName?.trim().toLowerCase() ?? ''
      return (
        preset.modelId.trim().toLowerCase() !== currentModelId &&
        presetBaseURL === currentBaseURL &&
        (!currentProviderName ||
          !presetProviderName ||
          presetProviderName === currentProviderName) &&
        FAST_MODEL_HINT_PATTERN.test(`${preset.id} ${preset.label} ${preset.modelId}`)
      )
    }) ?? null
  )
}

export async function predictNextUserMessage(params: {
  messages: readonly ComposerPredictionMessage[]
  config: ComposerPredictionConfig
  contextLabel?: string
  abortSignal?: AbortSignal
}): Promise<string | null> {
  const history = buildComposerPredictionHistory(params.messages)
  if (history.length === 0) return null

  const model = createOpenAICompatibleModel({
    providerName: params.config.providerName ?? 'ggterm-composer-prediction',
    baseURL: params.config.baseURL,
    apiKey: params.config.apiKey,
    modelId: params.config.modelId
  })
  const transcript = history
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`)
    .join('\n\n')
  const latestAssistantMessage = [...params.messages]
    .reverse()
    .find((message) => message.role === 'assistant' && message.content.trim().length > 0)
  const closingPrompt = latestAssistantMessage
    ? extractComposerClosingPrompt(latestAssistantMessage.content)
    : ''
  const promptSections = [
    params.contextLabel ? `会话上下文：${params.contextLabel}` : '',
    `最近对话：\n${transcript}`,
    closingPrompt
      ? `最后一条助手回复的结尾（优先回应该问题、提议或下一步）：\n${closingPrompt}`
      : ''
  ].filter(Boolean)

  const result = await generateText({
    model,
    instructions: [
      'You are the composer prediction sampler for an infrastructure operations chat.',
      'Predict the single next message the human user is most likely to send.',
      'Output ONLY the predicted user message, in the same language as the conversation.',
      'Keep it concise: one natural follow-up sentence, ideally under 40 Chinese characters or 90 Latin characters.',
      'Treat the latest assistant final reply as authoritative, especially its final question, proposal, or explicitly suggested next step.',
      "If the assistant ends by asking whether to proceed or proposing a next action, predict the user's direct natural reply to that last prompt.",
      'Do not revive an earlier side finding, progress update, or resolved question unless the final reply explicitly refers to it.',
      "Never echo the assistant's question back to the user.",
      'Never answer as the assistant. Never include labels, quotes, markdown fences, or explanations.',
      'If no meaningful follow-up is likely, output exactly [NONE].'
    ].join('\n'),
    prompt: `${promptSections.join('\n\n')}\n\n预测用户接下来最可能发送的一条消息：`,
    temperature: 0.2,
    maxOutputTokens: 96,
    maxRetries: 0,
    ...buildReasoningProviderOptions(params.config.reasoningEffort),
    ...(params.abortSignal ? { abortSignal: params.abortSignal } : {})
  })

  return normalizeComposerPrediction(result.text ?? '', latestAssistantMessage?.content ?? '')
}
