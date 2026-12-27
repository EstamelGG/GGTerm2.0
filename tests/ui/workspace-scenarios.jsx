import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useSessionTempDir, useWorkspaceData } from '@renderer/hooks/useWorkspaceData'
import { createEmptyBootstrapPayload, DEFAULT_APP_SETTINGS } from '@shared/bootstrap'

const root = createRoot(document.getElementById('root'))
const check = (ok, why) => { if (!ok) throw Error(why) }
const pause = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))
const listeners = new Map()
const changes = []
const starts = []
const directories = new Map()
const renderedDirs = []
const bridge = {
  getSessionTempDir(id) {
    const request = Promise.withResolvers()
    directories.set(id, request)
    return request.promise
  },
  bootstrap() {
    const request = Promise.withResolvers()
    starts.push(request)
    return request.promise
  },
  getWorkspaceChanges(scopes) {
    const request = Promise.withResolvers()
    changes.push({ scopes, ...request })
    return request.promise
  }
}
for (const name of ['DataChanged', 'TurnUpdate', 'StreamDelta', 'StreamPartUpdate', 'StreamDone',
  'SubAgentUpdate', 'AuditLogUpdate', 'ThreadTitleUpdated']) {
  bridge['on' + name] = handler => {
    check(!listeners.has(name), 'duplicate ' + name)
    listeners.set(name, handler)
    return () => listeners.delete(name)
  }
}
let state
let metricResets = 0
function Scenario({ viewed }) {
  renderedDirs.push([viewed, useSessionTempDir(bridge, viewed)])
  state = useWorkspaceData(bridge, viewed, () => metricResets++)
  return null
}
const render = viewed => flushSync(() => root.render(<StrictMode><Scenario viewed={viewed} /></StrictMode>))
const changed = scope => listeners.get('DataChanged')(scope)
const snapshot = () => ({
  ...createEmptyBootstrapPayload({ ...DEFAULT_APP_SETTINGS }),
  hosts: [{ id: 'first' }, { id: 'second' }],
  threads: [{ id: 'chat', title: 'initial' }],
  messagesByThread: { chat: [{ id: 'live', isStreaming: true, parts: [] }] }
})

try {
  render('chat')
  await pause()
  check(starts.length === 1, 'duplicate bootstrap in strict mode')
  changed('hosts')
  await pause(150)
  check(!changes.length, 'overlapping startup')
  directories.get('chat').resolve('/chat')
  starts[0].resolve(snapshot())
  await pause()
  check(renderedDirs.at(-1)[1] === '/chat', 'missing session directory')
  render('slow')
  render('other')
  directories.get('other').resolve('/other')
  await pause()
  directories.get('slow').resolve('/slow')
  await pause()
  check(renderedDirs.at(-1)[1] === '/other', 'late session directory reply won')
  check(renderedDirs.every(([id, dir]) => !dir || dir === '/' + id), 'exposed a previous session directory')
  const history = state.messagesByThread
  flushSync(() => state.setSelectedHostIds(['first', 'second']))
  changed('mcp')
  changed('mcp')
  render(null)
  await pause(150)
  check(changes.length === 1 && changes[0].scopes.join() === 'hosts,mcp', 'lost or duplicated scope on navigation')
  changed('scheduledTasks')
  await pause(150)
  check(changes.length === 1, 'overlapping incremental reads')
  changes[0].resolve({ hosts: [{ id: 'second' }], mcpClients: [{ id: 'docs' }] })
  await pause(150)
  check(state.settings.mcpClients[0].id === 'docs', 'missing MCP update')
  check(state.selectedHostIds.join() === 'second' && state.selectedAssetHostId === 'second', 'stale selection')
  check(changes[1].scopes.join() === 'scheduledTasks', 'lost task update')
  changes[1].resolve({ scheduledTasks: [{ id: 'task' }] })
  await pause()
  check(state.messagesByThread === history && state.settings.mcpClients[0].id === 'docs', 'unrelated content replaced')
  check(state.settings.scheduledTasks[0].id === 'task' && state.settings.theme === DEFAULT_APP_SETTINGS.theme, 'settings lost')
  changed('projects')
  changed('threads')
  changed('all')
  await pause(150)
  check(starts.length === 2 && changes.length === 2, 'full refresh did not subsume changes')
  starts[1].resolve({ ...snapshot(), messagesByThread: { chat: [], other: [] } })
  await pause()
  check(state.messagesByThread.chat === history.chat && state.messagesByThread.other, 'stream lost during refresh')
  check(metricResets === 1, 'metadata refresh reset metrics')
  changed('folders')
  await pause(150)
  changes[2].reject(new Error('temporary failure'))
  await pause()
  check(state.loadState === 'ready' && state.hosts.length === 2, 'refresh failure cleared workspace')
  const updated = { kind: 'threadMetadata', threadId: 'chat' }
  const created = { kind: 'threadHistory', threadId: 'branch', includeProjects: true }
  changed(updated)
  changed(created)
  changed({ ...created, kind: 'threadMetadata' })
  changed({ ...created, includeProjects: false })
  changed({ ...updated })
  await pause(150)
  check(JSON.stringify(changes[3].scopes) === JSON.stringify([updated, created]), 'lost or repeated thread in batch')
  changes[3].resolve({
    threadPatch: { threads: [{ id: 'chat', title: 'new' }, { id: 'branch', title: 'copy' }],
      resourceAuthorizations: [{ threadId: 'chat', resourceId: 'granted' }, { threadId: 'branch', resourceId: 'kept' }] },
    changedHistories: { branch: [{ id: 'copied' }], chat: [] }
  })
  await pause()
  const branch = state.threads.find(thread => thread.id === 'branch')
  const merged = state.messagesByThread
  check(merged.chat === history.chat && merged.other && merged.branch[0].id === 'copied', 'history overwritten')
  changed(updated)
  await pause(150)
  changes[4].resolve({ threadPatch: { threads: [{ id: 'chat', title: 'latest' }], resourceAuthorizations: [] } })
  await pause()
  check(state.threads.includes(branch) && state.threads.some(t => t.title === 'latest'), 'unrelated thread replaced')
  check(state.messagesByThread === merged, 'metadata replaced history')
  check(state.resourceAuthorizations.length === 1 && state.resourceAuthorizations[0].resourceId === 'kept', 'grants leaked')
  changed('hosts')
  flushSync(() => root.unmount())
  await pause(150)
  check(!listeners.size && changes.length === 5, 'leaked timer or subscription')
  document.documentElement.dataset.uiTest = 'passed'
} catch (error) {
  document.documentElement.dataset.uiTest = String(error)
}
