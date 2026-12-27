import { createHostDependencyResolver } from '@shared/host-utils'
import type { HostRecord, SessionResourceAuthorization, ThreadRecord } from '@shared/types'

type ResourceScope = Pick<ThreadRecord, 'id' | 'hostIds' | 'localDirs' | 'localFiles'>
type GrantReader = (threadId: string) => readonly SessionResourceAuthorization[]

export function getWorkspaceAuthorizations(
  threads: readonly ResourceScope[],
  hosts: readonly HostRecord[],
  listTemporaryGrants: GrantReader
): SessionResourceAuthorization[] {
  const result: SessionResourceAuthorization[] = []
  // Threads in a project commonly share their ordered scope. Only reuse the
  // dependency traversal for this snapshot, never the temporary grants.
  const expand = createHostDependencyResolver(hosts)
  const scopes = new Map<string, { primary: Set<string>; all: Set<string> }>()
  for (const thread of threads) {
    const threadId = thread.id
    const key = JSON.stringify(thread.hostIds)
    let scope = scopes.get(key)
    if (!scope) {
      const primary = new Set(thread.hostIds)
      const all = new Set(primary.size ? expand(primary) : [])
      scope = { primary, all }
      scopes.set(key, scope)
    }
    for (const resourceId of scope.all) {
      result.push({
        threadId, kind: 'host', resourceId,
        source: scope.primary.has(resourceId) ? 'granted' : 'jump-dependency'
      })
    }
    const granted = {
      host: scope.all, directory: new Set(thread.localDirs), file: new Set(thread.localFiles)
    }
    const temporary = listTemporaryGrants(threadId)
    const seen = new Set<string>()
    for (const { kind, resourceId, expiresAt } of temporary) {
      const key = kind + '\u0000' + resourceId
      if (granted[kind].has(resourceId) || seen.has(key)) continue
      seen.add(key)
      result.push({ threadId, kind, resourceId, source: 'temporary',
        ...(expiresAt !== undefined ? { expiresAt } : {}) })
    }
    for (const kind of ['directory', 'file'] as const) {
      for (const resourceId of granted[kind]) result.push({ threadId, kind, resourceId, source: 'granted' })
    }
  }
  return result
}

// Derive permanent access from the current selection. Older snapshots can
// still contain permissions removed by a recent project or thread edit.
export function getSessionAuthorizations(
  scope: ResourceScope,
  hosts: readonly HostRecord[],
  snapshot: readonly SessionResourceAuthorization[],
  sessionTempDir: string | null
): SessionResourceAuthorization[] {
  const tempDir = scope.localDirs.length === 0 ? sessionTempDir : null
  const now = Date.now()
  const result = getWorkspaceAuthorizations([scope], hosts, threadId =>
    snapshot.filter(entry =>
      entry.threadId === threadId && entry.source === 'temporary' &&
      (entry.expiresAt === undefined || entry.expiresAt > now) &&
      !(entry.kind === 'directory' && entry.resourceId === tempDir)
    )
  )
  if (tempDir) {
    result.push({ threadId: scope.id, kind: 'directory', resourceId: tempDir, source: 'session-temp' })
  }
  return result
}
