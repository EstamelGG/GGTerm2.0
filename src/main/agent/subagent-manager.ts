import type { SubAgentRun } from '@shared/types'
import type { GGTermDatabase } from '../db/database'

/**
 * Coordinates background host investigation sub-agents and streams structured
 * progress events to the right inspector without flooding the center transcript.
 */
export class SubAgentManager {
  private readonly listeners = new Set<(run: SubAgentRun) => void>()

  constructor(private readonly db: GGTermDatabase) {}

  subscribe(listener: (run: SubAgentRun) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  listRuns(): SubAgentRun[] {
    return this.db.listSubAgents()
  }

  togglePause(runId: string): SubAgentRun | null {
    const run = this.db.listSubAgents().find((item) => item.id === runId)
    if (!run) return null

    const nextStatus: SubAgentRun['status'] =
      run.status === 'paused' ? 'running' : run.status === 'running' ? 'paused' : run.status

    const updated: SubAgentRun = {
      ...run,
      status: nextStatus,
      updatedAt: Date.now()
    }
    this.db.upsertSubAgent(updated)
    for (const listener of this.listeners) {
      listener(updated)
    }
    return updated
  }

  recordRun(run: SubAgentRun): SubAgentRun {
    this.db.upsertSubAgent(run)
    for (const listener of this.listeners) {
      listener(run)
    }
    return run
  }
}
