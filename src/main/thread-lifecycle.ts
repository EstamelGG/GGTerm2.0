import path from 'node:path'
import { translate } from '@shared/i18n'
import type { GGTermDatabase } from './db/database'
import type { AgentRuntime } from './agent/runtime'
import type { SubAgentManager } from './agent/subagent-manager'
import type { ThreadTurns } from './agent/thread-turns'
import type { BrowserController } from './browser/browser-controller'
import type { ShellSessionManager } from './shell/shell-session-manager'
import { aiDebugStore } from './agent/ai-debug-store'
import {
  getResourceLibraryRoot,
  getSessionDirName,
  removeResourceLibraryEntryByName
} from './local/resource-library'

interface ThreadServices {
  turns: ThreadTurns
  runtime: Pick<AgentRuntime, 'approvalGate' | 'userChoiceGate' | 'secretGate'>
  subAgents: Pick<SubAgentManager, 'stopThread'>
  shells: Pick<ShellSessionManager, 'closeShellSessionsForThread' | 'clearArchivedSessionsForThread'>[]
  browser: Pick<BrowserController, 'releaseAgentControlForThread'>
  changed: () => void
}

// Main and child executors share a database, even when the originating turn is gone.
const lifecycles = new WeakMap<GGTermDatabase, ThreadLifecycle>()

export function threadLifecycleFor(db: GGTermDatabase): ThreadLifecycle | undefined {
  return lifecycles.get(db)
}

export class ThreadLifecycle {
  private readonly closing = new Map<string, Promise<boolean>>()
  private readonly writes = new Map<string, Set<Promise<unknown>>>()

  constructor(private readonly db: GGTermDatabase, private readonly services: ThreadServices) {
    lifecycles.set(db, this)
  }

  dispose(): void {
    if (lifecycles.get(this.db) === this) lifecycles.delete(this.db)
  }

  isClosing(threadId: string): boolean {
    return this.closing.has(threadId)
  }

  assertOpen(threadId: string): void {
    if (this.isClosing(threadId)) throw new Error(translate("会话已断开"))
  }

  requireThread(threadId: string): void {
    this.assertOpen(threadId)
    if (!this.db.hasThread(threadId)) {
      throw new Error(translate("会话不存在"))
    }
  }

  ownerOfFile(resolvedPath: string): string | undefined {
    const relative = path.relative(path.join(getResourceLibraryRoot(), 'sessions'), resolvedPath)
    if (path.isAbsolute(relative)) return
    const [name] = relative.split(path.sep)
    if (!name || name === '..') return
    // Legacy IDs can have a sanitized directory name. Normal IDs need only one lookup.
    const owner = this.db.hasThread(name) ? name
      : this.db.listThreads().find(item => getSessionDirName(item.id) === name)?.id
    if (!owner) throw new Error(translate("会话不存在"))
    this.assertOpen(owner)
    return owner
  }

  track<T>(threadId: string, operation: Promise<T>): Promise<T> {
    const writes = this.writes.get(threadId) ?? new Set<Promise<unknown>>()
    this.writes.set(threadId, writes)
    writes.add(operation)
    return operation.finally(() => {
      writes.delete(operation)
      if (writes.size === 0) this.writes.delete(threadId)
    })
  }

  delete(threadId: string): Promise<boolean> {
    const pending = this.closing.get(threadId)
    if (pending) return pending
    // Abort in this tick, before a queued completion can advance the next turn.
    // Abort listeners may re-enter delete(), so publish the shared promise first.
    let begin!: (result: Promise<boolean>) => void
    const operation = new Promise<boolean>(resolve => { begin = resolve })
    this.closing.set(threadId, operation)
    begin(this.drainAndDelete(threadId).finally(() => this.closing.delete(threadId)))
    return operation
  }

  private async drainAndDelete(threadId: string): Promise<boolean> {
    if (!this.db.hasThread(threadId)) return false
    const { turns, runtime, subAgents, shells, browser, changed } = this.services
    const closeSessions = () => {
      for (const manager of shells) manager.closeShellSessionsForThread(threadId)
      browser.releaseAgentControlForThread(threadId)
    }
    try {
      const parent = turns.stopAndWait(threadId)
      const children = subAgents.stopThread(threadId)
      runtime.approvalGate.clearThread(threadId)
      runtime.userChoiceGate.clearThread(threadId)
      runtime.secretGate.clearThread(threadId)
      closeSessions()

      await Promise.all([parent, children])
      // The SDK can stop streaming while an approved tool still owns a writer.
      await Promise.allSettled(this.writes.get(threadId) ?? [])
      // A connection attempt may have published a session during cancellation.
      closeSessions()
      if (!this.db.deleteThread(threadId)) return false
      for (const manager of shells) manager.clearArchivedSessionsForThread(threadId)
      turns.clear(threadId)
      aiDebugStore.clear(threadId)
      removeResourceLibraryEntryByName(getSessionDirName(threadId))
      this.db.reclaimSpace()
      return true
    } finally {
      changed()
    }
  }
}
