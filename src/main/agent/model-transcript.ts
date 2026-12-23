import type {
  AssistantModelMessage,
  ModelMessage,
  TextPart,
  ToolCallPart,
  ToolModelMessage,
  ToolResultPart,
  UserModelMessage
} from 'ai'
import { errorMessage } from '@shared/error-message'

const MAX_PERSISTED_TOOL_OUTPUT_CHARS = 24_000

interface StepTranscript {
  content: Array<TextPart | ToolCallPart>
  textParts: Map<string, TextPart>
  toolCalls: Array<{ toolCallId: string; toolName: string }>
  results: Map<string, ToolResultPart>
}

function createStepTranscript(): StepTranscript {
  return {
    content: [],
    textParts: new Map(),
    toolCalls: [],
    results: new Map()
  }
}

function toToolResultOutput(output: unknown): ToolResultPart['output'] {
  if (typeof output === 'string') {
    return {
      type: 'text',
      value:
        output.length > MAX_PERSISTED_TOOL_OUTPUT_CHARS
          ? `${output.slice(0, MAX_PERSISTED_TOOL_OUTPUT_CHARS)}\n...[已截断，共 ${output.length} 字符]`
          : output
    }
  }

  let serialized: string
  try {
    serialized = JSON.stringify(output ?? null) ?? ''
  } catch {
    return { type: 'text', value: errorMessage(output) }
  }
  if (!serialized) return { type: 'text', value: '' }
  if (serialized.length > MAX_PERSISTED_TOOL_OUTPUT_CHARS) {
    return {
      type: 'text',
      value: `${serialized.slice(0, MAX_PERSISTED_TOOL_OUTPUT_CHARS)}\n...[已截断，共 ${serialized.length} 字符]`
    }
  }
  try {
    return { type: 'json', value: JSON.parse(serialized) }
  } catch {
    return { type: 'text', value: serialized }
  }
}

export class ModelTranscriptCollector {
  private readonly messages: ModelMessage[] = []
  private step: StepTranscript | null = null
  private complete = true

  private ensureStep(): StepTranscript {
    if (!this.step) this.step = createStepTranscript()
    return this.step
  }

  startStep(): void {
    if (this.step) this.finishStep()
    this.step = createStepTranscript()
  }

  startText(id: string): void {
    const step = this.ensureStep()
    if (step.textParts.has(id)) return
    const part: TextPart = { type: 'text', text: '' }
    step.textParts.set(id, part)
    step.content.push(part)
  }

  appendText(id: string, delta: string): void {
    if (!delta) return
    const step = this.ensureStep()
    let part = step.textParts.get(id)
    if (!part) {
      part = { type: 'text', text: '' }
      step.textParts.set(id, part)
      step.content.push(part)
    }
    part.text += delta
  }

  endText(id: string): void {
    this.step?.textParts.delete(id)
  }

  addToolCall(call: { toolCallId: string; toolName: string; input: unknown }): void {
    const step = this.ensureStep()
    const part: ToolCallPart = {
      type: 'tool-call',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input ?? {}
    }
    step.content.push(part)
    step.toolCalls.push({
      toolCallId: call.toolCallId,
      toolName: call.toolName
    })
  }

  addToolResult(result: {
    toolCallId: string
    toolName: string
    output: unknown
    preliminary?: boolean
  }): void {
    if (result.preliminary) return
    const step = this.ensureStep()
    step.results.set(result.toolCallId, {
      type: 'tool-result',
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      output: toToolResultOutput(result.output)
    })
  }

  addToolError(err: {
    toolCallId: string
    toolName: string
    error: unknown
  }): void {
    const step = this.ensureStep()
    step.results.set(err.toolCallId, {
      type: 'tool-result',
      toolCallId: err.toolCallId,
      toolName: err.toolName,
      output: {
        type: 'error-text',
        value: errorMessage(err.error)
      }
    })
  }

  addToolOutputDenied(denied: { toolCallId: string; toolName: string }): void {
    const step = this.ensureStep()
    step.results.set(denied.toolCallId, {
      type: 'tool-result',
      toolCallId: denied.toolCallId,
      toolName: denied.toolName,
      output: {
        type: 'execution-denied',
        reason: '工具执行被拒绝'
      }
    })
  }

  addSteeringMessage(message: UserModelMessage): void {
    if (this.step) this.finishStep()
    this.messages.push({
      role: 'user',
      content: message.content,
      ...(message.providerOptions ? { providerOptions: message.providerOptions } : {})
    })
  }

  finishStep(): void {
    const step = this.step
    this.step = null
    if (!step) return

    const content = step.content.filter(
      (part): part is TextPart | ToolCallPart =>
        part.type !== 'text' || part.text.length > 0
    )
    if (content.length > 0) {
      const assistant: AssistantModelMessage = {
        role: 'assistant',
        content
      }
      this.messages.push(assistant)
    }

    const results: ToolResultPart[] = []
    for (const call of step.toolCalls) {
      const result = step.results.get(call.toolCallId)
      if (!result) {
        this.complete = false
        continue
      }
      results.push(result)
    }
    if (results.length > 0) {
      const tool: ToolModelMessage = {
        role: 'tool',
        content: results
      }
      this.messages.push(tool)
    }
  }

  markIncomplete(): void {
    this.complete = false
  }

  finalize(): ModelMessage[] | null {
    if (this.step) this.finishStep()
    if (!this.complete || this.messages.length === 0) return null
    return this.messages
  }
}
