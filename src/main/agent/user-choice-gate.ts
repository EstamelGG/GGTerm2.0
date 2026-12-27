import type {
  UserChoiceResponseInput,
  UserChoiceResponseResult
} from '@shared/ipc'
import type { UserChoiceOption } from '@shared/types'
import { InteractionGate, type InteractionRequest } from './interaction-gate'

export interface UserChoiceRequestContext extends InteractionRequest {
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

const MAX_CUSTOM_ANSWER_CHARS = 2_000

export class UserChoiceGate extends InteractionGate<
  UserChoiceRequestContext,
  UserChoiceOutcome,
  UserChoiceResponseResult
> {
  constructor() {
    super({
      expired: '该选择已失效，请等待 Agent 重新发起或直接发送消息。',
      wrongScope: '该选择不属于当前会话。'
    })
  }

  respond(input: UserChoiceResponseInput): UserChoiceResponseResult {
    return this.settle(input, context => {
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
        if (!context.allowOther) {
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
        const option = context.options.find(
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

      const receipt: UserChoiceResponseResult = {
        accepted: true,
        status: 'answered',
        answer: outcome.answer,
        isCustom: outcome.isCustom,
        ...(outcome.selectedOptionId
          ? { selectedOptionId: outcome.selectedOptionId }
          : {})
      }
      return { outcome, receipt }
    })
  }
}
