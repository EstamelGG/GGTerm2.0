import type { LocalTextFormat } from './local-file-format'
import type { ComposerMode } from './composer-directives'
import type { BrowserShortcutEvent } from './browser-shortcuts'
import type {
  BrowserCredential,
  BrowserCredentialDeleteResult,
  BrowserCredentialMutationResult,
  SaveBrowserCredentialInput
} from './browser-credentials'
import type { AiDebugRound, AiDebugRoundSummary } from './ai-debug'
export type { AiDebugRound, AiDebugRoundSummary } from './ai-debug'
export type {
  BrowserCredential,
  BrowserCredentialDeleteResult,
  BrowserCredentialMutationResult,
  SaveBrowserCredentialInput
} from './browser-credentials'
import type { SshFailureDetail } from './ssh-errors'
import type {
  AppUpdateCheckOptions,
  AppUpdateInstallResult,
  AppUpdateState
} from './update'
import type {
  AppSettings,
  ApprovalPolicy,
  AuditLogEntry,
  BackgroundTaskSummary,
  BootstrapPayload,
  ChatMessage,
  DiscoverModelsInput,
  HostAccount,
  HostAddress,
  HostDefaultConnectionMode,
  HostFolder,
  HostMetricSnapshot,
  HostRecord,
  ImageAttachmentInput,
  InteractiveShellSessionSummary,
  JumpChain,
  McpGatewayStatus,
  McpServerConfig,
  McpServerConnectionTestResult,
  ModelDiscoveryResult,
  PortForwardRecord,
  ProjectCustomCommand,
  ProjectRecord,
  PendingMessage,
  PendingMessageAction,
  ReasoningEffort,
  ResourceScope,
  SkillScanResult,
  SkillCreateInput,
  SkillEditResult,
  SkillMutationResult,
  SkillUpdateInput,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
  ScheduledTask,
  SubAgentRun,
  ThemeMode,
  ModelSelectionChange,
  ThreadRecord
} from './types'

