import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useThreadEvents } from '@renderer/hooks/useThreadEvents'

const root = createRoot(document.getElementById('root'))
const listeners = new Map()
const persisted = []
let registrations = 0
let state
const check = (ok, why) => { if (!ok) throw new Error(why) }
const bridge = {
  async updateThread(id, patch) { persisted.push([id, patch.isUnread]) }
}
for (const name of ['TurnUpdate', 'StreamDelta', 'StreamPartUpdate', 'StreamDone',
  'SubAgentUpdate', 'AuditLogUpdate', 'ThreadTitleUpdated']) {
  bridge['on' + name] = handler => {
    check(!listeners.has(name), 'duplicate ' + name)
    registrations++
    listeners.set(name, handler)
    return () => listeners.delete(name)
  }
}
function Scenario({ viewed }) {
  state = useThreadEvents(bridge, viewed)
  return null
}
const render = viewed => flushSync(() => root.render(<StrictMode><Scenario viewed={viewed}/></StrictMode>))
const emit = (name, event) => flushSync(() => listeners.get(name)(event))
const focus = () => flushSync(() => window.dispatchEvent(new Event('focus')))

try {
  render('a')
  const initial = registrations
  const other = [{ id: 'history', parts: [], threadId: 'b' }]
  flushSync(() => {
    state.setThreads([{ id: 'a' }, { id: 'b' }])
    state.setMessagesByThread({ b: other })
  })
  const ids = { threadId: 'a', messageId: 'response' }
  const start = {
    threadId: 'a', pending: [{ id: 'q' }],
    started: [{ id: 'u', role: 'user', parts: [] }, { id: ids.messageId, role: 'assistant', isStreaming: true, parts: [] }]
  }
  emit('TurnUpdate', start)
  emit('TurnUpdate', start)
  check(state.messagesByThread.a.length === 2 && state.pendingByThread.a[0].id === 'q', 'duplicate turn')
  const delta = { ...ids, kind: 'text-delta', partId: 'text', delta: 'answer' }
  emit('StreamDelta', delta)
  render(null)
  emit('StreamDone', { ...ids, completedAt: 45, status: 'failed' })
  const done = state.messagesByThread.a
  check(done[1].status === 'failed' && !done[1].isStreaming, 'settled status')
  check(done[1].parts[0].text === 'answer' && state.messagesByThread.b === other, 'stream identity')
  emit('StreamDelta', delta)
  check(state.messagesByThread.a === done, 'late text changed a settled reply')
  emit('StreamPartUpdate', { ...ids, part: { id: 'child', type: 'subagent-summary' } })
  check(state.messagesByThread.a[1].parts.length === 2 && !state.messagesByThread.a[1].isStreaming, 'late child update')
  focus()
  check(state.threads[0].isUnread, 'focus behind settings marked an unseen thread read')
  render('a')
  focus()
  check(!state.threads[0].isUnread && JSON.stringify(persisted) === '[["a",true],["a",false]]', 'unread propagation')
  emit('ThreadTitleUpdated', { id: 'a', title: 'new' })
  check(state.threads[0].title === 'new', 'title synchronization')
  for (const name of ['AuditLogUpdate', 'SubAgentUpdate']) {
    emit(name, { id: '1', version: 1 })
    emit(name, { id: '1', version: 2 })
  }
  check(state.subAgents.length === 1 && state.subAgents[0].version === 2, 'child upsert')
  check(state.auditLogs.length === 1 && state.auditLogs[0].version === 2, 'audit upsert')
  check(registrations === initial, 'navigation resubscribed to the bridge')
  root.unmount()
  check(!listeners.size, 'unmount failed to release listeners')
  document.documentElement.dataset.uiTest = 'passed'
} catch (error) {
  document.documentElement.dataset.uiTest = String(error)
}
