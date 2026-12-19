export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function nonEmptyErrorMessage(error: unknown): string {
  return errorMessage(error) || String(error)
}
