import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { assetMutation } from './asset-scope'
import { summarizeHost } from './host-tools'
import { summarizeProject } from './project-tools'
import type { AgentToolExecutor } from './tool-runtime'

export function createAssetPinTool(executor: AgentToolExecutor): ToolSet[string] {
  const { db } = executor.deps
  return tool({
    description: 'Pin or unpin a host or project. Set pinned to the desired state, including on retry.',
    inputSchema: z.object({
      kind: z.enum(['host', 'project']),
      id: z.string().min(1),
      pinned: z.boolean(),
      reason: z.string().min(1)
    }),
    execute: async (input, context) => {
      const { kind, id, pinned } = input
      const host = kind === 'host'
      const selected = host ? executor.getHostAny(id) : null
      const label = host ? selected?.alias : db.getProject(id)?.name
      if (label === undefined) {
        return { ok: false, error: host ? `未找到主机 ${id}` : `项目不存在：${id}` }
      }
      const action = `${pinned ? '置顶' : '取消置顶'}${host ? '主机' : '项目'}「${label}」`
      return executor.runGated({
        toolName: 'set_asset_pinned',
        ...assetMutation(input, context, host ? label : '工作区'),
        ...(selected ? executor.hostTrace(selected) : {}),
        action,
        summary: `${action} (${id})`,
        execute: async () => {
          db.setAssetPinned(kind, id, pinned)
          if (host) {
            const hosts = executor.listAllHosts()
            const updated = hosts.find(item => item.id === id)
            if (!updated) return { ok: false, error: `未找到主机 ${id}` }
            executor.notifyDataChanged('hosts')
            return { ok: true, host: summarizeHost(updated, hosts, executor.isHostAuthorized(id)) }
          }
          const updated = db.getProject(id)
          if (!updated) return { ok: false, error: `项目不存在：${id}` }
          executor.notifyDataChanged('projects')
          const count = db.listThreads().filter(thread => thread.projectId === id).length
          return { ok: true, project: summarizeProject(updated, count) }
        },
        summarize: result => result.ok ? `已${action}` : `${action}失败`
      })
    }
  })
}
