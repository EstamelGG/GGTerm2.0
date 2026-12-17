import type {
  AppSettings,
  ApprovalPolicy,
  BootstrapPayload,
  ChatMessage,
  HostAccount,
  HostAddress,
  HostFolder,
  HostRecord,
  JumpChain,
  ProjectRecord,
  StreamCoalescedChunk,
  SubAgentRun,
  ThemeMode,
  ThreadRecord
} from './types'

export const IPC_CHANNELS = {
  APP_BOOTSTRAP: 'ggterm:app:bootstrap',
  SETTINGS_UPDATE: 'ggterm:settings:update',
  PROJECT_CREATE: 'ggterm:project:create',
  PROJECT_UPDATE: 'ggterm:project:update',
  PROJECT_DELETE: 'ggterm:project:delete',
  PROJECT_TOGGLE_PIN: 'ggterm:project:toggle-pin',
  PROJECT_SET_ARCHIVED: 'ggterm:project:set-archived',
  DIALOG_PICK_DIRECTORY: 'ggterm:dialog:pick-directory',
  HOST_CREATE: 'ggterm:host:create',
  HOST_UPDATE: 'ggterm:host:update',
  HOST_DELETE: 'ggterm:host:delete',
  HOST_TOGGLE_PIN: 'ggterm:host:toggle-pin',
  HOST_TOUCH: 'ggterm:host:touch',
  HOST_MOVE_FOLDER: 'ggterm:host:move-folder',
  HOST_TEST_CONNECTION: 'ggterm:host:test-connection',
  FOLDER_CREATE: 'ggterm:folder:create',
  FOLDER_DELETE: 'ggterm:folder:delete',
  THREAD_CREATE: 'ggterm:thread:create',
  THREAD_UPDATE: 'ggterm:thread:update',
  THREAD_FORK: 'ggterm:thread:fork',
  THREAD_DELETE: 'ggterm:thread:delete',
  THREAD_SEND_MESSAGE: 'ggterm:thread:send-message',
  APPROVAL_DECIDE: 'ggterm:approval:decide',
  SUBAGENT_TOGGLE_PAUSE: 'ggterm:subagent:toggle-pause',
  STREAM_DELTA: 'ggterm:stream:delta',
  SUBAGENT_UPDATE: 'ggterm:subagent:update'
} as const

export interface CreateProjectInput {
  name: string
  localDirs: string[]
  hostIds: string[]
  hostAccountScope?: Record<string, string[]>
}

export interface CreateHostInput {
  alias: string
  hostname: string
  port: number
  username: string
  groupName: string
  folderId?: string | null
  authMethod: 'key' | 'password'
  accounts?: HostAccount[]
  addresses?: HostAddress[]
  jumpChains?: JumpChain[]
}

export interface CreateFolderInput {
  name: string
  parentId: string | null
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
  isSample?: boolean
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
}

export interface TestHostConnectionResult {
  ok: boolean
  totalMs: number
  steps: TestConnectionStepResult[]
  summary: string
  isSimulated?: boolean
}

export interface UpdateThreadPatch {
  title?: string
  projectId?: string | null
  isPinned?: boolean
  isUnread?: boolean
  isArchived?: boolean
}

export interface SendMessageInput {
  threadId: string
  content: string
  localDirs: string[]
  hostIds: string[]
  approvalPolicy: ApprovalPolicy
  modelId: string
}

export interface ApprovalDecisionInput {
  threadId: string
  messageId: string
  toolCallId: string
  decision: 'approve' | 'reject'
}

export interface GGTermBridgeAPI {
  bootstrap: () => Promise<BootstrapPayload>
  updateSettings: (patch: Partial<AppSettings> & { apiKey?: string }) => Promise<AppSettings>
  createProject: (input: CreateProjectInput) => Promise<ProjectRecord>
  updateProject: (projectId: string, patch: Partial<CreateProjectInput>) => Promise<ProjectRecord | null>
  deleteProject: (projectId: string) => Promise<{ deleted: boolean }>
  toggleProjectPin: (projectId: string) => Promise<ProjectRecord | null>
  setProjectArchived: (
    projectId: string,
    archived: boolean
  ) => Promise<{ project: ProjectRecord | null; archivedThreadIds: string[] }>
  pickLocalDirectory: () => Promise<string | null>
  createHost: (input: CreateHostInput) => Promise<HostRecord>
  updateHost: (hostId: string, patch: Partial<CreateHostInput>) => Promise<HostRecord | null>
  deleteHost: (hostId: string) => Promise<{ deleted: boolean }>
  toggleHostPin: (hostId: string) => Promise<HostRecord | null>
  touchHost: (hostId: string) => Promise<HostRecord | null>
  moveHostFolder: (hostId: string, folderId: string | null) => Promise<HostRecord | null>
  testHostConnection: (input: TestHostConnectionInput) => Promise<TestHostConnectionResult>
  createFolder: (input: CreateFolderInput) => Promise<HostFolder>
  deleteFolder: (folderId: string) => Promise<{ deleted: boolean }>
  createThread: (options: {
    projectId?: string | null
    localDirs: string[]
    hostIds: string[]
    title?: string
  }) => Promise<ThreadRecord>
  updateThread: (threadId: string, patch: UpdateThreadPatch) => Promise<ThreadRecord | null>
  forkThread: (threadId: string) => Promise<{ thread: ThreadRecord; messages: ChatMessage[] } | null>
  deleteThread: (threadId: string) => Promise<{ deleted: boolean }>
  sendMessage: (input: SendMessageInput) => Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage }>
  decideApproval: (input: ApprovalDecisionInput) => Promise<{ status: 'executed' | 'rejected'; summary: string }>
  toggleSubAgentPause: (runId: string) => Promise<SubAgentRun | null>
  onStreamDelta: (listener: (chunk: StreamCoalescedChunk) => void) => () => void
  onSubAgentUpdate: (listener: (run: SubAgentRun) => void) => () => void
  getPlatform: () => string
  setNativeTheme?: (mode: ThemeMode) => void
}
