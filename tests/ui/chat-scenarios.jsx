import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { translate, setLanguage } from '@shared/i18n'
import { hostMentionToken, parseComposerInput } from '@shared/composer-directives'
import { createHostRecord } from '@shared/records'
import { CenterStage } from '@renderer/components/CenterStage'
import { LocalFileActionsProvider } from '@renderer/components/LocalFileActions'
import { ReadOnlyTerminal } from '@renderer/components/ReadOnlyTerminal'
import { inViewport, viewportWidth } from './viewport'

const root = createRoot(document.getElementById('root'))
const html = document.documentElement
const preview = new URLSearchParams(location.search).get('preview')?.replace(/^chat-/, '')
const narrow = viewportWidth < 500
const noop = () => {}
const get = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const assert = (condition, message) => { if (!condition) throw Error(message) }
const pause = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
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
  node.focus()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
})
const host = createHostRecord('gateway', {
  alias: 'Gateway', username: 'demo', hostname: 'gateway.example.invalid', port: 22, authMethod: 'password'
})
const long = 'node-' + '0123456789'.repeat(16)
const code = 'echo "' + long + '"'
const fence = String.fromCharCode(96).repeat(3)
const sample = [
  '# Disk usage', '## Summary', 'Checked the following node. ' + long,
  fence + 'sh', code, fence,
  '| Host | Usage | Last check |', '| --- | --- | --- |', '| Gateway | 53% | 11:30 |'
].join('\n')
const question = 'Please check /var/log/' + long
const message = (role, text) => ({
  id: role, role, createdAt: 1760000000000, parts: [{ type: 'text', id: role + '-part', text }]
})
const messages = [message('user', question), message('assistant', sample)]
const thread = { id: 'demo', title: 'Review ' + long }
const pending = [{ id: 'queued', mode: 'queue', content: 'Inspect ' + long, imageCount: 2 }]
const calls = { pending: [], sent: [], copied: [], policy: [], model: [] }
let denyCopy = false
Object.defineProperty(navigator, 'clipboard', { value: {
  writeText: async text => {
    if (denyCopy) throw Error('denied')
    calls.copied.push(text)
  }
} })
window.ggterm = {
  onOpenLocalPathRequest: () => noop,
  listAiDebugRounds: async () => [],
  getExecSessionView: async sessionId => ({
    sessionId, ok: true, kind: 'local', command: code, hostAlias: 'gateway', tty: true,
    transcript: 'Disk 53%', offset: 8, running: false, exitCode: 0
  })
}

function Chat({ view, overrides }) {
  const [draft, setDraft] = useState('')
  return (
    <LocalFileActionsProvider localDirs={[]}>
      <CenterStage
        activeProject={null} activeThread={view === 'home' ? null : thread}
        messages={view === 'home' ? [] : messages}
        pendingMessages={view === 'queue' ? pending : []}
        contextUsageProfile={null} integratedTitleBar={false} hosts={[host]} folders={[]}
        sessionTabs={[]} subAgents={[]} auditLogs={[]} hasPendingApproval={false}
        selectedLocalDirs={[]} selectedLocalFiles={[]} selectedHostIds={[host.id]}
        approvalPolicy="readonly-auto" selectedModelId="first" reasoningEffort="default"
        models={[{ id: 'first', name: 'Demo ' + long, label: 'Demo ' + long, contextWindow: 32000 },
          { id: 'second', name: 'Second', label: 'Second', contextWindow: 16000 }]}
        composerDraft={draft} composerFocusSignal={0} sendShortcut="enter" spellCheck={false}
        showContextUsage sidebarCollapsed drawerCollapsed isSending={false}
        onToggleDrawer={noop} onExpandSidebar={noop} onOpenSaveAsProject={noop}
        onComposerDraftChange={setDraft}
        onChangeApprovalPolicy={async value => { calls.policy.push(value); return true }}
        onChangeModel={value => calls.model.push(value)}
        onSendMessage={(...args) => calls.sent.push(args)}
        onPendingAction={async (...args) => { calls.pending.push(args); return true }}
        onPredictComposer={async () => ({ ok: false })} {...overrides}
      />
    </LocalFileActionsProvider>
  )
}

let scenario
async function show(view, overrides = {}) {
  scenario = [html.lang, html.dataset.fontSize, view].join(' / ')
  flushSync(() => root.render(
    <div style={{ height: 800, display: 'flex', flexDirection: 'column' }}>
      {view === 'terminal'
        ? <ReadOnlyTerminal sessionId="example" onClose={noop} {...overrides} />
        : <Chat key={view} view={view} overrides={overrides} />}
    </div>
  ))
  await pause()
  layout()
}

