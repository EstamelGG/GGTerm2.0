import { tool, type JSONValue, type ToolSet } from 'ai'
import { z } from 'zod'
import type { SubAgentRun } from '@shared/types'
import type { SubAgentExecutionResult, SubAgentInboxNotification, SubAgentManager } from './subagent-manager'
import type { AgentToolExecutor } from './tool-runtime'

// Reserve part of the 4096-character budget for the SDK tool message envelope.
const PAGE_BUDGET = 3400
const MAX_ROWS = 12

type Report = SubAgentRun | SubAgentExecutionResult

function excerpt(value: string, offset: number, budget: number): string {
  const candidate = value.slice(offset, offset + budget)
  let size = 0
  let length = 0
  for (const char of candidate) {
    size += JSON.stringify(char).length - 2
    if (size > budget) break
    length += char.length
  }
  if (length && /[\uD800-\uDBFF]/.test(candidate[length - 1]!)) length--
  return candidate.slice(0, length)
}

const INBOX_LABELS = {
  question: '提问（需回复）',
  progress: '进度',
  failed: '失败',
  user_interjection: '用户人工插话',
  result: '结果'
}

export function formatSubAgentInbox(items: readonly SubAgentInboxNotification[]): string {
  // Manual instructions must reach the parent verbatim. Agent-generated content
  // also arrives via tool results, so keep the second delivery compact.
  const perUpdate = Math.min(640, Math.floor(2300 / Math.max(items.length, 1)))
  const lines = items.map(item => {
    const snippet = item.kind === 'user_interjection'
      ? item.content
      : excerpt(item.content, 0, perUpdate)
    return '- [' + INBOX_LABELS[item.kind] + '] ' + item.runId + ' ' + snippet +
      (snippet.length < item.content.length ? '…' : '')
  })
  return '[子代理发来新消息]\n' + lines.join('\n') +
    '\n用 list_subagents 按 runIds 查看结果，用 message_subagent 回复提问。'
}

function modelReport(run: Report, resultOffset = 0, budget = 2300): JSONValue {
  const snapshot = 'runId' in run
  const runId = snapshot ? run.runId : run.id
  const result = snapshot ? run.result : run.resultSummary
  const message = run.messages?.at(-1)
  const evidenceStep = run.steps.findLast(step => step.trace)
  const needsReply = (snapshot && run.needsParentReply) ||
    (run.status === 'paused' && message?.kind === 'question')
  const content = needsReply && message?.kind === 'question' ? message.content : result
  const segment = content ? excerpt(content, resultOffset, budget) : ''
  const next = resultOffset + segment.length
  return {
    runId,
    ok: snapshot ? run.ok : run.status !== 'failed',
    title: excerpt(run.title, 0, 128),
    status: run.status,
    ...(evidenceStep ? { lastTraceStepId: evidenceStep.id } : {}),
    ...(run.modelId ? { modelId: excerpt(run.modelId, 0, 96) } : {}),
    ...(run.hostAlias ? { hostAlias: excerpt(run.hostAlias, 0, 96) } : {}),
    ...(needsReply ? { needsParentReply: true, question: segment } : content ? { result: segment } : {}),
    ...(content && next < content.length ? { nextResultOffset: next } : {}),
    ...(snapshot && run.error ? { error: excerpt(run.error, 0, 400) } : {}),
    ...(message?.kind === 'progress' && run.status === 'running'
      ? { progress: excerpt(message.content, 0, 240) }
      : {})
  }
}

function singleOutput({ output }: {
  output: SubAgentExecutionResult | { ok: boolean; error: string }
}) {
  const value = 'runId' in output
    ? modelReport(output)
    : { ok: false, error: excerpt(output.error, 0, 400) }
  return { type: 'json' as const, value }
}

function pageOutput(rows: Report[], offset = 0, resultOffset = 0, timedOut?: boolean) {
  const runs: JSONValue[] = []
  let remaining = PAGE_BUDGET
  for (const run of rows.slice(offset, offset + MAX_ROWS)) {
    const item = modelReport(run, resultOffset, rows.length === 1 ? 2300 : 640)
    remaining -= JSON.stringify(item).length + 1
    if (remaining < 0) break
    runs.push(item)
  }
  const next = offset + runs.length
  return {
    type: 'json' as const,
    value: {
      ok: true, count: rows.length, runs,
      ...(timedOut !== undefined ? { timedOut } : {}),
      ...(next < rows.length ? { nextOffset: next } : {})
    }
  }
}

