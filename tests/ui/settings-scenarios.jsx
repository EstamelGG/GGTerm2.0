import { inViewport, viewportWidth as width } from './viewport'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { SettingsContent, SettingsSidebar } from '@renderer/components/SettingsPage'
import { DEFAULT_APP_SETTINGS } from '@shared/bootstrap'
import { setLanguage, translate } from '@shared/i18n'

const root = createRoot(document.getElementById('root'))
const preview = new URLSearchParams(location.search).get('preview')
const html = document.documentElement
const get = selector => document.querySelector(selector)
const assert = (value, message) => { if (!value) throw Error(message) }
const pause = () => new Promise(resolve => setTimeout(resolve, 24))
const click = element => flushSync(() => {
  assert(element, 'target missing')
  element.focus()
  element.click()
})
const button = label => [...document.querySelectorAll('main button')].find(
  button => button.textContent.trim() === translate(label)
)
const noop = () => {}
const saves = []
const sampleSettings = {
  ...DEFAULT_APP_SETTINGS,
  mcpClients: [{
    id: 'demo', name: 'Team documentation', transport: 'http',
    url: 'https://docs.example.invalid/mcp', enabled: true
  }]
}
const samples = {
  onGetMcpServerTools: async () => ({ ok: true, tools: [
    { name: 'search_docs', description: 'Search the documentation' },
    { name: 'read_page' }, { name: 'list_collections' }
  ] }),
  onScanSkills: async () => ({ roots: [], skills: [{
    id: 'sample', path: '/example/docs/SKILL.md', name: 'Troubleshooting',
    sourceLabel: 'GGTerm2', imported: true, enabled: true, managed: true
  }] }),
  onListBrowserCredentials: async () => [{
    id: 'local', origin: 'https://example.invalid', username: 'demo', password: 'placeholder'
  }]
}
const actions = {
  onSave: async patch => { saves.push(patch) },
  onScanSkills: async () => ({ roots: [], skills: [] }),
  onGetMcpGatewayStatus: async () => ({ enabled: false, sessions: 0 }),
  onListBrowserCredentials: async () => []
}

function render(section, settings, overrides = {}) {
  const sidebar = <SettingsSidebar activeSection={section} onSelectSection={noop}
    onJumpToSetting={noop} onClose={noop} onSave={actions.onSave} />
  flushSync(() => root.render(section === 'sidebar'
    ? <div className="h-full w-[220px]">{sidebar}</div>
    : <div className="flex h-full w-full">
        {width > 600 && <div className="h-full w-[240px] shrink-0 bg-[var(--bg-sidebar)]">{sidebar}</div>}
        <div className="min-w-0 flex-1">
          <SettingsContent activeSection={section} settings={settings} pendingJump={null}
            onPendingJumpHandled={noop} models={[]} browserHistoryCount={2} {...actions} {...overrides} />
        </div>
      </div>
  ))
}

function checkLayout() {
  for (const element of document.querySelectorAll('main, main *, aside, aside *, [role=dialog] *')) {
    if (element.clientWidth <= 1 || element.scrollWidth <= element.clientWidth + 2) continue
    if (element.closest('[aria-hidden=true]') || element.matches('input,textarea,.truncate')) continue
    if (getComputedStyle(element).overflowX === 'visible' || element.tagName === 'MAIN') {
      throw Error('overflow in ' + element.className + ' ' + element.scrollWidth + '/' + element.clientWidth)
    }
  }
}

const key = key => flushSync(() => {
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
})
function checkScale(baseline, section) {
  const factor = Number(getComputedStyle(html).getPropertyValue('--font-scale'))
  for (const role of ['page-title', 'section-title', 'field-label', 'help-text', 'field-value', 'action-label']) {
    const element = get('main .ui-' + role)
    if (!element) continue
    const id = section + '-' + role
    const size = parseFloat(getComputedStyle(element).fontSize)
    if (!baseline.has(id)) baseline.set(id, size)
    assert(Math.abs(size - baseline.get(id) * factor) < 0.01, 'scale mismatch for ' + id)
  }
}

function checkLanguagePicker() {
  const trigger = get('#settings-language')
  trigger.focus()
  key('ArrowDown')
  const list = get('[role=listbox]')
  const bounds = list?.getBoundingClientRect()
  assert(bounds && bounds.left >= 0 && bounds.right <= innerWidth, 'listbox outside viewport')
  assert(trigger.dataset.density === 'dense' && trigger.classList.contains('ui-field-value'), 'trigger density')
  assert(list.querySelector('[role=option].ui-item-title'), 'option role')
  assert(list && list.id && list.id === trigger.getAttribute('aria-controls'), 'listbox does not belong to trigger')
  const active = () => document.getElementById(trigger.getAttribute('aria-activedescendant'))
  assert(active()?.textContent.includes(trigger.textContent), 'initial active option')
  const en = html.lang === 'en-US'
  key(en ? 'Home' : 'End')
  assert(active()?.textContent.includes(en ? '简体中文' : 'English'), 'active option after navigation')
  const before = saves.length
  key('Enter')
  assert(saves.length === before + 1, 'language change ignored or duplicated')
  assert(saves.at(-1)?.language === (en ? 'zh-CN' : 'en-US'), 'selection did not update language')
  assert(!get('[role=listbox]') && document.activeElement === trigger, 'focus after selection')
  key('ArrowUp')
  key('Escape')
  assert(!get('[role=listbox]') && document.activeElement === trigger, 'escape')
}

