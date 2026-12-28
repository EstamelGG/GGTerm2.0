import { randomUUID } from 'node:crypto'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { buildFolderPath, getHostIdsWithJumpDependencies, resolveHostConnectionTarget } from '@shared/host-utils'
import { formatPortForwardEndpoint } from '@shared/port-forward'
import {
  createThreadRecord,
  resolveThreadModelSelection
} from '@shared/records'
import { uniqueStrings } from '@shared/resource-scope'
import { getNextScheduledRunAt } from '@shared/scheduled-tasks'
import { normalizeTopologyDraft } from '@shared/topology'
import { isCartesianChartDraft, normalizeChartDraft } from '@shared/chart'
import type {
  MessagePart,
  ScheduledTask,
  ScheduledTaskSchedule,
  ScheduledTaskNotification,
  ThreadRecord
} from '@shared/types'
import { threadLifecycleFor } from '../thread-lifecycle'
import { canonicalLocalResourcePath } from '../local/local-access'
import {
  createManagedSkill,
  getEnabledSkills,
  installSkillFromRepository,
  normalizeSkillReferencesForStorage,
  readSkillContent,
  updateManagedSkill
} from '../plugins/skills'
import { createBrowserTools } from './browser-tools'
import { createBuiltinResultOutput } from './builtin-result-output'
import { createCommandTools } from './command-tools'
import { createResultQueryTool } from './result-query'
import { createMcpManagementTools } from './mcp-management-tools'
import { createLocalFileTools } from './local-file-tools'
import { createSftpTools } from './sftp-tools'
import { createSubAgentTools } from './subagent-tools'
import { createPortForwardTools } from './port-forward-tools'
import { createRemoteTargetSchema, isFailure } from './tool-helpers'
import { createFolderTools } from './folder-tools'
import { createHostLookupTools, createHostManagementTools } from './host-tools'
import { createAssetPinTool } from './asset-pin'
import { createProjectTools } from './project-tools'
import {
  accountScopeSchema,
  connectionTargetsChanged,
  resourceFields,
  resolveValidatedScopeResources,
  validateAuthorizedHostIds,
  validateAuthorizedLocalDirs,
  validateAuthorizedLocalFiles
} from './asset-scope'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

const scheduledTaskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.number().int().positive(), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('interval'), everyMinutes: z.number().positive(), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('daily'), time: z.string().regex(/^\d{1,2}:\d{2}$/), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('weekdays'), time: z.string().regex(/^\d{1,2}:\d{2}$/), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('weekly'), time: z.string().regex(/^\d{1,2}:\d{2}$/), weekdays: z.array(z.number().int().min(1).max(7)).min(1), timezone: z.string().min(1) }),
  z.object({ kind: z.literal('monthly'), time: z.string().regex(/^\d{1,2}:\d{2}$/), dayOfMonth: z.number().int().min(1).max(31), timezone: z.string().min(1) })
])

function summarizeThread(thread: ThreadRecord) {
  return {
    id: thread.id,
    title: thread.title,
    projectId: thread.projectId,
    localDirs: thread.localDirs,
    localFiles: thread.localFiles,
    hostIds: thread.hostIds,
    ...(thread.hostAccountScope ? { hostAccountScope: thread.hostAccountScope } : {}),
    modelId: thread.modelId,
    reasoningEffort: thread.reasoningEffort,
    isPinned: thread.isPinned,
    isUnread: Boolean(thread.isUnread),
    isArchived: Boolean(thread.isArchived),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt
  }
}

export interface CreateAgentToolsOptions {
  allowSubAgents?: boolean
  allowUserChoice?: boolean
}

const conciseSkillLine = (value: string) => value.replace(/\s+/g, ' ').trim()

function buildConciseSkillContent(input: {
  name: string
  purpose: string
  whenToUse: string[]
  steps: string[]
  guardrails?: string[]
}): string {
  const sections = [
    `# ${conciseSkillLine(input.name)}`,
    '',
    '## 目标',
    conciseSkillLine(input.purpose),
    '',
    '## 适用场景',
    ...input.whenToUse.map((item) => `- ${conciseSkillLine(item)}`),
    '',
    '## 执行步骤',
    ...input.steps.map((item, index) => `${index + 1}. ${conciseSkillLine(item)}`)
  ]
  const guardrails = (input.guardrails ?? [])
    .map(conciseSkillLine)
    .filter(Boolean)
  if (guardrails.length > 0) {
    sections.push('', '## 注意事项', ...guardrails.map((item) => `- ${item}`))
  }
  return sections.join('\n').trim()
}

