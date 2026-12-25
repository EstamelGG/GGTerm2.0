import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { APICallError, type LanguageModel, type ModelMessage } from 'ai'
import { createHash } from 'node:crypto'
import { errorMessage } from '@shared/error-message'
import { getApiKeyValidationError } from '@shared/api-key'
import {
  getDefaultHostAccount,
  getDefaultHostAddress,
  LOCAL_EXECUTION_HOST_ID
} from '@shared/host-utils'
import { extractApiErrorMessage } from '@shared/model-discovery'
import type {
  HostRecord,
  ProjectRecord,
  ReasoningEffort,
  ThreadProjectScopeState,
  ThreadRecord
} from '@shared/types'
import { truncateText, type ModelImageAttachment } from './tool-runtime'

export const EXECUTED_COMPUTATION_GUIDANCE =
  `Use local code or commands via exec_command (hostId "${LOCAL_EXECUTION_HOST_ID}")—never remote hosts—for exact calculations and deterministic data processing. This includes arithmetic, statistics, unit/date conversion, validation, and extracting, filtering, comparing, or aggregating values from large text or structured data such as JSON, YAML, XML, CSV/TSV, HTML, configs, diffs, and logs. Computation tasks are explicitly local even when no target host was named. Use format-appropriate tools (for example jq for JSON, yq or Python for YAML, Python/csv for CSV, rg/awk/sed for logs, or PowerShell/cmd equivalents): inspect schema or keys first, query only needed fields, and prefer direct or streaming file queries so the full payload does not enter model context. For remote inputs, download or fetch the raw data locally first. When a tool result has delivery="file" or an outputFile path, you MUST query that file with local code and never transcribe, reconstruct, or guess its contents from context. Inline tool results are short enough to use directly. Never eyeball large payloads, transcribe values from tool output, guess from truncated output, rely on mental arithmetic or estimation, or present unexecuted code as a result. Direct reading is fine only for short inline outputs or genuine semantic judgment. If no suitable local runtime is available, explain and ask for an alternative.`

export const TOOL_DISCOVERY_GUIDANCE =
  `Some low-frequency built-in tools and all external MCP tools (mcp_*) are deferred and hidden from the current tool list. When no visible tool covers the task, or an operation named in these instructions is not listed, call tool_search with concise keywords (English tool terms work best) and wait for the matching definitions on the next step before calling them; never invent or call unlisted tool names. Advanced browser controls appear after browser_open opens a page; SFTP read/list/download tools appear after a host is authorized; subagent messaging controls appear after a subagent is spawned.`

export interface OpenAICompatibleModelConfig {
  baseURL: string
  apiKey: string
  modelId: string
  providerName?: string
  includeUsage?: boolean
}

export function createOpenAICompatibleModel(config: OpenAICompatibleModelConfig): LanguageModel {
  const apiKeyError = getApiKeyValidationError(config.apiKey)
  if (apiKeyError) throw new Error(apiKeyError)
  const provider = createOpenAICompatible({
    name: config.providerName ?? 'ggterm-openai-compatible',
    baseURL: config.baseURL.trim().replace(/\/+$/, ''),
    apiKey: config.apiKey,
    ...(config.includeUsage ? { includeUsage: true } : {})
  })
  return provider(config.modelId)
}

export function buildReasoningProviderOptions(
  effort?: ReasoningEffort
): { providerOptions: { openaiCompatible: { reasoningEffort: ReasoningEffort } } } | Record<string, never> {
  if (!effort || effort === 'default') return {}
  return {
    providerOptions: {
      openaiCompatible: { reasoningEffort: effort }
    }
  }
}

function sanitizeErrorMessage(message: string, apiKey: string): string {
  let scrubbed = message
  if (apiKey.length >= 6) {
    scrubbed = scrubbed.split(apiKey).join('***')
  }
  return scrubbed.replace(/\s+/g, ' ').trim()
}

export function describeAgentError(
  error: unknown,
  apiKey: string,
  abortMessage = 'Agent 执行已中止'
): string {
  if (error instanceof APICallError) {
    const status = error.statusCode
    const detail = sanitizeErrorMessage(
      (error.responseBody ? extractApiErrorMessage(error.responseBody) : '') ||
        error.message ||
        '接口请求失败',
      apiKey
    )
    if (status === 401 || status === 403) {
      return `模型接口认证失败（HTTP ${status}），请检查 API Key 与权限`
    }
    if (status === 404) {
      return `模型接口或模型不存在（HTTP 404）：${truncateText(detail, 220)}`
    }
    if (status === 429) {
      return '模型接口触发限流（HTTP 429），请稍后重试'
    }
    if (status && status >= 500) {
      return `模型服务暂时不可用（HTTP ${status}）：${truncateText(detail, 220)}`
    }
    return `模型接口请求失败${status ? `（HTTP ${status}）` : ''}：${truncateText(detail, 220)}`
  }

  const raw = errorMessage(error)
  const scrubbed = sanitizeErrorMessage(raw, apiKey)
  if (/failed to fetch|fetch failed|econnrefused|enotfound/i.test(scrubbed)) {
    return `无法连接模型接口：${truncateText(scrubbed, 220)}`
  }
  if (/abort/i.test(scrubbed)) {
    return abortMessage
  }
  return truncateText(scrubbed || 'Agent 执行失败', 260)
}

