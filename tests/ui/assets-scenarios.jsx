import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { setLanguage, translate } from '@shared/i18n'
import { createFolderRecord, createHostRecord } from '@shared/records'
import { SecondaryViews } from '@renderer/components/SecondaryViews'
import { HostAssetsImportDialog } from '@renderer/components/HostAssetsImportDialog'
import { HostAssetsExportDialog } from '@renderer/components/HostAssetsExportDialog'
import { HostEditorModal } from '@renderer/components/HostEditorModal'
import { FileEditorModal } from '@renderer/components/FileEditorModal'
import { inViewport, viewportWidth } from './viewport'

const root = createRoot(document.getElementById('root'))
const preview = new URLSearchParams(location.search).get('preview')
const html = document.documentElement
const noop = () => {}
const get = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const button = label => all('button').find(item =>
  item.getAttribute('aria-label') === translate(label) || item.textContent.trim() === translate(label))
const assert = (condition, message) => { if (!condition) throw Error(message) }
const pause = (ms = 28) => new Promise(resolve => setTimeout(resolve, ms))
const click = element => flushSync(() => {
  assert(element, 'click target missing')
  element.focus()
  element.click()
})
const input = (element, value) => flushSync(() => {
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set
  set.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
})
const key = (key, extra = {}) => flushSync(() =>
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })))
const hosts = ['Gateway', 'Database', 'Worker'].map((alias, index) => createHostRecord('host-' + index, {
  alias, username: 'admin', port: 22, authMethod: 'password',
  hostname: alias.toLowerCase() + '.example.invalid', folderId: index === 2 ? null : 'folder-prod'
}))
const folders = [createFolderRecord('folder-prod', { name: 'Production', parentId: null })]
const audit = Array.from({ length: 22 }, (_, index) => ({
  id: 'log-' + index, hostId: hosts[0].id, hostAlias: hosts[0].alias, timestamp: '17:36',
  summary: 'View disk usage ' + index, command: 'df -h', status: 'completed', outputPreview: 'Disk 53%',
  action: 'execute', outputSize: 8
}))
const file = {
  path: '/example/settings.ini', baseDir: '/example',
  initial: { kind: 'text', content: '[general]\r\nname=demo\r\n', size: 46,
    textFormat: { encoding: 'utf16le', lineEnding: 'crlf', bom: true } }
}
const calls = { exports: [], imports: [], saves: [], hosts: [], moves: [], queries: [], drops: [], outputs: [] }
window.ggterm = {
  exportHostAssets: async args => {
    calls.exports.push(args)
    return { ok: true, filePath: '/example/backup.ggterm', hosts: 3, folders: 1, projects: 1 }
  },
  acceptDroppedEncryptedHostAssetsFile: async file => {
    calls.drops.push(file.name)
    return { ok: true, filePath: '/example/' + file.name }
  },
  getAuditLogOutput: async id => {
    calls.outputs.push(id)
    return { ok: true, output: 'Disk 53%' }
  },
  importEncryptedHostAssets: async args => {
    calls.imports.push(args)
    return { ok: true, importedHosts: 3, importedFolders: 1, importedProjects: 1,
      importedCredentialHosts: 0, warnings: ['A', 'B', 'C', 'D'] }
  },
  listAuditLogs: async args => {
    calls.queries.push(args)
    return { ok: true, total: audit.length, entries: audit }
  }
}

