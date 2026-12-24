import { translate } from './i18n'
import type { ApprovalPolicy } from './types'

export const MAX_REJECTION_REASON_LENGTH = 200

export function rejectionSummary(reason?: string): string {
  const text = typeof reason === 'string' ? reason.trim().slice(0, MAX_REJECTION_REASON_LENGTH) : ''
  return text ? translate("用户已拒绝执行该操作。拒绝原因：{0}", { 0: text }) : translate("用户已拒绝执行该操作")
}

export interface ApprovalPolicyOption {
  value: ApprovalPolicy
  label: string
  hint: string
}

export const APPROVAL_POLICY_OPTIONS: ApprovalPolicyOption[] = [
  {
    value: 'confirm-all',
    label: '严格模式',
    hint: '每次操作都需要审批'
  },
  {
    value: 'readonly-auto',
    label: '自动模式',
    hint: '只读与无副作用浏览自动放行，变更操作由模型评估是否需确认'
  },
  {
    value: 'full-auto',
    label: '宽松模式',
    hint: '普通操作全部放行，命令黑名单仍强制审批'
  }
]

export function getApprovalPolicyLabel(policy: ApprovalPolicy): string {
  return translate(APPROVAL_POLICY_OPTIONS.find((option) => option.value === policy)?.label ?? policy)
}
