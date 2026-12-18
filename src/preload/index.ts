import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_CHANNELS,
  type ApprovalDecisionInput,
  type BrowserOpenRequestEvent,
  type BrowserRegisterViewInput,
  type CreateFolderInput,
  type CreateHostInput,
  type CreateProjectInput,
  type ComposerPredictInput,
  type DataChangedScope,
  type EditAction,
  type FetchUrlTitleResult,
  type GGTermBridgeAPI,
  type ListLocalDirectoryResult,
  type LocalOpenRequestEvent,
  type OpenLocalPathResult,
  type ReadLocalFileResult,
  type RunAgentInput,
  type SendMessageInput,
  type ShellLocalStartInput,
  type ShellResizeInput,
  type ShellRemoteStartInput,
  type ShellSessionInput,
  type ShellWriteInput,
  type SubAgentUserMessageInput,
  type TestHostConnectionInput,
  type UpdateThreadPatch,
  type WriteLocalFileResult
} from '@shared/ipc'
import type {
  AppSettings,
  AuditLogEntry,
  DiscoverModelsInput,
  StreamCoalescedChunk,
  StreamDoneEvent,
  StreamPartUpdate,
  SubAgentRun,
  ThemeMode
} from '@shared/types'

const bridge: GGTermBridgeAPI = {
  bootstrap: () => ipcRenderer.invoke(IPC_CHANNELS.APP_BOOTSTRAP),
  updateSettings: (patch: Partial<AppSettings> & { apiKey?: string }) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  discoverModels: (input: DiscoverModelsInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_DISCOVER, input),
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
  deleteHost: (hostId: string) => ipcRenderer.invoke(IPC_CHANNELS.HOST_DELETE, hostId),
  toggleHostPin: (hostId: string) => ipcRenderer.invoke(IPC_CHANNELS.HOST_TOGGLE_PIN, hostId),
  touchHost: (hostId: string) => ipcRenderer.invoke(IPC_CHANNELS.HOST_TOUCH, hostId),
  moveHostFolder: (hostId: string, folderId: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_MOVE_FOLDER, hostId, folderId),
  testHostConnection: (input: TestHostConnectionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.HOST_TEST_CONNECTION, input),
  createFolder: (input: CreateFolderInput) => ipcRenderer.invoke(IPC_CHANNELS.FOLDER_CREATE, input),
  deleteFolder: (folderId: string) => ipcRenderer.invoke(IPC_CHANNELS.FOLDER_DELETE, folderId),
  createThread: (options) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_CREATE, options),
  updateThread: (threadId: string, patch: UpdateThreadPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_UPDATE, threadId, patch),
  forkThread: (threadId: string) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_FORK, threadId),
  deleteThread: (threadId: string) => ipcRenderer.invoke(IPC_CHANNELS.THREAD_DELETE, threadId),
  sendMessage: (input: SendMessageInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_SEND_MESSAGE, input),
  runAgent: (input: RunAgentInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREAD_RUN_AGENT, input),
  decideApproval: (input: ApprovalDecisionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.APPROVAL_DECIDE, input),
  toggleSubAgentPause: (runId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, runId),
  sendSubAgentMessage: (input: SubAgentUserMessageInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SUBAGENT_SEND_MESSAGE, input),
  predictComposer: (input: ComposerPredictInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.COMPOSER_PREDICT, input),
  onStreamDelta: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: StreamCoalescedChunk) => {
      listener(chunk)
    }
    ipcRenderer.on(IPC_CHANNELS.STREAM_DELTA, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.STREAM_DELTA, handler)
  },
  onStreamPartUpdate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, update: StreamPartUpdate) => {
      listener(update)
    }
    ipcRenderer.on(IPC_CHANNELS.STREAM_PART_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.STREAM_PART_UPDATE, handler)
  },
  onStreamDone: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: StreamDoneEvent) => {
      listener(event)
    }
    ipcRenderer.on(IPC_CHANNELS.STREAM_DONE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.STREAM_DONE, handler)
  },
  onAuditLogUpdate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, entry: AuditLogEntry) => {
      listener(entry)
    }
    ipcRenderer.on(IPC_CHANNELS.AUDIT_LOG_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.AUDIT_LOG_UPDATE, handler)
  },
  onSubAgentUpdate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, run: SubAgentRun) => {
      listener(run)
    }
    ipcRenderer.on(IPC_CHANNELS.SUBAGENT_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SUBAGENT_UPDATE, handler)
  },
  registerBrowserView: (input: BrowserRegisterViewInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.BROWSER_REGISTER_VIEW, input),
  unregisterBrowserView: (tabId: string) =>
    ipcRenderer.send(IPC_CHANNELS.BROWSER_UNREGISTER_VIEW, tabId),
  activateBrowserView: (tabId: string) =>
    ipcRenderer.send(IPC_CHANNELS.BROWSER_ACTIVATE_VIEW, tabId),
  onBrowserOpenRequest: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, request: BrowserOpenRequestEvent) => {
      listener(request)
    }
    ipcRenderer.on(IPC_CHANNELS.BROWSER_OPEN_REQUEST, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.BROWSER_OPEN_REQUEST, handler)
  },
  onDataChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, scope: DataChangedScope) => {
      listener(scope)
    }
    ipcRenderer.on(IPC_CHANNELS.DATA_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.DATA_CHANGED, handler)
  },
  onOpenLocalPathRequest: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, request: LocalOpenRequestEvent) => {
      listener(request)
    }
    ipcRenderer.on(IPC_CHANNELS.LOCAL_OPEN_REQUEST, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.LOCAL_OPEN_REQUEST, handler)
  },
  startRemoteShell: (input: ShellRemoteStartInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_REMOTE_START, input),
  startLocalShell: (input: ShellLocalStartInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_LOCAL_START, input),
  writeShellSession: (input: ShellWriteInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_WRITE, input),
  readShellSession: (input: ShellSessionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_READ, input),
  interruptShellSession: (input: ShellSessionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_INTERRUPT, input),
  closeShellSession: (sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_CLOSE, sessionId),
  resizeShellSession: (input: ShellResizeInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_RESIZE, input),
  windowMinimize: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_MINIMIZE),
  windowToggleMaximize: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
  windowClose: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_CLOSE),
  windowToggleFullscreen: () => ipcRenderer.send(IPC_CHANNELS.WINDOW_TOGGLE_FULLSCREEN),
  windowIsMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED),
  onWindowMaximizedChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => {
      listener(maximized)
    }
    ipcRenderer.on(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_MAXIMIZED_CHANGED, handler)
  },
  quitApp: () => ipcRenderer.send(IPC_CHANNELS.APP_QUIT),
  editAction: (action: EditAction) => ipcRenderer.send(IPC_CHANNELS.EDIT_ACTION, action),
  listLocalDirectory: (
    path: string,
    baseDir?: string
  ): Promise<ListLocalDirectoryResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_LIST_DIRECTORY, path, baseDir),
  readLocalFile: (path: string, baseDir?: string): Promise<ReadLocalFileResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_READ, path, baseDir),
  writeLocalFile: (
    path: string,
    content: string,
    baseDir?: string
  ): Promise<WriteLocalFileResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_WRITE, path, content, baseDir),
  openLocalPathExternal: (
    path: string,
    baseDir?: string
  ): Promise<OpenLocalPathResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_OPEN_EXTERNAL, path, baseDir),
  revealLocalPath: (path: string, baseDir?: string): Promise<OpenLocalPathResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_REVEAL, path, baseDir),
  fetchUrlTitle: (url: string): Promise<FetchUrlTitleResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.URL_FETCH_TITLE, url),
  getPlatform: () => process.platform,
  setNativeTheme: (mode: ThemeMode) => ipcRenderer.send('ggterm:theme:native', mode)
}

contextBridge.exposeInMainWorld('ggterm', bridge)