export const IPC_CHANNELS = {
  APP_BOOTSTRAP: 'ggterm:app:bootstrap',
  WORKSPACE_CHANGES: 'ggterm:app:workspace-changes',
  APP_MENU_ACTION: 'ggterm:app:menu-action',
  APP_UPDATE_GET_STATE: 'ggterm:app-update:get-state',
  APP_UPDATE_CHECK: 'ggterm:app-update:check',
  APP_UPDATE_DOWNLOAD: 'ggterm:app-update:download',
  APP_UPDATE_INSTALL: 'ggterm:app-update:install',
  APP_UPDATE_STATE: 'ggterm:app-update:state',
  CONTEXT_USAGE_GET: 'ggterm:context:usage-get',
  SETTINGS_UPDATE: 'ggterm:settings:update',
  SETTINGS_GET_API_KEY: 'ggterm:settings:get-api-key',
  MODELS_DISCOVER: 'ggterm:models:discover',
  SKILLS_SCAN: 'ggterm:skills:scan',
  SKILL_CREATE: 'ggterm:skills:create',
  SKILL_UPDATE: 'ggterm:skills:update',
  SKILL_READ: 'ggterm:skills:read',
  MCP_SERVER_TEST: 'ggterm:mcp:test-server',
  MCP_SERVER_TOOLS: 'ggterm:mcp:server-tools',
  MCP_GATEWAY_STATUS: 'ggterm:mcp:gateway-status',
  PROJECT_CREATE: 'ggterm:project:create',
  PROJECT_UPDATE: 'ggterm:project:update',
  PROJECT_DELETE: 'ggterm:project:delete',
  PROJECT_TOGGLE_PIN: 'ggterm:project:toggle-pin',
  PROJECT_SET_ARCHIVED: 'ggterm:project:set-archived',
  DIALOG_PICK_DIRECTORY: 'ggterm:dialog:pick-directory',
  DIALOG_PICK_FILES: 'ggterm:dialog:pick-files',
  HOST_CREATE: 'ggterm:host:create',
  HOST_UPDATE: 'ggterm:host:update',
  HOST_MOVE_TO_FOLDER: 'ggterm:host:move-to-folder',
  HOST_DELETE: 'ggterm:host:delete',
  HOST_TOGGLE_PIN: 'ggterm:host:toggle-pin',
  HOST_TOUCH: 'ggterm:host:touch',
  HOST_ASSETS_EXPORT: 'ggterm:host-assets:export',
  HOST_ASSETS_PICK_ENCRYPTED: 'ggterm:host-assets:pick-encrypted',
  HOST_ASSETS_ACCEPT_DROPPED: 'ggterm:host-assets:accept-dropped',
  HOST_ASSETS_IMPORT_ENCRYPTED: 'ggterm:host-assets:import-encrypted',
  HOST_TEST_CONNECTION: 'ggterm:host:test-connection',
  HOST_METRICS_SAMPLE: 'ggterm:host:metrics-sample',
  HOST_METRICS_CLEAR: 'ggterm:host:metrics-clear',
  FOLDER_CREATE: 'ggterm:folder:create',
  FOLDER_DELETE: 'ggterm:folder:delete',
  THREAD_CREATE: 'ggterm:thread:create',
  THREAD_UPDATE: 'ggterm:thread:update',
  THREAD_TITLE_UPDATED: 'ggterm:thread:title-updated',
  THREAD_FORK: 'ggterm:thread:fork',
  THREAD_EXPORT: 'ggterm:thread:export',
  THREAD_EXPORT_CANCEL: 'ggterm:thread:export-cancel',
  THREAD_DELETE: 'ggterm:thread:delete',
  THREAD_MOVE_TO_PROJECT: 'ggterm:thread:move-to-project',
  THREAD_SEND_MESSAGE: 'ggterm:thread:send-message',
  THREAD_EDIT_AND_RESEND: 'ggterm:thread:edit-and-resend',
  THREAD_PENDING_ACTION: 'ggterm:thread:pending-action',
  THREAD_TURN_UPDATE: 'ggterm:thread:turn-update',
  THREAD_STOP_AGENT: 'ggterm:thread:stop-agent',
  SCHEDULED_TASKS_UPDATE: 'ggterm:scheduled-tasks:update',
  SCHEDULED_TASK_RUN: 'ggterm:scheduled-task:run',
  APPROVAL_DECIDE: 'ggterm:approval:decide',
  USER_CHOICE_RESPOND: 'ggterm:user-choice:respond',
  AGENT_APPROVAL_POLICY_UPDATE: 'ggterm:agent:approval-policy-update',
  SUBAGENT_TOGGLE_PAUSE: 'ggterm:subagent:toggle-pause',
  SUBAGENT_SEND_MESSAGE: 'ggterm:subagent:send-message',
  COMPOSER_PREDICT: 'ggterm:composer:predict',
  COMPOSER_PREDICT_CANCEL: 'ggterm:composer:predict-cancel',
  SECRET_RESPOND: 'ggterm:secret:respond',
  STREAM_DELTA: 'ggterm:stream:delta',
  STREAM_PART_UPDATE: 'ggterm:stream:part-update',
  STREAM_DONE: 'ggterm:stream:done',
  AUDIT_LOGS_LIST: 'ggterm:audit:logs-list',
  AUDIT_LOG_UPDATE: 'ggterm:audit:log-update',
  AUDIT_LOG_OUTPUT_GET: 'ggterm:audit:output-get',
  AUDIT_LOG_OUTPUT_SEARCH: 'ggterm:audit:output-search',
  AI_DEBUG_LIST: 'ggterm:ai-debug:list',
  AI_DEBUG_GET: 'ggterm:ai-debug:get',
  AI_DEBUG_CLEAR: 'ggterm:ai-debug:clear',
  SUBAGENT_UPDATE: 'ggterm:subagent:update',
  DATA_CHANGED: 'ggterm:data:changed',
  BROWSER_REGISTER_VIEW: 'ggterm:browser:register-view',
  BROWSER_UNREGISTER_VIEW: 'ggterm:browser:unregister-view',
  BROWSER_ACTIVATE_VIEW: 'ggterm:browser:activate-view',
  BROWSER_OPEN_REQUEST: 'ggterm:browser:open-request',
  BROWSER_REVEAL_REQUEST: 'ggterm:browser:reveal-request',
  BROWSER_AGENT_CONTROL: 'ggterm:browser:agent-control',
  BROWSER_RELEASE_AGENT_CONTROL: 'ggterm:browser:release-agent-control',
  BROWSER_DOWNLOADS_LIST: 'ggterm:browser:downloads-list',
  BROWSER_DOWNLOAD_UPDATE: 'ggterm:browser:download-update',
  BROWSER_ALLOW_CERTIFICATE: 'ggterm:browser:allow-certificate',
  BROWSER_SHORTCUT: 'ggterm:browser:shortcut',
  BROWSER_CREDENTIALS_LIST: 'ggterm:browser:credentials-list',
  BROWSER_CREDENTIALS_SAVE: 'ggterm:browser:credentials-save',
  BROWSER_CREDENTIALS_DELETE: 'ggterm:browser:credentials-delete',
  BROWSER_CLEAR_CACHE: 'ggterm:browser:clear-cache',
  LOCAL_OPEN_REQUEST: 'ggterm:local:open-request',
  SHELL_REMOTE_START: 'ggterm:shell:remote-start',
  SHELL_REMOTE_PROGRESS: 'ggterm:shell:remote-progress',
  SHELL_LOCAL_START: 'ggterm:shell:local-start',
  SHELL_WRITE: 'ggterm:shell:write',
  SHELL_READ: 'ggterm:shell:read',
  SHELL_LATENCY: 'ggterm:shell:latency',
  SHELL_CLOSE: 'ggterm:shell:close',
  SHELL_RESIZE: 'ggterm:shell:resize',
  PORT_FORWARD_LIST: 'ggterm:port-forward:list',
  PORT_FORWARD_CREATE: 'ggterm:port-forward:create',
  PORT_FORWARD_SET_ENABLED: 'ggterm:port-forward:set-enabled',
  PORT_FORWARD_RENAME: 'ggterm:port-forward:rename',
  PORT_FORWARD_CLOSE: 'ggterm:port-forward:close',
  PORT_FORWARD_UPDATE: 'ggterm:port-forward:update',
  EXEC_SESSION_VIEW_GET: 'ggterm:exec-session:view-get',
  INTERACTIVE_SESSIONS_LIST: 'ggterm:interactive-sessions:list',
  BACKGROUND_TASKS_LIST: 'ggterm:background-tasks:list',
  BACKGROUND_TASKS_UPDATE: 'ggterm:background-tasks:update',
  BACKGROUND_TASKS_STOP: 'ggterm:background-tasks:stop',
  WINDOW_MINIMIZE: 'ggterm:window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'ggterm:window:toggle-maximize',
  WINDOW_CLOSE: 'ggterm:window:close',
  WINDOW_OPEN_DEVTOOLS: 'ggterm:window:open-devtools',
  WINDOW_TOGGLE_FULLSCREEN: 'ggterm:window:toggle-fullscreen',
  WINDOW_IS_MAXIMIZED: 'ggterm:window:is-maximized',
  WINDOW_MAXIMIZED_CHANGED: 'ggterm:window:maximized-changed',
  APP_QUIT: 'ggterm:app:quit',
  EDIT_ACTION: 'ggterm:edit:action',
  FILE_LIST_DIRECTORY: 'ggterm:file:list-directory',
  FILE_INSPECT_PATHS: 'ggterm:file:inspect-paths',
  FILE_READ: 'ggterm:file:read',
  FILE_READ_REMOTE: 'ggterm:file:read-remote',
  FILE_WRITE: 'ggterm:file:write',
  FILE_OPEN_EXTERNAL: 'ggterm:file:open-external',
  FILE_REVEAL: 'ggterm:file:reveal',
  FILE_SESSION_TEMP_DIR: 'ggterm:file:session-temp-dir',
  URL_FETCH_TITLE: 'ggterm:url:fetch-title',
  THEME_NATIVE: 'ggterm:theme:native'
} as const

