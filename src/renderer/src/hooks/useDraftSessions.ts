import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '@shared/i18n'
import type { CreateThreadInput, GGTermBridgeAPI } from '@shared/ipc'
import type { ApprovalPolicy, HostRecord, ThreadRecord } from '@shared/types'

type DraftModel = Pick<ThreadRecord, 'modelId' | 'reasoningEffort' | 'modelChanges'>
type FirstMessage = Pick<CreateThreadInput, 'title' | 'hostIds' | 'localFiles'>

function without<T>(entries: Record<string, T>, key: string) {
  if (!Object.hasOwn(entries, key)) return entries
  const next = { ...entries }
  delete next[key]
  return next
}

export function useSessionPreferences() {
  const [policies, setPolicies] = useState<Record<string, ApprovalPolicy>>({})
  const [models, setModels] = useState<Record<string, DraftModel>>({})
  // A reused draft key must never inherit a discarded draft's approval policy.
  const releaseDraft = useCallback((key: string, threadId?: string) => {
    setModels(prev => without(prev, key))
    setPolicies(prev => {
      const policy = prev[key]
      const next = without(prev, key)
      return policy && threadId ? { ...next, [threadId]: policy } : next
    })
  }, [])
  return { policies, setPolicies, models, setModels, releaseDraft }
}

interface DraftContext {
  bridge: Pick<GGTermBridgeAPI, 'createThread' | 'updateThread'>
  sessionKey: string
  threadId: string | null
  inChat: boolean
  draft: CreateThreadInput
  hosts: HostRecord[]
  onRecord: (thread: ThreadRecord) => void
  onMigrate: (key: string, thread: ThreadRecord) => void
  onOpen: (thread: ThreadRecord) => void
}

function activityTitle({ hosts, draft: { hostIds, localDirs } }: DraftContext) {
  for (const id of hostIds) {
    const host = hosts.find(item => item.id === id)
    if (host) return hostIds.length > 1
      ? translate("{0} 等 {1} 台主机操作", { 0: host.alias, 1: hostIds.length })
      : translate("{0} 操作会话", { 0: host.alias })
  }
  const firstDir = localDirs[0]
  if (!firstDir) return translate("未命名操作会话")
  return translate("{0} 操作会话", { 0: firstDir.split(/[\\/]/).filter(Boolean).pop() || firstDir })
}

interface Creation {
  promise: Promise<{ id: string; current: boolean }>
  message?: FirstMessage
  keep: boolean
}

// Terminal input, browser activity, keeping a draft and its first message can
// all race the same IPC call. Only the owner of that draft may move its tabs.
export function useDraftSessions(context: DraftContext) {
  const latest = useRef(context)
  const pending = useRef(new Map<string, Creation>())
  useLayoutEffect(() => { latest.current = context })
  useLayoutEffect(() => {
    const jobs = pending.current
    return () => jobs.clear()
  }, [])

  const forgetDraft = useCallback((key: string) => {
    pending.current.delete(key)
  }, [])

  const start = useCallback((message?: FirstMessage, keep = false) => {
    const origin = latest.current
    const { sessionKey: key, draft, bridge } = origin
    const jobs = pending.current
    const existing = jobs.get(key)
    if (existing) {
      if (message) existing.message = message
      if (keep) existing.keep = true
      return existing.promise
    }

    const input = {
      ...draft,
      title: keep ? translate("未命名操作会话") : activityTitle(origin),
      ...message
    }
    const job: Creation = {
      keep,
      promise: bridge.createThread(input).then(async created => {
        // A first message can introduce host/file mentions after activity
        // already requested the thread. Persist those on that same thread.
        let patchError: Error | undefined
        if (job.message && jobs.get(key) === job) {
          const updated = await bridge.updateThread(created.id, job.message).catch(error => {
            // Creation committed. Keep the thread and surface the patch error
            // so retrying the message cannot create another conversation.
            patchError = error instanceof Error ? error : new Error(String(error))
            return created
          })
          if (!updated) throw new Error(translate("会话不存在"))
          created = updated
        }
        const view = latest.current
        view.onRecord(created)
        const ownsDraft = jobs.get(key) === job
        const current = ownsDraft && view.inChat && view.sessionKey === key
        if (ownsDraft) {
          view.onMigrate(key, created)
          if (!job.keep && current) {
            latest.current = { ...view, threadId: created.id, sessionKey: created.id }
            view.onOpen(created)
          }
        }
        if (patchError) throw patchError
        return { id: created.id, current }
      }).finally(() => {
        if (jobs.get(key) === job) jobs.delete(key)
      })
    }
    jobs.set(key, job)
    return job.promise
  }, [])

  const ensureDraftThreadForActivity = useCallback(async () => {
    const { inChat, threadId } = latest.current
    if (!inChat) return null
    return threadId ?? (await start()).id
  }, [start])

  const createFromMessage = useCallback(async (message: FirstMessage) => {
    return latest.current.threadId ?? (await start(message)).id
  }, [start])

  const keepDraft = useCallback(async () => (await start(undefined, true)).current, [start])

  return { createFromMessage, ensureDraftThreadForActivity, keepDraft, forgetDraft }
}
