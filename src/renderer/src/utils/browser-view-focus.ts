export function shouldRelinquishBrowserViewFocus(
  isActive: boolean,
  agentLocked: boolean
): boolean {
  return !isActive || agentLocked
}
