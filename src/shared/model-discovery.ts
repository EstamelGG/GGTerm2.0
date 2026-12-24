import { translate } from './i18n'
import type {
  DiscoverModelsInput,
  ModelDiscoveryResult,
  ModelPreset
} from './types'
import { getModelsDevCatalog, resolveModelMetadataFromCatalog } from './model-catalog'
import { extractModelReasoningEfforts } from './reasoning-effort'
import { getApiKeyValidationError } from './api-key'

const REQUEST_TIMEOUT_MS = 15_000

interface ModelURLCandidate {
  modelsURL: string
  apiBaseURL: string
}

function buildModelURLCandidates(rawBaseURL: string): ModelURLCandidate[] {
  const trimmed = rawBaseURL.trim()
  if (!trimmed) {
    throw new Error(translate("请先填写接口地址"))
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(translate("接口地址格式无效，请输入完整的 HTTP(S) 地址"))
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(translate("接口地址仅支持 HTTP 或 HTTPS 协议"))
  }

  let pathname = url.pathname.replace(/\/+$/, '')
  if (pathname.toLowerCase().endsWith('/chat/completions')) {
    pathname = pathname.slice(0, -'/chat/completions'.length)
  }

  if (/\/models$/i.test(pathname)) {
    const apiBaseURL = `${url.origin}${pathname.slice(0, -'/models'.length)}`
    return [{ modelsURL: `${url.origin}${pathname}`, apiBaseURL }]
  }

  const rootURL = `${url.origin}${pathname}`
  if (!pathname) {
    return [
      { modelsURL: `${rootURL}/models`, apiBaseURL: rootURL },
      { modelsURL: `${rootURL}/v1/models`, apiBaseURL: `${rootURL}/v1` }
    ]
  }

  return [{ modelsURL: `${rootURL}/models`, apiBaseURL: rootURL }]
}

function extractModelEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    if (Array.isArray(record.data)) return record.data
    if (Array.isArray(record.models)) return record.models
  }
  return []
}

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return undefined
}

function pickMaxPositiveNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  let maximum: number | undefined
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      const rounded = Math.round(value)
      maximum = maximum === undefined ? rounded : Math.max(maximum, rounded)
      continue
    }
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value)
      if (Number.isFinite(parsed) && parsed > 0) {
        const rounded = Math.round(parsed)
        maximum = maximum === undefined ? rounded : Math.max(maximum, rounded)
      }
    }
  }
  return maximum
}

function inferProviderName(baseURL: URL, ownedBy?: string): string {
  const hint = `${baseURL.hostname} ${ownedBy ?? ''}`.toLowerCase()
  if (hint.includes('deepseek')) return 'deepseek'
  if (hint.includes('openai')) return 'openai'
  return 'custom'
}

const CONTEXT_WINDOW_KEYS = [
  'context_length',
  'contextLength',
  'context_window',
  'contextWindow',
  'model_context_window',
  'modelContextWindow',
  'max_context_length',
  'maxContextLength',
  'max_model_len',
  'maxModelLen',
  'max_input_tokens',
  'maxInputTokens',
  'max_sequence_length',
  'maxSequenceLength',
  'max_position_embeddings',
  'maxPositionEmbeddings',
  'inputTokenLimit',
  'input_token_limit',
  'context_size',
  'contextSize',
  'n_ctx',
  'context'
]

function extractApiContextWindow(record: Record<string, unknown>): number | undefined {
  let maximum = pickMaxPositiveNumber(record, CONTEXT_WINDOW_KEYS)

  const nestedContainers = [
    record.top_provider,
    record.topProvider,
    record.limit,
    record.limits,
    record.meta,
    record.metadata,
    record.capabilities
  ]
  for (const container of nestedContainers) {
    if (!container || typeof container !== 'object' || Array.isArray(container)) continue
    const nested = pickMaxPositiveNumber(container as Record<string, unknown>, CONTEXT_WINDOW_KEYS)
    if (nested !== undefined) {
      maximum = maximum === undefined ? nested : Math.max(maximum, nested)
    }
  }

  return maximum
}

interface ParsedModelEntry {
  preset: ModelPreset
  providerHint?: string
}

