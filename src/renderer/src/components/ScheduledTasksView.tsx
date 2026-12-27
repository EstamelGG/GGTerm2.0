import { translate } from '@shared/i18n'
import { useMemo, useState } from 'react'
import type {
  ApprovalPolicy,
  HostRecord,
  ModelPreset,
  ProjectRecord,
  ReasoningEffort,
  ScheduledTask,
  ScheduledTaskNotification,
  ScheduledTaskSchedule
} from '@shared/types'
import { formatScheduledRunAt, getLocalTimezone, getNextScheduledRunAt } from '@shared/scheduled-tasks'
import { ConfirmDialog } from './ConfirmDialog'
import { Modal } from './Modal'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  CheckIcon,
  ClockTaskIcon,
  CloseIcon,
  EditPencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon
} from './Icons'
import { Select, type SelectOption } from './Select'

interface ScheduledTasksViewProps {
  tasks: ScheduledTask[]
  projects: ProjectRecord[]
  hosts: HostRecord[]
  models: ModelPreset[]
  defaultModelId: string
  defaultReasoningEffort: ReasoningEffort
  defaultApprovalPolicy: ApprovalPolicy
  onSave: (tasks: ScheduledTask[]) => Promise<void>
  onRun: (taskId: string) => Promise<{ ok: boolean; error?: string; threadId?: string }>
  onOpenThread: (threadId: string) => void
  onOpenHostPicker: (currentIds: string[], onConfirmed: (hostIds: string[]) => void) => void
}

type Draft = {
  id: string | null
  name: string
  prompt: string
  scheduleKind: ScheduledTaskSchedule['kind']
  onceAt: string
  intervalMinutes: string
  dailyTime: string
  weekdays: number[]
  dayOfMonth: string
  timezone: string
  projectId: string
  hostIds: string[]
  runOnThisComputer: boolean
  newThreadEachRun: boolean
  notification: ScheduledTaskNotification
  modelId: string
  reasoningEffort: ReasoningEffort
}

type PendingConfirmation =
  | { kind: 'delete'; taskId: string; taskName: string }
  | {
      kind: 'toggle'
      taskId: string
      taskName: string
      currentlyEnabled: boolean
      scheduleLabel: string
    }

function createWeekdayOptions() {
  return [[1, translate("周一")], [2, translate("周二")], [3, translate("周三")], [4, translate("周四")], [5, translate("周五")], [6, translate("周六")], [7, translate("周日")]] as const
}
const TIMEZONE_OPTIONS = ['Asia/Shanghai', 'UTC', 'America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo']
function createScheduleOptions(): SelectOption[] {
  return [
    { value: 'interval', label: translate("每隔一段时间") },
    { value: 'daily', label: translate("每天") },
    { value: 'weekdays', label: translate("每个工作日") },
    { value: 'weekly', label: translate("每周指定日期") },
    { value: 'monthly', label: translate("每月指定日期") },
    { value: 'once', label: translate("一次性") }
  ]
}
function createNotificationOptions(): SelectOption[] {
  return [
    { value: 'important', label: translate("重要更新") },
    { value: 'always', label: translate("每次运行") },
    { value: 'never', label: translate("不通知") }
  ]
}
function createReasoningOptions(): SelectOption[] {
  return [
    { value: 'low', label: translate("低") },
    { value: 'medium', label: translate("中") },
    { value: 'high', label: translate("高") },
    { value: 'xhigh', label: translate("很高") }
  ]
}

