import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import {
  describePortForward,
  describePortForwardDirection,
  formatPortForwardEndpoint,
  normalizePortForwardInput
} from '@shared/port-forward'
import { listEnabledForwards, portForwardDefinitions } from '../ssh/port-forward-definitions'
import { isFailure, requireAuthorizedHost, resolveRemoteTarget, type RemoteTargetSchema } from './tool-helpers'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

export function createPortForwardTools(
  executor: AgentToolExecutor,
  remoteTargetSchema: RemoteTargetSchema
): ToolSet {
  function authorizedRule(forwardId: string) {
    const manager = executor.deps.portForwardManager
    if (!manager) {
      return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
    }
    const forward = manager.get(forwardId)
    if (!forward) {
      return { ok: false, error: `端口映射不存在：${forwardId}` } satisfies ToolFailure
    }
    const host = requireAuthorizedHost(executor, forward.hostId)
    if (isFailure(host)) return host
    const { hostId, createdAt } = forward
    const validateBeforeExecute = (): ToolFailure | undefined => {
      const current = manager.get(forwardId)
      if (!current || current.hostId !== hostId || current.createdAt !== createdAt || !executor.isHostAuthorized(hostId)) {
        return { ok: false, error: '端口映射的目标或授权已变更，请重新选择。' }
      }
    }
    return { manager, forward, validateBeforeExecute }
  }

  return {
    list_port_forwards: tool({
      description:
        portForwardDefinitions.list_port_forwards.description +
        ' Only hosts authorized in this session are visible.',
      inputSchema: z.object({ hostId: z.string().trim().min(1).optional() }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const manager = executor.deps.portForwardManager
        if (!manager) {
          return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
        }
        if (input.hostId) {
          const host = requireAuthorizedHost(executor, input.hostId)
          if (isFailure(host)) return host
        }
        return executor.runGated({
          toolName: 'list_port_forwards',
          toolCallId,
          abortSignal,
          action: '读取端口转发映射',
          reason: '检查当前运行中的端口映射',
          category: 'readonly',
          hostAlias: '端口转发',
          audit: false,
          execute: async () => {
            const forwards = listEnabledForwards(manager.list(), input.hostId)
              .filter(item => executor.isHostAuthorized(item.hostId))
            return { ok: true, total: forwards.length, forwards }
          },
          summarize: (value) =>
            value.ok && 'total' in value ? `共 ${value.total} 个端口映射` : '读取端口映射失败'
        })
      }
    }),
    create_port_forward: tool({
      description:
        portForwardDefinitions.create_port_forward.description +
        ' Requires an authorized SSH host.',
      inputSchema: z.object({
        ...portForwardDefinitions.create_port_forward.inputSchema,
        hostId: z.string().trim().min(1).describe('Authorized SSH host ID that carries the tunnel.'),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const manager = executor.deps.portForwardManager
        if (!manager) {
          return { ok: false, error: '当前运行环境未启用端口转发管理' } satisfies ToolFailure
        }
        const route = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(route)) return route
        const { host, options } = route
        const normalized = normalizePortForwardInput(input)
        if (!normalized.ok) return normalized satisfies ToolFailure
        const value = normalized.value
        const preview = {
          ...value,
          hostAlias: host.alias
        }
        const endpoint = formatPortForwardEndpoint(value.bindAddress, value.bindPort)
        const target = formatPortForwardEndpoint(value.targetHost, value.targetPort)
        const commandText = `ssh ${
          value.direction === 'local' ? '-L' : '-R'
        } ${endpoint}:${target} ${host.alias}`
        return executor.runGated({
          toolName: 'create_port_forward',
          callIdentity: input,
          validateBeforeExecute: route.validateBeforeExecute,
          toolCallId,
          abortSignal,
          action: `创建端口映射（${describePortForwardDirection(value.direction)}）`,
          summary: `保存端口映射规则（应用重启后尝试恢复） ${describePortForward(preview)}`,
          commandText,
          reason: input.reason,
          category: 'mutation',
          ...route.trace,
          execute: async () =>
            manager.create(
              host,
              {
                ...value,
                ...(input.name?.trim() ? { name: input.name.trim() } : {}),
                ...(options.addressId ? { addressId: options.addressId } : {}),
                ...(options.accountId ? { accountId: options.accountId } : {}),
                ...(input.jumpChainId ? { jumpChainId: input.jumpChainId } : {}),
                ...(input.direct !== undefined ? { direct: input.direct } : {})
              },
              options.allHosts,
              input.connectTimeoutMs,
              options.secretOverride
            ),
          summarize: (result) =>
            result.ok && 'forward' in result && result.forward
              ? `已创建端口映射 ${describePortForward(result.forward)}`
              : '创建端口映射失败'
        })
      }
    }),
    update_port_forward: tool({
      description: portForwardDefinitions.update_port_forward.description,
      inputSchema: z.object({
        ...portForwardDefinitions.update_port_forward.inputSchema,
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const rule = authorizedRule(input.forwardId)
        if (isFailure(rule)) return rule
        const { manager, forward } = rule
        const nextName = input.name.trim()
        return executor.runGated({
          toolName: 'update_port_forward',
          toolCallId,
          abortSignal,
          action: nextName
            ? `编辑端口映射名称：${describePortForward(forward)}`
            : `清除端口映射名称：${describePortForward(forward)}`,
          summary: describePortForward(forward),
          reason: input.reason,
          category: 'mutation',
          hostId: forward.hostId,
          hostAlias: forward.hostAlias,
          validateBeforeExecute: rule.validateBeforeExecute,
          execute: async () => manager.rename(forward.id, nextName),
          summarize: (result) =>
            result.ok
              ? nextName
                ? `已更新端口映射名称：${nextName}`
                : '已清除端口映射名称'
              : '更新端口映射名称失败'
        })
      }
    }),
    close_port_forward: tool({
      description: portForwardDefinitions.close_port_forward.description,
      inputSchema: z.object({
        ...portForwardDefinitions.close_port_forward.inputSchema,
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const rule = authorizedRule(input.forwardId)
        if (isFailure(rule)) return rule
        const { manager, forward } = rule
        return executor.runGated({
          toolName: 'close_port_forward',
          toolCallId,
          abortSignal,
          action: `停止并删除端口映射规则（${describePortForwardDirection(forward.direction)}）`,
          summary: `永久删除已保存的端口映射规则 ${describePortForward(forward)}`,
          reason: input.reason,
          category: 'mutation',
          hostId: forward.hostId,
          hostAlias: forward.hostAlias,
          validateBeforeExecute: rule.validateBeforeExecute,
          execute: async () => {
            if (!manager.close(forward.id)) {
              return { ok: false, error: `端口映射不存在：${forward.id}` }
            }
            return { ok: true, forwardId: forward.id }
          },
          summarize: (result) =>
            result.ok && 'forwardId' in result
              ? `已删除端口映射规则 ${String(result.forwardId)}`
              : '删除端口映射规则失败'
        })
      }
    })
  }
}
