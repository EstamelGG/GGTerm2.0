import type {
  ChatMessage,
  MessagePart,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate
} from './types'
import { i18n, translate } from './i18n'

export const USER_STOPPED_TEXT = '已停止执行。'
const STOPPED_TEXT_LANGUAGES = ['zh-CN', 'en-US'] as const

export function getUserStoppedText(): string {
  return translate(USER_STOPPED_TEXT)
}

export function isUserStoppedAssistantMessage(
  message: ChatMessage | null | undefined
): boolean {
  if (!message || message.role !== 'assistant' || message.isStreaming) return false
  const stoppedTexts = new Set([
    USER_STOPPED_TEXT,
    ...STOPPED_TEXT_LANGUAGES.map((language) => i18n.t(USER_STOPPED_TEXT, { lng: language }))
  ])
  return message.parts.some(
    (part) => part.type === 'text' && stoppedTexts.has(part.text.trim())
  )
}

/**
 * Applies a coalesced streaming delta using structural sharing so unchanged
 * messages and unchanged historical parts preserve exact object identity.
 */
export function applyStreamDelta(
  messages: readonly ChatMessage[],
  chunk: StreamCoalescedChunk
): ChatMessage[] {
  const msgIndex = messages.findIndex((m) => m.id === chunk.messageId)
  if (msgIndex === -1) {
    return messages as ChatMessage[]
  }

  const target = messages[msgIndex]
  if (!target || target.isStreaming === false) {
    return messages as ChatMessage[]
  }

  const nextParts = applyPartDelta(target.parts, chunk)
  if (nextParts === target.parts) {
    return messages as ChatMessage[]
  }

  const nextMessages = messages.slice()
  nextMessages[msgIndex] = {
    ...target,
    parts: nextParts
  }
  return nextMessages
}

export function applyStreamPartUpdate(
  messages: readonly ChatMessage[],
  update: StreamPartUpdate
): ChatMessage[] {
  const msgIndex = messages.findIndex((message) => message.id === update.messageId)
  if (msgIndex === -1) {
    return messages as ChatMessage[]
  }

  const target = messages[msgIndex]
  if (!target) {
    return messages as ChatMessage[]
  }

  const partIndex = target.parts.findIndex((part) => part.id === update.part.id)
  if (partIndex !== -1 && target.parts[partIndex] === update.part) {
    return messages as ChatMessage[]
  }

  const nextParts = target.parts.slice()
  if (partIndex === -1) {
    nextParts.push(update.part)
  } else {
    nextParts[partIndex] = update.part
  }

  const nextMessages = messages.slice()
  nextMessages[msgIndex] = {
    ...target,
    parts: nextParts
  }
  return nextMessages
}

export function applyStreamDone(
  messages: readonly ChatMessage[],
  event: StreamDoneEvent
): ChatMessage[] {
  const msgIndex = messages.findIndex((message) => message.id === event.messageId)
  if (msgIndex === -1) {
    return messages as ChatMessage[]
  }

  const target = messages[msgIndex]
  if (!target || !target.isStreaming) {
    return messages as ChatMessage[]
  }

  const nextParts = target.parts.map((part) =>
    part.type === 'reasoning' && !part.isComplete ? { ...part, isComplete: true } : part
  )
  const nextMessages = messages.slice()
  nextMessages[msgIndex] = {
    ...target,
    isStreaming: false,
    ...(event.status ? { status: event.status } : {}),
    completedAt: target.completedAt ?? event.completedAt ?? Date.now(),
    parts: nextParts
  }
  return nextMessages
}

function applyPartDelta(
  parts: readonly MessagePart[],
  chunk: StreamCoalescedChunk
): MessagePart[] {
  if (chunk.delta.length === 0) {
    return parts as MessagePart[]
  }

  const partIndex = parts.findIndex((p) => p.id === chunk.partId)
  if (partIndex === -1) {
    const newPart: MessagePart =
      chunk.kind === 'reasoning-delta'
        ? { id: chunk.partId, type: 'reasoning', text: chunk.delta, isComplete: false }
        : { id: chunk.partId, type: 'text', text: chunk.delta }
    return [...parts, newPart]
  }

  const existing = parts[partIndex]
  if (!existing) {
    return parts as MessagePart[]
  }

  if (existing.type === 'text' && chunk.kind === 'text-delta') {
    const next = parts.slice()
    next[partIndex] = { ...existing, text: existing.text + chunk.delta }
    return next
  }

  if (existing.type === 'reasoning' && chunk.kind === 'reasoning-delta') {
    const next = parts.slice()
    next[partIndex] = { ...existing, text: existing.text + chunk.delta }
    return next
  }

  return parts as MessagePart[]
}
