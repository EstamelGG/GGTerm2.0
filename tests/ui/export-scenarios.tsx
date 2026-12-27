import { inViewport, viewportWidth as width } from './viewport'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { setLanguage } from '@shared/i18n'
import '@renderer/styles/app.css'
import { ThreadExportDialog } from '@renderer/components/ThreadExportDialog'

const root = createRoot(document.getElementById('root')!)
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const check = (ok: boolean, message: string) => { if (!ok) throw Error(message) }
const tick = () => new Promise(resolve => setTimeout(resolve, 40))
const click = (selector: string) => flushSync(() => get(selector).click())
const actions: string[] = []
const submit = 'button[type=submit]'
const share = 'input[value=share]'
const diag = 'input[value=diagnostic]'
let finish: (value: { ok: boolean; error?: string; canceled?: boolean }) => void
const bridge = {
  exportThread: (id: string, mode = 'share') => {
    actions.push(id + '-' + mode)
    return new Promise<{ ok: boolean }>(resolve => { finish = resolve })
  },
  cancelThreadExport: async (id: string) => {
    actions.push('cancel-' + id)
    finish({ ok: false, canceled: true })
    return true
  }
}

const preview = new URLSearchParams(location.search).get('preview')
const html = document.documentElement
const narrow = width < 600
html.dataset.theme = narrow ? 'dark' : 'light'
html.dataset.fontSize = narrow ? 'large' : 'standard'
async function run() {
  for (const language of ['zh-CN', 'en-US'] as const) {
    if (preview && language !== (narrow ? 'en-US' : 'zh-CN')) continue
    setLanguage(language)
    const show = () => flushSync(() => root.render(
      <ThreadExportDialog
        threadId="scope" title={preview ? (narrow ? 'Database migration' : '数据库迁移') : '中文线程'.repeat(45)} bridge={bridge}
        onClose={() => root.render(null)}
      />
    ))
    show()
    check(document.activeElement === get(share) && get(share).matches(':checked'), 'share must be focused and checked')
    const dialog = get('[role=dialog]')
    check(dialog.scrollWidth <= dialog.clientWidth, 'dialog overflow')
    const bounds = dialog.getBoundingClientRect()
    check(bounds.left >= 0 && bounds.right <= innerWidth, 'overlay outside viewport')
    const action = get(submit).getBoundingClientRect()
    check(action.right <= bounds.right && action.bottom <= bounds.bottom, 'submit clipped')
    if (preview) {
      if (preview === 'export-diagnostic') click(diag)
      break
    }
    click(submit)
    click(submit)
    check(actions.join() === 'scope-share' && get(diag).matches(':disabled'), 'busy guard')
    finish({ ok: false, error: 'retry' })
    await tick()
    check(get('[role=alert]')?.textContent === 'retry', 'export failure needs visible feedback')
    click(diag)
    check(dialog.innerText.includes(language === 'zh-CN' ? '未经加密' : 'unencrypted'), 'diagnostic disclosure')
    click(submit)
    check(actions.at(-1) === 'scope-diagnostic', 'explicit diagnostic choice')
    click('button[type=button]:not([aria-label])')
    await tick()
    check(actions.at(-1) === 'cancel-scope' && !get('[role=dialog]'), 'cancel and dismiss')
    show()
    check(get(share).matches(':checked'), 'reset selection')
    click(submit)
    finish({ ok: true })
    await tick()
    check(!get('[role=dialog]'), 'close after successful export')
    actions.length = 0
  }
}

await inViewport(run)
