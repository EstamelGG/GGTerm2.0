import { translate } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  AccentColor,
  AppLanguage,
  AppSettings,
  ApprovalPolicy,
  AutoArchiveDays,
  DiscoverModelsInput,
  FontFamily,
  FontSizeScale,
  ModelDiscoveryResult,
  ModelPreset,
  McpGatewayStatus,
  McpServerConfig,
  McpServerConnectionTestResult,
  ReasoningEffort,
  SendShortcut,
  SkillCreateInput,
  SkillEditResult,
  SkillMutationResult,
  SkillScanResult,
  SkillUpdateInput,
  ThemeMode,
  ThemePreset
} from '@shared/types'
import type {
  BrowserClearCacheResult,
  BrowserCredential,
  BrowserCredentialDeleteResult,
  BrowserCredentialMutationResult,
  GetStoredApiKeyResult,
  SaveBrowserCredentialInput
} from '@shared/ipc'
import { getApiKeyValidationError } from '@shared/api-key'
import { APPROVAL_POLICY_OPTIONS } from '@shared/approval-policy'
import {
  DEFAULT_COMMAND_BLACKLIST,
  MAX_COMMAND_BLACKLIST_ENTRIES,
  MAX_COMMAND_BLACKLIST_ENTRY_LENGTH,
  normalizeCommandBlacklist
} from '@shared/command-blacklist'
import { resolveModelContextWindow } from '@shared/context-window'
import { mergeModelPresets } from '@shared/model-discovery'
import {
  getReasoningEffortLabel,
  resolveReasoningEffortForModel
} from '@shared/reasoning-effort'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  AlertCircle,
  Bot,
  Eye,
  EyeOff,
  ExternalLink,
  Globe2,
  KeyRound,
  Loader2,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  ShieldOff
} from 'lucide-react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import {
  CheckIcon,
  ChevronLeftIcon,
  CloseIcon,
  ComposeIcon,
  GlobeIcon,
  InfoIcon,
  KeyIcon,
  ModelChipIcon,
  PluginGridIcon,
  PolicyOctagonIcon,
  SearchIcon,
  SettingsGearIcon,
  SunIcon
} from './Icons'
import { Select, type SelectOption } from './Select'
import { ExtensionsSettings } from './ExtensionsSettings'
import { UpdateControl } from './UpdateControl'
import {
  BrowserGeneralSettings,
  BrowserPasswordManagerSettings
} from './BrowserSettings'
import { StatusIcon } from './StatusIcon'
import { normalizeHexColor } from '../utils/color'
import { appVersion, buildTime } from '../utils/app-metadata'
import { useI18n } from '../i18n'

export interface SettingsJumpTarget {
  section: SettingsSection
  name: string
}

interface SettingsSidebarProps {
  integratedTitleBar: boolean
  activeSection: SettingsSection
  onSelectSection: (section: SettingsSection) => void
  onJumpToSetting: (section: SettingsSection, name: string) => void
  onClose: () => void
}

interface SettingsContentProps {
  integratedTitleBar: boolean
  settings: AppSettings
  activeSection: SettingsSection
  pendingJump: SettingsJumpTarget | null
  onPendingJumpHandled: () => void
  models: ModelPreset[]
  onSave: (patch: Partial<AppSettings> & { apiKey?: string }) => Promise<void>
  onGetStoredApiKey: () => Promise<GetStoredApiKeyResult>
  onDiscoverModels: (input: DiscoverModelsInput) => Promise<ModelDiscoveryResult>
  onScanSkills: () => Promise<SkillScanResult>
  onCreateSkill: (input: SkillCreateInput) => Promise<SkillMutationResult>
  onUpdateSkill: (input: SkillUpdateInput) => Promise<SkillMutationResult>
  onReadSkill: (path: string) => Promise<SkillEditResult>
  onTestMcpServer: (config: McpServerConfig) => Promise<McpServerConnectionTestResult>
  onGetMcpGatewayStatus: () => Promise<McpGatewayStatus>
  onPickDirectory: () => Promise<string | null>
  browserHistoryCount: number
  onClearBrowserHistory: () => void
  onClearBrowserCache: () => Promise<BrowserClearCacheResult>
  onListBrowserCredentials: () => Promise<BrowserCredential[]>
  onSaveBrowserCredential: (
    input: SaveBrowserCredentialInput
  ) => Promise<BrowserCredentialMutationResult>
  onDeleteBrowserCredential: (id: string) => Promise<BrowserCredentialDeleteResult>
}

export type SettingsSection =
  | 'appearance'
  | 'editor'
  | 'approval'
  | 'models'
  | 'extensions'
  | 'browser-general'
  | 'browser-passwords'
  | 'general'
  | 'about'

interface NavItem {
  id: SettingsSection
  label: string
  icon: typeof SunIcon
  keywords: string
  settingNames: string[]
}

function createNavGroups(): Array<{ label: string; items: NavItem[] }> {
  return [
  {
    label: translate("应用"),
    items: [
      {
        id: 'appearance',
        label: translate("外观"),
        icon: SunIcon,
        keywords:
          translate("主题 外观 浅色 深色 自动 跟随系统 强调色 颜色 字号 字体 动画 视觉风格 RGB 主题色 光效 界面与动效 theme appearance accent font"),
        settingNames: [
          '颜色模式',
          '主题',
          '强调色',
          '背景',
          '前景',
          '字体',
          '界面字号',
          'RGB 动效',
          '减少动态效果'
        ]
      },
      {
        id: 'editor',
        label: translate("编辑器"),
        icon: ComposeIcon,
        keywords:
          translate("编辑器 发送 enter 快捷键 换行 拼写 上下文 发送消息 输入辅助 editor shortcut spell context"),
        settingNames: ['发送方式', '拼写检查', '显示上下文使用情况']
      },
      {
        id: 'approval',
        label: translate("审批策略"),
        icon: PolicyOctagonIcon,
        keywords: translate("审批 策略 严格 自动 宽松 确认 权限 approval policy"),
        settingNames: ['默认策略', '严格模式', '自动模式', '宽松模式']
      },
      {
        id: 'models',
        label: translate("模型与接口"),
        icon: ModelChipIcon,
        keywords:
          translate("模型 接口 token api key 密钥 地址 思维强度 推理 上下文 接口连接 模型配置 deepseek openai model api reasoning"),
        settingNames: ['接口地址', 'API Key', '默认模型', '默认思维强度', '上下文窗口']
      },
      {
        id: 'extensions',
        label: translate("MCP和Skills"),
        icon: PluginGridIcon,
        keywords:
          translate("插件 技能 mcp model context protocol skills 目录 外部 工具 扩展 server 引用"),
        settingNames: ['对外 MCP 服务', '外部 MCP 服务', '技能']
      }
    ]
  },
  {
    label: translate("浏览器"),
    items: [
      {
        id: 'browser-general',
        label: translate("常规"),
        icon: GlobeIcon,
        keywords: translate("浏览器 常规 清除 访问记录 浏览历史 缓存 数据 browser history cache clear"),
        settingNames: ['清除访问记录', '清除缓存']
      },
      {
        id: 'browser-passwords',
        label: translate("密码管理器"),
        icon: KeyIcon,
        keywords:
          translate("浏览器 密码 管理器 密码管理器 保存 网站 账号 明文 显示 自动填充 权限 password manager credentials"),
        settingNames: ['已保存密码', '添加网站']
      }
    ]
  },
  {
    label: translate("系统"),
    items: [
      {
        id: 'general',
        label: translate("常规"),
        icon: SettingsGearIcon,
        keywords: translate("常规 通用 语言 界面语言 归档 自动归档 不活跃 会话 language archive general"),
        settingNames: ['界面语言', '自动归档']
      },
      {
        id: 'about',
        label: translate("关于"),
        icon: InfoIcon,
        keywords: translate("关于 版本 信息 应用 应用信息 更新 检查更新 about version update"),
        settingNames: ['版本', '更新地址', '应用更新', '检查更新']
      }
    ]
  }
  ]
}