function toLocalInput(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function emptyDraft(modelId: string, reasoningEffort: ReasoningEffort): Draft {
  return {
    id: null,
    name: '',
    prompt: '',
    scheduleKind: 'daily',
    onceAt: toLocalInput(Date.now() + 30 * 60_000),
    intervalMinutes: '60',
    dailyTime: '09:00',
    weekdays: [1, 2, 3, 4, 5],
    dayOfMonth: '1',
    timezone: getLocalTimezone(),
    projectId: '',
    hostIds: [],
    runOnThisComputer: true,
    newThreadEachRun: true,
    notification: 'important',
    modelId,
    reasoningEffort
  }
}

function draftFromTask(task: ScheduledTask): Draft {
  const schedule = task.schedule
  return {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    scheduleKind: schedule.kind,
    onceAt: schedule.kind === 'once' ? toLocalInput(schedule.at) : toLocalInput(Date.now() + 30 * 60_000),
    intervalMinutes: schedule.kind === 'interval' ? String(schedule.everyMinutes) : '60',
    dailyTime: 'time' in schedule ? schedule.time : '09:00',
    weekdays: schedule.kind === 'weekly' ? schedule.weekdays : [1, 2, 3, 4, 5],
    dayOfMonth: schedule.kind === 'monthly' ? String(schedule.dayOfMonth) : '1',
    timezone: schedule.timezone,
    projectId: task.projectId ?? '',
    hostIds: task.hostIds,
    runOnThisComputer: task.runOnThisComputer,
    newThreadEachRun: task.newThreadEachRun,
    notification: task.notification,
    modelId: task.modelId,
    reasoningEffort: task.reasoningEffort
  }
}

function scheduleFromDraft(draft: Draft): ScheduledTaskSchedule | null {
  if (draft.scheduleKind === 'once') {
    const at = new Date(draft.onceAt).getTime()
    return Number.isFinite(at) ? { kind: 'once', at, timezone: draft.timezone } : null
  }
  if (draft.scheduleKind === 'interval') {
    const everyMinutes = Math.max(1, Number(draft.intervalMinutes))
    return Number.isFinite(everyMinutes) ? { kind: 'interval', everyMinutes, timezone: draft.timezone } : null
  }
  if (draft.scheduleKind === 'daily' || draft.scheduleKind === 'weekdays') {
    return { kind: draft.scheduleKind, time: draft.dailyTime, timezone: draft.timezone }
  }
  if (draft.scheduleKind === 'weekly') {
    return { kind: 'weekly', time: draft.dailyTime, weekdays: draft.weekdays.length > 0 ? draft.weekdays : [1], timezone: draft.timezone }
  }
  const dayOfMonth = Math.min(31, Math.max(1, Number(draft.dayOfMonth)))
  return Number.isFinite(dayOfMonth) ? { kind: 'monthly', time: draft.dailyTime, dayOfMonth, timezone: draft.timezone } : null
}

function scheduleLabel(schedule: ScheduledTaskSchedule): string {
  if (schedule.kind === 'once') return translate("一次性")
  if (schedule.kind === 'interval') return translate("每 {0} 分钟", { 0: schedule.everyMinutes })
  if (schedule.kind === 'daily') return translate("每天 {0}", { 0: schedule.time })
  if (schedule.kind === 'weekdays') return translate("工作日 {0}", { 0: schedule.time })
  if (schedule.kind === 'weekly') return translate("每周 {0} {1}", { 0: schedule.weekdays.map((day) => createWeekdayOptions().find(([value]) => value === day)?.[1]).join(translate("、")), 1: schedule.time })
  return translate("每月 {0} 日 {1}", { 0: schedule.dayOfMonth, 1: schedule.time })
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={onChange} className="flex h-10 w-full items-center justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-left text-[13px] transition-colors hover:bg-[var(--bg-hover)]">
      <span>{label}</span>
      <span className={`relative h-5 w-9 rounded-full transition-colors ${checked ? 'bg-[var(--accent)]' : 'bg-[var(--bg-subtle)]'}`}><span className={`absolute left-0 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} /></span>
    </button>
  )
}

export function ScheduledTasksView({
  tasks = [], projects, hosts, models, defaultModelId, defaultReasoningEffort, defaultApprovalPolicy,
  onSave, onRun, onOpenThread, onOpenHostPicker
}: ScheduledTasksViewProps) {
  const weekdayOptions = createWeekdayOptions()
  const scheduleOptions = createScheduleOptions()
  const notificationOptions = createNotificationOptions()
  const reasoningOptions = createReasoningOptions()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'enabled' | 'running'>('all')
  const [advancedOpen, setAdvancedOpen] = useState(true)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null)
  const visibleTasks = useMemo(() => {
    if (filter === 'enabled') return tasks.filter((task) => task.enabled)
    if (filter === 'running') return tasks.filter((task) => task.lastRunStatus === 'running')
    return tasks
  }, [filter, tasks])

  const saveDraft = async () => {
    if (!draft || !draft.name.trim() || !draft.prompt.trim()) return
    const schedule = scheduleFromDraft(draft)
    if (!schedule) return
    setSaving(true)
    setRunError(null)
    try {
      const now = Date.now()
      const previous = draft.id ? tasks.find((task) => task.id === draft.id) : undefined
      const task: ScheduledTask = {
        id: draft.id ?? `scheduled-${crypto.randomUUID().slice(0, 8)}`,
        name: draft.name.trim(), prompt: draft.prompt.trim(), enabled: previous?.enabled ?? true,
        schedule, projectId: draft.projectId || null, hostIds: draft.hostIds,
        localDirs: previous?.localDirs ?? [], localFiles: previous?.localFiles ?? [],
        approvalPolicy: previous?.approvalPolicy ?? defaultApprovalPolicy,
        modelId: draft.modelId, reasoningEffort: draft.reasoningEffort,
        runOnThisComputer: draft.runOnThisComputer, newThreadEachRun: draft.newThreadEachRun,
        notification: draft.notification, createdAt: previous?.createdAt ?? now, updatedAt: now,
        nextRunAt: getNextScheduledRunAt(schedule, now), lastRunAt: previous?.lastRunAt ?? null,
        lastRunThreadId: previous?.lastRunThreadId ?? null, lastRunStatus: previous?.lastRunStatus ?? 'idle',
        ...(previous?.lastRunError ? { lastRunError: previous.lastRunError } : {})
      }
      await onSave(tasks.some((item) => item.id === task.id) ? tasks.map((item) => item.id === task.id ? task : item) : [task, ...tasks])
      setDraft(null)
    } finally {
      setSaving(false)
    }
  }

  const toggleTask = async (task: ScheduledTask) => {
    const enabled = !task.enabled
    await onSave(tasks.map((item) => item.id === task.id ? { ...item, enabled, nextRunAt: enabled ? getNextScheduledRunAt(item.schedule) : null, updatedAt: Date.now() } : item))
  }
  const removeTask = async (taskId: string) => onSave(tasks.filter((task) => task.id !== taskId))
  const requestDeleteDraft = () => {
    if (!draft?.id || saving) return
    setPendingConfirm({
      kind: 'delete',
      taskId: draft.id,
      taskName: draft.name.trim() || translate("该计划任务")
    })
  }
  const requestToggleTask = (task: ScheduledTask) => {
    setPendingConfirm({
      kind: 'toggle',
      taskId: task.id,
      taskName: task.name,
      currentlyEnabled: task.enabled,
      scheduleLabel: scheduleLabel(task.schedule)
    })
  }
  const confirmPendingAction = async () => {
    const pending = pendingConfirm
    if (!pending) return
    setPendingConfirm(null)
    if (pending.kind === 'delete') {
      setSaving(true)
      setRunError(null)
      try {
        await removeTask(pending.taskId)
        setDraft((current) => (current?.id === pending.taskId ? null : current))
      } finally {
        setSaving(false)
      }
      return
    }
    const target = tasks.find((task) => task.id === pending.taskId)
    if (target) await toggleTask(target)
  }
  const runTask = async (task: ScheduledTask) => {
    setRunError(null)
    const result = await onRun(task.id)
    if (!result.ok) return setRunError(result.error ?? translate("启动计划任务失败"))
    if (result.threadId) onOpenThread(result.threadId)
  }

  const activeCount = tasks.filter((task) => task.enabled).length
  const runningCount = tasks.filter((task) => task.lastRunStatus === 'running').length
  const summaryCards = [
    { key: 'all' as const, label: translate("全部计划"), value: tasks.length },
    { key: 'enabled' as const, label: translate("已启用"), value: activeCount },
    { key: 'running' as const, label: translate("正在执行"), value: runningCount }
  ]
  const emptyMessage =
    filter === 'enabled'
      ? translate("没有已启用的计划任务")
      : filter === 'running'
        ? translate("当前没有正在执行的任务")
        : translate("还没有计划任务")
  const confirmation = (() => {
    if (!pendingConfirm) return null
    if (pendingConfirm.kind === 'delete') {
      return {
        title: translate("删除计划任务？"),
        description: translate("确定删除「{0}」吗？删除后无法恢复。", { 0: pendingConfirm.taskName }),
        confirmLabel: translate("删除"),
        tone: 'danger' as const
      }
    }
    return {
      title: pendingConfirm.currentlyEnabled ? translate("停用计划任务？") : translate("启用计划任务？"),
      description: pendingConfirm.currentlyEnabled
        ? translate("确定停用「{0}」吗？停用后不会再按计划自动执行。", { 0: pendingConfirm.taskName })
        : translate("确定启用「{0}」吗？启用后将按 {1} 自动执行。", { 0: pendingConfirm.taskName, 1: pendingConfirm.scheduleLabel }),
      confirmLabel: pendingConfirm.currentlyEnabled ? translate("停用") : translate("启用"),
      tone: 'primary' as const
    }
  })()
  const modelOptions: SelectOption[] = models.map((model) => ({ value: model.id, label: model.label, sublabel: model.providerName }))
  const timezoneOptions: SelectOption[] = Array.from(new Set([getLocalTimezone(), ...(draft ? [draft.timezone] : []), ...TIMEZONE_OPTIONS])).map((value) => ({ value, label: value }))
  const projectOptions: SelectOption[] = [{ value: '', label: translate("不归入项目") }, ...projects.map((project) => ({ value: project.id, label: project.name }))]

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5"><div className="mx-auto max-w-[820px] space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-[20px] font-semibold text-[var(--ink-primary)]">{translate("计划任务")}</h2><p className="mt-1 text-[13px] text-[var(--ink-secondary)]">{translate("按指定时间自动创建会话并执行 Agent 任务")}</p></div><button type="button" onClick={() => { setRunError(null); setDraft(emptyDraft(defaultModelId, defaultReasoningEffort)) }} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"><PlusIcon size={13} />{(" " + translate("新建计划"))}</button></div>
      <div className="grid grid-cols-3 gap-2">
        {summaryCards.map((card) => {
          const selected = filter === card.key
          return (
            <button
              key={card.key}
              type="button"
              aria-pressed={selected}
              onClick={() => setFilter(card.key)}
              className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                selected
                  ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:border-[var(--border-control)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="text-[11.5px] text-[var(--ink-secondary)]">{card.label}</div>
              <div className="mt-1 text-[18px] font-semibold text-[var(--ink-primary)]">
                {card.value}
              </div>
            </button>
          )
        })}
      </div>
      {runError && <div className="rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-[12.5px] text-[var(--status-err-ink)]">{runError}</div>}
      {draft && (
        <Modal
          open
          onClose={() => {
            if (!saving) setDraft(null)
          }}
          as="form"
          onSubmit={(event) => {
            event.preventDefault()
            void saveDraft()
          }}
          ariaLabelledBy="scheduled-task-dialog-title"
          overlayClassName="backdrop-blur-[1px]"
          className="flex max-h-[min(820px,88dvh)] max-w-[860px] flex-col overflow-clip"
        >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-5 py-3.5">
              <div className="min-w-0">
                <h2
                  id="scheduled-task-dialog-title"
                  className="truncate text-[17px] font-semibold text-[var(--ink-primary)]"
                >
                  {draft.id ? translate("编辑计划任务") : translate("新建计划任务")}
                </h2>
                <p className="mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">{translate("配置执行内容、触发周期与运行范围")}</p>
              </div>
              <button
                type="button"
                onClick={() => setDraft(null)}
                disabled={saving}
                aria-label={translate("关闭计划任务表单")}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
              >
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <div className="grid gap-3">
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={translate("任务名称，例如：每日检查 WireGuard")} className="h-9 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[13px]" />
          <textarea value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} rows={8} placeholder={translate("让 Agent 定期执行什么任务？")} className="min-h-[190px] resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] leading-relaxed" />
          <div className="grid gap-2.5 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--ink-secondary)]">{translate("重复规则")}</span>
              <Select
                ariaLabel={translate("重复规则")}
                value={draft.scheduleKind}
                options={scheduleOptions}
                onChange={(value) =>
                  setDraft({ ...draft, scheduleKind: value as Draft['scheduleKind'] })
                }
                size="sm"
                minMenuWidth={160}
              />
            </div>
            {draft.scheduleKind === 'interval' && (
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("执行间隔")}</span>
                <label className="flex h-8 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[13px]">
                  <input
                    type="number"
                    min="1"
                    value={draft.intervalMinutes}
                    onChange={(e) => setDraft({ ...draft, intervalMinutes: e.target.value })}
                    className="min-w-0 flex-1 bg-transparent text-[var(--ink-primary)] outline-none"
                    aria-label={translate("间隔分钟数")}
                  />
                  <span className="shrink-0 text-[12px] text-[var(--ink-secondary)]">{translate("分钟")}</span>
                </label>
              </div>
            )}
            {(draft.scheduleKind === 'daily' ||
              draft.scheduleKind === 'weekdays' ||
              draft.scheduleKind === 'weekly' ||
              draft.scheduleKind === 'monthly') && (
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("执行时间")}</span>
                <input
                  type="time"
                  value={draft.dailyTime}
                  onChange={(e) => setDraft({ ...draft, dailyTime: e.target.value })}
                  className="h-8 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[13px]"
                  aria-label={translate("执行时间")}
                />
              </div>
            )}
            {draft.scheduleKind === 'once' && (
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("执行时间")}</span>
                <input
                  type="datetime-local"
                  value={draft.onceAt}
                  onChange={(e) => setDraft({ ...draft, onceAt: e.target.value })}
                  className="h-8 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[13px]"
                  aria-label={translate("一次性执行时间")}
                />
              </div>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--ink-secondary)]">{translate("归入项目")}</span>
              <Select
                ariaLabel={translate("归入项目")}
                value={draft.projectId}
                options={projectOptions}
                onChange={(value) => setDraft({ ...draft, projectId: value })}
                size="sm"
                minMenuWidth={180}
              />
            </div>
          </div>
          {draft.scheduleKind === 'weekly' && <div className="flex flex-wrap items-center gap-1.5"><span className="mr-1 text-[12px] text-[var(--ink-secondary)]">{translate("重复于")}</span>{weekdayOptions.map(([value, label]) => <button key={value} type="button" onClick={() => setDraft({ ...draft, weekdays: draft.weekdays.includes(value) ? draft.weekdays.filter((day) => day !== value) : [...draft.weekdays, value].sort() })} className={`h-7 min-w-7 rounded-md border px-2 text-[12px] transition-colors ${draft.weekdays.includes(value) ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]' : 'border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'}`}>{label}</button>)}</div>}
          {draft.scheduleKind === 'monthly' && <label className="flex h-8 max-w-[220px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[13px]"><span className="text-[var(--ink-secondary)]">{translate("每月第")}</span><input type="number" min="1" max="31" value={draft.dayOfMonth} onChange={(e) => setDraft({ ...draft, dayOfMonth: e.target.value })} className="min-w-0 flex-1 bg-transparent outline-none" aria-label={translate("每月第几日")} /><span className="text-[var(--ink-secondary)]">{translate("日")}</span></label>}
          <div><div className="mb-1.5 text-[12px] text-[var(--ink-secondary)]">{translate("执行主机")}</div><button type="button" onClick={() => onOpenHostPicker(draft.hostIds, (hostIds) => setDraft((current) => current ? { ...current, hostIds } : current))} className="flex h-9 w-full items-center justify-between rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-left text-[13px] text-[var(--ink-primary)] transition-colors hover:border-[var(--border-control)] hover:bg-[var(--bg-hover)]"><span>{draft.hostIds.length > 0 ? translate("已选择 {0} 台主机", { 0: draft.hostIds.length }) : translate("选择主机")}</span><span className="text-[12px] text-[var(--ink-secondary)]">{translate("打开选择器")}</span></button>{draft.hostIds.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1.5">{draft.hostIds.map((hostId) => { const host = hosts.find((item) => item.id === hostId); return host ? <span key={host.id} className="rounded-md bg-[var(--bg-subtle)] px-2 py-1 text-[12px] text-[var(--ink-secondary)]">{host.alias}</span> : null })}</div>}</div>
          <button type="button" onClick={() => setAdvancedOpen((open) => !open)} className="flex items-center gap-1 text-left text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">{(translate("高级设置") + " ")}<span aria-hidden="true">{advancedOpen ? '⌃' : '⌄'}</span></button>
          {advancedOpen && (
            <div className="grid gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("时区")}</span>
                <Select
                  ariaLabel={translate("时区")}
                  value={draft.timezone}
                  options={timezoneOptions}
                  onChange={(value) => setDraft({ ...draft, timezone: value })}
                  size="sm"
                  minMenuWidth={210}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("通知方式")}</span>
                <Select
                  ariaLabel={translate("通知")}
                  value={draft.notification}
                  options={notificationOptions}
                  onChange={(value) =>
                    setDraft({ ...draft, notification: value as ScheduledTaskNotification })
                  }
                  size="sm"
                  minMenuWidth={150}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("模型")}</span>
                <Select
                  ariaLabel={translate("模型")}
                  value={draft.modelId}
                  options={modelOptions}
                  onChange={(value) => setDraft({ ...draft, modelId: value })}
                  size="sm"
                  minMenuWidth={240}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">{translate("思维强度")}</span>
                <Select
                  ariaLabel={translate("思维强度")}
                  value={draft.reasoningEffort}
                  options={reasoningOptions}
                  onChange={(value) => setDraft({ ...draft, reasoningEffort: value })}
                  size="sm"
                  minMenuWidth={120}
                />
              </div>
              <Toggle
                checked={draft.runOnThisComputer}
                onChange={() =>
                  setDraft({ ...draft, runOnThisComputer: !draft.runOnThisComputer })
                }
                label={translate("在此电脑上运行")}
              />
              <Toggle
                checked={draft.newThreadEachRun}
                onChange={() =>
                  setDraft({ ...draft, newThreadEachRun: !draft.newThreadEachRun })
                }
                label={translate("每次运行时都开启新聊天")}
              />
            </div>
          )}
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-panel)] px-5 py-3">
              <div>
                {draft.id && (
                  <button
                    type="button"
                    onClick={requestDeleteDraft}
                    disabled={saving}
                    aria-label={translate("删除计划任务")}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--status-err-bg)] px-3.5 text-[13px] font-medium text-[var(--status-err-ink)] transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    <TrashIcon size={13} />{translate("删除计划")}</button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  disabled={saving}
                  className="h-9 rounded-xl px-3.5 text-[14px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
                >{translate("取消")}</button>
                <button
                  type="submit"
                  disabled={saving || !draft.name.trim() || !draft.prompt.trim()}
                  className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[14px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                >
                  {saving ? translate("保存中…") : translate("保存计划")}
                </button>
              </div>
            </div>
        </Modal>
      )}
      {visibleTasks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-hairline)] px-5 py-12 text-center text-[13.5px] text-[var(--ink-secondary)]">
          <ClockTaskIcon size={22} className="mx-auto mb-2 opacity-60" />
          {emptyMessage}
        </div>
      ) : (
        <div className="space-y-2">
          {visibleTasks.map((task) => (
            <div
              key={task.id}
              className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[14px] font-semibold">{task.name}</h3>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${
                        task.enabled
                          ? 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      {task.enabled ? translate("已启用") : translate("已停用")}
                    </span>
                    {task.lastRunThreadId && (
                      <button
                        type="button"
                        onClick={() => onOpenThread(task.lastRunThreadId!)}
                        title={task.lastRunError || translate("打开最近一次执行会话")}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-soft-ink)] transition-opacity hover:opacity-80"
                      >
                        {task.lastRunStatus === 'completed' ? <CheckIcon size={10} />
                          : task.lastRunStatus === 'running' ? <ActivityRingIcon size={10} />
                          : <AlertCircleIcon size={10} />}
                        {task.lastRunStatus === 'failed' ? translate("执行失败")
                          : task.lastRunStatus === 'interrupted' ? translate("已中断")
                          : task.lastRunStatus === 'cancelled' ? translate("已取消")
                          : translate("查看最近一次执行")}
                      </button>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[13px] text-[var(--ink-secondary)]">
                    {task.prompt}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[var(--ink-secondary)]">
                    {task.lastRunError && (
                      <span className="ui-feedback text-[var(--status-err-ink)]">{task.lastRunError}</span>
                    )}
                    <span>{scheduleLabel(task.schedule)}</span>
                    <span>{translate("下次执行：")}{formatScheduledRunAt(task.nextRunAt, task.schedule.timezone)}
                    </span>
                    <span>{task.hostIds.length ? translate("主机 {0} 台", { 0: task.hostIds.length }) : translate("未绑定主机")}</span>
                  </div>
                </div>
                <span
                  aria-hidden="true"
                  className="w-px shrink-0 self-stretch bg-[var(--border-hairline)]"
                />
                <div className="flex shrink-0 flex-col items-start justify-center gap-1 self-center">
                  <button
                    type="button"
                    onClick={() => void runTask(task)}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 text-[11.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <PlayIcon size={10} />
                    <span>{translate("立即运行")}</span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={task.enabled}
                    aria-label={translate("启用计划任务")}
                    title={task.enabled ? translate("点击停用计划任务") : translate("点击启用计划任务")}
                    onClick={() => requestToggleTask(task)}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <span>{translate("启用")}</span>
                    <span
                      className={`relative h-[18px] w-8 rounded-full transition-colors ${
                        task.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                          task.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraft(draftFromTask(task))}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <EditPencilIcon size={10} />
                    <span>{translate("编辑")}</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {confirmation && (
        <ConfirmDialog
          open
          title={confirmation.title}
          description={confirmation.description}
          confirmLabel={confirmation.confirmLabel}
          tone={confirmation.tone}
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => void confirmPendingAction()}
        />
      )}
    </div></div>
  )
}
