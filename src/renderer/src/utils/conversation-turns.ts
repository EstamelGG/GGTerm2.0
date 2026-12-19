import type { ChatMessage, MessagePart } from '@shared/types'

export interface ConversationTurn {
  id: string
  index: number
  messages: ChatMessage[]
}

function getMessageText(message: ChatMessage): string {
  const text = message.parts
    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n\n')
  if (text) return text
  if (message.parts.some((part) => part.type === 'image')) return '[图片附件]'
  if (
    message.parts.some(
      (part) => part.type === 'approval-request' || part.type === 'execution-badge'
    )
  ) {
    return '[执行操作]'
  }
  return ''
}

export function buildTurnPreview(messages: readonly ChatMessage[]): string {
  const userText = messages
    .filter((message) => message.role === 'user')
    .map(getMessageText)
    .filter(Boolean)
    .join('\n\n')
  const assistantText = messages
    .filter((message) => message.role === 'assistant')
    .map(getMessageText)
    .filter(Boolean)
    .join('\n\n')
  return [userText, assistantText].filter(Boolean).join('\n\n').slice(0, 800).trim()
}

export function buildConversationTurns(messages: readonly ChatMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = []
  let current: ConversationTurn | null = null

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message) continue
    if (!current || message.role === 'user') {
      current = {
        id: message.id,
        index,
        messages: []
      }
      turns.push(current)
    }
    current.messages.push(message)
  }

  return turns
}
