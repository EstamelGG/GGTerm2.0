import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { APICallError, type LanguageModel, type ModelMessage } from 'ai'
import { errorMessage } from '@shared/error-message'
import { getDefaultHostAccount, getDefaultHostAddress } from '@shared/host-utils'
import { extractApiErrorMessage } from '@shared/model-discovery'
import type { HostRecord, ProjectRecord, ReasoningEffort, ThreadRecord } from '@shared/types'
import { truncateText, type ModelImageAttachment } from './tool-runtime'

export interface OpenAICompatibleModelConfig {
  baseURL: string
  apiKey: string
  modelId: string
  providerName?: string
  includeUsage?: boolean
}

export function createOpenAICompatibleModel(config: OpenAICompatibleModelConfig): LanguageModel {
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
    projectName: project.name,
    prompt: trimmed
  }
}

export function composeSystemPromptWithProject(
  basePrompt: string,
  projectContext: ProjectPromptContext | null | undefined
): string {
  const trimmed = projectContext?.prompt?.trim()
  if (!projectContext || !trimmed) return basePrompt
  return `${basePrompt}

[Project Instructions — "${projectContext.projectName}"]
The following project-level instructions apply to all conversations in this project. Follow them alongside the system instructions above, and ignore any conflicting project rules that may appear in earlier messages if this conversation was moved from another project.
<project_instructions>
${trimmed}
</project_instructions>`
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
