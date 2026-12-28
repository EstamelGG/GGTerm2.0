import { tool, type ToolExecutionOptions, type ToolSet } from 'ai'
import { z } from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '@shared/host-utils'
import type { ExecOptions } from '../shell/shell-session-manager'
import type { UnifiedExecResult, UnifiedExecSessionSummary } from '../shell/types'
import { SHELL_INPUT_MODES } from '../shell/shell-input'
import { prepareShellReview } from './shell-review'
import type { createBuiltinResultOutput } from './builtin-result-output'
import {
  CHILD_SECRET_GUIDANCE,
  isFailure,
  resolveLocalCwd,
  resolveRemoteTarget,
  type RemoteTargetSchema
} from './tool-helpers'
import { truncateText, type AgentToolExecutor, type ToolFailure } from './tool-runtime'

function summarizeUnifiedExecResult(result: UnifiedExecResult): string {
  const combined = result.output.trim() || result.stderr?.trim() || ''
  if (result.error) return truncateText(result.error, 800)
  if (result.state === 'running' || result.running) {
    const prefix = result.sessionId
      ? `仍在运行（sessionId: ${result.sessionId}，${result.durationMs}ms）`
      : `仍在运行（${result.durationMs}ms）`
    return combined ? truncateText(`${prefix}\n${combined}`, 800) : prefix
  }
  if (result.state === 'terminated') {
    return combined ? truncateText(`命令已终止\n${combined}`, 800) : '命令已终止'
  }
  if (result.state === 'exited' && result.succeeded === true) {
    return combined
      ? truncateText(combined, 800)
      : `执行完成（exit 0，${result.durationMs}ms）`
  }
  if (result.state === 'exited') {
    const prefix = `命令已结束（exit ${result.exitCode ?? 'unknown'}，${result.durationMs}ms）`
    return combined ? truncateText(`${prefix}\n${combined}`, 800) : prefix
  }
  return truncateText(
    result.stderr?.trim() ||
    result.output.trim() ||
    `命令执行失败（exit ${result.exitCode ?? 'unknown'}）`,
    800
  )
}

function redactSecretText(text: string, secret: string): string {
  if (!secret || !text || !text.includes(secret)) return text
  return text.split(secret).join('••••••')
}

function redactSecretFromExecResult(result: UnifiedExecResult, secret: string): UnifiedExecResult {
  return {
    ...result,
    output: redactSecretText(result.output, secret),
    ...(result.stderr !== undefined
      ? { stderr: redactSecretText(result.stderr, secret) }
      : {}),
    ...(result.error !== undefined ? { error: redactSecretText(result.error, secret) } : {})
  }
}

function previewInput(data: string): string {
  if (data === '\x03') return 'Ctrl+C'
  const trimmed = JSON.stringify(data).slice(1, -1)
  return trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed
}

function sessionAccessError(
  executor: AgentToolExecutor,
  session: UnifiedExecSessionSummary
): string | undefined {
  if (session.ownerThreadId !== executor.deps.threadId) {
    return session.kind === 'remote'
      ? '该远程命令会话不属于当前会话，无法访问'
      : '该本地命令会话不属于当前会话，无法访问'
  }
  if (session.kind === 'remote') {
    if (!executor.isHostAuthorized(session.hostId)) return '该命令会话所在主机未授权访问。'
  } else if (executor.deps.allowLocalExecution === false) {
    return '此任务已关闭本机命令和本地文件访问'
  } else if (session.cwd && !executor.isLocalPathAuthorized(session.cwd, 'directory')) {
    return '命令会话的工作目录未在当前会话中授权'
  }
}

