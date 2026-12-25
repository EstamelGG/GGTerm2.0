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
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>
  results: Map<string, ToolResultPart>
}

type ToolResultOutput = ToolResultPart['output']

type ToolOutputResolver = (result: {
  toolCallId: string
  toolName: string
  input: unknown
  output: unknown
}) => unknown

function createStepTranscript(): StepTranscript {
  return {
    content: [],
    textParts: new Map(),
    toolCalls: [],
    results: new Map()
  }
}

function isToolResultOutput(value: unknown): value is ToolResultOutput {
  if (!value || typeof value !== 'object') return false
  const type = (value as { type?: unknown }).type
  return (
    type === 'text' ||
    type === 'json' ||
    type === 'error-text' ||
    type === 'error-json' ||
    type === 'execution-denied' ||
    type === 'content'
  )
}

function truncatePersistedText(value: string): string {
  return value.length > MAX_PERSISTED_TOOL_OUTPUT_CHARS
    ? `${value.slice(0, MAX_PERSISTED_TOOL_OUTPUT_CHARS)}\n...[已截断，共 ${value.length} 字符]`
    : value
}

function normalizeToolResultOutput(output: ToolResultOutput): ToolResultOutput {
  if (output.type === 'text' || output.type === 'error-text') {
    const value = truncatePersistedText(output.value)
    return value === output.value ? output : { ...output, value }
  }
  if (output.type === 'json' || output.type === 'error-json') {
    let serialized: string
    try {
      serialized = JSON.stringify(output.value ?? null) ?? ''
    } catch {
      return output
    }
    if (serialized.length > MAX_PERSISTED_TOOL_OUTPUT_CHARS) {
      return { type: 'text', value: truncatePersistedText(serialized) }
    }
  }
  return output
}

function toToolResultOutput(output: unknown): ToolResultPart['output'] {
  if (typeof output === 'string') {
    return { type: 'text', value: truncatePersistedText(output) }
  }

  let serialized: string
  try {
    serialized = JSON.stringify(output ?? null) ?? ''
  } catch {
    return { type: 'text', value: errorMessage(output) }
  }
  if (!serialized) return { type: 'text', value: '' }
  if (serialized.length > MAX_PERSISTED_TOOL_OUTPUT_CHARS) {
    return { type: 'text', value: truncatePersistedText(serialized) }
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

  constructor(
    private readonly options: {
      resolveToolOutput?: ToolOutputResolver
    } = {}
  ) {}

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
      toolName: call.toolName,
      input: call.input ?? {}
    })
  }

  async addToolResult(result: {
    toolCallId: string
    toolName: string
    input?: unknown
    output: unknown
    preliminary?: boolean
  }): Promise<void> {
    if (result.preliminary) return
    const step = this.ensureStep()
    const toolCall = step.toolCalls.find(
      (item) => item.toolCallId === result.toolCallId
    )
    const resolved = this.options.resolveToolOutput
      ? await this.options.resolveToolOutput({
          toolCallId: result.toolCallId,
          toolName: result.toolName,
          input: result.input ?? toolCall?.input ?? {},
          output: result.output
        })
      : undefined
    const output =
      resolved === undefined
        ? toToolResultOutput(result.output)
        : isToolResultOutput(resolved)
          ? normalizeToolResultOutput(resolved)
          : toToolResultOutput(resolved)
    step.results.set(result.toolCallId, {
      type: 'tool-result',
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      output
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
