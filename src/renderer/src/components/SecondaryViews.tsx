import { useMemo } from 'react'
import { buildFolderIndex } from '@shared/host-utils'
import { translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import type { ModelPreset, PrimaryNavKey, ScheduledTask } from '@shared/types'
import { ActivityRingIcon } from './Icons'
import { ScheduledTasksView } from './ScheduledTasksView'
import { Button } from './Button'
import { HostAssetsView, type HostAssetsViewProps } from './HostAssetsView'
import { AuditView, type AuditViewProps } from './AuditView'
import { SecondaryViewHeader } from './SecondaryViewHeader'

export type { MoveHostsToFolderOutcome } from './HostAssetsView'

interface SecondaryViewsProps extends
  Omit<HostAssetsViewProps, 'active' | 'folderIndex'>,
  Omit<AuditViewProps, 'active' | 'foldersById'> {
  activeNav: Exclude<PrimaryNavKey, 'chat'>
  scheduledTasks: ScheduledTask[]
  models: ModelPreset[]
  defaultModelId: string
  defaultReasoningEffort: ScheduledTask['reasoningEffort']
  defaultApprovalPolicy: ScheduledTask['approvalPolicy']
  loadError: string | null
  onRetryBootstrap: () => void
  onUpdateScheduledTasks: (tasks: ScheduledTask[]) => Promise<void>
  onRunScheduledTask: (taskId: string) => Promise<{ ok: boolean; error?: string; threadId?: string }>
  onOpenScheduledHostPicker: (currentIds: string[], onConfirmed: (hostIds: string[]) => void) => void
  onOpenThread: (threadId: string) => void
}

export function SecondaryViews({
  activeNav,
  threads,
  scheduledTasks,
  models,
  defaultModelId,
  defaultReasoningEffort,
  defaultApprovalPolicy,
  auditLogs,
  loadError,
  onRetryBootstrap,
  onDecideAuditApproval,
  onUpdateScheduledTasks,
  onRunScheduledTask,
  onOpenScheduledHostPicker,
  onOpenThread,
  ...hostProps
}: SecondaryViewsProps) {
  useI18n()
  const { loadState, hosts, folders, projects, integratedTitleBar, sidebarCollapsed, onExpandSidebar } = hostProps
  const folderIndex = useMemo(() => buildFolderIndex(folders), [folders])

  // Keep per-view searches and grouping while switching tabs.
  return (
    <main className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      {activeNav !== 'hosts' && (
        <SecondaryViewHeader
          title={activeNav === 'audit' ? translate("操作审计") : translate("计划任务")}
          integratedTitleBar={integratedTitleBar}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={onExpandSidebar}
        />
      )}
      <HostAssetsView {...hostProps} active={activeNav === 'hosts'} folderIndex={folderIndex} />
      <AuditView
        active={activeNav === 'audit' && loadState === 'ready'}
        hosts={hosts}
        foldersById={folderIndex.byId}
        projects={projects}
        threads={threads}
        auditLogs={auditLogs}
        onDecideAuditApproval={onDecideAuditApproval}
      />

      {loadState === 'loading' && (
        <div className="p-6">
          <div
            role="status"
            className="flex items-center gap-2 ui-status-label text-[var(--ink-secondary)]"
          >
            <ActivityRingIcon size={14} />
            <span>{translate("加载中...")}</span>
          </div>
        </div>
      )}

      {loadState === 'error' && (
        <div className="p-6">
          <div
            role="alert"
            className="rounded-xl border border-[var(--border-hairline)] p-4"
            style={{ backgroundColor: 'var(--status-err-bg)', color: 'var(--status-err-ink)' }}
          >
            <p className="ui-card-title">{translate("读取数据失败")}</p>
            <p className="mt-1 ui-feedback">{loadError ?? translate("未知错误")}</p>
            <Button
              compact
              variant="primary"
              onClick={onRetryBootstrap}
              className="mt-2.5"
            >
              {translate("重试")}
            </Button>
          </div>
        </div>
      )}

      {loadState === 'ready' && activeNav === 'tasks' && (
        <ScheduledTasksView
          tasks={scheduledTasks}
          projects={projects}
          hosts={hosts}
          models={models}
          defaultModelId={defaultModelId}
          defaultReasoningEffort={defaultReasoningEffort}
          defaultApprovalPolicy={defaultApprovalPolicy}
          onSave={onUpdateScheduledTasks}
          onRun={onRunScheduledTask}
          onOpenHostPicker={onOpenScheduledHostPicker}
          onOpenThread={onOpenThread}
        />
      )}
    </main>
  )
}
