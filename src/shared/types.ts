import type { AppLanguage } from './i18n'
export type { AppLanguage } from './i18n'

export type ThemeMode = 'light' | 'dark' | 'system'

export type ThemePreset = 'default' | 'graphite' | 'warm' | 'ocean'

export type AccentColor = 'blue' | 'violet' | 'emerald' | 'amber' | 'rose' | 'custom'

export type FontFamily = 'system' | 'humanist' | 'serif' | 'mono'

export type FontSizeScale = 'small' | 'standard' | 'large'

export type SendShortcut = 'enter' | 'mod-enter'

export type AutoArchiveDays = 0 | 30 | 60 | 90

export type ApprovalPolicy = 'readonly-auto' | 'confirm-all' | 'full-auto'

export type PrimaryNavKey = 'chat' | 'hosts' | 'tasks' | 'audit'

export type ScheduledTaskSchedule =
  | { kind: 'once'; at: number; timezone: string }
  | { kind: 'interval'; everyMinutes: number; timezone: string }
  | { kind: 'daily'; time: string; timezone: string }
  | { kind: 'weekdays'; time: string; timezone: string }
  | { kind: 'weekly'; time: string; weekdays: number[]; timezone: string }
  | { kind: 'monthly'; time: string; dayOfMonth: number; timezone: string }

export type ScheduledTaskNotification = 'important' | 'always' | 'never'

export type ScheduledTaskRunStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface ScheduledTask {
  id: string
  name: string
  prompt: string
  enabled: boolean
  schedule: ScheduledTaskSchedule
  projectId: string | null
  hostIds: string[]
  localDirs: string[]
  localFiles: string[]
  approvalPolicy: ApprovalPolicy
  modelId: string
  reasoningEffort: ReasoningEffort
  runOnThisComputer: boolean
  newThreadEachRun: boolean
  notification: ScheduledTaskNotification
  createdAt: number
  updatedAt: number
  nextRunAt: number | null
  lastRunAt: number | null
  lastRunThreadId: string | null
  lastRunStatus: ScheduledTaskRunStatus
  lastRunError?: string
}

export type DrawerTabKind =
  | 'new-tab'
  | 'browser'
  | 'subagents'
  | 'terminal'
  | 'files'
  | 'audit'
  | 'metrics'
  | 'port-forward'
  | 'background-tasks'

export type PortForwardDirection = 'local' | 'remote'
export type PortForwardStatus = 'starting' | 'active' | 'stopped' | 'error'

export interface PortForwardRecord {
  id: string
  name?: string
  direction: PortForwardDirection
  hostId: string
  hostAlias: string
  bindAddress: string
  bindPort: number
  targetHost: string
  targetPort: number
  status: PortForwardStatus
  error?: string
  createdAt: number
  startedAt?: number
}

export interface PortForwardHop {
  hostId: string
  addressId: string
  accountId: string
}

