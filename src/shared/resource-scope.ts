import { translate } from './i18n'
import type { ProjectRecord, ResourceScope, ThreadRecord } from './types'

export function uniqueStrings(values: readonly string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const normalized = value.trim()
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
  }
  return result
}

function emptyResourceScope(): ResourceScope {
  return { localDirs: [], localFiles: [], hostIds: [] }
}

function normalizeResourceScope(scope: ResourceScope): ResourceScope {
  const hostIds = uniqueStrings(scope.hostIds)
  const hostAccountScope: Record<string, string[]> = {}
  for (const hostId of hostIds) {
    const accounts = uniqueStrings(scope.hostAccountScope?.[hostId] ?? [])
    if (accounts.length > 0) hostAccountScope[hostId] = accounts
  }
  return {
    localDirs: uniqueStrings(scope.localDirs),
    localFiles: uniqueStrings(scope.localFiles),
    hostIds,
    ...(Object.keys(hostAccountScope).length > 0 ? { hostAccountScope } : {})
  }
}

export function mergeResourceScopes(
  base: ResourceScope,
  additions: readonly ResourceScope[]
): ResourceScope {
  const contributors = [base, ...additions].map(normalizeResourceScope)
  const hostIds = uniqueStrings(contributors.flatMap((scope) => scope.hostIds))
  const hostAccountScope: Record<string, string[]> = {}

  for (const hostId of hostIds) {
    const grants = contributors.filter((scope) => scope.hostIds.includes(hostId))
    let unrestricted = false
    const allowedAccounts: string[] = []
    for (const grant of grants) {
      const restricted = grant.hostAccountScope?.[hostId]
      if (!restricted || restricted.length === 0) {
        unrestricted = true
        break
      }
      allowedAccounts.push(...restricted)
    }
    if (!unrestricted) {
      const normalizedAccounts = uniqueStrings(allowedAccounts)
      if (normalizedAccounts.length > 0) hostAccountScope[hostId] = normalizedAccounts
    }
  }

  return normalizeResourceScope({
    localDirs: contributors.flatMap((scope) => scope.localDirs),
    localFiles: contributors.flatMap((scope) => scope.localFiles),
    hostIds,
    ...(Object.keys(hostAccountScope).length > 0 ? { hostAccountScope } : {})
  })
}

function removeExclusiveResources(
  project: ResourceScope,
  moving: readonly ResourceScope[],
  remaining: readonly ResourceScope[]
): ResourceScope {
  const movedScope = mergeResourceScopes(emptyResourceScope(), moving)
  const remainingScope = mergeResourceScopes(emptyResourceScope(), remaining)
  const remainingDirs = new Set(remainingScope.localDirs)
  const remainingFiles = new Set(remainingScope.localFiles)
  const remainingHosts = new Set(remainingScope.hostIds)
  const exclusiveDirs = new Set(
    movedScope.localDirs.filter((value) => !remainingDirs.has(value))
  )
  const exclusiveFiles = new Set(
    movedScope.localFiles.filter((value) => !remainingFiles.has(value))
  )
  const exclusiveHosts = new Set(
    movedScope.hostIds.filter((value) => !remainingHosts.has(value))
  )

  const hostIds = project.hostIds.filter((hostId) => !exclusiveHosts.has(hostId))
  const hostAccountScope: Record<string, string[]> = {}
  for (const hostId of hostIds) {
    const projectAccounts = project.hostAccountScope?.[hostId]
    const movedAccounts = movedScope.hostAccountScope?.[hostId]
    const remainingAccounts = remainingScope.hostAccountScope?.[hostId]
    const movedHost = movedScope.hostIds.includes(hostId)

    if (!movedHost) {
      if (projectAccounts?.length) hostAccountScope[hostId] = [...projectAccounts]
      continue
    }
    if (!remainingAccounts?.length) continue

    if (!projectAccounts?.length) {
      if (!movedAccounts?.length) {
        hostAccountScope[hostId] = [...remainingAccounts]
      }
      continue
    }

    if (!movedAccounts?.length) {
      hostAccountScope[hostId] = [...remainingAccounts]
      continue
    }

    const remainingSet = new Set(remainingAccounts)
    const accounts = new Set(projectAccounts)
    for (const accountId of movedAccounts) {
      if (!remainingSet.has(accountId)) accounts.delete(accountId)
    }
    for (const accountId of remainingAccounts) accounts.add(accountId)
    if (accounts.size > 0) hostAccountScope[hostId] = uniqueStrings([...accounts])
  }

  return normalizeResourceScope({
    localDirs: project.localDirs.filter((value) => !exclusiveDirs.has(value)),
    localFiles: project.localFiles.filter((value) => !exclusiveFiles.has(value)),
    hostIds,
    ...(Object.keys(hostAccountScope).length > 0 ? { hostAccountScope } : {})
  })
}

export function resourceScopesEqual(left: ResourceScope, right: ResourceScope): boolean {
  return JSON.stringify(normalizeResourceScope(left)) === JSON.stringify(normalizeResourceScope(right))
}

export function getProjectScopeChanges(
  projects: readonly ProjectRecord[],
  threads: readonly ThreadRecord[],
  moving: readonly ThreadRecord[],
  targetProjectId: string | null,
  overrides?: ReadonlyMap<string, ResourceScope>
): Map<string, ResourceScope> {
  const changes = new Map<string, ResourceScope>()
  const byId = new Map(projects.map((project) => [project.id, project]))
  const movingIds = new Set(moving.map((thread) => thread.id))
  const sourceIds = new Set(moving.map((thread) => thread.projectId))

  for (const id of sourceIds) {
    if (!id) continue
    const source = byId.get(id)
    if (!source) continue
    const next = removeExclusiveResources(
      source,
      moving.filter((thread) => thread.projectId === id),
      threads.filter((thread) => thread.projectId === id && !movingIds.has(thread.id))
    )
    if (!resourceScopesEqual(source, next)) changes.set(id, next)
  }

  if (targetProjectId) {
    const target = byId.get(targetProjectId)
    if (!target) throw new Error(translate("项目不存在：{0}", { 0: targetProjectId }))
    // A simultaneous edit affects the destination only. Remove the original grants at the source.
    const additions = overrides ? moving.map((thread) => overrides.get(thread.id) ?? thread) : moving
    const next = mergeResourceScopes(target, additions)
    if (!resourceScopesEqual(target, next)) changes.set(targetProjectId, next)
  }
  return changes
}
