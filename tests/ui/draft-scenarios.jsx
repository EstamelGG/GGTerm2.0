import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useDraftSessions, useSessionPreferences } from '@renderer/hooks/useDraftSessions'
import { DraftSessionDialog } from '@renderer/components/DraftSessionDialog'
import { setLanguage } from '@shared/i18n'
import '@renderer/styles/app.css'

const root = createRoot(document.getElementById('root'))
const check = (ok, why) => { if (!ok) throw new Error(why) }
const tick = () => new Promise(resolve => setTimeout(resolve, 30))
const requests = [], opened = [], moved = [], records = [], patches = []
const bridge = {
  createThread(input) {
    return new Promise((resolve, reject) => requests.push({
      input, finish: id => resolve({ ...input, id }), reject
    }))
  },
  async updateThread(id, patch) { patches.push({ id, ...patch }); return { id, ...patch } }
}
let actions, prefs
function Scenario({ sessionKey, threadId, inChat }) {
  prefs = useSessionPreferences()
  actions = useDraftSessions({
    sessionKey, bridge, threadId, inChat,
    hosts: [{ id: 'a', alias: 'edge' }],
    draft: { projectId: sessionKey.slice(6), localDirs: ['/project'], localFiles: [], hostIds: ['a'],
      hostAccountScope: { a: ['first'] }, modelId: 'example', initialModelChange: { after: 0 } },
    onRecord: thread => records.push(thread.id),
    onMigrate: (key, thread) => {
      moved.push([key, thread.id])
      flushSync(() => prefs.releaseDraft(key, thread.id))
    },
    onOpen: thread => opened.push(thread.id)
  })
  return null
}
const render = (key, id = null, inChat = true) => flushSync(() => root.render(
  <StrictMode><Scenario sessionKey={key} threadId={id} inChat={inChat} /></StrictMode>
))
const message = { title: 'question', hostIds: ['a', 'b'], localFiles: ['/project/log'] }

try {
  setLanguage('en-US')
  render('draft:p')
  flushSync(() => {
    prefs.setPolicies({ 'draft:p': 'full-auto', 'draft:q': 'confirm-all' })
    prefs.setModels({ 'draft:p': { modelId: 'example' } })
  })
  const activity = actions.ensureDraftThreadForActivity()
  const answer = actions.createFromMessage(message)
  const again = actions.ensureDraftThreadForActivity()
  check(requests.length === 1 && requests[0].input.title.includes('edge'), 'duplicate activity thread')
  check(requests[0].input.initialModelChange.after === 0 && requests[0].input.hostAccountScope.a[0] === 'first', 'scope lost')
  requests[0].finish('saved')
  check((await Promise.all([activity, answer, again])).join() === 'saved,saved,saved', 'wrong shared ID')
  check(patches.length === 1 && patches[0].hostIds[1] === 'b' && patches[0].localFiles.length === 1, 'late mentions')
  check(moved.length === 1 && opened.join() === 'saved' && records.join() === 'saved', 'multiple migrations')
  check(!prefs.models['draft:p'] && !prefs.policies['draft:p'] && prefs.policies.saved === 'full-auto', 'policy migration')
  render('saved', 'saved')
  check(await actions.ensureDraftThreadForActivity() === 'saved', 'active thread reused')
  render('draft:p', null, false)
  check(await actions.ensureDraftThreadForActivity() === null, 'created outside chat')

  render('draft:q')
  const first = actions.createFromMessage(message)
  const follow = actions.ensureDraftThreadForActivity()
  render('draft:r')
  const second = actions.ensureDraftThreadForActivity()
  requests[1].finish('q')
  check(await first === 'q' && await follow === 'q', 'project mismatch')
  check(opened.join() === 'saved' && prefs.policies.q === 'confirm-all', 'old navigation or lost policy')
  requests[2].finish('r')
  await second
  check(opened.join() === 'saved,r', 'new navigation lost')

  render('draft:temp')
  const kept = actions.keepDraft()
  requests.at(-1).finish('kept')
  check(await kept && moved.at(-1)[1] === 'kept' && !opened.includes('kept'), 'keep should stay in draft view')
  flushSync(() => prefs.setPolicies({ 'draft:temp': 'full-auto' }))
  const stale = actions.keepDraft()
  const old = requests.at(-1)
  actions.forgetDraft('draft:temp')
  flushSync(() => prefs.releaseDraft('draft:temp'))
  const fresh = actions.ensureDraftThreadForActivity()
  old.finish('old')
  check(!await stale && moved.at(-1)[1] !== 'old', 'discarded draft stole newer state')
  requests.at(-1).finish('new')
  check(await fresh === 'new' && !prefs.policies.new && !prefs.policies['draft:temp'], 'discard reused policy')

  render('draft:retry')
  const failed = actions.ensureDraftThreadForActivity()
  requests.at(-1).reject(new Error('offline'))
  check(await failed.catch(e => e.message) === 'offline', 'error swallowed')
  const retry = actions.ensureDraftThreadForActivity()
  requests.at(-1).finish('retry')
  check(await retry === 'retry', 'failed request blocked retry')

  for (const deleted of [false, true]) {
    const id = deleted ? 'deleted' : 'saved-without-patch'
    render('draft:' + id)
    bridge.updateThread = async () => {
      if (deleted) return null
      throw new Error('patch failed')
    }
    const pending = [actions.ensureDraftThreadForActivity(), actions.createFromMessage(message)]
    requests.at(-1).finish(id)
    const settled = await Promise.allSettled(pending)
    check(settled.every(item => item.status === 'rejected'), 'sent after patch failed')
    check(records.includes(id) === !deleted && opened.includes(id) === !deleted, 'lost or resurrected thread')
    if (!deleted) check(await actions.createFromMessage(message) === id, 'retry created another thread')
  }

  let rejectSave
  let saves = 0
  const keep = () => new Promise((resolve, reject) => {
    saves++
    rejectSave = reject
    if (saves > 1) resolve()
  })
  flushSync(() => root.render(<DraftSessionDialog open onCancel={() => {}} onDiscard={() => {}} onKeep={keep} />))
  const save = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Keep'))
  flushSync(() => save.click())
  check([...document.querySelectorAll('button')].every(button => button.disabled), 'can discard during save')
  rejectSave(new Error('offline'))
  await tick()
  check(document.querySelector('[role=alert]') && !save.disabled, 'no error or retry')
  flushSync(() => save.click())
  await tick()
  check(saves === 2 && !document.querySelector('[role=alert]'), 'retry feedback')
  root.unmount()
  document.documentElement.dataset.uiTest = 'passed'
} catch (error) {
  document.documentElement.dataset.uiTest = String(error)
}
