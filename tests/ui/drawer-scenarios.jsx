import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { translate, setLanguage } from '@shared/i18n'
import { createHostRecord } from '@shared/records'
import { RightDrawer } from '@renderer/components/RightDrawer'
import { useDrawerTabs } from '@renderer/hooks/useDrawerTabs'
import { LocalFileActionsProvider } from '@renderer/components/LocalFileActions'
import { inViewport, viewportWidth } from './viewport'

const root = createRoot(document.getElementById('root'))
const html = document.documentElement
const preview = new URLSearchParams(location.search).get('preview')?.replace(/^drawer-/, '')
const noop = () => {}
const get = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const assert = (condition, message) => { if (!condition) throw Error(message) }
const pause = (ms = 24) => new Promise(resolve => setTimeout(resolve, ms))
const click = node => flushSync(() => {
  assert(node, 'target missing')
  node.focus()
  node.click()
})
const key = (key, options = {}) => flushSync(() =>
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })))
const button = label => all('button').find(node =>
  node.getAttribute('aria-label') === translate(label) || node.textContent.trim() === translate(label))
const input = (node, value) => flushSync(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
})
const host = createHostRecord('gateway', {
  alias: 'Gateway', username: 'demo', hostname: 'gateway.example.invalid', port: 22, authMethod: 'password'
})
const folder = '/example/project'
const file = '/example/notes.md'
const resources = [
  { kind: 'host', resourceId: host.id, source: 'granted' },
  { kind: 'directory', resourceId: folder, source: 'granted' },
  { kind: 'file', resourceId: file, source: 'temporary', expiresAt: Date.now() + 120000 },
  { kind: 'file', resourceId: '/expired', source: 'temporary', expiresAt: 1 }
]
const logs = ['readonly', 'mutation'].map((category, index) => ({
  id: 'log-' + index, threadId: 'demo', hostId: host.id, hostAlias: host.alias,
  category, command: index ? 'mkdir example' : 'df -h', summary: index ? 'Create a folder' : 'Show disk usage',
  timestamp: '11:00', status: 'completed', outputSize: 8, durationMs: 155, exitCode: 0
}))
const calls = { tools: [], selected: [], closed: [], lists: [], files: [], outputs: [], queries: [], removed: [], reordered: [] }
const sessions = ['one', 'two'].map(sessionId => ({
  sessionId, kind: 'local', hostAlias: 'demo', command: 'echo ' + sessionId, tty: true, running: false, exitCode: 0
}))
const forward = {
  id: 'forward', hostId: host.id, hostAlias: host.alias, direction: 'remote', status: 'error',
  bindAddress: '127.0.0.1', bindPort: 8080, targetHost: 'localhost', targetPort: 9090, createdAt: 1
}
window.ggterm = {
  listInteractiveSessions: async () => sessions,
  getExecSessionView: async id => ({ ...sessions.find(s => s.sessionId === id), ok: true, transcript: 'demo', offset: 4 }),
  listPortForwards: async () => [{
    ...forward, error: translate('无法确认原映射的主机或跳板账号及地址，请检查配置后重新创建映射')
  }],
  onPortForwardUpdate: () => noop,
  onOpenLocalPathRequest: () => noop,
  listLocalDirectory: async path => {
    calls.lists.push(path)
    const entries = path === folder ? ['src', 'readme.txt'].map((name, index) =>
      ({ name, path: path + '/' + name, isDirectory: !index })) : []
    return { ok: true, path, entries, total: entries.length }
  },
  openLocalPathExternal: async path => { calls.files.push(path); return { ok: true } },
  listAuditLogs: async args => {
    calls.queries.push(args)
    const entries = logs.filter(e => !args.category || args.category === e.category)
    return { ok: true, total: entries.length, entries }
  },
  getAuditLogOutput: async id => { calls.outputs.push(id); return { ok: true, output: 'Disk 53%' } }
}

