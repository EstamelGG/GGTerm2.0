export function createComposerPredictionRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `pred-${Date.now()}-${Math.random().toString(36).slice(2)}`
}
