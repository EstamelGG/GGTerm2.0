import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { LocalOpenRequestEvent } from '@shared/ipc'
import {
  createLocalDirectory,
  listLocalDirectory,
  openLocalPathExternal,
  readLocalFileForAgent,
  removeLocalPath,
  renameLocalPath,
  revealLocalPath,
  writeLocalFileContent
} from '../local/local-files'
import type { createBuiltinResultOutput } from './builtin-result-output'
import {
  fileReadFields,
  fileWriteBytes,
  fileWriteEncoding,
  isFailure,
  resolveScopedLocalPath
} from './tool-helpers'
import type { AgentToolExecutor } from './tool-runtime'

export function createLocalFileTools(
  executor: AgentToolExecutor,
  toModelOutput: ReturnType<typeof createBuiltinResultOutput>
): ToolSet {
  if (executor.deps.allowLocalExecution === false) return {}

  return {
    local_list_directory: tool({
      description:
        'List a local directory inside the directories authorized for this conversation. Relative paths resolve against an authorized baseDir or the first authorized local directory.',
      inputSchema: z.object({
        path: z.string().min(1).default('.'),
        baseDir: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'directory'
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_list_directory',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `列出本地目录 ${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          audit: false,
          execute: async () => listLocalDirectory(resolvedPath),
          summarize: (value) =>
            value.ok && 'entries' in value
              ? `目录 ${value.path ?? input.path} 共 ${value.total ?? value.entries?.length ?? 0} 项`
              : '列出本地目录失败'
        })
      }
    }),
    local_read_file: tool({
      toModelOutput,
      description: 'Read an authorized local file. Text files return content; binary files return base64 when encoding is auto. Paths outside authorized directories/files are rejected. For large structured files (JSON, YAML, CSV, logs, configuration, etc.), prefer local exec_command with jq, yq, Python, or rg to inspect the schema or query only needed fields rather than reading the entire file into context.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        ...fileReadFields,
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'file',
          mustExist: true
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_read_file',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `读取本地文件 ${input.path}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          audit: false,
          execute: async () =>
            readLocalFileForAgent(resolvedPath, {
              encoding: input.encoding,
              maxBytes: input.maxBytes,
              maxChars: input.maxChars
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已读取 ${value.path}` : '读取本地文件失败'
        })
      }
    }),
    local_write_file: tool({
      description: 'Write text or base64-decoded content to a local file inside an authorized directory or to an explicitly authorized local file.',
      inputSchema: z.object({
        path: z.string().min(1),
        content: z.string(),
        baseDir: z.string().optional(),
        encoding: fileWriteEncoding,
        createParents: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'file'
        })
        if (isFailure(resolvedPath)) return resolvedPath
        const bytes = fileWriteBytes(input)
        return executor.runGated({
          toolName: 'local_write_file',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `写入本地文件 ${input.path}（${bytes} 字节）`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () =>
            writeLocalFileContent(resolvedPath, input.content, {
              encoding: input.encoding,
              createParents: input.createParents
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已写入 ${value.path}` : '写入本地文件失败'
        })
      }
    }),
    local_mkdir: tool({
      description: 'Create a local directory inside an authorized local directory, recursively by default.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        recursive: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'directory'
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_mkdir',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `创建本地目录 ${input.path}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () =>
            createLocalDirectory(resolvedPath, {
              recursive: input.recursive ?? true
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已创建目录 ${value.path}` : '创建本地目录失败'
        })
      }
    }),
    local_remove: tool({
      description:
        'Delete an authorized local file or directory. Set recursive=true to remove a non-empty directory.',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        recursive: z.boolean().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedPath = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolvedPath)) return resolvedPath
        return executor.runGated({
          toolName: 'local_remove',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `删除本地路径 ${input.path}${input.recursive ? '（递归）' : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () =>
            removeLocalPath(resolvedPath, {
              recursive: input.recursive ?? false
            }),
          summarize: (value) =>
            value.ok && 'path' in value ? `已删除 ${value.path}` : '删除本地路径失败'
        })
      }
    }),
    local_rename: tool({
      description: 'Rename or move an authorized local file or directory. Both source and destination must stay inside the authorized scope.',
      inputSchema: z.object({
        path: z.string().min(1),
        newPath: z.string().min(1),
        baseDir: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolvedFrom = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolvedFrom)) return resolvedFrom
        const resolvedTo = resolveScopedLocalPath(executor, input.newPath, {
          baseDir: input.baseDir,
          kind: 'any'
        })
        if (isFailure(resolvedTo)) return resolvedTo
        return executor.runGated({
          toolName: 'local_rename',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `重命名本地路径 ${input.path} → ${input.newPath}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '本机',
          execute: async () => renameLocalPath(resolvedFrom, resolvedTo),
          summarize: (value) =>
            value.ok && 'toPath' in value ? `已重命名为 ${value.toPath}` : '重命名本地路径失败'
        })
      }
    }),
    local_open_path: tool({
      description:
        'Open an authorized path automatically, in the editor, or with the system application (external). To show its location in the file manager without opening the file, use mode="reveal".',
      inputSchema: z.object({
        path: z.string().min(1),
        baseDir: z.string().optional(),
        mode: z.enum(['auto', 'editor', 'external', 'reveal']).optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const resolved = resolveScopedLocalPath(executor, input.path, {
          baseDir: input.baseDir,
          kind: 'any',
          mustExist: true
        })
        if (isFailure(resolved)) return resolved
        const mode = input.mode ?? 'auto'
        return executor.runGated({
          toolName: 'local_open_path',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: mode === 'reveal' ? `在文件管理器中显示 ${resolved}` : `打开本地路径 ${resolved}（${mode}）`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '本机',
          execute: async () => {
            if (!executor.isLocalPathAuthorized(resolved, 'any')) {
              return { ok: false as const, error: '本地路径授权已失效' }
            }
            if (mode === 'reveal') return { ...(await revealLocalPath(resolved)), mode }
            if (mode === 'external' || !executor.deps.onOpenLocalPathRequest) {
              const opened = await openLocalPathExternal(resolved)
              return { ...opened, mode: 'external' }
            }
            const request: LocalOpenRequestEvent = { path: resolved, mode }
            executor.deps.onOpenLocalPathRequest(request)
            return { ok: true, path: resolved, mode }
          },
          summarize: (value) => {
            if (!value.ok || !('path' in value)) return mode === 'reveal' ? '定位本地路径失败' : '打开本地路径失败'
            return mode === 'reveal' ? `已定位 ${value.path}` : `已请求打开 ${value.path}`
          }
        })
      }
    })
  }
}
