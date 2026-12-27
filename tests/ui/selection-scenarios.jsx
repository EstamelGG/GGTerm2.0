import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createFolderRecord, createHostRecord, createProjectRecord } from '@shared/records'
import { LeftSidebar } from '@renderer/components/LeftSidebar'
import { SecondaryViews } from '@renderer/components/SecondaryViews'
import '@renderer/styles/app.css'

const root = createRoot(document.getElementById('root'))
const ids = ['a', 'b', 'c', 'd']
const threads = ids.map(id => ({
  id, title: id, projectId: null, createdAt: 1, localDirs: [], localFiles: [], hostIds: []
}))
const hosts = [...ids, 'nested'].map(id => createHostRecord(id, {
  alias: id, username: 'admin', hostname: id === 'b' ? 'other' : 'filtered',
  port: 22, authMethod: 'password', folderId: id === 'nested' ? 'folder-prod' : null
}))
const query = selector => document.querySelector(selector)
const click = (selector, modifiers = {}) => flushSync(() => {
  const node = query(selector)
  if (!node) throw Error('No target for ' + selector)
  for (const type of ['mousedown', 'click']) {
    node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...modifiers }))
  }
})
const expect = (actual, expected) => {
  if (actual !== expected) throw Error('expected ' + expected + ', got ' + actual)
}
const recent = id => '[data-flip-id="recent-thread:' + id + '"] > button'
const host = id => '[data-host-selectable][data-host-id="' + id + '"]'
const selectedThreads = () => Array.from(
  document.querySelectorAll('[data-sidebar-selectable][data-selected=true]'),
  node => node.dataset.selectKey
).join()
const selectedHosts = () => Array.from(
  document.querySelectorAll('[data-host-selectable][aria-selected=true]'),
  node => node.dataset.hostId
).join()
const activated = []
const escape = element => flushSync(() =>
  element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
)
const shift = { shiftKey: true }
const ctrl = { ctrlKey: true }
const meta = { metaKey: true }

try {
  flushSync(() => root.render(
    <LeftSidebar
      activeNav="chat" activeThreadId="a" activeProjectId={null}
      threads={threads} projects={[createProjectRecord('p', { name: 'P', localDirs: [], hostIds: [] })]}
      messagesByThread={{}} hosts={hosts} runningThreadIds={new Set()} activityView={false}
      pendingApprovalThreadIds={new Set()} pendingApprovalProjectIds={new Set()} theme="light"
      onSelectThread={id => activated.push(id)}
    />
  ))
  click(recent('c'), meta)
  expect(selectedThreads(), 'thread:a,thread:c')
  click(recent('b'), shift)
  expect(selectedThreads(), 'thread:b,thread:c')
  click(recent('d'), { ...shift, ...ctrl })
  expect(selectedThreads(), 'thread:b,thread:c,thread:d')
  click(recent('b'))
  expect(selectedThreads(), '')
  expect(activated.join(), 'b')
  click('[data-select-key="project:p"] > button', shift)
  expect(selectedThreads(), 'project:p,thread:a,thread:b')
  escape(document.body)
  expect(selectedThreads(), '')

  flushSync(() => root.render(
    <SecondaryViews
      activeNav="hosts" hosts={hosts} selectedHostId="a" projects={[]} threads={threads}
      folders={[createFolderRecord('folder-prod', { name: 'Prod', parentId: null })]}
      scheduledTasks={[]} subAgents={[]} auditLogs={[]} models={[]} loadState="ready"
      onSelectHost={id => activated.push(id)}
    />
  ))
  click(host('b'), ctrl)
  expect(selectedHosts(), 'a,b')
  click(host('d'), shift)
  expect(selectedHosts(), 'b,c,d')
  click(host('c'), meta)
  expect(selectedHosts(), 'b,d')
  escape(query('#assets-host-search'))
  expect(selectedHosts(), 'b,d')
  escape(document.body)
  expect(selectedHosts(), 'a')
  click(host('nested'))
  click('main button[aria-expanded=true]')
  click(host('d'), shift)
  expect(selectedHosts(), 'd')
  click(host('b'))
  flushSync(() => {
    const input = query('#assets-host-search')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'filtered')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(query(host('b')), null)
  click(host('c'), shift)
  expect(selectedHosts(), 'c')
  click(host('a'), shift)
  expect(selectedHosts(), 'a,c')
  expect(activated.join(), 'b,nested,b')
  document.documentElement.dataset.uiTest = 'passed'
} catch (error) {
  document.documentElement.dataset.uiTest = String(error)
}
