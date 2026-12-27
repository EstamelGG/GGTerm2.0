import { translate } from '@shared/i18n'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type {
  AppSettings,
  McpGatewayConfig,
  McpGatewayStatus,
  McpServerConfig,
  McpServerConnectionTestResult,
  McpTransport,
  SkillCreateInput,
  SkillDescriptor,
  SkillEditResult,
  SkillMutationResult,
  SkillScanResult,
  SkillUpdateInput
} from '@shared/types'
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  HostNodeIcon,
  RefreshIcon
} from './Icons'
import { StatusIcon, type StatusIconStatus } from './StatusIcon'
import { Button, IconButton } from './Button'
import { SectionHeader, SettingChoices, SettingGroup, SettingNotice, ToggleSwitch } from './SettingsControls'
import { Modal } from './Modal'

interface ExtensionsSettingsProps {
  settings: AppSettings
  onSave: (patch: Partial<AppSettings>) => Promise<void>
  onScanSkills: () => Promise<SkillScanResult>
  onCreateSkill: (input: SkillCreateInput) => Promise<SkillMutationResult>
  onUpdateSkill: (input: SkillUpdateInput) => Promise<SkillMutationResult>
  onReadSkill: (path: string) => Promise<SkillEditResult>
  onTestMcpServer: (config: McpServerConfig) => Promise<McpServerConnectionTestResult>
  onGetMcpServerTools: (serverId: string) => Promise<McpServerConnectionTestResult>
  onGetMcpGatewayStatus: () => Promise<McpGatewayStatus>
  onPickDirectory: () => Promise<string | null>
}

interface McpEditorState {
  originalId: string | null
  id: string
  name: string
  enabled: boolean
  transport: McpTransport
  url: string
  headersText: string
  command: string
  argsText: string
  envText: string
}

interface SkillEditorState {
  mode: 'create' | 'edit'
  path?: string
  name: string
  description: string
  content: string
}

const TRANSPORT_LABELS: Record<McpTransport, string> = {
  http: 'Streamable HTTP',
  sse: 'SSE',
  stdio: 'stdio'
}

const EDITOR_FIELD = 'ui-field-value w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none'
const EDITOR_INPUT = `h-9 ${EDITOR_FIELD}`
const EDITOR_TEXTAREA = `resize-y py-2 font-mono ${EDITOR_FIELD}`

const TRANSPORT_OPTIONS = [
  { value: 'http', label: 'HTTP' },
  { value: 'sse', label: 'SSE' },
  { value: 'stdio', label: 'stdio' }
] as const

const MCP_TOOL_TAG_HEIGHT = 24
const MCP_TOOL_TAG_GAP = 6
const MCP_TOOL_LIST_COLLAPSED_HEIGHT = MCP_TOOL_TAG_HEIGHT * 2 + MCP_TOOL_TAG_GAP

function createGatewayScopeOptions() {
  return [
    { value: 'local', label: translate("本机"), host: '127.0.0.1' },
    { value: 'lan', label: translate("局域网"), host: '0.0.0.0' }
  ] as const
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function generateToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function parseHeaderLines(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (key) result[key] = value
  }
  return result
}

function formatHeaderLines(headers?: Record<string, string>): string {
  return Object.entries(headers ?? {})
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n')
}

function parseEnvLines(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1)
    if (key) result[key] = value
  }
  return result
}

