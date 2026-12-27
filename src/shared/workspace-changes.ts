import type { ThreadChange, WorkspaceChanges, WorkspaceChangeScope } from './ipc'
import type { AppSettings, BootstrapPayload, ChatMessage, HostRecord, ThreadRecord } from './types'

interface WorkspaceSource {
  listHosts(): HostRecord[]
  listFolders(): BootstrapPayload['folders']
  listProjects(): BootstrapPayload['projects']
  listThreads(): ThreadRecord[]
  listThreadsByIds(ids: readonly string[]): ThreadRecord[]
  listMessagesByThread(threadId: string): ChatMessage[]
  getSettings(): AppSettings
}

// Keep a single request per thread. A later title edit must not drop the
// history or project refresh requested when that thread was created.
export class WorkspaceBatch {
  private readonly scopes = new Set<Exclude<WorkspaceChangeScope, ThreadChange>>()
  private readonly byId = new Map<string, ThreadChange>()

  get size() { return this.scopes.size + this.byId.size }

  add(change: WorkspaceChangeScope) {
    if (typeof change === 'string') {
      this.scopes.add(change)
      return
    }
    if (!change.threadId) return
    const previous = this.byId.get(change.threadId)
    if (previous?.kind === 'threadHistory' && (previous.includeProjects || change.kind === 'threadMetadata')) return
    this.byId.set(change.threadId, change)
  }

  drain(): WorkspaceChangeScope[] {
    const batch = [...this.scopes, ...this.byId.values()]
    this.scopes.clear()
    this.byId.clear()
    return batch
  }
}

// History reads are opt-in. Never run startup reconciliation for a notification.
export function readWorkspaceChanges(
  scopes: WorkspaceChangeScope[],
  source: WorkspaceSource,
  authorizations: (threads: ThreadRecord[], hosts: HostRecord[]) => BootstrapPayload['resourceAuthorizations']
): WorkspaceChanges {
  const requested = new Set(scopes)
  const ids = new Set<string>()
  const history = new Set<string>()
  for (const scope of scopes) {
    if (typeof scope === 'string' || !scope?.threadId) continue
    ids.add(scope.threadId)
    if (scope.kind === 'threadHistory') {
      history.add(scope.threadId)
      if (scope.includeProjects) requested.add('projects')
    }
  }
  const changes: WorkspaceChanges = {}
  const assets = requested.has('hosts') || requested.has('folders')
  const projects = requested.has('projects')
  const allThreads = projects || requested.has('threadMetadata')
  if (projects) changes.projects = source.listProjects()
  if (assets || allThreads || ids.size) {
    const hosts = source.listHosts()
    const threads = assets || allThreads ? source.listThreads() : source.listThreadsByIds([...ids])
    const grants = authorizations(threads, hosts)
    if (assets) {
      changes.folders = source.listFolders()
      changes.hosts = hosts
    }
    if (assets || allThreads) changes.resourceAuthorizations = grants
    if (allThreads) changes.threads = threads
    else if (ids.size) {
      changes.threadPatch = assets
        ? { threads: threads.filter(thread => ids.has(thread.id)) }
        : { threads, resourceAuthorizations: grants }
    }
    if (history.size) {
      changes.changedHistories = Object.fromEntries(threads
        .filter(thread => history.has(thread.id))
        .map(thread => [thread.id, source.listMessagesByThread(thread.id)]))
    }
  }
  if (requested.has('mcp') || requested.has('scheduledTasks')) {
    const settings = source.getSettings()
    if (requested.has('mcp')) changes.mcpClients = settings.mcpClients
    if (requested.has('scheduledTasks')) changes.scheduledTasks = settings.scheduledTasks
  }
  return changes
}