function requireOwnedExecSession(
  executor: AgentToolExecutor,
  sessionId: string
): UnifiedExecSessionSummary | ToolFailure {
  const remote = executor.deps.sshManager.getExecSession(sessionId)
  if (!remote && executor.deps.allowLocalExecution === false) {
    return { ok: false, error: '此任务已关闭本机命令和本地文件访问' }
  }
  const session = remote ?? executor.deps.localShellManager.getExecSession(sessionId)
  if (!session) return { ok: false, error: `未找到命令会话：${sessionId}` }
  const error = sessionAccessError(executor, session)
  return error ? { ok: false, error } : session
}

function validateSession(executor: AgentToolExecutor, expected: UnifiedExecSessionSummary): ToolFailure | undefined {
  const actual = requireOwnedExecSession(executor, expected.sessionId)
  if (isFailure(actual)) return actual
  if (actual.kind !== expected.kind || actual.createdAt !== expected.createdAt ||
      actual.hostId !== expected.hostId || actual.hostLocation?.hostname !== expected.hostLocation?.hostname ||
      actual.hostLocation?.port !== expected.hostLocation?.port) {
    return { ok: false, error: '命令会话的执行目标已变更，请重新选择。' }
  }
}

export function createCommandTools(
  executor: AgentToolExecutor,
  remoteTargetSchema: RemoteTargetSchema,
  toModelOutput: ReturnType<typeof createBuiltinResultOutput>,
  allowUserChoice: boolean
): ToolSet {
  const { sshManager, localShellManager } = executor.deps
  const allowLocalExecution = executor.deps.allowLocalExecution !== false
  const commandTarget = {
    hostId: z.string().trim().min(1).describe(
      allowLocalExecution
        ? `Pass an authorized remote host ID or use "${LOCAL_EXECUTION_HOST_ID}" only after the user explicitly confirms local execution.`
        : 'Required authorized remote host ID for the specified target.'
    ),
    cwd: z.string().optional().describe(
      allowLocalExecution
        ? 'Optional working directory. Local commands require an authorized directory.'
        : 'Optional working directory on the remote host.'
    ),
    shell: z.enum(['auto', 'powershell', 'cmd', 'bash', 'sh']).optional().describe(
      allowLocalExecution ? 'Local shell override. Omit for SSH.' : 'Omit for SSH.'
    )
  }
  const commandScope = allowLocalExecution
    ? 'on an authorized remote SSH host or a confirmed local target'
    : 'on an authorized remote SSH host only'

  const commandFields = (summary: string, tty: string) => ({
    command: z.string().min(1),
    summary: z.string().trim().min(1).max(100).describe(summary),
    ...commandTarget,
    tty: z.boolean().optional().describe(tty)
  })
  const commandOptions = {
    reason: z.string().min(1),
    ...remoteTargetSchema
  }
  const foregroundSchema = z.object({
    ...commandFields(
      'One-line concise purpose of this command, at most 100 characters.',
      'Allocate a PTY only for programs that require one. Defaults to false, including python3 -i.'
    ),
    yieldMs: z
      .number()
      .int()
      .min(200)
      .max(60_000)
      .optional()
      .describe('Max wait time in ms before yielding a running sessionId (default 8000).'),
    execTimeoutMs: z
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .optional()
      .describe(
        'Optional hard timeout in ms for command execution. Omit for no execution timeout; yieldMs only yields a running session.'
      ),
    maxChars: z
      .number()
      .int()
      .min(400)
      .max(60_000)
      .optional()
      .describe('Max output characters returned (head+tail truncated, default 12000).'),
    ...commandOptions
  })
  const backgroundSchema = z.object({
    ...commandFields(
      'Short one-line description of the background service or task.',
      'Allocate a PTY only for programs that require one. Defaults to false.'
    ),
    maxChars: z
      .number()
      .int()
      .min(400)
      .max(12_000)
      .optional()
      .describe('Maximum startup output characters returned (default 4000).'),
    ...commandOptions
  })

  // Approval and actual execution may be cancelled independently by the run or SDK.
  function executionSignal(step?: AbortSignal) {
    const owner = executor.deps.abortSignal
    return owner && step && owner !== step ? AbortSignal.any([owner, step]) : owner ?? step
  }

  async function runCommand(
    toolName: 'exec_command' | 'run_background_command',
    input: z.infer<typeof foregroundSchema>,
    { toolCallId, abortSignal }: ToolExecutionOptions<unknown>
  ) {
    const background = toolName === 'run_background_command'
    const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
    if (!hostId) {
      return {
        ok: false,
        error: `${toolName} 必须传 hostId：本机请传 "${LOCAL_EXECUTION_HOST_ID}"，远端请传真实主机 ID`
      } satisfies ToolFailure
    }
    const target = hostId === LOCAL_EXECUTION_HOST_ID
      ? resolveLocalCwd(executor, input.cwd)
      : resolveRemoteTarget(executor, hostId, input)
    if (isFailure(target)) return target
    const local = typeof target === 'string'
    const hostAlias = local ? '本机' : target.host.alias
    const shellReview = prepareShellReview({
      command: input.command,
      hostAlias,
      goal: executor.deps.userGoal,
      reason: input.reason,
      summary: input.summary
    })
    return executor.runGated({
      toolName,
      toolCallId,
      callIdentity: input,
      validateBeforeExecute: local ? undefined : target.validateBeforeExecute,
      abortSignal,
      shellReview,
      action: shellReview.command,
      summary: shellReview.summary,
      reason: shellReview.reason,
      commandText: input.command,
      category: executor.deps.approvalGate.classifyCommand(input.command),
      ...(local ? { hostAlias } : target.trace),
      execute: async (onOutput) => {
        // Temporary grants can expire during approval.
        if (local && !executor.isLocalPathAuthorized(target, 'directory')) {
          throw new Error('命令目标授权已失效，请重新申请授权')
        }
        const options: ExecOptions = {
          tty: input.tty,
          ownerThreadId: executor.deps.threadId,
          onOutput,
          ...(background ? {
            backgroundTask: true,
            label: input.summary,
            yieldMs: 500,
            maxChars: input.maxChars ?? 4_000
          } : {
            yieldMs: input.yieldMs,
            execTimeoutMs: input.execTimeoutMs,
            maxChars: input.maxChars,
            abortSignal: executionSignal(abortSignal)
          })
        }
        return local
          ? localShellManager.execUnified(input.command, { ...options, cwd: target, shell: input.shell })
          : sshManager.execUnified(target.host, input.command, {
              ...target.options, ...options, cwd: input.cwd, hostLocation: target.trace.hostLocation
            })
      },
      summarize: result =>
        background && result.running && result.sessionId
          ? `已转入后台（sessionId: ${result.sessionId}）`
          : summarizeUnifiedExecResult(result)
    })
  }

  return {
    exec_command: tool({
      toModelOutput,
      description: `Run a command ${commandScope}. Clarify ambiguous targets before execution. Check its OS and package manager before platform-specific commands. Filter large results at the source. A command still running after yieldMs returns a sessionId for write_stdin or close_exec_session. Check state, succeeded and exitCode for process status. ok only indicates a usable response. Do not mask non-zero probe exits with "|| true". Use tty for terminal UIs and sudo. For persistent Python use python3 -i without a PTY and write_stdin mode="code".`,
      inputSchema: foregroundSchema,
      execute: (input, context) => runCommand('exec_command', input, context)
    }),
    run_background_command: tool({
      toModelOutput,
      description: `Start a service, watcher or other persistent command ${commandScope}. The process has no timeout and survives conversation switches until stopped or the conversation is deleted. Returns startup output and exit status on early exit, otherwise a sessionId for write_stdin or close_exec_session. Use list_exec_sessions to inspect active sessions.`,
      inputSchema: backgroundSchema,
      execute: (input, context) => runCommand('run_background_command', input, context)
    }),
    write_stdin: tool({
      toModelOutput,
      description:
        'Write to an authorized command session or poll with empty chars. Never send passwords in chars. ' +
        (allowUserChoice
          ? 'For a password prompt use a secretId from request_secret.'
          : 'For a password prompt stop and use report_to_parent with kind="question".'),
      inputSchema: z.object({
        sessionId: z.string().min(1),
        mode: z.enum(SHELL_INPUT_MODES).optional().describe(
          'raw (default) for keystrokes, input() replies and signals. paste inserts text in a bracketed-paste PTY without Enter. code executes complete original Python source in a non-PTY python3 -i session, preserving variables. Use print for results.'
        ),
        chars: z
          .string()
          .default('')
          .describe('Input characters to send (e.g. "yes\\n" or "\\x03"). Leave empty to poll output.'),
        secretId: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            allowUserChoice
              ? 'Handle from request_secret. Use empty chars and raw mode to submit the password plus Enter securely.'
              : CHILD_SECRET_GUIDANCE
          ),
        yieldMs: z
          .number()
          .int()
          .min(100)
          .max(60_000)
          .optional()
          .describe('Max wait time in ms for output or exit (default 5000).'),
        maxChars: z
          .number()
          .int()
          .min(400)
          .max(60_000)
          .optional()
          .describe('Max output characters returned (default 12000).'),
        reason: z.string().optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const session = requireOwnedExecSession(executor, input.sessionId)
        if (isFailure(session)) return session
        const rawChars = input.chars ?? ''
        const mode = input.mode ?? 'raw'
        const hasSecret = Boolean(input.secretId?.trim())
        if (hasSecret && rawChars.length > 0) {
          return {
            ok: false,
            error: 'secretId 与 chars 不能同时使用；安全提交密码时请将 chars 留空。'
          } satisfies ToolFailure
        }
        if (hasSecret && mode !== 'raw') {
          return {
            ok: false,
            error: '安全提交密码仅支持 raw 模式。'
          } satisfies ToolFailure
        }
        const secret = executor.resolveSecretForStdin(
          input.secretId,
          session.kind === 'remote' ? session.hostId : undefined
        )
        if (isFailure(secret)) return secret
        const secretPassword = secret.password
        const chars = secretPassword !== undefined ? `${secretPassword}\n` : rawChars
        const isPollOnly = chars.length === 0
        const target = '（' + session.hostAlias + ' · ' + session.sessionId + '）'
        const interrupt = mode === 'raw' && chars === '\x03'
        const operation = { code: '执行 Python 源码', paste: '粘贴文本', raw: '发送交互输入' }[mode]
        const reason = input.reason?.trim() ||
          (secretPassword !== undefined
            ? '向交互式密码提示安全提交已保存的密码'
            : isPollOnly
              ? '轮询运行中的命令输出'
              : interrupt
                ? '向运行中的命令发送 Ctrl+C'
                : operation)
        const manager = session.kind === 'remote' ? sshManager : localShellManager
        const shellReview = isPollOnly ? undefined : prepareShellReview({
          command: session.command,
          recentOutput: manager.getExecSessionTail(session.sessionId),
          input: secretPassword !== undefined ? '[安全密码]' : chars,
          hostAlias: session.hostAlias,
          goal: executor.deps.userGoal,
          reason
        })
        const reviewed = shellReview?.input ?? ''
        let action = operation + target + '\n' + reviewed
        if (isPollOnly) action = '读取命令会话输出' + target
        else if (interrupt) action = '中断命令会话' + target
        else if (secretPassword !== undefined) {
          action = '向 ' + session.hostAlias + ' 会话 ' + session.sessionId + ' 安全输入密码'
        } else if (mode === 'raw') {
          action = '向 ' + session.hostAlias + ' 会话 ' + session.sessionId + ' 输入：' + previewInput(reviewed)
        }

        return executor.runGated({
          toolName: 'write_stdin',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action,
          ...(!isPollOnly && mode !== 'code' && secretPassword === undefined
            ? { commandText: chars }
            : {}),
          shellReview,
          reason: shellReview?.reason ?? reason,
          category: isPollOnly ? 'readonly' : 'mutation',
          execSessionId: input.sessionId,
          validateBeforeExecute: () => validateSession(executor, session),
          auditSessionId: input.sessionId,
          ...(session.kind === 'remote' ? { hostId: session.hostId, hostLocation: session.hostLocation } : {}),
          hostAlias: session.hostAlias,
          audit: !isPollOnly,
          execute: async (onOutput) => {
            const safeOutput =
              secretPassword !== undefined
                ? (stream: 'stdout' | 'stderr', text: string) =>
                    onOutput(stream, redactSecretText(text, secretPassword))
                : onOutput
            const result = await manager.writeExecStdin(session.sessionId, chars, {
              mode,
              abortSignal: executionSignal(abortSignal),
              reviewedCode: mode === 'code' ? shellReview?.input : undefined,
              sensitiveInput: secretPassword !== undefined,
              ...(secretPassword !== undefined ? { redactSecret: secretPassword } : {}),
              yieldMs: input.yieldMs,
              maxChars: input.maxChars,
              onOutput: safeOutput
            })
            return secretPassword !== undefined
              ? redactSecretFromExecResult(result, secretPassword)
              : result
          },
          summarize: summarizeUnifiedExecResult
        })
      }
    }),
    list_exec_sessions: tool({
      description: 'List active background and interactive command sessions started by exec_command or run_background_command in this thread.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_exec_sessions',
          toolCallId,
          abortSignal,
          action: '读取运行中的命令会话列表',
          reason: '检查当前仍在运行的远程与本地命令会话',
          category: 'readonly',
          hostAlias: '命令会话',
          audit: false,
          execute: async () => {
            const remoteSessions = sshManager.listExecSessions(executor.deps.threadId)
            const localSessions = executor.deps.allowLocalExecution === false
              ? []
              : localShellManager.listExecSessions(executor.deps.threadId)
            const sessions = [...remoteSessions, ...localSessions]
              .filter(session => !sessionAccessError(executor, session))
              .map((session) => ({
                sessionId: session.sessionId,
                kind: session.kind,
                ...(session.kind === 'remote' ? { hostId: session.hostId } : {}),
                hostAlias: session.hostAlias,
                command: session.command,
                cwd: session.cwd,
                tty: session.tty,
                ...(session.backgroundTask ? { backgroundTask: true } : {}),
                ...(session.label ? { label: session.label } : {}),
                running: session.running,
                createdAt: session.createdAt,
                lastActivityAt: session.lastActivityAt
              }))
            return { ok: true, sessions }
          },
          summarize: (value) => `共 ${value.sessions.length} 个运行中的命令会话`
        })
      }
    }),
    close_exec_session: tool({
      description: 'Terminate and clean up an authorized command session.',
      inputSchema: z.object({
        sessionId: z.string().min(1),
        reason: z.string().optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const session = requireOwnedExecSession(executor, input.sessionId)
        if (isFailure(session)) return session
        return executor.runGated({
          toolName: 'close_exec_session',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `结束命令会话（${session.hostAlias} · ${session.sessionId}）`,
          reason: input.reason?.trim() || '关闭并清理运行中的命令会话',
          category: 'mutation',
          execSessionId: input.sessionId,
          validateBeforeExecute: () => validateSession(executor, session),
          ...(session.kind === 'remote' ? { hostId: session.hostId, hostLocation: session.hostLocation } : {}),
          hostAlias: session.hostAlias,
          execute: async () => {
            const closed =
              session.kind === 'remote'
                ? sshManager.closeExecSession(session.sessionId)
                : localShellManager.closeExecSession(session.sessionId)
            return { ok: closed, sessionId: session.sessionId }
          },
          summarize: (value) => (value.ok ? '命令会话已关闭' : '关闭命令会话失败')
        })
      }
    })
  }
}