let scenario = ''
async function render(name, overrides = {}) {
  scenario = [html.lang, html.dataset.fontSize, name].join(' / ')
  const props = { open: true, onClose: noop, ...overrides }
  const content = {
    assets: <SecondaryViews activeNav="hosts" loadState="ready" hosts={hosts} folders={folders}
      projects={[]} threads={[]} subAgents={[]} auditLogs={[]} scheduledTasks={[]} models={[]}
      onMoveHostsToFolder={async (ids, folder) => {
        calls.moves.push([ids, folder])
        return { ok: true, movedHostIds: ids }
      }} onSelectHost={noop} {...overrides} />,
    export: <HostAssetsExportDialog hostCount={3} folderCount={1} projectCount={1} {...props} />,
    import: <HostAssetsImportDialog {...props} />,
    host: <HostEditorModal host={null} allHosts={hosts} folders={folders}
      onSave={async (...args) => { calls.hosts.push(args) }} {...props} />,
    file: <FileEditorModal key={overrides.target?.remote ? 'remote' : 'local'} target={file} onNotify={noop} onOpenExternal={noop} onReveal={noop}
      onSave={async (...args) => { calls.saves.push(args); return { ok: true } }} {...props} />
  }
  flushSync(() => root.render(<div className="flex h-full">{content[name]}</div>))
  await pause()
}

function layout() {
  for (const node of all('main, main *, [role=dialog], [role=dialog] *')) {
    if (node.clientWidth <= 1 || node.scrollWidth <= node.clientWidth + 2) continue
    if (node.matches('input, textarea, pre, .truncate') || node.closest('[aria-hidden=true]')) continue
    if (getComputedStyle(node).overflowX !== 'visible' && !node.matches('main,[role=dialog]')) continue
    throw Error('overflow ' + node.scrollWidth + '/' + node.clientWidth + ' in ' + node.className)
  }
}

async function show(name) {
  if (name === 'jump') {
    await render('host')
    click(all('button').find(b => b.textContent.includes(translate('跳板链配置'))))
    scenario += ' / jump'
  } else if (name === 'audit') {
    await render('assets', { activeNav: 'audit' })
    scenario += ' / audit'
  } else {
    await render(name)
  }
  assert(get('main, [role=dialog]'), 'missing view')
  if (name === 'assets' && !get('#assets-host-search').value) {
    const counts = all('main .ui-count').map(node => node.textContent.trim())
    assert(counts.includes(html.lang === 'en-US' ? '1 host' : '1 台'), 'single ungrouped host')
    assert(counts.includes(html.lang === 'en-US' ? '2 hosts' : '2 台'), 'hosts inside folder')
  }
  if (name === 'export') {
    const summary = html.lang === 'en-US'
      ? 'Will export: 3 hosts · 1 group · 1 linked project'
      : '将导出：3 台主机 · 1 个分组 · 1 个关联项目'
    assert(get('form .ui-count').textContent === summary, 'mixed counts in export summary')
  }
  if (name === 'file') {
    const gutter = getComputedStyle(get('pre.ui-line-number'))
    const code = getComputedStyle(get('textarea.ui-code'))
    const scale = Number(getComputedStyle(html).getPropertyValue('--font-scale'))
    assert(gutter.lineHeight === code.lineHeight && gutter.paddingTop === code.paddingTop, 'misaligned editor')
    assert(Math.abs(parseFloat(code.lineHeight) - 22 * scale) < 0.1, 'editor scale')
  }
  layout()
}

function drag(element, event, dataTransfer) {
  flushSync(() => element.dispatchEvent(new DragEvent(event, {
    bubbles: true, cancelable: true, dataTransfer
  })))
}

async function dropFile(name) {
  const data = new DataTransfer()
  data.items.add(new File(['fixture'], name))
  const dialog = get('[role=dialog]')
  drag(dialog, 'dragenter', data)
  await pause()
  assert(get('[data-drop-active=true]'), 'file drag not accepted')
  drag(dialog, 'drop', data)
  await pause()
}

