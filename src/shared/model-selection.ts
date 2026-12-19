import { resolveReasoningEffortForModel } from './reasoning-effort'
import type { AppSettings, ModelPreset, ModelSelectionChange, ThreadRecord } from './types'

export function resolveModelPreset(
  models: readonly ModelPreset[],
  requestedId: string,
  defaultId: string
): ModelPreset | undefined {
  const find = (id: string) =>
    models.find((model) => model.id === id) ?? models.find((model) => model.modelId === id)
  return find(requestedId) ?? find(defaultId) ?? models[0]
}

type Selection = Pick<ThreadRecord, 'modelId' | 'reasoningEffort'>

function snapshot(selection: Selection, settings: AppSettings) {
  const requested = selection.modelId || settings.selectedModelId
  const model = resolveModelPreset(settings.discoveredModels, requested, settings.selectedModelId)
  const id = model?.id ?? requested
  return {
    id,
    label: model?.label || model?.modelId || id.replace(/^remote:/, ''),
    effort: resolveReasoningEffortForModel(model, selection.reasoningEffort ?? settings.reasoningEffort)
  }
}

// Anchor to the gap between turns. Forks copy the message order but generate new IDs.
export function recordModelChange(
  thread: Pick<ThreadRecord, 'modelId' | 'reasoningEffort' | 'modelChanges'>,
  next: Selection,
  settings: AppSettings,
  messageCount: number
): ModelSelectionChange[] {
  const changes = thread.modelChanges ?? []
  const previous = snapshot(thread, settings)
  const to = snapshot(next, settings)
  if (previous.id === to.id && previous.effort === to.effort) return changes
  return mergeAtBoundary(changes, messageCount, previous, to, Date.now())
}

// Editing the last user message also removes any subsequent resume turns.
export function modelChangesForEdit(thread: ThreadRecord, retainedCount: number): ModelSelectionChange[] {
  const changes = thread.modelChanges ?? []
  const latest = changes.at(-1)
  if (!latest) return []
  if (latest.after <= retainedCount) return changes
  return mergeAtBoundary(changes, retainedCount, latest.from, latest.to, latest.createdAt)
}

function mergeAtBoundary(
  changes: ModelSelectionChange[],
  after: number,
  previous: ModelSelectionChange['from'],
  to: ModelSelectionChange['to'],
  createdAt: number
): ModelSelectionChange[] {
  const retained = changes.filter((change) => change.after < after)
  const from = changes[retained.length]?.from ?? previous
  if (from.id !== to.id || from.effort !== to.effort) {
    retained.push({ after, from, to, createdAt })
  }
  return retained
}