function layout() {
  for (const node of all('#root, #root *').reverse()) {
    if (node.clientWidth < 2 || node.scrollWidth <= node.clientWidth + 2) continue
    if (node.matches('textarea, pre, .truncate, [role=meter]') || node.closest('[aria-hidden=true]')) continue
    if (node.closest('.xterm') || node.matches(':has(> .xterm)')) continue
    if (getComputedStyle(node).overflowX !== 'visible' && !node.matches('main, #root')) continue
    throw Error('overflow ' + node.scrollWidth + '/' + node.clientWidth + ' in ' + node.tagName + ' ' + node.className)
  }
}

function visible(node, label) {
  const box = node?.getBoundingClientRect()
  assert(box?.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
    label + ' ' + JSON.stringify(box))
}

async function messageActions() {
  const hiddenAction = label => {
    const node = button(label)
    assert(node && getComputedStyle(node).opacity === '0' &&
      getComputedStyle(node).pointerEvents === 'none', 'idle message action ' + label)
  }
  const visibleReplyAction = label => {
    const style = getComputedStyle(button(label))
    assert(style.opacity === '1' && style.pointerEvents !== 'none', 'idle reply action ' + label)
  }
  await show('messages', { isSending: true })
  assert(button('编辑上一条消息').disabled, 'editing disabled while sending')
  hiddenAction('编辑上一条消息')
  await show('messages')
  const composer = get('#composer-input')
  const pre = get('pre')
  for (const label of ['编辑上一条消息', '复制消息', '复制回复']) {
    if (label === '复制回复') visibleReplyAction(label)
    else hiddenAction(label)
    const node = button(label)
    node.focus()
    assert(node.matches(':focus-visible') && getComputedStyle(node).opacity === '1', 'keyboard access ' + label)
    composer.focus()
  }
  assert(get('article h1')?.textContent === 'Disk usage' && get('article h2'), 'markdown heading levels')
  assert(pre?.scrollWidth > pre?.clientWidth && pre.tabIndex === 0, 'long code scrolls within a focusable block')
  if (!narrow) {
    get('[role=meter]').focus()
    visible(get('[role=meter] [role=tooltip]'), 'context meter tooltip')
    assert(Number(get('[role=meter]').ariaValueNow) > 0, 'context usage')
  }
  pre.focus()
  assert(document.activeElement === pre && pre.innerText.trim() === code, 'code text and focus')
  const expectCopy = async (label, original) => {
    const node = button(label)
    assert(node, 'missing ' + label)
    click(node)
    await pause()
    assert(calls.copied.at(-1) === original, 'copy exact ' + label)
  }
  denyCopy = true
  click(button('复制代码块'))
  await pause()
  assert(button('复制失败') && !calls.copied.length, 'failed code copy')
  denyCopy = false
  await expectCopy('复制失败', code)
  await expectCopy('复制表格', 'Host\tUsage\tLast check\nGateway\t53%\t11:30')
  await expectCopy('复制消息', question)
  composer.focus()
  hiddenAction('已复制消息')
  await expectCopy('复制回复', sample)
  composer.focus()
  visibleReplyAction('已复制回复')
  denyCopy = true
  click(button('复制消息'))
  await pause()
  assert(get('[role=alert]')?.textContent === translate('复制失败'), 'clipboard rejection')
  denyCopy = false

  input(composer, 'saved draft')
  click(button('编辑上一条消息'))
  assert(composer.value === question, 'restore last question')
  hiddenAction('正在编辑上一条消息')
  click(button('取消编辑'))
  assert(composer.value === 'saved draft', 'restore prior draft')
  click(button('编辑上一条消息'))
  input(composer, 'revised')
  key('Enter', { isComposing: true })
  assert(!calls.sent.length, 'IME must not submit')
  key('Enter')
  assert(calls.sent.at(-1)?.[3] === 'user' && calls.sent.at(-1)?.[0] === 'revised', 'edit must replace the last round')
}

