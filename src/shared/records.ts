import { translate } from './i18n'
import type { CreateFolderInput, CreateHostInput, CreateProjectInput, CreateThreadInput } from './ipc'
import {
  getHostNotesValidationError,
  normalizeHostDefaultConnectionMode,
  normalizeHostNotes
} from './host-utils'
import {
  normalizeProjectCustomCommandName,
  validateProjectCustomCommandName
} from './composer-directives'
import { resolveReasoningEffortForModel } from './reasoning-effort'
import type {
  AppSettings,
  HostFolder,
  HostRecord,
  ProjectCustomCommand,
  ProjectRecord,
  ThreadRecord
} from './types'

function recordTimestamps(id: string) {
  const now = Date.now()
  return { id, createdAt: now, updatedAt: now }
}

export function normalizeProjectPrompt(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim().length > 0 ? value : undefined
}

export function normalizeProjectCustomCommands(
  value: unknown
): ProjectCustomCommand[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: ProjectCustomCommand[] = []
  const seenNames = new Set<string>()
  const seenIds = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const command = normalizeProjectCustomCommandName(
      typeof record.command === 'string' ? record.command : ''
    )
    if (!command || validateProjectCustomCommandName(command) || seenNames.has(command)) {
      continue
    }
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : ''
    if (!prompt) continue
    const requestedId = typeof record.id === 'string' ? record.id.trim() : ''
    let id = requestedId || `project-command-${command}`
    let suffix = 2
    while (seenIds.has(id)) {
      id = `${requestedId || `project-command-${command}`}-${suffix}`
      suffix += 1
    }
    seenIds.add(id)
    seenNames.add(command)
    const description =
      typeof record.description === 'string' ? record.description.trim() : ''
    result.push({
      id,
      command,
      ...(description ? { description } : {}),
      prompt
    })
  }
  return result.length > 0 ? result : undefined
}

export function createProjectRecord(id: string, input: CreateProjectInput): ProjectRecord {
  const prompt = normalizeProjectPrompt(input.prompt)
  const customCommands = normalizeProjectCustomCommands(input.customCommands)
  return {
    ...recordTimestamps(id),
    name: input.name.trim(),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(customCommands ? { customCommands } : {}),
    localDirs: input.localDirs,
    localFiles: input.localFiles ?? [],
    hostIds: input.hostIds,
    hostAccountScope: input.hostAccountScope,
    isPinned: false,
    activeSubAgentCount: 0
  }
}

export function createHostRecord(id: string, input: CreateHostInput): HostRecord {
  const timestamps = recordTimestamps(id)
  const notes = normalizeHostNotes(input.notes)
  const notesError = getHostNotesValidationError(notes)
  if (notesError) throw new Error(notesError)
  const defaultConnectionMode = normalizeHostDefaultConnectionMode(input.defaultConnectionMode)
  return {
    ...timestamps,
    alias: input.alias.trim(),
    hostname: input.hostname.trim(),
    port: input.port || 22,
    username: input.username.trim() || 'root',
    folderId: input.folderId ?? null,
    ...(notes ? { notes } : {}),
    authMethod: input.authMethod,
    accounts: input.accounts,
    addresses: input.addresses,
    jumpChains: input.jumpChains,
    ...(defaultConnectionMode ? { defaultConnectionMode } : {}),
    isPinned: false,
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
    title: options.title?.trim() || translate("临时对话"),
    projectId: options.projectId ?? null,
    localDirs: options.localDirs ?? [],
    localFiles: options.localFiles ?? [],
    hostIds: options.hostIds ?? [],
    ...(options.hostAccountScope ? { hostAccountScope: options.hostAccountScope } : {}),
    ...resolveThreadModelSelection(settings, options),
    ...(options.initialModelChange ? { modelChanges: [options.initialModelChange] } : {}),
    isPinned: false,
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