async function transferChecks() {
  await show('export')
  const [password, confirm] = all('input[type=password]')
  assert(document.activeElement === password, 'export focus')
  input(password, 'demo')
  click(button('显示密码'))
  assert(password.type === 'text' && confirm.type === 'text', 'show both password entries')
  click(button('隐藏密码'))
  input(confirm, 'other')
  click(get('form button[type=submit]'))
  assert(get('[role=alert]') && !calls.exports.length, 'mismatched passwords')
  input(confirm, 'demo')
  flushSync(() => get('form').requestSubmit())
  await pause()
  assert(calls.exports.length === 1 && calls.exports[0].password === 'demo', 'native export submission')
  assert(!get('input') && document.activeElement === button('完成'), 'export completion')
  await render('export', { open: false })
  await render('export')
  assert(all('input[type=password]').every(item => !item.value) &&
    document.activeElement === get('input[type=password]'), 'clean export reopen')
  const pending = Promise.withResolvers()
  window.ggterm.exportHostAssets = () => pending.promise
  for (const field of all('input[type=password]')) input(field, 'demo')
  flushSync(() => get('form').requestSubmit())
  assert(get('form button[type=submit]').disabled && button('关闭').disabled, 'export busy state')
  await render('export', { open: false })
  await render('export')
  pending.resolve({ ok: true, filePath: 'previous.ggterm' })
  await pause()
  assert(get('form') && !get('[role=status]'), 'stale export completion after reopen')

  await show('import')
  await dropFile('backup.txt')
  assert(get('[role=alert]') && !calls.drops.length, 'unsupported file')
  await dropFile('backup.ggterm')
  const secret = get('input[type=password]')
  assert(calls.drops.length === 1 && get('[title="/example/backup.ggterm"]'), 'encrypted drop')
  secret.focus()
  input(secret, 'demo')
  key('Enter', { isComposing: true })
  assert(!calls.imports.length, 'IME Enter imported')
  key('Enter')
  await pause()
  assert(calls.imports.length === 1 && calls.imports[0].password === 'demo' &&
    calls.imports[0].filePath === '/example/backup.ggterm', 'import submission')
  assert(!get('input') && document.activeElement === button('完成'), 'import completion')
  assert(all('dd.ui-total').map(node => node.textContent).join() === '3,1,1,0', 'import totals')
  click(button('展开全部提示'))
  assert(button('收起提示')?.getAttribute('aria-expanded') === 'true', 'import warnings')
  layout()
}

async function fileChecks() {
  await show('file')
  const editor = get('textarea')
  assert(editor === document.activeElement && editor.value === '[general]\nname=demo\n', 'file focus or line endings')
  const updated = Array.from({ length: 111 }, (_, index) => 'line ' + index).join('\n')
  input(editor, updated)
  editor.scrollTop = 460
  editor.dispatchEvent(new Event('scroll'))
  const gutter = get('pre.ui-line-number')
  assert(gutter.textContent.trim().endsWith('111') && gutter.scrollTop === editor.scrollTop &&
    gutter.scrollTop > 0 && gutter.scrollWidth <= gutter.clientWidth + 1, 'gutter scroll or width')
  key('s', { ctrlKey: true, isComposing: true })
  assert(!calls.saves.length, 'IME saved changes')
  key('s', { ctrlKey: true })
  await pause()
  const [path, content, baseDir, format] = calls.saves[0] ?? []
  assert(path === file.path && baseDir === file.baseDir && content === updated &&
    format === file.initial.textFormat && button('保存').disabled, 'lost save format or dirty state')
  input(editor, 'edited')
  key('Escape')
  await pause()
  assert(all('[role=dialog]').length === 2, 'missing discard confirmation')
  key('s', { metaKey: true })
  assert(calls.saves.length === 1, 'background save during confirmation')
  key('Escape')
  await pause()
  assert(all('[role=dialog]').length === 1 && editor.value === 'edited', 'cancel discard')
  await render('file', { target: { ...file, remote: { hostAlias: 'Gateway', endpoint: 'host' } } })
  assert(get('textarea').readOnly && !button('保存') && !button('外部打开'), 'remote access controls')
  key('s', { metaKey: true })
  assert(calls.saves.length === 1, 'remote saved')
  layout()
}

