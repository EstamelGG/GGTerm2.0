import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const {
  groupThreadsByActivityDate,
  orderByConversation
} = await loader.load('/src/renderer/src/utils/activity-groups.ts')

const ids = (items) => items.map((item) => item.id)
const message = (createdAt, role = 'user') => ({
  role, createdAt, parts: [{ type: 'text', text: '你好' }]
})

const projects = [
  { id: 'a', createdAt: 1 },
  { id: 'b', createdAt: 2 },
  { id: 'empty', createdAt: 100 }
]
const threads = [
  { id: 'old', projectId: 'a', createdAt: 1 },
  { id: 'middle', projectId: 'b', createdAt: 2 },
  { id: 'new', projectId: 'a', createdAt: 3 },
  { id: 'draft', projectId: 'empty', createdAt: 100 }
]
const history = {
  old: [message(10)],
  middle: [message(20)],
  new: [message(15), message(30, 'assistant')],
  draft: [{ role: 'assistant', createdAt: 101, parts: [], isStreaming: true }]
}

test('metadata changes and pinning do not change conversation order across reloads', () => {
  for (const isPinned of [false, true, false]) {
    const editedProjects = projects.toReversed().map((p) =>
      p.id === 'b' ? { ...p, name: '改名', updatedAt: 200, isPinned } : p
    )
    const editedThreads = threads.toReversed().map((t) => ({
      ...t, isPinned: isPinned && t.id === 'new', isUnread: true,
      activeSubAgentCount: t.id === 'old' ? 1 : 0, updatedAt: 300 - t.createdAt
    }))
    const order = orderByConversation(editedProjects, editedThreads, history)
    assert.deepEqual(ids(order.orderedProjects), ['a', 'b', 'empty'])
    assert.deepEqual(ids(order.orderedThreads), ['new', 'middle', 'old', 'draft'])
  }
})

test('a new message promotes its thread and project, an empty placeholder does not', () => {
  const messages = {
    ...history, middle: [...history.middle, { createdAt: 40, parts: [] }]
  }
  assert.equal(orderByConversation(projects, threads, messages).orderedProjects[0].id, 'a')
  messages.middle.push(message(50))
  const order = orderByConversation(projects, threads, messages)
  assert.deepEqual(ids(order.orderedProjects), ['b', 'a', 'empty'])
  assert.deepEqual(ids(order.orderedThreads), ['middle', 'new', 'old', 'draft'])
})

test('activity days use message time and break ties independently of database order', () => {
  const today = new Date(2026, 11, 19, 12).getTime()
  const yesterday = today - 86_400_000
  const messages = { a: [message(yesterday)], b: [message(yesterday)], c: [message(today)] }
  for (const input of [['b', 'a', 'c', 'd'], ['d', 'c', 'a', 'b']]) {
    const rows = input.map((id) => ({ id, createdAt: 1, updatedAt: today }))
    const { orderedThreads, threadTimes } = orderByConversation([], rows, messages)
    const groups = groupThreadsByActivityDate(orderedThreads, threadTimes, today)
    assert.deepEqual(groups.map((group) => [group.label, ids(group.threads)]), [
      ['今天', ['c']], ['昨天', ['a', 'b']], ['暂无消息', ['d']]
    ])
    assert.deepEqual(ids(rows), input)
  }
})