function toModelPreset(
  entry: unknown,
  configuredURL: URL,
  apiBaseURL: string
): ParsedModelEntry | null {
  if (typeof entry === 'string') {
    const modelId = entry.trim()
    if (!modelId) return null
    return {
      preset: {
        id: `remote:${modelId}`,
        label: modelId,
        providerName: inferProviderName(configuredURL),
        baseURL: apiBaseURL,
        modelId,
        contextWindow: 0,
        contextWindowSource: 'unknown'
      }
    }
  }

  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  const modelId = pickString(record, ['id', 'model', 'name'])
  if (!modelId) return null

  const label = pickString(record, ['display_name', 'displayName', 'name', 'title']) ?? modelId
  const ownedBy =
    typeof record.owned_by === 'string'
      ? record.owned_by
      : typeof record.ownedBy === 'string'
        ? record.ownedBy
        : undefined
  const contextWindow = extractApiContextWindow(record)
  const reasoningEfforts = extractModelReasoningEfforts(record)

  return {
    preset: {
      id: `remote:${modelId}`,
      label,
      providerName: inferProviderName(configuredURL, ownedBy),
      baseURL: apiBaseURL,
      modelId,
      contextWindow: contextWindow ?? 0,
      contextWindowSource: contextWindow ? 'api' : 'unknown',
      ...(reasoningEfforts.length > 0
        ? { reasoningEfforts, reasoningEffortSource: 'api' as const }
        : {})
    },
    providerHint: ownedBy
  }
}

export function extractApiErrorMessage(body: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      const error = record.error
      if (typeof error === 'string' && error.trim()) return error.trim().slice(0, 200)
      if (error && typeof error === 'object') {
        const nestedMessage = (error as Record<string, unknown>).message
        if (typeof nestedMessage === 'string' && nestedMessage.trim()) {
          return nestedMessage.trim().slice(0, 200)
        }
      }
      if (typeof record.message === 'string' && record.message.trim()) {
        return record.message.trim().slice(0, 200)
      }
    }
  } catch {
    return trimmed.slice(0, 200)
  }
  return ''
}

function describeHTTPError(status: number, body: string): string {
  if (status === 401 || status === 403) {
    return translate("认证失败（HTTP {0}），请检查 Token 是否有效以及是否有权限访问该接口", { 0: status })
  }
  if (status === 404) {
    return translate("接口未提供模型列表（/models 返回 404），请检查接口地址是否需要以 /v1 结尾")
  }
  if (status === 429) {
    return translate("请求过于频繁（HTTP 429），请稍后重试")
  }
  const detail = extractApiErrorMessage(body)
  return detail ? translate("扫描失败（HTTP {0}）：{1}", { 0: status, 1: detail }) : translate("扫描失败（HTTP {0}）", { 0: status })
}

function describeRequestError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return translate("扫描超时，请检查接口地址或网络连通性")
    }
    if (error.message === 'Failed to fetch' || error.message.includes('NetworkError')) {
      return translate("无法连接到接口，请检查地址和网络；浏览器预览还可能受跨域限制")
    }
    if (error.message) return translate("无法连接到接口：{0}", { 0: error.message })
  }
  return translate("无法连接到接口，请检查接口地址和网络连通性")
}

