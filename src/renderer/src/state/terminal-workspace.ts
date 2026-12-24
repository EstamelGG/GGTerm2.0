import { closeShellPane } from './shell-sessions'

export interface InteractiveTerminalSession {
  id: string
  paneKey: string
  mode: 'local' | 'remote'
  hostId?: string
  title: string
  createdAt: number
  requestId?: string
}

export type TerminalSelection = {
  kind: 'interactive' | 'readonly'
  id: string
}

export interface TerminalWorkspaceState {
  sessions: InteractiveTerminalSession[]
  selection: TerminalSelection | null
  dismissedReadonlyIds: string[]
  readonlySessionIds: string[]
}

const EMPTY_WORKSPACE: TerminalWorkspaceState = {
  sessions: [],
  selection: null,
  dismissedReadonlyIds: [],
  readonlySessionIds: []
}

const DISMISSED_READONLY_STORAGE_KEY = 'ggterm2.dismissed-readonly-sessions.v1'

function readPersistedDismissedReadonlyIds(): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = window.localStorage.getItem(DISMISSED_READONLY_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === 'string' && value.length > 0)
        : []
    )
  } catch {
    return new Set()
  }
}

const persistedDismissedReadonlyIds = readPersistedDismissedReadonlyIds()

function persistDismissedReadonlyIds(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      DISMISSED_READONLY_STORAGE_KEY,
      JSON.stringify(Array.from(persistedDismissedReadonlyIds))
    )
  } catch {
    // Ignore storage failures; the current runtime still keeps the dismissal.
  }
}

function createEmptyWorkspace(): TerminalWorkspaceState {
  return {
    sessions: [],
    selection: null,
    dismissedReadonlyIds: Array.from(persistedDismissedReadonlyIds),
    readonlySessionIds: []
  }
}

const workspaces = new Map<string, TerminalWorkspaceState>()
const listeners = new Set<() => void>()
let workspaceVersion = 0

function notifyListeners(): void {
  workspaceVersion += 1
  for (const listener of listeners) listener()
}

function updateWorkspace(
  workspaceKey: string,
  updater: (current: TerminalWorkspaceState) => TerminalWorkspaceState
): TerminalWorkspaceState {
  const current = workspaces.get(workspaceKey) ?? createEmptyWorkspace()
  const next = updater(current)
  if (next === current) return current
  workspaces.set(workspaceKey, next)
  notifyListeners()
  return next
}

export function getTerminalWorkspaceKey(
  contextMode: 'session' | 'asset',
  tabId: string
): string {
  return `${contextMode}:${tabId}`
}

export function createTerminalRequestId(): string {
  return `terminal-request-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function subscribeTerminalWorkspace(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getTerminalWorkspaceSnapshot(
  workspaceKey: string
): TerminalWorkspaceState {
  return workspaces.get(workspaceKey) ?? EMPTY_WORKSPACE
}

export function getTerminalWorkspacesVersion(): number {
  return workspaceVersion
}

export function createInteractiveTerminalSession(
  workspaceKey: string,
  input: {
    mode: 'local' | 'remote'
    hostId?: string
    title?: string
    requestId?: string
  }
): InteractiveTerminalSession {
  const current = workspaces.get(workspaceKey) ?? EMPTY_WORKSPACE
  if (input.requestId) {
    const existing = current.sessions.find(
      (session) => session.requestId === input.requestId
    )
    if (existing) {
      updateWorkspace(workspaceKey, (state) => ({
        ...state,
        selection: { kind: 'interactive', id: existing.id }
      }))
      return existing
    }
  }
  const id = `terminal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const session: InteractiveTerminalSession = {
    id,
    paneKey: `terminal:${workspaceKey}:${id}`,
    mode: input.mode,
    ...(input.hostId ? { hostId: input.hostId } : {}),
    title:
      input.title?.trim() ||
      (input.mode === 'local' ? '本地终端' : '远程终端'),
    createdAt: Date.now(),
    ...(input.requestId ? { requestId: input.requestId } : {})
  }
  updateWorkspace(workspaceKey, (state) => ({
    ...state,
    sessions: [session, ...state.sessions],
    selection: { kind: 'interactive', id: session.id }
  }))
  return session
}

export function selectTerminalSession(
  workspaceKey: string,
  selection: TerminalSelection | null
): void {
  if (selection?.kind === 'readonly' && persistedDismissedReadonlyIds.delete(selection.id)) {
    persistDismissedReadonlyIds()
  }
  updateWorkspace(workspaceKey, (state) => {
    const dismissedReadonlyIds =
      selection?.kind === 'readonly' && state.dismissedReadonlyIds.includes(selection.id)
        ? state.dismissedReadonlyIds.filter((id) => id !== selection.id)
        : state.dismissedReadonlyIds
    return {
      ...state,
      selection,
      dismissedReadonlyIds
    }
  })
}

export function dismissReadonlyTerminalSession(
  workspaceKey: string,
  sessionId: string
): void {
  dismissReadonlyTerminalSessions(workspaceKey, [sessionId])
}