function formatEnvLines(env?: Record<string, string>): string {
  return Object.entries(env ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

function editorFromConfig(config: McpServerConfig): McpEditorState {
  return {
    originalId: config.id,
    id: config.id,
    name: config.name,
    enabled: config.enabled,
    transport: config.transport,
    url: config.url ?? '',
    headersText: formatHeaderLines(config.headers),
    command: config.command ?? '',
    argsText: (config.args ?? []).join('\n'),
    envText: formatEnvLines(config.env)
  }
}

function emptyEditor(): McpEditorState {
  return {
    originalId: null,
    id: createId('mcp'),
    name: '',
    enabled: true,
    transport: 'http',
    url: '',
    headersText: '',
    command: '',
    argsText: '',
    envText: ''
  }
}

function toConfig(editor: McpEditorState): McpServerConfig {
  const common = {
    id: editor.id,
    name: editor.name.trim(),
    enabled: editor.enabled,
    transport: editor.transport
  }
  if (editor.transport === 'stdio') {
    return {
      ...common,
      command: editor.command.trim(),
      args: editor.argsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
      env: parseEnvLines(editor.envText)
    }
  }
  return {
    ...common,
    url: editor.url.trim(),
    headers: parseHeaderLines(editor.headersText)
  }
}

function gatewayEndpoint(config: McpGatewayConfig): string {
  const host = config.host.trim() || '127.0.0.1'
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  const formattedHost = displayHost.includes(':') ? `[${displayHost}]` : displayHost
  return `http://${formattedHost}:${config.port}/mcp`
}

function gatewayScopeForHost(host: string): 'local' | 'lan' {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1'
    ? 'local'
    : 'lan'
}

function parseGatewayPort(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const port = Number(trimmed)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

function statusTone(status: McpGatewayStatus | null): string {
  if (!status) return 'text-[var(--ink-secondary)]'
  if (status.error) return 'text-[var(--status-err-ink)]'
  if (status.running) return 'text-[var(--status-ok-ink)]'
  return 'text-[var(--ink-secondary)]'
}

function useAnimatedPrevious<T>(value: T, durationMs = 280): T | null {
  const [previous, setPrevious] = useState<T | null>(null)
  const currentRef = useRef(value)

  useEffect(() => {
    if (Object.is(value, currentRef.current)) return
    setPrevious(currentRef.current)
    currentRef.current = value
    const timer = window.setTimeout(() => setPrevious(null), durationMs)
    return () => window.clearTimeout(timer)
  }, [durationMs, value])

  return previous
}

function AnimatedGatewayStatusLabel({
  label,
  iconStatus,
  title,
  className
}: {
  label: string
  iconStatus?: StatusIconStatus | null
  title?: string
  className: string
}) {
  const snapshot = `${iconStatus ?? 'none'}:${label}`
  const previousSnapshot = useAnimatedPrevious(snapshot)
  const renderSnapshot = (value: string) => {
    const separator = value.indexOf(':')
    const icon = value.slice(0, separator)
    const text = value.slice(separator + 1)
    return (
      <>
        {icon === 'success' && <StatusIcon status="success" size={13} />}
        {icon === 'error' && <StatusIcon status="error" size={13} />}
        <span>{text}</span>
      </>
    )
  }
  return (
    <span
      title={title ?? label}
      className={`relative inline-flex min-w-[4em] items-center overflow-hidden ${className}`}
    >
      {previousSnapshot !== null && (
        <span
          key={`gateway-status-old-${previousSnapshot}`}
          className="gateway-status-label-old"
        >
          {renderSnapshot(previousSnapshot)}
        </span>
      )}
      <span
        key={`gateway-status-new-${snapshot}`}
        className="gateway-status-label-new"
      >
        {renderSnapshot(snapshot)}
      </span>
    </span>
  )
}

function McpToolTags({
  tools
}: {
  tools: NonNullable<McpServerConnectionTestResult['tools']>
}) {
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setExpanded(false)
  }, [tools])

  useEffect(() => {
    const node = listRef.current
    if (!node) return
    const sync = () => {
      setOverflowing(node.scrollHeight > MCP_TOOL_LIST_COLLAPSED_HEIGHT + 1)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    return () => observer.disconnect()
  }, [tools])

  if (tools.length === 0) return null

  return (
    <div className="mt-2">
      <div
        className="overflow-hidden"
        style={
          expanded
            ? undefined
            : { maxHeight: `${MCP_TOOL_LIST_COLLAPSED_HEIGHT}px` }
        }
      >
        <div ref={listRef} data-density="dense" className="flex flex-wrap gap-1.5">
          {tools.map((tool, index) => (
            <span
              key={`${tool.name}-${index}`}
              title={
                tool.description ? `${tool.name}\n${tool.description}` : tool.name
              }
              className="inline-flex h-6 max-w-full items-center rounded-full bg-[var(--bg-subtle)] px-2 font-mono ui-metadata text-[var(--ink-secondary)]"
            >
              <span className="min-w-0 truncate">{tool.name}</span>
            </span>
          ))}
        </div>
      </div>
      {overflowing && (
        <Button
          compact
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="mt-1"
        >
          {expanded ? translate("收起") : translate("展开其余")}
          <ChevronDownIcon
            size={11}
            className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </Button>
      )}
    </div>
  )
}

function ResultBadge({
  result
}: {
  result: McpServerConnectionTestResult
}) {
  if (result.ok) {
    return (
      <div className="mt-2 flex items-center gap-1.5 ui-feedback text-[var(--status-ok-ink)]">
        <StatusIcon status="success" size={13} />
        <span>{translate("连接成功")}{result.tools ? (" " + translate("· {count} 个工具", { count: result.tools.length })) : ''}
          {result.serverInfo?.name ? ` · ${result.serverInfo.name}` : ''}
        </span>
      </div>
    )
  }
  return (
    <div className="mt-2 flex items-start gap-1.5 ui-feedback text-[var(--status-err-ink)]">
      <StatusIcon status="error" size={13} className="mt-0.5" />
      <span className="break-words">{result.error ?? translate("连接失败")}</span>
    </div>
  )
}

interface McpServerItemProps {
  server: McpServerConfig
  onGetTools: ExtensionsSettingsProps['onGetMcpServerTools']
  onTest: ExtensionsSettingsProps['onTestMcpServer']
  onToggle: (enabled: boolean) => void
  onEdit: () => void
  onDelete: () => void
}

function McpServerItem({ server, onGetTools, onTest, onToggle, onEdit, onDelete }: McpServerItemProps) {
  const request = useRef(0)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<McpServerConnectionTestResult | null>(null)
  const [tested, setTested] = useState(false)

  const load = async (manual: boolean) => {
    const id = ++request.current
    setBusy(true)
    try {
      const response = await (manual ? onTest(server) : onGetTools(server.id))
      if (request.current === id) setResult(response)
    } catch (error) {
      if (request.current === id) {
        setResult({ ok: false, error: error instanceof Error ? error.message : translate("测试连接失败") })
      }
    } finally {
      if (request.current === id) {
        setBusy(false)
        setTested(manual)
      }
    }
  }

  // Saving unrelated settings can recreate the config object. Reload only when
  // this service changes, and discard replies from its previous configuration.
  const configKey = JSON.stringify(server)
  useLayoutEffect(() => {
    setResult(null)
    setTested(false)
    setBusy(false)
    if (server.enabled) void load(false)
    return () => { request.current++ }
  }, [configKey])

  return (
    <ExtensionItem
      name={server.name}
      source={TRANSPORT_LABELS[server.transport]}
      location={server.transport === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : server.url}
      result={result && (
        <>
          {(tested || !result.ok || !result.tools?.length) && <ResultBadge result={result} />}
          {server.enabled && result.ok && result.tools && <McpToolTags tools={result.tools} />}
        </>
      )}
    >
      <IconButton
        disabled={busy}
        aria-busy={busy}
        aria-label={`${translate("测试连接")} ${server.name}`}
        onClick={() => void load(true)}
        title={translate("测试连接")}
      >
        <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
      </IconButton>
      <ExtensionActions
        kind="mcp"
        name={server.name}
        onEdit={onEdit}
        controls={{ enabled: server.enabled, onToggle, onRemove: onDelete }}
      />
    </ExtensionItem>
  )
}

interface ExtensionActionsProps {
  kind: 'mcp' | 'skill'
  name: string
  disabled?: boolean
  onEdit?: () => void
  controls: { onImport: () => void } | {
    enabled: boolean
    onToggle: (enabled: boolean) => void
    onRemove: () => void
  }
}

function ExtensionActions({ kind, name, disabled, onEdit, controls }: ExtensionActionsProps) {
  const skill = kind === 'skill'
  return (
    <>
      {onEdit && (
        <IconButton
          disabled={disabled}
          onClick={onEdit}
          aria-label={skill ? translate("编辑技能 {0}", { 0: name }) : translate("编辑 {0}", { 0: name })}
          title={skill ? translate("编辑技能") : translate("编辑")}
        >
          <Pencil size={12} />
        </IconButton>
      )}
      {'onImport' in controls ? (
        <Button compact variant="outline" disabled={disabled} onClick={controls.onImport}>
          {translate("引用")}
        </Button>
      ) : (
        <>
          <ToggleSwitch
            checked={controls.enabled}
            disabled={disabled}
            onChange={controls.onToggle}
            label={`${enabledLabel(controls.enabled)} ${name}`}
          />
          <IconButton
            disabled={disabled}
            onClick={controls.onRemove}
            aria-label={skill ? translate("移除引用 {0}", { 0: name }) : translate("删除 {0}", { 0: name })}
            title={skill ? translate("移除引用") : translate("删除")}
          >
            <Trash2 size={12} />
          </IconButton>
        </>
      )}
    </>
  )
}

function ExtensionEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="ui-help-text flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border-hairline)] px-3.5 py-4 text-[var(--ink-secondary)]">
      {children}
    </div>
  )
}