async function hostChecks() {
  await show('host')
  const alias = get('#he-alias')
  const form = alias.form
  input(alias, 'Gateway')
  flushSync(() => form.requestSubmit())
  assert(!calls.hosts.length && alias.getAttribute('aria-invalid') === 'true', 'duplicate name validation')
  input(alias, 'Test')
  input(get('[data-field-key^=addr-host-]'), 'one.example.invalid')
  input(get('[data-field-key^=acc-user-]'), 'tester')
  click(button('添加地址'))
  const addresses = all('[data-field-key^=addr-host-]')
  assert(addresses.length === 2 && !calls.hosts.length, 'address addition submitted form')
  input(addresses[1], 'two.example.invalid')
  click(button('设为默认地址'))
  const auth = button('认证方式')
  auth.focus()
  key('ArrowDown')
  key('End')
  key('Enter')
  const privateKey = all('textarea').find(item => item.getAttribute('aria-label') === translate('私钥内容'))
  assert(privateKey && getComputedStyle(privateKey).webkitTextSecurity === 'disc', 'masked key editor')
  input(privateKey, 'sample only')
  layout()
  click(button('显示私钥内容'))
  assert(getComputedStyle(privateKey).webkitTextSecurity === 'none', 'key reveal')
  auth.focus()
  key('ArrowDown')
  key('Home')
  key('Enter')
  assert(!privateKey.isConnected && get('input[type=password]'), 'switched back to password')
  flushSync(() => form.requestSubmit())
  await pause()
  const saved = calls.hosts[0]?.[1]
  assert(calls.hosts.length === 1 && saved.alias === 'Test' && saved.hostname === 'two.example.invalid' &&
    saved.username === 'tester' && saved.addresses[1].isDefault && !saved.accounts[0].privateKey, 'host submission')
  await show('jump')
  click(button('添加跳板链'))
  assert(get('[data-field-key^=jump-name-]') && calls.hosts.length === 1, 'add jump chain')
  layout()
  click(get('button[data-field-key^=jump-hops-]'))
  await pause()
  assert(all('[role=dialog]').length === 2, 'open jump host picker')
  key('Escape')
  await pause()
  assert(all('[role=dialog]').length === 1 && get('[data-field-key^=jump-name-]'), 'cancel jump host picker')
  key('Escape')
  await pause()
  assert(get('#he-alias') && calls.hosts.length === 1, 'jump chain back navigation')
}