async function fetchModelList(
  modelsURL: string,
  apiKey: string
): Promise<{ ok: true; payload: unknown } | { ok: false; status: number; body: string }> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(modelsURL, {
      method: 'GET',
      headers,
      signal: controller.signal
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { ok: false, status: response.status, body }
    }
    try {
      return { ok: true, payload: (await response.json()) as unknown }
    } catch {
      return { ok: false, status: response.status, body: translate("响应不是有效的 JSON") }
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function discoverAvailableModels(
  input: DiscoverModelsInput
): Promise<ModelDiscoveryResult> {
  let candidates: ModelURLCandidate[]
  let configuredURL: URL
  try {
    candidates = buildModelURLCandidates(input.apiBaseURL)
    configuredURL = new URL(input.apiBaseURL.trim())
  } catch (error) {
    return {
      ok: false,
      models: [],
      error: error instanceof Error ? error.message : translate("接口地址无效")
    }
  }

  const apiKey = input.apiKey?.trim() ?? ''
  const apiKeyError = getApiKeyValidationError(apiKey)
  if (apiKeyError) {
    return { ok: false, models: [], error: apiKeyError }
  }
  let lastError = translate("未找到可用的模型列表接口")

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!
    let response: Awaited<ReturnType<typeof fetchModelList>>
    try {
      response = await fetchModelList(candidate.modelsURL, apiKey)
    } catch (error) {
      return { ok: false, models: [], error: describeRequestError(error) }
    }

    if (!response.ok) {
      lastError = describeHTTPError(response.status, response.body)
      if (response.status === 404 && index < candidates.length - 1) {
        continue
      }
      return { ok: false, models: [], error: lastError }
    }

    const seenModelIds = new Set<string>()
    const parsedModels: ParsedModelEntry[] = []
    for (const entry of extractModelEntries(response.payload)) {
      const parsed = toModelPreset(entry, configuredURL, candidate.apiBaseURL)
      if (!parsed || seenModelIds.has(parsed.preset.modelId)) continue
      seenModelIds.add(parsed.preset.modelId)
      parsedModels.push(parsed)
    }

    if (parsedModels.length === 0) {
      return {
        ok: false,
        models: [],
        error: translate("接口连接成功，但返回的模型列表为空")
      }
    }

    const needsCatalog = parsedModels.some(
      ({ preset }) => preset.contextWindow <= 0 || !preset.reasoningEfforts?.length
    )
    let catalogUsed = false
    let catalogError: string | undefined
    if (needsCatalog) {
      const catalogResult = await getModelsDevCatalog()
      if (catalogResult.catalog) {
        for (const { preset, providerHint } of parsedModels) {
          if (preset.contextWindow > 0 && preset.reasoningEfforts?.length) continue
          const resolved = resolveModelMetadataFromCatalog(catalogResult.catalog, {
            modelId: preset.modelId,
            providerHints: [providerHint, preset.providerName],
            baseURL: preset.baseURL
          })
          if (resolved) {
            if (preset.contextWindow <= 0 && resolved.contextWindow) {
              preset.contextWindow = resolved.contextWindow
              preset.contextWindowSource = 'models.dev'
              catalogUsed = true
            }
            if (!preset.reasoningEfforts?.length && resolved.reasoningEfforts?.length) {
              preset.reasoningEfforts = resolved.reasoningEfforts
              preset.reasoningEffortSource = 'models.dev'
              catalogUsed = true
            }
          }
        }
      } else if (catalogResult.error) {
        catalogError = catalogResult.error
      }
    }

    return {
      ok: true,
      models: parsedModels.map(({ preset }) => preset),
      baseURL: candidate.apiBaseURL,
      catalogUsed,
      catalogError
    }
  }

  return { ok: false, models: [], error: lastError }
}

export function mergeModelPresets(
  baseModels: readonly ModelPreset[],
  discoveredModels?: readonly ModelPreset[]
): ModelPreset[] {
  if (!discoveredModels || discoveredModels.length === 0) return [...baseModels]

  const discoveredByModelId = new Map(discoveredModels.map((model) => [model.modelId, model]))
  const seenModelIds = new Set(baseModels.map((model) => model.modelId))
  const seenIds = new Set(baseModels.map((model) => model.id))
  const discoveredExtras: ModelPreset[] = []

  for (const model of discoveredModels) {
    if (!model?.id || !model.modelId) continue
    if (seenModelIds.has(model.modelId) || seenIds.has(model.id)) continue
    seenModelIds.add(model.modelId)
    seenIds.add(model.id)
    discoveredExtras.push({
      ...model,
      contextWindowSource:
        model.contextWindowSource ?? (model.contextWindow > 0 ? 'api' : 'unknown')
    })
  }

  const mergedBaseModels = baseModels.map((model) => {
    const scanned = discoveredByModelId.get(model.modelId)
    if (!scanned) return model
    const nextContextWindow =
      scanned.contextWindow > 0 ? scanned.contextWindow : model.contextWindow
    const nextContextWindowSource =
      scanned.contextWindow > 0
        ? (scanned.contextWindowSource ?? 'api')
        : model.contextWindowSource
    const nextReasoningEfforts = scanned.reasoningEfforts?.length
      ? scanned.reasoningEfforts
      : model.reasoningEfforts
    const nextReasoningEffortSource = scanned.reasoningEfforts?.length
      ? (scanned.reasoningEffortSource ?? 'unknown')
      : (model.reasoningEffortSource ?? (model.reasoningEfforts?.length ? 'unknown' : undefined))
    return {
      ...model,
      contextWindow: nextContextWindow,
      contextWindowSource: nextContextWindowSource,
      ...(nextReasoningEfforts?.length
        ? {
            reasoningEfforts: nextReasoningEfforts,
            reasoningEffortSource: nextReasoningEffortSource ?? 'unknown'
          }
        : {})
    }
  })

  return [...discoveredExtras, ...mergedBaseModels]
}