async function suggestions() {
  await show('home')
  const composer = get('#composer-input')
  const backdrop = get('.ui-composer[aria-hidden=true]')
  input(composer, 'Draft ' + long.repeat(3))
  const style = node => getComputedStyle(node)
  assert(style(composer).lineHeight === style(backdrop).lineHeight &&
    style(composer).fontSize === style(backdrop).fontSize, 'overlay line metrics')
  assert(composer.clientHeight <= 168 && composer.scrollHeight > composer.clientHeight, 'long draft height')
  composer.scrollTop = 32
  composer.dispatchEvent(new Event('scroll'))
  assert(composer.scrollTop === backdrop.scrollTop, 'scroll sync')
  input(composer, '/')
  await pause()
  const active = () => document.getElementById(composer.getAttribute('aria-activedescendant'))
  const popup = () => document.getElementById(composer.getAttribute('aria-controls'))
  visible(popup(), 'slash menu')
  assert(active()?.ariaSelected === 'true', 'active slash command')
  const first = active()
  key('ArrowDown')
  assert(active() !== first && active()?.ariaSelected === 'true', 'slash command selection')
  key('Tab', { shiftKey: true })
  assert(composer.value === '/' && !popup(), 'reverse tab should not insert')
  input(composer, '/p')
  await pause()
  assert(popup(), 'search command')
  key('Escape')
  assert(!popup(), 'dismiss slash list')
  input(composer, '@Gate')
  await pause()
  visible(popup(), 'mention menu')
  assert(active()?.innerText.includes('Gateway'), 'host match')
  key('Tab')
  await pause()
  assert(composer.value === '@Gateway ' && !popup(), 'only the host name is visible in the textarea')
  assert(backdrop.querySelector('mark')?.textContent === '@Gateway', 'backdrop uses the visible host name')
  assert(composer.selectionStart === composer.value.length, 'caret after the visible mention')
  input(composer, composer.value + '查看 CPU')
  key('Enter')
  const sent = calls.sent.at(-1)[0]
  assert(parseComposerInput(sent, [host]).mentionedHostIds[0] === host.id &&
    sent.startsWith('@{Gateway|gateway|') && sent.endsWith(' 查看 CPU'), 'send keeps the selected ID and address')
  input(composer, '1. logs')
  key('Enter', { shiftKey: true })
  assert(composer.value === '1. logs\n2. ', 'ordered list continuation')
}

async function menus() {
  await show('home', { onChangeApprovalPolicy: async () => false })
  const summary = button('会话摘要')
  click(summary)
  await pause()
  const panel = get('.session-summary-panel')
  visible(panel, 'summary panel')
  assert(document.activeElement === panel, 'summary initial focus')
  key('Escape')
  await pause()
  assert(document.activeElement === summary, 'summary focus restoration')
  const [plus, policy] = all('button[aria-haspopup=menu]')
  click(plus)
  visible(get('[role=menu]'), 'add menu')
  key('End')
  assert(document.activeElement === all('[role=menuitemcheckbox]').at(-1), 'End in add menu')
  key('Escape')
  await pause()
  assert(document.activeElement === plus, 'focus after closing add menu')
  click(policy)
  visible(get('[role=menu]'), 'policy menu')
  assert(document.activeElement?.ariaChecked === 'true', 'selected policy focus')
  key('Home')
  click(document.activeElement)
  await pause()
  assert(get('[role=alert]')?.innerText.includes(translate('本次执行已结束或不可用，审批策略未更改')), 'approval failure feedback')

  const model = get('.model-capsule')
  click(model)
  visible(get('[role=dialog]:not(.session-summary-panel)'), 'model dialog')
  const switchModel = get('[role=dialog]:not(.session-summary-panel) button')
  assert(document.activeElement === switchModel, 'model focus')
  click(switchModel)
  key('ArrowDown')
  click(document.activeElement)
  assert(calls.model.at(-1) === 'second', 'keyboard model selection')
  key('Escape')
  await pause()
  assert(document.activeElement === model, 'focus after model dialog')
}

async function hostMentionEditing() {
  const other = { ...host, id: 'host-2597284a', hostname: '192.0.2.58' }
  const raw = '@' + hostMentionToken(other) + ' 查 CPU'
  await show('bound-host', {
    hosts: [host, other],
    messages: [message('user', raw), message('assistant', 'ok')],
    pendingMessages: [{ ...pending[0], content: raw }]
  })
  assert(!document.body.innerText.includes('host-2597284a'), 'internal ID hidden in history and queue')
  assert(document.body.innerText.includes('@Gateway'), 'saved host name in history')
  const composer = get('#composer-input')
  click(button('编辑上一条消息'))
  await pause()
  assert(composer.value === '@Gateway 查 CPU', 'history edit restores only the label')
  input(composer, '@Gateway 查内存')
  key('Enter')
  assert(calls.sent.at(-1)[0] === '@' + hostMentionToken(other) + ' 查内存', 'history edit keeps the second ID')
  click(button('编辑待处理消息'))
  const field = get('textarea:not(#composer-input)')
  assert(field.value === '@Gateway 查 CPU', 'queue edit shows only the label')
  input(field, '@Gateway 查看磁盘')
  key('Enter')
  await pause()
  assert(calls.pending.at(-1)[2] === '@' + hostMentionToken(other) + ' 查看磁盘', 'queue edit keeps the second ID')
}