function checkExtensionActions() {
  const [mcp, skill] = document.querySelectorAll('article')
  const positions = [mcp, skill].map(card => {
    const toggle = card.querySelector('[role=switch]')
    const controls = [...toggle.parentElement.querySelectorAll('button')]
    const [edit, control, remove] = controls.slice(-3)
    const isMcp = card === mcp
    assert(control === toggle && edit.title === translate(isMcp ? '编辑' : '编辑技能') &&
      remove.title === translate(isMcp ? '删除' : '移除引用'), 'extension action order')
    if (isMcp) {
      assert(controls[0].title === translate('测试连接') && controls[0].getAttribute('aria-label'), 'missing test action')
    }
    const right = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight)
    assert(Math.abs(remove.getBoundingClientRect().right - right) <= 2, 'extension actions not right aligned')
    return [edit, control, remove].map(button => {
      const rect = button.getBoundingClientRect()
      return [rect.left, rect.width, rect.height]
    })
  })
  assert(JSON.stringify(positions[0]) === JSON.stringify(positions[1]), 'MCP and Skill actions do not align')
}

async function checkEditors(settings) {
  scenario = html.lang + ' / extensions'
  render('extensions', settings, samples)
  await pause()
  assert(document.querySelectorAll('article .ui-item-title').length === 2, 'extension row labels')
  checkExtensionActions()
  assert(get('article [title^="search_docs"]')?.title.includes('Search the documentation'), 'enabled tool tags missing')
  const token = get('main input[aria-describedby]')
  assert(document.getElementById(token?.getAttribute('aria-describedby'))?.textContent ===
    translate('留空表示不校验令牌'), 'token guidance is missing')
  checkLayout()
  click(button('添加 MCP'))
  click(get('input[value="stdio"]'))
  assert(get('input[value="stdio"]').checked && document.querySelectorAll('main textarea').length === 2, 'stdio editor')
  click(button('保存'))
  assert(get('[role=alert].ui-feedback'), 'empty MCP name accepted')
  checkLayout()
  click(button('取消'))
  click(button('新建技能'))
  assert(get('[role=dialog] .ui-dialog-title')?.textContent === translate('新建本地技能'), 'skill title')
  checkLayout()
  key('Escape')
  assert(!get('[role=dialog]'), 'skill editor dismissed')
  scenario = html.lang + ' / passwords'
  render('browser-passwords', settings, samples)
  await pause()
  const countLabel = html.lang === 'en-US' ? '1 site · 1 account' : '1 个网站 · 1 个账号'
  assert(get('main .ui-count')?.textContent.trim() === countLabel, 'site and account count')
  click(get('main button[aria-haspopup=dialog]'))
  assert(get('[role=dialog] .ui-dialog-title')?.textContent.includes('example.invalid'), 'site title')
  const password = get('[role=dialog] input[type=password]')
  assert(password, 'password unmasked')
  click(password.nextElementSibling)
  assert(password.type === 'text', 'reveal failed')
  click(password.nextElementSibling)
  assert(password.type === 'password', 'mask failed')
  checkLayout()
  click([...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === translate('编辑')))
  const username = get('[role=dialog] form input[type=text]')
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(username, '')
    username.dispatchEvent(new Event('input', { bubbles: true }))
  })
  click(get('form button[type=submit]'))
  assert(get('form [role=alert]'), 'empty username accepted')
  get('[role=dialog] button').focus()
  key('Escape')
  assert(get('[role=dialog]') && !get('[role=dialog] form'), 'Escape outside invalid account form should cancel editing')
  key('Escape')
  assert(!get('[role=dialog]'), 'second Escape should close site dialog')
  click(get('[data-setting-name="添加网站"]'))
  assert(get('[role=dialog] .ui-dialog-title')?.textContent === translate('添加网站账号密码'), 'create title')
  assert(get('form button[type=submit]') && get('form button[type=button]'), 'missing form actions')
  click(get('form button[type=submit]'))
  assert(get('form [role=alert].ui-feedback'), 'empty credential form accepted')
  checkLayout()
  key('Escape')
  assert(!get('[role=dialog]'), 'website dialog dismissed')
}