let scenario
async function show(view, overrides = {}) {
  scenario = [html.lang, html.dataset.fontSize, view].join(' / ')
  const tabs = [
    { id: 'launcher', kind: 'new-tab', title: translate('新标签页') },
    { id: 'files', kind: 'files', title: translate('资源目录') },
    { id: 'audit', kind: 'audit', title: translate('Agent 命令记录') },
    { id: 'terminal', kind: 'terminal', title: translate('终端') }
  ]
  flushSync(() => root.render(
    <LocalFileActionsProvider localDirs={[folder]}>
      <div style={{ height: 680 }}>
        <RightDrawer key={view === 'forward' ? 'forward' : 'workspace'}
          integratedTitleBar={false} contextMode="session" sessionKey="demo" tabs={tabs}
          activeTabId={view} allBrowserTabs={[]} agentBrowserTabIds={new Set()} isOpen isFullscreen={false}
          sessionLocalDirs={[folder]} sessionLocalFiles={[file]} scopedHosts={[host]} allHosts={[host]}
          folders={[]} selectedAssetHost={null} metricsByHost={{}} metricSamplingHostIds={new Set()}
          metricErrorsByHost={{}} subAgents={[]} auditLogs={logs} auditScope={{ threadId: 'demo' }}
          resourceAuthorizations={resources} backgroundTasks={[]} onSelectTab={id => calls.selected.push(id)}
          onUpdateTabTitle={noop} onCloseTab={id => calls.closed.push(id)} onCloseOtherTabs={noop}
          onCloseTabsToRight={noop} onCloseAllTabs={noop} onDuplicateTab={noop}
          onOpenToolInTab={(...args) => calls.tools.push(args)} onOpenHostPicker={noop}
          onRemoveLocalFile={path => calls.removed.push(path)} onRemoveLocalDir={path => calls.removed.push(path)}
          onReorderTab={(...args) => calls.reordered.push(args)}
          onAddLocalDir={noop} onAddLocalFiles={noop} {...overrides}
        />
      </div>
    </LocalFileActionsProvider>
  ))
  await pause()
  layout()
}

function layout() {
  assert(get('aside'), 'drawer did not render')
  for (const node of all('aside, aside *, [role=menu]')) {
    if (node.clientWidth < 2 || node.scrollWidth <= node.clientWidth + 2) continue
    if (node.matches('input, pre, .truncate, [role=tablist]') || node.closest('[aria-hidden=true]')) continue
    // xterm owns the clipped terminal buffer. Still measure its outer frame and toolbar.
    if (node.closest('.xterm') || node.matches(':has(> .xterm)')) continue
    if (getComputedStyle(node).overflowX !== 'visible' && !node.matches('aside, .drawer-tab-scroll, [role=menu]')) continue
    throw Error('overflow ' + node.scrollWidth + '/' + node.clientWidth + ' in ' + node.className)
  }
}

function checkMenu() {
  const menu = get('[role=menu]')
  assert(menu, 'menu not open')
  const rect = menu.getBoundingClientRect()
  assert(rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight, 'menu clipped')
  const items = all('[role=menuitem]:enabled')
  assert(document.activeElement === items[0], 'menu initial focus')
  key('End')
  assert(document.activeElement === items.at(-1), 'End should focus last enabled item')
  key('ArrowDown')
  assert(document.activeElement === items[0], 'menu focus should wrap')
  key('ArrowDown')
  assert(document.activeElement === items[1], 'menu should skip disabled items')
}

async function portForward() {
  await show('forward', { tabs: [{ id: 'forward', kind: 'port-forward', title: translate('端口转发') }] })
  const toggle = () => get('.port-forward-card-layout [role=switch]')
  const error = () => get('.port-forward-card-layout [role=status]')
  assert(error()?.textContent === translate('无法确认原映射的主机或跳板账号及地址，请检查配置后重新创建映射'), 'inline mapping error')
  if (preview) return
  // Leave room for a non-overlay scrollbar and the drawer resize handle.
  const card = get('.port-forward-card-layout')
  card.style.maxWidth = '223px'
  layout()
  card.style.maxWidth = ''
  const changes = []
  window.ggterm.setPortForwardEnabled = async (id, enabled) => {
    changes.push([id, enabled])
    await pause(5)
    if (changes.length === 1) return { ok: false, error: 'retry-' + 'x'.repeat(80) }
    return { ok: true, forward: { ...forward, status: enabled ? 'active' : 'stopped' } }
  }
  click(toggle())
  assert(toggle().disabled, 'disable pending retry')
  await pause()
  assert(error()?.textContent.startsWith('retry-'), 'show latest retry error')
  layout()
  for (const enabled of [true, false]) {
    click(toggle())
    await pause()
    assert(toggle().ariaChecked === String(enabled) && !error(), 'mapping state after toggle')
  }
  assert(changes.join() === 'forward,true,forward,true,forward,false', 'one bridge call per toggle')
  const renames = []
  window.ggterm.renamePortForward = async (id, name) => {
    renames.push([id, name])
    if (renames.length === 1) return { ok: false, error: 'Rename failed' }
    return { ok: true, forward: { ...forward, name } }
  }
  const renameButton = () => get('button[title="' + translate('编辑转发规则名称') + '"]')
  const startRename = value => {
    click(renameButton())
    const name = get('.port-forward-card-layout input[type=text]')
    input(name, value)
    return name
  }
  const name = startRename('New name')
  key('Escape', { isComposing: true })
  key('Enter', { isComposing: true })
  assert(name.isConnected && !renames.length, 'IME should neither cancel nor submit a rename')
  key('Enter')
  await pause()
  assert(renames.length === 1 && name.value === 'New name' && document.activeElement === name &&
    get('[role=alert]')?.textContent === 'Rename failed', 'failed rename should keep the draft and focus')
  key('Escape')
  await pause()
  assert(!name.isConnected && !get('[role=alert]') && renames.length === 1, 'cancel failed rename without retrying')
  startRename('Gateway SSH')
  key('Enter')
  await pause()
  assert(renameButton()?.textContent === 'Gateway SSH' && renames.length === 2, 'Enter should rename once')
  startRename('Gateway DB').blur()
  await pause()
  assert(renameButton()?.textContent === 'Gateway DB' && renames.length === 3, 'blur should rename once')
}

