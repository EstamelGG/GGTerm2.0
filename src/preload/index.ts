import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  IPC_CHANNELS,
  type AbortAgentInput,
  type ApprovalDecisionInput,
  type AuditLogListQuery,
  type AuditLogListResult,
  type AuditLogOutputResult,
  type AuditLogOutputSearchInput,
  type AuditLogOutputSearchResult,
  type BrowserCredential,
  type BrowserCredentialDeleteResult,
  type BrowserCredentialMutationResult,
  type BrowserClearCacheResult,
  type BrowserRegisterViewInput,
  type ComposerPredictCancelInput,
  type ComposerPredictInput,
  type CreateFolderInput,
  type CreateHostInput,
  type CreatePortForwardInput,
  type CreateProjectInput,
  type ExecSessionViewResult,
  type EditAndResendMessageInput,
  type EditAction,
  type GGTermBridgeAPI,
  type HostAssetsEncryptedImportInput,
  type HostAssetsEncryptedImportResult,
  type HostAssetsExportInput,
  type HostAssetsExportResult,
  type HostAssetsPickEncryptedResult,
  type HostMetricsSampleInput,
  type MoveHostsToFolderInput,
  type PortForwardCloseResult,
  type PortForwardCreateResult,
  type ReadRemoteFileInput,
  type SaveBrowserCredentialInput,
  type SecretResponseInput,
  type SendMessageInput,
  type ShellLocalStartInput,
  type ShellLatencyResult,
  type ShellRemoteStartInput,
  type ShellResizeInput,
  type ShellSessionInput,
  type ShellWriteInput,
  type SubAgentUserMessageInput,
  type TestHostConnectionInput,
  type ThreadExportMode,
  type ThreadExportResult,
  type UpdateAgentApprovalPolicyInput,
  type UpdateThreadPatch,
  type UserChoiceResponseInput,
  type AiDebugRound,
  type AiDebugRoundSummary
} from '@shared/ipc'
import type {
  AppSettings,
  BackgroundTaskSummary,
  DiscoverModelsInput,
  InteractiveShellSessionSummary,
  McpServerConfig,
  SkillCreateInput,
  SkillUpdateInput,
  ScheduledTask,
  ThemeMode
} from '@shared/types'
import type {
  AppUpdateCheckOptions,
  AppUpdateInstallResult,
  AppUpdateState
} from '@shared/update'

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => {
    listener(payload)
  }
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const bridge: GGTermBridgeAPI = {
  bootstrap: () => ipcRenderer.invoke(IPC_CHANNELS.APP_BOOTSTRAP),
  getWorkspaceChanges: scopes => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CHANGES, scopes),
  onAppMenuAction: (listener) => subscribe(IPC_CHANNELS.APP_MENU_ACTION, listener),
  getAppUpdateState: (): Promise<AppUpdateState> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_UPDATE_GET_STATE),
  onAppUpdateState: (listener) => subscribe(IPC_CHANNELS.APP_UPDATE_STATE, listener),
  checkForAppUpdate: (options?: AppUpdateCheckOptions): Promise<AppUpdateState> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_UPDATE_CHECK, options),
  downloadAppUpdate: (): Promise<AppUpdateState> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_UPDATE_DOWNLOAD),
  installAppUpdate: (): Promise<AppUpdateInstallResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_UPDATE_INSTALL),
  getContextUsageProfile: (query) =>
    ipcRenderer.invoke(IPC_CHANNELS.CONTEXT_USAGE_GET, query),
  updateSettings: (patch: Partial<AppSettings> & { apiKey?: string }) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  getStoredApiKey: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_API_KEY),
  discoverModels: (input: DiscoverModelsInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_DISCOVER, input),
  scanSkills: () => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCAN),
  createSkill: (input: SkillCreateInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SKILL_CREATE, input),
  updateSkill: (input: SkillUpdateInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SKILL_UPDATE, input),
  readSkill: (path: string) => ipcRenderer.invoke(IPC_CHANNELS.SKILL_READ, path),
  testMcpServer: (config: McpServerConfig) =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SERVER_TEST, config),
  getMcpServerTools: (serverId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SERVER_TOOLS, serverId),
  getMcpGatewayStatus: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_GATEWAY_STATUS),
  createProject: (input: CreateProjectInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_CREATE, input),
  updateProject: (projectId: string, patch: Partial<CreateProjectInput>) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_UPDATE, projectId, patch),
  deleteProject: (projectId: string) => ipcRenderer.invoke(IPC_CHANNELS.PROJECT_DELETE, projectId),
  toggleProjectPin: (projectId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_TOGGLE_PIN, projectId),
  setProjectArchived: (projectId: string, archived: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_SET_ARCHIVED, projectId, archived),
  pickLocalDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_DIRECTORY),
  pickLocalFiles: () => ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_FILES),
  createHost: (input: CreateHostInput) => ipcRenderer.invoke(IPC_CHANNELS.HOST_CREATE, input),
  updateHost: (hostId: string, patch: Partial<CreateHostInput>) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_UPDATE, hostId, patch),
  moveHostsToFolder: (input: MoveHostsToFolderInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_MOVE_TO_FOLDER, input),
  deleteHost: (hostId: string) => ipcRenderer.invoke(IPC_CHANNELS.HOST_DELETE, hostId),
  toggleHostPin: (hostId: string) => ipcRenderer.invoke(IPC_CHANNELS.HOST_TOGGLE_PIN, hostId),
  touchHost: (hostId: string) => ipcRenderer.invoke(IPC_CHANNELS.HOST_TOUCH, hostId),
  exportHostAssets: (input: HostAssetsExportInput): Promise<HostAssetsExportResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_ASSETS_EXPORT, input),
  pickEncryptedHostAssetsFile: (): Promise<HostAssetsPickEncryptedResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_ASSETS_PICK_ENCRYPTED),
  acceptDroppedEncryptedHostAssetsFile: (file: unknown): Promise<HostAssetsPickEncryptedResult> => {
    let filePath = ''
    try {
      filePath = webUtils.getPathForFile(
        file as Parameters<typeof webUtils.getPathForFile>[0]
      )
    } catch {
      filePath = ''
    }
    return ipcRenderer.invoke(IPC_CHANNELS.HOST_ASSETS_ACCEPT_DROPPED, filePath)
  },
  importEncryptedHostAssets: (
    input: HostAssetsEncryptedImportInput
  ): Promise<HostAssetsEncryptedImportResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_ASSETS_IMPORT_ENCRYPTED, input),
  testHostConnection: (input: TestHostConnectionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_TEST_CONNECTION, input),
  sampleHostMetrics: (hostId: string, options?: HostMetricsSampleInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_METRICS_SAMPLE, hostId, options),
  clearHostMetrics: (hostId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_METRICS_CLEAR, hostId),
  createFolder: (input: CreateFolderInput) => ipcRenderer.invoke(IPC_CHANNELS.FOLDER_CREATE, input),
  deleteFolder: (folderId: string) => ipcRenderer.invoke(IPC_CHANNELS.FOLDER_DELETE, folderId),
  createThread: (options) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_CREATE, options),
  updateThread: (threadId: string, patch: UpdateThreadPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_UPDATE, threadId, patch),
  forkThread: (threadId: string) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_FORK, threadId),
  exportThread: (threadId: string, mode: ThreadExportMode = 'share'): Promise<ThreadExportResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_EXPORT, threadId, mode),
  cancelThreadExport: (threadId: string) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_EXPORT_CANCEL, threadId),
  deleteThread: (threadId: string) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_DELETE, threadId),
  moveThreadsToProject: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_MOVE_TO_PROJECT, input),
  sendMessage: (input: SendMessageInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_SEND_MESSAGE, input),
  editAndResendMessage: (input: EditAndResendMessageInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_EDIT_AND_RESEND, input),
  pendingAction: (threadId, id, action, content) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_PENDING_ACTION, threadId, id, action, content),
  onTurnUpdate: (listener) => subscribe(IPC_CHANNELS.THREAD_TURN_UPDATE, listener),
  stopAgent: (input: AbortAgentInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_STOP_AGENT, input),
  updateScheduledTasks: (tasks: ScheduledTask[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.SCHEDULED_TASKS_UPDATE, tasks),
  runScheduledTask: (taskId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SCHEDULED_TASK_RUN, taskId),
  decideApproval: (input: ApprovalDecisionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.APPROVAL_DECIDE, input),
  respondUserChoice: (input: UserChoiceResponseInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.USER_CHOICE_RESPOND, input),
  respondSecret: (input: SecretResponseInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SECRET_RESPOND, input),
  updateApprovalPolicy: (input: UpdateAgentApprovalPolicyInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.AGENT_APPROVAL_POLICY_UPDATE, input),
  toggleSubAgentPause: (runId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, runId),
  sendSubAgentMessage: (input: SubAgentUserMessageInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SUBAGENT_SEND_MESSAGE, input),
  predictComposer: (input: ComposerPredictInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.COMPOSER_PREDICT, input),
  cancelComposerPrediction: (input: ComposerPredictCancelInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.COMPOSER_PREDICT_CANCEL, input),
  onStreamDelta: (listener) => subscribe(IPC_CHANNELS.STREAM_DELTA, listener),
  onStreamPartUpdate: (listener) => subscribe(IPC_CHANNELS.STREAM_PART_UPDATE, listener),
  onStreamDone: (listener) => subscribe(IPC_CHANNELS.STREAM_DONE, listener),
  onAuditLogUpdate: (listener) => subscribe(IPC_CHANNELS.AUDIT_LOG_UPDATE, listener),
  listAuditLogs: (query: AuditLogListQuery = {}): Promise<AuditLogListResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.AUDIT_LOGS_LIST, query),
  getAuditLogOutput: (entryId: string, maxChars?: number): Promise<AuditLogOutputResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.AUDIT_LOG_OUTPUT_GET, entryId, maxChars),
  searchAuditLogOutputs: (
    input: AuditLogOutputSearchInput
  ): Promise<AuditLogOutputSearchResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.AUDIT_LOG_OUTPUT_SEARCH, input),
  listAiDebugRounds: (threadId?: string | null): Promise<AiDebugRoundSummary[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DEBUG_LIST, threadId),
  getAiDebugRound: (roundId: string): Promise<AiDebugRound | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DEBUG_GET, roundId),
  clearAiDebugRounds: (threadId?: string | null): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DEBUG_CLEAR, threadId),
  onSubAgentUpdate: (listener) => subscribe(IPC_CHANNELS.SUBAGENT_UPDATE, listener),
  registerBrowserView: (input: BrowserRegisterViewInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_REGISTER_VIEW, input),
  unregisterBrowserView: (tabId: string) =>
    ipcRenderer.send(IPC_CHANNELS.BROWSER_UNREGISTER_VIEW, tabId),
  activateBrowserView: (tabId: string) =>
    ipcRenderer.send(IPC_CHANNELS.BROWSER_ACTIVATE_VIEW, tabId),
  onBrowserOpenRequest: (listener) => subscribe(IPC_CHANNELS.BROWSER_OPEN_REQUEST, listener),
  onBrowserRevealRequest: (listener) => subscribe(IPC_CHANNELS.BROWSER_REVEAL_REQUEST, listener),
  onBrowserAgentControl: (listener) => subscribe(IPC_CHANNELS.BROWSER_AGENT_CONTROL, listener),
  releaseBrowserAgentControl: (tabId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_RELEASE_AGENT_CONTROL, tabId),
  allowBrowserCertificate: (tabId: string, url: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_ALLOW_CERTIFICATE, tabId, url),
  clearBrowserCache: (): Promise<BrowserClearCacheResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CLEAR_CACHE),
  listBrowserDownloads: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_DOWNLOADS_LIST),
  onBrowserDownloadUpdate: (listener) =>
    subscribe(IPC_CHANNELS.BROWSER_DOWNLOAD_UPDATE, listener),
  onBrowserShortcut: (listener) =>
    subscribe(IPC_CHANNELS.BROWSER_SHORTCUT, listener),
  listBrowserCredentials: (origin?: string): Promise<BrowserCredential[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CREDENTIALS_LIST, origin),
  saveBrowserCredential: (
    input: SaveBrowserCredentialInput
  ): Promise<BrowserCredentialMutationResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CREDENTIALS_SAVE, input),
  deleteBrowserCredential: (id: string): Promise<BrowserCredentialDeleteResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CREDENTIALS_DELETE, id),
  onDataChanged: (listener) => subscribe(IPC_CHANNELS.DATA_CHANGED, listener),
  onThreadTitleUpdated: (listener) =>
    subscribe(IPC_CHANNELS.THREAD_TITLE_UPDATED, listener),
  onOpenLocalPathRequest: (listener) => subscribe(IPC_CHANNELS.LOCAL_OPEN_REQUEST, listener),
  startRemoteShell: (input: ShellRemoteStartInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_REMOTE_START, input),
  onShellRemoteProgress: (listener) =>
    subscribe(IPC_CHANNELS.SHELL_REMOTE_PROGRESS, listener),
  startLocalShell: (input: ShellLocalStartInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_LOCAL_START, input),
  writeShellSession: (input: ShellWriteInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_WRITE, input),
  readShellSession: (input: ShellSessionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_READ, input),
  measureShellLatency: (sessionId: string): Promise<ShellLatencyResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_LATENCY, sessionId),
  closeShellSession: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_CLOSE, sessionId),
  listPortForwards: () => ipcRenderer.invoke(IPC_CHANNELS.PORT_FORWARD_LIST),
  createPortForward: (input: CreatePortForwardInput): Promise<PortForwardCreateResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORT_FORWARD_CREATE, input),
  setPortForwardEnabled: (
    forwardId: string,
    enabled: boolean
  ): Promise<PortForwardCreateResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORT_FORWARD_SET_ENABLED, forwardId, enabled),
  closePortForward: (forwardId: string): Promise<PortForwardCloseResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORT_FORWARD_CLOSE, forwardId),
  renamePortForward: (
    forwardId: string,
    name: string
  ): Promise<PortForwardCreateResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.PORT_FORWARD_RENAME, forwardId, name),
  onPortForwardUpdate: (listener) =>
    subscribe(IPC_CHANNELS.PORT_FORWARD_UPDATE, listener),
  getExecSessionView: (sessionId: string, after?: number): Promise<ExecSessionViewResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.EXEC_SESSION_VIEW_GET, sessionId, after),
  listInteractiveSessions: (threadId?: string): Promise<InteractiveShellSessionSummary[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.INTERACTIVE_SESSIONS_LIST, threadId),
  listBackgroundTasks: (): Promise<BackgroundTaskSummary[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.BACKGROUND_TASKS_LIST),
  onBackgroundTasksUpdate: (listener) =>
    subscribe(IPC_CHANNELS.BACKGROUND_TASKS_UPDATE, listener),
  stopBackgroundTask: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.BACKGROUND_TASKS_STOP, sessionId),
  resizeShellSession: (input: ShellResizeInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_RESIZE, input),
  windowMinimize: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_MINIMIZE),
  windowToggleMaximize: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
  windowClose: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_CLOSE),
  windowOpenDevTools: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_OPEN_DEVTOOLS),
  windowToggleFullscreen: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_TOGGLE_FULLSCREEN),
  windowIsMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED),
  onWindowMaximizedChange: (listener) => subscribe(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, listener),
  quitApp: () => ipcRenderer.send(IPC_CHANNELS.APP_QUIT),
  editAction: (action: EditAction) => ipcRenderer.send(IPC_CHANNELS.EDIT_ACTION, action),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(
        file as Parameters<typeof webUtils.getPathForFile>[0]
      )
    } catch {
      return ''
    }
  },
  inspectLocalPaths: (paths: string[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_INSPECT_PATHS, paths),
  listLocalDirectory: (path, baseDir) =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_LIST_DIRECTORY, path, baseDir),
  readLocalFile: (path, baseDir) => ipcRenderer.invoke(IPC_CHANNELS.FILE_READ, path, baseDir),
  readRemoteFile: (input: ReadRemoteFileInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_READ_REMOTE, input),
  writeLocalFile: (path, content, baseDir, textFormat) =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_WRITE, path, content, baseDir, textFormat),
  openLocalPathExternal: (path, baseDir) =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_OPEN_EXTERNAL, path, baseDir),
  revealLocalPath: (path, baseDir) => ipcRenderer.invoke(IPC_CHANNELS.FILE_REVEAL, path, baseDir),
  getSessionTempDir: (threadId) =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_SESSION_TEMP_DIR, threadId),
  fetchUrlTitle: (url) => ipcRenderer.invoke(IPC_CHANNELS.URL_FETCH_TITLE, url),
  getPlatform: () => process.platform,
  setNativeTheme: (mode: ThemeMode) => ipcRenderer.send(IPC_CHANNELS.THEME_NATIVE, mode)
}

contextBridge.exposeInMainWorld('ggterm', bridge)
