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
const MAX_LATEST_USER_CHARS = 4_000
const MAX_OLDER_MESSAGE_CHARS = 2_000
const MAX_RECENT_USER_MESSAGES = 4
const MAX_RECENT_USER_TOTAL_CHARS = 4_000
const MAX_RECENT_USER_MESSAGE_CHARS = 2_000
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
  let lastUserIndex = -1
  for (let index = nonEmpty.length - 1; index >= 0; index -= 1) {
    if (nonEmpty[index]?.role === 'user') {
      lastUserIndex = index
      break
    }
  }
  const selected: ComposerPredictionMessage[] = []
  let remainingChars = MAX_PREDICTION_TOTAL_CHARS
  for (let index = nonEmpty.length - 1; index >= 0 && remainingChars > 0; index -= 1) {
    const message = nonEmpty[index]
    if (!message) continue
    const isLatestAssistant = index === nonEmpty.length - 1 && message.role === 'assistant'
    const perMessageLimit = isLatestAssistant
      ? MAX_LATEST_ASSISTANT_CHARS
      : index === lastUserIndex
        ? MAX_LATEST_USER_CHARS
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

export function selectComposerPredictionUserIntent(
  messages: readonly ComposerPredictionMessage[]
): string[] {
  const userMessages = messages.filter(
    (message) => message.role === 'user' && message.content.trim().length > 0
  )
  const selected: string[] = []
  let remainingChars = MAX_RECENT_USER_TOTAL_CHARS
  for (
    let index = userMessages.length - 1;
    index >= 0 &&
    selected.length < MAX_RECENT_USER_MESSAGES &&
    remainingChars > 0;
    index -= 1
  ) {
    const message = userMessages[index]
    if (!message) continue
    const content = truncateForPrompt(
      message.content,
      Math.min(MAX_RECENT_USER_MESSAGE_CHARS, remainingChars)
    )
    if (!content) continue
    selected.unshift(content)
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
  const latestAssistantMessage = [...params.messages]
    .reverse()
    .find((message) => message.role === 'assistant' && message.content.trim().length > 0)
  const closingPrompt = latestAssistantMessage
    ? extractComposerClosingPrompt(latestAssistantMessage.content)
    : ''
  const recentUserMessages = selectComposerPredictionUserIntent(params.messages)
  const latestAssistantForPrompt = latestAssistantMessage
    ? truncateForPrompt(latestAssistantMessage.content, MAX_LATEST_ASSISTANT_CHARS)
    : ''
  const transcriptMessages =
    history.at(-1)?.role === 'assistant' ? history.slice(0, -1) : history
  const earlierTranscript = transcriptMessages
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`)
    .join('\n\n')
  const { instructions, prompt } = buildComposerPredictionPrompt({
    contextLabel: params.contextLabel,
    recentUserMessages,
    latestAssistantMessage: latestAssistantForPrompt,
    earlierTranscript,
    closingPrompt
  })

  const result = await generateText({
    model,
    instructions,
    prompt,
    temperature: 0.2,
    maxOutputTokens: 96,
    maxRetries: 0,
    ...buildReasoningProviderOptions(params.config.reasoningEffort),
    ...(params.abortSignal ? { abortSignal: params.abortSignal } : {})
  })

  return normalizeComposerPrediction(result.text ?? '', latestAssistantMessage?.content ?? '')
}

export function buildComposerPredictionPrompt(params: {
  contextLabel?: string
  recentUserMessages: readonly string[]
  latestAssistantMessage?: string
  earlierTranscript?: string
  closingPrompt?: string
}): { instructions: string; prompt: string } {
  const instructions = [
    'You are the composer prediction engine for an infrastructure operations chat.',
    "Infer the human user's CURRENT intent from their recent messages, combine it with the assistant's latest final reply, and predict the single next message the user is most likely to send to move their own goal forward.",
    'Intent rules:',
    '- Recency is authoritative: the newest user messages define the current goal, constraints and preferences. Earlier messages are background only.',
    '- If the user changed topic, narrowed scope, corrected course, cancelled a direction, or moved on, drop the superseded goal. Never resurrect an abandoned goal unless the newest user messages return to it.',
    '- A short continuation such as "继续" inherits the goal from the immediately preceding user messages and the assistant reply.',
    'Assistant reply rules:',
    "- The assistant's latest final reply is the immediate state of the work: what was completed, found, proposed or asked. Judge it against the user's CURRENT intent.",
    "- If the assistant advanced the current intent and asks a question or proposes a next step, predict the user's natural confirmation, choice, correction or refinement.",
    "- If the assistant's reply is incomplete, drifted to an old goal, or asks something misaligned with the current intent, predict the user's redirect or the concrete next request that steers back toward the current goal instead of blindly agreeing.",
    '- When the assistant has finished the current goal, predict a concise acceptance or the most natural follow-up step.',
    'Output rules:',
    "- Stay in the user's language, vocabulary, tone and level of detail.",
    '- Write as the user speaking to the assistant. Never answer as the assistant and never echo the assistant\'s question.',
    '- Prefer a specific, actionable message over a generic acknowledgement when work remains.',
    '- Output ONLY one natural message, ideally under 40 Chinese characters or 90 Latin characters. No labels, quotes, markdown fences or explanations.',
    '- Output exactly [NONE] only when no plausible follow-up exists.'
  ].join('\n')

  const promptSections = [
    params.contextLabel ? `会话上下文：${params.contextLabel}` : '',
    params.recentUserMessages.length > 0
      ? `用户最近的消息（从旧到新；最后一条代表当前意图。若用户已改变、收窄或取消目标，以最新消息为准，忽略被取代的旧目标）：\n${params.recentUserMessages
          .map((message, index) => `${index + 1}. ${message}`)
          .join('\n')}`
      : '',
    params.latestAssistantMessage
      ? `Agent 上一步最终回答（判断当前目标推进到哪一步、还缺什么、最后在问什么）：\n${params.latestAssistantMessage}`
      : '',
    params.earlierTranscript
      ? `更早的对话摘录（仅作背景，遇到目标变更时以用户最新消息为准）：\n${params.earlierTranscript}`
      : '',
    params.closingPrompt
      ? `上一步回答的结尾（仅作衔接参考；先判断它是否仍对应当前用户意图，再决定确认、修正还是推进下一步）：\n${params.closingPrompt}`
      : ''
  ].filter(Boolean)

  return {
    instructions,
    prompt: `${promptSections.join('\n\n')}\n\n综合用户当前意图与 Agent 上一步回答，预测用户接下来最可能发送的一条消息：`
  }
}