export function createAgentTools(
  executor: AgentToolExecutor,
  options: CreateAgentToolsOptions = {}
): ToolSet {
  const { subAgentManager } = executor.deps
  const allowUserChoice = options.allowUserChoice !== false
  const allowLocalExecution = executor.deps.allowLocalExecution !== false
  const remoteTargetSchema = createRemoteTargetSchema(allowUserChoice)

  const userChoiceTools: ToolSet = allowUserChoice
    ? {
        request_secret: tool({
          description:
            'Ask the user to enter a password in a secure password dialog. The value is submitted directly to the main process and is never returned to you, stored in conversation messages, database records, AI debug logs, or audit logs. The tool returns an opaque secretId handle; pass it as secretId to authorized remote tools (exec_command, test_host_connection, SFTP tools, create_port_forward), or to write_stdin to securely answer an interactive password prompt such as sudo in an existing command session. Never ask the user to type a password in chat and never put plaintext passwords in tool arguments.',
          inputSchema: z.object({
            title: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .optional()
              .describe('Short heading shown in the password dialog'),
            question: z
              .string()
              .trim()
              .min(1)
              .max(400)
              .describe('Explain why the password is needed and which account it is for'),
            hostId: z
              .string()
              .min(1)
              .optional()
              .describe(
                allowLocalExecution
                  ? 'Required target or jump host ID for SSH or remote prompts. Omit for local prompts.'
                  : 'Required target or jump host ID for SSH authentication or a remote command prompt.'
              ),
            username: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .optional()
              .describe('SSH username this password belongs to'),
            purpose: z
              .enum(['ssh_password', 'generic'])
              .optional()
              .describe('Why the secret is needed; shown to the user only')
          }),
          execute: async (input, { toolCallId, abortSignal }) => {
            const gate = executor.deps.secretGate
            if (!gate) {
              return {
                ok: false,
                error: '当前执行环境不支持安全密码输入。'
              } satisfies ToolFailure
            }
            const host = input.hostId ? executor.getAuthorizedHost(input.hostId) : null
            if (input.hostId && !host) {
              return {
                ok: false,
                error: `主机不存在或未授权，无法请求其密码：${input.hostId}`
              } satisfies ToolFailure
            }
            const purpose = input.purpose ?? 'ssh_password'
            const title = input.title?.trim()
            const username = input.username?.trim()
            const question = input.question.trim()
            const part: MessagePart = {
              id: `part-secret-${randomUUID().slice(0, 8)}`,
              type: 'secret-request',
              toolCallId,
              ...(title ? { title } : {}),
              question,
              purpose,
              ...(host ? { hostId: host.id, hostAlias: host.alias } : {}),
              ...(username ? { username } : {}),
              status: 'pending',
              requestedAt: Date.now()
            }
            executor.deps.upsertPart(part)
            const outcome = await gate.waitForResponse(
              {
                threadId: executor.deps.threadId,
                messageId: executor.deps.messageId,
                toolCallId,
                ...(title ? { title } : {}),
                question,
                purpose,
                ...(host ? { hostId: host.id, hostAlias: host.alias } : {}),
                ...(username ? { username } : {})
              },
              abortSignal
            )
            if (outcome.outcome === 'provided') {
              executor.deps.upsertPart({
                ...part,
                status: 'provided',
                settledAt: Date.now()
              })
              return {
                ok: true,
                provided: true,
                secretId: outcome.secretId,
                expiresAt: outcome.expiresAt
              }
            }
            executor.deps.upsertPart({
              ...part,
              status: 'cancelled',
              settledAt: Date.now()
            })
            return {
              ok: false,
              error: '用户未提供密码，操作已取消。'
            } satisfies ToolFailure
          }
        }),
        ask_user_choice: tool({
          description:
            'Ask the user to choose from 2-8 concrete options and pause until they click one or enter a custom answer. Renders an interactive choice card in the conversation, with an optional free-input "Other" option enabled by default. Use this when a user decision is needed to continue, such as choosing a target host or scope; do not use it in place of approval cards for risky operations. The selected label or custom text is returned as the tool result.',
          inputSchema: z.object({
            title: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .optional()
              .describe('Short heading shown above the question'),
            question: z
              .string()
              .trim()
              .min(1)
              .max(400)
              .describe('Clear, concise question for the user'),
            options: z
              .array(
                z.object({
                  label: z.string().trim().min(1).max(80),
                  description: z.string().trim().min(1).max(240).optional(),
                  recommended: z.boolean().optional()
                })
              )
              .min(2)
              .max(8)
              .describe('Distinct choices presented as clickable options'),
            allowOther: z
              .boolean()
              .optional()
              .describe('Show a free-text "Other" option (defaults to true)'),
            otherLabel: z
              .string()
              .trim()
              .min(1)
              .max(40)
              .optional()
              .describe('Label for the free-text option, defaults to 其他')
          }),
          execute: async (input, { toolCallId, abortSignal }) => {
            const gate = executor.deps.userChoiceGate
            if (!gate) {
              return {
                ok: false,
                error: '当前执行环境不支持交互式选择。'
              } satisfies ToolFailure
            }
            const options = input.options.map((option, index) => ({
              id: `option-${index + 1}`,
              label: option.label.trim(),
              ...(option.description?.trim()
                ? { description: option.description.trim() }
                : {}),
              ...(option.recommended ? { recommended: true } : {})
            }))
            const allowOther = input.allowOther !== false
            const otherLabel =
              allowOther && input.otherLabel?.trim()
                ? input.otherLabel.trim()
                : undefined
            const part = {
              id: `part-choice-${randomUUID().slice(0, 8)}`,
              type: 'user-choice-request' as const,
              toolCallId,
              ...(input.title?.trim() ? { title: input.title.trim() } : {}),
              question: input.question.trim(),
              options,
              allowOther,
              ...(otherLabel ? { otherLabel } : {}),
              status: 'pending' as const
            }
            executor.deps.upsertPart(part)
            const outcome = await gate.waitForResponse(
              {
                threadId: executor.deps.threadId,
                messageId: executor.deps.messageId,
                toolCallId,
                question: part.question,
                options,
                allowOther
              },
              abortSignal
            )
            if (outcome.outcome === 'answered') {
              executor.deps.upsertPart({
                ...part,
                status: 'answered',
                answer: outcome.answer,
                isCustom: outcome.isCustom,
                answeredAt: Date.now(),
                ...(outcome.selectedOptionId
                  ? { selectedOptionId: outcome.selectedOptionId }
                  : {})
              })
              return {
                ok: true,
                answer: outcome.answer,
                isCustom: outcome.isCustom,
                ...(outcome.selectedOptionId
                  ? { selectedOptionId: outcome.selectedOptionId }
                  : {})
              }
            }
            executor.deps.upsertPart({
              ...part,
              status: 'cancelled'
            })
            return {
              ok: false,
              error: '用户未作选择，当前操作已取消。'
            } satisfies ToolFailure
          }
        })
      }
    : {}

  const resourceAuthorizationTools: ToolSet = {
    request_resource_authorization: tool({
      description:
        allowLocalExecution
          ? 'Request approval before using an unauthorized host, local directory or local file. Jump hosts are included automatically.'
          : 'Request approval for remote hosts only. Omit localDirs and localFiles. Jump hosts are included automatically.',
      inputSchema: z.object({
        hostIds: z.array(z.string().min(1)).max(50).optional(),
        localDirs: z.array(z.string().min(1)).max(50).optional(),
        localFiles: z.array(z.string().min(1)).max(50).optional(),
        durationMinutes: z
          .number()
          .int()
          .min(1)
          .max(120)
          .optional()
          .describe('Temporary authorization duration in minutes (default 15).'),
        longTerm: z
          .boolean()
          .optional()
          .describe('Request long-term authorization until the conversation is deleted.'),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        if (executor.deps.allowLocalExecution === false && (input.localDirs?.length || input.localFiles?.length)) {
          return { ok: false, error: '此任务已关闭本机命令和本地文件访问' }
        }
        const allHosts = executor.listAllHosts()
        const hostsById = new Map(allHosts.map((host) => [host.id, host]))
        const targetHostIds = Array.from(
          new Set((input.hostIds ?? []).map((id) => id.trim()).filter(Boolean))
        )
        const missing = targetHostIds.filter((id) => !hostsById.has(id))
        if (missing.length > 0) {
          return { ok: false, error: `未找到主机：${missing.join('、')}` } satisfies ToolFailure
        }
        const targetHosts = targetHostIds.map((id) => hostsById.get(id)!)
        const effectiveHostIds = getHostIdsWithJumpDependencies(allHosts, targetHostIds)
        const jumpHostIds = effectiveHostIds.filter((id) => !targetHostIds.includes(id))

        const baseDir = executor.defaultLocalDir
        const localDirs: string[] = []
        const localFiles: string[] = []
        const invalidDirs: string[] = []
        const invalidFiles: string[] = []
        for (const raw of input.localDirs ?? []) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          const canonical = canonicalLocalResourcePath(trimmed, 'directory', baseDir)
          if (!canonical) invalidDirs.push(trimmed)
          else if (!localDirs.includes(canonical)) localDirs.push(canonical)
        }
        for (const raw of input.localFiles ?? []) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          const canonical = canonicalLocalResourcePath(trimmed, 'file', baseDir)
          if (!canonical) invalidFiles.push(trimmed)
          else if (!localFiles.includes(canonical)) localFiles.push(canonical)
        }
        if (invalidDirs.length > 0) {
          return {
            ok: false,
            error: `目录不存在或不是目录：${invalidDirs.join('、')}`
          } satisfies ToolFailure
        }
        if (invalidFiles.length > 0) {
          return {
            ok: false,
            error: `文件不存在或不是文件：${invalidFiles.join('、')}`
          } satisfies ToolFailure
        }
        if (targetHostIds.length === 0 && localDirs.length === 0 && localFiles.length === 0) {
          return {
            ok: false,
            error: '请至少指定一项主机、目录或文件'
          } satisfies ToolFailure
        }

        const longTerm = input.longTerm === true
        const pendingHostIds = effectiveHostIds.filter((id) =>
          longTerm ? !executor.isHostLongTermAuthorized(id) : !executor.isHostAuthorized(id)
        )
        const pendingLocalDirs = localDirs.filter((dir) =>
          longTerm
            ? !executor.isLocalPathLongTermAuthorized(dir, 'directory')
            : !executor.isLocalPathAuthorized(dir, 'directory')
        )
        const pendingLocalFiles = localFiles.filter((file) =>
          longTerm
            ? !executor.isLocalPathLongTermAuthorized(file, 'file')
            : !executor.isLocalPathAuthorized(file, 'file')
        )
        if (
          pendingHostIds.length === 0 &&
          pendingLocalDirs.length === 0 &&
          pendingLocalFiles.length === 0
        ) {
          return {
            ok: true,
            alreadyAuthorized: true,
            hostIds: effectiveHostIds,
            targetHostIds,
            jumpHostIds,
            localDirs,
            localFiles,
            longTerm
          }
        }
        const durationMinutes = input.durationMinutes ?? 15
        const requestedParts: string[] = []
        if (targetHosts.length > 0) {
          const folders = new Map(executor.deps.db.listFolders().map(folder => [folder.id, folder]))
          requestedParts.push('主机 ' + targetHosts.map(host => {
            const addressId = executor.hostTargets.binding(host.id)?.addressId
            const { hostname, port } = resolveHostConnectionTarget(host, { addressId }).address
            const folder = buildFolderPath(folders, host.folderId)
            return `${folder} / ${host.alias} (${formatPortForwardEndpoint(hostname, port)} · ${host.id})`
          }).join('、'))
        }
        if (localDirs.length > 0) requestedParts.push(`目录 ${localDirs.join('、')}`)
        if (localFiles.length > 0) requestedParts.push(`文件 ${localFiles.join('、')}`)
        const jumpLabel = jumpHostIds.map((id) => hostsById.get(id)?.alias ?? id).join(' → ')
        const modeLabel = longTerm ? '长期授权' : `临时授权（${durationMinutes} 分钟）`
        const action = `申请${modeLabel}：${requestedParts.join('；')}${
          jumpLabel ? `（自动包含跳板：${jumpLabel}）` : ''
        }`
        const hasLocalResources = localDirs.length > 0 || localFiles.length > 0
        const hostAlias =
          targetHosts.length > 0
            ? targetHosts.length === 1 && !hasLocalResources
              ? targetHosts[0]!.alias
              : `${targetHosts[0]!.alias} 等资源`
            : '本机资源'
        return executor.runGated({
          toolName: 'request_resource_authorization',
          toolCallId,
          callIdentity: { input, pendingHostIds, pendingLocalDirs, pendingLocalFiles },
          abortSignal,
          action,
          reason: input.reason,
          category: 'mutation',
          forceApproval: true,
          hostId: targetHosts[0]?.id ?? '',
          hostAlias,
          execute: async () => {
            if (effectiveHostIds.length && connectionTargetsChanged(executor, hostsById, effectiveHostIds)) {
              return { ok: false, error: '主机连接配置已变更，请重新确认后申请授权' }
            }
            let expiresAt: number | undefined
            if (longTerm) {
              executor.grantLongTermResources({
                hostIds: pendingHostIds,
                localDirs: pendingLocalDirs,
                localFiles: pendingLocalFiles
              })
            } else {
              expiresAt = executor.grantTemporaryResources(
                {
                  hostIds: pendingHostIds,
                  localDirs: pendingLocalDirs,
                  localFiles: pendingLocalFiles
                },
                durationMinutes * 60_000
              )
            }
            executor.notifyDataChanged({ kind: 'threadMetadata', threadId: executor.deps.threadId })
            return {
              ok: true,
              hostIds: effectiveHostIds,
              targetHostIds,
              jumpHostIds,
              localDirs,
              localFiles,
              longTerm,
              ...(longTerm ? {} : { durationMinutes, expiresAt })
            }
          },
          summarize: (value) => {
            if (!value.ok) return '资源授权失败'
            const parts: string[] = []
            if ('hostIds' in value && value.hostIds.length > 0) {
              parts.push(`${value.hostIds.length} 台主机`)
            }
            if ('localDirs' in value && value.localDirs.length > 0) {
              parts.push(`${value.localDirs.length} 个目录`)
            }
            if ('localFiles' in value && value.localFiles.length > 0) {
              parts.push(`${value.localFiles.length} 个文件`)
            }
            return `已授权 ${parts.join('、')}，${longTerm ? '长期有效' : `有效期 ${durationMinutes} 分钟`}`
          }
        })
      }
    })
  }

  const scheduledTaskTools: ToolSet = {
    list_scheduled_tasks: tool({
      description: 'List the user\'s scheduled Agent tasks, including their recurrence, enabled state, next run, scope, model, and latest run status.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'list_scheduled_tasks',
        toolCallId,
        abortSignal,
        action: '读取计划任务列表',
        reason: '查看已配置的定时 Agent 任务',
        category: 'readonly',
        hostAlias: '计划任务',
        audit: false,
        execute: async () => ({
          ok: true,
          tasks: executor.deps.db.getSettings().scheduledTasks.map((task) => ({
            id: task.id,
            name: task.name,
            prompt: task.prompt,
            enabled: task.enabled,
            schedule: task.schedule,
            projectId: task.projectId,
            hostIds: task.hostIds,
            modelId: task.modelId,
            reasoningEffort: task.reasoningEffort,
            nextRunAt: task.nextRunAt,
            lastRunAt: task.lastRunAt,
            lastRunStatus: task.lastRunStatus,
            lastRunError: task.lastRunError
          }))
        }),
        summarize: (value) => `共 ${value.tasks.length} 个计划任务`
      })
    }),
    create_scheduled_task: tool({
      description: 'Create a recurring or one-time Agent task. Use this after the user clearly asks to schedule repeated work. The task is saved locally and will create a conversation when it runs. Always explain the exact schedule and scope in the user-facing response.',
      inputSchema: z.object({
        name: z.string().trim().min(1),
        prompt: z.string().trim().min(1),
        schedule: scheduledTaskScheduleSchema,
        projectId: z.string().nullable().optional(),
        hostIds: z.array(z.string()).optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        approvalPolicy: z.enum(['readonly-auto', 'confirm-all', 'full-auto']).optional(),
        runOnThisComputer: z.boolean().optional(),
        newThreadEachRun: z.boolean().optional(),
        notification: z.enum(['important', 'always', 'never']).optional(),
        reason: z.string().trim().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'create_scheduled_task',
        scheduledTargetIds: uniqueStrings(input.hostIds ?? []),
        toolCallId,
        callIdentity: input,
        abortSignal,
        action: `创建计划任务「${input.name}」`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '计划任务',
        execute: async () => {
          const settings = executor.deps.db.getSettings()
          const projectId = input.projectId ?? null
          if (projectId && !executor.deps.db.getProject(projectId)) {
            return { ok: false, error: `项目不存在：${projectId}` }
          }
          const hostIds = uniqueStrings(input.hostIds ?? [])
          const invalidHosts = validateAuthorizedHostIds(executor, hostIds)
          if (invalidHosts) return invalidHosts
          for (const id of hostIds) {
            const denied = executor.hostTargets.check(id)
            if (denied) return denied
          }
          const localDirs = uniqueStrings(input.localDirs ?? [])
          const localFiles = uniqueStrings(input.localFiles ?? [])
          const invalidDirs = validateAuthorizedLocalDirs(executor, localDirs)
          if (invalidDirs) return invalidDirs
          const invalidFiles = validateAuthorizedLocalFiles(executor, localFiles)
          if (invalidFiles) return invalidFiles
          const now = Date.now()
          const schedule = input.schedule as ScheduledTaskSchedule
          const task: ScheduledTask = {
            id: `scheduled-${randomUUID().slice(0, 8)}`,
            name: input.name.trim(),
            prompt: input.prompt.trim(),
            enabled: true,
            schedule,
            projectId,
            hostIds,
            localDirs,
            localFiles,
            approvalPolicy: input.approvalPolicy ?? settings.defaultApprovalPolicy,
            modelId: input.modelId?.trim() || settings.selectedModelId,
            reasoningEffort: input.reasoningEffort?.trim() || settings.reasoningEffort,
            runOnThisComputer: input.runOnThisComputer ?? true,
            newThreadEachRun: input.newThreadEachRun ?? true,
            notification: (input.notification ?? 'important') as ScheduledTaskNotification,
            createdAt: now,
            updatedAt: now,
            nextRunAt: getNextScheduledRunAt(schedule, now),
            lastRunAt: null,
            lastRunThreadId: null,
            lastRunStatus: 'idle'
          }
          executor.deps.db.saveSettings({ scheduledTasks: [task, ...settings.scheduledTasks] })
          executor.notifyDataChanged('scheduledTasks')
          return { ok: true, task }
        },
        summarize: (value) => value.ok && 'task' in value ? `已创建计划任务 ${value.task.name}` : '创建计划任务失败'
      })
    }),
    update_scheduled_task: tool({
      description: 'Update, pause, or resume an existing scheduled Agent task. Omitted fields keep their current values.',
      inputSchema: z.object({
        taskId: z.string().min(1),
        name: z.string().trim().min(1).optional(),
        prompt: z.string().trim().min(1).optional(),
        enabled: z.boolean().optional(),
        schedule: scheduledTaskScheduleSchema.optional(),
        projectId: z.string().nullable().optional(),
        hostIds: z.array(z.string()).optional(),
        localDirs: z.array(z.string()).optional(),
        localFiles: z.array(z.string()).optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        runOnThisComputer: z.boolean().optional(),
        newThreadEachRun: z.boolean().optional(),
        notification: z.enum(['important', 'always', 'never']).optional(),
        reason: z.string().trim().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'update_scheduled_task',
        scheduledTargetIds: uniqueStrings(input.hostIds ??
          executor.deps.db.getSettings().scheduledTasks.find(task => task.id === input.taskId)?.hostIds ?? []),
        toolCallId,
        callIdentity: input,
        abortSignal,
        action: `更新计划任务 ${input.taskId}`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '计划任务',
        execute: async () => {
          const settings = executor.deps.db.getSettings()
          const current = settings.scheduledTasks.find((task) => task.id === input.taskId)
          if (!current) return { ok: false, error: `计划任务不存在：${input.taskId}` }
          const schedule = input.schedule ?? current.schedule
          const enabled = input.enabled ?? current.enabled
          const projectId = input.projectId !== undefined ? input.projectId : current.projectId
          if (projectId && !executor.deps.db.getProject(projectId)) {
            return { ok: false, error: `项目不存在：${projectId}` }
          }
          const hostIds = input.hostIds !== undefined ? uniqueStrings(input.hostIds) : current.hostIds
          const invalidHosts = validateAuthorizedHostIds(executor, hostIds)
          if (invalidHosts) return invalidHosts
          for (const id of hostIds) {
            const denied = executor.hostTargets.check(id)
            if (denied) return denied
          }
          const localDirs = input.localDirs !== undefined ? uniqueStrings(input.localDirs) : current.localDirs
          const localFiles = input.localFiles !== undefined ? uniqueStrings(input.localFiles) : current.localFiles
          const invalidDirs = validateAuthorizedLocalDirs(executor, localDirs)
          if (invalidDirs) return invalidDirs
          const invalidFiles = validateAuthorizedLocalFiles(executor, localFiles)
          if (invalidFiles) return invalidFiles
          const updated: ScheduledTask = {
            ...current,
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt.trim() } : {}),
            projectId,
            hostIds,
            localDirs,
            localFiles,
            ...(input.modelId !== undefined ? { modelId: input.modelId.trim() } : {}),
            ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort.trim() } : {}),
            ...(input.runOnThisComputer !== undefined ? { runOnThisComputer: input.runOnThisComputer } : {}),
            ...(input.newThreadEachRun !== undefined ? { newThreadEachRun: input.newThreadEachRun } : {}),
            ...(input.notification !== undefined ? { notification: input.notification as ScheduledTaskNotification } : {}),
            schedule,
            enabled,
            nextRunAt: enabled ? getNextScheduledRunAt(schedule) : null,
            updatedAt: Date.now()
          }
          executor.deps.db.saveSettings({ scheduledTasks: settings.scheduledTasks.map((task) => task.id === current.id ? updated : task) })
          executor.notifyDataChanged('scheduledTasks')
          return { ok: true, task: updated }
        },
        summarize: (value) => value.ok && 'task' in value ? `已更新计划任务 ${value.task.name}` : '更新计划任务失败'
      })
    }),
    delete_scheduled_task: tool({
      description: 'Delete an existing scheduled Agent task after the user asks to remove it.',
      inputSchema: z.object({ taskId: z.string().min(1), reason: z.string().trim().min(1) }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'delete_scheduled_task',
        toolCallId,
        callIdentity: input,
        abortSignal,
        action: `删除计划任务 ${input.taskId}`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '计划任务',
        execute: async () => {
          const settings = executor.deps.db.getSettings()
          const exists = settings.scheduledTasks.some((task) => task.id === input.taskId)
          if (!exists) return { ok: false, error: `计划任务不存在：${input.taskId}` }
          executor.deps.db.saveSettings({ scheduledTasks: settings.scheduledTasks.filter((task) => task.id !== input.taskId) })
          executor.notifyDataChanged('scheduledTasks')
          return { ok: true, taskId: input.taskId }
        },
        summarize: (value) => value.ok ? '计划任务已删除' : '删除计划任务失败'
      })
    })
  }

  const threadTools: ToolSet = {
    list_threads: tool({
      description:
        'List conversation threads with their context (local dirs, hosts, account scope), model selection, project binding, pin/archive state, and timestamps.',
      inputSchema: z.object({
        projectId: z.string().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_threads',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: '读取会话列表',
          reason: '检查会话及其上下文绑定',
          category: 'readonly',
          hostAlias: '工作区',
          audit: false,
          execute: async () => {
            const projectId = input.projectId?.trim()
            if (projectId && !executor.deps.db.getProject(projectId)) {
              return { ok: false, error: `项目不存在：${projectId}` }
            }
            const filtered = executor.deps.db
              .listThreads()
              .filter((thread) => !projectId || thread.projectId === projectId)
              .filter((thread) => input.includeArchived || !thread.isArchived)
            const limit = input.limit ?? 100
            return {
              ok: true,
              currentThreadId: executor.deps.threadId,
              total: filtered.length,
              threads: filtered.slice(0, limit).map(summarizeThread)
            }
          },
          summarize: (value) =>
            value.ok && 'threads' in value ? `共 ${value.total} 个会话` : '读取会话列表失败'
        })
      }
    }),
    create_thread: tool({
      description:
        'Create a conversation thread. If a project is specified, omitted localDirs, localFiles, hostIds, and hostAccountScope are inherited from the project. Explicitly attached resources must already be authorized in this session.',
      inputSchema: z.object({
        title: z.string().optional(),
        projectId: z.string().nullable().optional(),
        ...resourceFields,
        hostAccountScope: accountScopeSchema.nullable().optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const projectId = input.projectId ?? null
        const project = projectId ? executor.deps.db.getProject(projectId) : null
        if (projectId && !project) {
          return { ok: false, error: `项目不存在：${projectId}` } satisfies ToolFailure
        }
        const title = input.title?.trim() || '临时对话'
        return executor.runGated({
          toolName: 'create_thread',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `创建会话「${title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const resources = resolveValidatedScopeResources(
              executor,
              input,
              project ?? { localDirs: [], localFiles: [], hostIds: [] }
            )
            if (isFailure(resources)) return resources
            const thread = createThreadRecord(
              `thread-${randomUUID().slice(0, 8)}`,
              {
                ...resources,
                title,
                projectId,
                modelId: input.modelId,
                reasoningEffort: input.reasoningEffort
              },
              executor.deps.db.getSettings()
            )
            thread.isArchived = false
            thread.isUnread = false
            const created = executor.deps.db.insertThread(thread)
            executor.notifyDataChanged({
              kind: 'threadHistory',
              threadId: created.id,
              includeProjects: Boolean(created.projectId)
            })
            return { ok: true, thread: summarizeThread(created) }
          },
          summarize: (value) =>
            value.ok && 'thread' in value
              ? `已创建会话 ${value.thread.title}`
              : '创建会话失败'
        })
      }
    }),
    update_thread: tool({
      description:
        'Update a thread: rename, move to/unassign from a project, change local dirs/files, hosts, account scope, model, reasoning effort, pin, unread, or archive state. Explicitly attached resources must already be authorized in this session.',
      inputSchema: z.object({
        threadId: z.string().min(1),
        title: z.string().min(1).optional(),
        projectId: z.string().nullable().optional(),
        ...resourceFields,
        hostAccountScope: accountScopeSchema.nullable().optional(),
        modelId: z.string().optional(),
        reasoningEffort: z.string().optional(),
        isPinned: z.boolean().optional(),
        isUnread: z.boolean().optional(),
        isArchived: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db.getThread(input.threadId)
        if (!existing) {
          return { ok: false, error: `会话不存在：${input.threadId}` } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'update_thread',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `编辑会话「${existing.title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const projectId =
              input.projectId !== undefined ? input.projectId : existing.projectId
            if (projectId && !executor.deps.db.getProject(projectId)) {
              return { ok: false, error: `项目不存在：${projectId}` }
            }

            let nextTitle: string | undefined
            if (input.title !== undefined) {
              nextTitle = input.title.trim()
              if (!nextTitle) return { ok: false, error: '会话标题不能为空' }
            }

            const resources = resolveValidatedScopeResources(executor, input, existing)
            if (isFailure(resources)) return resources
            const { localDirs, localFiles, hostIds, hostAccountScope: nextScope } = resources

            const selection =
              input.modelId !== undefined || input.reasoningEffort !== undefined
                ? resolveThreadModelSelection(executor.deps.db.getSettings(), input, existing)
                : null

            const updated = executor.deps.db.updateThread(existing.id, {
              ...(nextTitle !== undefined ? { title: nextTitle } : {}),
              projectId,
              localDirs,
              localFiles,
              hostIds,
              hostAccountScope: nextScope ?? {},
              ...selection,
              ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
              ...(input.isUnread !== undefined ? { isUnread: input.isUnread } : {}),
              ...(input.isArchived !== undefined ? { isArchived: input.isArchived } : {})
            })
            if (!updated) return { ok: false, error: `更新会话失败：${existing.id}` }
            executor.notifyDataChanged(
              projectId !== existing.projectId
                ? 'projects'
                : { kind: 'threadMetadata', threadId: updated.id }
            )
            return { ok: true, thread: summarizeThread(updated) }
          },
          summarize: (value) =>
            value.ok && 'thread' in value
              ? `已更新会话 ${value.thread.title}`
              : '更新会话失败'
        })
      }
    }),
    fork_thread: tool({
      description:
        'Fork a conversation thread into a new branch, copying its messages, context (local dirs, hosts, account scope), model selection, and context summary.',
      inputSchema: z.object({
        threadId: z.string().min(1),
        title: z.string().min(1).optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db.getThread(input.threadId)
        if (!existing) {
          return { ok: false, error: `会话不存在：${input.threadId}` } satisfies ToolFailure
        }
        const customTitle = input.title?.trim()
        return executor.runGated({
          toolName: 'fork_thread',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `分支会话「${existing.title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const forked = executor.deps.db.forkThread(existing.id)
            if (!forked) return { ok: false, error: `分支会话失败：${existing.id}` }
            let thread = forked.thread
            if (customTitle) {
              const renamed = executor.deps.db.updateThread(forked.thread.id, {
                title: customTitle
              })
              if (renamed) thread = renamed
            }
            executor.notifyDataChanged({
              kind: 'threadHistory',
              threadId: thread.id,
              includeProjects: Boolean(thread.projectId)
            })
            return {
              ok: true,
              thread: summarizeThread(thread),
              messageCount: forked.messages.length
            }
          },
          summarize: (value) =>
            value.ok && 'thread' in value
              ? `已创建分支会话 ${value.thread.title}（${value.messageCount} 条消息）`
              : '分支会话失败'
        })
      }
    }),
    delete_thread: tool({
      description:
        'Delete a conversation thread and its messages. The currently running thread cannot delete itself.',
      inputSchema: z.object({
        threadId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const existing = executor.deps.db.getThread(input.threadId)
        if (!existing) {
          return { ok: false, error: `会话不存在：${input.threadId}` } satisfies ToolFailure
        }
        if (existing.id === executor.deps.threadId) {
          return {
            ok: false,
            error: '不能删除当前正在对话的会话；请切换到其他会话后再删除'
          } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_thread',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `删除会话「${existing.title}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '工作区',
          execute: async () => {
            const lifecycle = threadLifecycleFor(executor.deps.db)
            if (!lifecycle || lifecycle.isClosing(executor.deps.threadId)) {
              return { ok: false, error: '会话已断开' }
            }
            if (await lifecycle.delete(existing.id)) {
              return { ok: true, threadId: existing.id, title: existing.title }
            }
            return { ok: false, error: `删除会话失败：${existing.id}` }
          },
          summarize: (value) =>
            value.ok && 'title' in value ? `已删除会话 ${value.title}` : '删除会话失败'
        })
      }
    })
  }

  const toModelOutput = createBuiltinResultOutput(executor)
  const subAgentTools = options.allowSubAgents !== false && subAgentManager
    ? createSubAgentTools(executor, subAgentManager)
    : {}

  const registerSkill = async (path: string): Promise<boolean> => {
    const settings = executor.deps.db.getSettings()
    const skills = await normalizeSkillReferencesForStorage({
      ...settings,
      skills: [...(settings.skills ?? []), { path, enabled: true }]
    })
    executor.deps.db.saveSettings({ skills })
    executor.notifyDataChanged('all')
    return true
  }

  const skillTools: ToolSet = {
    skill_list: tool({
      description:
        'List metadata for skills enabled in the current workspace (skillId, name, description, source). Match by name/description, then call skill_read with the exact skillId to load the full SKILL.md before following its instructions. Path is included only for managed-skill editing.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'skill_list',
          toolCallId,
          abortSignal,
          action: '读取已启用技能列表',
          reason: '检查当前会话可用的技能',
          category: 'readonly',
          hostAlias: '技能',
          audit: false,
          execute: async () => {
            const skills = await getEnabledSkills(executor.deps.db.getSettings())
            return {
              ok: true,
              skills: skills.map((skill) => ({
                skillId: skill.id,
                name: skill.name,
                description: skill.description,
                path: skill.path,
                managed: skill.managed,
                imported: skill.imported
              }))
            }
          },
          summarize: (value) =>
            value.ok && 'skills' in value
              ? `共 ${Array.isArray(value.skills) ? value.skills.length : 0} 个已启用技能`
              : '读取技能列表失败'
        })
      }
    }),
    skill_read: tool({
      description:
        'Load the full SKILL.md for an enabled skill using the exact skillId from the runtime context or skill_list. Use progressive disclosure: load the main SKILL.md first, then pass a relative file path inside the skill directory only when its references, scripts, or assets are needed.',
      inputSchema: z.object({
        skillId: z
          .string()
          .trim()
          .min(1)
          .describe('Exact skillId shown in runtime context or returned by skill_list'),
        file: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Optional relative path inside the skill directory for bundled resources')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'skill_read',
          toolCallId,
          abortSignal,
          action: `读取技能 ${input.skillId}${input.file ? ` / ${input.file}` : ''}`,
          reason: '按需加载技能说明或技能目录内的参考文件',
          category: 'readonly',
          hostAlias: '技能',
          audit: false,
          execute: async () =>
            readSkillContent(executor.deps.db.getSettings(), input.skillId, input.file),
          summarize: (value) =>
            value.ok && 'name' in value
              ? `已读取技能 ${String(value.name ?? '')}`
              : '读取技能失败'
        })
      }
    }),
    skill_write: tool({
      description:
        'Create or update a concise local GGTerm2 skill. Use when the user asks to create, edit, or turn a repeatable workflow into a skill. Keep it short and operational: provide a clear one-line description, brief purpose, concrete trigger conditions, 3-8 short steps, and only essential guardrails. The tool writes a concise SKILL.md in the app-managed skills directory, generates frontmatter automatically, and enables newly created skills. For edits, call skill_list or skill_read first and pass the existing managed skill directory as path.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(80).describe('Concise skill name'),
        description: z
          .string()
          .trim()
          .min(1)
          .max(400)
          .describe('One-sentence description of what the skill does and when to trigger it'),
        purpose: z
          .string()
          .trim()
          .min(1)
          .max(400)
          .describe('Brief goal of the skill in one or two sentences'),
        whenToUse: z
          .array(z.string().trim().min(1).max(240))
          .min(1)
          .max(6)
          .describe('Concrete trigger conditions; keep each item short'),
        steps: z
          .array(z.string().trim().min(1).max(240))
          .min(1)
          .max(8)
          .describe('Ordered workflow steps, each a short actionable sentence'),
        guardrails: z
          .array(z.string().trim().min(1).max(240))
          .max(5)
          .optional()
          .describe('Only essential must/never constraints'),
        path: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Existing managed skill directory to update; omit to create a new skill'),
        reason: z.string().trim().min(1).max(200)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const content = buildConciseSkillContent(input)
        if (content.length > 4000) {
          return {
            ok: false,
            error: '技能内容过长，请压缩目标、步骤和注意事项'
          } satisfies ToolFailure
        }
        const updating = Boolean(input.path)
        return executor.runGated({
          toolName: 'skill_write',
          toolCallId,
          abortSignal,
          action: `${updating ? '编辑' : '创建'}技能「${input.name}」`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '技能',
          audit: false,
          execute: async () => {
            const result = updating
              ? await updateManagedSkill({
                  path: input.path!,
                  name: input.name,
                  description: input.description,
                  content
                })
              : await createManagedSkill({
                  name: input.name,
                  description: input.description,
                  content
                })
            if (!result.ok || !result.path) {
              return {
                ok: false,
                error: result.error ?? (updating ? '更新技能失败' : '创建技能失败')
              }
            }
            const enabled = await registerSkill(result.path)
            return {
              ok: true,
              path: result.path,
              name: input.name,
              description: input.description,
              content,
              created: !updating,
              enabled
            }
          },
          summarize: (value) =>
            value.ok && 'name' in value
              ? `${value.created ? '已创建' : '已更新'}技能 ${String(value.name ?? '')}`
              : `${updating ? '更新' : '创建'}技能失败`
        })
      }
    }),
    skill_install: tool({
      description:
        'Import and enable a skill from an HTTPS Git repository such as GitHub or GitLab. Use when the user provides a repository URL and asks to install/import a skill. The repository can contain a root SKILL.md, a single nested skill, or multiple skills. If multiple skills are found, omit path first to receive available skill paths, then call again with the chosen relative path. Supports optional branch/tag via ref.',
      inputSchema: z.object({
        repoUrl: z
          .string()
          .trim()
          .min(1)
          .describe('HTTPS Git repository URL, e.g. https://github.com/owner/repo'),
        path: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Relative skill directory inside the repository containing SKILL.md'),
        ref: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Optional branch or tag to clone'),
        reason: z.string().trim().min(1).max(200)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'skill_install',
          toolCallId,
          abortSignal,
          action: `从仓库导入技能 ${input.repoUrl}${input.path ? ` / ${input.path}` : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '技能',
          audit: false,
          execute: async () => {
            const result = await installSkillFromRepository({
              repoUrl: input.repoUrl,
              path: input.path,
              ref: input.ref,
              abortSignal
            })
            if (!result.ok || !result.installed || !result.path) {
              return result
            }
            const enabled = await registerSkill(result.path)
            return {
              ...result,
              enabled
            }
          },
          summarize: (value) => {
            if (value.ok && value.installed && 'name' in value) {
              return `已导入技能 ${String(value.name ?? '')}`
            }
            if (value.ok && 'available' in value && Array.isArray(value.available)) {
              return `仓库包含 ${value.available.length} 个技能，请指定 path`
            }
            return '导入技能失败'
          }
        })
      }
    })
  }

  const topologyTools: ToolSet = {
    render_topology: tool({
      description:
        'Render a structured infrastructure topology diagram inline in the conversation. Use this when the user asks to draw/visualize a network, system architecture, deployment flow, dependency graph, or connection map. Provide logical nodes and edges; the UI automatically computes a layered left-to-right layout, draws arrows/groups/status colors, and keeps the diagram visible in chat history. Node order determines vertical order within a column. Use kind to convey node role and status for health/alert state. Use diagramId with the same value if you need to replace an existing diagram in the same assistant response. Keep content grounded in user-provided facts or verified tool output; do not invent connections.',
      inputSchema: z.object({
        diagramId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe('Optional stable ID for replacing the same diagram in this response.'),
        title: z.string().trim().min(1).max(100).optional(),
        caption: z.string().trim().min(1).max(300).optional(),
        nodes: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64),
              label: z.string().trim().min(1).max(80),
              kind: z
                .enum([
                  'internet',
                  'cloud',
                  'network',
                  'gateway',
                  'router',
                  'firewall',
                  'switch',
                  'load-balancer',
                  'server',
                  'host',
                  'database',
                  'storage',
                  'service',
                  'client',
                  'container',
                  'custom'
                ])
                .optional(),
              detail: z
                .string()
                .trim()
                .max(160)
                .optional()
                .describe('Optional secondary line such as IP, role, or version.'),
              status: z
                .enum(['neutral', 'active', 'success', 'warning', 'error'])
                .optional(),
              group: z
                .string()
                .trim()
                .min(1)
                .max(64)
                .optional()
                .describe('Optional group ID for drawing a dashed boundary.'),
              layer: z
                .number()
                .int()
                .min(0)
                .max(20)
                .optional()
                .describe('Optional explicit left-to-right column override.')
            })
          )
          .min(1)
          .max(40),
        edges: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64).optional(),
              from: z.string().trim().min(1),
              to: z.string().trim().min(1),
              label: z.string().trim().max(80).optional(),
              direction: z.enum(['forward', 'both', 'none']).optional(),
              style: z.enum(['solid', 'dashed', 'dotted']).optional(),
              status: z
                .enum(['neutral', 'active', 'success', 'warning', 'error'])
                .optional()
            })
          )
          .max(80)
          .optional(),
        groups: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64),
              label: z.string().trim().min(1).max(60),
              tone: z
                .enum(['neutral', 'blue', 'green', 'amber', 'red', 'purple'])
                .optional()
            })
          )
          .max(12)
          .optional()
      }),
      execute: async (input, { toolCallId }) => {
        const normalized = normalizeTopologyDraft(input)
        if (!normalized.ok) return { ok: false, error: normalized.error } satisfies ToolFailure
        const value = normalized.value
        const diagramKey =
          value.diagramId?.replace(/[^a-zA-Z0-9_-]/g, '-') || toolCallId
        const partId = `part-topology-${diagramKey}`
        executor.deps.upsertPart({
          id: partId,
          type: 'topology',
          toolCallId,
          ...(value.diagramId ? { diagramId: value.diagramId } : {}),
          ...(value.title ? { title: value.title } : {}),
          ...(value.caption ? { caption: value.caption } : {}),
          nodes: value.nodes,
          edges: value.edges,
          ...(value.groups.length > 0 ? { groups: value.groups } : {}),
          updatedAt: Date.now()
        })
        return {
          ok: true,
          diagramId: value.diagramId ?? toolCallId,
          nodeCount: value.nodes.length,
          edgeCount: value.edges.length,
          summary: `已渲染${value.title ? `「${value.title}」` : ''}拓扑图（${value.nodes.length} 个节点，${value.edges.length} 条连接）`
        }
      }
    })
  }

  const chartTools: ToolSet = {
    render_chart: tool({
      description:
        'Render a structured data chart inline in the conversation. Use this when the user asks to visualize quantitative data such as disk usage, capacity breakdown, network throughput over time, CPU/memory/GPU trends, or comparisons across hosts/directories. Supported kinds: line, area, bar (with optional stacked), pie, doughnut. For line/area/bar provide categories (x-axis labels, max 80; bar max 30) and series (1-8 series, each values length must equal categories length). For pie/doughnut provide slices with label and value. Use unit for suffixes such as %, MB/s, GB. Use chartId with the same value to replace an existing chart in the same assistant response. Only chart real data from the user or verified tool output; never invent numbers. For topology/architecture diagrams use render_topology instead.',
      inputSchema: z.object({
        chartId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe('Optional stable ID for replacing the same chart in this response.'),
        title: z.string().trim().min(1).max(100).optional(),
        caption: z.string().trim().min(1).max(300).optional(),
        kind: z
          .enum(['line', 'area', 'bar', 'pie', 'doughnut'])
          .describe('Chart type.'),
        unit: z
          .string()
          .trim()
          .min(1)
          .max(16)
          .optional()
          .describe('Optional value suffix shown in tooltips/axes, e.g. %, MB/s, GB.'),
        categories: z
          .array(z.string().trim().min(1).max(40))
          .min(1)
          .max(80)
          .optional()
          .describe('X-axis labels. Required for line/area/bar.'),
        series: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(40).optional(),
              values: z.array(z.number()).min(1).max(80),
              tone: z
                .enum(['blue', 'green', 'amber', 'red', 'purple', 'cyan', 'pink', 'slate'])
                .optional()
                .describe('Optional semantic color; defaults to palette order.')
            })
          )
          .min(1)
          .max(8)
          .optional()
          .describe('Data series. Required for line/area/bar. Each values length must match categories.'),
        slices: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(40),
              value: z.number(),
              tone: z
                .enum(['blue', 'green', 'amber', 'red', 'purple', 'cyan', 'pink', 'slate'])
                .optional()
            })
          )
          .min(1)
          .max(16)
          .optional()
          .describe('Slice data. Required for pie/doughnut; values must be non-negative.'),
        stacked: z
          .boolean()
          .optional()
          .describe('Stack bar series on top of each other. Only valid for kind=bar.')
      }),
      execute: async (input, { toolCallId }) => {
        const normalized = normalizeChartDraft(input)
        if (!normalized.ok) return { ok: false, error: normalized.error } satisfies ToolFailure
        const value = normalized.value
        const chartKey = value.chartId?.replace(/[^a-zA-Z0-9_-]/g, '-') || toolCallId
        const partId = `part-chart-${chartKey}`
        if (isCartesianChartDraft(value)) {
          executor.deps.upsertPart({
            id: partId,
            type: 'chart',
            toolCallId,
            ...(value.chartId ? { chartId: value.chartId } : {}),
            ...(value.title ? { title: value.title } : {}),
            ...(value.caption ? { caption: value.caption } : {}),
            kind: value.kind,
            ...(value.unit ? { unit: value.unit } : {}),
            categories: value.categories,
            series: value.series,
            ...(value.stacked ? { stacked: true } : {}),
            updatedAt: Date.now()
          })
          return {
            ok: true,
            chartId: value.chartId ?? toolCallId,
            kind: value.kind,
            summary: `已渲染${value.title ? `「${value.title}」` : ''}${value.kind === 'line' ? '折线图' : value.kind === 'area' ? '面积图' : '柱状图'}（${value.series.length} 个系列，${value.categories.length} 个数据点）`
          }
        }
        executor.deps.upsertPart({
          id: partId,
          type: 'chart',
          toolCallId,
          ...(value.chartId ? { chartId: value.chartId } : {}),
          ...(value.title ? { title: value.title } : {}),
          ...(value.caption ? { caption: value.caption } : {}),
          kind: value.kind,
          ...(value.unit ? { unit: value.unit } : {}),
          slices: value.slices,
          updatedAt: Date.now()
        })
        return {
          ok: true,
          chartId: value.chartId ?? toolCallId,
          kind: value.kind,
          summary: `已渲染${value.title ? `「${value.title}」` : ''}${value.kind === 'doughnut' ? '环形图' : '饼图'}（${value.slices.length} 个分片）`
        }
      }
    })
  }

  return {
    ...userChoiceTools,
    ...createHostLookupTools(executor),
    ...resourceAuthorizationTools,
    ...createHostManagementTools(executor, remoteTargetSchema),
    ...createFolderTools(executor),
    ...scheduledTaskTools,
    ...createProjectTools(executor),
    set_asset_pinned: createAssetPinTool(executor),
    ...threadTools,
    ...createCommandTools(executor, remoteTargetSchema, toModelOutput, allowUserChoice),
    ...createSftpTools(executor, remoteTargetSchema, toModelOutput),
    ...createLocalFileTools(executor, toModelOutput),
    ...(allowLocalExecution ? { query_tool_result: createResultQueryTool(executor) } : {}),
    ...createBrowserTools(executor),
    ...skillTools,
    ...createMcpManagementTools(executor),
    ...subAgentTools,
    ...createPortForwardTools(executor, remoteTargetSchema),
    ...topologyTools,
    ...chartTools
  }
}
