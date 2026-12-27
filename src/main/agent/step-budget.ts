import { asSchema, type ModelMessage, type ToolSet } from 'ai'
import { estimateTextTokens } from '@shared/token-budget'
import { ContextCompactor, contextBudget } from './context-compactor'
import { TOOL_SEARCH_NAME } from './tool-loading'

interface ModelIdentity {
  modelId: string
  baseURL: string
  providerName?: string
}

interface StepInput {
  stepNumber: number
  activeTools: string[]
  messages: ModelMessage[]
  injected: ModelMessage[]
  toolResults?: readonly { toolName: string; output?: unknown }[]
}

export class AgentBudgets {
  private readonly compactors = new Map<string, ContextCompactor>()
  private readonly toolTokenCounts = new WeakMap<object, number>()

  clear(): void {
    this.compactors.clear()
  }

  compactorFor(config: ModelIdentity): ContextCompactor {
    const key = JSON.stringify([config.baseURL, config.providerName, config.modelId])
    let compactor = this.compactors.get(key)
    if (!compactor) {
      compactor = new ContextCompactor()
      this.compactors.set(key, compactor)
    }
    return compactor
  }

  async estimateToolDefinitionTokens(
    tools: ToolSet,
    activeTools: readonly string[],
    discovered?: ReadonlySet<string>
  ): Promise<number> {
    let total = 0
    for (const name of activeTools) {
      const toolDefinition = tools[name]
      if (!toolDefinition || (toolDefinition.deferLoading && !discovered?.has(name))) continue
      const cached = this.toolTokenCounts.get(toolDefinition)
      if (cached !== undefined) {
        total += cached
        continue
      }
      const record = toolDefinition as unknown as {
        description?: string
        inputSchema?: Parameters<typeof asSchema>[0]
      }
      let parameters: unknown = { type: 'object', properties: {} }
      if (record.inputSchema) {
        try {
          const schema = await asSchema(record.inputSchema)
          parameters = (await schema.jsonSchema) ?? parameters
        } catch {
          // Fall back to an empty object schema when a third-party schema cannot be serialized.
        }
      }
      const tokens = estimateTextTokens(
        JSON.stringify({
          name,
          description: record.description ?? '',
          parameters
        })
      )
      this.toolTokenCounts.set(toolDefinition, tokens)
      total += tokens
    }
    return total
  }

  // Deferred schema visibility lasts for one generation, like the SDK's tool_search state.
  startTurn(params: {
    config: ModelIdentity
    contextWindow: number
    maxSteps: number
    tools: ToolSet
    systemPrompt: string
    onFirstStepEstimate: (tokens: number) => void
  }) {
    const { maxSteps, tools } = params
    const budget = contextBudget(params.contextWindow)
    const compactor = this.compactorFor(params.config)
    const systemTokens = estimateTextTokens(params.systemPrompt)
    const discovered = new Set<string>()
    return async ({ stepNumber, activeTools, messages, injected, toolResults }: StepInput) => {
      for (const result of toolResults ?? []) {
        if (result.toolName !== TOOL_SEARCH_NAME) continue
        const output = result.output as { tools?: Array<{ name: string }> } | undefined
        if (!Array.isArray(output?.tools)) continue
        for (const match of output.tools) discovered.add(match.name)
      }
      const next = injected.length ? [...messages, ...injected] : messages
      const toolTokens = await this.estimateToolDefinitionTokens(tools, activeTools, discovered)
      const inputTokens = compactor.estimateStep(next, systemTokens + toolTokens)
      const finalStep = stepNumber >= maxSteps - 1
      const headroom = budget.window - inputTokens
      // A small model can still start with tools and a reduced output budget.
      const minimumOutput = stepNumber === 0
        ? Math.min(1024, budget.outputReserve)
        : budget.outputReserve
      if (finalStep || headroom < minimumOutput) {
        const notice = finalStep
          ? '[系统提示] 已达到本轮安全步数上限。'
          : '[系统提示] 当前上下文即将用尽，已暂停进一步工具调用。'
        const concluding: ModelMessage[] = [...next, {
          role: 'user',
          content: notice + '请基于已有结果说明进度、未完成的事项和下一步。'
        }]
        const reduced = compactor.estimateStep(concluding, systemTokens)
        const remaining = budget.window - reduced
        if (remaining < Math.min(512, budget.outputReserve)) {
          throw new Error('当前输入已超过模型上下文预算，请减少附件、缩短输入或切换到上下文窗口更大的模型')
        }
        if (stepNumber === 0) params.onFirstStepEstimate(reduced)
        return {
          activeTools: [],
          messages: concluding,
          maxOutputTokens: Math.min(remaining, budget.outputReserve)
        }
      }
      if (stepNumber === 0) params.onFirstStepEstimate(inputTokens)
      return {
        activeTools,
        ...(injected.length ? { messages: next } : {}),
        ...(headroom < budget.outputReserve ? { maxOutputTokens: headroom } : {})
      }
    }
  }
}