export type EditAction = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'select-all'

// Use 'threads' for changes that also invalidate other records (deletion, history edits).
export type ThreadChange =
  | { kind: 'threadMetadata'; threadId: string }
  | { kind: 'threadHistory'; threadId: string; includeProjects?: boolean }
export type WorkspaceChangeScope =
  | 'hosts' | 'folders' | 'projects' | 'threadMetadata' | 'mcp' | 'scheduledTasks'
  | ThreadChange
export type DataChangedScope = 'all' | 'threads' | WorkspaceChangeScope
export type WorkspaceChanges = Partial<Pick<BootstrapPayload,
  'hosts' | 'folders' | 'projects' | 'threads' | 'resourceAuthorizations'
>> & Partial<Pick<AppSettings, 'mcpClients' | 'scheduledTasks'>> & {
  // Omit patch grants when the same batch replaces all authorizations.
  threadPatch?: Pick<BootstrapPayload, 'threads'> & Partial<Pick<BootstrapPayload, 'resourceAuthorizations'>>
  changedHistories?: BootstrapPayload['messagesByThread']
}

export interface BrowserRegisterViewInput {
  tabId: string
  webContentsId: number
  sessionKey?: string
}

export interface BrowserRegisterViewResult {
  ok: boolean
  error?: string
  agentControl?: BrowserAgentControlState | null
}

export interface BrowserAgentControlState {
  locked: boolean
  label?: string
  threadId?: string
  messageId?: string
}

export interface BrowserAgentControlEvent extends BrowserAgentControlState {
  tabId: string
}

export type BrowserDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface BrowserDownloadEntry {
  id: string
  filename: string
  path: string
  url: string
  state: BrowserDownloadState
  receivedBytes: number
  totalBytes: number
  createdAt: number
  updatedAt: number
}

export interface BrowserOpenRequestEvent {
  requestId: string
  url: string
  sessionKey?: string
  reveal?: boolean
}

export interface BrowserRevealRequestEvent {
  tabId: string
  sessionKey?: string
  highlight?: boolean
}

export interface BrowserClearCacheResult {
  ok: boolean
  error?: string
}

