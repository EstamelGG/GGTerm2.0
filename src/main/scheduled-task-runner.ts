import { errorMessage } from '@shared/error-message'
import { translate } from '@shared/i18n'
import { getNextScheduledRunAt } from '@shared/scheduled-tasks'
import type { AppSettings, ScheduledTask, ScheduledTaskRunStatus } from '@shared/types'
import type { GGTermDatabase } from './db/database'

export type ScheduledTaskTerminalStatus = Exclude<ScheduledTaskRunStatus, 'idle' | 'running'>

export interface ScheduledTaskRun {
  threadId: string
  messageId: string
}

export interface ScheduledTaskFinish extends ScheduledTaskRun {
  status: ScheduledTaskTerminalStatus
  error?: string
}

export type ScheduledTaskStartResult =
  | { ok: true; threadId: string }
  | { ok: false; error: string }

export interface ScheduledTaskRunnerOptions {
  db: Pick<GGTermDatabase, 'getSettings' | 'saveSettings'>
  start: (
    task: ScheduledTask,
    settings: AppSettings,
    onFinish: (result: ScheduledTaskFinish) => void
  ) => ScheduledTaskRun
  onChange: () => void
  notify: (task: ScheduledTask, status: ScheduledTaskTerminalStatus, error?: string) => void
  now?: () => number
}

function nextRun(task: ScheduledTask, now: number): { at: number | null; error?: string } {
  if (!task.enabled || task.schedule.kind === 'once') return { at: null }
  try {
    const at = getNextScheduledRunAt(task.schedule, now)
    return at !== null && Number.isFinite(at) && at > now
      ? { at }
      : { at: null, error: translate("启动计划任务失败") }
  } catch (error) {
    // A no-longer-supported time zone must not block the rest of the queue.
    return { at: null, error: errorMessage(error) }
  }
}

export class ScheduledTaskRunner {
  private readonly active = new Map<string, ScheduledTask>()
  private readonly now: () => number

  constructor(private readonly options: ScheduledTaskRunnerOptions) {
    this.now = options.now ?? Date.now
  }

  run(taskId: string): ScheduledTaskStartResult {
    const settings = this.options.db.getSettings()
    const task = settings.scheduledTasks.find(item => item.id === taskId)
    if (!task) return { ok: false, error: translate("计划任务不存在") }
    if (this.active.has(taskId) || task.lastRunStatus === 'running') {
      return { ok: false, error: translate("正在处理计划任务") }
    }

    const now = this.now()
    const next = nextRun(task, now)
    // Persist the reservation before starting work. After a crash a one-shot must not replay.
    const running: ScheduledTask = {
      ...task,
      enabled: task.enabled && task.schedule.kind !== 'once',
      lastRunAt: now,
      lastRunStatus: 'running',
      lastRunError: undefined,
      nextRunAt: next.at,
      updatedAt: now
    }
    this.options.db.saveSettings({
      scheduledTasks: settings.scheduledTasks.map(item => item.id === taskId ? running : item)
    })
    this.active.set(taskId, running)

    let run: ScheduledTaskRun | undefined
    const early: ScheduledTaskFinish[] = []
    const finish = (result: ScheduledTaskFinish) => {
      if (this.active.get(taskId) !== running) return
      if (!run) {
        // A provider may finish synchronously before start returns its message ID.
        early.push(result)
        return
      }
      if (result.threadId !== run.threadId || result.messageId !== run.messageId) return
      this.finish(running, result.status, result.error)
    }

    try {
      if (next.error) throw new Error(next.error)
      if (!task.prompt.trim()) throw new Error(translate("计划任务内容不能为空"))
      run = this.options.start(task, settings, finish)
    } catch (error) {
      const message = errorMessage(error)
      this.finish(running, 'failed', message)
      return { ok: false, error: message }
    }
    this.updateRunning(running, { lastRunThreadId: run.threadId })
    for (const result of early) finish(result)
    return { ok: true, threadId: run.threadId }
  }

  tick(): void {
    const now = this.now()
    for (const task of this.options.db.getSettings().scheduledTasks) {
      if (task.lastRunStatus === 'running' || !task.enabled) continue
      if (task.nextRunAt !== null && task.nextRunAt <= now) {
        this.run(task.id)
      }
    }
  }

  recoverInterrupted(): void {
    const now = this.now()
    const recovered: ScheduledTask[] = []
    const scheduledTasks = this.options.db.getSettings().scheduledTasks.map(task => {
      if (task.lastRunStatus !== 'running' || this.active.has(task.id)) return task
      const enabled = task.enabled && task.schedule.kind !== 'once'
      const updated: ScheduledTask = {
        ...task,
        enabled,
        nextRunAt: enabled && task.nextRunAt !== null && task.nextRunAt > now
          ? task.nextRunAt
          : nextRun(task, now).at,
        lastRunStatus: 'interrupted',
        lastRunError: translate("会话已中断，命令可能未完成"),
        updatedAt: now
      }
      recovered.push(updated)
      return updated
    })
    if (recovered.length === 0) return
    this.options.db.saveSettings({ scheduledTasks })
    this.options.onChange()
    for (const task of recovered) this.notify(task, 'interrupted', task.lastRunError)
  }

  private updateRunning(running: ScheduledTask, patch: Partial<ScheduledTask>): ScheduledTask | null {
    const { scheduledTasks } = this.options.db.getSettings()
    const latest = scheduledTasks.find(task => task.id === running.id)
    if (
      !latest ||
      latest.createdAt !== running.createdAt ||
      latest.lastRunAt !== running.lastRunAt ||
      latest.lastRunStatus !== 'running'
    ) return null
    const updated = { ...latest, ...patch, updatedAt: this.now() }
    this.options.db.saveSettings({
      scheduledTasks: scheduledTasks.map(task => task === latest ? updated : task)
    })
    this.options.onChange()
    return updated
  }

  private finish(running: ScheduledTask, status: ScheduledTaskTerminalStatus, error?: string): void {
    this.active.delete(running.id)
    const updated = this.updateRunning(running, {
      lastRunStatus: status,
      lastRunError: status === 'completed' ? undefined : error
    })
    if (updated) this.notify(updated, status, updated.lastRunError)
  }

  private notify(task: ScheduledTask, status: ScheduledTaskTerminalStatus, error?: string): void {
    if (task.notification === 'never') return
    if (task.notification === 'important' && (status === 'completed' || status === 'cancelled')) return
    try {
      this.options.notify(task, status, error)
    } catch (error) {
      // A desktop notification failure cannot change the persisted run outcome.
      console.warn('Scheduled task notification failed', error)
    }
  }
}
