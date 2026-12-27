import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import type { GGTermBridgeAPI } from '@shared/ipc'
import { applyStreamDelta, applyStreamDone, applyStreamPartUpdate } from '@shared/streaming'
import type { AuditLogEntry, ChatMessage, PendingMessage, SubAgentRun, ThreadRecord } from '@shared/types'

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const index = list.findIndex(existing => existing.id === item.id)
  if (index < 0) return [item, ...list]
  if (list[index] === item) return list
  const next = list.slice()
  next[index] = item
  return next
}

// Navigation changes update the viewed thread without tearing down active stream listeners.
export function useThreadEvents(bridge: GGTermBridgeAPI, viewedThreadId: string | null) {
  const [threads, setThreads] = useState<ThreadRecord[]>([])
  const [pendingByThread, setPendingByThread] = useState<Record<string, PendingMessage[]>>({})
  const [messagesByThread, setMessagesByThread] = useState<Record<string, ChatMessage[]>>({})
  const [subAgents, setSubAgents] = useState<SubAgentRun[]>([])
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([])
  const upsertSubAgent = useCallback((run: SubAgentRun) => {
    setSubAgents(previous => upsertById(previous, run))
  }, [])

  const updateUnread = useEffectEvent((completedThreadId?: string) => {
    const threadId = completedThreadId ?? viewedThreadId
    if (!threadId) return
    const unread = threadId !== viewedThreadId
    if (completedThreadId && !unread) return
    const current = threads.find(thread => thread.id === threadId)
    if (!current || Boolean(current.isUnread) === unread) return
    setThreads(previous => previous.map(thread =>
      thread.id === threadId ? { ...thread, isUnread: unread } : thread
    ))
    void bridge.updateThread(threadId, { isUnread: unread }).catch(() => {})
  })

  useEffect(() => {
    function updateMessages(threadId: string, apply: (messages: ChatMessage[]) => ChatMessage[]) {
      setMessagesByThread(previous => {
        const messages = previous[threadId]
        if (!messages) return previous
        const updated = apply(messages)
        return updated === messages ? previous : { ...previous, [threadId]: updated }
      })
    }

    const unsubscribe = [
      bridge.onTurnUpdate(({ threadId, pending, started }) => {
        setPendingByThread(previous => ({ ...previous, [threadId]: pending }))
        if (!started?.length) return
        setMessagesByThread(previous => {
          const messages = previous[threadId] ?? []
          const added = started.filter(item => !messages.some(message => message.id === item.id))
          return added.length ? { ...previous, [threadId]: [...messages, ...added] } : previous
        })
      }),
      bridge.onStreamDelta(chunk => updateMessages(chunk.threadId, list => applyStreamDelta(list, chunk))),
      bridge.onStreamPartUpdate(event => updateMessages(event.threadId, list => applyStreamPartUpdate(list, event))),
      bridge.onStreamDone(event => {
        updateMessages(event.threadId, list => applyStreamDone(list, event))
        updateUnread(event.threadId)
      }),
      bridge.onAuditLogUpdate(entry => setAuditLogs(previous => upsertById(previous, entry))),
      bridge.onSubAgentUpdate(upsertSubAgent),
      bridge.onThreadTitleUpdated(updated => {
        setThreads(previous => previous.map(thread =>
          thread.id === updated.id ? { ...thread, ...updated } : thread
        ))
      })
    ]
    const onFocus = () => updateUnread()
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      for (const off of unsubscribe) off()
    }
  }, [bridge, upsertSubAgent])

  return {
    threads, setThreads, pendingByThread, setPendingByThread, messagesByThread, setMessagesByThread,
    subAgents, setSubAgents, upsertSubAgent, auditLogs, setAuditLogs
  }
}