function ExtensionItem({
  name,
  source,
  location,
  description,
  enabled,
  result,
  children
}: {
  name: string
  source: string
  location?: string
  description?: string
  enabled?: boolean
  result?: ReactNode
  children: ReactNode
}) {
  return (
    <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3">
      <div className="flex flex-col gap-3 @[480px]:flex-row @[480px]:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="ui-item-title truncate font-medium text-[var(--ink-primary)]" title={name}>{name}</h3>
            <span className="ui-metadata max-w-full truncate rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--ink-secondary)]" title={source}>
              {source}
            </span>
            {enabled && (
              <span className="ui-status-label rounded bg-[var(--status-ok-bg)] px-1.5 py-0.5 text-[var(--status-ok-ink)]">
                {translate("已启用")}
              </span>
            )}
          </div>
          {description && <p className="ui-help-text mt-1 text-[var(--ink-secondary)] [overflow-wrap:anywhere]">{description}</p>}
          <div className="ui-metadata mt-1 truncate font-mono text-[var(--ink-secondary)]" title={location}>
            {location}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1" data-density="dense">
          {children}
        </div>
      </div>
      {result}
    </article>
  )
}

export function ExtensionsSettings({
  settings,
  onSave,
  onScanSkills,
  onCreateSkill,
  onUpdateSkill,
  onReadSkill,
  onTestMcpServer,
  onGetMcpServerTools,
  onGetMcpGatewayStatus,
  onPickDirectory
}: ExtensionsSettingsProps) {
  const tokenId = useId()
  const copiedConfigTimerRef = useRef<number | null>(null)
  const copiedEndpointTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copiedConfigTimerRef.current !== null) {
        window.clearTimeout(copiedConfigTimerRef.current)
      }
      if (copiedEndpointTimerRef.current !== null) {
        window.clearTimeout(copiedEndpointTimerRef.current)
      }
    }
  }, [])
  const [gatewayDraft, setGatewayDraft] = useState<McpGatewayConfig>(settings.mcpGateway)
  const [gatewayPortText, setGatewayPortText] = useState(() =>
    String(settings.mcpGateway.port)
  )
  const [gatewayStatus, setGatewayStatus] = useState<McpGatewayStatus | null>(null)
  const [gatewayBusy, setGatewayBusy] = useState(false)
  const [gatewayFailure, setGatewayFailure] = useState<string | null>(null)
  const [copiedConfig, setCopiedConfig] = useState(false)
  const [copiedEndpoint, setCopiedEndpoint] = useState<string | null>(null)
  const gatewayAppliedDraftRef = useRef(
    `${settings.mcpGateway.port}:${settings.mcpGateway.authToken.trim()}`
  )

  const [mcpEditor, setMcpEditor] = useState<McpEditorState | null>(null)
  const [mcpBusy, setMcpBusy] = useState(false)
  const [mcpError, setMcpError] = useState<string | null>(null)
  const [skillScan, setSkillScan] = useState<SkillScanResult | null>(null)
  const [skillRootFilter, setSkillRootFilter] = useState<string | null>(null)
  const [skillLoading, setSkillLoading] = useState(true)
  const [skillError, setSkillError] = useState<string | null>(null)
  const [skillBusyPath, setSkillBusyPath] = useState<string | null>(null)
  const [skillEditor, setSkillEditor] = useState<SkillEditorState | null>(null)
  const [skillEditorBusy, setSkillEditorBusy] = useState(false)
  const [skillEditorError, setSkillEditorError] = useState<string | null>(null)
  const closeSkillEditor = () => {
    if (skillEditorBusy) return
    setSkillEditor(null)
    setSkillEditorError(null)
  }

  useEffect(() => {
    setGatewayDraft(settings.mcpGateway)
    setGatewayPortText(String(settings.mcpGateway.port))
    gatewayAppliedDraftRef.current = `${settings.mcpGateway.port}:${settings.mcpGateway.authToken.trim()}`
  }, [settings.mcpGateway])

  useEffect(() => {
    if (!gatewayDraft.enabled) return
    const port = parseGatewayPort(gatewayPortText)
    if (port === null) return
    const signature = `${port}:${gatewayDraft.authToken.trim()}`
    if (signature === gatewayAppliedDraftRef.current) return
    const timer = window.setTimeout(() => {
      if (signature === gatewayAppliedDraftRef.current) return
      void applyGateway()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [gatewayPortText, gatewayDraft.authToken, gatewayDraft.enabled])

  const refreshGatewayStatus = useCallback(async (): Promise<McpGatewayStatus | null> => {
    try {
      const status = await onGetMcpGatewayStatus()
      setGatewayStatus(status)
      return status
    } catch (error) {
      setGatewayFailure(
        error instanceof Error ? error.message : translate("读取 MCP 服务状态失败")
      )
      return null
    }
  }, [onGetMcpGatewayStatus])

  const refreshSkills = useCallback(async () => {
    setSkillLoading(true)
    setSkillError(null)
    try {
      setSkillScan(await onScanSkills())
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : translate("扫描技能目录失败"))
    } finally {
      setSkillLoading(false)
    }
  }, [onScanSkills])

  useEffect(() => {
    void refreshGatewayStatus()
    void refreshSkills()
  }, [refreshGatewayStatus, refreshSkills])

  const applyGateway = async (override?: Partial<McpGatewayConfig>) => {
    const next: McpGatewayConfig = {
      ...gatewayDraft,
      ...override
    }
    const host =
      gatewayScopeForHost(next.host) === 'local' ? '127.0.0.1' : '0.0.0.0'
    const port = parseGatewayPort(gatewayPortText)
    const revertEnabled = () => {
      if (override?.enabled !== undefined) {
        setGatewayDraft((prev) => ({
          ...prev,
          enabled: settings.mcpGateway.enabled
        }))
      }
    }
    if (port === null || (host === '0.0.0.0' && !next.authToken.trim())) {
      revertEnabled()
      return
    }

    const startedAt = Date.now()
    setGatewayBusy(true)
    setGatewayFailure(null)
    try {
      const saved: McpGatewayConfig = {
        ...next,
        host,
        port,
        authToken: next.authToken.trim()
      }
      gatewayAppliedDraftRef.current = `${saved.port}:${saved.authToken}`
      setGatewayPortText(String(port))
      setGatewayDraft(saved)
      await onSave({ mcpGateway: saved })
      const status = await refreshGatewayStatus()
      if (saved.enabled && status && (!status.running || status.error)) {
        const reverted: McpGatewayConfig = { ...saved, enabled: false }
        setGatewayDraft(reverted)
        setGatewayFailure(
          status.error ?? translate("MCP 服务启动失败，请检查端口或监听权限")
        )
        await onSave({ mcpGateway: reverted })
        await refreshGatewayStatus()
        return
      }
      const remainingBusyMs = 420 - (Date.now() - startedAt)
      if (remainingBusyMs > 0) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, remainingBusyMs)
        })
      }
    } catch (error) {
      revertEnabled()
      setGatewayFailure(
        error instanceof Error ? error.message : translate("应用 MCP 服务配置失败")
      )
    } finally {
      setGatewayBusy(false)
    }
  }

  const gatewayScope = gatewayScopeForHost(gatewayDraft.host)
  const displayedPort = parseGatewayPort(gatewayPortText) ?? gatewayDraft.port
  const localEndpoint = gatewayEndpoint({
    ...gatewayDraft,
    host: '127.0.0.1',
    port: displayedPort
  })
  const lanEndpointUrls =
    gatewayStatus?.lanAddresses && gatewayStatus.lanAddresses.length > 0
      ? gatewayStatus.lanAddresses.map((address) =>
          gatewayEndpoint({
            ...gatewayDraft,
            host: address,
            port: displayedPort
          })
        )
      : gatewayStatus?.urls &&
          gatewayStatus.urls.length > 0 &&
          gatewayScopeForHost(gatewayStatus.host) === 'lan'
        ? gatewayStatus.urls
        : [
            gatewayEndpoint({
              ...gatewayDraft,
              host: '0.0.0.0',
              port: displayedPort
            })
          ]
  const endpointUrls =
    gatewayScope === 'local' ? [localEndpoint] : lanEndpointUrls
  const endpoint = endpointUrls[0] ?? localEndpoint
  const gatewayPortInvalid = parseGatewayPort(gatewayPortText) === null
  const gatewayTokenMissing =
    gatewayScope === 'lan' && !gatewayDraft.authToken.trim()
  const gatewayStatusLabel = gatewayBusy
    ? translate("应用中")
    : gatewayFailure || gatewayStatus?.error
      ? translate("状态异常")
      : gatewayStatus?.running
        ? translate("运行中")
        : translate("未启动")
  const gatewayStatusColor = gatewayBusy
    ? 'text-[var(--ink-secondary)]'
    : gatewayFailure
      ? 'text-[var(--status-err-ink)]'
      : statusTone(gatewayStatus)
  const gatewayStatusIcon: StatusIconStatus | null = gatewayBusy
    ? null
    : gatewayFailure || gatewayStatus?.error
      ? 'error'
      : gatewayStatus?.running
        ? 'success'
        : null
  const showGatewayStatus =
    gatewayBusy || gatewayDraft.enabled || Boolean(gatewayFailure)
  const clientConfigText = JSON.stringify(
    {
      mcpServers: {
        ggterm: {
          type: 'http',
          url: endpoint,
          ...(gatewayDraft.authToken.trim()
            ? {
                headers: {
                  Authorization: `Bearer ${gatewayDraft.authToken.trim()}`
                }
              }
            : {})
        }
      }
    },
    null,
    2
  )

  const copyClientConfig = () => {
    void navigator.clipboard?.writeText(clientConfigText)
    setCopiedConfig(true)
    if (copiedConfigTimerRef.current !== null) {
      window.clearTimeout(copiedConfigTimerRef.current)
    }
    copiedConfigTimerRef.current = window.setTimeout(() => {
      copiedConfigTimerRef.current = null
      setCopiedConfig(false)
    }, 1500)
  }

  const copyGatewayEndpoint = (url: string) => {
    void navigator.clipboard?.writeText(url)
    setCopiedEndpoint(url)
    if (copiedEndpointTimerRef.current !== null) {
      window.clearTimeout(copiedEndpointTimerRef.current)
    }
    copiedEndpointTimerRef.current = window.setTimeout(() => {
      copiedEndpointTimerRef.current = null
      setCopiedEndpoint(null)
    }, 1500)
  }

  const saveMcpServers = async (next: McpServerConfig[]) => {
    await onSave({ mcpClients: next })
  }

  const commitMcpEditor = async () => {
    if (!mcpEditor) return
    setMcpBusy(true)
    setMcpError(null)
    try {
      const config = toConfig(mcpEditor)
      if (!config.name) throw new Error(translate("请填写 MCP 服务名称"))
      if (config.transport === 'stdio') {
        if (!config.command) throw new Error(translate("stdio 模式需要填写启动命令"))
      } else {
        if (!config.url) throw new Error(translate("请填写 MCP 服务地址"))
        try {
          const parsed = new URL(config.url)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error(translate("MCP 地址必须使用 HTTP 或 HTTPS"))
          }
        } catch (error) {
          if (error instanceof Error && error.message.includes('HTTP')) throw error
          throw new Error(translate("请输入有效的 MCP 服务地址"))
        }
      }
      const next = [...settings.mcpClients]
      const index = mcpEditor.originalId
        ? next.findIndex((item) => item.id === mcpEditor.originalId)
        : -1
      if (index >= 0) next[index] = config
      else next.push(config)
      await saveMcpServers(next)
      setMcpEditor(null)
    } catch (error) {
      setMcpError(error instanceof Error ? error.message : translate("保存 MCP 服务失败"))
    } finally {
      setMcpBusy(false)
    }
  }

  const toggleMcpServer = async (server: McpServerConfig, enabled: boolean) => {
    setMcpError(null)
    try {
      await saveMcpServers(
        settings.mcpClients.map((item) =>
          item.id === server.id ? { ...item, enabled } : item
        )
      )
    } catch (error) {
      setMcpError(error instanceof Error ? error.message : translate("更新 MCP 服务失败"))
    }
  }

  const deleteMcpServer = async (server: McpServerConfig) => {
    setMcpError(null)
    try {
      await saveMcpServers(settings.mcpClients.filter((item) => item.id !== server.id))
    } catch (error) {
      setMcpError(error instanceof Error ? error.message : translate("删除 MCP 服务失败"))
    }
  }

  const updateSkillReference = async (
    skillPath: string,
    update: { enabled?: boolean; remove?: boolean }
  ) => {
    setSkillBusyPath(skillPath)
    setSkillError(null)
    try {
      const referenceMap = new Map(
        (settings.skills ?? []).map((item) => [item.path, item] as const)
      )
      for (const scanned of skillScan?.skills ?? []) {
        if (scanned.imported && !referenceMap.has(scanned.path)) {
          referenceMap.set(scanned.path, {
            path: scanned.path,
            enabled: scanned.enabled
          })
        }
      }
      const existing = Array.from(referenceMap.values())
      let next: AppSettings['skills']
      if (update.remove) {
        next = existing.filter((item) => item.path !== skillPath)
      } else {
        const found = existing.some((item) => item.path === skillPath)
        next = found
          ? existing.map((item) =>
              item.path === skillPath
                ? { ...item, enabled: update.enabled ?? item.enabled }
                : item
            )
          : [...existing, { path: skillPath, enabled: update.enabled ?? true }]
      }
      await onSave({ skills: next })
      await refreshSkills()
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : translate("更新技能引用失败"))
    } finally {
      setSkillBusyPath(null)
    }
  }

  const addSkillDirectory = async () => {
    setSkillLoading(true)
    setSkillError(null)
    try {
      const picked = await onPickDirectory()
      if (!picked) return
      if (!settings.skillDirectories.includes(picked)) {
        await onSave({ skillDirectories: [...settings.skillDirectories, picked] })
      }
      await refreshSkills()
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : translate("添加技能目录失败"))
    } finally {
      setSkillLoading(false)
    }
  }

  const removeSkillDirectory = async (directory: string) => {
    try {
      await onSave({
        skillDirectories: settings.skillDirectories.filter((item) => item !== directory)
      })
      await refreshSkills()
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : translate("移除技能目录失败"))
    }
  }

  const openCreateSkillEditor = () => {
    setSkillError(null)
    setSkillEditorError(null)
    setSkillEditor({
      mode: 'create',
      name: '',
      description: '',
      content: ''
    })
  }

  const openEditSkillEditor = async (skill: SkillDescriptor) => {
    if (!skill.managed) return
    setSkillBusyPath(skill.path)
    setSkillError(null)
    setSkillEditorError(null)
    try {
      const result = await onReadSkill(skill.path)
      if (!result.ok) {
        throw new Error(result.error ?? translate("读取技能失败"))
      }
      setSkillEditor({
        mode: 'edit',
        path: skill.path,
        name: result.name ?? skill.name,
        description: result.description ?? skill.description,
        content: result.content ?? ''
      })
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : translate("读取技能失败"))
    } finally {
      setSkillBusyPath(null)
    }
  }

  const commitSkillEditor = async () => {
    if (!skillEditor) return
    setSkillEditorBusy(true)
    setSkillEditorError(null)
    try {
      const name = skillEditor.name.trim()
      const content = skillEditor.content.trim()
      if (!name) throw new Error(translate("请填写技能名称"))
      if (!content) throw new Error(translate("请填写 SKILL.md 内容"))
      if (skillEditor.mode === 'edit') {
        if (!skillEditor.path) throw new Error(translate("缺少技能路径"))
        const result = await onUpdateSkill({
          path: skillEditor.path,
          name,
          description: skillEditor.description,
          content
        })
        if (!result.ok) throw new Error(result.error ?? translate("保存技能失败"))
      } else {
        const result = await onCreateSkill({
          name,
          description: skillEditor.description,
          content
        })
        if (!result.ok || !result.path) {
          throw new Error(result.error ?? translate("创建技能失败"))
        }
        const existing = settings.skills ?? []
        await onSave({
          skills: [
            ...existing.filter((item) => item.path !== result.path),
            { path: result.path, enabled: true }
          ]
        })
      }
      setSkillEditor(null)
      await refreshSkills()
    } catch (error) {
      setSkillEditorError(error instanceof Error ? error.message : translate("保存技能失败"))
    } finally {
      setSkillEditorBusy(false)
    }
  }

  const importedCount = skillScan
    ? skillScan.skills.filter((skill) => skill.imported).length
    : settings.skills.length
  const enabledCount = skillScan
    ? skillScan.skills.filter((skill) => skill.imported && skill.enabled).length
    : settings.skills.filter((item) => item.enabled).length
  const activeSkillRootFilter =
    skillRootFilter &&
    skillScan?.roots.some((root) => root.path === skillRootFilter)
      ? skillRootFilter
      : null
  const visibleSkills = skillScan
    ? activeSkillRootFilter
      ? skillScan.skills.filter(
          (skill) => skill.rootPath === activeSkillRootFilter
        )
      : skillScan.skills
    : []

  return (
    <>
      <SectionHeader
        title={translate("MCP和Skills")}
        description={translate("把 GGTerm2 能力通过 MCP 提供给外部 Agent，也可接入外部 MCP 工具和本地技能目录。")}
      />

      <SettingGroup label={translate("对外 MCP 服务")} searchName="对外 MCP 服务">
        <div className="border-b border-[var(--border-hairline)] py-4">
          <div
            className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
            style={{ boxShadow: 'var(--shadow-composer)' }}
          >
            <div className="flex flex-wrap items-start justify-between gap-4 p-4">
              <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-primary)]">
                  <HostNodeIcon size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="ui-card-title text-[var(--ink-primary)]">{translate("MCP 网关")}</h3>
                    {showGatewayStatus && (
                      <>
                        <AnimatedGatewayStatusLabel
                          label={gatewayStatusLabel}
                          iconStatus={gatewayStatusIcon}
                          title={
                            gatewayFailure ??
                            gatewayStatus?.error ??
                            gatewayStatusLabel
                          }
                          className={`ui-status-label ${gatewayStatusColor}`}
                        />
                        {gatewayStatus?.sessions ? (
                          <span className="ui-count text-[var(--ink-secondary)]">
                            · {gatewayStatus.sessions}{(" " + translate("个会话"))}</span>
                        ) : null}
                      </>
                    )}
                  </div>
                  <p className="mt-1 ui-help-text text-[var(--ink-secondary)]">{translate("通过 Streamable HTTP 向外部 Agent 提供主机列表、SSH 执行、SFTP 和技能读取工具。")}</p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div className="flex items-center gap-1.5 ui-field-label text-[var(--ink-secondary)]">
                  <span>{gatewayDraft.enabled ? translate("已启用") : translate("已停用")}</span>
                  <ToggleSwitch
                    checked={gatewayDraft.enabled}
                    disabled={gatewayBusy}
                    onChange={(enabled) => {
                      const generateForLan =
                        enabled &&
                        gatewayScope === 'lan' &&
                        !gatewayDraft.authToken.trim()
                      const authToken = generateForLan
                        ? generateToken()
                        : gatewayDraft.authToken
                      setGatewayDraft((prev) => ({
                        ...prev,
                        enabled,
                        ...(generateForLan ? { authToken } : {})
                      }))
                      void applyGateway({
                        enabled,
                        ...(generateForLan ? { authToken } : {})
                      })
                    }}
                    label={translate("启用对外 MCP 服务")}
                  />
                </div>
              </div>
            </div>

            <div className="border-t border-[var(--border-hairline)] px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="ui-field-label text-[var(--ink-primary)]">{translate("监听范围")}</div>
                  <div className="mt-0.5 ui-help-text text-[var(--ink-secondary)]">{translate("本机仅当前电脑可访问；局域网允许同一网络内其他设备访问。")}</div>
                </div>
                <SettingChoices
                  label={translate("MCP 监听范围")}
                  options={createGatewayScopeOptions()}
                  value={gatewayScope}
                  disabled={gatewayBusy}
                  onChange={(option) => {
                    if (!gatewayDraft.enabled) setGatewayFailure(null)
                    const generateForLan =
                      option.value === 'lan' &&
                      !gatewayDraft.authToken.trim()
                    const authToken = generateForLan
                      ? generateToken()
                      : gatewayDraft.authToken
                    setGatewayDraft((prev) => ({
                      ...prev,
                      host: option.host,
                      ...(generateForLan ? { authToken } : {})
                    }))
                    if (gatewayDraft.enabled) {
                      void applyGateway({
                        host: option.host,
                        ...(generateForLan ? { authToken } : {})
                      })
                    }
                  }}
                />
              </div>

              <div className="mt-3 min-w-0 rounded-lg bg-[var(--bg-subtle)] px-3 py-2">
                <div className="min-w-0 space-y-1">
                  {endpointUrls.map((url) => {
                    const copied = copiedEndpoint === url
                    return (
                      <div key={url} className="flex min-w-0 items-center gap-2">
                        <code
                          className="min-w-0 flex-1 truncate font-mono ui-metadata text-[var(--ink-primary)]"
                          title={url}
                        >
                          {url}
                        </code>
                        <IconButton
                          onClick={() => copyGatewayEndpoint(url)}
                          aria-label={copied ? translate("已复制网关地址") : translate("复制网关地址")}
                          title={copied ? translate("已复制") : translate("复制地址")}
                        >
                          {copied ? (
                            <CheckIcon size={12} />
                          ) : (
                            <CopyIcon size={12} />
                          )}
                        </IconButton>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>

          <p className="mt-2.5 px-1 ui-help-text text-[var(--ink-secondary)]">{translate("访问令牌用于校验接入客户端；切换到局域网且尚未配置时会自动生成。")}</p>

          <div className="mt-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
              <span className="ui-section-title text-[var(--ink-secondary)]">{translate("接入配置")}</span>
            </div>

            <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3.5">
                <div className="grid gap-3 @[500px]:grid-cols-[120px_minmax(0,1fr)]">
                  <label className="block">
                    <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("端口")}<span
                        aria-hidden="true"
                        className="ml-0.5 font-semibold text-[var(--status-err-dot)]"
                      >
                        *
                      </span>
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={gatewayPortText}
                      aria-invalid={gatewayPortInvalid}
                      onChange={(event) => {
                        const value = event.target.value
                        if (!gatewayDraft.enabled) setGatewayFailure(null)
                        setGatewayPortText(value)
                        const port = parseGatewayPort(value)
                        if (port !== null) {
                          setGatewayDraft((prev) => ({ ...prev, port }))
                        }
                      }}
                      className={`h-9 w-full rounded-lg border px-2.5 font-mono ui-field-value text-[var(--ink-primary)] focus:outline-none ${
                        gatewayPortInvalid
                          ? 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] focus:border-[var(--status-err-dot)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] focus:border-[var(--accent)]'
                      }`}
                    />
                  </label>
                  <div className="min-w-0">
                    <label htmlFor={tokenId} className="mb-1 block ui-field-label text-[var(--ink-secondary)]">
                      {translate("访问令牌")}
                      {gatewayScope === 'lan' && (
                        <span
                          aria-hidden="true"
                          className="ml-0.5 font-semibold text-[var(--status-err-dot)]"
                        >
                          *
                        </span>
                      )}
                    </label>
                    <div className="flex gap-2">
                      <input
                        id={tokenId}
                        value={gatewayDraft.authToken}
                        aria-required={gatewayScope === 'lan'}
                        aria-describedby={gatewayScope === 'local' ? tokenId + '-help' : undefined}
                        onChange={(event) => {
                          if (!gatewayDraft.enabled) setGatewayFailure(null)
                          setGatewayDraft((prev) => ({
                            ...prev,
                            authToken: event.target.value
                          }))
                        }}
                        placeholder={translate("输入访问令牌")}
                        className={`h-9 min-w-0 flex-1 rounded-lg border px-2.5 font-mono ui-field-value text-[var(--ink-primary)] focus:outline-none ${
                          gatewayTokenMissing
                            ? 'border-[var(--field-err-border)] bg-[var(--status-err-bg)] focus:border-[var(--status-err-dot)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] focus:border-[var(--accent)]'
                        }`}
                      />
                      <Button
                        compact
                        variant="outline"
                        onClick={() => {
                          if (!gatewayDraft.enabled) setGatewayFailure(null)
                          setGatewayDraft((prev) => ({
                            ...prev,
                            authToken: generateToken()
                          }))
                        }}
                      >
                        {translate("生成")}
                      </Button>
                    </div>
                    {gatewayScope === 'local' && (
                      <p id={tokenId + '-help'} className="ui-help-text mt-1 text-[var(--ink-secondary)]">
                        {translate("留空表示不校验令牌")}
                      </p>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="ui-card-title text-[var(--ink-secondary)]">{translate("外部 Agent 接入配置")}</span>
                    <Button
                      compact
                      variant="ghost"
                      onClick={copyClientConfig}
                    >
                      {copiedConfig ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                      {copiedConfig ? translate("已复制") : translate("复制配置")}
                    </Button>
                  </div>
                  <pre className="whitespace-pre-wrap font-mono ui-field-value text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                    {clientConfigText}
                  </pre>
                </div>
            </div>
          </div>
        </div>
      </SettingGroup>

      <SettingGroup
        label={translate("外部 MCP 服务")}
        searchName="外部 MCP 服务"
        className="mt-8"
        action={
          <Button
            compact
            variant="ghost"
            onClick={() => {
              setMcpError(null)
              setMcpEditor(emptyEditor())
            }}
          >
            <Plus size={12} />
            {translate("添加 MCP")}
          </Button>
        }
      >
        <div className="space-y-2.5 border-b border-[var(--border-hairline)] py-4">
          {settings.mcpClients.length === 0 && !mcpEditor ? (
            <ExtensionEmpty>{translate("尚未配置外部 MCP 服务。支持 Streamable HTTP、SSE 和本地 stdio 命令。")}</ExtensionEmpty>
          ) : (
            settings.mcpClients.map(server => (
              <McpServerItem
                key={server.id}
                server={server}
                onGetTools={onGetMcpServerTools}
                onTest={onTestMcpServer}
                onToggle={enabled => void toggleMcpServer(server, enabled)}
                onEdit={() => {
                  setMcpError(null)
                  setMcpEditor(editorFromConfig(server))
                }}
                onDelete={() => void deleteMcpServer(server)}
              />
            ))
          )}

          {mcpEditor && (
            <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--bg-subtle)] p-3.5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="ui-card-title text-[var(--ink-primary)]">
                  {mcpEditor.originalId ? translate("编辑 MCP 服务") : translate("添加 MCP 服务")}
                </span>
                <IconButton
                  onClick={() => {
                    setMcpEditor(null)
                    setMcpError(null)
                  }}
                  aria-label={translate("关闭 MCP 编辑")}
                >
                  <CloseIcon size={11} />
                </IconButton>
              </div>
              <div className="space-y-3">
                <div className="grid gap-3 @[500px]:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("名称")}</span>
                    <input
                      autoFocus
                      value={mcpEditor.name}
                      onChange={(event) =>
                        setMcpEditor((prev) =>
                          prev ? { ...prev, name: event.target.value } : prev
                        )
                      }
                      placeholder={translate("例如 filesystem")}
                      className={EDITOR_INPUT}
                    />
                  </label>
                  <div>
                    <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("传输方式")}</span>
                    <SettingChoices
                      label={translate("传输方式")}
                      value={mcpEditor.transport}
                      options={TRANSPORT_OPTIONS}
                      onChange={({ value: transport }) =>
                        setMcpEditor((prev) => prev ? { ...prev, transport } : prev)
                      }
                    />
                  </div>
                </div>

                {mcpEditor.transport === 'stdio' ? (
                  <>
                    <label className="block">
                      <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("启动命令")}</span>
                      <input
                        value={mcpEditor.command}
                        onChange={(event) =>
                          setMcpEditor((prev) =>
                            prev ? { ...prev, command: event.target.value } : prev
                          )
                        }
                        placeholder="npx"
                        className={`font-mono ${EDITOR_INPUT}`}
                      />
                    </label>
                    <div className="grid gap-3 @[500px]:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("参数（每行一个）")}</span>
                        <textarea
                          value={mcpEditor.argsText}
                          onChange={(event) =>
                            setMcpEditor((prev) =>
                              prev ? { ...prev, argsText: event.target.value } : prev
                            )
                          }
                          rows={3}
                          placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/path'}
                          className={EDITOR_TEXTAREA}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("环境变量（KEY=VALUE，每行一个）")}</span>
                        <textarea
                          value={mcpEditor.envText}
                          onChange={(event) =>
                            setMcpEditor((prev) =>
                              prev ? { ...prev, envText: event.target.value } : prev
                            )
                          }
                          rows={3}
                          placeholder="API_KEY=..."
                          className={EDITOR_TEXTAREA}
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <label className="block">
                      <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("服务地址")}</span>
                      <input
                        value={mcpEditor.url}
                        onChange={(event) =>
                          setMcpEditor((prev) =>
                            prev ? { ...prev, url: event.target.value } : prev
                          )
                        }
                        placeholder="http://127.0.0.1:3000/mcp"
                        className={`font-mono ${EDITOR_INPUT}`}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("请求头（Key: Value，每行一个）")}</span>
                      <textarea
                        value={mcpEditor.headersText}
                        onChange={(event) =>
                          setMcpEditor((prev) =>
                            prev ? { ...prev, headersText: event.target.value } : prev
                          )
                        }
                        rows={2}
                        placeholder="Authorization: Bearer ..."
                        className={EDITOR_TEXTAREA}
                      />
                    </label>
                  </>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 ui-field-label text-[var(--ink-secondary)]">
                    <ToggleSwitch
                      checked={mcpEditor.enabled}
                      onChange={(enabled) =>
                        setMcpEditor((prev) =>
                          prev ? { ...prev, enabled } : prev
                        )
                      }
                      label={translate("启用此 MCP 服务")}
                    />{translate("启用")}</label>
                  <div className="flex items-center gap-2">
                    <Button
                      compact
                      variant="ghost"
                      onClick={() => {
                        setMcpEditor(null)
                        setMcpError(null)
                      }}
                    >
                      {translate("取消")}
                    </Button>
                    <Button
                      compact
                      variant="primary"
                      loading={mcpBusy}
                      onClick={() => void commitMcpEditor()}
                    >
                      {mcpBusy ? translate("保存中…") : translate("保存")}
                    </Button>
                  </div>
                </div>
                {mcpError && <SettingNotice>{mcpError}</SettingNotice>}
              </div>
            </div>
          )}
        </div>
      </SettingGroup>

      <SettingGroup
        label={translate("技能 · 已引用 {0} 个（启用 {1} 个）", { 0: importedCount, 1: enabledCount })}
        searchName="技能"
        className="mt-8"
        action={
          <div data-density="dense" className="flex flex-wrap items-center gap-1">
            <Button
              compact
              variant="ghost"
              onClick={openCreateSkillEditor}
            >
              <Plus size={12} />
              {translate("新建技能")}
            </Button>
            <IconButton
              onClick={() => void refreshSkills()}
              title={translate("重新扫描技能目录")}
              aria-label={translate("重新扫描技能目录")}
            >
              <RefreshIcon size={12} className={skillLoading ? 'animate-spin' : ''} />
            </IconButton>
            <Button
              compact
              variant="ghost"
              onClick={() => void addSkillDirectory()}
            >
              <FolderPlus size={12} />
              {translate("添加目录")}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 border-b border-[var(--border-hairline)] py-4">
          <p className="ui-help-text text-[var(--ink-secondary)]">{translate("可在应用内新建和编辑 GGTerm2 本地技能；同时自动扫描 Codex、Claude、Agents、Cursor、OpenCode 的 skills 目录，外部技能按原路径实时读取。")}</p>

          {settings.skillDirectories.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {settings.skillDirectories.map((directory) => (
                <span
                  key={directory}
                  className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] py-1 pl-2.5 pr-1 ui-metadata text-[var(--ink-secondary)]"
                  title={directory}
                >
                  <span className="max-w-[280px] truncate font-mono">{directory}</span>
                  <button
                    type="button"
                    onClick={() => void removeSkillDirectory(directory)}
                    aria-label={translate("移除目录 {0}", { 0: directory })}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <CloseIcon size={9} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {skillScan && skillScan.roots.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {skillScan.roots.map((root) => {
                const selected = activeSkillRootFilter === root.path
                return (
                  <button
                    key={root.path}
                    type="button"
                    aria-pressed={selected}
                    title={translate("{0} · 点击筛选，再次点击取消", { 0: root.path })}
                    onClick={() =>
                      setSkillRootFilter((current) =>
                        current === root.path ? null : root.path
                      )
                    }
                    className={`inline-flex max-w-full [overflow-wrap:anywhere] items-center gap-1 rounded-md border px-1.5 py-0.5 ui-action-label transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                        : root.exists
                          ? 'border-transparent bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                          : 'border-dashed border-[var(--border-hairline)] text-[var(--ink-secondary)]/70 hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {root.label}
                    <span className="ui-count font-mono">
                      {root.exists ? root.skillCount : '—'}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {skillError && <SettingNotice>{skillError}</SettingNotice>}

          {skillLoading && !skillScan ? (
            <div className="flex items-center gap-2 py-4 ui-status-label text-[var(--ink-secondary)]">
              <RefreshCw size={13} className="animate-spin" />{translate("正在扫描技能目录…")}</div>
          ) : skillScan && skillScan.skills.length === 0 ? (
            <ExtensionEmpty>{translate("还没有技能。点击“新建技能”创建本地技能，或通过“添加目录”引用已有技能目录。")}</ExtensionEmpty>
          ) : activeSkillRootFilter && visibleSkills.length === 0 ? (
            <ExtensionEmpty>
              <span>{translate("该分类下暂无可用技能。")}</span>
              <Button
                compact
                variant="ghost"
                onClick={() => setSkillRootFilter(null)}
              >
                {translate("查看全部技能")}
              </Button>
            </ExtensionEmpty>
          ) : (
            <div className="space-y-2">
              {visibleSkills.map((skill) => {
                const busy = skillBusyPath === skill.path
                return (
                  <ExtensionItem
                    key={skill.id}
                    name={skill.name}
                    source={skill.sourceLabel}
                    location={skill.path}
                    description={skill.description}
                    enabled={skill.imported && skill.enabled}
                  >
                    <ExtensionActions
                      kind="skill"
                      name={skill.name}
                      disabled={busy}
                      onEdit={skill.managed ? () => void openEditSkillEditor(skill) : undefined}
                      controls={skill.imported ? {
                        enabled: skill.enabled,
                        onToggle: enabled => void updateSkillReference(skill.path, { enabled }),
                        onRemove: () => void updateSkillReference(skill.path, { remove: true })
                      } : {
                        onImport: () => void updateSkillReference(skill.path, { enabled: true })
                      }}
                    />
                  </ExtensionItem>
                )
              })}
            </div>
          )}
        </div>
      </SettingGroup>
      {skillEditor && (
        <Modal
          open
          onClose={closeSkillEditor}
          sectioned
          dismissible={!skillEditorBusy}
          title={skillEditor.mode === 'edit' ? translate("编辑本地技能") : translate("新建本地技能")}
          titleAside={skillEditor.path && (
            <div className="ui-metadata mt-1 w-full truncate font-mono text-[var(--ink-secondary)]" title={skillEditor.path}>
              {skillEditor.path}
            </div>
          )}
          closeLabel={translate("关闭技能编辑器")}
          footer={
            <>
              {skillEditorError && <SettingNotice>{skillEditorError}</SettingNotice>}
              <Button compact variant="ghost" disabled={skillEditorBusy} onClick={closeSkillEditor}>
                {translate("取消")}
              </Button>
              <Button compact variant="primary" loading={skillEditorBusy} onClick={() => void commitSkillEditor()}>
                {skillEditorBusy ? translate("保存中…") : translate("保存技能")}
              </Button>
            </>
          }
          overlayClassName="backdrop-blur-[2px]"
          className="flex max-h-[min(88vh,760px)] max-w-[760px] flex-col overflow-clip"
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="space-y-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("技能名称")}</span>
                  <input
                    autoFocus
                    value={skillEditor.name}
                    onChange={(event) =>
                      setSkillEditor((prev) =>
                        prev ? { ...prev, name: event.target.value } : prev
                      )
                    }
                    placeholder={translate("例如 日志排查")}
                    className={EDITOR_INPUT}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("描述（用于判断何时启用）")}</span>
                  <input
                    value={skillEditor.description}
                    onChange={(event) =>
                      setSkillEditor((prev) =>
                        prev ? { ...prev, description: event.target.value } : prev
                      )
                    }
                    placeholder={translate("一句话说明技能用途")}
                    className={EDITOR_INPUT}
                  />
                </label>
              </div>
              <label className="block">
                <span className="mb-1 block ui-field-label text-[var(--ink-secondary)]">{translate("SKILL.md 内容")}</span>
                <textarea
                  value={skillEditor.content}
                  onChange={(event) =>
                    setSkillEditor((prev) =>
                      prev ? { ...prev, content: event.target.value } : prev
                    )
                  }
                  rows={16}
                  spellCheck={false}
                  placeholder={translate("# 技能说明\n\n当用户需要……时，按以下步骤执行：\n\n1. ...")}
                  className={`min-h-[320px] ${EDITOR_TEXTAREA}`}
                />
              </label>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

function enabledLabel(enabled: boolean): string {
  return enabled ? translate("停用") : translate("启用")
}
