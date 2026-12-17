import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { ToolLoopAgent, experimental_createSteering, stepCountIs, tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { describeHostForAgent } from '@shared/host-utils'
import type { ApprovalPolicy, HostRecord } from '@shared/types'
import { ApprovalGate } from './approval-gate'
import { ContextCompactor } from './context-compactor'
import type { SshManager } from '../ssh/ssh-manager'

// Static prefix stays byte-identical across turns so upstream KV cache stays warm.
export const STATIC_SYSTEM_PROMPT = `You are GGTerm2.0, an infrastructure operations agent working in a conversation-first macOS desktop workspace.
Keep responses concise, structured, and grounded in real SSH tool outputs.
Never execute state-changing commands without approval when approval policy requires confirmation.
Delegate parallel multi-host read-only investigations to background sub-agents so the main conversation stays focused.`

export interface AgentRuntimeConfig {
  baseURL: string
  apiKey: string
  modelId: string
  providerName?: string
}

export class AgentRuntime {
  readonly approvalGate = new ApprovalGate()
  readonly compactor = new ContextCompactor()
  readonly steering = experimental_createSteering()

  constructor(private readonly sshManager: SshManager) {}

  createAgent(
    config: AgentRuntimeConfig,
    hosts: HostRecord[],
    policy: ApprovalPolicy
  ): ToolLoopAgent<never, ToolSet> {
    const provider = createOpenAICompatible({
      name: config.providerName ?? 'ggterm-openai-compatible',
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      includeUsage: true
    })

    const hostIndex = new Map(hosts.map((h) => [h.id, h]))
    const hostInventory = hosts.map((h) => describeHostForAgent(h, hosts))
    const tools: ToolSet = {
      list_hosts: tool({
        description:
          'List all hosts in scope together with every configured address, login account (username/authMethod), default selection, and jump chain.',
        inputSchema: z.object({}),
        execute: async () => ({
          hosts: hostInventory
        })
      }),
      ssh_exec: tool({
        description:
          'Execute a single shell command on a configured SSH host. Defaults to the host default address and default account; optional addressId, accountId, or jumpChainId can override when needed.',
        inputSchema: z.object({
          hostId: z.string().describe('Target host ID from the active scope'),
          command: z.string().describe('Shell command to run'),
          reason: z.string().describe('Short operational reason for running this command'),
          addressId: z.string().optional().describe('Optional address ID override; defaults to host default address'),
          accountId: z.string().optional().describe('Optional account ID override; defaults to host default account'),
          jumpChainId: z.string().optional().describe('Optional jump chain ID override')
        }),
        execute: async ({ hostId, command, addressId, accountId, jumpChainId }, { toolCallId }) => {
          const host = hostIndex.get(hostId)
          if (!host) {
            return { ok: false, error: `Unknown host: ${hostId}` }
          }
          const decision = this.approvalGate.evaluate(toolCallId, command, policy)
          if (decision === 'require-confirmation') {
            return {
              ok: false,
              status: 'awaiting-approval',
              toolCallId,
              hostAlias: host.alias,
              command
            }
          }
          if (decision === 'deny') {
            return { ok: false, status: 'rejected', command }
          }
          return this.sshManager.execCommand(host, command, {
            addressId,
            accountId,
            jumpChainId,
            allHosts: hosts
          })
        }
      })
    }

    return new ToolLoopAgent({
      model: provider(config.modelId),
      instructions: STATIC_SYSTEM_PROMPT,
      stopWhen: stepCountIs(12),
      tools
    })
  }
}
