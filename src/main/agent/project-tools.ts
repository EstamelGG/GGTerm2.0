import { randomUUID } from 'node:crypto'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { createProjectRecord } from '@shared/records'
import type { ProjectRecord } from '@shared/types'
import {
  accountScopeSchema,
  assetMutation,
  resourceFields,
  resolveValidatedScopeResources
} from './asset-scope'
import { isFailure } from './tool-helpers'
import type { AgentToolExecutor, ToolFailure } from './tool-runtime'

export function summarizeProject(project: ProjectRecord, threadCount: number) {
  // Project-specific instructions and command templates are outside the listing contract.
  const { prompt: _prompt, customCommands: _commands, ...metadata } = project
  return { ...metadata, threadCount }
}

export function createProjectTools(executor: AgentToolExecutor): ToolSet {
  const { db } = executor.deps
  function existingProject(id: string): ProjectRecord | ToolFailure {
    return db.getProject(id) ?? { ok: false, error: `项目不存在：${id}` }
  }

  function threadCount(projectId: string): number {
    return db.listThreads().filter(thread => thread.projectId === projectId).length
  }

  return {
    list_projects: tool({
      description:
        'List workspace projects with their local directories, selected hosts, host account scope, pin/archive state, and thread counts.',
      inputSchema: z.object({
        includeArchived: z.boolean().optional()
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'list_projects',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: '读取项目列表',
          reason: '检查工作区项目及其上下文配置',
          category: 'readonly',
          hostAlias: '工作区',
          audit: false,
          execute: async () => {
            const counts = new Map<string, number>()
            for (const { projectId } of db.listThreads()) {
              if (projectId) counts.set(projectId, (counts.get(projectId) ?? 0) + 1)
            }
            const projects = db
              .listProjects()
              .filter((project) => input.includeArchived || !project.isArchived)
              .map((project) => summarizeProject(project, counts.get(project.id) ?? 0))
            return { ok: true, projects }
          },
          summarize: (value) => `共 ${value.projects.length} 个项目`
        })
      }
    }),
    create_project: tool({
      description:
        'Create a workspace project with optional local directories/files, authorized hosts, and a per-host account scope. Only resources already authorized in this session may be attached.',
      inputSchema: z.object({
        name: z.string().min(1),
        ...resourceFields,
        hostAccountScope: accountScopeSchema.optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const name = input.name.trim()
        if (!name) {
          return { ok: false, error: '项目名称不能为空' } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'create_project',
          ...assetMutation(input, context, '工作区'),
          action: `创建项目「${name}」`,
          execute: async () => {
            const resources = resolveValidatedScopeResources(executor, input)
            if (isFailure(resources)) return resources
            const project = createProjectRecord(`proj-${randomUUID().slice(0, 8)}`, {
              name, ...resources
            })
            project.isArchived = false
            const created = db.insertProject(project)
            executor.notifyDataChanged('projects')
            return {
              ok: true,
              project: summarizeProject(created, threadCount(created.id))
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `已创建项目 ${value.project.name}`
              : '创建项目失败'
        })
      }
    }),
    update_project: tool({
      description:
        'Update a workspace project. Only provided fields change; set hostAccountScope to null or {} to clear the account restriction.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        name: z.string().min(1).optional(),
        ...resourceFields,
        hostAccountScope: accountScopeSchema.nullable().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = existingProject(input.projectId)
        if (isFailure(existing)) return existing
        const nextName = input.name?.trim() || existing.name
        return executor.runGated({
          toolName: 'update_project',
          ...assetMutation(input, context, '工作区'),
          action: `编辑项目「${nextName}」`,
          execute: async () => {
            // Preserve concurrent edits to fields omitted from this request.
            const latest = existingProject(input.projectId)
            if (isFailure(latest)) return latest
            const name = input.name !== undefined ? input.name.trim() : latest.name
            if (!name) return { ok: false, error: '项目名称不能为空' }
            const resources = resolveValidatedScopeResources(executor, input, latest)
            if (isFailure(resources)) return resources

            const updated = db.updateProject(existing.id, {
              name,
              ...resources,
              hostAccountScope: resources.hostAccountScope ?? {}
            })
            if (!updated) return { ok: false, error: `更新项目失败：${existing.id}` }
            executor.notifyDataChanged('projects')
            return {
              ok: true,
              project: summarizeProject(updated, threadCount(updated.id))
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `已更新项目 ${value.project.name}`
              : '更新项目失败'
        })
      }
    }),
    delete_project: tool({
      description:
        'Delete an empty workspace project. Projects that still contain threads cannot be deleted; move or delete those threads first.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = existingProject(input.projectId)
        if (isFailure(existing)) return existing
        const count = threadCount(existing.id)
        if (count > 0) {
          return {
            ok: false,
            error: `项目「${existing.name}」仍有 ${count} 个会话，无法删除；请先移动或删除这些会话`
          } satisfies ToolFailure
        }
        return executor.runGated({
          toolName: 'delete_project',
          ...assetMutation(input, context, '工作区'),
          action: `删除项目「${existing.name}」`,
          execute: async () => {
            const result = db.deleteProject(existing.id)
            if (result.deleted) {
              executor.notifyDataChanged('all')
              return { ok: true, projectId: existing.id, name: existing.name }
            }
            return {
              ok: false,
              error:
                result.reason === 'not-empty'
                  ? `项目「${existing.name}」仍有会话，无法删除`
                  : `删除项目失败：${existing.id}`
            }
          },
          summarize: (value) =>
            value.ok && 'name' in value ? `已删除项目 ${value.name}` : '删除项目失败'
        })
      }
    }),
    set_project_archived: tool({
      description:
        'Archive a workspace project and its threads. Unarchiving restores the project and threads archived with the project. Manually archived threads stay archived.',
      inputSchema: z.object({
        projectId: z.string().min(1),
        archived: z.boolean(),
        reason: z.string().min(1)
      }),
      execute: async (input, context) => {
        const existing = existingProject(input.projectId)
        if (isFailure(existing)) return existing
        return executor.runGated({
          toolName: 'set_project_archived',
          ...assetMutation(input, context, '工作区'),
          action: `${input.archived ? '归档' : '取消归档'}项目「${existing.name}」`,
          execute: async () => {
            const result = db.setProjectArchived(existing.id, input.archived)
            if (!result.project) return { ok: false, error: `更新项目归档状态失败：${existing.id}` }
            executor.notifyDataChanged('all')
            return {
              ok: true,
              project: summarizeProject(result.project, threadCount(result.project.id)),
              archivedThreadIds: result.archivedThreadIds
            }
          },
          summarize: (value) =>
            value.ok && 'project' in value
              ? `${value.project.isArchived ? '已归档' : '已取消归档'} ${value.project.name}`
              : '更新项目归档状态失败'
        })
      }
    })
  }
}
