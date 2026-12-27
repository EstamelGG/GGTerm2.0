import { randomUUID } from 'node:crypto'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { HostFolder } from '@shared/types'
import { createFolderRecord } from '@shared/records'
import { assetMutation } from './asset-scope'
import { isFailure } from './tool-helpers'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

export function createFolderTools(executor: AgentToolExecutor): ToolSet {
  const { db } = executor.deps
  const folderById = (id: string) => db.listFolders().find(folder => folder.id === id)
  function existingFolder(id: string): HostFolder | ToolFailure {
    return folderById(id) ?? { ok: false, error: `目录不存在：${id}` }
  }

  return {
    list_folders: tool({
      description: 'List all host folders.',
      inputSchema: z.object({}),
      execute: async (_input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_folders',
          toolCallId,
          abortSignal,
          action: '读取主机目录列表',
          reason: '检查目录结构',
          category: 'readonly',
          hostAlias: '主机资产',
          audit: false,
          execute: async () => ({
            ok: true,
            folders: db.listFolders()
          }),
          summarize: (value) => `共 ${value.folders.length} 个目录`
        })
      }
    }),
    create_folder: tool({
      description: 'Create a host folder, optionally nested under another folder.',
      inputSchema: z.object({
        name: z.string().min(1),
        parentId: z.string().nullable().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        return executor.runGated({
          toolName: 'create_folder',
          ...assetMutation(input, context, '主机资产'),
          action: `创建目录「${input.name.trim()}」`,
          execute: async () => {
            const parentId = input.parentId ?? null
            if (parentId && !folderById(parentId)) {
              return { ok: false, error: `父目录不存在：${parentId}` }
            }
            const folder = db.insertFolder(
              createFolderRecord(`folder-${randomUUID().slice(0, 8)}`, { name: input.name, parentId })
            )
            executor.notifyDataChanged('folders')
            return { ok: true, folder }
          },
          summarize: (value) =>
            value.ok && 'folder' in value ? `已创建目录 ${value.folder.name}` : '创建目录失败'
        })
      }
    }),
    update_folder: tool({
      description: 'Rename a host folder or change its parent folder.',
      inputSchema: z.object({
        folderId: z.string().min(1),
        name: z.string().min(1).optional(),
        parentId: z.string().nullable().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = existingFolder(input.folderId)
        if (isFailure(existing)) return existing
        return executor.runGated({
          toolName: 'update_folder',
          ...assetMutation(input, context, '主机资产'),
          action: `编辑目录「${existing.name}」`,
          execute: async () => {
            if (input.parentId === input.folderId) {
              return { ok: false, error: '目录不能作为自己的父目录' }
            }
            if (input.parentId && !folderById(input.parentId)) {
              return { ok: false, error: `父目录不存在：${input.parentId}` }
            }
            const updated = db.updateFolder(existing.id, {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.parentId !== undefined ? { parentId: input.parentId } : {})
            })
            if (!updated) return { ok: false, error: `更新目录失败：${existing.id}` }
            executor.notifyDataChanged('folders')
            return { ok: true, folder: updated }
          },
          summarize: (value) => (value.ok ? '目录已更新' : '更新目录失败')
        })
      }
    }),
    delete_folder: tool({
      description: 'Delete a host folder. Hosts inside are moved to the root; child folders are deleted.',
      inputSchema: z.object({
        folderId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = existingFolder(input.folderId)
        if (isFailure(existing)) return existing
        return executor.runGated({
          toolName: 'delete_folder',
          ...assetMutation(input, context, '主机资产'),
          action: `删除目录「${existing.name}」`,
          execute: async () => {
            const deleted = db.deleteFolder(existing.id)
            if (deleted) executor.notifyDataChanged('folders')
            return deleted
              ? { ok: true, folderId: existing.id }
              : { ok: false, error: `删除目录失败：${existing.id}` }
          },
          summarize: (value) => (value.ok ? '目录已删除' : '删除目录失败')
        })
      }
    })
  }
}