export interface LocalOpenRequestEvent {
  path: string
  mode?: 'auto' | 'editor' | 'external'
}

export type ShellLaunchKind = 'auto' | 'powershell' | 'cmd' | 'bash' | 'sh'

export interface ShellRemoteStartInput {
  hostId: string
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
  attemptId?: string
  cwd?: string
  cols?: number
  rows?: number
  term?: string
}

export interface ShellLocalStartInput {
  cwd?: string
  shell?: ShellLaunchKind
  cols?: number
  rows?: number
}

export interface ShellStartResult {
  ok: boolean
  sessionId?: string
  label?: string
  error?: string
  failure?: SshFailureDetail
}

export type SshConnectPhase = 'tcp' | 'handshake' | 'authentication' | 'shell'

export interface ShellRemoteProgressEvent {
  phase?: SshConnectPhase
  hopAlias?: string
  attemptId: string
  hostId: string
  attempt: number
  totalAttempts: number
}

export interface ShellSessionInput {
  sessionId: string
  waitMs?: number
  maxChars?: number
}

export interface ShellLatencyResult {
  ok: boolean
  latencyMs?: number
  error?: string
}

export interface ShellWriteInput extends ShellSessionInput {
  data: string
}

export interface SubAgentUserMessageInput {
  runId: string
  message: string
}

export interface SubAgentUserMessageResult {
  ok: boolean
  run?: SubAgentRun
  error?: string
}

export interface ComposerPredictInput {
  threadId?: string
  subagentRunId?: string
  requestId?: string
}

export interface ComposerPredictCancelInput {
  requestId: string
}

export interface ComposerPredictResult {
  ok: boolean
  suggestion?: string
  error?: string
}

export interface ShellResizeInput {
  sessionId: string
  cols: number
  rows: number
}

export interface ShellSessionResult {
  ok: boolean
  sessionId?: string
  output?: string
  closed?: boolean
  error?: string
}

export interface CreatePortForwardInput {
  hostId: string
  name?: string
  direction: string
  bindAddress?: string
  bindPort: number
  targetHost: string
  targetPort: number
  addressId?: string
  accountId?: string
  jumpChainId?: string
  direct?: boolean
}

export interface PortForwardCreateResult {
  ok: boolean
  forward?: PortForwardRecord
  error?: string
  failure?: SshFailureDetail
}

export interface PortForwardCloseResult {
  ok: boolean
  error?: string
}

export type PortForwardUpdateEvent =
  | { type: 'upsert'; forward: PortForwardRecord }
  | { type: 'remove'; id: string }

export interface LocalFileEntry {
  name: string
  path: string
  isDirectory: boolean
  size?: number
  modifiedAt?: number
}

export interface ListLocalDirectoryResult {
  ok: boolean
  path?: string
  entries?: LocalFileEntry[]
  total?: number
  truncated?: boolean
  error?: string
}

export type InspectedLocalPathKind = 'file' | 'directory' | 'missing' | 'other'

export interface InspectedLocalPathEntry {
  input: string
  path: string
  kind: InspectedLocalPathKind
  error?: string
}

export interface InspectLocalPathsResult {
  ok: boolean
  entries: InspectedLocalPathEntry[]
  error?: string
}

export type LocalFileReadKind = 'text' | 'image' | 'pdf' | 'binary' | 'directory' | 'too-large'

export interface ReadLocalFileResult {
  ok: boolean
  path?: string
  kind?: LocalFileReadKind
  textFormat?: LocalTextFormat
  content?: string
  data?: ArrayBuffer
  mimeType?: string
  size?: number
  modifiedAt?: number
  error?: string
}

export interface ReadRemoteFileInput {
  hostId: string
  path: string
}

export interface ReadRemoteFileResult extends ReadLocalFileResult {
  hostId?: string
  hostAlias?: string
}

export interface WriteLocalFileResult {
  ok: boolean
  path?: string
  size?: number
  modifiedAt?: number
  error?: string
}

export interface OpenLocalPathResult {
  ok: boolean
  path?: string
  error?: string
}

export interface FetchUrlTitleResult {
  ok: boolean
  url: string
  title: string
}

export interface CreateProjectInput extends ResourceScope {
  name: string
  prompt?: string
  customCommands?: ProjectCustomCommand[]
}

export interface CreateThreadInput extends ResourceScope {
  initialModelChange?: ModelSelectionChange
  projectId?: string | null
  title?: string
  modelId?: string
  reasoningEffort?: ReasoningEffort
}

export interface CreateHostInput {
  alias: string
  hostname: string
  port: number
  username: string
  folderId?: string | null
  notes?: string
  authMethod: 'key' | 'password'
  accounts?: HostAccount[]
  addresses?: HostAddress[]
  jumpChains?: JumpChain[]
  defaultConnectionMode?: HostDefaultConnectionMode
}