async function tabsAndSearch() {
  await show('launcher')
  const tabs = all('[data-drawer-tab-id] [role=tab]')
  tabs[0].focus()
  key('ArrowRight')
  assert(document.activeElement === tabs[1] && !calls.selected.length, 'arrow should focus without opening')
  key('Enter')
  assert(calls.selected.join() === 'files', 'Enter should open focused tab exactly once')
  key('End')
  key('F10', { shiftKey: true })
  await pause()
  checkMenu()
  assert(button('关闭右侧标签页')?.disabled, 'last tab cannot close tabs to its right')
  key('w', { isComposing: true })
  assert(get('[role=menu]') && !calls.closed.length, 'IME composition should not close tabs')
  key('Escape')
  await pause()
  assert(!get('[role=menu]') && document.activeElement === tabs.at(-1), 'Escape should restore drawer tab focus')
  key('Home')
  flushSync(() => tabs[0].dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: innerWidth - 1, clientY: innerHeight - 1
  })))
  checkMenu()
  key('w')
  assert(!get('[role=menu]') && calls.closed.join() === 'launcher', 'close shortcut should act on target tab')
  const dataTransfer = new DataTransfer()
  const drag = (tab, type) => flushSync(() => tab.dispatchEvent(new DragEvent(type, {
    bubbles: true, cancelable: true, dataTransfer, clientX: tab.getBoundingClientRect().right
  })))
  drag(tabs[0], 'dragstart')
  drag(tabs[1], 'dragover')
  drag(tabs[1], 'drop')
  assert(calls.reordered[0]?.join() === 'launcher,files,after', 'tab drop lost position')

  const search = get('#drawer-quick-search')
  input(search, 'gateway')
  click(get('[title="Gateway"]')?.closest('button'))
  const [tool, options] = calls.tools.at(-1)
  assert(tool === 'terminal' && options.hostId === host.id && options.terminalMode === 'remote', 'host result target')
  input(search, 'example.invalid')
  flushSync(() => search.form.requestSubmit())
  assert(calls.tools.at(-1)[0] === 'browser' && search.value === '', 'session browser request')
  await show('launcher', { contextMode: 'asset', selectedAssetHost: host })
  input(search, 'example.invalid')
  flushSync(() => search.form.requestSubmit())
  assert(calls.tools.length === 2, 'asset search should not open browser')
}

async function files() {
  calls.lists.length = 0
  await show('files')
  const nested = get('[title="/example/project/src"]')
  const remove = path => button(translate('移除 {0}', { 0: path }))
  assert(calls.lists.join() === folder && nested, 'read only expanded directories')
  assert(!remove(file) && !get('[title="/expired"]'), 'temporary or expired authorization')
  const fileNode = get('[title="/example/notes.md"]')
  assert(nested.compareDocumentPosition(fileNode) & Node.DOCUMENT_POSITION_FOLLOWING, 'directory tab order')
  click(nested)
  await pause()
  assert(calls.lists.join() === folder + ',' + folder + '/src', 'open nested directory once')
  click(button('刷新资源目录'))
  await pause()
  assert(calls.lists.length === 4, 'refresh expanded directories once each')
  click(button(translate('外部打开文件 {0}', { 0: file })))
  click(remove(folder))
  assert(calls.files.join() === file && calls.removed.join() === folder, 'resource action path')
  const header = get('button[title="' + translate('目录 ({0})', { 0: 1 }) + '"]')
  click(header)
  assert(header.getAttribute('aria-expanded') === 'false', 'collapse category')
}

