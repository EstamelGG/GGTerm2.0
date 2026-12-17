import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  AccentColor,
  AppSettings,
  ApprovalPolicy,
  AutoArchiveDays,
  ContextWindowSource,
  DiscoverModelsInput,
  FontFamily,
  FontSizeScale,
  ModelDiscoveryResult,
  ModelPreset,
  ReasoningEffort,
  SendShortcut,
  ThemeMode,
  ThemePreset
} from '@shared/types'
import { APPROVAL_POLICY_OPTIONS } from '@shared/approval-policy'
import { mergeModelPresets } from '@shared/model-discovery'
import {
  normalizeReasoningEffort,
  REASONING_EFFORT_LABELS
} from '@shared/reasoning-effort'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  ExternalLink,
  Globe2,
  KeyRound,
  Loader2,
  RotateCcw,
  ShieldCheck,
  ShieldOff
} from 'lucide-react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import {
  CheckIcon,
  ChevronLeftIcon,
  ComposeIcon,
  InfoIcon,
  ModelChipIcon,
  PolicyOctagonIcon,
  SearchIcon,
  SettingsGearIcon,
  SunIcon
} from './Icons'
import { Select, type SelectOption } from './Select'
import { normalizeHexColor } from '../utils/color'

interface SettingsPageProps {
  settings: AppSettings
  effectiveTheme: 'light' | 'dark'
  models: ModelPreset[]
  onClose: () => void
  onSave: (patch: Partial<AppSettings> & { apiKey?: string }) => Promise<void>
  onDiscoverModels: (input: DiscoverModelsInput) => Promise<ModelDiscoveryResult>
}

type SettingsSection = 'appearance' | 'editor' | 'approval' | 'models' | 'general' | 'about'

interface NavItem {
  id: SettingsSection
  label: string
  icon: typeof SunIcon
  keywords: string
}

const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: '应用',
    items: [
      {
        id: 'appearance',
        label: '外观',
        icon: SunIcon,
        keywords: '主题 外观 浅色 深色 自动 跟随系统 强调色 颜色 字号 字体 动画 theme appearance accent font'
      },
      {
        id: 'editor',
        label: '编辑器',
        icon: ComposeIcon,
        keywords: '编辑器 发送 enter 快捷键 换行 拼写 上下文 editor shortcut spell context'
      },
      {
        id: 'approval',
        label: '审批策略',
        icon: PolicyOctagonIcon,
        keywords: '审批 策略 严格 自动 宽松 确认 权限 approval policy'
      },
      {
        id: 'models',
        label: '模型与接口',
        icon: ModelChipIcon,
        keywords: '模型 接口 token api key 密钥 地址 思维强度 推理 上下文 deepseek openai model api reasoning'
      }
    ]
  },
  {
    label: '系统',
    items: [
      {
        id: 'general',
        label: '常规',
        icon: SettingsGearIcon,
        keywords: '常规 通用 归档 自动归档 不活跃 archive general'
      },
      {
        id: 'about',
        label: '关于',
        icon: InfoIcon,
        keywords: '关于 版本 信息 应用 about version'
      }
    ]
  }
]

const THEME_CHOICES: Array<{
  value: ThemeMode
  label: string
  description: string
}> = [
  { value: 'light', label: '浅色', description: '明亮清爽的界面' },
  { value: 'dark', label: '深色', description: '适合低光环境' },
  { value: 'system', label: '自动', description: '跟随系统外观' }
]

const THEME_PRESETS: Array<{
  value: ThemePreset
  label: string
}> = [
  { value: 'default', label: '默认' },
  { value: 'graphite', label: '石墨' },
  { value: 'warm', label: '暖纸' },
  { value: 'ocean', label: '海盐' }
]

const ACCENT_CHOICES: Array<{
  value: Exclude<AccentColor, 'custom'>
  label: string
  swatch: string
}> = [
  { value: 'blue', label: '经典蓝', swatch: '#2563eb' },
  { value: 'violet', label: '暮光紫', swatch: '#7c3aed' },
  { value: 'emerald', label: '森林绿', swatch: '#047857' },
  { value: 'amber', label: '琥珀橙', swatch: '#c2410c' },
  { value: 'rose', label: '玫瑰红', swatch: '#be123c' }
]

const DEFAULT_CUSTOM_ACCENT = '#2563eb'

const FONT_SIZE_CHOICES: Array<{
  value: FontSizeScale
  label: string
  description: string
}> = [
  { value: 'small', label: '小', description: '更紧凑，显示更多内容' },
  { value: 'standard', label: '标准', description: '默认大小，原来的紧凑规格' },
  { value: 'large', label: '大', description: '更容易阅读' }
]

const FONT_FAMILY_CHOICES: Array<{
  value: FontFamily
  label: string
}> = [
  { value: 'system', label: '系统' },
  { value: 'humanist', label: '无衬线' },
  { value: 'serif', label: '衬线' },
  { value: 'mono', label: '等宽' }
]

const SEND_SHORTCUT_CHOICES: Array<{
  value: SendShortcut
  label: string
  description: string
}> = [
  { value: 'enter', label: 'Enter 发送', description: 'Shift + Enter 换行' },
  { value: 'mod-enter', label: 'Ctrl / ⌘ + Enter 发送', description: 'Enter 换行' }
]

const AUTO_ARCHIVE_OPTIONS: SelectOption[] = [
  { value: '0', label: '关闭' },
  { value: '30', label: '30 天未活动' },
  { value: '60', label: '60 天未活动' },
  { value: '90', label: '90 天未活动' }
]

const APPROVAL_POLICY_ICON_STYLES: Record<ApprovalPolicy, string> = {
  'confirm-all': 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
  'readonly-auto': 'bg-[var(--accent-soft-bg)] text-[var(--accent-link)]',
  'full-auto': 'bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]'
}

const APPROVAL_POLICY_ICONS: Record<ApprovalPolicy, typeof ShieldCheck> = {
  'confirm-all': ShieldCheck,
  'readonly-auto': Bot,
  'full-auto': ShieldOff
}

const DEFAULT_CONTEXT_WINDOW = 128000