function createThemeChoices(): Array<{
  value: ThemeMode
  label: string
  description: string
}> {
  return [
    { value: 'light', label: translate("浅色"), description: translate("明亮清爽的界面") },
    { value: 'dark', label: translate("深色"), description: translate("适合低光环境") },
    { value: 'system', label: translate("自动"), description: translate("跟随系统外观") }
  ]
}

function createThemePresets(): Array<{
  value: ThemePreset
  label: string
}> {
  return [
    { value: 'default', label: translate("默认") },
    { value: 'graphite', label: translate("石墨") },
    { value: 'warm', label: translate("暖纸") },
    { value: 'ocean', label: translate("海盐") }
  ]
}

function createAccentChoices(): Array<{
  value: Exclude<AccentColor, 'custom'>
  label: string
  swatch: string
}> {
  return [
    { value: 'blue', label: translate("经典蓝"), swatch: '#2563eb' },
    { value: 'violet', label: translate("暮光紫"), swatch: '#7c3aed' },
    { value: 'emerald', label: translate("森林绿"), swatch: '#047857' },
    { value: 'amber', label: translate("琥珀橙"), swatch: '#c2410c' },
    { value: 'rose', label: translate("玫瑰红"), swatch: '#be123c' }
  ]
}

const DEFAULT_CUSTOM_ACCENT = '#2563eb'

function createFontSizeChoices(): Array<{
  value: FontSizeScale
  label: string
  description: string
}> {
  return [
    { value: 'small', label: translate("小"), description: translate("更紧凑，显示更多内容") },
    { value: 'standard', label: translate("标准"), description: translate("默认大小，原来的紧凑规格") },
    { value: 'large', label: translate("大"), description: translate("更容易阅读") }
  ]
}

function createFontFamilyChoices(): Array<{
  value: FontFamily
  label: string
}> {
  return [
    { value: 'system', label: translate("系统") },
    { value: 'humanist', label: translate("无衬线") },
    { value: 'serif', label: translate("衬线") },
    { value: 'mono', label: translate("等宽") }
  ]
}

function createSendShortcutChoices(): Array<{
  value: SendShortcut
  label: string
  description: string
}> {
  return [
    { value: 'enter', label: translate("Enter 发送"), description: translate("Shift + Enter 换行") },
    { value: 'mod-enter', label: translate("Ctrl / ⌘ + Enter 发送"), description: translate("Enter 换行") }
  ]
}

function createAutoArchiveOptions(): SelectOption[] {
  return [
    { value: '0', label: translate("关闭") },
    { value: '30', label: translate("30 天未活动") },
    { value: '60', label: translate("60 天未活动") },
    { value: '90', label: translate("90 天未活动") }
  ]
}

const LANGUAGE_OPTIONS: SelectOption[] = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' }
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

function createModelConfigSchema() {
  return z.object({
    modelId: z.string().min(1, translate("请选择默认模型")),
    reasoningEffort: z.string().trim().min(1, translate("请选择思维强度")),
    apiBaseURL: z
      .string()
      .trim()
      .min(1, translate("请输入接口地址"))
      .refine((value) => {
        try {
          const url = new URL(value)
          return url.protocol === 'http:' || url.protocol === 'https:'
        } catch {
          return false
        }
      }, translate("请输入有效的 HTTP(S) 接口地址，例如 https://api.example.com/v1")),
    apiKey: z
      .string()
      .trim()
      .superRefine((value, context) => {
        const message = getApiKeyValidationError(value)
        if (message) context.addIssue({ code: 'custom', message })
      })
  })
}

type ModelConfigFormValues = z.infer<ReturnType<typeof createModelConfigSchema>>