export function createSubAgentTools(
  executor: AgentToolExecutor,
  subAgentManager: SubAgentManager
): ToolSet {
  return {
    list_available_models: tool({
      description:
        'List available LLM models configured in GGTerm2 so you can choose an appropriate modelId and reasoningEffort when spawning or messaging a subagent.',
      inputSchema: z.object({}),
      execute: async () => {
        const parentCtx = executor.getSubAgentParentContext()
        if (!parentCtx) {
          return { ok: false, error: '当前运行环境未启用子代理模型配置' }
        }
        return {
          ok: true,
          currentMainModelId: parentCtx.modelDefaults.modelId,
          currentReasoningEffort: parentCtx.modelDefaults.reasoningEffort,
          models: subAgentManager.listAvailableModels(parentCtx.modelDefaults)
        }
      }
    }),
    spawn_subagent: tool({
      toModelOutput: singleOutput,
      description:
        'Delegate an independent, parallelizable, or host-scoped task to a real subagent with its own tool loop and optional model override. Use mode="wait" (default) to await its result (multiple wait calls in the same step execute in parallel) or mode="background" to run asynchronously and check/message it later.',
      inputSchema: z.object({
        title: z.string().min(1).describe('Short Chinese title describing the subagent task.'),
        role: z
          .string()
          .optional()
          .describe('Optional job-title role, e.g. "日志排查专家" or "节点巡检代理".'),
        task: z
          .string()
          .min(1)
          .describe('Clear, self-contained task brief and expected deliverable.'),
        hostIds: z
          .array(z.string().min(1))
          .optional()
          .describe(
            'Optional subset of authorized session hostIds for this subagent. Defaults to all authorized session hosts.'
          ),
        modelId: z
          .string()
          .optional()
          .describe(
            'Optional model ID or label (from list_available_models) to assign to this subagent. Defaults to the main agent model.'
          ),
        reasoningEffort: z
          .string()
          .optional()
          .describe('Optional reasoning effort level for this subagent.'),
        mode: z
          .enum(['wait', 'background'])
          .optional()
          .describe(
            'wait (default): run until finished or asking a question; background: launch asynchronously and return runId immediately.'
          )
      }),
      execute: async (input) => {
        const parentCtx = executor.getSubAgentParentContext()
        if (!parentCtx) {
          return { ok: false, error: '当前运行环境未启用子代理能力' }
        }
        return subAgentManager.spawn(parentCtx, {
          title: input.title,
          role: input.role,
          task: input.task,
          hostIds: input.hostIds,
          modelId: input.modelId,
          reasoningEffort: input.reasoningEffort,
          mode: input.mode ?? 'wait'
        })
      }
    }),
    message_subagent: tool({
      toModelOutput: singleOutput,
      description:
        'Send a follow-up instruction, steering update, or answer to an existing subagent (running, waiting for reply, or completed). Continues the subagent conversation in place and optionally switches its model.',
      inputSchema: z.object({
        runId: z.string().min(1).describe('Target subagent runId returned by spawn_subagent.'),
        message: z.string().min(1).describe('Instruction, context, or answer to send.'),
        waitForReply: z
          .boolean()
          .optional()
          .describe('Default true: wait for the subagent to finish its reply; false: send asynchronously.'),
        modelId: z
          .string()
          .optional()
          .describe('Optional new model ID or label to switch this subagent to.'),
        reasoningEffort: z.string().optional()
      }),
      execute: async (input) => {
        const parentCtx = executor.getSubAgentParentContext()
        if (!parentCtx) {
          return { ok: false, error: '当前运行环境未启用子代理能力' }
        }
        return subAgentManager.sendMessageToSubAgent(parentCtx, {
          runId: input.runId,
          message: input.message,
          waitForReply: input.waitForReply,
          modelId: input.modelId,
          reasoningEffort: input.reasoningEffort
        })
      }
    }),
    list_subagents: tool({
      description:
        'List child task status, questions and results in this thread. Pass nextOffset as offset for another page. For a longer result or question, pass its runId in runIds and nextResultOffset as resultOffset.',
      inputSchema: z.object({
        runIds: z.array(z.string().min(1)).optional(),
        offset: z.number().int().nonnegative().optional(),
        resultOffset: z.number().int().nonnegative().optional()
      }),
      execute: async ({ runIds }) => {
        const runs = subAgentManager.listRuns(executor.deps.threadId)
        const selected = runIds?.length ? runs.filter(run => runIds.includes(run.id)) : runs
        return { ok: true, count: selected.length, runs: selected }
      },
      toModelOutput: ({ input, output }) =>
        pageOutput(output.runs, input.offset, input.resultOffset)
    }),
    wait_subagents: tool({
      description:
        'Wait for selected child tasks or those currently running. Explicit runIds also retrieve completed tasks. Use list_subagents for more pages or result text.',
      inputSchema: z.object({
        runIds: z.array(z.string().min(1)).optional(),
        timeoutMs: z.number().int().min(1000).max(300000).optional()
      }),
      execute: async (input, options) => subAgentManager.waitForSubAgents(
        executor.deps.threadId,
        input.runIds,
        input.timeoutMs,
        options?.abortSignal ?? executor.deps.abortSignal
      ),
      toModelOutput: ({ output }) => pageOutput(output.runs, 0, 0, output.timedOut)
    }),
    stop_subagent: tool({
      description: 'Abort and stop a running or paused subagent cleanly.',
      inputSchema: z.object({
        runId: z.string().min(1),
        reason: z.string().optional()
      }),
      execute: async (input) =>
        subAgentManager.stopSubAgent(executor.deps.threadId, input.runId, input.reason),
      toModelOutput: singleOutput
    })
  }
}