const CONTEXT_WINDOW_PRESETS: Array<{ value: number; label: string }> = [
  { value: 8192, label: '8K · 8,192 tokens' },
  { value: 16384, label: '16K · 16,384 tokens' },
  { value: 32768, label: '32K · 32,768 tokens' },
  { value: 65536, label: '64K · 65,536 tokens' },
  { value: 128000, label: '128K · 128,000 tokens' },
  { value: 200000, label: '200K · 200,000 tokens' },
  { value: 256000, label: '256K · 256,000 tokens' },
  { value: 1000000, label: '1M · 1,000,000 tokens' }
]

const FALLBACK_REASONING_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high']

const CONTEXT_WINDOW_SOURCE_LABELS: Record<ContextWindowSource, string> = {
  api: '接口返回',
  'models.dev': 'models.dev',
  preset: '模型预设',
  manual: '手动设置',
  unknown: '未检测'
}

const CONTEXT_WINDOW_SOURCE_STYLES: Record<ContextWindowSource, string> = {
  api: 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]',
  'models.dev': 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]',
  preset: 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
  manual: 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]',
  unknown: 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]'
}

const modelConfigSchema = z.object({
  modelId: z.string().min(1, '请选择默认模型'),
  contextWindow: z
    .number()
    .int('上下文窗口必须是整数')
    .min(1024, '上下文窗口不能小于 1K')
    .max(10_000_000, '上下文窗口不能超过 10M'),
  contextWindowSource: z.enum(['api', 'models.dev', 'preset', 'manual', 'unknown']),
  reasoningEffort: z.enum(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  apiBaseURL: z
    .string()
    .trim()
    .min(1, '请输入接口地址')
    .refine((value) => {
      try {
        const url = new URL(value)
        return url.protocol === 'http:' || url.protocol === 'https:'
      } catch {
        return false
      }
    }, '请输入有效的 HTTP(S) 接口地址，例如 https://api.example.com/v1'),
  apiKey: z.string().trim()
})

type ModelConfigFormValues = z.infer<typeof modelConfigSchema>

function getModelContextSource(model?: ModelPreset): ContextWindowSource {
  if (model?.contextWindowSource) return model.contextWindowSource
  if (model && model.contextWindow > 0) return 'preset'
  return 'unknown'
}

function getModelReasoningEfforts(model?: ModelPreset): ReasoningEffort[] {
  return model?.reasoningEfforts?.length ? model.reasoningEfforts : FALLBACK_REASONING_EFFORTS
}

function resolveReasoningEffort(model: ModelPreset | undefined, value: unknown): ReasoningEffort {
  const normalized = normalizeReasoningEffort(value)
  if (normalized === 'default') return 'default'
  return getModelReasoningEfforts(model).includes(normalized) ? normalized : 'default'
}

function formatContextWindow(tokens?: number): string {
  if (!tokens) return '—'
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (tokens >= 1000) {
    const thousands = tokens / 1000
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`
  }
  return String(tokens)
}

function normalizeEndpoint(value?: string): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    const pathname = url.pathname.replace(/\/+$/, '')
    return `${url.protocol}//${url.host}${pathname}`.toLowerCase()
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase()
  }
}

function SectionHeader({ title, description }: { title: string; description?: string }) {
  return (
    <div className="mb-7">
      <h1 className="text-[18.5px] font-semibold text-[var(--ink-primary)]">{title}</h1>
      {description ? (
        <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
          {description}
        </p>
      ) : null}
    </div>
  )
}

function ToggleSwitch({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors ${
        checked
          ? 'border-[var(--accent)] bg-[var(--accent)]'
          : 'border-[var(--border-control)] bg-[var(--border-control)]'
      }`}
    >
      <span
        className="block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform"
        style={{ transform: checked ? 'translateX(19px)' : 'translateX(3px)' }}
      />
    </button>
  )
}

function ColorDot({ color }: { color: string }) {
  return (
    <span
      className="inline-flex h-3.5 w-3.5 shrink-0 rounded-full border border-black/10"
      style={{ backgroundColor: color }}
    />
  )
}

function ColorModePreview({ mode }: { mode: ThemeMode }) {
  if (mode === 'light') {
    return (
      <div className="flex h-full w-full bg-[#ffffff]">
        <div className="w-[30%] border-r border-[#e7e7ea] bg-[#f6f6f6]" />
        <div className="flex flex-1 flex-col gap-1 p-1.5">
          <div className="h-1 w-2/3 rounded-full bg-[#d7d7dd]" />
          <div className="h-1 w-1/2 rounded-full bg-[#e7e7ec]" />
          <div className="mt-auto h-2.5 w-full rounded-[4px] bg-[#e8eef8]" />
        </div>
      </div>
    )
  }
  if (mode === 'dark') {
    return (
      <div className="flex h-full w-full bg-[#1c1c1f]">
        <div className="w-[30%] border-r border-[#2f2f35] bg-[#161618]" />
        <div className="flex flex-1 flex-col gap-1 p-1.5">
          <div className="h-1 w-2/3 rounded-full bg-[#4a4a54]" />
          <div className="h-1 w-1/2 rounded-full bg-[#383840]" />
          <div className="mt-auto h-2.5 w-full rounded-[4px] bg-[#263245]" />
        </div>
      </div>
    )
  }
  return (
    <div className="relative h-full w-full">
      <div className="absolute inset-0 flex bg-[#ffffff]">
        <div className="w-[30%] border-r border-[#e7e7ea] bg-[#f6f6f6]" />
        <div className="flex flex-1 flex-col gap-1 p-1.5">
          <div className="h-1 w-2/3 rounded-full bg-[#d7d7dd]" />
          <div className="h-1 w-1/2 rounded-full bg-[#e7e7ec]" />
        </div>
      </div>
      <div className="absolute inset-0 flex bg-[#1c1c1f] [clip-path:polygon(56%_0,100%_0,100%_100%,34%_100%)]">
        <div className="flex flex-1 flex-col gap-1 p-1.5 pl-[44%]">
          <div className="h-1 w-1/2 rounded-full bg-[#4a4a54]" />
          <div className="h-1 w-1/3 rounded-full bg-[#383840]" />
        </div>
      </div>
    </div>
  )
}

function SettingGroup({
  label,
  action,
  className = '',
  children
}: {
  label: string
  action?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={className}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="text-[13px] font-medium text-[var(--ink-secondary)]">{label}</div>
        {action}
      </div>
      <div className="border-t border-[var(--border-hairline)]">{children}</div>
    </section>
  )
}

function SettingRow({
  title,
  description,
  htmlFor,
  children
}: {
  title: string
  description?: ReactNode
  htmlFor?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-[var(--border-hairline)] py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="min-w-0 max-w-[360px]">
        {htmlFor ? (
          <label
            htmlFor={htmlFor}
            className="block text-[13.5px] font-medium text-[var(--ink-primary)]"
          >
            {title}
          </label>
        ) : (
          <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">{title}</div>
        )}
        {description ? (
          <div className="mt-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
            {description}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{children}</div>
    </div>
  )
}

function ColorPill({
  value,
  displayColor,
  inputColor,
  ariaLabel,
  onChange
}: {
  value: string | null
  displayColor: string
  inputColor: string
  ariaLabel: string
  onChange: (value: string) => void
}) {
  const normalizedInput = normalizeHexColor(value ?? inputColor) ?? inputColor
  return (
    <label
      title={`选择${ariaLabel}`}
      className="relative inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-2 pr-3 text-[12.5px] text-[var(--ink-primary)] transition-colors hover:border-[var(--border-control)] focus-within:ring-2 focus-within:ring-[var(--accent)]/20"
    >
      <span
        className="h-4 w-4 shrink-0 rounded-full border border-black/10 shadow-sm"
        style={{ backgroundColor: value ?? displayColor }}
      />
      <span className="font-mono text-[11.5px] uppercase tracking-tight">
        {value ? value.toUpperCase() : '自动'}
      </span>
      <input
        type="color"
        aria-label={ariaLabel}
        value={normalizedInput}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  )
}

export function SettingsPage({
  settings,
  effectiveTheme,
  models,
  onClose,
  onSave,
  onDiscoverModels
}: SettingsPageProps) {
  const [activeSection, setActiveSection] = useState<SettingsSection>('appearance')
  const [query, setQuery] = useState('')

  const [showApiKey, setShowApiKey] = useState(false)
  const [urlShaking, setUrlShaking] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [scannedModels, setScannedModels] = useState<ModelPreset[]>([])
  const [scanState, setScanState] = useState<'idle' | 'saving' | 'scanning'>('idle')
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanNotice, setScanNotice] = useState<string | null>(null)
  const [scanCatalogError, setScanCatalogError] = useState<string | null>(null)
  const shakeTimerRef = useRef<number | null>(null)
  const savedTimerRef = useRef<number | null>(null)
  const scanRunIdRef = useRef(0)
  const scannedOnceRef = useRef(settings.discoveredModels.length > 0)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())

  const initialSavedModel = models.find((m) => m.id === settings.selectedModelId) ?? models[0]
  const savedContextSource: ContextWindowSource =
    settings.contextWindowSource ?? getModelContextSource(initialSavedModel)
  const savedContextWindow =
    settings.contextWindow > 0
      ? settings.contextWindow
      : initialSavedModel?.contextWindow || DEFAULT_CONTEXT_WINDOW
  const savedReasoningEffort = resolveReasoningEffort(
    initialSavedModel,
    settings.reasoningEffort
  )

  const {
    control,
    register,
    setValue,
    getValues,
    trigger,
    formState: { errors }
  } = useForm<ModelConfigFormValues>({
    resolver: zodResolver(modelConfigSchema),
    mode: 'onTouched',
    defaultValues: {
      modelId: settings.selectedModelId,
      contextWindow: savedContextWindow,
      contextWindowSource: savedContextSource,
      reasoningEffort: savedReasoningEffort,
      apiBaseURL: settings.apiBaseURL,
      apiKey: ''
    }
  })

  const watchedModelId = useWatch({ control, name: 'modelId' })
  const watchedContextWindow = useWatch({ control, name: 'contextWindow' })
  const watchedContextWindowSource = useWatch({ control, name: 'contextWindowSource' })
  const watchedApiKey = useWatch({ control, name: 'apiKey' })

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current)
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current)
    }
  }, [])

  const normalizedQuery = query.trim().toLowerCase()
  const filteredGroups = useMemo(
    () =>
      NAV_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (!normalizedQuery) return true
          return (
            item.label.toLowerCase().includes(normalizedQuery) ||
            item.keywords.toLowerCase().includes(normalizedQuery)
          )
        })
      })).filter((group) => group.items.length > 0),
    [normalizedQuery]
  )

  const modelCatalog = useMemo(
    () => mergeModelPresets(models, scannedModels),
    [models, scannedModels]
  )

  const modelOptions = useMemo<SelectOption[]>(
    () =>
      modelCatalog.map((m) => ({
        value: m.id,
        label: m.label,
        sublabel: m.modelId
      })),
    [modelCatalog]
  )

  const selectedModel = modelCatalog.find((m) => m.id === watchedModelId) ?? modelCatalog[0]
  const contextWindowOptions = useMemo<SelectOption[]>(() => {
    const current = Number(watchedContextWindow)
    const supported = selectedModel?.contextWindow ?? 0
    const options = new Map<number, SelectOption>()

    for (const preset of CONTEXT_WINDOW_PRESETS) {
      if (supported > 0 && preset.value > supported) continue
      options.set(preset.value, {
        value: String(preset.value),
        label: preset.label
      })
    }

    if (supported > 0) {
      options.set(supported, {
        value: String(supported),
        label: `${formatContextWindow(supported)} · ${supported.toLocaleString('en-US')} tokens`,
        sublabel: '模型支持'
      })
    }

    if (current > 0 && !options.has(current)) {
      const exceedsSupport = supported > 0 && current > supported
      options.set(current, {
        value: String(current),
        label: `${exceedsSupport ? '当前值（超出模型支持）' : '当前值'} · ${current.toLocaleString('en-US')} tokens`,
        disabled: exceedsSupport
      })
    }

    return Array.from(options.values()).sort((left, right) => Number(left.value) - Number(right.value))
  }, [selectedModel, watchedContextWindow])
  const activeContextSource: ContextWindowSource =
    watchedContextWindowSource ?? getModelContextSource(selectedModel)
  const actualApiKeyConfigured = settings.apiKeyConfigured
  const apiKeyPending = (watchedApiKey ?? '').trim().length > 0
  const modelBusy = scanState !== 'idle'

  const reasoningEffortOptions = useMemo<SelectOption[]>(() => {
    const efforts = getModelReasoningEfforts(selectedModel)
    return [
      { value: 'default', label: REASONING_EFFORT_LABELS.default },
      ...efforts.map((effort) => ({
        value: effort,
        label: REASONING_EFFORT_LABELS[effort]
      }))
    ]
  }, [selectedModel])

  const triggerUrlShake = () => {
    setUrlShaking(false)
    if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current)
    requestAnimationFrame(() => {
      setUrlShaking(true)
      shakeTimerRef.current = window.setTimeout(() => {
        setUrlShaking(false)
        shakeTimerRef.current = null
      }, 360)
    })
  }

  const showSavedFeedback = () => {
    setSavedFlash(true)
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current)
    savedTimerRef.current = window.setTimeout(() => {
      setSavedFlash(false)
      savedTimerRef.current = null
    }, 1800)
  }

  const persistModelPatch = (
    patch: Partial<AppSettings> & { apiKey?: string }
  ): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      setSaveError(null)
      try {
        await onSave(patch)
        showSavedFeedback()
        return true
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : '保存失败，请稍后重试')
        return false
      }
    }
    const result = saveQueueRef.current.then(run, run)
    saveQueueRef.current = result.then(() => undefined)
    return result
  }

  const handleConnectionInputChange = () => {
    scanRunIdRef.current += 1
    setScanState('idle')
    setSavedFlash(false)
    setSaveError(null)
    setScanError(null)
    setScanNotice(null)
    setScanCatalogError(null)
  }

  const scanModels = async (rawBaseURL: string, typedApiKey: string, runId: number) => {
    setScanError(null)
    setScanNotice(null)
    setScanCatalogError(null)
    try {
      const result = await onDiscoverModels({
        apiBaseURL: rawBaseURL,
        ...(typedApiKey ? { apiKey: typedApiKey } : {})
      })
      if (runId !== scanRunIdRef.current) return
      if (!result.ok) {
        setScanError(result.error ?? '扫描失败，请检查接口地址与 Token')
        return
      }

      const resolvedBaseURL = result.baseURL ?? rawBaseURL
      setScannedModels(result.models)

      const baseModels = models.filter((model) => !model.id.startsWith('remote:'))
      const nextCatalog = mergeModelPresets(baseModels, result.models)
      const currentValues = getValues()
      const currentModel = modelCatalog.find((m) => m.id === currentValues.modelId)
      const currentScanned = currentModel
        ? result.models.find((m) => m.modelId === currentModel.modelId)
        : undefined
      let nextModelId = currentValues.modelId
      let nextWindow = currentValues.contextWindow
      let nextSource = currentValues.contextWindowSource
      if (currentScanned) {
        const matchingPreset = baseModels.find((m) => m.modelId === currentScanned.modelId)
        if (currentScanned.contextWindow > 0) {
          nextWindow = currentScanned.contextWindow
          nextSource = getModelContextSource(currentScanned)
        } else if (matchingPreset && matchingPreset.contextWindow > 0) {
          nextWindow = matchingPreset.contextWindow
          nextSource = getModelContextSource(matchingPreset)
        } else {
          nextSource = 'unknown'
        }
      } else {
        const firstScanned = result.models[0]
        if (firstScanned) {
          const matchingPreset = baseModels.find((m) => m.modelId === firstScanned.modelId)
          nextModelId = matchingPreset?.id ?? firstScanned.id
          nextWindow =
            firstScanned.contextWindow ||
            matchingPreset?.contextWindow ||
            DEFAULT_CONTEXT_WINDOW
          nextSource =
            firstScanned.contextWindow > 0
              ? getModelContextSource(firstScanned)
              : matchingPreset
                ? getModelContextSource(matchingPreset)
                : 'unknown'
        }
      }
      const nextModel = nextCatalog.find((m) => m.id === nextModelId) ?? nextCatalog[0]
      const nextEffort = resolveReasoningEffort(nextModel, currentValues.reasoningEffort)

      setValue('apiBaseURL', resolvedBaseURL, { shouldDirty: false, shouldValidate: true })
      setValue('modelId', nextModelId, { shouldDirty: false, shouldValidate: true })
      setValue('contextWindow', nextWindow, { shouldDirty: false, shouldValidate: true })
      setValue('contextWindowSource', nextSource, { shouldDirty: false, shouldValidate: true })
      setValue('reasoningEffort', nextEffort, { shouldDirty: false, shouldValidate: true })

      const saved = await persistModelPatch({
        apiBaseURL: resolvedBaseURL,
        selectedModelId: nextModelId,
        contextWindow: nextWindow,
        contextWindowSource: nextSource,
        reasoningEffort: nextEffort,
        discoveredModels: result.models
      })
      if (runId !== scanRunIdRef.current || !saved) return
      scannedOnceRef.current = true

      const apiCount = result.models.filter((m) => m.contextWindowSource === 'api').length
      const catalogCount = result.models.filter(
        (m) => m.contextWindowSource === 'models.dev'
      ).length
      const unknownCount = result.models.filter(
        (m) => m.contextWindowSource === 'unknown' || m.contextWindow <= 0
      ).length
      const sourceSummary = [
        apiCount > 0 ? `接口返回 ${apiCount}` : null,
        catalogCount > 0 ? `models.dev 补齐 ${catalogCount}` : null,
        unknownCount > 0 ? `未检测 ${unknownCount}` : null
      ].filter(Boolean)
      setScanNotice(
        `已发现 ${result.models.length} 个可用模型${
          sourceSummary.length > 0 ? ` · ${sourceSummary.join(' · ')}` : ''
        }`
      )
      setScanCatalogError(result.catalogError ?? null)
    } catch (error) {
      if (runId === scanRunIdRef.current) {
        setScanError(error instanceof Error ? error.message : '扫描失败，请稍后重试')
      }
    }
  }

  const handleConnectionBlur = async () => {
    const valid = await trigger('apiBaseURL')
    if (!valid) {
      triggerUrlShake()
      return
    }

    const values = getValues()
    const rawURL = values.apiBaseURL.trim()
    const typedApiKey = values.apiKey.trim()
    const endpointChanged =
      normalizeEndpoint(rawURL) !== normalizeEndpoint(settings.apiBaseURL)
    const keyProvided = typedApiKey.length > 0
    const keyAvailable = keyProvided || settings.apiKeyConfigured
    const shouldSave = endpointChanged || keyProvided
    const shouldScan = keyAvailable && (shouldSave || !scannedOnceRef.current)

    if (!shouldSave && !shouldScan) return
    if (!shouldSave && scanState !== 'idle') return

    const runId = ++scanRunIdRef.current
    setSaveError(null)
    setScanError(null)
    setScanCatalogError(null)

    try {
      if (endpointChanged) {
        setScannedModels([])
      }

      if (shouldSave) {
        setScanState('saving')
        const saved = await persistModelPatch({
          apiBaseURL: rawURL,
          ...(keyProvided ? { apiKey: typedApiKey } : {})
        })
        if (runId !== scanRunIdRef.current) return
        if (!saved) {
          setScanState('idle')
          return
        }
        if (keyProvided) {
          setValue('apiKey', '', { shouldDirty: false })
        }
      }

      if (!keyAvailable) {
        setScanNotice(null)
        return
      }

      setScanState('scanning')
      await scanModels(rawURL, typedApiKey, runId)
    } finally {
      if (runId === scanRunIdRef.current) {
        setScanState('idle')
      }
    }
  }

  const handleModelChange = (nextId: string) => {
    if (modelBusy || nextId === getValues('modelId')) return
    const nextModel = modelCatalog.find((m) => m.id === nextId)
    const nextWindow =
      nextModel && nextModel.contextWindow > 0
        ? nextModel.contextWindow
        : DEFAULT_CONTEXT_WINDOW
    const nextSource: ContextWindowSource =
      nextModel && nextModel.contextWindow > 0
        ? getModelContextSource(nextModel)
        : 'unknown'
    const nextEffort = resolveReasoningEffort(nextModel, getValues('reasoningEffort'))

    setValue('modelId', nextId, { shouldDirty: true, shouldValidate: true })
    setValue('contextWindow', nextWindow, { shouldDirty: true, shouldValidate: true })
    setValue('contextWindowSource', nextSource, { shouldDirty: true, shouldValidate: true })
    setValue('reasoningEffort', nextEffort, { shouldDirty: true, shouldValidate: true })
    setScanNotice(null)
    void persistModelPatch({
      selectedModelId: nextId,
      contextWindow: nextWindow,
      contextWindowSource: nextSource,
      reasoningEffort: nextEffort
    })
  }

  const handleContextWindowChange = (nextValue: string) => {
    if (modelBusy) return
    const nextWindow = Number(nextValue)
    const supported = selectedModel?.contextWindow ?? 0
    const nextSource: ContextWindowSource =
      supported > 0 && nextWindow === supported
        ? getModelContextSource(selectedModel)
        : 'manual'
    setValue('contextWindow', nextWindow, { shouldDirty: true, shouldValidate: true })
    setValue('contextWindowSource', nextSource, { shouldDirty: true, shouldValidate: true })
    setScanNotice(null)
    void persistModelPatch({
      contextWindow: nextWindow,
      contextWindowSource: nextSource
    })
  }

  const handleReasoningEffortChange = (nextValue: string) => {
    if (modelBusy) return
    const nextEffort = normalizeReasoningEffort(nextValue)
    setValue('reasoningEffort', nextEffort, { shouldDirty: true, shouldValidate: true })
    setScanNotice(null)
    void persistModelPatch({ reasoningEffort: nextEffort })
  }

  const currentThemeChoice =
    THEME_CHOICES.find((choice) => choice.value === settings.theme) ?? THEME_CHOICES[0]!
  const customAccentValue =
    normalizeHexColor(settings.customAccentColor) ?? DEFAULT_CUSTOM_ACCENT
  const hasCustomAppearance =
    settings.theme !== 'light' ||
    settings.themePreset !== 'default' ||
    settings.accentColor !== 'blue' ||
    settings.customBackground !== null ||
    settings.customForeground !== null ||
    settings.fontFamily !== 'system' ||
    settings.fontSize !== 'standard' ||
    settings.reduceMotion

  const themePresetOptions: SelectOption[] = THEME_PRESETS.map((preset) => ({
    value: preset.value,
    label: preset.label,
    triggerIcon: (
      <span className="text-[11px] font-semibold tracking-tight text-[var(--ink-secondary)]">
        Aa
      </span>
    )
  }))

  const fontFamilyOptions: SelectOption[] = FONT_FAMILY_CHOICES.map((choice) => ({
    value: choice.value,
    label: choice.label,
    triggerIcon: (
      <span className="text-[11px] font-semibold tracking-tight text-[var(--ink-secondary)]">
        Aa
      </span>
    )
  }))

  const accentOptions: SelectOption[] = [
    ...ACCENT_CHOICES.map((choice) => ({
      value: choice.value,
      label: choice.label,
      icon: <ColorDot color={choice.swatch} />,
      triggerIcon: <ColorDot color={choice.swatch} />
    })),
    {
      value: 'custom',
      label: '自定义颜色',
      icon: <ColorDot color={customAccentValue} />,
      triggerIcon: <ColorDot color={customAccentValue} />
    }
  ]

  const handleResetAppearance = () => {
    void onSave({
      theme: 'light',
      themePreset: 'default',
      accentColor: 'blue',
      customAccentColor: DEFAULT_CUSTOM_ACCENT,
      customBackground: null,
      customForeground: null,
      fontFamily: 'system',
      fontSize: 'standard',
      reduceMotion: false
    })
  }

  const renderAppearance = () => (
    <>
      <SectionHeader title="外观" description="选择应用中显示的颜色和字体" />

      <SettingGroup
        label="视觉风格"
        action={
          <button
            type="button"
            onClick={handleResetAppearance}
            disabled={!hasCustomAppearance}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            <RotateCcw size={12} />
            恢复默认
          </button>
        }
      >
        <SettingRow
          title="颜色模式"
          description={`使用浅色或深色模式，或跟随系统设置。当前：${currentThemeChoice.label}`}
        >
          <div className="flex items-center gap-2">
            {THEME_CHOICES.map((choice) => {
              const selected = settings.theme === choice.value
              return (
                <button
                  key={choice.value}
                  type="button"
                  aria-label={choice.label}
                  aria-pressed={selected}
                  title={`${choice.label} · ${choice.description}`}
                  onClick={() => void onSave({ theme: choice.value })}
                  className={`relative h-[46px] w-[70px] overflow-hidden rounded-xl border p-1 transition-all ${
                    selected
                      ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/20'
                      : 'border-[var(--border-hairline)] hover:border-[var(--border-control)]'
                  }`}
                >
                  <div className="block h-full w-full overflow-hidden rounded-[8px] border border-[var(--border-hairline)]">
                    <ColorModePreview mode={choice.value} />
                  </div>
                </button>
              )
            })}
          </div>
        </SettingRow>

        <SettingRow title="主题" description="先选择一个预设，再调整颜色和字体。">
          <Select
            ariaLabel="主题预设"
            value={settings.themePreset}
            options={themePresetOptions}
            onChange={(next) => void onSave({ themePreset: next as ThemePreset })}
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={180}
            className="min-w-[144px]"
          />
        </SettingRow>

        <SettingRow title="强调色" description="设置高亮显示和选中控件的颜色。">
          <Select
            ariaLabel="强调色"
            value={settings.accentColor}
            options={accentOptions}
            onChange={(next) => {
              if (next === 'custom') {
                void onSave({
                  accentColor: 'custom',
                  customAccentColor: customAccentValue
                })
              } else {
                void onSave({ accentColor: next as AccentColor })
              }
            }}
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={180}
            className="min-w-[132px]"
          />
          {settings.accentColor === 'custom' && (
            <ColorPill
              value={settings.customAccentColor}
              displayColor={customAccentValue}
              inputColor={customAccentValue}
              ariaLabel="自定义强调色"
              onChange={(value) => void onSave({ customAccentColor: value })}
            />
          )}
        </SettingRow>

        <SettingRow
          title="背景"
          description="设置应用内容区域的背景颜色；未设置时跟随主题预设。"
        >
          {settings.customBackground && (
            <button
              type="button"
              onClick={() => void onSave({ customBackground: null })}
              aria-label="恢复主题背景"
              title="恢复主题背景"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw size={13} />
            </button>
          )}
          <ColorPill
            value={settings.customBackground}
            displayColor="var(--bg-canvas)"
            inputColor={effectiveTheme === 'dark' ? '#1c1c1f' : '#ffffff'}
            ariaLabel="背景颜色"
            onChange={(value) => void onSave({ customBackground: value })}
          />
        </SettingRow>

        <SettingRow
          title="前景"
          description="选择主要文本颜色；未设置时根据背景自动匹配。"
        >
          {settings.customForeground && (
            <button
              type="button"
              onClick={() => void onSave({ customForeground: null })}
              aria-label="恢复自动前景"
              title="恢复自动前景"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw size={13} />
            </button>
          )}
          <ColorPill
            value={settings.customForeground}
            displayColor="var(--ink-primary)"
            inputColor={effectiveTheme === 'dark' ? '#f4f4f5' : '#1a1a1a'}
            ariaLabel="前景颜色"
            onChange={(value) => void onSave({ customForeground: value })}
          />
        </SettingRow>

        <SettingRow title="字体" description="设置菜单和控件的字体。">
          <Select
            ariaLabel="界面字体"
            value={settings.fontFamily}
            options={fontFamilyOptions}
            onChange={(next) => void onSave({ fontFamily: next as FontFamily })}
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={180}
            className="min-w-[124px]"
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup label="界面与动效" className="mt-8">
        <SettingRow
          title="界面字号"
          description="原来的紧凑规格已设为标准，可按需放大或缩小。"
        >
          <div className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
            {FONT_SIZE_CHOICES.map((choice) => {
              const selected = settings.fontSize === choice.value
              return (
                <button
                  key={choice.value}
                  type="button"
                  aria-pressed={selected}
                  title={choice.description}
                  onClick={() => void onSave({ fontSize: choice.value })}
                  className={`h-6 min-w-[48px] rounded-full px-3 text-[12px] font-medium transition-colors ${
                    selected
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {choice.label}
                </button>
              )
            })}
          </div>
        </SettingRow>

        <SettingRow
          title="减少动态效果"
          description="尽量关闭界面过渡与动画，让交互反馈更克制。"
        >
          <ToggleSwitch
            checked={settings.reduceMotion}
            onChange={(next) => void onSave({ reduceMotion: next })}
            label="减少动态效果"
          />
        </SettingRow>
      </SettingGroup>
    </>
  )

  const renderEditor = () => (
    <>
      <SectionHeader title="编辑器" description="自定义消息输入与辅助显示方式。" />
      <SettingGroup label="发送消息">
        <SettingRow
          title="发送方式"
          description="选择发送快捷键；另一组组合键用于换行。"
        >
          <div className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
            {SEND_SHORTCUT_CHOICES.map((choice) => {
              const selected = settings.sendShortcut === choice.value
              return (
                <button
                  key={choice.value}
                  type="button"
                  aria-pressed={selected}
                  title={choice.description}
                  onClick={() => void onSave({ sendShortcut: choice.value })}
                  className={`h-6 rounded-full px-3 text-[12px] font-medium transition-colors ${
                    selected
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {choice.label}
                </button>
              )
            })}
          </div>
        </SettingRow>
      </SettingGroup>

      <SettingGroup label="输入辅助" className="mt-8">
        <SettingRow
          title="拼写检查"
          description="在输入框中为拼写错误的单词添加下划线。"
        >
          <ToggleSwitch
            checked={settings.spellCheck}
            onChange={(next) => void onSave({ spellCheck: next })}
            label="拼写检查"
          />
        </SettingRow>
        <SettingRow
          title="显示上下文使用情况"
          description="在输入框右下方显示当前会话的上下文占用比例。"
        >
          <ToggleSwitch
            checked={settings.showContextUsage}
            onChange={(next) => void onSave({ showContextUsage: next })}
            label="显示上下文使用情况"
          />
        </SettingRow>
      </SettingGroup>
    </>
  )

  const renderGeneral = () => (
    <>
      <SectionHeader title="常规" description="管理本地会话的自动化行为。" />
      <SettingGroup label="会话">
        <SettingRow
          title="自动归档"
          description="超过所选时间未活动且未置顶的对话会自动移入「已归档」，可随时恢复；开启后立即生效。"
        >
          <Select
            id="settings-auto-archive"
            ariaLabel="自动归档不活跃对话"
            value={String(settings.autoArchiveInactiveDays)}
            options={AUTO_ARCHIVE_OPTIONS}
            onChange={(value) =>
              void onSave({ autoArchiveInactiveDays: Number(value) as AutoArchiveDays })
            }
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={180}
            className="min-w-[156px]"
          />
        </SettingRow>
      </SettingGroup>
    </>
  )

  const renderApproval = () => (
    <>
      <SectionHeader
        title="审批策略"
        description="选择新会话默认的确认方式，也可在输入框左下角随时切换。"
      />
      <SettingGroup label="默认策略">
        {APPROVAL_POLICY_OPTIONS.map((option) => {
          const selected = settings.defaultApprovalPolicy === option.value
          const PolicyIcon = APPROVAL_POLICY_ICONS[option.value as ApprovalPolicy]
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={selected}
              onClick={() =>
                void onSave({ defaultApprovalPolicy: option.value as ApprovalPolicy })
              }
              className="flex w-full items-center justify-between gap-6 border-b border-[var(--border-hairline)] py-4 text-left transition-colors hover:bg-[var(--bg-hover)]/40"
            >
              <div className="flex min-w-0 items-start gap-3">
                <span
                  className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${APPROVAL_POLICY_ICON_STYLES[option.value as ApprovalPolicy]}`}
                >
                  <PolicyIcon size={16} strokeWidth={1.9} />
                </span>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                    {option.label}
                  </div>
                  <div className="mt-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                    {option.hint}
                  </div>
                </div>
              </div>
              <span
                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-control)] text-transparent'
                }`}
              >
                <CheckIcon size={11} />
              </span>
            </button>
          )
        })}
      </SettingGroup>
      {settings.defaultApprovalPolicy === 'full-auto' && (
        <div
          role="note"
          className="mt-4 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12px] leading-relaxed"
          style={{
            borderColor: 'var(--status-warn-dot)',
            backgroundColor: 'var(--status-warn-bg)',
            color: 'var(--status-warn-ink)'
          }}
        >
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          <span>
            宽松模式会跳过全部确认步骤，执行前不会再请求审批。请仅在可信任的环境中使用，并确保操作范围受控。
          </span>
        </div>
      )}
    </>
  )

  const renderModels = () => {
    const busyLabel =
      scanState === 'saving'
        ? '正在保存...'
        : scanState === 'scanning'
          ? '正在扫描可用模型与上下文...'
          : null
    const modelDisabled = scanState !== 'idle'
    const connectionReady = actualApiKeyConfigured || apiKeyPending
    const tokenStatusLabel = apiKeyPending
      ? '待保存'
      : actualApiKeyConfigured
        ? '已配置'
        : '未配置'
    const tokenStatusClassName = apiKeyPending
      ? 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]'
      : actualApiKeyConfigured
        ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
        : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
    const baseUrlDescription = errors.apiBaseURL ? (
      <span
        id="settings-baseurl-error"
        role="alert"
        className="flex items-center gap-1.5 text-[var(--status-err-ink)]"
      >
        <AlertCircle size={12} className="shrink-0" />
        {errors.apiBaseURL.message}
      </span>
    ) : (
      <span id="settings-baseurl-hint">OpenAI 兼容接口地址，通常以 /v1 结尾。</span>
    )
    const tokenDescription = (
      <span id="settings-apikey-hint" className="flex flex-wrap items-center gap-1.5">
        <span>仅保存在本机；失焦后自动保存并扫描。</span>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tokenStatusClassName}`}
        >
          {tokenStatusLabel}
        </span>
      </span>
    )
    const modelDescription = errors.modelId ? (
      <span role="alert" className="flex items-center gap-1.5 text-[var(--status-err-ink)]">
        <AlertCircle size={12} className="shrink-0" />
        {errors.modelId.message}
      </span>
    ) : (
      '切换后自动保存，上下文与思维强度会同步更新。'
    )
    const contextDescription = errors.contextWindow ? (
      <span role="alert" className="flex items-center gap-1.5 text-[var(--status-err-ink)]">
        <AlertCircle size={12} className="shrink-0" />
        {errors.contextWindow.message}
      </span>
    ) : (
      <span className="flex flex-wrap items-center gap-1.5">
        <span
          className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-medium ${CONTEXT_WINDOW_SOURCE_STYLES[activeContextSource]}`}
        >
          来源：{CONTEXT_WINDOW_SOURCE_LABELS[activeContextSource]}
        </span>
        <span>
          {activeContextSource === 'unknown'
            ? '未检测到建议值，可手动选择'
            : '优先采用接口返回，缺失时由 models.dev 补全'}
        </span>
      </span>
    )

    return (
      <>
        <SectionHeader
          title="模型与接口"
          description="配置默认模型与 OpenAI 兼容接口；接口地址和 Token 失焦后会自动保存并扫描可用模型。"
        />

        <SettingGroup label="接口连接">
          <SettingRow
            htmlFor="settings-baseurl"
            title="接口地址"
            description={baseUrlDescription}
          >
            <div className={`relative w-full sm:w-[300px] ${urlShaking ? 'field-shake' : ''}`}>
              <Globe2
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
              />
              <input
                id="settings-baseurl"
                type="url"
                inputMode="url"
                spellCheck={false}
                autoCapitalize="off"
                aria-invalid={Boolean(errors.apiBaseURL) || undefined}
                aria-describedby={
                  errors.apiBaseURL ? 'settings-baseurl-error' : 'settings-baseurl-hint'
                }
                placeholder="https://api.example.com/v1"
                {...register('apiBaseURL', {
                  onChange: handleConnectionInputChange,
                  onBlur: () => {
                    void handleConnectionBlur()
                  }
                })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                }}
                className={`placeholder-ui h-8 w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-3 font-mono text-[12.5px] text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none ${
                  errors.apiBaseURL ? 'field-invalid' : ''
                }`}
              />
            </div>
          </SettingRow>

          <SettingRow
            htmlFor="settings-apikey"
            title="Token"
            description={tokenDescription}
          >
            <div className="relative w-full sm:w-[300px]">
              <KeyRound
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
              />
              <input
                id="settings-apikey"
                type={showApiKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="settings-apikey-hint"
                placeholder={actualApiKeyConfigured ? '已配置，留空保持不变' : 'sk-...'}
                {...register('apiKey', {
                  onChange: handleConnectionInputChange,
                  onBlur: () => {
                    void handleConnectionBlur()
                  }
                })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                }}
                className="placeholder-ui h-8 w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-9 font-mono text-[12.5px] text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setShowApiKey((visible) => !visible)}
                aria-label={showApiKey ? '隐藏 Token' : '显示 Token'}
                title={showApiKey ? '隐藏 Token' : '显示 Token'}
                className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
          </SettingRow>
        </SettingGroup>

        {(saveError || scanError || scanCatalogError) && (
          <div className="mt-3 flex flex-col gap-2">
            {saveError && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[var(--field-err-border)] bg-[var(--status-err-bg)] px-3 py-2.5 text-[12px] text-[var(--status-err-ink)]"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{saveError}</span>
              </p>
            )}
            {scanError && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[var(--field-err-border)] bg-[var(--status-err-bg)] px-3 py-2.5 text-[12px] text-[var(--status-err-ink)]"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{scanError}</span>
              </p>
            )}
            {scanCatalogError && (
              <p
                role="status"
                className="flex items-start gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--status-warn-bg)] px-3 py-2.5 text-[12px] text-[var(--status-warn-ink)]"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">
                  models.dev 兜底未完成：{scanCatalogError}，部分模型的上下文窗口仍为未检测。
                </span>
              </p>
            )}
          </div>
        )}

        <SettingGroup label="模型配置" className="mt-8">
          <SettingRow title="模型" description={modelDescription}>
            <Controller
              control={control}
              name="modelId"
              render={({ field }) => (
                <Select
                  id="settings-model"
                  ariaLabel="模型"
                  value={field.value}
                  options={modelOptions}
                  onChange={handleModelChange}
                  disabled={modelDisabled}
                  size="sm"
                  variant="elevated"
                  pill
                  minMenuWidth={320}
                  invalid={Boolean(errors.modelId)}
                  className="w-[280px] max-w-full"
                />
              )}
            />
          </SettingRow>

          <SettingRow
            title="思维强度"
            description="控制模型推理投入程度；可选项由当前模型决定。"
          >
            <Controller
              control={control}
              name="reasoningEffort"
              render={({ field }) => (
                <Select
                  id="settings-reasoning-effort"
                  ariaLabel="思维强度"
                  value={field.value}
                  options={reasoningEffortOptions}
                  onChange={handleReasoningEffortChange}
                  disabled={modelDisabled}
                  size="sm"
                  variant="elevated"
                  pill
                  minMenuWidth={180}
                  className="min-w-[140px]"
                />
              )}
            />
          </SettingRow>

          <SettingRow title="上下文窗口" description={contextDescription}>
            <Controller
              control={control}
              name="contextWindow"
              render={({ field }) => (
                <Select
                  id="settings-context-window"
                  ariaLabel="上下文窗口"
                  value={String(field.value)}
                  options={contextWindowOptions}
                  onChange={handleContextWindowChange}
                  disabled={modelDisabled}
                  size="sm"
                  variant="elevated"
                  pill
                  minMenuWidth={260}
                  invalid={Boolean(errors.contextWindow)}
                  className="min-w-[210px]"
                />
              )}
            />
          </SettingRow>
        </SettingGroup>

        <div
          aria-live="polite"
          className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]"
        >
          {busyLabel ? (
            <>
              <Loader2 size={13} className="shrink-0 animate-spin text-[var(--accent-link)]" />
              <span>{busyLabel}</span>
            </>
          ) : scanNotice ? (
            <>
              <CheckCircle2 size={13} className="shrink-0 text-[var(--status-ok-dot)]" />
              <span className="min-w-0 break-words text-[var(--status-ok-ink)]">{scanNotice}</span>
            </>
          ) : savedFlash ? (
            <>
              <CheckCircle2 size={13} className="shrink-0 text-[var(--status-ok-dot)]" />
              <span className="text-[var(--status-ok-ink)]">已自动保存</span>
            </>
          ) : connectionReady ? (
            <>
              <CheckCircle2 size={13} className="shrink-0 text-[var(--ink-secondary)]" />
              <span>更改会自动保存，模型与上下文会随扫描结果更新</span>
            </>
          ) : (
            <>
              <AlertCircle size={13} className="shrink-0" />
              <span>填写接口地址与 Token 后，失焦会自动保存并扫描可用模型</span>
            </>
          )}
        </div>
      </>
    )
  }

  const renderAbout = () => (
    <>
      <SectionHeader title="关于" />
      <SettingGroup label="应用信息">
        <SettingRow title="版本">
          <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[12px] text-[var(--ink-secondary)]">
            2.0.0
          </span>
        </SettingRow>
        <SettingRow title="更新地址">
          <a
            href="https://github.com/EstamelGG/GGTerm2.0"
            target="_blank"
            rel="noreferrer"
            title="https://github.com/EstamelGG/GGTerm2.0"
            className="inline-flex min-w-0 max-w-[320px] items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-link)] transition-colors hover:border-[var(--border-control)] hover:bg-[var(--bg-hover)]"
          >
            <span className="truncate">https://github.com/EstamelGG/GGTerm2.0</span>
            <ExternalLink size={12} className="shrink-0" />
          </a>
        </SettingRow>
      </SettingGroup>
    </>
  )

  return (
    <div className="flex h-full min-h-0 w-full bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <aside className="flex h-full w-52 shrink-0 flex-col border-r border-[var(--border-panel)] bg-[var(--bg-sidebar)] sm:w-60">
        <div className="flex h-12 shrink-0 items-center px-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <ChevronLeftIcon size={14} />
            <span>返回应用</span>
          </button>
        </div>

        <div className="px-3 pb-2">
          <div className="relative">
            <SearchIcon
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-secondary)]"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索设置"
              aria-label="搜索设置"
              className="h-9 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-2.5 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <nav aria-label="设置分类" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {filteredGroups.length === 0 ? (
            <p className="px-2.5 py-4 text-[13px] text-[var(--ink-secondary)]">未找到相关设置</p>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.label} className="pt-3 first:pt-1">
                <div className="px-2.5 pb-1 text-[12px] font-medium text-[var(--ink-secondary)]">
                  {group.label}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => {
                    const ItemIcon = item.icon
                    const selected = activeSection === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveSection(item.id)}
                        aria-current={selected ? 'page' : undefined}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] transition-colors ${
                          selected
                            ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <ItemIcon size={14} className="shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </nav>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[780px] px-5 py-8 sm:px-8 sm:py-9">
          {activeSection === 'appearance' && renderAppearance()}
          {activeSection === 'editor' && renderEditor()}
          {activeSection === 'approval' && renderApproval()}
          {activeSection === 'models' && renderModels()}
          {activeSection === 'general' && renderGeneral()}
          {activeSection === 'about' && renderAbout()}
        </div>
      </main>
    </div>
  )
}