export interface PortForwardPersistedRule {
  id: string
  name?: string
  direction: PortForwardDirection
  hostId: string
  hostAlias: string
  bindAddress: string
  bindPort: number
  targetHost: string
  targetPort: number
  addressId?: string
  accountId?: string
  jumpChainId?: string
  /** Undefined on older rules. Null marks an unreadable saved route. */
  hopTargets?: PortForwardHop[] | null
  direct?: boolean
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export type ViewLoadState = 'ready' | 'loading' | 'error'

export interface HostFolder {
  id: string
  name: string
  parentId: string | null
  createdAt: number
  updatedAt: number
}

export interface HostAccount {
  id: string
  label?: string
  username: string
  authMethod: 'key' | 'password'
  password?: string
  privateKeyPath?: string
  privateKey?: string
  isDefault: boolean
}

export interface HostAddress {
  id: string
  label?: string
  hostname: string
  port: number
  isDefault: boolean
}

/** Non-secret asset identity captured when the operation is prepared. */
export interface HostLocation {
  folderPath: string
  hostname: string
  port: number
}

export interface JumpChain {
  id: string
  name: string
  addressId: string
  hopHostIds: string[]
  isDefault?: boolean
}

export type HostDefaultConnectionMode = 'direct' | 'jump'

export interface HostRecord {
  id: string
  alias: string
  hostname: string
  port: number
  username: string
  folderId: string | null
  notes?: string
  authMethod: 'key' | 'password'
  accounts?: HostAccount[]
  addresses?: HostAddress[]
  jumpChains?: JumpChain[]
  defaultConnectionMode?: HostDefaultConnectionMode
  isPinned: boolean
  activeSubAgentCount: number
  lastUsedAt: number
  createdAt: number
  updatedAt: number
}

export interface ResourceScope {
  localDirs: string[]
  localFiles: string[]
  hostIds: string[]
  hostAccountScope?: Record<string, string[]>
}

export interface ProjectCustomCommand {
  id: string
  command: string
  description?: string
  prompt: string
}

export interface ProjectRecord extends ResourceScope {
  id: string
  name: string
  prompt?: string
  customCommands?: ProjectCustomCommand[]
  isPinned: boolean
  isArchived?: boolean
  activeSubAgentCount: number
  createdAt: number
  updatedAt: number
}

interface ModelSelectionSnapshot {
  id: string
  label: string
  effort: ReasoningEffort
}

export interface ModelSelectionChange {
  after: number
  createdAt: number
  from: ModelSelectionSnapshot
  to: ModelSelectionSnapshot
}

export interface ThreadRecord extends ResourceScope {
  modelChanges?: ModelSelectionChange[]
  id: string
  title: string
  projectId: string | null
  modelId?: string
  reasoningEffort?: ReasoningEffort
  isPinned: boolean
  isUnread?: boolean
  isArchived?: boolean
  archivedAt?: number
  archiveReason?: string
  deletedAt?: number
  storageBytes?: number
  lastAccessedAt?: number
  activeSubAgentCount: number
  createdAt: number
  updatedAt: number
}

export interface ThreadProjectScopeState {
  projectId: string | null
  projectName?: string
  promptHash?: string
}

export type ResourceAuthorizationKind = 'host' | 'directory' | 'file'

export type ResourceAuthorizationSource =
  | 'granted'
  | 'temporary'
  | 'jump-dependency'
  | 'session-temp'

export interface SessionResourceAuthorization {
  threadId: string
  kind: ResourceAuthorizationKind
  resourceId: string
  source: ResourceAuthorizationSource
  expiresAt?: number
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed'

export type CommandOutputStream = 'stdout' | 'stderr'

export type CommandOutputListener = (stream: CommandOutputStream, text: string) => void

export interface ImageAttachmentInput {
  data: string
  mediaType: string
  name?: string
}

export interface UserChoiceOption {
  id: string
  label: string
  description?: string
  recommended?: boolean
}

export interface PendingMessage {
  id: string
  mode: 'steer' | 'queue' | 'paused'
  content: string
  imageCount: number
}

export type PendingMessageAction = 'remove' | 'resend' | 'send-now' | 'edit'

export type TopologyNodeKind =
  | 'internet'
  | 'cloud'
  | 'network'
  | 'gateway'
  | 'router'
  | 'firewall'
  | 'switch'
  | 'load-balancer'
  | 'server'
  | 'host'
  | 'database'
  | 'storage'
  | 'service'
  | 'client'
  | 'container'
  | 'custom'

export type TopologyStatus = 'neutral' | 'active' | 'success' | 'warning' | 'error'

export type TopologyGroupTone = 'neutral' | 'blue' | 'green' | 'amber' | 'red' | 'purple'

export interface TopologyNode {
  id: string
  label: string
  kind?: TopologyNodeKind
  detail?: string
  status?: TopologyStatus
  group?: string
  layer?: number
}

export interface TopologyEdge {
  id?: string
  from: string
  to: string
  label?: string
  direction?: 'forward' | 'both' | 'none'
  style?: 'solid' | 'dashed' | 'dotted'
  status?: TopologyStatus
}

export interface TopologyGroup {
  id: string
  label: string
  tone?: TopologyGroupTone
}

export type ChartKind = 'line' | 'area' | 'bar' | 'pie' | 'doughnut'

export type ChartColorTone =
  | 'blue'
  | 'green'
  | 'amber'
  | 'red'
  | 'purple'
  | 'cyan'
  | 'pink'
  | 'slate'

export interface ChartSeries {
  name: string
  values: number[]
  tone?: ChartColorTone
}

export interface ChartSlice {
  label: string
  value: number
  tone?: ChartColorTone
}

export type MessagePart =
  | {
      id: string
      type: 'steering'
      text: string
      images?: ImageAttachmentInput[]
    }
  | {
      id: string
      type: 'text'
      text: string
    }
  | {
      id: string
      type: 'image'
      data: string
      mediaType: string
      name?: string
    }
  | {
      id: string
      type: 'reasoning'
      text: string
      isComplete: boolean
    }
  | {
      id: string
      type: 'subagent-summary'
      runIds: string[]
      totalCount: number
      runningCount: number
      label: string
    }
  | {
      id: string
      type: 'approval-request'
      toolCallId: string
      toolName?: string
      hostId: string
      hostAlias: string
      hostLocation?: HostLocation
      command: string
      summary?: string
      reason: string
      status: ApprovalStatus
      resultSummary?: string
      startedAt?: number
      liveOutput?: string
      execSessionId?: string
      exitCode?: number | null
      tty?: boolean
      background?: boolean
    }
  | {
      id: string
      type: 'user-choice-request'
      hostTargetChoice?: boolean
      toolCallId: string
      title?: string
      question: string
      options: UserChoiceOption[]
      allowOther: boolean
      otherLabel?: string
      status: 'pending' | 'answered' | 'cancelled'
      selectedOptionId?: string
      answer?: string
      isCustom?: boolean
      answeredAt?: number
    }
  | {
      id: string
      type: 'secret-request'
      toolCallId: string
      title?: string
      question: string
      purpose?: 'ssh_password' | 'generic'
      hostId?: string
      hostAlias?: string
      username?: string
      status: 'pending' | 'provided' | 'cancelled' | 'expired'
      requestedAt?: number
      settledAt?: number
    }
  | {
      id: string
      type: 'execution-badge'
      toolCallId?: string
      toolName?: string
      hostId?: string
      hostAlias: string
      hostLocation?: HostLocation
      command: string
      summary?: string
      status: 'running' | 'completed' | 'failed' | 'cancelled'
      resultSummary?: string
      startedAt?: number
      liveOutput?: string
      execSessionId?: string
      exitCode?: number | null
      background?: boolean
    }
  | {
      id: string
      type: 'context-compaction'
      status: 'running' | 'completed' | 'failed' | 'stopped'
      manual?: boolean
      summary?: string
      beforeTokens?: number
      afterTokens?: number
      compactedMessageCount?: number
      error?: string
    }
  | {
      id: string
      type: 'topology'
      toolCallId?: string
      diagramId?: string
      title?: string
      caption?: string
      nodes: TopologyNode[]
      edges: TopologyEdge[]
      groups?: TopologyGroup[]
      updatedAt?: number
    }
  | {
      id: string
      type: 'chart'
      toolCallId?: string
      chartId?: string
      title?: string
      caption?: string
      kind: Exclude<ChartKind, 'pie' | 'doughnut'>
      unit?: string
      categories: string[]
      series: ChartSeries[]
      stacked?: boolean
      updatedAt?: number
    }
  | {
      id: string
      type: 'chart'
      toolCallId?: string
      chartId?: string
      title?: string
      caption?: string
      kind: Extract<ChartKind, 'pie' | 'doughnut'>
      unit?: string
      slices: ChartSlice[]
      updatedAt?: number
    }

export interface ChatMessage {
  id: string
  threadId: string
  role: 'user' | 'assistant'
  parts: MessagePart[]
  createdAt: number
  completedAt?: number
  isStreaming?: boolean
  /** Current run only, included in turn updates and bootstrap without persisting in history. */
  approvalPolicy?: ApprovalPolicy
  status?: 'completed' | 'failed'
}

export interface SubAgentStep {
  id: string
  label: string
  status: 'done' | 'running' | 'waiting' | 'paused'
  trace?: SubAgentStepTrace
}

export type SubAgentStepTrace =
  | {
      kind: 'execution'
      part: Extract<MessagePart, { type: 'execution-badge' }>
    }
  | {
      kind: 'approval'
      part: Extract<MessagePart, { type: 'approval-request' }>
    }

export interface SubAgentMessage {
  id: string
  from: 'parent' | 'subagent' | 'user'
  kind: 'task' | 'instruction' | 'progress' | 'question' | 'result'
  content: string
  createdAt: number
}

export interface SubAgentRun {
  id: string
  threadId: string
  /** Absent on legacy runs. Manual continuation must not inherit wider global defaults. */
  parentMessageId?: string
  approvalPolicy?: ApprovalPolicy
  allowLocalExecution?: boolean
  title: string
  role?: string
  hostId: string
  hostAlias: string
  modelId?: string
  modelLabel?: string
  status: 'running' | 'waiting-approval' | 'completed' | 'paused' | 'failed'
  steps: SubAgentStep[]
  resultSummary?: string
  messages?: SubAgentMessage[]
  startedAt: number
  updatedAt: number
}

export interface AuditLogEntry {
  id: string
  threadId: string | null
  messageId?: string
  toolCallId?: string
  hostId: string
  hostAlias: string
  timestamp: string
  command: string
  summary: string
  category: 'readonly' | 'mutation'
  status: 'completed' | 'pending' | 'running' | 'rejected' | 'failed' | 'cancelled'
  /** Structured ID for a background exec session, when one was created. */
  sessionId?: string
  outputPreview?: string
  /** Full output text. Persisted compressed in SQLite and stripped before list IPC. */
  output?: string
  /** Pre-compressed full output for SQLite persistence only. */
  outputCompressed?: Uint8Array
  /** Uncompressed character count of the full output. */
  outputSize?: number
  durationMs?: number
  /** Process exit code once a command has finished; null while running or unknown. */
  exitCode?: number | null
}

export interface HostDiskPartition {
  mount: string
  device?: string
  usedGB: number
  totalGB: number
  percent: number
}

export interface HostNetworkInterface {
  name: string
  addresses: string[]
}

export interface HostGpuProcess {
  pid: number
  name: string
  memoryMB: number
  gpuIndex?: number
}

export interface HostGpuDevice {
  index: number
  uuid?: string
  name: string
  driver?: string
  utilizationPercent: number | null
  memoryUsedMB: number | null
  memoryTotalMB: number | null
  memoryPercent?: number
  temperatureC?: number
  powerW?: number
  powerLimitW?: number
  fanPercent?: number
  processes: HostGpuProcess[]
}

export type HostMetricSeries = Array<number | null>

export interface HostMetricSnapshot {
  hostId: string
  hostAlias: string
  hostname: string
  updatedAt: string
  cpuPercent: number
  cpuCoreCount?: number
  cpuCores?: number[]
  memoryPercent: number
  memoryTotalMB?: number
  memoryUsedMB?: number
  memoryCachedMB?: number
  memoryFreeMB?: number
  memoryUsedPercent?: number
  memoryCachedPercent?: number
  diskPercent: number
  diskPartitions?: HostDiskPartition[]
  networkMBps: number
  diskReadMBps?: number
  diskWriteMBps?: number
  gpuName?: string
  gpuPercent?: number
  gpuMemoryPercent?: number
  gpuMemoryUsedMB?: number
  gpuMemoryTotalMB?: number
  gpuTempC?: number
  gpuPowerW?: number
  gpuDevices?: HostGpuDevice[]
  gpuProcesses?: HostGpuProcess[]
  networkRxMBps?: number
  networkTxMBps?: number
  networkInterfaces?: HostNetworkInterface[]
  loadAverage?: [number, number, number]
  uptime?: string
  ipAddresses?: string[]
  timezone?: string
  kernel?: string
  osName?: string
  arch?: string
  cpuSeries: HostMetricSeries
  memorySeries: HostMetricSeries
  networkRxSeries?: HostMetricSeries
  networkTxSeries?: HostMetricSeries
  diskReadSeries?: HostMetricSeries
  diskWriteSeries?: HostMetricSeries
}

export type ContextWindowSource =
  | 'api'
  | 'models.dev'
  | 'preset'
  | 'manual'
  | 'default'
  | 'unknown'

export type ReasoningEffortSource = 'api' | 'models.dev' | 'unknown'

export type ReasoningEffort = string

export interface ModelPreset {
  id: string
  label: string
  providerName: string
  baseURL: string
  modelId: string
  contextWindow: number
  contextWindowSource?: ContextWindowSource
  reasoningEfforts?: ReasoningEffort[]
  reasoningEffortSource?: ReasoningEffortSource
}

export interface DiscoverModelsInput {
  apiBaseURL: string
  apiKey?: string
}

export interface ModelDiscoveryResult {
  ok: boolean
  models: ModelPreset[]
  baseURL?: string
  error?: string
  catalogUsed?: boolean
  catalogError?: string
}

export type McpTransport = 'http' | 'sse' | 'stdio'

export interface McpServerConfig {
  id: string
  name: string
  enabled: boolean
  transport: McpTransport
  url?: string
  headers?: Record<string, string>
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export interface McpGatewayConfig {
  enabled: boolean
  host: string
  port: number
  authToken: string
}

export interface McpGatewayStatus {
  running: boolean
  host: string
  port: number
  url?: string
  urls?: string[]
  lanAddresses?: string[]
  error?: string
  sessions?: number
}

export interface McpServerConnectionTestResult {
  ok: boolean
  tools?: Array<{
    name: string
    description?: string
    readOnly?: boolean
  }>
  serverInfo?: {
    name: string
    version?: string
  }
  error?: string
}

export type SkillSourceKind =
  | 'codex'
  | 'claude'
  | 'agents'
  | 'cursor'
  | 'opencode'
  | 'ggterm'
  | 'builtin'
  | 'custom'
  | 'imported'

export interface SkillReference {
  path: string
  enabled: boolean
}

export interface SkillDescriptor {
  id: string
  name: string
  description: string
  path: string
  filePath: string
  rootPath: string
  source: SkillSourceKind
  sourceLabel: string
  imported: boolean
  enabled: boolean
  managed: boolean
}

export interface SkillCreateInput {
  name: string
  description: string
  content: string
}

export interface SkillUpdateInput extends SkillCreateInput {
  path: string
}

export interface SkillEditResult {
  ok: boolean
  path?: string
  name?: string
  description?: string
  content?: string
  error?: string
}

export interface SkillMutationResult {
  ok: boolean
  path?: string
  error?: string
}

export interface SkillScanRoot {
  path: string
  label: string
  source: SkillSourceKind
  exists: boolean
  skillCount: number
}

export interface SkillScanResult {
  ok: boolean
  skills: SkillDescriptor[]
  roots: SkillScanRoot[]
  error?: string
}

export interface AppSettings {
  language: AppLanguage
  theme: ThemeMode
  themePreset: ThemePreset
  accentColor: AccentColor
  customAccentColor: string
  fontFamily: FontFamily
  fontSize: FontSizeScale
  reduceMotion: boolean
  rgbEffects: boolean
  defaultApprovalPolicy: ApprovalPolicy
  commandBlacklist: string[]
  selectedModelId: string
  contextWindow: number
  contextWindowSource: ContextWindowSource
  reasoningEffort: ReasoningEffort
  apiBaseURL: string
  apiKeyConfigured: boolean
  discoveredModels: ModelPreset[]
  sendShortcut: SendShortcut
  spellCheck: boolean
  showContextUsage: boolean
  autoArchiveInactiveDays: AutoArchiveDays
  browserPasswordDisabledOrigins: string[]
  mcpClients: McpServerConfig[]
  mcpGateway: McpGatewayConfig
  skills: SkillReference[]
  skillDirectories: string[]
  builtinSkillsVersion?: number
  scheduledTasks: ScheduledTask[]
}

export interface DrawerTab {
  id: string
  kind: DrawerTabKind
  title: string
  hostId?: string
  subAgentId?: string
  url?: string
  faviconUrl?: string
  terminalMode?: 'local' | 'remote' | 'readonly'
  execSessionId?: string
  requestId?: string
}

export interface BackgroundTaskSummary {
  sessionId: string
  threadId: string
  kind: 'local' | 'remote'
  hostId?: string
  hostAlias: string
  command: string
  label?: string
  cwd?: string
  tty: boolean
  state: 'running' | 'exited' | 'start_failed' | 'terminated' | 'failed' | 'unknown'
  exitCode?: number | null
  createdAt: number
  lastActivityAt: number
}

export interface InteractiveShellSessionSummary {
  sessionId: string
  threadId?: string
  kind: 'local' | 'remote'
  hostId?: string
  hostAlias: string
  command: string
  cwd?: string
  label?: string
  tty: boolean
  running: boolean
  exitCode?: number | null
  createdAt: number
  lastActivityAt: number
}

export interface StreamCoalescedChunk {
  threadId: string
  messageId: string
  partId: string
  kind: 'text-delta' | 'reasoning-delta'
  delta: string
}

export interface StreamPartUpdate {
  threadId: string
  messageId: string
  part: MessagePart
}

export interface StreamDoneEvent {
  threadId: string
  messageId: string
  completedAt?: number
  status?: ChatMessage['status']
}

export interface BootstrapPayload {
  projects: ProjectRecord[]
  hosts: HostRecord[]
  folders: HostFolder[]
  threads: ThreadRecord[]
  messagesByThread: Record<string, ChatMessage[]>
  pendingByThread?: Record<string, PendingMessage[]>
  subAgents: SubAgentRun[]
  auditLogs: AuditLogEntry[]
  resourceAuthorizations: SessionResourceAuthorization[]
  metricsByHost: Record<string, HostMetricSnapshot>
  settings: AppSettings
  models: ModelPreset[]
}