function getModelReasoningEfforts(model?: ModelPreset): ReasoningEffort[] {
  return model?.reasoningEfforts?.length ? model.reasoningEfforts : []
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

export function SectionHeader({ title, description }: { title: string; description?: string }) {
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

export function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors disabled:cursor-wait disabled:opacity-50 ${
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

export function SettingGroup({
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

export function SettingRow({
  title,
  searchName,
  description,
  htmlFor,
  children
}: {
  title: ReactNode
  searchName?: string
  description?: ReactNode
  htmlFor?: string
  children: ReactNode
}) {
  const resolvedSearchName = searchName ?? (typeof title === 'string' ? title : undefined)
  return (
    <div
      data-setting-name={resolvedSearchName}
      className="flex flex-col gap-3 border-b border-[var(--border-hairline)] py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
    >
      <div className="min-w-0 max-w-[360px]">
        {htmlFor ? (
          <label
            htmlFor={htmlFor}
            className="block text-[13.5px] font-medium text-[var(--ink-primary)]"
          >
            <span data-setting-title className="inline-block">
              {title}
            </span>
          </label>
        ) : (
          <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
            <span data-setting-title className="inline-block">
              {title}
            </span>
          </div>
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
      title={translate("选择{0}", { 0: ariaLabel })}
      className="relative inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-2 pr-3 text-[12.5px] text-[var(--ink-primary)] transition-colors hover:border-[var(--border-control)] focus-within:ring-2 focus-within:ring-[var(--accent)]/20"
    >
      <span
        className="h-4 w-4 shrink-0 rounded-full border border-black/10 shadow-sm"
        style={{ backgroundColor: value ?? displayColor }}
      />
      <span className="font-mono text-[11.5px] uppercase tracking-tight">
        {value ? value.toUpperCase() : translate("自动")}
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

export function SettingsSidebar({
  integratedTitleBar,
  activeSection,
  onSelectSection,
  onJumpToSetting,
  onClose
}: SettingsSidebarProps) {
  const [query, setQuery] = useState('')
  const { language, t } = useI18n()
  const navGroups = useMemo(() => createNavGroups(), [language])
  const normalizedQuery = query.trim().toLowerCase()
  const filteredGroups = useMemo(() => {
    const terms = normalizedQuery.split(/\s+/).filter(Boolean)
    if (terms.length === 0) {
      return navGroups.map((group) => ({
        ...group,
        items: group.items.map((item) => ({ ...item, matchedSettingNames: [] as string[] }))
      }))
    }
    return navGroups.map((group) => ({
      ...group,
      items: group.items
        .map((item) => {
          const translatedNames = item.settingNames.map((name) => t(name))
          const searchableText = [item.label, item.keywords, ...translatedNames]
            .join(' ')
            .toLowerCase()
          if (!terms.every((term) => searchableText.includes(term))) return null
          return {
            ...item,
            matchedSettingNames: item.settingNames.filter((_name, index) =>
              terms.every((term) =>
                (translatedNames[index] ?? '').toLowerCase().includes(term)
              )
            )
          }
        })
        .filter((item): item is NavItem & { matchedSettingNames: string[] } => item !== null)
    })).filter((group) => group.items.length > 0)
  }, [navGroups, normalizedQuery, t])

  return (
    <aside
      aria-label={translate("设置导航")}
      className={`flex h-full w-full flex-col bg-transparent select-none ${
        integratedTitleBar ? '' : 'border-r border-[var(--border-panel)]'
      }`}
    >
      <div className="flex h-12 shrink-0 items-center px-2">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
        >
          <ChevronLeftIcon size={14} />
          <span>{translate("返回应用")}</span>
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
            placeholder={translate("搜索设置")}
            aria-label={translate("搜索设置")}
            className="h-9 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-2.5 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      <nav
        aria-label={translate("设置分类")}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
      >
        {filteredGroups.length === 0 ? (
          <p className="px-2.5 py-4 text-[13px] text-[var(--ink-secondary)]">{translate("未找到相关设置")}</p>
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
                    <div key={item.id}>
                      <button
                        type="button"
                        onClick={() => onSelectSection(item.id)}
                        aria-current={selected ? 'page' : undefined}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] transition-colors ${
                          selected
                            ? 'bg-[var(--sidebar-selected-bg)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--sidebar-selected-ring)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)] hover:ring-1 hover:ring-inset hover:ring-[var(--sidebar-hover-ring)]'
                        }`}
                      >
                        <ItemIcon size={14} className="shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                      {item.matchedSettingNames.length > 0 && (
                        <div className="ml-[17px] mt-0.5 flex flex-col gap-0.5 border-l border-[var(--border-hairline)] pl-2.5">
                          {item.matchedSettingNames.map((settingName) => (
                            <button
                              key={settingName}
                              type="button"
                              title={t(settingName)}
                              onClick={() => onJumpToSetting(item.id, settingName)}
                              className="w-full rounded-lg px-2 py-1 text-left text-[12.5px] leading-5 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--ink-primary)]"
                            >
                              <span className="block truncate">{t(settingName)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))
        )}
      </nav>
    </aside>
  )
}

export function SettingsContent({
  integratedTitleBar,
  settings,
  activeSection,
  pendingJump,
  onPendingJumpHandled,
  models,
  onSave,
  onGetStoredApiKey,
  onDiscoverModels,
  onScanSkills,
  onCreateSkill,
  onUpdateSkill,
  onReadSkill,
  onTestMcpServer,
  onGetMcpGatewayStatus,
  onPickDirectory,
  browserHistoryCount,
  onClearBrowserHistory,
  onClearBrowserCache,
  onListBrowserCredentials,
  onSaveBrowserCredential,
  onDeleteBrowserCredential
}: SettingsContentProps) {
  const { language } = useI18n()
  const themeChoices = useMemo(() => createThemeChoices(), [language])
  const themePresets = useMemo(() => createThemePresets(), [language])
  const accentChoices = useMemo(() => createAccentChoices(), [language])
  const fontSizeChoices = useMemo(() => createFontSizeChoices(), [language])
  const fontFamilyChoices = useMemo(() => createFontFamilyChoices(), [language])
  const sendShortcutChoices = useMemo(() => createSendShortcutChoices(), [language])
  const autoArchiveOptions = useMemo(() => createAutoArchiveOptions(), [language])
  const modelConfigSchema = useMemo(() => createModelConfigSchema(), [language])
  const [showApiKey, setShowApiKey] = useState(false)
  const [apiKeyRevealLoading, setApiKeyRevealLoading] = useState(false)
  const [revealedSavedApiKey, setRevealedSavedApiKey] = useState(false)
  const [urlShaking, setUrlShaking] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [scannedModels, setScannedModels] = useState<ModelPreset[]>([])
  const [scanState, setScanState] = useState<'idle' | 'saving' | 'scanning'>('idle')
  const [scanError, setScanError] = useState<string | null>(null)
  const [apiKeyConfirmed, setApiKeyConfirmed] = useState(
    settings.apiKeyConfigured && settings.discoveredModels.length > 0
  )
  const [scanCatalogError, setScanCatalogError] = useState<string | null>(null)
  const [commandBlacklistInput, setCommandBlacklistInput] = useState('')
  const [commandBlacklistError, setCommandBlacklistError] = useState<string | null>(null)
  const shakeTimerRef = useRef<number | null>(null)
  const savedTimerRef = useRef<number | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const scanRunIdRef = useRef(0)
  const scannedOnceRef = useRef(settings.discoveredModels.length > 0)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const mainRef = useRef<HTMLElement | null>(null)
  const lastSectionRef = useRef(activeSection)

  const initialSavedModel = models.find((m) => m.id === settings.selectedModelId) ?? models[0]
  const savedReasoningEffort = resolveReasoningEffortForModel(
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
      reasoningEffort: savedReasoningEffort,
      apiBaseURL: settings.apiBaseURL,
      apiKey: ''
    }
  })

  const watchedModelId = useWatch({ control, name: 'modelId' })
  const watchedApiKey = useWatch({ control, name: 'apiKey' })

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current)
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current)
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (activeSection !== lastSectionRef.current) {
      lastSectionRef.current = activeSection
      if (!pendingJump || pendingJump.section !== activeSection) {
        mainRef.current?.scrollTo({ top: 0, behavior: 'auto' })
      }
    }
    if (!pendingJump || activeSection !== pendingJump.section) return

    const frame = window.requestAnimationFrame(() => {
      const target = mainRef.current
        ? Array.from(
            mainRef.current.querySelectorAll<HTMLElement>('[data-setting-name]')
          ).find((element) => element.dataset.settingName === pendingJump.name)
        : undefined

      target?.scrollIntoView({
        behavior: settings.reduceMotion ? 'auto' : 'smooth',
        block: 'center'
      })
      const flashTarget = target
        ? target.matches('[data-setting-title]')
          ? target
          : target.querySelector<HTMLElement>('[data-setting-title]')
        : undefined
      if (flashTarget) {
        if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
        document
          .querySelectorAll('.setting-flash')
          .forEach((element) => element.classList.remove('setting-flash'))
        void flashTarget.offsetWidth
        flashTarget.classList.add('setting-flash')
        flashTimerRef.current = window.setTimeout(() => {
          flashTarget.classList.remove('setting-flash')
          flashTimerRef.current = null
        }, 1400)
      }
      onPendingJumpHandled()
    })

    return () => window.cancelAnimationFrame(frame)
  }, [activeSection, onPendingJumpHandled, pendingJump, settings.reduceMotion])

  const modelCatalog = useMemo(
    () => mergeModelPresets(models, scannedModels),
    [models, scannedModels]
  )

  const modelOptions = useMemo<SelectOption[]>(
    () =>
      modelCatalog.map((m) => ({
        value: m.id,
        label: m.label,
        sublabel: [m.providerName, m.modelId].filter(Boolean).join(' · ')
      })),
    [modelCatalog]
  )

  const selectedModel = modelCatalog.find((m) => m.id === watchedModelId) ?? modelCatalog[0]
  const resolvedContext = useMemo(
    () => resolveModelContextWindow(selectedModel),
    [selectedModel]
  )
  const activeContextWindow = resolvedContext.contextWindow
  const activeReasoningEfforts = getModelReasoningEfforts(selectedModel)
  const actualApiKeyConfigured = settings.apiKeyConfigured
  const apiKeyPending =
    !revealedSavedApiKey && (watchedApiKey ?? '').trim().length > 0
  const modelBusy = scanState !== 'idle'
  const showApiKeyConfirmed =
    apiKeyConfirmed && actualApiKeyConfigured && !apiKeyPending && !modelBusy

  const reasoningEffortOptions = useMemo<SelectOption[]>(() => {
    const efforts = getModelReasoningEfforts(selectedModel)
    return [
      { value: 'default', label: getReasoningEffortLabel('default') },
      ...efforts.map((effort) => {
        const label = getReasoningEffortLabel(effort)
        return {
          value: effort,
          label,
          ...(label !== effort ? { sublabel: effort } : {})
        }
      })
    ]
  }, [selectedModel, language])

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
        setSaveError(error instanceof Error ? error.message : translate("保存失败，请稍后重试"))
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
    setScanCatalogError(null)
  }

  const scanModels = async (rawBaseURL: string, typedApiKey: string, runId: number) => {
    setScanError(null)
    setScanCatalogError(null)
    try {
      const result = await onDiscoverModels({
        apiBaseURL: rawBaseURL,
        ...(typedApiKey ? { apiKey: typedApiKey } : {})
      })
      if (runId !== scanRunIdRef.current) return
      if (!result.ok) {
        setApiKeyConfirmed(false)
        setScanError(result.error ?? translate("扫描失败，请检查接口地址与 API Key"))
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
      if (!currentScanned) {
        const firstScanned = result.models[0]
        if (firstScanned) {
          const matchingPreset = baseModels.find((m) => m.modelId === firstScanned.modelId)
          nextModelId = matchingPreset?.id ?? firstScanned.id
        }
      }
      const nextModel = nextCatalog.find((m) => m.id === nextModelId) ?? nextCatalog[0]
      const nextContext = resolveModelContextWindow(nextModel)
      const nextEffort = resolveReasoningEffortForModel(
        nextModel,
        currentValues.reasoningEffort
      )

      setValue('apiBaseURL', resolvedBaseURL, { shouldDirty: false, shouldValidate: true })
      setValue('modelId', nextModelId, { shouldDirty: false, shouldValidate: true })
      setValue('reasoningEffort', nextEffort, { shouldDirty: false, shouldValidate: true })

      const saved = await persistModelPatch({
        apiBaseURL: resolvedBaseURL,
        selectedModelId: nextModelId,
        contextWindow: nextContext.contextWindow,
        contextWindowSource: nextContext.contextWindowSource,
        reasoningEffort: nextEffort,
        discoveredModels: result.models
      })
      if (runId !== scanRunIdRef.current || !saved) return
      scannedOnceRef.current = true
      setApiKeyConfirmed(true)
      setScanCatalogError(result.catalogError ?? null)
    } catch (error) {
      if (runId === scanRunIdRef.current) {
        setApiKeyConfirmed(false)
        setScanError(error instanceof Error ? error.message : translate("扫描失败，请稍后重试"))
      }
    }
  }

  const handleRescanModels = async () => {
    if (scanState !== 'idle') return
    const valid = await trigger('apiBaseURL')
    if (!valid) {
      triggerUrlShake()
      return
    }
    if (!(await trigger('apiKey'))) return

    const values = getValues()
    const rawBaseURL = values.apiBaseURL.trim()
    const typedApiKey = revealedSavedApiKey ? '' : values.apiKey.trim()
    if (!typedApiKey && !settings.apiKeyConfigured) {
      setScanError(translate("请先填写 API Key 再扫描模型"))
      return
    }

    const runId = ++scanRunIdRef.current
    setSaveError(null)
    setScanError(null)
    setScanCatalogError(null)

    try {
      const endpointChanged =
        normalizeEndpoint(rawBaseURL) !== normalizeEndpoint(settings.apiBaseURL)
      if (endpointChanged || typedApiKey) {
        if (endpointChanged) setScannedModels([])
        setScanState('saving')
        const saved = await persistModelPatch({
          apiBaseURL: rawBaseURL,
          ...(typedApiKey ? { apiKey: typedApiKey } : {})
        })
        if (runId !== scanRunIdRef.current || !saved) return
        if (typedApiKey) {
          setRevealedSavedApiKey(false)
          setValue('apiKey', '', { shouldDirty: false })
        }
      }

      setScanState('scanning')
      await scanModels(rawBaseURL, typedApiKey, runId)
    } finally {
      if (runId === scanRunIdRef.current) setScanState('idle')
    }
  }

  const handleConnectionBlur = async () => {
    const valid = await trigger('apiBaseURL')
    if (!valid) {
      triggerUrlShake()
      return
    }
    if (!(await trigger('apiKey'))) return

    const values = getValues()
    const rawURL = values.apiBaseURL.trim()
    const typedApiKey = revealedSavedApiKey ? '' : values.apiKey.trim()
    const endpointChanged =
      normalizeEndpoint(rawURL) !== normalizeEndpoint(settings.apiBaseURL)
    const keyProvided = typedApiKey.length > 0
    const keyAvailable = keyProvided || settings.apiKeyConfigured
    const shouldSave = endpointChanged || keyProvided
    const shouldScan = keyAvailable && (shouldSave || !scannedOnceRef.current)

    if (revealedSavedApiKey && !endpointChanged) return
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
          setRevealedSavedApiKey(false)
          setValue('apiKey', '', { shouldDirty: false })
        }
      }

      if (!keyAvailable) {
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

  const handleToggleApiKeyVisibility = async () => {
    if (showApiKey) {
      setShowApiKey(false)
      return
    }

    const currentValue = (getValues('apiKey') ?? '').trim()
    if (currentValue || !actualApiKeyConfigured) {
      setShowApiKey(true)
      return
    }
    if (apiKeyRevealLoading) return

    setApiKeyRevealLoading(true)
    setScanError(null)
    try {
      const result = await onGetStoredApiKey()
      if ((getValues('apiKey') ?? '').trim()) {
        setShowApiKey(true)
        return
      }
      if (!result.ok || !result.apiKey?.trim()) {
        setScanError(result.error ?? translate("未读取到已保存的 API Key，请重新输入并保存"))
        return
      }
      setRevealedSavedApiKey(true)
      setValue('apiKey', result.apiKey, {
        shouldDirty: false,
        shouldTouch: false,
        shouldValidate: false
      })
      setShowApiKey(true)
    } catch (error) {
      setScanError(error instanceof Error ? error.message : translate("读取已保存的 API Key 失败"))
    } finally {
      setApiKeyRevealLoading(false)
    }
  }

  const handleModelChange = (nextId: string) => {
    if (modelBusy || nextId === getValues('modelId')) return
    const nextModel = modelCatalog.find((m) => m.id === nextId)
    const nextContext = resolveModelContextWindow(nextModel)
    const nextEffort = resolveReasoningEffortForModel(nextModel, getValues('reasoningEffort'))

    setValue('modelId', nextId, { shouldDirty: true, shouldValidate: true })
    setValue('reasoningEffort', nextEffort, { shouldDirty: true, shouldValidate: true })
    void persistModelPatch({
      selectedModelId: nextId,
      contextWindow: nextContext.contextWindow,
      contextWindowSource: nextContext.contextWindowSource,
      reasoningEffort: nextEffort
    })
  }

  const handleReasoningEffortChange = (nextValue: string) => {
    if (modelBusy) return
    const nextEffort = resolveReasoningEffortForModel(selectedModel, nextValue)
    setValue('reasoningEffort', nextEffort, { shouldDirty: true, shouldValidate: true })
    void persistModelPatch({ reasoningEffort: nextEffort })
  }

  const currentThemeChoice =
    themeChoices.find((choice) => choice.value === settings.theme) ?? themeChoices[0]!
  const customAccentValue =
    normalizeHexColor(settings.customAccentColor) ?? DEFAULT_CUSTOM_ACCENT
  const hasCustomAppearance =
    settings.theme !== 'system' ||
    settings.themePreset !== 'default' ||
    settings.accentColor !== 'blue' ||
    settings.fontFamily !== 'system' ||
    settings.fontSize !== 'standard' ||
    settings.reduceMotion ||
    !settings.rgbEffects

  const themePresetOptions: SelectOption[] = themePresets.map((preset) => ({
    value: preset.value,
    label: preset.label,
    triggerIcon: (
      <span className="text-[11px] font-semibold tracking-tight text-[var(--ink-secondary)]">
        Aa
      </span>
    )
  }))

  const fontFamilyOptions: SelectOption[] = fontFamilyChoices.map((choice) => ({
    value: choice.value,
    label: choice.label,
    triggerIcon: (
      <span className="text-[11px] font-semibold tracking-tight text-[var(--ink-secondary)]">
        Aa
      </span>
    )
  }))

  const accentOptions: SelectOption[] = [
    ...accentChoices.map((choice) => ({
      value: choice.value,
      label: choice.label,
      icon: <ColorDot color={choice.swatch} />,
      triggerIcon: <ColorDot color={choice.swatch} />
    })),
    {
      value: 'custom',
      label: translate("自定义颜色"),
      icon: <ColorDot color={customAccentValue} />,
      triggerIcon: <ColorDot color={customAccentValue} />
    }
  ]

  const handleResetAppearance = () => {
    void onSave({
      theme: 'system',
      themePreset: 'default',
      accentColor: 'blue',
      customAccentColor: DEFAULT_CUSTOM_ACCENT,
      fontFamily: 'system',
      fontSize: 'standard',
      reduceMotion: false,
      rgbEffects: true
    })
  }

  const renderAppearance = () => (
    <>
      <SectionHeader title={translate("外观")} description={translate("选择应用中显示的颜色和字体")} />

      <SettingGroup
        label={translate("视觉风格")}
        action={
          <button
            type="button"
            onClick={handleResetAppearance}
            disabled={!hasCustomAppearance}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            <RotateCcw size={12} />{translate("恢复默认")}</button>
        }
      >
        <SettingRow
          title={translate("颜色模式")}
          description={translate("使用浅色或深色模式，或跟随系统设置。当前：{0}", { 0: currentThemeChoice.label })}
        >
          <div className="flex items-center gap-2">
            {themeChoices.map((choice) => {
              const selected = settings.theme === choice.value
              return (
                <button
                  key={choice.value}
                  type="button"
                  aria-label={choice.label}
                  aria-pressed={selected}
                  title={`${choice.label} · ${choice.description}`}
                  onClick={() => void onSave({ theme: choice.value })}
                  className={`relative h-[46px] w-[70px] overflow-hidden rounded-xl border p-1 transition-[border-color,box-shadow] ${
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

        <SettingRow title={translate("主题")} description={translate("先选择一个预设，再调整颜色和字体。")}>
          <Select
            ariaLabel={translate("主题预设")}
            value={settings.themePreset}
            options={themePresetOptions}
            onChange={(next) => void onSave({ themePreset: next as ThemePreset })}
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={180}
            className="w-[144px]"
          />
        </SettingRow>

        <SettingRow title={translate("强调色")} description={translate("设置高亮显示和选中控件的颜色。")}>
          <Select
            ariaLabel={translate("强调色")}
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
            className="w-[144px]"
          />
          {settings.accentColor === 'custom' && (
            <ColorPill
              value={settings.customAccentColor}
              displayColor={customAccentValue}
              inputColor={customAccentValue}
              ariaLabel={translate("自定义强调色")}
              onChange={(value) => void onSave({ customAccentColor: value })}
            />
          )}
        </SettingRow>

        <SettingRow title={translate("字体")} description={translate("设置菜单和控件的字体。")}>
          <Select
            ariaLabel={translate("界面字体")}
            value={settings.fontFamily}
            options={fontFamilyOptions}
            onChange={(next) => void onSave({ fontFamily: next as FontFamily })}
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={180}
            className="w-[144px]"
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup label={translate("界面与动效")} className="mt-8">
        <SettingRow
          title={translate("界面字号")}
          description={translate("原来的紧凑规格已设为标准，可按需放大或缩小。")}
        >
          <div className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
            {fontSizeChoices.map((choice) => {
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
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {choice.label}
                </button>
              )
            })}
          </div>
        </SettingRow>

        <SettingRow
          title={translate("RGB 动效")}
          description={translate("输入框和网页 Agent 操作使用动态 RGB 光效；关闭后改用当前主题的强调色。")}
        >
          <ToggleSwitch
            checked={settings.rgbEffects}
            onChange={(next) => void onSave({ rgbEffects: next })}
            label={translate("RGB 动效")}
          />
        </SettingRow>

        <SettingRow
          title={translate("减少动态效果")}
          description={translate("尽量关闭界面过渡与动画，让交互反馈更克制。")}
        >
          <ToggleSwitch
            checked={settings.reduceMotion}
            onChange={(next) => void onSave({ reduceMotion: next })}
            label={translate("减少动态效果")}
          />
        </SettingRow>
      </SettingGroup>
    </>
  )

  const renderEditor = () => (
    <>
      <SectionHeader title={translate("编辑器")} description={translate("自定义消息输入与辅助显示方式。")} />
      <SettingGroup label={translate("发送消息")}>
        <SettingRow
          title={translate("发送方式")}
          description={translate("选择发送快捷键；另一组组合键用于换行。")}
        >
          <div className="inline-flex items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
            {sendShortcutChoices.map((choice) => {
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
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {choice.label}
                </button>
              )
            })}
          </div>
        </SettingRow>
      </SettingGroup>

      <SettingGroup label={translate("输入辅助")} className="mt-8">
        <SettingRow
          title={translate("拼写检查")}
          description={translate("在输入框中为拼写错误的单词添加下划线。")}
        >
          <ToggleSwitch
            checked={settings.spellCheck}
            onChange={(next) => void onSave({ spellCheck: next })}
            label={translate("拼写检查")}
          />
        </SettingRow>
        <SettingRow
          title={translate("显示上下文使用情况")}
          description={translate("在输入框右下方显示当前会话的上下文占用比例。")}
        >
          <ToggleSwitch
            checked={settings.showContextUsage}
            onChange={(next) => void onSave({ showContextUsage: next })}
            label={translate("显示上下文使用情况")}
          />
        </SettingRow>
      </SettingGroup>
    </>
  )

  const renderGeneral = () => (
    <>
      <SectionHeader title={translate("常规")} description={translate("管理界面语言和本地会话的自动化行为。")} />
      <SettingGroup label={translate("界面")}>
        <SettingRow title={translate("界面语言")} description={translate("切换应用界面和菜单的显示语言。")}>
          <Select
            id="settings-language"
            ariaLabel={translate("界面语言")}
            value={settings.language}
            options={LANGUAGE_OPTIONS}
            onChange={(value) =>
              void onSave({ language: value as AppLanguage })
            }
            size="sm"
            variant="elevated"
            pill
            minMenuWidth={156}
            className="min-w-[140px]"
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup label={translate("会话")}>
        <SettingRow
          title={translate("自动归档")}
          description={translate("超过所选时间未活动且未置顶的对话会自动移入「已归档」，可随时恢复；开启后立即生效。")}
        >
          <Select
            id="settings-auto-archive"
            ariaLabel={translate("自动归档不活跃对话")}
            value={String(settings.autoArchiveInactiveDays)}
            options={autoArchiveOptions}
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

  const configuredCommandBlacklist = normalizeCommandBlacklist(
    settings.commandBlacklist ?? DEFAULT_COMMAND_BLACKLIST
  )

  const addCommandBlacklist = () => {
    const value = commandBlacklistInput.trim().replace(/\s+/g, ' ')
    if (!value) return
    if (value.length > MAX_COMMAND_BLACKLIST_ENTRY_LENGTH) {
      setCommandBlacklistError(
        translate("单条命令不能超过 {0} 个字符", { 0: MAX_COMMAND_BLACKLIST_ENTRY_LENGTH })
      )
      return
    }
    if (configuredCommandBlacklist.length >= MAX_COMMAND_BLACKLIST_ENTRIES) {
      setCommandBlacklistError(
        translate("黑名单最多配置 {0} 条命令", { 0: MAX_COMMAND_BLACKLIST_ENTRIES })
      )
      return
    }
    const next = normalizeCommandBlacklist([...configuredCommandBlacklist, value])
    if (next.length === configuredCommandBlacklist.length) {
      setCommandBlacklistError(translate("该命令已在黑名单中"))
      return
    }
    setCommandBlacklistError(null)
    setCommandBlacklistInput('')
    void onSave({ commandBlacklist: next })
  }

  const removeCommandBlacklist = (entry: string) => {
    setCommandBlacklistError(null)
    void onSave({
      commandBlacklist: configuredCommandBlacklist.filter((item) => item !== entry)
    })
  }

  const renderApproval = () => (
    <>
      <SectionHeader
        title={translate("审批策略")}
        description={translate("选择新会话默认的确认方式，并配置始终强制审批的命令黑名单；也可在输入框左下角随时切换策略。")}
      />
      <section>
        <div
          data-setting-name="默认策略"
          className="mb-3 text-[13px] font-medium text-[var(--ink-secondary)]"
        >
          <span data-setting-title className="inline-block">{translate("默认策略")}</span>
        </div>
        <div className="space-y-2.5">
        {APPROVAL_POLICY_OPTIONS.map((option) => {
          const selected = settings.defaultApprovalPolicy === option.value
          const PolicyIcon = APPROVAL_POLICY_ICONS[option.value as ApprovalPolicy]
          return (
            <button
              key={option.value}
              type="button"
              data-setting-name={option.label}
              aria-pressed={selected}
              onClick={() =>
                void onSave({ defaultApprovalPolicy: option.value as ApprovalPolicy })
              }
              className={`flex w-full items-center justify-between gap-5 rounded-xl border px-4 py-3.5 text-left transition-[border-color,background-color] ${
                selected
                  ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:border-[var(--border-control)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <span
                  className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${APPROVAL_POLICY_ICON_STYLES[option.value as ApprovalPolicy]}`}
                >
                  <PolicyIcon size={16} strokeWidth={1.9} />
                </span>
                <div className="min-w-0">
                  <div
                    data-setting-title
                    className="inline-block text-[13.5px] font-medium text-[var(--ink-primary)]"
                  >
                    {translate(option.label)}
                  </div>
                  <div className="mt-1 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                    {translate(option.hint)}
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
        </div>
      </section>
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
          <span>{translate("宽松模式会跳过普通确认步骤，但命中命令黑名单的操作仍会强制请求审批。请仅在可信任的环境中使用，并确保操作范围受控。")}</span>
        </div>
      )}
      <section className="mt-8" data-setting-name="命令黑名单">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div
            data-setting-title
            className="inline-block text-[13px] font-medium text-[var(--ink-secondary)]"
          >{translate("命令黑名单")}</div>
          <button
            type="button"
            onClick={() => {
              setCommandBlacklistError(null)
              void onSave({ commandBlacklist: [...DEFAULT_COMMAND_BLACKLIST] })
            }}
            className="rounded-lg px-2 py-1 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >{translate("恢复默认")}</button>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
          <p className="text-[12px] leading-relaxed text-[var(--ink-secondary)]">{translate("命中命令关键词时，无论当前审批策略为何（包括宽松模式），Agent 都必须先获得人工审批。")}</p>

          <div
            className="mt-3 flex flex-wrap gap-1.5"
            aria-label={translate("已配置的命令黑名单")}
          >
            {configuredCommandBlacklist.length === 0 ? (
              <span className="text-[12px] text-[var(--ink-secondary)]">{translate("当前未配置黑名单命令")}</span>
            ) : (
              configuredCommandBlacklist.map((entry) => (
                <span
                  key={entry.toLowerCase()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] py-1 pl-2 pr-1 font-mono text-[12px] text-[var(--ink-primary)]"
                >
                  <span>{entry}</span>
                  <button
                    type="button"
                    onClick={() => removeCommandBlacklist(entry)}
                    aria-label={translate("移除黑名单命令 {0}", { 0: entry })}
                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <CloseIcon size={9} />
                  </button>
                </span>
              ))
            )}
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <input
              value={commandBlacklistInput}
              onChange={(event) => {
                setCommandBlacklistInput(event.target.value)
                if (commandBlacklistError) setCommandBlacklistError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  addCommandBlacklist()
                }
              }}
              maxLength={MAX_COMMAND_BLACKLIST_ENTRY_LENGTH}
              placeholder={translate("输入命令关键词，如 rm、shutdown、git reset --hard")}
              aria-label={translate("添加黑名单命令")}
              className="h-9 min-w-[220px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              disabled={!commandBlacklistInput.trim()}
              onClick={addCommandBlacklist}
              className="inline-flex h-9 items-center rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-40"
            >{translate("添加")}</button>
          </div>

          {commandBlacklistError && (
            <p
              role="alert"
              className="mt-2 text-[12px] text-[var(--status-err-ink)]"
            >
              {commandBlacklistError}
            </p>
          )}
        </div>
      </section>
    </>
  )

  const renderModels = () => {
    const busyLabel =
      scanState === 'saving'
        ? translate("正在保存...")
        : scanState === 'scanning'
          ? translate("正在扫描可用模型、上下文与思维强度...")
          : null
    const modelDisabled = scanState !== 'idle'
    const connectionReady = actualApiKeyConfigured || apiKeyPending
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
      <span id="settings-baseurl-hint">{translate("OpenAI 兼容接口地址，通常以 /v1 结尾。")}</span>
    )
    const tokenDescription = errors.apiKey ? (
      <span
        id="settings-apikey-hint"
        role="alert"
        className="flex items-center gap-1.5 text-[var(--status-err-ink)]"
      >
        <AlertCircle size={12} className="shrink-0" />
        {errors.apiKey.message}
      </span>
    ) : (
      <span id="settings-apikey-hint">{translate("仅保存在本机；失焦后自动保存并扫描，点击眼睛可查看已保存内容。")}</span>
    )
    const modelDescription = errors.modelId ? (
      <span role="alert" className="flex items-center gap-1.5 text-[var(--status-err-ink)]">
        <AlertCircle size={12} className="shrink-0" />
        {errors.modelId.message}
      </span>
    ) : (
      translate("用于默认会话与新会话；切换后自动保存，可在输入框按会话单独调整。")
    )
    const contextDescription = (
      <span>{translate("自动使用模型最大可用上下文；优先接口返回，缺失时由 models.dev 补全，仍无来源则默认 128K")}</span>
    )
    const reasoningDescription = (
      <span>
        {activeReasoningEfforts.length === 0
          ? translate("接口与 models.dev 均未返回可选档位，默认会话使用服务端默认值")
          : translate("设置仅作用于默认会话，当前会话可在输入框调整")}
      </span>
    )

    return (
      <>
        <SectionHeader
          title={translate("模型与接口")}
          description={translate("配置默认会话使用的接口、模型与思维强度；接口地址和 API Key 失焦后会自动保存并扫描可用模型，也可手动重新扫描元数据。")}
        />

        <SettingGroup label={translate("接口连接")}>
          <SettingRow
            htmlFor="settings-baseurl"
            title={translate("接口地址")}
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
            searchName="API Key"
            title={
              <span className="inline-flex items-center gap-1.5">
                API Key
                {showApiKeyConfirmed && (
                  <StatusIcon
                    status="success"
                    size={14}
                    aria-label={translate("API Key 已确认有效")}
                  />
                )}
              </span>
            }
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
                aria-invalid={Boolean(errors.apiKey)}
                aria-describedby="settings-apikey-hint"
                placeholder={actualApiKeyConfigured ? translate("API Key 已配置，留空保持不变") : 'sk-...'}
                {...register('apiKey', {
                  onChange: () => {
                    setRevealedSavedApiKey(false)
                    handleConnectionInputChange()
                    setApiKeyConfirmed(false)
                  },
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
                onClick={() => void handleToggleApiKeyVisibility()}
                disabled={apiKeyRevealLoading}
                aria-label={
                  apiKeyRevealLoading
                    ? translate("正在读取 API Key")
                    : showApiKey
                      ? translate("隐藏 API Key")
                      : translate("显示 API Key")
                }
                title={
                  apiKeyRevealLoading
                    ? translate("正在读取 API Key")
                    : showApiKey
                      ? translate("隐藏 API Key")
                      : translate("显示 API Key")
                }
                className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                {apiKeyRevealLoading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : showApiKey ? (
                  <EyeOff size={13} />
                ) : (
                  <Eye size={13} />
                )}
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
                <span className="min-w-0 break-words">{translate("models.dev 兜底未完成：")}{scanCatalogError}{translate("，部分模型的上下文窗口或思维强度仍为未检测。")}</span>
              </p>
            )}
          </div>
        )}

        <SettingGroup label={translate("模型配置")} className="mt-8">
          <SettingRow title={translate("默认模型")} description={modelDescription}>
            <Controller
              control={control}
              name="modelId"
              render={({ field }) => (
                <Select
                  id="settings-model"
                  ariaLabel={translate("模型")}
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
            title={translate("默认思维强度")}
            description={reasoningDescription}
          >
            <Controller
              control={control}
              name="reasoningEffort"
              render={({ field }) => (
                <Select
                  id="settings-reasoning-effort"
                  ariaLabel={translate("思维强度")}
                  value={field.value}
                  options={reasoningEffortOptions}
                  onChange={handleReasoningEffortChange}
                  disabled={modelDisabled || activeReasoningEfforts.length === 0}
                  size="sm"
                  variant="elevated"
                  pill
                  minMenuWidth={200}
                  className="min-w-[140px]"
                />
              )}
            />
          </SettingRow>

          <SettingRow title={translate("上下文窗口")} description={contextDescription}>
            <div className="inline-flex h-8 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12.5px] text-[var(--ink-primary)]">
              <span className="text-[var(--ink-secondary)]">{translate("自动")}</span>
              <span className="text-[var(--ink-secondary)]">·</span>
              <span className="font-medium">{formatContextWindow(activeContextWindow)}</span>
              <span className="text-[var(--ink-secondary)]">
                · {activeContextWindow.toLocaleString(language)} tokens
              </span>
            </div>
          </SettingRow>
        </SettingGroup>

        {(busyLabel || savedFlash || connectionReady) && (
          <div
            aria-live="polite"
            className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]"
          >
            {busyLabel ? (
              <>
                <Loader2 size={13} className="shrink-0 animate-spin text-[var(--accent-link)]" />
                <span>{busyLabel}</span>
              </>
            ) : savedFlash ? (
              <>
                <StatusIcon status="success" size={13} />
                <span className="text-[var(--status-ok-ink)]">{translate("已自动保存")}</span>
              </>
            ) : connectionReady ? (
              <>
                <StatusIcon status="success" muted size={13} />
                <span>{translate("设置会自动保存并作用于默认会话；当前会话可在输入框单独调整模型与思维强度")}</span>
              </>
            ) : null}
            {connectionReady && (
              <button
                type="button"
                onClick={() => {
                  void handleRescanModels()
                }}
                disabled={modelBusy}
                className="ml-auto inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCw size={12} className={modelBusy ? 'animate-spin' : undefined} />{translate("重新扫描")}</button>
            )}
          </div>
        )}
      </>
    )
  }

  const renderAbout = () => (
    <>
      <SectionHeader title={translate("关于")} />
      <SettingGroup label={translate("应用信息")}>
        <SettingRow title={translate("版本")}>
          <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[12px] text-[var(--ink-secondary)]">
            {appVersion}
          </span>
        </SettingRow>
        <SettingRow title={translate("构建时间")}>
          <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[12px] text-[var(--ink-secondary)]">
            {buildTime}
          </span>
        </SettingRow>
        <SettingRow title={translate("更新地址")}>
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
      <SettingGroup label={translate("应用更新")} className="mt-6">
        <UpdateControl />
      </SettingGroup>
    </>
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      {integratedTitleBar && <div className="app-drag-region h-10 shrink-0" />}
      <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[780px] px-5 py-8 sm:px-8 sm:py-9">
          {activeSection === 'appearance' && renderAppearance()}
          {activeSection === 'editor' && renderEditor()}
          {activeSection === 'approval' && renderApproval()}
          {activeSection === 'models' && renderModels()}
          {activeSection === 'extensions' && (
            <ExtensionsSettings
              settings={settings}
              onSave={onSave}
              onScanSkills={onScanSkills}
              onCreateSkill={onCreateSkill}
              onUpdateSkill={onUpdateSkill}
              onReadSkill={onReadSkill}
              onTestMcpServer={onTestMcpServer}
              onGetMcpGatewayStatus={onGetMcpGatewayStatus}
              onPickDirectory={onPickDirectory}
            />
          )}
          {activeSection === 'browser-general' && (
            <BrowserGeneralSettings
              historyCount={browserHistoryCount}
              onClearBrowserHistory={onClearBrowserHistory}
              onClearBrowserCache={onClearBrowserCache}
            />
          )}
          {activeSection === 'browser-passwords' && (
            <BrowserPasswordManagerSettings
              settings={settings}
              onSave={onSave}
              onListCredentials={onListBrowserCredentials}
              onSaveCredential={onSaveBrowserCredential}
              onDeleteCredential={onDeleteBrowserCredential}
            />
          )}
          {activeSection === 'general' && renderGeneral()}
          {activeSection === 'about' && renderAbout()}
        </div>
      </main>
    </div>
  )
}
