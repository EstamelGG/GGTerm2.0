import { translate } from '@shared/i18n'
import type { ChatMessage, MessagePart } from '@shared/types'
import type { AgentRuntime } from './runtime'

type Gates = Pick<AgentRuntime, 'approvalGate' | 'userChoiceGate' | 'secretGate'>
export type InteractionKind = 'approval' | 'choice' | 'secret'

interface ResponseTarget {
  kind: InteractionKind
  toolCallId: string
  activeTurn: boolean
}

// Bootstrap reconciles all orphaned parts. A late response only settles its own
// interaction and must leave other prompts and the current generation intact.
export function reconcileInteractions(message: ChatMessage, gates: Gates, target?: ResponseTarget) {
  return settleInteractions(message, gates, target)
}

// A fork owns no running turn, even when the original request is still live.
export function detachInteractions(message: ChatMessage): ChatMessage {
  return settleInteractions(message)?.updated ?? message
}

function settleInteractions(message: ChatMessage, gates?: Gates, target?: ResponseTarget) {
  const scope = { threadId: message.threadId, messageId: message.id }
  const settledAt = () => gates ? Date.now() : message.createdAt
  let keepStreaming = target?.activeTurn ?? false
  const changed: MessagePart[] = []
  const select = (kind: InteractionKind, id: string | undefined) =>
    !target || (kind === target.kind && id === target.toolCallId)
  const approvalLive = (id?: string) => !!id && gates?.approvalGate.isActive(id, scope)

  function settle(part: MessagePart): MessagePart {
    switch (part.type) {
      case 'context-compaction':
        if (!target && part.status === 'running') return { ...part, status: 'stopped' }
        break
      case 'approval-request':
        if (part.status !== 'pending' && part.status !== 'approved') break
        if (approvalLive(part.toolCallId)) keepStreaming = true
        else if (select('approval', part.toolCallId)) {
          return { ...part, status: 'rejected', resultSummary: translate("会话已中断，该审批已失效") }
        }
        break
      case 'execution-badge':
        if (part.status !== 'running') break
        if (approvalLive(part.toolCallId)) keepStreaming = true
        else if (select('approval', part.toolCallId)) {
          return { ...part, status: 'failed', resultSummary: translate("会话已中断，命令可能未完成") }
        }
        break
      case 'user-choice-request':
        if (part.status !== 'pending') break
        if (gates?.userChoiceGate.isActive(part.toolCallId, scope)) keepStreaming = true
        else if (select('choice', part.toolCallId)) return { ...part, status: 'cancelled' }
        break
      case 'secret-request':
        if (part.status !== 'pending') break
        if (gates?.secretGate.isActive(part.toolCallId, scope)) keepStreaming = true
        else if (select('secret', part.toolCallId)) return { ...part, status: 'expired', settledAt: settledAt() }
        break
    }
    return part
  }

  const parts = message.parts.map(part => {
    const next = settle(part)
    if (next !== part) changed.push(next)
    return next
  })
  const finished = !keepStreaming && (Boolean(message.isStreaming) || (!gates && changed.length > 0))
  if (!changed.length && (target || !finished)) return null
  const updated: ChatMessage = {
    ...message, parts,
    ...(finished ? { isStreaming: false, completedAt: message.completedAt ?? settledAt() } : {})
  }
  return { updated, changed, finished }
}
