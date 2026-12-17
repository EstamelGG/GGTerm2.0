import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_CHANNELS,
  type ApprovalDecisionInput,
  type CreateFolderInput,
  type CreateHostInput,
  type CreateProjectInput,
  type GGTermBridgeAPI,
  type SendMessageInput,
  type TestHostConnectionInput,
  type UpdateThreadPatch
} from '@shared/ipc'
import type { AppSettings, StreamCoalescedChunk, SubAgentRun, ThemeMode } from '@shared/types'

const bridge: GGTermBridgeAPI = {
  bootstrap: () => ipcRenderer.invoke(IPC_CHANNELS.APP_BOOTSTRAP),
  updateSettings: (patch: Partial<AppSettings> & { apiKey?: string }) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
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
  decideApproval: (input: ApprovalDecisionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.APPROVAL_DECIDE, input),
  toggleSubAgentPause: (runId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, runId),
  onStreamDelta: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: StreamCoalescedChunk) => {
      listener(chunk)
    }
    ipcRenderer.on(IPC_CHANNELS.STREAM_DELTA, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.STREAM_DELTA, handler)
  },
  onSubAgentUpdate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, run: SubAgentRun) => {
      listener(run)
    }
    ipcRenderer.on(IPC_CHANNELS.SUBAGENT_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SUBAGENT_UPDATE, handler)
  },
  getPlatform: () => process.platform,
  setNativeTheme: (mode: ThemeMode) => ipcRenderer.send('ggterm:theme:native', mode)
}

contextBridge.exposeInMainWorld('ggterm', bridge)
