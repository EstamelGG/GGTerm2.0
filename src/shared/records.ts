import type { CreateFolderInput, CreateHostInput, CreateProjectInput, CreateThreadInput } from './ipc'
import { resolveReasoningEffortForModel } from './reasoning-effort'
import type { AppSettings, HostFolder, HostRecord, ProjectRecord, ThreadRecord } from './types'

function recordTimestamps(id: string) {
  const now = Date.now()
  return { id, createdAt: now, updatedAt: now }
}

export function createProjectRecord(id: string, input: CreateProjectInput): ProjectRecord {
  return {
    ...recordTimestamps(id),
    name: input.name.trim(),
    localDirs: input.localDirs,
    localFiles: input.localFiles ?? [],
    hostIds: input.hostIds,
    hostAccountScope: input.hostAccountScope,
    isPinned: false,
    isSample: false,
    activeSubAgentCount: 0
  }
}

export function createHostRecord(id: string, input: CreateHostInput): HostRecord {
  const timestamps = recordTimestamps(id)
  return {
    ...timestamps,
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
    lastUsedAt: timestamps.createdAt
  }
}

export function createFolderRecord(id: string, input: CreateFolderInput): HostFolder {
  return {
    ...recordTimestamps(id),
    name: input.name.trim(),
    parentId: input.parentId
  }
}

export function createThreadRecord(
  id: string,
  options: CreateThreadInput,
  settings: AppSettings
): ThreadRecord {
  return {
    ...recordTimestamps(id),
    title: options.title?.trim() || '临时对话',
    projectId: options.projectId ?? null,
    localDirs: options.localDirs ?? [],
    localFiles: options.localFiles ?? [],
    hostIds: options.hostIds ?? [],
    ...(options.hostAccountScope ? { hostAccountScope: options.hostAccountScope } : {}),
    ...resolveThreadModelSelection(settings, options),
    ...(options.initialModelChange ? { modelChanges: [options.initialModelChange] } : {}),
    isPinned: false,
    isSample: false,
    activeSubAgentCount: 0
  }
}

export function resolveThreadModelSelection(
  settings: AppSettings,
  options: Pick<CreateThreadInput, 'modelId' | 'reasoningEffort'>,
  fallback?: ThreadRecord
) {
  const id = options.modelId?.trim() || fallback?.modelId?.trim() || settings.selectedModelId
  const model = settings.discoveredModels.find((item) => item.id === id || item.modelId === id)
  return {
    modelId: model?.id ?? id,
    reasoningEffort: resolveReasoningEffortForModel(
      model,
      options.reasoningEffort ?? fallback?.reasoningEffort ?? settings.reasoningEffort
    )
  }
}
