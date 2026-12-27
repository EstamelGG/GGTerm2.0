import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadModules } from './load-modules.mjs'

export async function ipcFixture(t, patch = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-ipc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const load = await loadModules(t, [{
    name: 'ipc-fixture',
    enforce: 'pre',
    transform(_, id) {
      if (id.includes('mock-electron')) return `
        export const handlers = new Map(), app = { getVersion: () => 'test' }
        export const ipcMain = { on() {}, handle(key, fn) { handlers.set(key, fn) } }
        export const notifications = []
        export class Notification {
          static isSupported() { return true }
          constructor(options) { this.options = options }
          show() { notifications.push(this.options) }
        }
        export const shell = {}, safeStorage = {}, dialog = {}, nativeTheme = {}, BrowserWindow = {}
      `
      if (id.endsWith('/thread-title.ts')) return `
        export const isThreadTitleGenerationFailure = () => false, deriveFallbackThreadTitle = () => ''
        export const isSlashCommandThreadTitle = () => false, summarizeThreadTitle = async () => null
      `
    }
  }])
  const { app, handlers, notifications } = await load('electron')
  app.getPath = () => dir
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline fixture') })
  const { registerIpcHandlers } = await load('/src/main/ipc/handlers.ts')
  const { IPC_CHANNELS } = await load('/src/shared/ipc.ts')
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const task = {
    id: 'job', name: 'test', prompt: 'test', enabled: true,
    schedule: { kind: 'interval', everyMinutes: 5, timezone: 'UTC' },
    projectId: null, hostIds: [], localDirs: [], localFiles: [],
    approvalPolicy: 'confirm-all', modelId: 'fixture', reasoningEffort: 'medium',
    runOnThisComputer: false, newThreadEachRun: false, notification: 'important',
    createdAt: 1, updatedAt: 1, nextRunAt: null,
    lastRunAt: null, lastRunThreadId: null, lastRunStatus: 'idle', ...patch
  }
  db.saveSettings({ apiBaseURL: 'https://example.invalid', selectedModelId: 'fixture', scheduledTasks: [task] })
  db.saveSecret('model_api_key', 'plain:ZmFrZQ==')
  const { UserChoiceGate } = await load('/src/main/agent/user-choice-gate.ts')
  const { SecretGate } = await load('/src/main/agent/secret-gate.ts')
  const { SubAgentManager } = await load('/src/main/agent/subagent-manager.ts')
  const subAgents = new SubAgentManager(db)
  const runtime = {
    approvalGate: new ApprovalGate(), userChoiceGate: new UserChoiceGate(), secretGate: new SecretGate()
  }
  t.after(() => runtime.secretGate.dispose())
  t.after(() => subAgents.disposeAll())
  const { SshManager } = await load('/src/main/ssh/ssh-manager.ts')
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const shell = new SshManager()
  const localShell = new LocalShellManager()
  t.after(() => shell.disposeAll())
  t.after(() => localShell.disposeAll())
  const browser = { listOpenPages: () => [], releaseAgentControlForThread() {} }
  const invoke = (key, ...args) => handlers.get(IPC_CHANNELS[key])({}, ...args)
  const cleanup = registerIpcHandlers(db, runtime, subAgents, shell, localShell, browser,
    { onUpdate() {} }, () => null, {}, {}, {})
  if (cleanup) t.after(cleanup)
  return { db, runtime, invoke, task, notifications, dir, load, subAgents, shell, localShell }
}