export interface HostAssetsExportInput {
  password: string
}

export interface HostAssetsExportResult {
  ok: boolean
  canceled?: boolean
  error?: string
  filePath?: string
  hosts?: number
  folders?: number
  projects?: number
}

export type HostAssetsPickEncryptedResult =
  | { ok: true; filePath: string }
  | { ok: false; canceled?: boolean; error?: string }

export interface HostAssetsEncryptedImportInput {
  filePath: string
  password: string
}

export type HostAssetsEncryptedImportResult =
  | {
      ok: true
      importedHosts: number
      importedFolders: number
      importedProjects: number
      importedCredentialHosts: number
      warnings: string[]
    }
  | { ok: false; error: string }

export interface CreateFolderInput {
  name: string
  parentId: string | null
}

export interface MoveHostsToFolderInput {
  hostIds: string[]
  folderId: string | null
}

export interface MoveHostsToFolderResult {
  hosts: HostRecord[]
  folders: HostFolder[]
}

export interface TestConnectionHopInput {
  hostId?: string
  alias: string
  hostname: string
  port: number
  username: string
  authMethod: 'key' | 'password'
  password?: string
  privateKeyPath?: string
  privateKey?: string
}

export interface TestHostConnectionInput {
  target: TestConnectionHopInput
  hops?: TestConnectionHopInput[]
  timeoutMs?: number
}

export interface TestConnectionStepResult {
  index: number
  role: 'hop' | 'target'
  alias: string
  endpoint: string
  username: string
  ok: boolean
  latencyMs: number
  error?: string
  failure?: SshFailureDetail
}

export interface HostMetricsSampleResult {
  ok: boolean
  snapshot?: HostMetricSnapshot
  error?: string
}

export interface HostMetricsSampleInput {
  compact?: boolean
}

export interface TestHostConnectionResult {
  ok: boolean
  totalMs: number
  steps: TestConnectionStepResult[]
  summary: string
  failure?: SshFailureDetail
  isSimulated?: boolean
}

export interface UpdateThreadPatch {
  title?: string
  projectId?: string | null
  localDirs?: string[]
  localFiles?: string[]
  hostIds?: string[]
  hostAccountScope?: Record<string, string[]> | null
  modelId?: string
  reasoningEffort?: ReasoningEffort
  isPinned?: boolean
  isUnread?: boolean
  isArchived?: boolean
}

export type ThreadExportMode = 'share' | 'diagnostic'

export interface ThreadExportResult {
  ok: boolean
  canceled?: boolean
  filePath?: string
  bytes?: number
  messageCount?: number
  auditLogCount?: number
  subAgentCount?: number
  aiDebugRoundCount?: number
  error?: string
}

export interface MoveThreadsToProjectInput {
  threadIds: string[]
  projectId: string | null
}

export interface MoveThreadsToProjectResult {
  threads: ThreadRecord[]
  projects: ProjectRecord[]
}

export interface SendMessageInput extends ResourceScope {
  threadId: string
  content: string
  images?: ImageAttachmentInput[]
  approvalPolicy: ApprovalPolicy
  modelId: string
  reasoningEffort: ReasoningEffort
  activeModes?: ComposerMode[]
  mode?: 'steer' | 'queue'
  resume?: boolean
}

export interface TurnUpdate {
  threadId: string
  pending: PendingMessage[]
  started?: ChatMessage[]
}

export interface AbortAgentInput {
  threadId: string
}

export interface AgentAbortResult {
  ok: boolean
  error?: string
}

export interface SendMessageResult {
  userMessage: ChatMessage
  assistantMessage: ChatMessage
  resumed?: boolean
}

export type EditAndResendMessageInput = Omit<SendMessageInput, 'resume'> & {
  messageId: string
}

export interface EditAndResendMessageResult {
  thread: ThreadRecord
  messages: ChatMessage[]
  userMessage: ChatMessage
  assistantMessage: ChatMessage
}

export interface ApprovalDecisionInput {
  threadId: string
  messageId: string
  toolCallId: string
  decision: 'approve' | 'reject'
  rejectionReason?: string
}

export interface ApprovalDecisionResult {
  accepted: boolean
  status: 'approved' | 'rejected'
  summary: string
}

export interface UserChoiceResponsePayload {
  selectedOptionId?: string
  customText?: string
}

export interface UserChoiceResponseInput extends UserChoiceResponsePayload {
  threadId: string
  messageId: string
  toolCallId: string
}

export interface UserChoiceResponseResult {
  accepted: boolean
  status?: 'answered'
  answer?: string
  selectedOptionId?: string
  isCustom?: boolean
  error?: string
}

export interface SecretResponsePayload {
  value?: string
  cancelled?: boolean
}

