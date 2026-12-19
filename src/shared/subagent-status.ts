import type { SubAgentRun } from './types'

export const SUB_AGENT_STATUS_LABELS: Record<SubAgentRun['status'], string> = {
  running: '运行中',
  'waiting-approval': '待确认',
  completed: '已完成',
  paused: '已暂停',
  failed: '异常'
}

export function isSubAgentActive(run: SubAgentRun): boolean {
  return run.status === 'running' || run.status === 'waiting-approval'
}
