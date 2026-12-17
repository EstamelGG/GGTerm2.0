import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { app, clipboard, webContents, type BrowserWindow, type NativeImage, type WebContents } from 'electron'
import { IPC_CHANNELS, type BrowserRegisterViewInput, type BrowserRegisterViewResult } from '@shared/ipc'

export interface BrowserPageInfo {
  ok: boolean
  tabId?: string
  url?: string
  title?: string
  error?: string
}

export interface BrowserElementSummary {
  ref: string
  tag: string
  role?: string
  type?: string
  text: string
  placeholder?: string
  value?: string
  href?: string
  disabled?: boolean
}

export interface BrowserInspectResult extends BrowserPageInfo {
  viewport?: { width: number; height: number; scrollX: number; scrollY: number }
  text?: string
  elements?: BrowserElementSummary[]
}

export interface BrowserActionResult extends BrowserPageInfo {
  summary?: string
  matched?: string
}

export interface BrowserScreenshotResult extends BrowserPageInfo {
  path?: string
  width?: number
  height?: number
  bytes?: number
  imageBase64?: string
  summary?: string
}

interface ViewEntry {
  tabId: string
  webContentsId: number
}

interface PendingOpen {
  requestId: string
  url: string
  resolve: (webContents: WebContents) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const OPEN_TAB_TIMEOUT_MS = 12_000
const NAVIGATION_TIMEOUT_MS = 20_000
const MAX_INSPECT_TEXT_CHARS = 8_000
const MAX_INSPECT_ELEMENTS = 120
const MAX_SCREENSHOT_WIDTH = 1280

const PAGE_HELPERS = String.raw`
(() => {
  const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const cssEscape = (value) => {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  };
  const resolveTarget = (input) => {
    if (!input) return null;
    if (input.ref) {
      const byRef = document.querySelector('[data-ggterm-ref="' + cssEscape(input.ref) + '"]');
      if (byRef) return byRef;
    }
    if (input.selector) {
      try {
        const bySelector = document.querySelector(input.selector);
        if (bySelector) return bySelector;
      } catch {}
    }
    const needle = normalizeText(input.text || '').toLowerCase();
    if (needle) {
      const selectors = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"],[onclick],label';
      const candidates = Array.from(document.querySelectorAll(selectors)).filter(isVisible);
      for (const el of candidates) {
        const label = normalizeText(
          el.innerText ||
            el.value ||
            el.getAttribute('aria-label') ||
            el.getAttribute('title') ||
            el.getAttribute('placeholder') ||
            el.getAttribute('name')
        ).toLowerCase();
        if (label.includes(needle)) return el;
      }
      const all = Array.from(document.querySelectorAll('body *'))
        .filter(isVisible)
        .filter((el) => normalizeText(el.innerText || '').toLowerCase().includes(needle));
      all.sort((a, b) => normalizeText(a.innerText || '').length - normalizeText(b.innerText || '').length);
      if (all[0]) return all[0];
    }
    if (input.activate === 'focused') return document.activeElement;
    return null;
  };
  const describe = (el) => {
    if (!el || !(el instanceof Element)) return '';
    const text = normalizeText(
      el.innerText ||
        el.value ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('name') ||
        el.tagName.toLowerCase()
    );
    return text.slice(0, 160);
  };
  return { normalizeText, isVisible, resolveTarget, describe };
})()
`

function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(trimmed)
  ) {
    return `http://${trimmed}`
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+((:\d+)?)(\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`
  }
  return null
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function readClipboardText(): Promise<string> {
  try {
    return await clipboard.readText()
  } catch {
    return ''
  }
}

function normalizeModifiers(modifiers?: string[]): Array<'control' | 'shift' | 'alt' | 'meta'> {
  const result = new Set<'control' | 'shift' | 'alt' | 'meta'>()
  for (const raw of modifiers ?? []) {
    const key = raw.trim().toLowerCase()
    if (key === 'ctrl' || key === 'control') result.add('control')
    else if (key === 'shift') result.add('shift')
    else if (key === 'alt' || key === 'option') result.add('alt')
    else if (key === 'meta' || key === 'cmd' || key === 'command' || key === 'win') result.add('meta')
  }
  return Array.from(result)
}

function mapKeyCode(key: string): string {
  const normalized = key.trim()
  const map: Record<string, string> = {
    ArrowUp: 'Up',
    Up: 'Up',
    ArrowDown: 'Down',
    Down: 'Down',
    ArrowLeft: 'Left',
    Left: 'Left',
    ArrowRight: 'Right',
    Right: 'Right',
    Enter: 'Return',
    Return: 'Return',
    Escape: 'Escape',
    Esc: 'Escape',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Space: 'Space',
    ' ': 'Space'
  }
  if (map[normalized]) return map[normalized]!
  if (normalized.length === 1) return normalized.toUpperCase()
  return normalized
}

export class BrowserController {
  private readonly views = new Map<string, ViewEntry>()
  private activeTabId: string | null = null
  private pendingOpen: PendingOpen | null = null
  private openViewPromise: Promise<WebContents> | null = null

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  registerView(input: BrowserRegisterViewInput): BrowserRegisterViewResult {
    const contents = webContents.fromId(input.webContentsId)
    if (!contents || contents.isDestroyed()) {
      return { ok: false, error: '网页视图已失效' }
    }

    this.views.set(input.tabId, { tabId: input.tabId, webContentsId: input.webContentsId })
    this.activeTabId = input.tabId
    this.attachWindowOpenHandler(contents)

    const pending = this.pendingOpen
    if (pending) {
      this.pendingOpen = null
      clearTimeout(pending.timer)
      pending.resolve(contents)
    }
    return { ok: true }
  }

  unregisterView(tabId: string): void {
    this.views.delete(tabId)
    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.views.keys())
      this.activeTabId = remaining.length > 0 ? remaining[remaining.length - 1]! : null
    }
  }

  activateView(tabId: string): void {
    if (this.views.has(tabId)) this.activeTabId = tabId
  }

  private attachWindowOpenHandler(contents: WebContents): void {
    try {
      contents.setWindowOpenHandler(({ url }) => {
        const normalized = normalizeBrowserUrl(url)
        if (normalized) void contents.loadURL(normalized).catch(() => {})
        return { action: 'deny' }
      })
    } catch {
      // Guest webContents may already be attached or destroyed.
    }
  }

  private getActiveWebContents(): WebContents | null {
    if (this.activeTabId) {
      const entry = this.views.get(this.activeTabId)
      if (entry) {
        const contents = webContents.fromId(entry.webContentsId)
        if (contents && !contents.isDestroyed()) return contents
        this.views.delete(entry.tabId)
      }
    }
    for (const entry of Array.from(this.views.values()).reverse()) {
      const contents = webContents.fromId(entry.webContentsId)
      if (contents && !contents.isDestroyed()) {
        this.activeTabId = entry.tabId
        return contents
      }
      this.views.delete(entry.tabId)
    }
    return null
  }

  private requestRendererOpenTab(url: string): Promise<WebContents> {
    if (this.openViewPromise) return this.openViewPromise

    const win = this.getWindow()
    if (!win || win.isDestroyed()) {
      return Promise.reject(new Error('主窗口不可用，无法打开内嵌网页'))
    }

    this.openViewPromise = new Promise<WebContents>((resolve, reject) => {
      const requestId = randomUUID().slice(0, 8)
      const timer = setTimeout(() => {
        if (this.pendingOpen?.requestId === requestId) {
          this.pendingOpen = null
        }
        reject(new Error('打开内嵌网页超时，请确认右侧观察台可以显示网页标签'))
      }, OPEN_TAB_TIMEOUT_MS)

      this.pendingOpen = { requestId, url, resolve, reject, timer }
      win.webContents.send(IPC_CHANNELS.BROWSER_OPEN_REQUEST, { requestId, url })
    }).finally(() => {
      this.openViewPromise = null
    })

    return this.openViewPromise
  }

  private async ensureWebContents(initialUrl = 'about:blank'): Promise<WebContents> {
    const existing = this.getActiveWebContents()
    if (existing) return existing
    return this.requestRendererOpenTab(initialUrl)
  }

  private async getPageInfo(
    contents: WebContents
  ): Promise<Omit<BrowserPageInfo, 'ok'>> {
    const entry = this.views.get(this.activeTabId ?? '')
    return {
      tabId: entry?.tabId ?? this.activeTabId ?? undefined,
      url: contents.getURL(),
      title: contents.getTitle()
    }
  }

  private async waitForNavigation(contents: WebContents, start: () => void): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        contents.removeListener('did-finish-load', onFinish)
        contents.removeListener('did-fail-load', onFail)
        if (error) reject(error)
        else resolve()
      }
      const onFinish = () => finish()
      const onFail = (
        _event: Electron.Event,
        errorCode: number,
        errorDescription: string,
        validatedURL: string,
        isMainFrame: boolean
      ) => {
        if (!isMainFrame || errorCode === -3) return
        finish(new Error(`页面加载失败：${errorDescription || `错误 ${errorCode}`} (${validatedURL})`))
      }
      const timer = setTimeout(
        () => finish(new Error('页面加载超时')),
        NAVIGATION_TIMEOUT_MS
      )
      contents.once('did-finish-load', onFinish)
      contents.on('did-fail-load', onFail)
      try {
        start()
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async open(rawUrl: string): Promise<BrowserPageInfo> {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return { ok: false, error: `无效的网址：${rawUrl}` }

    let contents = this.getActiveWebContents()
    if (!contents) {
      contents = await this.requestRendererOpenTab(url)
      if (contents.getURL() !== url) {
        await this.loadUrlOn(contents, url)
      } else if (contents.isLoading()) {
        await this.waitForNavigation(contents, () => {}).catch(() => {})
      }
    } else {
      await this.loadUrlOn(contents, url)
    }
    return { ok: true, ...(await this.getPageInfo(contents)) }
  }

  async navigate(rawUrl: string): Promise<BrowserPageInfo> {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return { ok: false, error: `无效的网址：${rawUrl}` }
    try {
      const contents = await this.ensureWebContents(url)
      await this.loadUrlOn(contents, url)
      return { ok: true, ...(await this.getPageInfo(contents)) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async loadUrlOn(contents: WebContents, url: string): Promise<void> {
    try {
      await withTimeout(contents.loadURL(url), NAVIGATION_TIMEOUT_MS, '页面加载超时')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/ERR_ABORTED|-3/.test(message)) throw error
    }
  }

  async history(action: 'back' | 'forward' | 'reload'): Promise<BrowserPageInfo> {
    try {
      const contents = await this.ensureWebContents()
      if (action === 'back') {
        if (!contents.navigationHistory.canGoBack()) {
          return { ok: false, error: '当前网页没有可后退的历史记录' }
        }
        await this.waitForNavigation(contents, () => contents.navigationHistory.goBack())
      } else if (action === 'forward') {
        if (!contents.navigationHistory.canGoForward()) {
          return { ok: false, error: '当前网页没有可前进的历史记录' }
        }
        await this.waitForNavigation(contents, () => contents.navigationHistory.goForward())
      } else {
        await this.waitForNavigation(contents, () => contents.reload())
      }
      return { ok: true, ...(await this.getPageInfo(contents)) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async inspect(options?: {
    includeText?: boolean
    maxElements?: number
  }): Promise<BrowserInspectResult> {
    try {
      const contents = await this.ensureWebContents()
      const maxElements = Math.max(
        1,
        Math.min(MAX_INSPECT_ELEMENTS, options?.maxElements ?? 80)
      )
      const script = String.raw`
        (() => {
          const helpers = ${PAGE_HELPERS};
          const selectors = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"],[onclick],label';
          const nodes = Array.from(document.querySelectorAll(selectors)).filter(helpers.isVisible);
          const elements = [];
          for (let i = 0; i < nodes.length && elements.length < ${maxElements}; i += 1) {
            const el = nodes[i];
            const ref = 'e' + (elements.length + 1);
            el.setAttribute('data-ggterm-ref', ref);
            const tag = el.tagName.toLowerCase();
            elements.push({
              ref,
              tag,
              role: el.getAttribute('role') || undefined,
              type: el.getAttribute('type') || undefined,
              text: helpers.describe(el),
              placeholder: el.getAttribute('placeholder') || undefined,
              value: 'value' in el ? String(el.value || '').slice(0, 200) : undefined,
              href: el.getAttribute('href') || undefined,
              disabled: 'disabled' in el ? Boolean(el.disabled) : undefined
            });
          }
          const bodyText = ${options?.includeText === false ? "''" : "(document.body && document.body.innerText) || ''"};
          return {
            url: location.href,
            title: document.title,
            viewport: {
              width: window.innerWidth,
              height: window.innerHeight,
              scrollX: window.scrollX,
              scrollY: window.scrollY
            },
            text: bodyText.slice(0, ${MAX_INSPECT_TEXT_CHARS}),
            elements
          };
        })()
      `
      const data = (await contents.executeJavaScript(script, true)) as {
        url: string
        title: string
        viewport: { width: number; height: number; scrollX: number; scrollY: number }
        text: string
        elements: BrowserElementSummary[]
      }
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        url: data.url,
        title: data.title,
        viewport: data.viewport,
        text: data.text,
        elements: data.elements
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async click(input: {
    ref?: string
    selector?: string
    text?: string
    button?: 'left' | 'right' | 'middle'
    clickCount?: number
  }): Promise<BrowserActionResult> {
    try {
      const contents = await this.ensureWebContents()
      const payload = JSON.stringify({
        ref: input.ref,
        selector: input.selector,
        text: input.text
      })
      const script = String.raw`
        (() => {
          const helpers = ${PAGE_HELPERS};
          const target = helpers.resolveTarget(${payload});
          if (!target) return { ok: false };
          target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const rect = target.getBoundingClientRect();
          const label = helpers.describe(target);
          const tag = target.tagName.toLowerCase();
          const href = target.getAttribute && target.getAttribute('href');
          const anchorTarget = target.getAttribute && target.getAttribute('target');
          return {
            ok: rect.width > 0 && rect.height > 0,
            rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
            label,
            tag,
            href,
            anchorTarget
          };
        })()
      `
      const resolved = (await contents.executeJavaScript(script, true)) as {
        ok: boolean
        rect?: { x: number; y: number; width: number; height: number }
        label?: string
        tag?: string
        href?: string | null
        anchorTarget?: string | null
      }
      if (!resolved.ok || !resolved.rect) {
        return {
          ok: false,
          error: '未找到可点击的元素，请先调用 browser_inspect 查看页面元素引用'
        }
      }

      if (resolved.href && resolved.anchorTarget === '_blank') {
        const nextUrl = normalizeBrowserUrl(resolved.href)
        if (nextUrl) {
          await this.loadUrlOn(contents, nextUrl)
          await delay(180)
          return {
            ok: true,
            ...(await this.getPageInfo(contents)),
            matched: resolved.label,
            summary: `已点击并打开 ${nextUrl}`
          }
        }
      }

      const x = Math.round(resolved.rect.x + resolved.rect.width / 2)
      const y = Math.round(resolved.rect.y + resolved.rect.height / 2)
      const button = input.button ?? 'left'
      const clickCount = Math.max(1, Math.min(3, input.clickCount ?? 1))
      contents.sendInputEvent({ type: 'mouseMove', x, y })
      for (let i = 1; i <= clickCount; i += 1) {
        contents.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: i })
        contents.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: i })
      }
      await delay(clickCount > 1 ? 260 : 180)
      if (contents.isLoading()) {
        await this.waitForNavigation(contents, () => {}).catch(() => {})
      }
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        matched: resolved.label,
        summary: `已点击${resolved.label ? `「${resolved.label}」` : '页面元素'}`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async typeText(input: {
    ref?: string
    selector?: string
    text: string
    clear?: boolean
    pressEnter?: boolean
  }): Promise<BrowserActionResult> {
    try {
      const contents = await this.ensureWebContents()
      const payload = JSON.stringify({ ref: input.ref, selector: input.selector })
      const script = String.raw`
        (() => {
          const helpers = ${PAGE_HELPERS};
          const target = helpers.resolveTarget(${payload});
          if (!target) return { ok: false };
          target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          if (typeof target.focus === 'function') target.focus();
          if (${
            input.clear
              ? 'true'
              : 'false'
          } && typeof target.select === 'function') {
            target.select();
          } else if (typeof target.setSelectionRange === 'function' && 'value' in target) {
            const len = String(target.value || '').length;
            try { target.setSelectionRange(len, len); } catch {}
          } else if (target.isContentEditable) {
            const selection = window.getSelection();
            if (selection) {
              selection.selectAllChildren(target);
              if (!${
                input.clear ? 'true' : 'false'
              }) selection.collapseToEnd();
            }
          }
          return { ok: true, label: helpers.describe(target) };
        })()
      `
      const resolved = (await contents.executeJavaScript(script, true)) as {
        ok: boolean
        label?: string
      }
      if (!resolved.ok) {
        return {
          ok: false,
          error: '未找到可输入的页面元素，请先调用 browser_inspect 查看页面元素引用'
        }
      }

      if (input.clear) {
        const selectAllModifier = process.platform === 'darwin' ? 'meta' : 'control'
        contents.sendInputEvent({
          type: 'keyDown',
          keyCode: 'A',
          modifiers: [selectAllModifier]
        })
        contents.sendInputEvent({
          type: 'keyUp',
          keyCode: 'A',
          modifiers: [selectAllModifier]
        })
        await delay(40)
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' })
        await delay(40)
      }

      if (input.text) {
        await contents.insertText(input.text)
      }
      if (input.pressEnter) {
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
      }
      await delay(180)
      if (contents.isLoading()) {
        await this.waitForNavigation(contents, () => {}).catch(() => {})
      }
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        matched: resolved.label,
        summary: `已向${resolved.label ? `「${resolved.label}」` : '页面元素'}输入 ${input.text.length} 个字符`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async pressKey(input: {
    key: string
    modifiers?: string[]
    repeat?: number
  }): Promise<BrowserActionResult> {
    try {
      const contents = await this.ensureWebContents()
      const modifiers = normalizeModifiers(input.modifiers)
      const keyCode = mapKeyCode(input.key)
      const repeat = Math.max(1, Math.min(50, input.repeat ?? 1))
      for (let i = 0; i < repeat; i += 1) {
        contents.sendInputEvent({
          type: 'keyDown',
          keyCode,
          ...(modifiers.length > 0 ? { modifiers } : {})
        })
        contents.sendInputEvent({
          type: 'keyUp',
          keyCode,
          ...(modifiers.length > 0 ? { modifiers } : {})
        })
        await delay(35)
      }
      await delay(120)
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        summary: `已发送按键 ${input.key}${modifiers.length ? `（${modifiers.join('+')}）` : ''}`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async copy(): Promise<BrowserActionResult & { text?: string }> {
    try {
      const contents = await this.ensureWebContents()
      let selected = ''
      try {
        selected = String(
          await contents.executeJavaScript(
            'String(window.getSelection ? window.getSelection().toString() : "")',
            true
          )
        )
      } catch {
        selected = ''
      }
      contents.copy()
      if (selected) {
        await delay(30)
      } else {
        await delay(50)
        selected = await readClipboardText()
      }
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        text: selected,
        summary: `已复制 ${selected.length} 个字符`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async paste(input: {
    text?: string
    ref?: string
    selector?: string
    pressEnter?: boolean
  }): Promise<BrowserActionResult> {
    try {
      const contents = await this.ensureWebContents()
      if (input.ref || input.selector) {
        const payload = JSON.stringify({ ref: input.ref, selector: input.selector })
        await contents.executeJavaScript(
          String.raw`
            (() => {
              const helpers = ${PAGE_HELPERS};
              const target = helpers.resolveTarget(${payload});
              if (!target) return false;
              if (typeof target.focus === 'function') target.focus();
              return true;
            })()
          `,
          true
        )
      }
      if (input.text !== undefined) {
        await clipboard.writeText(input.text)
      }
      contents.paste()
      await delay(120)
      if (input.pressEnter) {
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
        await delay(180)
      }
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        summary: '已粘贴剪贴板内容'
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async scroll(input: {
    direction: 'up' | 'down' | 'left' | 'right'
    amount?: number
  }): Promise<BrowserActionResult> {
    try {
      const contents = await this.ensureWebContents()
      const amount = Math.max(20, Math.min(5000, input.amount ?? 600))
      const dx = input.direction === 'left' ? -amount : input.direction === 'right' ? amount : 0
      const dy = input.direction === 'up' ? -amount : input.direction === 'down' ? amount : 0
      await contents.executeJavaScript(
        `window.scrollBy({ left: ${dx}, top: ${dy}, behavior: 'instant' })`,
        true
      )
      await delay(80)
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        summary: `已向${input.direction}滚动 ${amount}px`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async waitFor(input: {
    text?: string
    selector?: string
    timeoutMs?: number
  }): Promise<BrowserActionResult> {
    try {
      const contents = await this.ensureWebContents()
      const timeout = Math.max(100, Math.min(30_000, input.timeoutMs ?? 5000))
      const started = Date.now()
      if (!input.text && !input.selector) {
        await delay(Math.min(timeout, 2000))
        return {
          ok: true,
          ...(await this.getPageInfo(contents)),
          summary: `已等待 ${Math.min(timeout, 2000)}ms`
        }
      }
      const payload = JSON.stringify({
        text: input.text,
        selector: input.selector
      })
      const script = String.raw`
        (() => {
          const input = ${payload};
          if (input.selector) {
            try {
              if (document.querySelector(input.selector)) return true;
            } catch {}
          }
          if (input.text) {
            const needle = String(input.text).toLowerCase();
            const body = (document.body && document.body.innerText) || '';
            if (body.toLowerCase().includes(needle)) return true;
          }
          return false;
        })()
      `
      while (Date.now() - started < timeout) {
        if (await contents.executeJavaScript(script, true)) {
          return {
            ok: true,
            ...(await this.getPageInfo(contents)),
            summary: `等待条件已满足（${Date.now() - started}ms）`
          }
        }
        await delay(220)
      }
      return {
        ok: false,
        ...(await this.getPageInfo(contents)),
        error: `等待条件超时（${timeout}ms）`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async screenshot(): Promise<BrowserScreenshotResult> {
    try {
      const contents = await this.ensureWebContents()
      let image: NativeImage = await contents.capturePage()
      const originalSize = image.getSize()
      if (originalSize.width > MAX_SCREENSHOT_WIDTH) {
        image = image.resize({ width: MAX_SCREENSHOT_WIDTH })
      }
      const png = image.toPNG()
      const outputDir = path.join(app.getPath('temp'), 'ggterm-browser-screenshots')
      await fs.mkdir(outputDir, { recursive: true })
      const filePath = path.join(outputDir, `shot-${Date.now()}.png`)
      await fs.writeFile(filePath, png)
      const size = image.getSize()
      const page = await this.getPageInfo(contents)
      return {
        ...page,
        ok: true,
        path: filePath,
        width: size.width,
        height: size.height,
        bytes: png.length,
        imageBase64: png.toString('base64'),
        summary: `截图已保存：${filePath}（${size.width}x${size.height}）`
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
}