export interface SecretResponseInput extends SecretResponsePayload {
  threadId: string
  messageId: string
  toolCallId: string
}

export interface SecretResponseResult {
  accepted: boolean
  status?: 'provided' | 'cancelled'
  error?: string
}

export interface UpdateAgentApprovalPolicyInput {
  threadId: string
  messageId: string
  approvalPolicy: ApprovalPolicy
}

export interface ExecSessionViewResult {
  ok: boolean
  sessionId?: string
  threadId?: string
  kind?: 'local' | 'remote'
  hostId?: string
  hostAlias?: string
  command?: string
  cwd?: string
  tty?: boolean
  backgroundTask?: boolean
  running?: boolean
  exitCode?: number | null
  createdAt?: number
  lastActivityAt?: number
  transcript?: string
  /** End offset. A non-contiguous response replaces the current terminal buffer. */
  offset?: number
  error?: string
}

export interface AuditLogOutputResult {
  ok: boolean
  output?: string
  error?: string
  truncated?: boolean
}

export interface AuditLogListQuery {
  limit?: number
  offset?: number
  hostId?: string
  threadId?: string
  category?: AuditLogEntry['category']
  query?: string
}

export interface AuditLogListResult {
  ok: boolean
  entries: AuditLogEntry[]
  total: number
  error?: string
}

export interface AuditLogOutputSearchInput {
  query: string
  entryIds?: string[]
  hostId?: string
  threadId?: string
  category?: AuditLogEntry['category']
}

export interface AuditLogOutputSearchResult {
  ok: boolean
  ids: string[]
  error?: string
}

export type AppMenuAction =
  | 'new-chat'
  | 'new-project'
  | 'open-settings'
  | 'check-updates'
  | 'toggle-sidebar'
  | 'toggle-drawer'
  | 'toggle-theme'
  | 'about'

export interface DeleteProjectResult {
  deleted: boolean
  reason?: 'not-found' | 'not-empty'
}

export interface ContextUsageQuery {
  threadId?: string | null
  approvalPolicy?: ApprovalPolicy
  localDirs?: string[]
  localFiles?: string[]
  hostIds?: string[]
}

export interface ContextUsageProfile {
  systemPromptTokens: number
  toolDefinitionTokens: number
  historySummaryTokens: number
  compactedMessageIds: string[]
}

export interface GetStoredApiKeyResult {
  ok: boolean
  apiKey?: string
  error?: string
}

