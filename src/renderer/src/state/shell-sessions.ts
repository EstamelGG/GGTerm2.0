import { getBridge } from './bridge'
import { disposeShellTerminal } from './shell-terminals'

export type ShellPaneStatus = 'idle' | 'connecting' | 'connected' | 'closed' | 'error'

export interface ShellPaneSnapshot {
  paneKey: string
  targetKey: string | null
  sessionId: string | null
  status: ShellPaneStatus
  error: string | null
  selectedHostId: string
  selectedAccountId: string
  selectedRouteId: string
  selectedDir: string
}

const snapshots = new Map<string, ShellPaneSnapshot>()
const closedPaneKeys = new Set<string>()

export function getShellPaneSnapshot(paneKey: string): ShellPaneSnapshot | undefined {
  return snapshots.get(paneKey)
}

export function markShellPaneActive(paneKey: string): void {
  closedPaneKeys.delete(paneKey)
}

export function saveShellPaneSnapshot(snapshot: ShellPaneSnapshot): void {
  if (closedPaneKeys.has(snapshot.paneKey)) return
  snapshots.set(snapshot.paneKey, snapshot)
}

export function updateShellPaneSnapshot(
  paneKey: string,
  patch: Partial<ShellPaneSnapshot>
): void {
  const previous = snapshots.get(paneKey)
  if (!previous) return
  saveShellPaneSnapshot({ ...previous, ...patch })
}

export function isShellPaneClosed(paneKey: string): boolean {
  return closedPaneKeys.has(paneKey)
}

export async function closeShellPane(paneKey: string): Promise<void> {
  closedPaneKeys.add(paneKey)
  disposeShellTerminal(paneKey)
  const snapshot = snapshots.get(paneKey)
  snapshots.delete(paneKey)
  if (!snapshot?.sessionId) return
  try {
    await getBridge().closeShellSession(snapshot.sessionId)
  } catch {
    // The main process may already have closed the session.
  }
}