async function checkMcpTags(settings) {
  scenario = html.lang + ' / external MCP tools'
  const calls = []
  const requests = []
  const reply = name => ({ ok: true, tools: [{ name }] })
  let active = { ...settings.mcpClients[0], enabled: false }
  const overrides = {
    onGetMcpServerTools: id => {
      calls.push(id)
      const pending = Promise.withResolvers()
      requests.push(pending)
      return pending.promise
    },
    onTestMcpServer: async () => reply('tested_tool')
  }
  const show = () => render('extensions', { ...settings, mcpClients: [{ ...active }] }, overrides)
  const toggle = () => {
    click(get('article [role=switch]'))
    const [updated] = saves.at(-1).mcpClients
    assert(updated.enabled !== active.enabled, 'MCP toggle did not persist')
    active = updated
    show()
  }
  const tag = name => get('article [title="' + name + '"]')
  show()
  assert(!calls.length, 'disabled service started discovery')
  click(get('article button[title="' + translate('测试连接') + '"]'))
  await pause()
  assert(!tag('tested_tool') && get('article').textContent.includes(translate('连接成功')), 'disabled test showed tags or hid status')
  toggle()
  assert(calls.join() === active.id, 'enable did not discover tools')
  requests[0].resolve(reply('live_tool'))
  await pause()
  assert(tag('live_tool') && !tag('tested_tool'), 'enabled tools not displayed')
  show()
  assert(calls.length === 1, 'unchanged settings repeated discovery')
  click(get('article button[title="' + translate('测试连接') + '"]'))
  await pause()
  assert(tag('tested_tool') && !tag('live_tool'), 'explicit test did not refresh tags')
  toggle()
  assert(!tag('tested_tool') && !get('article .ui-feedback'), 'disabled service kept tool tags')
  toggle()
  toggle()
  requests[1].resolve(reply('late_tool'))
  await pause()
  assert(!tag('late_tool'), 'disabled service accepted late response')
  toggle()
  active = { ...active, url: 'https://new.example.invalid/mcp' }
  show()
  requests[3].resolve(reply('new_tool'))
  requests[2].resolve(reply('old_tool'))
  await pause()
  assert(tag('new_tool') && !tag('old_tool'), 'stale endpoint overwrote the new catalog')
  toggle()
  toggle()
  requests[4].resolve({ ok: false, error: 'offline' })
  await pause()
  assert(!tag('new_tool') && get('article .ui-feedback')?.textContent.includes('offline'), 'failed connection retained tags')
  checkLayout()
}

async function showPreview() {
  const narrow = width < 600
  const language = narrow ? 'en-US' : 'zh-CN'
  const fontSize = narrow ? 'large' : 'standard'
  setLanguage(language)
  html.lang = language
  html.dataset.fontSize = fontSize
  html.dataset.theme = narrow ? 'dark' : 'light'
  render(preview, { ...sampleSettings, language, fontSize }, samples)
  await pause()
  if (preview === 'extensions' && narrow) get('article [role=switch]').scrollIntoView({ block: 'center' })
  if (preview === 'browser-passwords') click(get('[data-setting-name="添加网站"]'))
  if (preview === 'general') {
    get('#settings-language').focus()
    key('ArrowDown')
  }
}

let scenario = 'initialization'
async function run() {
  const style = document.createElement('style')
  style.textContent = '* { animation: none !important; transition: none !important }'
  document.head.append(style)
  if (preview) return showPreview()
  let count = 0
  for (const language of ['en-US', 'zh-CN']) {
    setLanguage(language)
    html.lang = language
    const baseline = new Map()
    for (const theme of ['light', 'dark']) {
      html.dataset.theme = theme
      for (const fontSize of ['standard', 'small', 'large']) {
        html.dataset.fontSize = fontSize
        const settings = { ...DEFAULT_APP_SETTINGS, language, fontSize }
        for (const section of ['extensions', 'general', 'appearance', 'models', 'editor', 'approval', 'browser-general', 'browser-passwords', 'about', 'sidebar']) {
          count++
          scenario = [theme, language, fontSize, section].join(' / ')
          render(section, settings)
          if (section === 'extensions' || section === 'browser-passwords') await pause()
          checkLayout()
          checkScale(baseline, section)
          if (section !== 'sidebar') assert(get('main h1.ui-page-title'), 'missing page title')
          if (section === 'general') checkLanguagePicker()
          if (section === 'appearance') {
            const radio = get('input[type=radio]:checked')
            assert(radio?.value === fontSize, 'active scale')
            click(get('input[value="' + (fontSize === 'small' ? 'large' : 'small') + '"]'))
            assert(saves.at(-1)?.fontSize === (fontSize === 'small' ? 'large' : 'small'), 'scale not saved')
          }
        }
      }
    }
    await checkEditors({ ...sampleSettings, language, fontSize: 'large' })
    await checkMcpTags({ ...sampleSettings, language, fontSize: 'large' })
    scenario = language + ' / jump to font size'
    // Headless virtual time may complete without drawing a frame. Flush this jump's frame explicitly.
    const requestFrame = window.requestAnimationFrame
    const callbacks = []
    try {
      window.requestAnimationFrame = callback => callbacks.push(callback)
      render('appearance', { ...sampleSettings, language }, {
        pendingJump: { section: 'appearance', name: '界面字号' }
      })
      callbacks.forEach(callback => callback(performance.now()))
      assert(get('.setting-flash')?.textContent === translate('界面字号'), 'search jump failed')
    } finally {
      window.requestAnimationFrame = requestFrame
    }
  }
  assert(count === 120, 'missing layout scenarios')
}

await inViewport(run, () => scenario)
