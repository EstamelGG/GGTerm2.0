import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { setLanguage } from '@shared/i18n'
import { createProjectRecord } from '@shared/records'
import { LeftSidebar } from '@renderer/components/LeftSidebar'
import { ThreadContextMenu } from '@renderer/components/ThreadContextMenu'
import { MoveThreadsDialog } from '@renderer/components/MoveThreadsDialog'
import { inViewport, viewportWidth } from './viewport'

const root = createRoot(document.getElementById('root'))
const query = selector => document.querySelector(selector)
const check = (ok, message) => { if (!ok) throw Error(message) }
const preview = new URLSearchParams(location.search).get('preview')
const threads = ['Deployment checklist', 'Audit log', 'Production status', 'Network latency'].map((title, i) => ({
  id: String(i), title, projectId: null, createdAt: 1, localDirs: [], localFiles: [], hostIds: []
}))
const projects = Array.from({ length: 16 }, (_, i) => createProjectRecord('p' + i, {
  name: 'Edge gateway ' + (i + 1), localDirs: [], hostIds: []
}))
const press = key => flushSync(() => document.activeElement.dispatchEvent(
  new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
))
function checkBounds(menu) {
  const { left, top, right, bottom } = menu.getBoundingClientRect()
  check(left >= 7 && top >= 7 && right <= innerWidth - 7 && bottom <= innerHeight - 7,
    'menu outside viewport ' + [left, top, right, bottom])
}

await inViewport(async () => {
  const html = document.documentElement
  html.dataset.reduceMotion = 'true'
  html.dataset.theme = viewportWidth === 410 ? 'dark' : 'light'
  html.dataset.fontSize = 'large'
  setLanguage(viewportWidth === 410 ? 'en-US' : 'zh-CN')
  const sidebar = (
    <div style={{ width: 270, height: '100vh' }}>
      <LeftSidebar
        activeNav="chat" activeThreadId="0" activeProjectId={null} threads={threads}
        projects={projects.slice(0, 4)} messagesByThread={{}} hosts={[]} theme={html.dataset.theme}
        runningThreadIds={new Set()} activityView={false}
        pendingApprovalThreadIds={new Set(['1'])} pendingApprovalProjectIds={new Set(['p0'])}
      />
    </div>
  )
  let closed = 0
  const renderMenu = (x, y) => flushSync(() => root.render(<>
    {sidebar}
    <ThreadContextMenu state={{ x, y, thread: threads[0] }} projects={projects}
      onClose={() => { closed++ }} />
  </>))
  renderMenu(viewportWidth === 410 || preview ? 155 : innerWidth, preview ? 235 : innerHeight)
  const menu = query('body > [role=menu]')
  checkBounds(menu)
  const buttons = menu.querySelectorAll('button')
  check(document.activeElement === buttons[0], 'initial focus')
  press('ArrowUp')
  check(document.activeElement === buttons[buttons.length - 1], 'keyboard wrap')
  press('Home')
  const move = menu.querySelector('[aria-haspopup]')
  flushSync(() => move.focus())
  press('ArrowRight')
  const child = menu.querySelector('[role=menu]')
  check(child?.contains(document.activeElement), 'submenu focus')
  checkBounds(child)
  const parentBounds = menu.getBoundingClientRect()
  const childBounds = child.getBoundingClientRect()
  check(childBounds.right <= parentBounds.left || childBounds.left >= parentBounds.right, 'submenu hides actions')
  if (preview) return
  press('End')
  check(document.activeElement.textContent.includes('16'), 'project list keyboard navigation')
  press('ArrowLeft')
  check(document.activeElement === move && !menu.querySelector('[role=menu]'), 'submenu focus return')
  press('Escape')
  check(closed === 1, 'escape did not dismiss menu')
  renderMenu(-10, -20)
  checkBounds(menu)
  flushSync(() => menu.querySelectorAll('[aria-haspopup]')[1].click())
  checkBounds(menu.querySelector('[role=menu]'))
  flushSync(() => root.render(sidebar))
  const recent = query('[data-flip-id="sec:recent"] .ui-nav-section')
  flushSync(() => recent.click())
  check(recent.getAttribute('aria-expanded') === 'false' && recent.querySelector('.ui-nav-badge'), 'hidden approval')
  flushSync(() => recent.click())
  check(!recent.querySelector('.ui-nav-badge'), 'stale approval')
  for (const count of [1, 4]) {
    let moved
    const move = { threads: threads.slice(0, count), project: projects[0] }
    flushSync(() => root.render(<MoveThreadsDialog key={count} move={move} onConfirm={value => { moved = value }} />))
    const dialog = query('[role=dialog]')
    check(dialog.textContent.includes(threads[0].title) && dialog.textContent.includes(projects[0].name), 'move preview')
    check(!dialog.textContent.includes(threads[3].title), 'unbounded move preview')
    flushSync(() => [...dialog.querySelectorAll('button')].at(-1).click())
    check(moved === move, 'missing move targets')
  }
})
