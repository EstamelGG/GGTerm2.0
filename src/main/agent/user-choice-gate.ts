import type {
  UserChoiceResponseInput,
  UserChoiceResponseResult
} from '@shared/ipc'
import type { UserChoiceOption } from '@shared/types'

export interface UserChoiceRequestContext {
  threadId: string
  messageId: string
  toolCallId: string
  question: string
  options: readonly UserChoiceOption[]
  allowOther: boolean
}

export type UserChoiceOutcome =
  | {
      outcome: 'answered'
      answer: string
      selectedOptionId?: string
      isCustom: boolean
    }
  | { outcome: 'cancelled' }

interface PendingUserChoice {
  context: UserChoiceRequestContext
  resolve: (outcome: UserChoiceOutcome) => void
  cleanup: () => void
}

interface CompletedUserChoice {
  threadId: string
  messageId: string
  result: UserChoiceResponseResult
}

const MAX_CUSTOM_ANSWER_CHARS = 2_000

export class UserChoiceGate {
  private readonly pending = new Map<string, PendingUserChoice>()
  private readonly completed = new Map<string, CompletedUserChoice>()

  waitForResponse(
    context: UserChoiceRequestContext,
    abortSignal?: AbortSignal
  ): Promise<UserChoiceOutcome> {
    if (abortSignal?.aborted) {
      return Promise.resolve({ outcome: 'cancelled' })
    }

    return new Promise((resolve) => {
      let abortHandler: (() => void) | undefined
      const cleanup = () => {
        if (abortSignal && abortHandler) {
          abortSignal.removeEventListener('abort', abortHandler)
        }
      }

      const pending: PendingUserChoice = {
        context,
        resolve: (outcome) => {
          cleanup()
          resolve(outcome)
        },
        cleanup
      }

      if (abortSignal) {
        abortHandler = () => {
          const current = this.pending.get(context.toolCallId)
          if (!current) return
          this.pending.delete(context.toolCallId)
          current.resolve({ outcome: 'cancelled' })
        }
        abortSignal.addEventListener('abort', abortHandler, { once: true })
      }

      this.pending.set(context.toolCallId, pending)
    })
  }

  respond(input: UserChoiceResponseInput): UserChoiceResponseResult {
    const pending = this.pending.get(input.toolCallId)
    if (!pending) {
      const completed = this.completed.get(input.toolCallId)
      if (
        completed &&
        completed.threadId === input.threadId &&
        completed.messageId === input.messageId
      ) {
        return { ...completed.result, accepted: true }
      }
      return {
        accepted: false,
        error: '该选择已失效，请等待 Agent 重新发起或直接发送消息。'
      }
    }

    if (
      pending.context.threadId !== input.threadId ||
      pending.context.messageId !== input.messageId
    ) {
      return { accepted: false, error: '该选择不属于当前会话。' }
    }

    const selectedOptionId =
      typeof input.selectedOptionId === 'string'
        ? input.selectedOptionId.trim()
        : ''
    const customText =
      typeof input.customText === 'string' ? input.customText.trim() : ''
    if (selectedOptionId && customText) {
      return { accepted: false, error: '请选择一个选项，或输入其他答案，不要同时提交。' }
    }
    if (!selectedOptionId && !customText) {
      return { accepted: false, error: '请先选择一个选项或输入自定义答案。' }
    }

    let outcome: Exclude<UserChoiceOutcome, { outcome: 'cancelled' }>
    if (customText) {
      if (!pending.context.allowOther) {
        return { accepted: false, error: '当前问题不支持自由输入。' }
      }
      if (customText.length > MAX_CUSTOM_ANSWER_CHARS) {
        return {
          accepted: false,
          error: `自定义答案不能超过 ${MAX_CUSTOM_ANSWER_CHARS} 个字符。`
        }
      }
      outcome = {
        outcome: 'answered',
        answer: customText,
        isCustom: true
      }
    } else {
      const option = pending.context.options.find(
        (item) => item.id === selectedOptionId
      )
      if (!option) {
        return { accepted: false, error: '所选选项不存在或已失效。' }
      }
      outcome = {
        outcome: 'answered',
        answer: option.label,
        selectedOptionId: option.id,
        isCustom: false
      }
    }

    this.pending.delete(input.toolCallId)
    const result: UserChoiceResponseResult = {
      accepted: true,
      status: 'answered',
      answer: outcome.answer,
      isCustom: outcome.isCustom,
      ...(outcome.selectedOptionId
        ? { selectedOptionId: outcome.selectedOptionId }
        : {})
    }
    this.completed.set(input.toolCallId, {
      threadId: input.threadId,
      messageId: input.messageId,
      result
    })
    pending.resolve(outcome)
    return result
  }

  isActive(toolCallId: string): boolean {
    return this.pending.has(toolCallId)
  }

  clearThread(threadId: string): void {
    for (const [toolCallId, pending] of this.pending) {
      if (pending.context.threadId !== threadId) continue
      this.pending.delete(toolCallId)
      pending.resolve({ outcome: 'cancelled' })
    }
    for (const [toolCallId, completed] of this.completed) {
      if (completed.threadId === threadId) this.completed.delete(toolCallId)
    }
  }

  rejectAllPending(): void {
    for (const [toolCallId, pending] of this.pending) {
      this.pending.delete(toolCallId)
      pending.resolve({ outcome: 'cancelled' })
    }
  }
}
