import { translate } from './i18n'
import type { ReasoningEffort } from './types'
import { extractModelReasoningEfforts } from './reasoning-effort'

const MODELS_DEV_URL = 'https://models.dev/api.json'
const CATALOG_TIMEOUT_MS = 20_000
const CATALOG_MAX_ATTEMPTS = 2
const CATALOG_RETRY_DELAY_MS = 350

type CatalogFetcher = (input: string, init?: RequestInit) => Promise<Response>

export interface ModelsDevCatalogCache {
  read: () => Promise<unknown | null>
  write: (payload: unknown) => Promise<void> | void
}

let catalogFetcher: CatalogFetcher = (input, init) => fetch(input, init)
let catalogCache: ModelsDevCatalogCache | null = null

export function configureModelsDevCatalog(options: {
  fetcher?: CatalogFetcher
  cache?: ModelsDevCatalogCache | null
}): void {
  if (options.fetcher) catalogFetcher = options.fetcher
  if (options.cache !== undefined) catalogCache = options.cache
}

export interface ModelCatalogRecord {
  contextWindow?: number
  reasoningEfforts?: ReasoningEffort[]
}

export interface ModelCatalogCandidate {
  providerId: string
  canonicalProvider?: string
  record: ModelCatalogRecord
}

export interface ModelContextCatalog {
  byProvider: Map<string, Map<string, ModelCatalogRecord>>
  byFullId: Map<string, ModelCatalogRecord>
  byModelId: Map<string, ModelCatalogCandidate[]>
}

export interface ModelMetadataMatch {
  contextWindow?: number
  reasoningEfforts?: ReasoningEffort[]
}

function toMetadataMatch(record?: ModelCatalogRecord | null): ModelMetadataMatch | null {
  if (!record) return null
  if (!record.contextWindow && !record.reasoningEfforts?.length) return null
  return {
    ...(record.contextWindow ? { contextWindow: record.contextWindow } : {}),
    ...(record.reasoningEfforts?.length ? { reasoningEfforts: record.reasoningEfforts } : {})
  }
}

const PROVIDER_ALIASES: Record<string, string[]> = {
  deepseek: ['deepseek'],
  'deepseek-ai': ['deepseek'],
  openai: ['openai'],
  anthropic: ['anthropic'],
  google: ['google', 'google-vertex'],
  gemini: ['google', 'google-vertex'],
  openrouter: ['openrouter'],
  alibaba: ['alibaba', 'alibaba-cn'],
  dashscope: ['alibaba', 'alibaba-cn'],
  qwen: ['alibaba', 'alibaba-cn'],
  moonshot: ['moonshotai', 'moonshotai-cn'],
  moonshotai: ['moonshotai', 'moonshotai-cn'],
  'moonshot-ai': ['moonshotai', 'moonshotai-cn'],
  kimi: ['moonshotai', 'moonshotai-cn'],
  zhipu: ['zhipuai'],
  zhipuai: ['zhipuai'],
  'z-ai': ['zhipuai'],
  glm: ['zhipuai'],
  bigmodel: ['zhipuai'],
  siliconflow: ['siliconflow', 'siliconflow-cn'],
  lmstudio: ['lmstudio'],
  ollama: ['ollama-cloud'],
  xai: ['xai'],
  grok: ['xai'],
  mistral: ['mistral'],
  mistralai: ['mistral'],
  cohere: ['cohere'],
  groq: ['groq'],
  together: ['togetherai'],
  togetherai: ['togetherai'],
  fireworks: ['fireworks-ai'],
  'fireworks-ai': ['fireworks-ai'],
  perplexity: ['perplexity'],
  meta: ['meta'],
  'meta-llama': ['meta']
}

const HOST_PROVIDER_HINTS: Array<[string, string[]]> = [
  ['deepseek.com', ['deepseek']],
  ['api.openai.com', ['openai']],
  ['openai.com', ['openai']],
  ['anthropic.com', ['anthropic']],
  ['generativelanguage.googleapis.com', ['google', 'google-vertex']],
  ['googleapis.com', ['google', 'google-vertex']],
  ['openrouter.ai', ['openrouter']],
  ['dashscope', ['alibaba', 'alibaba-cn']],
  ['moonshot', ['moonshotai', 'moonshotai-cn']],
  ['bigmodel.cn', ['zhipuai']],
  ['siliconflow', ['siliconflow', 'siliconflow-cn']],
  ['x.ai', ['xai']],
  ['mistral.ai', ['mistral']],
  ['cohere.com', ['cohere']],
  ['groq.com', ['groq']],
  ['together.xyz', ['togetherai']],
  ['fireworks.ai', ['fireworks-ai']],
  ['perplexity.ai', ['perplexity']]
]

let cachedCatalog: ModelContextCatalog | null = null
let inflight: Promise<{ catalog: ModelContextCatalog | null; error?: string }> | null = null

function normalizeToken(value: string): string {
  return value.trim().toLowerCase()
}

function pickContextValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed)
  }
  return undefined
}

function pickMaxContextValue(...values: unknown[]): number | undefined {
  let maximum: number | undefined
  for (const value of values) {
    const candidate = pickContextValue(value)
    if (candidate !== undefined) {
      maximum = maximum === undefined ? candidate : Math.max(maximum, candidate)
    }
  }
  return maximum
}

function sameReasoningEfforts(
  left?: ReasoningEffort[],
  right?: ReasoningEffort[]
): boolean {
  if (!left?.length && !right?.length) return true
  if (!left || !right || left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

function sameCatalogRecord(left: ModelCatalogRecord, right: ModelCatalogRecord): boolean {
  return (
    (left.contextWindow ?? 0) === (right.contextWindow ?? 0) &&
    sameReasoningEfforts(left.reasoningEfforts, right.reasoningEfforts)
  )
}

function selectModelIdCandidate(
  candidates: readonly ModelCatalogCandidate[]
): ModelCatalogRecord | undefined {
  const canonical = candidates.find(
    (candidate) =>
      candidate.canonicalProvider !== undefined &&
      candidate.canonicalProvider === candidate.providerId
  )
  if (canonical) return canonical.record
  return [...candidates].sort(
    (left, right) =>
      (right.record.contextWindow ?? 0) - (left.record.contextWindow ?? 0) ||
      (right.record.reasoningEfforts?.length ?? 0) -
        (left.record.reasoningEfforts?.length ?? 0)
  )[0]?.record
}

function addProviderHints(target: Set<string>, rawHints: Array<string | undefined>): void {
  for (const rawHint of rawHints) {
    if (!rawHint) continue
    const hint = normalizeToken(rawHint)
    if (!hint || hint === 'custom' || hint === 'openai-compatible') continue
    const aliases = PROVIDER_ALIASES[hint] ?? [hint]
    for (const alias of aliases) target.add(alias)
  }
}

function addHostProviderHints(target: Set<string>, baseURL?: string): void {
  if (!baseURL) return
  try {
    const host = new URL(baseURL).hostname.toLowerCase()
    for (const [fragment, hints] of HOST_PROVIDER_HINTS) {
      if (host.includes(fragment)) {
        for (const hint of hints) target.add(hint)
      }
    }
  } catch {
    return
  }
}

function buildModelIdVariants(rawModelId: string): {
  full: string[]
  bare: string[]
  providerPrefixes: string[]
} {
  const normalized = normalizeToken(rawModelId).replace(/^models\//, '')
  const full = new Set<string>()
  const bare = new Set<string>()
  const providerPrefixes: string[] = []

  if (!normalized) return { full: [], bare: [], providerPrefixes }

  full.add(normalized)
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length > 1) {
    providerPrefixes.push(parts[0]!)
    for (let i = 1; i < parts.length; i += 1) {
      const variant = parts.slice(i).join('/')
      bare.add(variant)
      full.add(variant)
    }
  } else {
    bare.add(normalized)
  }

  const colonCandidates = new Set<string>([...full, ...bare])
  for (const candidate of colonCandidates) {
    const colonIndex = candidate.lastIndexOf(':')
    if (colonIndex > 0) {
      const withoutTag = candidate.slice(0, colonIndex)
      if (withoutTag) {
        bare.add(withoutTag)
        full.add(withoutTag)
      }
    }
  }

  return {
    full: [...full],
    bare: [...bare],
    providerPrefixes
  }
}

function parseModelsDevCatalog(payload: unknown): ModelContextCatalog {
  const byProvider = new Map<string, Map<string, ModelCatalogRecord>>()
  const byFullId = new Map<string, ModelCatalogRecord>()
  const byModelId = new Map<string, ModelCatalogCandidate[]>()

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { byProvider, byFullId, byModelId }
  }

  for (const [rawProviderId, rawProvider] of Object.entries(payload as Record<string, unknown>)) {
    if (!rawProvider || typeof rawProvider !== 'object') continue
    const providerId = normalizeToken(rawProviderId)
    if (!providerId) continue
    const providerRecord = rawProvider as Record<string, unknown>
    const rawModels = providerRecord.models
    if (!rawModels || typeof rawModels !== 'object' || Array.isArray(rawModels)) continue

    const providerModels = new Map<string, ModelCatalogRecord>()
    for (const [rawModelKey, rawModel] of Object.entries(rawModels as Record<string, unknown>)) {
      if (!rawModel || typeof rawModel !== 'object') continue
      const modelRecord = rawModel as Record<string, unknown>
      const limit =
        modelRecord.limit && typeof modelRecord.limit === 'object'
          ? (modelRecord.limit as Record<string, unknown>)
          : null
      const contextWindow = pickMaxContextValue(
        limit?.context,
        limit?.input,
        limit?.max_input_tokens,
        limit?.maxInputTokens,
        modelRecord.context_length,
        modelRecord.context_window,
        modelRecord.max_context_length,
        modelRecord.maxContextLength
      )
      const reasoningEfforts = extractModelReasoningEfforts(modelRecord)
      if (!contextWindow && reasoningEfforts.length === 0) continue

      const rawModelId =
        typeof modelRecord.id === 'string' && modelRecord.id.trim()
          ? modelRecord.id
          : rawModelKey
      const modelId = normalizeToken(rawModelId).replace(/^models\//, '')
      if (!modelId) continue

      const catalogRecord: ModelCatalogRecord = {
        ...(contextWindow ? { contextWindow } : {}),
        ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {})
      }
      const canonicalProvider =
        typeof modelRecord.canonical_model_id === 'string' &&
        modelRecord.canonical_model_id.includes('/')
          ? normalizeToken(modelRecord.canonical_model_id.split('/')[0] ?? '')
          : undefined
      providerModels.set(modelId, catalogRecord)
      byFullId.set(`${providerId}/${modelId}`, catalogRecord)

      const candidates = byModelId.get(modelId) ?? []
      if (
        !candidates.some(
          (candidate) =>
            candidate.providerId === providerId &&
            sameCatalogRecord(candidate.record, catalogRecord)
        )
      ) {
        candidates.push({
          providerId,
          ...(canonicalProvider ? { canonicalProvider } : {}),
          record: catalogRecord
        })
      }
      byModelId.set(modelId, candidates)
    }

    if (providerModels.size > 0) {
      byProvider.set(providerId, providerModels)
    }
  }

  return { byProvider, byFullId, byModelId }
}

function describeCatalogError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return translate("models.dev 请求超时")
    }
    if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
      return translate("无法连接 models.dev")
    }
    if (error.message) return error.message
  }
  return translate("无法读取 models.dev 目录")
}