async function editHostChecks() {
  const saves = []
  const edit = (onSave = async (id, draft) => saves.push([id, draft.alias])) =>
    render('host', { host: hosts[0], onSave, onClose: () => root.render(null) })
  await edit()
  input(get('#he-alias'), hosts[1].alias)
  click(button('完成'))
  await pause()
  assert(get('#he-alias')?.getAttribute('aria-invalid') === 'true', 'finish validates duplicate alias')
  click(button('关闭'))
  await pause()
  assert(!get('[role=dialog]') && !saves.length, 'dismiss duplicate alias without saving')

  await edit()
  input(get('#he-alias'), '')
  click(all('button').find(b => b.textContent.includes(translate('跳板链配置'))))
  key('Escape')
  await pause()
  assert(get('#he-alias'), 'return from jump chains with invalid host')
  key('Escape')
  await pause()
  assert(!get('[role=dialog]') && !saves.length, 'escape invalid host without saving')

  await edit()
  input(get('[data-field-key^=addr-host-]'), '')
  flushSync(() => get('[role=dialog]').parentElement.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  await pause()
  assert(!get('[role=dialog]') && !saves.length, 'backdrop dismisses invalid address without saving')

  await edit()
  input(get('#he-alias'), 'New gateway')
  click(button('关闭'))
  await pause()
  assert(!get('[role=dialog]') && saves.length === 1 && saves[0][0] === hosts[0].id && saves[0][1] === 'New gateway',
    'dismiss flushes valid edits')

  await edit(async () => { throw Error('Save failed') })
  input(get('#he-alias'), 'Unsaved gateway')
  click(button('关闭'))
  await pause()
  assert(button('放弃并关闭'), 'offer discard after failed save')
  key('Escape')
  await pause()
  assert(get('#he-alias')?.value === 'Unsaved gateway' && !button('放弃并关闭'), 'cancel keeps failed edit')
  click(button('关闭'))
  await pause()
  click(button('放弃并关闭'))
  await pause()
  assert(!get('[role=dialog]'), 'dismiss after failed save')
}

async function viewChecks() {
  await show('assets')
  const row = get('[data-host-id=host-2]')
  flushSync(() => row.dispatchEvent(new MouseEvent('contextmenu', {
    clientX: innerWidth - 5, clientY: innerHeight - 5, bubbles: true, cancelable: true
  })))
  for (const label of ['移动到目录', '复制']) {
    click(button(label))
    const menus = all('[role=menu]')
    assert(menus.length === 2, 'submenu unavailable')
    for (const menu of menus) {
      const { left, top, right, bottom } = menu.getBoundingClientRect()
      assert(left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight,
        'menu outside viewport ' + [left, top, right, bottom])
    }
    const submenu = menus[1]
    const { left, top } = submenu.getBoundingClientRect()
    assert(submenu.contains(document.elementFromPoint(left + 12, top + 12)), 'submenu clipped')
  }
  key('Escape')
  assert(!get('[role=menu]'), 'menu dismissal')
  const transfer = new DataTransfer()
  drag(row, 'dragstart', transfer)
  const folder = get('main button[aria-expanded=true]')
  drag(folder, 'dragover', transfer)
  drag(folder, 'drop', transfer)
  await pause()
  assert(calls.moves.length === 1 && calls.moves[0][0].join() === 'host-2' &&
    calls.moves[0][1] === 'folder-prod', 'move into folder')
  click(button('新目录'))
  const name = get('#new-folder-name')
  input(name, 'Production')
  flushSync(() => name.form.requestSubmit())
  assert(name.getAttribute('aria-invalid') === 'true', 'folder name duplicate')
  click(button('取消'))
  input(get('#assets-host-search'), 'worker')
  assert(all('[data-host-id]').length === 1, 'search filter')
  await show('audit')
  assert(all('code').length === 20 && !calls.outputs.length, 'initial audit window')
  click(all('button').find(item => item.textContent.includes(translate('显示更多'))))
  assert(all('code').length === 22, 'audit render step')
  click(get('button[aria-expanded=false]'))
  await pause()
  assert(calls.outputs.length === 1 && get('pre.ui-code')?.textContent === 'Disk 53%', 'lazy output')
  click(get('input[value=host]'))
  input(get('#full-audit-search'), '  DISK ')
  await pause(185)
  assert(calls.queries.at(-1).query === 'disk', 'normalized audit query')
  layout()
  await show('assets')
  assert(get('#assets-host-search').value === 'worker', 'lost host filter')
  await show('audit')
  assert(get('input[value=host]').checked && get('#full-audit-search').value === '  DISK ', 'lost grouping or query')
}

await inViewport(async () => {
  html.dataset.reduceMotion = 'true'
  html.dataset.theme = viewportWidth < 600 ? 'dark' : 'light'
  html.lang = viewportWidth < 600 ? 'en-US' : 'zh-CN'
  html.dataset.fontSize = viewportWidth < 600 ? 'large' : 'standard'
  setLanguage(html.lang)
  if (preview) return show(preview)
  for (const language of ['en-US', 'zh-CN']) {
    html.lang = language
    setLanguage(language)
    for (const scale of ['large', 'standard', 'small']) {
      html.dataset.fontSize = scale
      for (const name of ['host', 'jump', 'file', 'export', 'import', 'assets', 'audit']) {
        await show(name)
      }
    }
  }
  html.dataset.fontSize = 'large'
  html.lang = viewportWidth < 600 ? 'en-US' : 'zh-CN'
  setLanguage(html.lang)
  await transferChecks()
  await fileChecks()
  await hostChecks()
  await editHostChecks()
  await viewChecks()
}, () => scenario)
