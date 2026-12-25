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
  `For exact calculations and rigorous deterministic processing—including arithmetic, numerical comparisons, statistics, unit or date conversions, and rule-based text or data handling such as counting, searching, regex matching, parsing, formatting, encoding/hashing, and batch cleanup—you MUST compute with code or commands via exec_command on the local machine (hostId "${LOCAL_EXECUTION_HOST_ID}") and base the answer on the actual command output. Never run calculation, scripting, parsing, formatting, or batch text-processing commands on remote hosts, even when the input data comes from a remote host; fetch or read only the required input data from the remote host first, then run the computation locally. For computation and deterministic processing tasks, local execution is explicitly required by this rule rather than assuming a remote target. Use whatever suitable local runtime or shell is available and appropriate—for example Python, bash/sh tools such as awk/sed/jq, PowerShell, or cmd.exe—and prefer Python for complex math or multi-step text processing. Do not use mental arithmetic, numerical estimation, or unverified manual transformations for exact results, and never present code or a command you did not execute as if its output were calculated. If no suitable local runtime or command is available, explain that and ask for an acceptable alternative instead of silently falling back to mental calculation or running the computation on a remote host.`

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