async function audit() {
  await show('audit')
  assert(!calls.outputs.length, 'collapsed audit should not load output')
  const first = get('[data-audit-entry-id="log-0"] button')
  click(first)
  await pause()
  assert(calls.outputs.join() === 'log-0' && get('pre')?.textContent === 'Disk 53%', 'expand audit output')
  Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async () => { throw Error('denied') }
  } })
  click(button('复制命令'))
  await pause()
  assert(get('[role=alert]')?.textContent === translate('复制失败'), 'clipboard failure should be visible')
  click(first)
  click(first)
  await pause()
  assert(calls.outputs.length === 1, 'cached audit output')
  click(get('[type=radio][value=readonly]'))
  await pause()
  assert(calls.queries.at(-1)?.category === 'readonly' && all('[data-audit-entry-id]').length === 1, 'audit category')
  layout()
}

async function readonlyTerminal(previewOnly = false) {
  for (const { sessionId } of sessions) {
    await show('terminal', {
      tabs: [{ id: 'terminal', title: 'Terminal', kind: 'terminal', terminalMode: 'readonly', requestId: sessionId, execSessionId: sessionId }]
    })
  }
  const tabs = all('.terminal-tab-strip [role=tab]')
  assert(tabs.length === 2 && tabs[1].ariaSelected === 'true', 'readonly terminal requests')
  const strip = get('.terminal-tab-strip')
  assert(strip.clientHeight >= tabs[0].parentElement.offsetHeight, 'terminal tab clipped')
  assert(parseFloat(getComputedStyle(tabs[0]).fontSize) < parseFloat(getComputedStyle(get('header .ui-tab-label')).fontSize),
    'nested tabs should be compact')
  tabs[1].focus()
  if (previewOnly) {
    key('ContextMenu')
    return
  }
  key('ArrowLeft')
  assert(document.activeElement === tabs[0] && tabs[1].ariaSelected === 'true', 'terminal manual activation')
  key(' ')
  assert(tabs[0].ariaSelected === 'true', 'Space should select terminal')
  key('ContextMenu')
  await pause()
  checkMenu()
  assert(button('复制')?.disabled, 'readonly terminal cannot be duplicated')
  key('Escape')
  await pause()
  assert(document.activeElement === tabs[0], 'terminal menu focus restoration')
  key('ContextMenu')
  click(get('[role=menuitem]'))
  assert(all('.terminal-tab-strip [role=tab]').length === 1, 'close readonly terminal')
}

function agentBrowserTabs() {
  let drawer
  function Fixture() {
    drawer = useDrawerTabs({ activeNav: 'chat', sessionKey: 'one' })
    return <input id="draft" />
  }
  flushSync(() => root.render(<Fixture />))
  const draft = get('#draft')
  draft.focus()
  const initial = drawer.activeTabId
  const open = (tabId, reveal) => flushSync(() => drawer.openAgentBrowserTab(
    'one', { tabId, url: 'https://example.invalid/' }, { reveal }
  ))
  open('background', false)
  assert(!drawer.drawerOpen && drawer.activeTabId === initial && drawer.hasUnseenTab,
    'a background tab must leave the launcher selected')
  assert(drawer.allBrowserTabs[0].tab.id === 'background', 'register using the request ID')
  open('visible', true)
  assert(drawer.drawerOpen && drawer.activeTabId === 'visible', 'explicit foreground reveal')
  open('another', false)
  assert(drawer.activeTabId === 'visible' && document.activeElement === draft,
    'new background page must not change the selected tab or keyboard focus')
}

await inViewport(async () => {
  html.dataset.reduceMotion = 'true'
  html.dataset.theme = viewportWidth < 400 ? 'dark' : 'light'
  html.lang = viewportWidth < 400 ? 'en-US' : 'zh-CN'
  html.dataset.fontSize = viewportWidth < 400 ? 'large' : 'standard'
  setLanguage(html.lang)
  if (preview === 'menu') return readonlyTerminal(true)
  if (preview === 'forward') return portForward()
  if (preview) return show(preview)
  agentBrowserTabs()
  for (const language of ['en-US', 'zh-CN']) {
    html.lang = language
    setLanguage(language)
    const sizes = {}
    for (const size of ['large', 'small', 'standard']) {
      html.dataset.fontSize = size
      for (const view of ['launcher', 'files', 'audit', 'terminal']) await show(view)
      await show('launcher', { contextMode: 'asset', selectedAssetHost: host })
      sizes[size] = parseFloat(getComputedStyle(get('header .ui-tab-label')).fontSize)
    }
    assert(sizes.small < sizes.standard && sizes.standard < sizes.large, 'drawer tab user scaling')
  }
  html.lang = viewportWidth < 400 ? 'en-US' : 'zh-CN'
  html.dataset.fontSize = 'large'
  setLanguage(html.lang)
  await tabsAndSearch()
  await files()
  await audit()
  await readonlyTerminal()
  await portForward()
}, () => scenario)