export function formatAuthorizedHostLines(
  hosts: readonly HostRecord[],
  emptyText: string
): string[] {
  if (hosts.length === 0) return [`  - ${emptyText}`]
  return hosts.map((host) => {
    const addr = getDefaultHostAddress(host)
    const acc = getDefaultHostAccount(host)
    return `  - hostId: ${host.id}，默认地址: ${addr.hostname}:${addr.port}，默认账号: ${acc.username}`
  })
}

export interface ProjectPromptContext {
  projectId: string
  projectName: string
  prompt: string
}

export function resolveThreadProjectPrompt(
  store: {
    listThreads: () => readonly ThreadRecord[]
    listProjects: () => readonly ProjectRecord[]
  },
  threadId: string | undefined
): ProjectPromptContext | null {
  if (!threadId) return null
  const thread = store.listThreads().find((item) => item.id === threadId)
  if (!thread?.projectId) return null
  const project = store.listProjects().find((item) => item.id === thread.projectId)
  const trimmed = project?.prompt?.trim()
  if (!project || !trimmed) return null
  return {
    projectId: project.id,
    projectName: project.name,
    prompt: trimmed
  }
}

export function projectScopeSnapshot(
  projectContext: ProjectPromptContext | null | undefined
): ThreadProjectScopeState {
  const trimmed = projectContext?.prompt?.trim()
  if (!projectContext || !trimmed) return { projectId: null }
  return {
    projectId: projectContext.projectId,
    projectName: projectContext.projectName,
    promptHash: createHash('sha256').update(trimmed).digest('hex').slice(0, 16)
  }
}

function escapePromptAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function formatProjectRef(scope: ThreadProjectScopeState): string {
  const label = scope.projectName ? `project "${scope.projectName}"` : 'a project'
  return scope.projectId ? `${label} (project-id "${scope.projectId}")` : label
}

export function buildProjectScopeTransitionNotice(
  previous: ThreadProjectScopeState | null | undefined,
  current: ProjectPromptContext | null | undefined,
  hasPriorAssistantMessages: boolean
): string | null {
  if (!hasPriorAssistantMessages) return null
  const next = projectScopeSnapshot(current)
  if (!previous) {
    if (!next.projectId || !next.projectName) {
      return 'This conversation is not part of any project. No <project-prompt> block is active. If earlier assistant messages contain project-specific formatting, suffixes, catchphrases, signatures, or rules, do not continue or imitate them; follow only the base instructions and the user\'s current request.'
    }
    return `This conversation is currently in project "${next.projectName}" (project-id "${next.projectId}"). The <project-prompt> block below is the only active project rule set. If earlier assistant messages followed different project instructions, do not continue or imitate their old formatting, suffixes, catchphrases, or rules.`
  }
  if (previous.projectId === next.projectId) {
    if (next.projectId && next.projectName && previous.promptHash !== next.promptHash) {
      return `The instructions for project "${next.projectName}" (project-id "${next.projectId}") have been updated since the previous turn. Follow only the current <project-prompt> block below; do not carry over formatting, suffixes, catchphrases, or rules from earlier assistant messages produced under the previous version.`
    }
    return null
  }
  if (previous.projectId && !next.projectId) {
    return `This conversation has been moved out of ${formatProjectRef(previous)}. Its project instructions are no longer active from this turn onward, and no <project-prompt> block is active. Do not continue or imitate any formatting, suffixes, catchphrases, signatures, or other project-specific behavior that earlier assistant messages used because of that project's prompt. Reply using only the base instructions and the user's current request.`
  }
  if (!previous.projectId && next.projectId && next.projectName) {
    return `This conversation has been moved into project "${next.projectName}" (project-id "${next.projectId}"). The current <project-prompt> block below is now the only active project rule set; earlier assistant messages were not produced under it.`
  }
  if (previous.projectId && next.projectId && next.projectName) {
    return `This conversation has been moved from ${formatProjectRef(previous)} to project "${next.projectName}" (project-id "${next.projectId}"). The previous project's instructions are no longer active; do not continue formatting, suffixes, catchphrases, or rules from earlier assistant messages that came from the previous project. Follow only the base instructions and the current <project-prompt> block below.`
  }
  return null
}

export function composeSystemPromptWithProject(
  basePrompt: string,
  projectContext: ProjectPromptContext | null | undefined,
  transitionNotice?: string | null
): string {
  const sections = [basePrompt]
  const trimmed = projectContext?.prompt?.trim()
  if (projectContext && trimmed) {
    sections.push(`<project-prompt project-id="${escapePromptAttribute(projectContext.projectId)}" project-name="${escapePromptAttribute(projectContext.projectName)}">
${trimmed}
</project-prompt>`)
  }
  const notice = transitionNotice?.trim()
  if (notice) {
    sections.push(`[Project Scope Notice]
${notice}`)
  }
  return sections.join('\n\n')
}

export function buildScreenshotInjectionMessage(images: readonly ModelImageAttachment[]): ModelMessage {
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text:
          images.length === 1
            ? '以下是 browser_screenshot 返回的网页截图，请直接查看图像并继续任务。'
            : `以下是 browser_screenshot 返回的 ${images.length} 张网页截图，请直接查看图像并继续任务。`
      },
      ...images.map((image) => ({
        type: 'file' as const,
        data: { type: 'data' as const, data: image.data },
        mediaType: image.mediaType
      }))
    ]
  }
}