async function fetchModelsDevCatalog(): Promise<ModelContextCatalog> {
  let lastError: unknown
  for (let attempt = 1; attempt <= CATALOG_MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS)
    try {
      const response = await catalogFetcher(MODELS_DEV_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      })
      if (!response.ok) {
        throw new Error(translate("models.dev 返回 HTTP {0}", { 0: response.status }))
      }
      const payload = (await response.json()) as unknown
      const catalog = parseModelsDevCatalog(payload)
      if (catalog.byFullId.size === 0) {
        throw new Error(translate("models.dev 返回的数据为空或格式异常"))
      }
      void Promise.resolve(catalogCache?.write(payload)).catch(() => {})
      return catalog
    } catch (error) {
      lastError = error
      if (attempt < CATALOG_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, CATALOG_RETRY_DELAY_MS))
      }
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError
}

async function loadCachedModelsDevCatalog(): Promise<ModelContextCatalog | null> {
  if (!catalogCache) return null
  try {
    const payload = await catalogCache.read()
    if (!payload) return null
    const catalog = parseModelsDevCatalog(payload)
    return catalog.byFullId.size > 0 ? catalog : null
  } catch {
    return null
  }
}

async function refreshModelsDevCatalog(): Promise<{
  catalog: ModelContextCatalog | null
  error?: string
}> {
  try {
    const catalog = await fetchModelsDevCatalog()
    cachedCatalog = catalog
    return { catalog }
  } catch (error) {
    return {
      catalog: null,
      error: describeCatalogError(error)
    }
  }
}

export async function getModelsDevCatalog(): Promise<{
  catalog: ModelContextCatalog | null
  error?: string
}> {
  if (cachedCatalog) {
    return { catalog: cachedCatalog }
  }
  if (!inflight) {
    inflight = (async () => {
      const cached = await loadCachedModelsDevCatalog()
      if (cached) {
        cachedCatalog = cached
        void refreshModelsDevCatalog()
        return { catalog: cached }
      }
      return refreshModelsDevCatalog()
    })()
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

export function resolveModelMetadataFromCatalog(
  catalog: ModelContextCatalog,
  options: {
    modelId: string
    providerHints?: Array<string | undefined>
    baseURL?: string
  }
): ModelMetadataMatch | null {
  const { full, bare, providerPrefixes } = buildModelIdVariants(options.modelId)
  if (full.length === 0) return null

  const providerHints = new Set<string>()
  addProviderHints(providerHints, [...(options.providerHints ?? []), ...providerPrefixes])
  addHostProviderHints(providerHints, options.baseURL)

  for (const providerHint of providerHints) {
    const providerModels = catalog.byProvider.get(providerHint)
    if (!providerModels) continue
    for (const candidate of [...full, ...bare]) {
      const resolved = toMetadataMatch(providerModels.get(candidate))
      if (resolved) return resolved
    }
  }

  for (const candidate of full) {
    if (!candidate.includes('/')) continue
    const resolved = toMetadataMatch(catalog.byFullId.get(candidate))
    if (resolved) return resolved
  }

  for (const candidate of bare) {
    const resolved = toMetadataMatch(
      selectModelIdCandidate(catalog.byModelId.get(candidate) ?? [])
    )
    if (resolved) return resolved
  }

  return null
}
