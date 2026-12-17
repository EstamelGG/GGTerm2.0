import type { ApprovalPolicy } from './types'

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
    hint: '每次操作都会交给模型审批，让模型判断是否需要审批'
  },
  {
    value: 'full-auto',
    label: '宽松模式',
    hint: '所有操作全部放行'
  }
]

export function getApprovalPolicyLabel(policy: ApprovalPolicy): string {
  return APPROVAL_POLICY_OPTIONS.find((option) => option.value === policy)?.label ?? policy
}
