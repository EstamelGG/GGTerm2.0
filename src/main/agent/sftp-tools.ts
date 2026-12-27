import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { createBuiltinResultOutput } from './builtin-result-output'
import {
  fileReadCharLimit,
  fileReadFields,
  fileWriteBytes,
  fileWriteEncoding,
  isFailure,
  resolveRemoteTarget,
  resolveScopedLocalPath,
  type RemoteTargetSchema
} from './tool-helpers'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

export function createSftpTools(
  executor: AgentToolExecutor,
  remoteTargetSchema: RemoteTargetSchema,
  toModelOutput: ReturnType<typeof createBuiltinResultOutput>
): ToolSet {
  const { sshManager } = executor.deps
  const allowLocalExecution = executor.deps.allowLocalExecution !== false
  function checkTransferPath(path: string, upload: boolean) {
    const current = resolveScopedLocalPath(executor, path, upload ? { kind: 'file', mustExist: true } : { kind: 'any' })
    if (isFailure(current)) return current
    if (current !== path) return { ok: false, error: '本地路径已发生变化，请重新确认' } satisfies ToolFailure
  }

  const transfers: ToolSet = allowLocalExecution ? {
    sftp_upload: tool({
      description: 'Upload an authorized local file to an authorized remote host over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        localPath: z.string().min(1),
        remotePath: z.string().min(1),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        const localPath = resolveScopedLocalPath(executor, input.localPath, {
          kind: 'file',
          mustExist: true
        })
        if (isFailure(localPath)) return localPath
        return executor.runGated({
          toolName: 'sftp_upload',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: () => target.validateBeforeExecute() ?? checkTransferPath(localPath, true),
          abortSignal,
          action: `上传 ${localPath} → ${host.alias}:${input.remotePath}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.uploadFile(host, localPath, input.remotePath, options),
          summarize: (value) =>
            value.ok ? `已上传到 ${input.remotePath}` : '上传文件失败'
        })
      }
    }),
    sftp_download: tool({
      description: 'Download a remote file from an authorized host to an authorized local path over SFTP. Missing local parent directories are created. Use this for large structured remote files that should be inspected or queried locally with Python, jq, yq, rg, or similar tools.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        remotePath: z.string().min(1),
        localPath: z.string().min(1),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        const localPath = resolveScopedLocalPath(executor, input.localPath, {
          kind: 'any'
        })
        if (isFailure(localPath)) return localPath
        return executor.runGated({
          toolName: 'sftp_download',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: () => target.validateBeforeExecute() ?? checkTransferPath(localPath, false),
          abortSignal,
          action: `下载 ${host.alias}:${input.remotePath} → ${localPath}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.downloadFile(host, input.remotePath, localPath, options),
          summarize: (value) =>
            value.ok ? `已下载到 ${localPath}` : '下载文件失败'
        })
      }
    })
  } : {}

  return {
    sftp_list: tool({
      description:
        'List a remote directory over SFTP on an authorized host. Supports relative paths (resolved by the SFTP server) and absolute POSIX paths.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1).default('.'),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        return executor.runGated({
          toolName: 'sftp_list',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: target.validateBeforeExecute,
          abortSignal,
          action: `列出远程目录 ${host.alias}:${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostId: host.id,
          hostAlias: host.alias,
          audit: false,
          execute: async () =>
            sshManager.listDirectory(host, input.path, options),
          summarize: (value) =>
            value.ok && 'entries' in value
              ? `目录 ${value.path} 共 ${value.total} 项`
              : '列出远端目录失败'
        })
      }
    }),
    sftp_read: tool({
      toModelOutput,
      description:
        'Read a remote file over SFTP. Auto encoding returns UTF-8 text or base64 for binary files. ' +
        (allowLocalExecution
          ? 'For large files, filter at the source or use sftp_download for authorized local analysis.'
          : 'For large files, use exec_command on the authorized remote host to filter at the source.'),
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        ...fileReadFields,
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        return executor.runGated({
          toolName: 'sftp_read',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: target.validateBeforeExecute,
          abortSignal,
          action: `读取远程文件 ${host.alias}:${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostId: host.id,
          hostAlias: host.alias,
          audit: false,
          execute: async () => {
            const result = await sshManager.readFile(
              host,
              input.path,
              input.encoding ?? 'auto',
              {
                ...options,
                maxBytes: input.maxBytes
              }
            )
            if (!result.ok || result.content === undefined) return result
            const maxChars = fileReadCharLimit(input.maxChars)
            const truncated = result.content.length > maxChars
            return {
              ...result,
              content: truncated ? result.content.slice(0, maxChars) : result.content,
              ...(truncated ? { truncated: true } : {})
            }
          },
          summarize: (value) =>
            value.ok && 'path' in value ? `已读取 ${value.path}` : '读取远程文件失败'
        })
      }
    }),
    sftp_write: tool({
      description: 'Write text or base64-decoded content to a remote file over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        content: z.string(),
        encoding: fileWriteEncoding,
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        const bytes = fileWriteBytes(input)
        return executor.runGated({
          toolName: 'sftp_write',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: target.validateBeforeExecute,
          abortSignal,
          action: `写入远程文件 ${host.alias}:${input.path}（${bytes} 字节）`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.writeFile(
              host,
              input.path,
              input.content,
              input.encoding ?? 'utf8',
              options
            ),
          summarize: (value) =>
            value.ok && 'path' in value ? `已写入 ${value.path}` : '写入远程文件失败'
        })
      }
    }),
    ...transfers,
    sftp_mkdir: tool({
      description: 'Create a directory on a remote host over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        recursive: z.boolean().optional(),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        return executor.runGated({
          toolName: 'sftp_mkdir',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: target.validateBeforeExecute,
          abortSignal,
          action: `创建远程目录 ${host.alias}:${input.path}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.mkdir(
              host,
              input.path,
              input.recursive ?? true,
              options
            ),
          summarize: (value) =>
            value.ok ? `已创建目录 ${input.path}` : '创建远程目录失败'
        })
      }
    }),
    sftp_remove: tool({
      description: 'Remove a remote file or directory over SFTP. Set recursive=true to remove a non-empty directory.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        path: z.string().min(1),
        recursive: z.boolean().optional(),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        return executor.runGated({
          toolName: 'sftp_remove',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: target.validateBeforeExecute,
          abortSignal,
          action: `删除远程路径 ${host.alias}:${input.path}${input.recursive ? '（递归）' : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.removePath(
              host,
              input.path,
              input.recursive ?? false,
              options
            ),
          summarize: (value) =>
            value.ok ? `已删除 ${input.path}` : '删除远程路径失败'
        })
      }
    }),
    sftp_rename: tool({
      description: 'Rename or move a remote file or directory over SFTP.',
      inputSchema: z.object({
        hostId: z.string().min(1),
        fromPath: z.string().min(1),
        toPath: z.string().min(1),
        reason: z.string().min(1),
        ...remoteTargetSchema
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const target = resolveRemoteTarget(executor, input.hostId, input)
        if (isFailure(target)) return target
        const { host, options } = target
        return executor.runGated({
          toolName: 'sftp_rename',
          toolCallId,
          callIdentity: input,
          validateBeforeExecute: target.validateBeforeExecute,
          abortSignal,
          action: `重命名远程路径 ${host.alias}:${input.fromPath} → ${input.toPath}`,
          reason: input.reason,
          category: 'mutation',
          hostId: host.id,
          hostAlias: host.alias,
          execute: async () =>
            sshManager.renamePath(host, input.fromPath, input.toPath, options),
          summarize: (value) =>
            value.ok ? `已重命名为 ${value.toPath}` : '重命名远程路径失败'
        })
      }
    })
  }
}
