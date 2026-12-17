import { randomUUID } from 'node:crypto'
import { dialog, ipcMain, nativeTheme, type BrowserWindow } from 'electron'
import {
  IPC_CHANNELS,
  type ApprovalDecisionInput,
  type CreateFolderInput,
  type CreateHostInput,
  type CreateProjectInput,
  type SendMessageInput,
  type TestHostConnectionInput,
  type UpdateThreadPatch
} from '@shared/ipc'
import { createSampleBootstrapPayload, DEFAULT_MODEL_PRESETS } from '@shared/sample-data'
import { getApprovalPolicyLabel } from '@shared/approval-policy'
import type {
  AppSettings,
  AuditLogEntry,
  BootstrapPayload,
  ChatMessage,
  HostFolder,
  HostRecord,
  ProjectRecord,
  StreamCoalescedChunk,
  ThemeMode,
  ThreadRecord
} from '@shared/types'
import type { AgentRuntime } from '../agent/runtime'
import type { SubAgentManager } from '../agent/subagent-manager'
import type { GGTermDatabase } from '../db/database'
import type { SshManager } from '../ssh/ssh-manager'
import { IpcDeltaCoalescer } from './delta-coalescer'

export function registerIpcHandlers(
  db: GGTermDatabase,
  runtime: AgentRuntime,
  subAgentManager: SubAgentManager,
  sshManager: SshManager,
  getWindow: () => BrowserWindow | null
): void {
  const coalescer = new IpcDeltaCoalescer((chunks: StreamCoalescedChunk[]) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    for (const chunk of chunks) {
      win.webContents.send(IPC_CHANNELS.STREAM_DELTA, chunk)
    }
  })

  subAgentManager.subscribe((run) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.SUBAGENT_UPDATE, run)
    }
  })

  ipcMain.handle(IPC_CHANNELS.APP_BOOTSTRAP, (): BootstrapPayload => {
    const settings = db.getSettings()
    const existingHosts = db.listHosts()
    if (existingHosts.length === 0 && db.listThreads().length === 0) {
      const sample = createSampleBootstrapPayload(settings)
      for (const project of sample.projects) db.insertProject(project)
      for (const folder of sample.folders) db.insertFolder(folder)
      for (const host of sample.hosts) db.insertHost(host)
      for (const thread of sample.threads) db.insertThread(thread)
      for (const messages of Object.values(sample.messagesByThread)) {
        for (const msg of messages) db.upsertMessage(msg)
      }
      for (const run of sample.subAgents) db.upsertSubAgent(run)
      for (const entry of sample.auditLogs) db.insertAuditLog(entry)
      return sample
    }

    const threads = db.listThreads()
    const messagesByThread: Record<string, ChatMessage[]> = {}
    for (const thread of threads) {
      messagesByThread[thread.id] = db.listMessagesByThread(thread.id)
    }
    const sampleRef = createSampleBootstrapPayload(settings)

    return {
      projects: db.listProjects(),
      hosts: existingHosts,
      folders: db.listFolders(),
      threads,
      messagesByThread,
      subAgents: db.listSubAgents(),
      auditLogs: db.listAuditLogs(),
      metricsByHost: sampleRef.metricsByHost,
      settings,
      models: DEFAULT_MODEL_PRESETS
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_UPDATE,
    (_event, patch: Partial<AppSettings> & { apiKey?: string }): AppSettings => {
      const { apiKey, ...rest } = patch
      const nextPatch: Partial<AppSettings> = {
        ...rest,
        ...(apiKey !== undefined ? { apiKeyConfigured: apiKey.trim().length > 0 } : {})
      }
      if (rest.theme) {
        nativeTheme.themeSource = rest.theme
      }
      return db.saveSettings(nextPatch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, (_event, input: CreateProjectInput): ProjectRecord => {
    const now = Date.now()
    const record: ProjectRecord = {
      id: `proj-${randomUUID().slice(0, 8)}`,
      name: input.name.trim(),
      localDirs: input.localDirs,
      hostIds: input.hostIds,
      hostAccountScope: input.hostAccountScope,
      isPinned: false,
      isSample: false,
      activeSubAgentCount: 0,
      createdAt: now,
      updatedAt: now
    }
    return db.insertProject(record)
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_UPDATE,
    (_event, projectId: string, patch: Partial<CreateProjectInput>) => {
      return db.updateProject(projectId, patch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.PROJECT_DELETE, (_event, projectId: string) => {
    return { deleted: db.deleteProject(projectId) }
  })

  ipcMain.handle(IPC_CHANNELS.PROJECT_TOGGLE_PIN, (_event, projectId: string) => {
    return db.toggleProjectPin(projectId)
  })

  ipcMain.handle(
    IPC_CHANNELS.PROJECT_SET_ARCHIVED,
    (_event, projectId: string, archived: boolean) => {
      return db.setProjectArchived(projectId, archived)
    }
  )

  ipcMain.handle(IPC_CHANNELS.DIALOG_PICK_DIRECTORY, async () => {
    const win = getWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'openFile', 'createDirectory']
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0] ?? null
  })

  ipcMain.handle(IPC_CHANNELS.HOST_CREATE, (_event, input: CreateHostInput): HostRecord => {
    const now = Date.now()
    const record: HostRecord = {
      id: `host-${randomUUID().slice(0, 8)}`,
      alias: input.alias.trim(),
      hostname: input.hostname.trim(),
      port: input.port || 22,
      username: input.username.trim() || 'root',
      groupName: input.groupName.trim() || '未分组',
      folderId: input.folderId ?? null,
      authMethod: input.authMethod,
      accounts: input.accounts,
      addresses: input.addresses,
      jumpChains: input.jumpChains,
      isPinned: false,
      isSample: false,
      activeSubAgentCount: 0,
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now
    }
    return db.insertHost(record)
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_UPDATE,
    (_event, hostId: string, patch: Partial<CreateHostInput>) => {
      return db.updateHost(hostId, patch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.HOST_DELETE, (_event, hostId: string) => {
    return { deleted: db.deleteHost(hostId) }
  })

  ipcMain.handle(IPC_CHANNELS.HOST_TOGGLE_PIN, (_event, hostId: string) => {
    return db.toggleHostPin(hostId)
  })

  ipcMain.handle(IPC_CHANNELS.HOST_TOUCH, (_event, hostId: string) => {
    return db.touchHost(hostId)
  })

  ipcMain.handle(
    IPC_CHANNELS.HOST_MOVE_FOLDER,
    (_event, hostId: string, folderId: string | null) => {
      return db.moveHostFolder(hostId, folderId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.HOST_TEST_CONNECTION,
    (_event, input: TestHostConnectionInput) => {
      return sshManager.testConnection(input)
    }
  )

  ipcMain.handle(IPC_CHANNELS.FOLDER_CREATE, (_event, input: CreateFolderInput): HostFolder => {
    const now = Date.now()
    const folder: HostFolder = {
      id: `folder-${randomUUID().slice(0, 8)}`,
      name: input.name.trim(),
      parentId: input.parentId,
      createdAt: now,
      updatedAt: now
    }
    return db.insertFolder(folder)
  })

  ipcMain.handle(IPC_CHANNELS.FOLDER_DELETE, (_event, folderId: string) => {
    return { deleted: db.deleteFolder(folderId) }
  })

  ipcMain.handle(
    IPC_CHANNELS.THREAD_CREATE,
    (
      _event,
      options: { projectId?: string | null; localDirs: string[]; hostIds: string[]; title?: string }
    ): ThreadRecord => {
      const now = Date.now()
      const thread: ThreadRecord = {
        id: `thread-${randomUUID().slice(0, 8)}`,
        title: options.title?.trim() || '临时对话',
        projectId: options.projectId ?? null,
        localDirs: options.localDirs ?? [],
        hostIds: options.hostIds ?? [],
        isPinned: false,
        isSample: false,
        activeSubAgentCount: 0,
        createdAt: now,
        updatedAt: now
      }
      return db.insertThread(thread)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.THREAD_UPDATE,
    (_event, threadId: string, patch: UpdateThreadPatch) => {
      return db.updateThread(threadId, patch)
    }
  )

  ipcMain.handle(IPC_CHANNELS.THREAD_FORK, (_event, threadId: string) => {
    const source = db.listThreads().find((t) => t.id === threadId)
    if (!source) return null
    const now = Date.now()
    const forkedThread: ThreadRecord = {
      ...source,
      id: `thread-${randomUUID().slice(0, 8)}`,
      title: `${source.title} (分支)`,
      isPinned: false,
      isUnread: false,
      isArchived: false,
      isSample: false,
      activeSubAgentCount: 0,
      createdAt: now,
      updatedAt: now
    }
    db.insertThread(forkedThread)
    const sourceMessages = db.listMessagesByThread(threadId)
    const forkedMessages: ChatMessage[] = sourceMessages.map((msg, idx) => {
      const cloned: ChatMessage = {
        ...msg,
        id: `msg-${randomUUID().slice(0, 8)}`,
        threadId: forkedThread.id,
        createdAt: now + idx + 1
      }
      db.upsertMessage(cloned)
      return cloned
    })
    return { thread: forkedThread, messages: forkedMessages }
  })

  ipcMain.handle(IPC_CHANNELS.THREAD_DELETE, (_event, threadId: string) => {
    return { deleted: db.deleteThread(threadId) }
  })

  ipcMain.handle(IPC_CHANNELS.THREAD_SEND_MESSAGE, (_event, input: SendMessageInput) => {
    const now = Date.now()
    const userMessage: ChatMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      role: 'user',
      createdAt: now,
      parts: [{ id: `part-${randomUUID().slice(0, 8)}`, type: 'text', text: input.content }]
    }
    db.upsertMessage(userMessage)

    const settings = db.getSettings()
    const targetHosts = db
      .listHosts()
      .filter((h) => input.hostIds.includes(h.id))
      .map((h) => h.alias)
    const dirLabel = input.localDirs.length > 0 ? `本地目录：${input.localDirs.join(', ')}` : '未挂载本地目录'
    const hostLabel = targetHosts.length > 0 ? `远程主机：${targetHosts.join(', ')}` : '未绑定远程主机'

    const replyText = settings.apiKeyConfigured
      ? `已收到请求（${dirLabel}；${hostLabel}；策略：${getApprovalPolicyLabel(input.approvalPolicy)}）。AgentRuntime 已就绪，将在阶段 2 接入实时 SSH / SFTP 部署与工具流。`
      : `已记录你的请求（${dirLabel}；${hostLabel}）。当前尚未在「设置」中配置模型 API Key，请先配置 OpenAI 兼容接口地址与密钥，或在阶段 2 接入真实 SSH 通道后执行本地文件同步与远程操作。`

    const partId = `part-${randomUUID().slice(0, 8)}`
    const assistantMessage: ChatMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      role: 'assistant',
      createdAt: now + 1,
      parts: [{ id: partId, type: 'text', text: '' }]
    }
    db.upsertMessage(assistantMessage)

    // Exercise the IPC delta coalescer end-to-end even in phase-1 shell replies.
    const segments = replyText.match(/.{1,12}/g) ?? [replyText]
    for (const segment of segments) {
      coalescer.push({
        threadId: input.threadId,
        messageId: assistantMessage.id,
        partId,
        kind: 'text-delta',
        delta: segment
      })
    }
    coalescer.flush()

    assistantMessage.parts = [{ id: partId, type: 'text', text: replyText }]
    db.upsertMessage(assistantMessage)

    return { userMessage, assistantMessage }
  })

  ipcMain.handle(IPC_CHANNELS.APPROVAL_DECIDE, (_event, input: ApprovalDecisionInput) => {
    const status = input.decision === 'approve' ? 'executed' : 'rejected'
    runtime.approvalGate.recordDecision(
      input.toolCallId,
      input.decision === 'approve' ? 'approved' : 'rejected'
    )

    const summary =
      status === 'executed'
        ? '已批准并在后台完成执行（示例确认流程）'
        : '已拒绝本次变更命令，未对主机做任何修改'

    const nowTime = new Date().toTimeString().slice(0, 5)
    const audit: AuditLogEntry = {
      id: `audit-${randomUUID().slice(0, 8)}`,
      threadId: input.threadId,
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      timestamp: nowTime,
      command: 'systemctl reload api-gateway',
      summary,
      category: 'mutation',
      status: status === 'executed' ? 'completed' : 'rejected',
      durationMs: status === 'executed' ? 320 : 0,
      isSample: true
    }
    db.insertAuditLog(audit)

    return { status, summary }
  })

  ipcMain.handle(IPC_CHANNELS.SUBAGENT_TOGGLE_PAUSE, (_event, runId: string) => {
    return subAgentManager.togglePause(runId)
  })

  ipcMain.on('ggterm:theme:native', (_event, mode: ThemeMode) => {
    nativeTheme.themeSource = mode
  })
}