export interface GGTermBridgeAPI {
  bootstrap: () => Promise<BootstrapPayload>
  getWorkspaceChanges: (scopes: WorkspaceChangeScope[]) => Promise<WorkspaceChanges>
  onAppMenuAction: (listener: (action: AppMenuAction) => void) => () => void
  getAppUpdateState: () => Promise<AppUpdateState>
  onAppUpdateState: (listener: (state: AppUpdateState) => void) => () => void
  checkForAppUpdate: (options?: AppUpdateCheckOptions) => Promise<AppUpdateState>
  downloadAppUpdate: () => Promise<AppUpdateState>
  installAppUpdate: () => Promise<AppUpdateInstallResult>
  getContextUsageProfile: (query: ContextUsageQuery) => Promise<ContextUsageProfile>
  updateSettings: (patch: Partial<AppSettings> & { apiKey?: string }) => Promise<AppSettings>
  getStoredApiKey: () => Promise<GetStoredApiKeyResult>
  discoverModels: (input: DiscoverModelsInput) => Promise<ModelDiscoveryResult>
  scanSkills: () => Promise<SkillScanResult>
  createSkill: (input: SkillCreateInput) => Promise<SkillMutationResult>
  updateSkill: (input: SkillUpdateInput) => Promise<SkillMutationResult>
  readSkill: (path: string) => Promise<SkillEditResult>
  testMcpServer: (config: McpServerConfig) => Promise<McpServerConnectionTestResult>
  getMcpServerTools: (serverId: string) => Promise<McpServerConnectionTestResult>
  getMcpGatewayStatus: () => Promise<McpGatewayStatus>
  createProject: (input: CreateProjectInput) => Promise<ProjectRecord>
  updateProject: (projectId: string, patch: Partial<CreateProjectInput>) => Promise<ProjectRecord | null>
  deleteProject: (projectId: string) => Promise<DeleteProjectResult>
  toggleProjectPin: (projectId: string) => Promise<ProjectRecord | null>
  setProjectArchived: (
    projectId: string,
    archived: boolean
  ) => Promise<{ project: ProjectRecord | null; archivedThreadIds: string[] }>
  pickLocalDirectory: () => Promise<string | null>
  pickLocalFiles: () => Promise<string[]>
  createHost: (input: CreateHostInput) => Promise<HostRecord>
  updateHost: (hostId: string, patch: Partial<CreateHostInput>) => Promise<HostRecord | null>
  moveHostsToFolder: (
    input: MoveHostsToFolderInput
  ) => Promise<MoveHostsToFolderResult | null>
  deleteHost: (hostId: string) => Promise<{ deleted: boolean }>
  toggleHostPin: (hostId: string) => Promise<HostRecord | null>
  touchHost: (hostId: string) => Promise<HostRecord | null>
  exportHostAssets: (input: HostAssetsExportInput) => Promise<HostAssetsExportResult>
  pickEncryptedHostAssetsFile: () => Promise<HostAssetsPickEncryptedResult>
  acceptDroppedEncryptedHostAssetsFile: (file: unknown) => Promise<HostAssetsPickEncryptedResult>
  importEncryptedHostAssets: (
    input: HostAssetsEncryptedImportInput
  ) => Promise<HostAssetsEncryptedImportResult>
  testHostConnection: (input: TestHostConnectionInput) => Promise<TestHostConnectionResult>
  sampleHostMetrics: (
    hostId: string,
    options?: HostMetricsSampleInput
  ) => Promise<HostMetricsSampleResult>
  clearHostMetrics: (hostId: string) => Promise<void>
  createFolder: (input: CreateFolderInput) => Promise<HostFolder>
  deleteFolder: (folderId: string) => Promise<{ deleted: boolean }>
  createThread: (options: CreateThreadInput) => Promise<ThreadRecord>
  updateThread: (threadId: string, patch: UpdateThreadPatch) => Promise<ThreadRecord | null>
  forkThread: (threadId: string) => Promise<{ thread: ThreadRecord; messages: ChatMessage[] } | null>
  exportThread: (threadId: string, mode?: ThreadExportMode) => Promise<ThreadExportResult>
  cancelThreadExport: (threadId: string) => Promise<boolean>
  deleteThread: (threadId: string) => Promise<{ deleted: boolean }>
  moveThreadsToProject: (
    input: MoveThreadsToProjectInput
  ) => Promise<MoveThreadsToProjectResult | null>
  sendMessage: (input: SendMessageInput) => Promise<SendMessageResult | { pending: true }>
  editAndResendMessage: (
    input: EditAndResendMessageInput
  ) => Promise<EditAndResendMessageResult>
  pendingAction: (
    threadId: string,
    id: string,
    action: PendingMessageAction,
    content?: string
  ) => Promise<boolean>
  onTurnUpdate: (listener: (update: TurnUpdate) => void) => () => void
  stopAgent: (input: AbortAgentInput) => Promise<AgentAbortResult>
  updateScheduledTasks: (tasks: ScheduledTask[]) => Promise<AppSettings>
  runScheduledTask: (taskId: string) => Promise<{ ok: boolean; error?: string; threadId?: string }>
  decideApproval: (input: ApprovalDecisionInput) => Promise<ApprovalDecisionResult>
  respondUserChoice: (
    input: UserChoiceResponseInput
  ) => Promise<UserChoiceResponseResult>
  respondSecret: (input: SecretResponseInput) => Promise<SecretResponseResult>
  updateApprovalPolicy: (
    input: UpdateAgentApprovalPolicyInput
  ) => Promise<{ ok: boolean }>
  toggleSubAgentPause: (runId: string) => Promise<SubAgentRun | null>
  sendSubAgentMessage: (input: SubAgentUserMessageInput) => Promise<SubAgentUserMessageResult>
  predictComposer: (input: ComposerPredictInput) => Promise<ComposerPredictResult>
  cancelComposerPrediction: (
    input: ComposerPredictCancelInput
  ) => Promise<{ ok: boolean }>
  onStreamDelta: (listener: (chunk: StreamCoalescedChunk) => void) => () => void
  onStreamPartUpdate: (listener: (event: StreamPartUpdate) => void) => () => void
  onStreamDone: (listener: (event: StreamDoneEvent) => void) => () => void
  onAuditLogUpdate: (listener: (entry: AuditLogEntry) => void) => () => void
  listAuditLogs: (query?: AuditLogListQuery) => Promise<AuditLogListResult>
  getAuditLogOutput: (entryId: string, maxChars?: number) => Promise<AuditLogOutputResult>
  searchAuditLogOutputs: (
    input: AuditLogOutputSearchInput
  ) => Promise<AuditLogOutputSearchResult>
  listAiDebugRounds: (threadId?: string | null) => Promise<AiDebugRoundSummary[]>
  getAiDebugRound: (roundId: string) => Promise<AiDebugRound | null>
  clearAiDebugRounds: (threadId?: string | null) => Promise<{ ok: boolean }>
  onSubAgentUpdate: (listener: (run: SubAgentRun) => void) => () => void
  registerBrowserView: (input: BrowserRegisterViewInput) => Promise<BrowserRegisterViewResult>
  unregisterBrowserView: (tabId: string) => void
  activateBrowserView: (tabId: string) => void
  onBrowserOpenRequest: (listener: (event: BrowserOpenRequestEvent) => void) => () => void
  onBrowserRevealRequest: (listener: (event: BrowserRevealRequestEvent) => void) => () => void
  onBrowserAgentControl: (listener: (event: BrowserAgentControlEvent) => void) => () => void
  releaseBrowserAgentControl: (tabId: string) => Promise<boolean>
  listBrowserDownloads: () => Promise<BrowserDownloadEntry[]>
  onBrowserDownloadUpdate: (listener: (entry: BrowserDownloadEntry) => void) => () => void
  onBrowserShortcut: (listener: (event: BrowserShortcutEvent) => void) => () => void
  allowBrowserCertificate: (tabId: string, url: string) => Promise<boolean>
  clearBrowserCache: () => Promise<BrowserClearCacheResult>
  listBrowserCredentials: (origin?: string) => Promise<BrowserCredential[]>
  saveBrowserCredential: (
    input: SaveBrowserCredentialInput
  ) => Promise<BrowserCredentialMutationResult>
  deleteBrowserCredential: (id: string) => Promise<BrowserCredentialDeleteResult>
  onDataChanged: (listener: (scope: DataChangedScope) => void) => () => void
  onThreadTitleUpdated: (listener: (thread: ThreadRecord) => void) => () => void
  onOpenLocalPathRequest: (listener: (event: LocalOpenRequestEvent) => void) => () => void
  startRemoteShell: (input: ShellRemoteStartInput) => Promise<ShellStartResult>
  onShellRemoteProgress: (listener: (event: ShellRemoteProgressEvent) => void) => () => void
  startLocalShell: (input: ShellLocalStartInput) => Promise<ShellStartResult>
  writeShellSession: (input: ShellWriteInput) => Promise<ShellSessionResult>
  readShellSession: (input: ShellSessionInput) => Promise<ShellSessionResult>
  measureShellLatency: (sessionId: string) => Promise<ShellLatencyResult>
  closeShellSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>
  listPortForwards: () => Promise<PortForwardRecord[]>
  createPortForward: (input: CreatePortForwardInput) => Promise<PortForwardCreateResult>
  setPortForwardEnabled: (
    forwardId: string,
    enabled: boolean
  ) => Promise<PortForwardCreateResult>
  closePortForward: (forwardId: string) => Promise<PortForwardCloseResult>
  renamePortForward: (
    forwardId: string,
    name: string
  ) => Promise<PortForwardCreateResult>
  onPortForwardUpdate: (listener: (event: PortForwardUpdateEvent) => void) => () => void
  getExecSessionView: (sessionId: string, after?: number) => Promise<ExecSessionViewResult>
  listInteractiveSessions: (
    threadId?: string
  ) => Promise<InteractiveShellSessionSummary[]>
  listBackgroundTasks: () => Promise<BackgroundTaskSummary[]>
  onBackgroundTasksUpdate: (listener: (tasks: BackgroundTaskSummary[]) => void) => () => void
  stopBackgroundTask: (sessionId: string) => Promise<{ ok: boolean; error?: string }>
  resizeShellSession: (input: ShellResizeInput) => Promise<{ ok: boolean; error?: string }>
  windowMinimize: () => void
  windowToggleMaximize: () => void
  windowClose: () => void
  windowOpenDevTools: () => void
  windowToggleFullscreen: () => void
  windowIsMaximized: () => Promise<boolean>
  onWindowMaximizedChange: (listener: (maximized: boolean) => void) => () => void
  quitApp: () => void
  editAction: (action: EditAction) => void
  getPathForFile: (file: unknown) => string
  inspectLocalPaths: (paths: string[]) => Promise<InspectLocalPathsResult>
  listLocalDirectory: (path: string, baseDir?: string) => Promise<ListLocalDirectoryResult>
  readLocalFile: (path: string, baseDir?: string) => Promise<ReadLocalFileResult>
  readRemoteFile: (input: ReadRemoteFileInput) => Promise<ReadRemoteFileResult>
  writeLocalFile: (
    path: string,
    content: string,
    baseDir?: string,
    textFormat?: LocalTextFormat
  ) => Promise<WriteLocalFileResult>
  openLocalPathExternal: (path: string, baseDir?: string) => Promise<OpenLocalPathResult>
  revealLocalPath: (path: string, baseDir?: string) => Promise<OpenLocalPathResult>
  getSessionTempDir: (threadId: string) => Promise<string>
  fetchUrlTitle: (url: string) => Promise<FetchUrlTitleResult>
  getPlatform: () => string
  setNativeTheme?: (mode: ThemeMode) => void
}