async function hostTargetTrace() {
  await show('target', {
    messages: [{
      id: 'parent', role: 'assistant', createdAt: 1760000000000, isStreaming: true,
      parts: [{
        id: 'ran', type: 'execution-badge', toolName: 'exec_command', status: 'completed',
        hostId: host.id, hostAlias: 'Gateway', command: 'uptime',
        hostLocation: { folderPath: '生产 / 华北', hostname: '192.0.2.20', port: 2222 }
      }, {
        id: 'running', type: 'execution-badge', toolName: 'exec_command', status: 'running',
        hostId: 'second', hostAlias: 'Gateway', command: 'uptime',
        hostLocation: { folderPath: '测试 / 上海', hostname: '192.0.2.22', port: 22 }
      }]
    }]
  })
  const trace = document.body.innerText
  assert(trace.includes('生产 / 华北 / Gateway') && trace.includes('192.0.2.20:2222'), 'recorded host path and endpoint')
  assert(trace.includes('测试 / 上海 / Gateway') && trace.includes('192.0.2.22:22'), 'same alias on another host remains visible')
}

async function pendingActions() {
  await show('queue')
  click(button('编辑待处理消息'))
  const field = get('textarea:not(#composer-input)')
  assert(document.activeElement === field && field.value === pending[0].content, 'queue edit focus')
  input(field, 'replace')
  key('Enter', { isComposing: true })
  assert(!calls.pending.length, 'IME must not save')
  key('Enter')
  await pause()
  assert(calls.pending.at(-1)?.join() === 'queued,edit,replace', 'queue save')
  click(button('编辑待处理消息'))
  key('Escape')
  assert(!get('textarea:not(#composer-input)') && document.activeElement === button('编辑待处理消息'), 'cancel pending edit')
  click(button('立即发送待处理消息'))
  await pause()
  click(button('删除待处理消息'))
  await pause()
  assert(calls.pending.map(args => args[1]).join() === 'edit,send-now,remove', 'queue actions')
  await show('queue', { onPendingAction: async () => false })
  click(button('编辑待处理消息'))
  key('Enter')
  await pause()
  assert(get('[role=alert]') && get('textarea:not(#composer-input)'), 'failed edit preserves input')
  await show('messages', { messages: [messages[0], { ...messages[1], isStreaming: true }] })
  const composer = get('#composer-input')
  input(composer, 'queue another')
  layout()
  visible(button('排队发送'), 'queue button')
  visible(button('停止执行'), 'stop button')
  key('Enter', { altKey: true })
  assert(calls.sent.at(-1)?.[4] === 'queue', 'Alt Enter')
}

async function terminal() {
  let closed = false
  await show('terminal', { onClose: () => { closed = true } })
  const copy = button('复制选区或终端内容')
  assert(copy && !copy.disabled, 'terminal can copy after loading')
  click(copy)
  await pause()
  assert(calls.copied.at(-1)?.trim() === 'Disk 53%', 'copy terminal text')
  click(button('关闭终端查看'))
  assert(closed, 'close read-only terminal')
  await show('terminal', { variant: 'embedded' })
  assert(!button('关闭终端查看') && document.body.innerText.includes(translate('终端输出')), 'embedded terminal')
}

await inViewport(async () => {
  html.dataset.reduceMotion = 'true'
  html.dataset.theme = narrow ? 'dark' : 'light'
  html.lang = narrow ? 'en-US' : 'zh-CN'
  html.dataset.fontSize = narrow ? 'large' : 'standard'
  setLanguage(html.lang)
  if (preview) {
    await show(preview === 'suggestions' ? 'home' : preview)
    if (preview === 'suggestions') input(get('#composer-input'), '/')
    if (preview === 'messages') get('pre')?.scrollIntoView({ block: 'center' })
    return
  }
  for (const language of ['en-US', 'zh-CN']) {
    html.lang = language
    setLanguage(language)
    const sizes = {}
    for (const size of ['large', 'small', 'standard']) {
      html.dataset.fontSize = size
      for (const view of ['home', 'messages', 'queue', 'terminal']) {
        await show(view)
        if (view === 'messages') {
          sizes[size] = ['#composer-input', 'article h1', 'article .ui-message', 'pre', 'table']
            .map(selector => parseFloat(getComputedStyle(get(selector)).fontSize))
        }
      }
    }
    assert(sizes.standard.every((value, i) => sizes.small[i] < value && value < sizes.large[i]), 'user scaling')
  }
  html.lang = narrow ? 'en-US' : 'zh-CN'
  html.dataset.fontSize = 'large'
  setLanguage(html.lang)
  await messageActions()
  await suggestions()
  await menus()
  await hostTargetTrace()
  await pendingActions()
  await hostMentionEditing()
  await terminal()
}, () => scenario)