export function dismissReadonlyTerminalSessions(
  workspaceKey: string,
  sessionIds: string[]
): void {
  const uniqueIds = [...new Set(sessionIds)]
  if (uniqueIds.length === 0) return
  let persistedChanged = false
  for (const sessionId of uniqueIds) {
    if (persistedDismissedReadonlyIds.has(sessionId)) continue
    persistedDismissedReadonlyIds.add(sessionId)
    persistedChanged = true
  }
  if (persistedChanged) {
    persistDismissedReadonlyIds()
  }
  const idSet = new Set(uniqueIds)
  updateWorkspace(workspaceKey, (state) => {
    const nextDismissed = uniqueIds.filter(
      (sessionId) => !state.dismissedReadonlyIds.includes(sessionId)
    )
    const selection =
      state.selection?.kind === 'readonly' && idSet.has(state.selection.id)
        ? null
        : state.selection
    if (nextDismissed.length === 0 && selection === state.selection) return state
    return {
      ...state,
      selection,
      dismissedReadonlyIds:
        nextDismissed.length === 0
          ? state.dismissedReadonlyIds
          : [...state.dismissedReadonlyIds, ...nextDismissed]
    }
  })
}

export function syncReadonlyTerminalSessions(
  workspaceKey: string,
  sessionIds: string[]
): void {
  updateWorkspace(workspaceKey, (state) => {
    if (
      state.readonlySessionIds.length === sessionIds.length &&
      state.readonlySessionIds.every((id, index) => id === sessionIds[index])
    ) {
      return state
    }
    return { ...state, readonlySessionIds: sessionIds }
  })
}

export function bindInteractiveTerminalHost(
  workspaceKey: string,
  sessionId: string,
  hostId: string,
  title: string
): void {
  updateWorkspace(workspaceKey, (state) => {
    let changed = false
    const sessions = state.sessions.map((session) => {
      if (session.id !== sessionId) return session
      if (session.hostId === hostId && session.title === title) return session
      changed = true
      return { ...session, hostId, title }
    })
    return changed ? { ...state, sessions } : state
  })
}

export function closeInteractiveTerminalSession(
  workspaceKey: string,
  sessionId: string
): void {
  closeInteractiveTerminalSessions(workspaceKey, [sessionId])
}

export function closeInteractiveTerminalSessions(
  workspaceKey: string,
  sessionIds: string[]
): void {
  const current = workspaces.get(workspaceKey) ?? EMPTY_WORKSPACE
  const idSet = new Set(sessionIds)
  const targets = current.sessions.filter((session) => idSet.has(session.id))
  if (targets.length === 0) return
  for (const target of targets) {
    void closeShellPane(target.paneKey)
  }
  updateWorkspace(workspaceKey, (state) => {
    const sessions = state.sessions.filter((session) => !idSet.has(session.id))
    const selection =
      state.selection?.kind === 'interactive' && idSet.has(state.selection.id)
        ? sessions[0]
          ? { kind: 'interactive' as const, id: sessions[0].id }
          : null
        : state.selection
    return { ...state, sessions, selection }
  })
}

export function duplicateInteractiveTerminalSession(
  workspaceKey: string,
  sessionId: string
): InteractiveTerminalSession | null {
  const current = workspaces.get(workspaceKey) ?? EMPTY_WORKSPACE
  const targetIndex = current.sessions.findIndex(
    (session) => session.id === sessionId
  )
  const target = targetIndex >= 0 ? current.sessions[targetIndex] : null
  if (!target) return null
  const id = `terminal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const duplicate: InteractiveTerminalSession = {
    id,
    paneKey: `terminal:${workspaceKey}:${id}`,
    mode: target.mode,
    ...(target.hostId ? { hostId: target.hostId } : {}),
    title: target.title,
    createdAt: Date.now()
  }
  updateWorkspace(workspaceKey, (state) => {
    const index = state.sessions.findIndex((session) => session.id === sessionId)
    const sessions = [...state.sessions]
    sessions.splice(index >= 0 ? index + 1 : 0, 0, duplicate)
    return {
      ...state,
      sessions,
      selection: { kind: 'interactive', id: duplicate.id }
    }
  })
  return duplicate
}

export function disposeTerminalWorkspace(workspaceKey: string): void {
  const current = workspaces.get(workspaceKey)
  if (!current) return
  for (const session of current.sessions) {
    void closeShellPane(session.paneKey)
  }
  workspaces.delete(workspaceKey)
  notifyListeners()
}

export function countLocalTerminalSessions(workspaceKey: string): number {
  const current = workspaces.get(workspaceKey)
  return current?.sessions.filter((session) => session.mode === 'local').length ?? 0
}

export function countVisibleTerminalSessions(workspaceKey: string): number {
  const current = workspaces.get(workspaceKey)
  if (!current) return 0
  const dismissed = new Set(current.dismissedReadonlyIds)
  const visibleReadonlyCount = current.readonlySessionIds.filter(
    (sessionId) => !dismissed.has(sessionId)
  ).length
  return current.sessions.length + visibleReadonlyCount
}
