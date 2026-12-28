import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  BrowserWindow,
  clipboard,
  nativeImage,
  webContents,
  type NativeImage,
  type WebContents
} from 'electron'
import { errorMessage } from '@shared/error-message'
import { isCertificateErrorMessage, normalizeBrowserUrl } from '@shared/browser-url'
import { getCertificateTrustHost } from '@shared/certificate-trust'
import {
  IPC_CHANNELS,
  type BrowserAgentControlState,
  type BrowserRegisterViewInput,
  type BrowserRegisterViewResult
} from '@shared/ipc'
import { getScreenshotResourceDir } from '../local/resource-library'
import {
  showAgentCursor,
  type AgentCursorRect,
  type AgentCursorUpdate
} from './virtual-cursor'
import {
  assignMissingAccessibilityRefs,
  buildAccessibilitySnapshot,
  isInteractiveAccessibilityNode,
  type CdpAccessibilityNode
} from './accessibility-snapshot'

export interface BrowserPageInfo {
  ok: boolean
  tabId?: string
  url?: string
  title?: string
  error?: string
}

export interface BrowserPageSnapshot {
  tabId: string
  url: string
  title: string
  active: boolean
  agentActive?: boolean
  openerTabId?: string
  popupVisible?: boolean
}

export interface BrowserElementSummary {
  ref: string
  tag: string
  role?: string
  type?: string
  name?: string
  text: string
  placeholder?: string
  value?: string
  href?: string
  disabled?: boolean
  visible?: boolean
  checked?: boolean
  selected?: boolean
}

export interface BrowserViewportInfo {
  width: number
  height: number
  scrollX: number
  scrollY: number
  scrollWidth: number
  scrollHeight: number
  canScrollUp: boolean
  canScrollDown: boolean
}

export interface BrowserInspectResult extends BrowserPageInfo {
  viewport?: BrowserViewportInfo
  snapshot?: string
  text?: string
  elements?: BrowserElementSummary[]
  totalElements?: number
  truncatedElements?: boolean
  scopedSelector?: string
  filter?: string
}

export interface BrowserQueryElement {
  index: number
  tag: string
  id?: string
  className?: string
  role?: string
  ref?: string
  text: string
  visible: boolean
  attributes?: Record<string, string | null>
  rect?: { x: number; y: number; width: number; height: number }
  styles?: Record<string, string>
}

export interface BrowserQueryResult extends BrowserPageInfo {
  selector?: string
  totalMatched?: number
  elements?: BrowserQueryElement[]
  summary?: string
}

export interface BrowserEvalResult extends BrowserPageInfo {
  value?: unknown
  formatted?: string
  truncated?: boolean
  summary?: string
}

export interface BrowserActionResult extends BrowserPageInfo {
  popupTabId?: string
  summary?: string
  matched?: string
  viewport?: BrowserViewportInfo
}

export interface BrowserTargetMetadata {
  tag: string
  role?: string
  type?: string
  label: string
  href?: string
  ariaExpanded?: string
  isBenignNavigation: boolean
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
  sessionKey?: string
}

interface PendingOpen {
  requestId: string
  url: string
  ownerKey?: string
  resolve: (opened: { tabId: string; contents: WebContents }) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface PendingAgentControl {
  ownerKey?: string
  state: BrowserAgentControlState
}

export function browserOwnerKeyForThread(threadId: string): string {
  return `thread:${threadId}`
}

export function browserOwnerKeyForSubAgent(threadId: string, runId: string): string {
  return `thread:${threadId}:sub:${runId}`
}

function sessionKeyFromBrowserOwnerKey(ownerKey: string): string | null {
  if (!ownerKey.startsWith('thread:')) return null
  const rest = ownerKey.slice('thread:'.length)
  const subIndex = rest.indexOf(':sub:')
  const sessionKey = subIndex >= 0 ? rest.slice(0, subIndex) : rest
  return sessionKey || null
}

const OPEN_TAB_TIMEOUT_MS = 12_000
const NAVIGATION_TIMEOUT_MS = 25_000
const DOM_READY_SETTLE_MS = 350
const MAX_INSPECT_TEXT_CHARS = 6_000
const MAX_SCOPED_INSPECT_TEXT_CHARS = 12_000
const MAX_INSPECT_ELEMENTS = 160
const MAX_QUERY_ELEMENTS = 50
const MAX_EVAL_RESULT_CHARS = 16_000
const MAX_SCREENSHOT_WIDTH = 1280
const CDP_DESCRIBE_CONCURRENCY = 16
const MAX_CDP_DESCRIBE_NODES = 180

function isBlankUrl(url: string | undefined): boolean {
  const normalized = (url ?? '').trim().toLowerCase()
  return !normalized || normalized === 'about:blank'
}

function formatNavigationError(error: unknown): string {
  const message = errorMessage(error)
  if (isCertificateErrorMessage(message)) {
    return `HTTPS 证书不受信任：${message}。网页标签中已显示证书确认提示，请用户在界面点击「继续访问（不安全）」后重试。`
  }
  return message
}

function urlsRoughlyMatch(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false
  const normalize = (value: string) => {
    try {
      const url = new URL(value.trim())
      url.hash = ''
      return url.href.replace(/\/+$/, '')
    } catch {
      return value.trim().replace(/\/+$/, '')
    }
  }
  return normalize(left) === normalize(right)
}

const PAGE_RUNTIME_FACTORY = String.raw`
(() => {
  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="listbox"]',
    '[role="option"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="treeitem"]',
    '[role="slider"]',
    '[role="spinbutton"]',
    '[contenteditable="true"]',
    '[onclick]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');
  const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const collectRoots = (root) => {
    const roots = [root || document];
    const visited = new Set(roots);
    for (let i = 0; i < roots.length; i += 1) {
      const current = roots[i];
      if (!current || typeof current.querySelectorAll !== 'function') continue;
      let all;
      try {
        all = current.querySelectorAll('*');
      } catch {
        continue;
      }
      for (const el of all) {
        if (el.shadowRoot && !visited.has(el.shadowRoot)) {
          visited.add(el.shadowRoot);
          roots.push(el.shadowRoot);
        }
      }
    }
    return roots;
  };
  const querySelectorAllDeep = (selector, root) => {
    const base = root || document;
    const results = [];
    const seen = new Set();
    for (const scope of collectRoots(base)) {
      let matched;
      try {
        matched = scope.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of matched) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    }
    return results;
  };
  const querySelectorDeep = (selector, root) => {
    const base = root || document;
    try {
      const direct = base.querySelector(selector);
      if (direct) return direct;
    } catch {
      return null;
    }
    for (const scope of collectRoots(base)) {
      if (scope === base) continue;
      try {
        const found = scope.querySelector(selector);
        if (found) return found;
      } catch {}
    }
    return null;
  };
  const getViewport = () => {
    const docEl = document.documentElement;
    const body = document.body;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const scrollX = Math.round(window.scrollX || 0);
    const scrollY = Math.round(window.scrollY || 0);
    const scrollWidth = Math.max(docEl ? docEl.scrollWidth : 0, body ? body.scrollWidth : 0, width);
    const scrollHeight = Math.max(docEl ? docEl.scrollHeight : 0, body ? body.scrollHeight : 0, height);
    return {
      width,
      height,
      scrollX,
      scrollY,
      scrollWidth,
      scrollHeight,
      canScrollUp: scrollY > 4,
      canScrollDown: scrollY + height < scrollHeight - 4
    };
  };
  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const isDisabled = (el) => {
    if (!el || !(el instanceof Element)) return false;
    return Boolean(
      el.hasAttribute('disabled') ||
      el.getAttribute('aria-disabled') === 'true' ||
      ('disabled' in el && el.disabled === true)
    );
  };
  const actionability = (el, action) => {
    if (!el || !(el instanceof Element)) return { ok: false, reason: '页面元素不存在' };
    if (!isVisible(el)) return { ok: false, reason: '页面元素不可见' };
    if (isDisabled(el)) return { ok: false, reason: '页面元素已禁用' };
    if (action === 'type' && el.getAttribute('readonly') !== null) {
      return { ok: false, reason: '页面元素只读' };
    }
    const rect = el.getBoundingClientRect();
    return {
      ok: true,
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
    };
  };
  const cssEscape = (value) => {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  };
  const resolveTarget = (input) => {
    if (!input) return null;
    if (input.ref) {
      const byRef = querySelectorDeep('[data-ggterm-ref="' + cssEscape(input.ref) + '"]');
      if (byRef) return byRef;
    }
    if (input.selector) {
      const bySelector = querySelectorDeep(input.selector);
      if (bySelector) return bySelector;
    }
    const needle = normalizeText(input.text || '').toLowerCase();
    if (needle) {
      const candidates = querySelectorAllDeep(INTERACTIVE_SELECTOR).filter(isVisible);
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
    return null;
  };
  const clickElement = (target, button, clickCount) => {
    if (!target || !(target instanceof Element)) return false;
    const rect = target.getBoundingClientRect();
    const clientX = Math.round(rect.left + rect.width / 2);
    const clientY = Math.round(rect.top + rect.height / 2);
    if (button === 'left') {
      for (let index = 0; index < clickCount; index += 1) {
        const mouseInit = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX, clientY };
        try {
          if (typeof PointerEvent === 'function') {
            target.dispatchEvent(new PointerEvent('pointerdown', { ...mouseInit, pointerType: 'mouse', isPrimary: true }));
          }
        } catch {}
        target.dispatchEvent(new MouseEvent('mousedown', mouseInit));
        try {
          if (typeof PointerEvent === 'function') {
            target.dispatchEvent(new PointerEvent('pointerup', { ...mouseInit, buttons: 0, pointerType: 'mouse', isPrimary: true }));
          }
        } catch {}
        target.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
        target.click();
      }
      return true;
    }
    target.dispatchEvent(new MouseEvent(button === 'right' ? 'contextmenu' : 'auxclick', {
      bubbles: true,
      cancelable: true,
      button: button === 'right' ? 2 : 1,
      clientX,
      clientY
    }));
    return true;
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
  const accessibleName = (el) => {
    if (!el || !(el instanceof Element)) return '';
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ');
      if (normalizeText(text)) return normalizeText(text).slice(0, 160);
    }
    const aria = el.getAttribute('aria-label');
    if (aria) return normalizeText(aria).slice(0, 160);
    const id = el.getAttribute('id');
    if (id) {
      const label = document.querySelector('label[for="' + cssEscape(id) + '"]');
      if (label && normalizeText(label.innerText)) return normalizeText(label.innerText).slice(0, 160);
    }
    return describe(el);
  };
  const setValue = (el, value, clear) => {
    if (!el) return false;
    const text = String(value ?? '');
    if (el.isContentEditable) {
      el.textContent = (clear ? '' : String(el.textContent || '')) + text;
    } else if ('value' in el) {
      const next = (clear ? '' : String(el.value || '')) + text;
      const proto = Object.getPrototypeOf(el);
      const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(el, next);
      else el.value = next;
    } else {
      return false;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  const submitOrEnter = (el) => {
    if (el?.form && typeof el.form.requestSubmit === 'function') {
      el.form.requestSubmit();
      return;
    }
    el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    el?.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
  };
  const dispatchKey = (key, modifiers) => {
    const active = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : document.body;
    const normalized = String(key || '');
    if (normalized === 'Tab') {
      const tabbables = Array.from(document.querySelectorAll('a,button,input,textarea,select,[tabindex]'))
        .filter((el) => isVisible(el) && !isDisabled(el) && el.getAttribute('tabindex') !== '-1');
      const index = tabbables.indexOf(active);
      const next = tabbables[(index + 1) % Math.max(1, tabbables.length)];
      if (next && typeof next.focus === 'function' && document.hasFocus()) {
        next.focus({ preventScroll: true });
      }
      return true;
    }
    if (normalized === 'Enter' && active instanceof Element) {
      submitOrEnter(active);
      return true;
    }
    const init = {
      key: normalized,
      code: normalized,
      bubbles: true,
      cancelable: true,
      ctrlKey: modifiers.includes('control'),
      shiftKey: modifiers.includes('shift'),
      altKey: modifiers.includes('alt'),
      metaKey: modifiers.includes('meta')
    };
    active.dispatchEvent(new KeyboardEvent('keydown', init));
    active.dispatchEvent(new KeyboardEvent('keyup', init));
    return true;
  };
  return {
    INTERACTIVE_SELECTOR,
    normalizeText,
    querySelectorAllDeep,
    querySelectorDeep,
    getViewport,
    isVisible,
    isDisabled,
    actionability,
    resolveTarget,
    clickElement,
    describe,
    accessibleName,
    setValue,
    submitOrEnter,
    dispatchKey
  };
})()
`

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

export class BrowserController {
  private readonly views = new Map<string, ViewEntry>()
  private readonly popups = new Map<string, { window: BrowserWindow; openerTabId: string }>()
  private readonly popupGestures = new Map<number, { popupTabId?: string }>()
  private readonly pageRuntimeByContents = new Set<number>()
  private readonly backendNodeByRefByContents = new Map<number, Map<string, number>>()
  private readonly inspectedUrlByContents = new Map<number, string>()
  private readonly trustedCertificateHosts = new Set<string>()
  private readonly lastCursorPos = new Map<number, { x: number; y: number }>()
  private readonly agentControlByTab = new Map<string, BrowserAgentControlState>()
  private readonly agentTabByOwner = new Map<string, string>()
  private readonly blockedControlThreads = new Set<string>()
  private pendingAgentControls: PendingAgentControl[] = []
  private activeTabId: string | null = null
  private pendingOpen: PendingOpen | null = null
  private openQueue: Promise<void> = Promise.resolve()

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  private async ensurePageRuntime(contents: WebContents): Promise<void> {
    if (this.pageRuntimeByContents.has(contents.id)) return
    await contents.executeJavaScript(
      `(() => {
        if (!window.__ggtermBrowserRuntime) {
          window.__ggtermBrowserRuntime = ${PAGE_RUNTIME_FACTORY};
        }
        return true;
      })()`,
      false
    )
    this.pageRuntimeByContents.add(contents.id)
  }

  allowCertificate(tabId: string, rawUrl: string): boolean {
    if (!this.views.has(tabId)) return false
    const host = getCertificateTrustHost(rawUrl)
    if (!host) return false
    this.trustedCertificateHosts.add(host)
    return true
  }

  shouldTrustCertificate(rawUrl: string): boolean {
    const host = getCertificateTrustHost(rawUrl)
    return Boolean(host && this.trustedCertificateHosts.has(host))
  }

  shouldTrustCertificateHost(hostname: string): boolean {
    const host = getCertificateTrustHost(hostname)
    return Boolean(host && this.trustedCertificateHosts.has(host))
  }

  private broadcastAgentControl(tabId: string, state: BrowserAgentControlState): void {
    // Native popups have no renderer tab or control overlay.
    if (this.popups.has(tabId)) return
    const win = this.getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.BROWSER_AGENT_CONTROL, { tabId, ...state })
  }

  private findTabIdForContents(contents: WebContents): string | null {
    for (const entry of this.views.values()) {
      if (entry.webContentsId === contents.id) return entry.tabId
    }
    return null
  }

  // A control lock can outlive a click by minutes. Only the actual input
  // dispatch may open a background window, and only one per gesture.
  canOpenAgentPopup(source: WebContents): boolean {
    const gesture = this.popupGestures.get(source.id)
    return Boolean(gesture && !gesture.popupTabId && this.isContentsAgentLocked(source.id))
  }

  private async dispatchGesture(contents: WebContents, script: string, settleMs: number) {
    const gesture: { popupTabId?: string } = {}
    const id = contents.id
    if (this.popupGestures.has(id)) throw new Error('页面正在处理另一次输入')
    this.popupGestures.set(id, gesture)
    try {
      const dispatched = await contents.executeJavaScript(script, false)
      if (dispatched) await delay(settleMs)
      const popupTabId = gesture.popupTabId
      return { dispatched, popupTabId: popupTabId && this.popups.has(popupTabId) ? popupTabId : undefined }
    } finally {
      this.popupGestures.delete(id)
    }
  }

  registerPopup(source: WebContents, popup: BrowserWindow): boolean {
    const openerTabId = this.findTabIdForContents(source)
    if (!openerTabId) return false
    const opener = this.views.get(openerTabId)
    if (!opener) return false
    const tabId = 'popup-' + randomUUID()
    const contents = popup.webContents
    const result = this.registerView({
      tabId, webContentsId: contents.id, sessionKey: opener.sessionKey
    })
    if (!result.ok) return false
    this.popups.set(tabId, { window: popup, openerTabId })
    const gesture = this.popupGestures.get(source.id)
    const control = this.agentControlByTab.get(openerTabId)
    if (gesture && control) {
      gesture.popupTabId = tabId
      this.lockAgentControl(tabId, control)
    }
    popup.once('closed', () => this.unregisterView(tabId))
    return true
  }

  destroyPopups(openerTabId?: string): void {
    for (const [tabId, popup] of [...this.popups]) {
      if (!openerTabId || popup.openerTabId === openerTabId) this.unregisterView(tabId)
    }
  }

  closePopup(ownerKey: string, tabId: string): BrowserActionResult {
    const popup = this.popups.get(tabId)
    if (!popup || popup.window.isDestroyed()) return { ok: false, error: '目标弹窗不存在或已关闭' }
    const target = this.resolveTarget(ownerKey, tabId)
    if (!target.contents) return { ok: false, error: target.error }
    popup.window.close()
    return { ok: true, tabId, summary: '已请求关闭网页弹窗' }
  }

  private getContentsForTab(tabId: string | null | undefined): WebContents | null {
    if (!tabId) return null
    const entry = this.views.get(tabId)
    if (!entry) return null
    const contents = webContents.fromId(entry.webContentsId)
    if (contents && !contents.isDestroyed()) return contents
    this.unregisterView(tabId)
    return null
  }

  private getActiveTabId(): string | null {
    if (this.activeTabId && this.getContentsForTab(this.activeTabId)) return this.activeTabId
    for (const entry of Array.from(this.views.values()).reverse()) {
      if (!this.popups.has(entry.tabId) && this.getContentsForTab(entry.tabId)) {
        this.activeTabId = entry.tabId
        return entry.tabId
      }
    }
    return null
  }

  private setAgentTarget(ownerKey: string, tabId: string): void {
    this.agentTabByOwner.set(ownerKey, tabId)
  }

  private applyPendingAgentControl(ownerKey: string | undefined, tabId: string): void {
    const index = this.pendingAgentControls.findIndex(
      (pending) => !pending.ownerKey || (ownerKey ? pending.ownerKey === ownerKey : false)
    )
    if (index < 0) return
    const [pending] = this.pendingAgentControls.splice(index, 1)
    if (pending) this.lockAgentControl(tabId, pending.state)
  }

  private findFallbackTabForOwner(ownerKey: string): string | null {
    const ownerSessionKey = sessionKeyFromBrowserOwnerKey(ownerKey)
    const matches = (entry: ViewEntry): boolean =>
      !ownerSessionKey || !entry.sessionKey || entry.sessionKey === ownerSessionKey
    const activeTabId = this.getActiveTabId()
    if (activeTabId) {
      const activeEntry = this.views.get(activeTabId)
      if (activeEntry && matches(activeEntry)) return activeTabId
    }
    for (const entry of Array.from(this.views.values()).reverse()) {
      if (!this.popups.has(entry.tabId) && matches(entry) && this.getContentsForTab(entry.tabId)) return entry.tabId
    }
    return null
  }

  private resolveTarget(
    ownerKey: string,
    explicitTabId?: string
  ): { contents: WebContents | null; tabId: string | null; error?: string } {
    if (explicitTabId) {
      const entry = this.views.get(explicitTabId)
      const contents = this.getContentsForTab(explicitTabId)
      if (!contents) {
        return { contents: null, tabId: null, error: `目标标签页不存在或已关闭：${explicitTabId}` }
      }
      const ownerSessionKey = sessionKeyFromBrowserOwnerKey(ownerKey)
      if (ownerSessionKey && entry?.sessionKey && entry.sessionKey !== ownerSessionKey) {
        return {
          contents: null,
          tabId: null,
          error: `目标标签页不属于当前会话：${explicitTabId}`
        }
      }
      this.setAgentTarget(ownerKey, explicitTabId)
      return { contents, tabId: explicitTabId }
    }
    const mapped = this.agentTabByOwner.get(ownerKey)
    if (mapped) {
      const contents = this.getContentsForTab(mapped)
      if (!contents) {
        return {
          contents: null,
          tabId: null,
          error: `Agent 当前目标标签页（${mapped}）已关闭，请调用 browser_list_tabs 查看现存标签页并指定 tabId，或使用 browser_open 打开新页面。`
        }
      }
      return { contents, tabId: mapped }
    }
    const fallbackTabId = this.findFallbackTabForOwner(ownerKey)
    if (fallbackTabId) {
      const contents = this.getContentsForTab(fallbackTabId)!
      this.setAgentTarget(ownerKey, fallbackTabId)
      return { contents, tabId: fallbackTabId }
    }
    return { contents: null, tabId: null }
  }

  private async ensureTargetContents(
    ownerKey: string,
    explicitTabId?: string,
    initialUrl = 'about:blank'
  ): Promise<{ contents: WebContents; tabId: string } | { error: string }> {
    const resolved = this.resolveTarget(ownerKey, explicitTabId)
    if (resolved.error) return { error: resolved.error }
    if (resolved.contents && resolved.tabId) {
      return { contents: resolved.contents, tabId: resolved.tabId }
    }
    const opened = await this.requestRendererOpenTab(initialUrl, ownerKey)
    this.setAgentTarget(ownerKey, opened.tabId)
    this.applyPendingAgentControl(ownerKey, opened.tabId)
    return opened
  }

  beginAgentAction(
    action: string,
    context?: { threadId?: string; messageId?: string },
    target?: { ownerKey?: string; tabId?: string; deferLock?: boolean }
  ): void {
    const trimmed = action.trim()
    const label = trimmed.length > 42 ? `${trimmed.slice(0, 42)}…` : trimmed
    const next: BrowserAgentControlState = {
      locked: true,
      ...(label ? { label } : {}),
      ...(context?.threadId ? { threadId: context.threadId } : {}),
      ...(context?.messageId ? { messageId: context.messageId } : {})
    }
    if (target?.deferLock) {
      this.pendingAgentControls.push({
        ...(target.ownerKey ? { ownerKey: target.ownerKey } : {}),
        state: next
      })
      return
    }
    if (target?.ownerKey) {
      const resolved = this.resolveTarget(target.ownerKey, target.tabId)
      if (resolved.contents && resolved.tabId) {
        this.lockAgentControl(resolved.tabId, next)
      } else if (!resolved.error) {
        this.pendingAgentControls.push({ ownerKey: target.ownerKey, state: next })
      }
      return
    }
    const contents = this.getActiveWebContents()
    if (!contents) {
      this.pendingAgentControls.push({ state: next })
      return
    }
    const tabId = this.findTabIdForContents(contents)
    if (tabId) this.lockAgentControl(tabId, next)
  }

  listOpenPages(
    ownerKey?: string,
    options?: { includeBlank?: boolean }
  ): BrowserPageSnapshot[] {
    if (ownerKey) {
      const mapped = this.agentTabByOwner.get(ownerKey)
      if (mapped && !this.getContentsForTab(mapped)) {
        this.agentTabByOwner.delete(ownerKey)
      }
      if (!this.agentTabByOwner.has(ownerKey)) {
        const fallbackTabId = this.findFallbackTabForOwner(ownerKey)
        if (fallbackTabId) this.agentTabByOwner.set(ownerKey, fallbackTabId)
      }
    }
    const agentTabId = ownerKey ? this.agentTabByOwner.get(ownerKey) ?? null : null
    const ownerSessionKey = ownerKey ? sessionKeyFromBrowserOwnerKey(ownerKey) : null
    const focusedPopup = [...this.popups].find(([, popup]) =>
      !popup.window.isDestroyed() && popup.window.isFocused()
    )?.[0]
    const pages: BrowserPageSnapshot[] = []
    for (const [tabId, entry] of this.views) {
      if (ownerSessionKey && entry.sessionKey && entry.sessionKey !== ownerSessionKey) continue
      const contents = webContents.fromId(entry.webContentsId)
      if (!contents || contents.isDestroyed()) continue
      const url = contents.getURL()
      const popup = this.popups.get(tabId)
      if (!popup && !options?.includeBlank && isBlankUrl(url)) continue
      pages.push({
        tabId,
        url,
        title: contents.getTitle() || (isBlankUrl(url) ? '空白页' : '未命名页面'),
        active: tabId === (focusedPopup ?? this.activeTabId),
        ...(popup ? { openerTabId: popup.openerTabId, popupVisible: popup.window.isVisible() } : {}),
        ...(ownerKey ? { agentActive: tabId === agentTabId } : {})
      })
    }
    return pages.sort((left, right) => {
      if (Boolean(right.agentActive) !== Boolean(left.agentActive)) {
        return Number(right.agentActive) - Number(left.agentActive)
      }
      return Number(right.active) - Number(left.active)
    })
  }

  isThreadControlBlocked(threadId: string): boolean {
    return this.blockedControlThreads.has(threadId)
  }

  isContentsAgentLocked(webContentsId: number): boolean {
    for (const entry of this.views.values()) {
      if (entry.webContentsId !== webContentsId) continue
      return Boolean(this.agentControlByTab.get(entry.tabId)?.locked)
    }
    return false
  }

  // A hidden guest and the visible page share a host window. Only the page the
  // user is interacting with may create a native popup, picker or save sheet.
  interactiveWindow(contents: WebContents): BrowserWindow | null {
    if (!contents || contents.isDestroyed() || !contents.isFocused() || this.isContentsAgentLocked(contents.id)) return null
    let win: BrowserWindow | null
    if (contents.getType() === 'webview') {
      const active = this.activeTabId ? this.views.get(this.activeTabId) : undefined
      if (active?.webContentsId !== contents.id) {
        return null
      }
      win = this.getWindow()
    } else {
      win = BrowserWindow.fromWebContents(contents)
    }
    return win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
      ? win : null
  }

  releaseAgentControlForTab(tabId: string): boolean {
    const control = this.agentControlByTab.get(tabId)
    const pending = control?.threadId
      ? this.pendingAgentControls.find((item) => item.state.threadId === control.threadId)
      : this.pendingAgentControls[0]
    const threadId = control?.threadId ?? pending?.state.threadId
    if (threadId) {
      this.blockedControlThreads.add(threadId)
      this.pendingAgentControls = this.pendingAgentControls.filter(
        (item) => item.state.threadId !== threadId
      )
      for (const [otherTabId, otherControl] of Array.from(this.agentControlByTab.entries())) {
        if (otherTabId !== tabId && otherControl.threadId !== threadId) continue
        this.agentControlByTab.delete(otherTabId)
        this.broadcastAgentControl(otherTabId, { locked: false })
      }
      return true
    }
    if (control || pending) {
      this.agentControlByTab.delete(tabId)
      if (pending) {
        this.pendingAgentControls = this.pendingAgentControls.filter((item) => item !== pending)
      }
      if (control) this.broadcastAgentControl(tabId, { locked: false })
      return true
    }
    return false
  }

  private lockAgentControl(tabId: string, control: BrowserAgentControlState): void {
    const existing = this.agentControlByTab.get(tabId)
    const next: BrowserAgentControlState = {
      ...existing,
      ...control,
      locked: true
    }
    const changed =
      !existing ||
      existing.label !== next.label ||
      existing.threadId !== next.threadId ||
      existing.messageId !== next.messageId
    this.agentControlByTab.set(tabId, next)
    if (changed) this.broadcastAgentControl(tabId, next)
  }

  releaseAgentControlForThread(threadId: string): void {
    this.blockedControlThreads.delete(threadId)
    this.pendingAgentControls = this.pendingAgentControls.filter(
      (pending) => pending.state.threadId !== threadId
    )
    for (const [tabId, control] of Array.from(this.agentControlByTab.entries())) {
      if (control.threadId && control.threadId !== threadId) continue
      this.agentControlByTab.delete(tabId)
      this.broadcastAgentControl(tabId, { locked: false })
    }
  }

  private async updateVirtualCursor(
    contents: WebContents,
    update: Omit<AgentCursorUpdate, 'fromX' | 'fromY'>
  ): Promise<void> {
    const prev = this.lastCursorPos.get(contents.id)
    const nextPos = await showAgentCursor(contents, {
      ...update,
      ...(prev ? { fromX: prev.x, fromY: prev.y } : {})
    })
    if (nextPos) {
      this.lastCursorPos.set(contents.id, nextPos)
    }
  }

  registerView(input: BrowserRegisterViewInput): BrowserRegisterViewResult {
    const contents = webContents.fromId(input.webContentsId)
    if (!contents || contents.isDestroyed()) {
      return { ok: false, error: '网页视图已失效' }
    }

    const existing = this.views.get(input.tabId)
    const isNewView = !existing || existing.webContentsId !== input.webContentsId
    const sessionKey = input.sessionKey ?? existing?.sessionKey
    if (existing && (isNewView || existing.sessionKey !== sessionKey)) this.destroyPopups(input.tabId)
    this.views.set(input.tabId, {
      tabId: input.tabId,
      webContentsId: input.webContentsId,
      ...(sessionKey ? { sessionKey } : {})
    })
    if (isNewView) {
      const contentsId = contents.id
      const resetPageRuntime = () => {
        this.pageRuntimeByContents.delete(contentsId)
        this.backendNodeByRefByContents.delete(contentsId)
        this.inspectedUrlByContents.delete(contentsId)
      }
      contents.on('did-navigate', resetPageRuntime)
      contents.once('destroyed', () => {
        if (this.views.get(input.tabId)?.webContentsId === contentsId) this.unregisterView(input.tabId)
        else resetPageRuntime()
      })
    }
    if (!isNewView) {
      const agentControl = this.agentControlByTab.get(input.tabId) ?? null
      if (agentControl) this.broadcastAgentControl(input.tabId, agentControl)
      return { ok: true, ...(agentControl ? { agentControl } : {}) }
    }
    try {
      contents.setBackgroundThrottling(false)
    } catch {
      // Background throttling preferences may be unavailable on older Electron builds.
    }
    const pending = this.pendingOpen
    if (pending && pending.requestId === input.tabId) {
      this.pendingOpen = null
      clearTimeout(pending.timer)
      if (pending.ownerKey) {
        this.setAgentTarget(pending.ownerKey, input.tabId)
      }
      this.applyPendingAgentControl(pending.ownerKey, input.tabId)
      pending.resolve({ tabId: input.tabId, contents })
    }

    const agentControl = this.agentControlByTab.get(input.tabId) ?? null
    if (agentControl) this.broadcastAgentControl(input.tabId, agentControl)
    return { ok: true, ...(agentControl ? { agentControl } : {}) }
  }

  unregisterView(tabId: string): void {
    const existing = this.views.get(tabId)
    if (!existing) return
    const popup = this.popups.get(tabId)
    this.views.delete(tabId)
    this.popups.delete(tabId)
    this.destroyPopups(tabId)
    if (popup && !popup.window.isDestroyed()) popup.window.destroy()
    this.lastCursorPos.delete(existing.webContentsId)
    this.pageRuntimeByContents.delete(existing.webContentsId)
    this.backendNodeByRefByContents.delete(existing.webContentsId)
    this.inspectedUrlByContents.delete(existing.webContentsId)
    this.agentControlByTab.delete(tabId)
    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.views.keys()).filter(id => !this.popups.has(id))
      this.activeTabId = remaining.length > 0 ? remaining[remaining.length - 1]! : null
    }
  }

  activateView(tabId: string): void {
    if (this.views.has(tabId) && !this.popups.has(tabId)) this.activeTabId = tabId
  }

  private getActiveWebContents(): WebContents | null {
    const activeTabId = this.getActiveTabId()
    return activeTabId ? this.getContentsForTab(activeTabId) : null
  }

  private sendRendererOpenRequest(
    url: string,
    ownerKey?: string,
    reveal = false
  ): Promise<{ tabId: string; contents: WebContents }> {
    const win = this.getWindow()
    if (!win || win.isDestroyed()) {
      return Promise.reject(new Error('主窗口不可用，无法打开内嵌网页'))
    }
    const sessionKey = ownerKey ? sessionKeyFromBrowserOwnerKey(ownerKey) : null

    return new Promise<{ tabId: string; contents: WebContents }>((resolve, reject) => {
      // The renderer uses this exact ID for registration. Concurrent manual
      // tabs must never consume an Agent request or inherit its lock.
      const requestId = `tab-${randomUUID()}-browser`
      const timer = setTimeout(() => {
        if (this.pendingOpen?.requestId === requestId) {
          this.pendingOpen = null
        }
        reject(new Error('打开内嵌网页超时，请确认右侧观察台可以显示网页标签'))
      }, OPEN_TAB_TIMEOUT_MS)

      this.pendingOpen = {
        requestId,
        url,
        ...(ownerKey ? { ownerKey } : {}),
        resolve,
        reject,
        timer
      }
      win.webContents.send(IPC_CHANNELS.BROWSER_OPEN_REQUEST, {
        requestId,
        url,
        ...(sessionKey ? { sessionKey } : {}),
        ...(reveal && win.isFocused() ? { reveal: true } : {})
      })
    })
  }

  private sendRendererRevealRequest(
    tabId: string,
    ownerKey?: string,
    highlight = true
  ): void {
    const win = this.getWindow()
    if (!win || win.isDestroyed() || !win.isFocused()) return
    const popup = this.popups.get(tabId)
    if (popup) {
      if (!popup.window.isDestroyed()) {
        popup.window.setFocusable(true)
        if (process.platform === 'win32') popup.window.setSkipTaskbar(false)
        popup.window.show()
      }
      return
    }
    const sessionKey = ownerKey ? sessionKeyFromBrowserOwnerKey(ownerKey) : null
    win.webContents.send(IPC_CHANNELS.BROWSER_REVEAL_REQUEST, {
      tabId,
      ...(sessionKey ? { sessionKey } : {}),
      highlight
    })
  }

  private requestRendererOpenTab(
    url: string,
    ownerKey?: string,
    reveal = false
  ): Promise<{ tabId: string; contents: WebContents }> {
    const request = () => this.sendRendererOpenRequest(url, ownerKey, reveal)
    const next = this.openQueue.then(request, request)
    this.openQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async getPageInfo(
    contents: WebContents
  ): Promise<Omit<BrowserPageInfo, 'ok'>> {
    return {
      tabId: this.findTabIdForContents(contents) ?? undefined,
      url: contents.getURL(),
      title: contents.getTitle()
    }
  }

  private async waitForNavigation(
    contents: WebContents,
    start: (fail: (error: Error) => void) => void,
    options?: { expectNonBlank?: boolean; timeoutMs?: number }
  ): Promise<void> {
    const expectNonBlank = options?.expectNonBlank ?? false
    const timeoutMs = options?.timeoutMs ?? NAVIGATION_TIMEOUT_MS

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let settleTimer: NodeJS.Timeout | null = null

      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (settleTimer) clearTimeout(settleTimer)
        contents.removeListener('dom-ready', onDomReady)
        contents.removeListener('did-finish-load', onFinish)
        contents.removeListener('did-stop-loading', onFinish)
        contents.removeListener('did-fail-load', onFail)
        contents.removeListener('destroyed', onDestroyed)
        if (error) reject(error)
        else resolve()
      }

      const hasCommittedTarget = () => {
        if (contents.isDestroyed()) return false
        const currentUrl = contents.getURL()
        return expectNonBlank ? !isBlankUrl(currentUrl) : true
      }

      const onDomReady = () => {
        if (!hasCommittedTarget()) return
        if (settleTimer) clearTimeout(settleTimer)
        settleTimer = setTimeout(() => finish(), DOM_READY_SETTLE_MS)
      }

      const onFinish = () => {
        if (!hasCommittedTarget()) return
        finish()
      }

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

      const onDestroyed = () => {
        finish(new Error('内嵌网页视图已关闭'))
      }

      const timer = setTimeout(() => {
        // If the page already committed a real URL and rendered DOM while background subresources keep loading, succeed instead of timing out.
        if (!contents.isDestroyed() && !isBlankUrl(contents.getURL())) {
          finish()
          return
        }
        finish(new Error('页面加载超时'))
      }, timeoutMs)

      contents.on('dom-ready', onDomReady)
      contents.on('did-finish-load', onFinish)
      contents.on('did-stop-loading', onFinish)
      contents.on('did-fail-load', onFail)
      contents.once('destroyed', onDestroyed)

      try {
        start((error) => finish(error))
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private async highlightElement(
    contents: WebContents,
    options: { ref?: string; selector?: string; label?: string; durationMs?: number }
  ): Promise<boolean> {
    if (contents.isDestroyed()) return false
    if (!options.ref && !options.selector) return false
    try {
      await this.ensurePageRuntime(contents)
      if (options.ref) {
        await this.hydrateRefFromBackendNode(contents, options.ref)
      }
      const payload = JSON.stringify({
        ref: options.ref,
        selector: options.selector,
        label: options.label?.trim().slice(0, 48) ?? '',
        durationMs: Math.max(1800, Math.min(12000, options.durationMs ?? 6000))
      })
      const highlighted = await contents.executeJavaScript(
        String.raw`
          (() => {
            const opts = ${payload};
            const helpers = window.__ggtermBrowserRuntime;
            if (!helpers) return false;
            const target = helpers.resolveTarget({ ref: opts.ref, selector: opts.selector });
            if (!target) return false;
            try {
              target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
            } catch {}

            const STYLE_ID = '__ggterm-highlight-style';
            if (!document.getElementById(STYLE_ID)) {
              const style = document.createElement('style');
              style.id = STYLE_ID;
              style.textContent = [
                '@keyframes __ggterm-highlight-pulse {',
                '  0%, 100% {',
                '    border-color: rgba(37, 99, 235, 0.95);',
                '    box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.35), 0 0 14px rgba(59, 130, 246, 0.45);',
                '  }',
                '  50% {',
                '    border-color: rgba(96, 165, 250, 1);',
                '    box-shadow: 0 0 0 6px rgba(59, 130, 246, 0.14), 0 0 22px rgba(59, 130, 246, 0.65);',
                '  }',
                '}',
                '#__ggterm-highlight-overlay {',
                '  position: fixed;',
                '  pointer-events: none;',
                '  z-index: 2147483647;',
                '  border: 2px solid rgba(37, 99, 235, 0.95);',
                '  border-radius: 8px;',
                '  background: rgba(37, 99, 235, 0.06);',
                '  box-sizing: border-box;',
                '  animation: __ggterm-highlight-pulse 1.15s ease-in-out infinite;',
                '  transition: opacity 280ms ease;',
                '}',
                '#__ggterm-highlight-label {',
                '  position: absolute;',
                '  left: -2px;',
                '  bottom: calc(100% + 6px);',
                '  padding: 2px 8px;',
                '  border-radius: 6px;',
                '  background: #2563eb;',
                '  color: #ffffff;',
                '  font: 500 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;',
                '  white-space: nowrap;',
                '  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.24);',
                '}'
              ].join('\n');
              (document.head || document.documentElement).appendChild(style);
            }

            const prevCleanup = window.__ggtermHighlightCleanup;
            if (typeof prevCleanup === 'function') prevCleanup();

            const overlay = document.createElement('div');
            overlay.id = '__ggterm-highlight-overlay';
            if (opts.label) {
              const badge = document.createElement('div');
              badge.id = '__ggterm-highlight-label';
              badge.textContent = opts.label;
              overlay.appendChild(badge);
            }
            document.documentElement.appendChild(overlay);

            let rafId = 0;
            let stopped = false;
            const syncPosition = () => {
              if (stopped || !target.isConnected) {
                cleanup();
                return;
              }
              const rect = target.getBoundingClientRect();
              const pad = 3;
              overlay.style.left = Math.max(0, rect.left - pad) + 'px';
              overlay.style.top = Math.max(0, rect.top - pad) + 'px';
              overlay.style.width = Math.max(8, rect.width + pad * 2) + 'px';
              overlay.style.height = Math.max(8, rect.height + pad * 2) + 'px';
              rafId = requestAnimationFrame(syncPosition);
            };
            syncPosition();

            let fadeTimer = 0;
            let removeTimer = 0;
            const cleanup = () => {
              if (stopped) return;
              stopped = true;
              if (rafId) cancelAnimationFrame(rafId);
              if (fadeTimer) clearTimeout(fadeTimer);
              if (removeTimer) clearTimeout(removeTimer);
              overlay.remove();
              if (window.__ggtermHighlightCleanup === cleanup) {
                delete window.__ggtermHighlightCleanup;
              }
            };
            window.__ggtermHighlightCleanup = cleanup;

            fadeTimer = setTimeout(() => {
              overlay.style.opacity = '0';
              removeTimer = setTimeout(cleanup, 300);
            }, opts.durationMs);
            return true;
          })()
        `,
        false
      )
      return Boolean(highlighted)
    } catch {
      return false
    }
  }

  async revealTab(
    ownerKey: string,
    options?: {
      tabId?: string
      highlightRef?: string
      highlightSelector?: string
      highlightLabel?: string
    }
  ): Promise<{ ok: boolean; tabId?: string; highlighted?: boolean; popupVisible?: boolean; error?: string }> {
    const target = await this.ensureTargetContents(ownerKey, options?.tabId)
    if ('error' in target) return { ok: false, error: target.error }
    this.sendRendererRevealRequest(target.tabId, ownerKey, true)
    const popup = this.popups.get(target.tabId)
    if (popup && !popup.window.isVisible()) {
      return { ok: true, tabId: target.tabId, popupVisible: false }
    }
    let highlighted = false
    if (options?.highlightRef || options?.highlightSelector) {
      highlighted = await this.highlightElement(target.contents, {
        ref: options.highlightRef,
        selector: options.highlightSelector,
        label: options.highlightLabel
      })
    }
    return { ok: true, tabId: target.tabId, highlighted, ...(popup ? { popupVisible: true } : {}) }
  }

  async open(
    ownerKey: string,
    rawUrl: string,
    options?: {
      reveal?: boolean
      highlightSelector?: string
      highlightLabel?: string
    }
  ): Promise<BrowserPageInfo> {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return { ok: false, error: `无效的网址：${rawUrl}` }

    let opened: { tabId: string; contents: WebContents } | null = null
    try {
      opened = await this.requestRendererOpenTab(url, ownerKey, Boolean(options?.reveal))
      this.setAgentTarget(ownerKey, opened.tabId)
      this.applyPendingAgentControl(ownerKey, opened.tabId)
      const contents = opened.contents
      const currentUrl = contents.getURL()
      if (!(urlsRoughlyMatch(currentUrl, url) && !contents.isLoadingMainFrame())) {
        if (contents.isLoading() || contents.isLoadingMainFrame()) {
          await this.waitForNavigation(contents, () => {}, { expectNonBlank: !isBlankUrl(url) })
          if (isBlankUrl(contents.getURL()) && !isBlankUrl(url)) {
            await this.loadUrlOn(contents, url)
          }
        } else if (!urlsRoughlyMatch(currentUrl, url)) {
          await this.loadUrlOn(contents, url)
        }
      }
      if (options?.highlightSelector) {
        await this.highlightElement(contents, {
          selector: options.highlightSelector,
          label: options.highlightLabel
        })
      }
      return { ok: true, ...(await this.getPageInfo(contents)) }
    } catch (error) {
      return {
        ok: false,
        error: formatNavigationError(error),
        ...(opened && !opened.contents.isDestroyed()
          ? await this.getPageInfo(opened.contents)
          : {})
      }
    }
  }

  async navigate(
    ownerKey: string,
    rawUrl: string,
    explicitTabId?: string,
    options?: {
      reveal?: boolean
      highlightSelector?: string
      highlightLabel?: string
    }
  ): Promise<BrowserPageInfo> {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return { ok: false, error: `无效的网址：${rawUrl}` }
    try {
      const target = await this.ensureTargetContents(ownerKey, explicitTabId, url)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      if (options?.reveal) {
        this.sendRendererRevealRequest(target.tabId, ownerKey, true)
      }
      if (urlsRoughlyMatch(contents.getURL(), url)) {
        if (contents.isLoadingMainFrame()) {
          await this.waitForNavigation(contents, () => {}, { expectNonBlank: !isBlankUrl(url) })
        }
      } else {
        await this.loadUrlOn(contents, url)
      }
      if (options?.highlightSelector) {
        await this.highlightElement(contents, {
          selector: options.highlightSelector,
          label: options.highlightLabel
        })
      }
      return { ok: true, ...(await this.getPageInfo(contents)) }
    } catch (error) {
      return { ok: false, error: formatNavigationError(error) }
    }
  }

  private async loadUrlOn(contents: WebContents, url: string): Promise<void> {
    await this.waitForNavigation(
      contents,
      (fail) => {
        void contents.loadURL(url).catch((error) => {
          const message = errorMessage(error)
          if (!/ERR_ABORTED|-3/.test(message)) {
            fail(error instanceof Error ? error : new Error(message))
          }
        })
      },
      { expectNonBlank: !isBlankUrl(url) }
    )
  }

  async history(
    ownerKey: string,
    action: 'back' | 'forward' | 'reload',
    explicitTabId?: string
  ): Promise<BrowserPageInfo> {
    try {
      const target = await this.ensureTargetContents(ownerKey, explicitTabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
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
      return { ok: false, error: errorMessage(error) }
    }
  }

  private async hydrateRefFromBackendNode(
    contents: WebContents,
    ref: string | undefined
  ): Promise<void> {
    if (!ref) return
    const backendNodeId = this.backendNodeByRefByContents.get(contents.id)?.get(ref)
    if (backendNodeId === undefined) return
    let attachedHere = false
    try {
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3')
        attachedHere = true
      }
      const resolved = (await contents.debugger.sendCommand('DOM.resolveNode', {
        backendNodeId
      })) as { object?: { objectId?: string } }
      const objectId = resolved.object?.objectId
      if (!objectId) return
      await contents.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration:
          'function(refValue) { if (this && this.setAttribute) this.setAttribute("data-ggterm-ref", refValue); }',
        arguments: [{ value: ref }],
        returnByValue: true
      })
    } catch {
      // Fall back to existing DOM lookup if the backend node is stale.
    } finally {
      if (attachedHere) {
        try {
          contents.debugger.detach()
        } catch {
          // Ignore detach errors if the view was destroyed during hydration.
        }
      }
    }
  }

  async inspect(ownerKey: string, options?: {
    includeText?: boolean
    includeHidden?: boolean
    maxElements?: number
    maxChars?: number
    selector?: string
    filter?: string
    tabId?: string
  }): Promise<BrowserInspectResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, options?.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      const maxElements = Math.max(
        1,
        Math.min(MAX_INSPECT_ELEMENTS, options?.maxElements ?? 80)
      )
      const scopedSelector = options?.selector?.trim() || ''
      const filterText = options?.filter?.trim() || ''
      const script = String.raw`
        (() => {
          const helpers = window.__ggtermBrowserRuntime;
          const scopedSelector = ${JSON.stringify(scopedSelector)};
          const filterNeedle = ${JSON.stringify(filterText.toLowerCase())};
          const scopeRoot = scopedSelector ? helpers.querySelectorDeep(scopedSelector) : document;
          if (scopedSelector && !scopeRoot) {
            return { ok: false, error: '未找到匹配的局部选择器：' + scopedSelector };
          }
          const rawNodes = helpers.querySelectorAllDeep(helpers.INTERACTIVE_SELECTOR, scopeRoot);
          const visibleNodes = rawNodes.filter((node) =>
            ${options?.includeHidden ? 'true' : 'helpers.isVisible(node)'}
          );
          const filteredNodes = filterNeedle
            ? visibleNodes.filter((el) => {
                const haystack = helpers.normalizeText(
                  [
                    el.innerText,
                    el.value,
                    el.getAttribute('aria-label'),
                    el.getAttribute('title'),
                    el.getAttribute('placeholder'),
                    el.getAttribute('name'),
                    el.getAttribute('href'),
                    el.getAttribute('role')
                  ].filter(Boolean).join(' ')
                ).toLowerCase();
                return haystack.includes(filterNeedle);
              })
            : visibleNodes;
          helpers.querySelectorAllDeep('[data-ggterm-ref]').forEach((node) => node.removeAttribute('data-ggterm-ref'));
          const elements = [];
          for (let i = 0; i < filteredNodes.length && elements.length < ${maxElements}; i += 1) {
            const el = filteredNodes[i];
            const ref = 'e' + (elements.length + 1);
            el.setAttribute('data-ggterm-ref', ref);
            const tag = el.tagName.toLowerCase();
            elements.push({
              ref,
              tag,
              role: el.getAttribute('role') || undefined,
              type: el.getAttribute('type') || undefined,
              name: helpers.accessibleName(el) || undefined,
              text: helpers.describe(el),
              placeholder: el.getAttribute('placeholder') || undefined,
              value: 'value' in el ? String(el.value || '').slice(0, 200) : undefined,
              href: el.getAttribute('href') || undefined,
              disabled: helpers.isDisabled(el),
              visible: helpers.isVisible(el),
              checked: 'checked' in el ? Boolean(el.checked) : undefined,
              selected: 'selected' in el ? Boolean(el.selected) : undefined
            });
          }
          const textHost = scopedSelector ? scopeRoot : document.body;
          const bodyText = ${options?.includeText === false
            ? "''"
            : options?.includeHidden
              ? "(textHost && textHost.textContent) || ''"
              : "(textHost && (textHost.innerText || textHost.textContent)) || ''"};
          return {
            ok: true,
            url: location.href,
            title: document.title,
            viewport: helpers.getViewport(),
            text: bodyText.slice(0, ${scopedSelector ? MAX_SCOPED_INSPECT_TEXT_CHARS : MAX_INSPECT_TEXT_CHARS}),
            elements,
            totalElements: filteredNodes.length
          };
        })()
      `
      const data = (await contents.executeJavaScript(script, false)) as {
        ok: boolean
        error?: string
        url?: string
        title?: string
        viewport?: BrowserViewportInfo
        text?: string
        elements?: BrowserElementSummary[]
        totalElements?: number
      }
      if (!data.ok) {
        return { ok: false, error: data.error || '页面检查失败' }
      }
      const elements = data.elements ?? []
      const url = data.url ?? contents.getURL()
      await this.updateVirtualCursor(contents, {
        kind: 'inspect',
        label: '检查页面',
        idleHideMs: 2200
      })
      const snapshot = await this.captureAccessibilitySnapshot(contents, elements, {
        maxChars: options?.maxChars,
        filter: filterText || undefined,
        scopedSelector: scopedSelector || undefined
      })
      this.inspectedUrlByContents.set(contents.id, url)
      const totalElements = data.totalElements ?? elements.length
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        url,
        title: data.title ?? contents.getTitle(),
        viewport: data.viewport,
        ...(snapshot ? { snapshot } : {}),
        ...(options?.includeText === true || !snapshot || scopedSelector
          ? { text: data.text ?? '' }
          : {}),
        elements,
        totalElements,
        truncatedElements: totalElements > elements.length,
        ...(scopedSelector ? { scopedSelector } : {}),
        ...(filterText ? { filter: filterText } : {})
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async query(ownerKey: string, input: {
    selector: string
    attributes?: string[]
    styles?: string[]
    includeRect?: boolean
    includeHidden?: boolean
    limit?: number
    maxTextChars?: number
    tabId?: string
  }): Promise<BrowserQueryResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      const limit = Math.max(1, Math.min(MAX_QUERY_ELEMENTS, input.limit ?? 20))
      const maxTextChars = Math.max(50, Math.min(4000, input.maxTextChars ?? 500))
      const payload = JSON.stringify({
        selector: input.selector,
        attributes: (input.attributes ?? []).slice(0, 20),
        styles: (input.styles ?? []).slice(0, 20),
        includeRect: Boolean(input.includeRect),
        includeHidden: Boolean(input.includeHidden),
        limit,
        maxTextChars
      })
      const script = String.raw`
        (() => {
          const helpers = window.__ggtermBrowserRuntime;
          const opts = ${payload};
          let matched;
          try {
            matched = helpers.querySelectorAllDeep(opts.selector);
          } catch (error) {
            return { ok: false, error: '无效的 CSS 选择器：' + opts.selector };
          }
          const filtered = opts.includeHidden ? matched : matched.filter(helpers.isVisible);
          const elements = filtered.slice(0, opts.limit).map((el, index) => {
            const entry = {
              index: index + 1,
              tag: el.tagName.toLowerCase(),
              id: el.id || undefined,
              className: typeof el.className === 'string' && el.className.trim()
                ? el.className.trim().slice(0, 120)
                : undefined,
              role: el.getAttribute('role') || undefined,
              ref: el.getAttribute('data-ggterm-ref') || undefined,
              text: helpers.normalizeText(el.innerText || el.textContent || '').slice(0, opts.maxTextChars),
              visible: helpers.isVisible(el)
            };
            if (opts.attributes.length > 0) {
              const attrs = {};
              for (const name of opts.attributes) {
                attrs[name] = el.getAttribute(name);
              }
              entry.attributes = attrs;
            }
            if (opts.includeRect) {
              const rect = el.getBoundingClientRect();
              entry.rect = {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                width: Math.round(rect.width),
                height: Math.round(rect.height)
              };
            }
            if (opts.styles.length > 0) {
              const computed = window.getComputedStyle(el);
              const styles = {};
              for (const prop of opts.styles) {
                styles[prop] = computed.getPropertyValue(prop) || String(computed[prop] ?? '');
              }
              entry.styles = styles;
            }
            return entry;
          });
          return {
            ok: true,
            totalMatched: filtered.length,
            elements
          };
        })()
      `
      const data = (await contents.executeJavaScript(script, false)) as {
        ok: boolean
        error?: string
        totalMatched?: number
        elements?: BrowserQueryElement[]
      }
      if (!data.ok) {
        return { ok: false, error: data.error || 'DOM 查询失败' }
      }
      const totalMatched = data.totalMatched ?? 0
      const elements = data.elements ?? []
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        selector: input.selector,
        totalMatched,
        elements,
        summary: `匹配 ${totalMatched} 个元素（返回前 ${elements.length} 个）`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async evaluate(ownerKey: string, input: {
    expression: string
    maxResultChars?: number
    tabId?: string
  }): Promise<BrowserEvalResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      const maxChars = Math.max(200, Math.min(MAX_EVAL_RESULT_CHARS, input.maxResultChars ?? 8000))
      const rawExpression = input.expression.trim()
      if (!rawExpression) {
        return { ok: false, error: 'JavaScript 表达式不能为空' }
      }
      const script = String.raw`
        (async () => {
          const source = ${JSON.stringify(rawExpression)};
          let result;
          try {
            const fn = new Function('helpers', 'return (' + source + ')');
            result = await fn(window.__ggtermBrowserRuntime);
          } catch (syntaxErr) {
            const fn = new Function('helpers', source);
            result = await fn(window.__ggtermBrowserRuntime);
          }
          if (result === undefined) {
            return { ok: true, formatted: 'undefined', value: null };
          }
          if (typeof result === 'string') {
            return { ok: true, formatted: result, value: result };
          }
          try {
            const serialized = JSON.stringify(result, null, 2);
            return { ok: true, formatted: serialized, value: JSON.parse(serialized) };
          } catch {
            const text = String(result);
            return { ok: true, formatted: text, value: text };
          }
        })()
      `
      const evaluated = (await contents.executeJavaScript(script, false)) as {
        ok: boolean
        formatted?: string
        value?: unknown
      }
      const rawFormatted = evaluated?.formatted ?? ''
      const truncated = rawFormatted.length > maxChars
      const formatted = truncated
        ? `${rawFormatted.slice(0, maxChars)}\n…（结果已截断，原始长度 ${rawFormatted.length} 字符）`
        : rawFormatted
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        ...(truncated ? {} : { value: evaluated?.value }),
        formatted,
        truncated,
        summary: `页面脚本执行完成（返回 ${rawFormatted.length} 字符${truncated ? '，已截断' : ''}）`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async describeTarget(ownerKey: string, input: {
    ref?: string
    selector?: string
    text?: string
    tabId?: string
  }): Promise<BrowserTargetMetadata | null> {
    try {
      const resolved = this.resolveTarget(ownerKey, input.tabId)
      const contents = resolved.contents
      if (!contents) return null
      await this.ensurePageRuntime(contents)
      await this.hydrateRefFromBackendNode(contents, input.ref)
      const payload = JSON.stringify({
        ref: input.ref,
        selector: input.selector,
        text: input.text
      })
      const script = String.raw`
        (() => {
          const helpers = window.__ggtermBrowserRuntime;
          const target = helpers.resolveTarget(${payload});
          if (!target) return null;
          const tag = target.tagName.toLowerCase();
          const role = (target.getAttribute && target.getAttribute('role')) || '';
          const type = (target.getAttribute && target.getAttribute('type')) || '';
          const href = (target.getAttribute && target.getAttribute('href')) || '';
          const ariaExpanded = target.getAttribute ? target.getAttribute('aria-expanded') : null;
          const ariaControls = target.getAttribute ? target.getAttribute('aria-controls') : null;
          const label = helpers.describe(target);
          return { tag, role, type, href, ariaExpanded, ariaControls, label };
        })()
      `
      const meta = (await contents.executeJavaScript(script, false)) as {
        tag: string
        role: string
        type: string
        href: string
        ariaExpanded: string | null
        ariaControls: string | null
        label: string
      } | null
      if (!meta) return null

      const destructivePattern =
        /\b(delete|remove|drop|destroy|purge|cancel|stop|kill|re-?run|retry|deploy|publish|merge|approve|submit|save|create|edit|update|reset|revoke|pay|buy|checkout|log ?out|sign ?out)\b|删除|移除|销毁|清空|取消|停止|重跑|重试|部署|发布|合并|批准|提交|保存|创建|修改|更新|重置|支付|购买|退出|注销/i
      const isDestructiveLabel = destructivePattern.test(meta.label)
      const isSubmit = meta.type.toLowerCase() === 'submit'
      const isDisclosure =
        meta.tag === 'summary' ||
        meta.tag === 'details' ||
        meta.ariaExpanded !== null ||
        Boolean(meta.ariaControls)
      const isViewRole = ['tab', 'treeitem', 'option', 'menuitemradio'].includes(
        meta.role.toLowerCase()
      )
      const isPlainLink =
        meta.tag === 'a' && Boolean(meta.href) && !/^javascript:/i.test(meta.href.trim())

      const isBenignNavigation =
        !isSubmit && !isDestructiveLabel && (isDisclosure || isViewRole || isPlainLink)

      return {
        tag: meta.tag,
        role: meta.role || undefined,
        type: meta.type || undefined,
        label: meta.label,
        href: meta.href || undefined,
        ariaExpanded: meta.ariaExpanded ?? undefined,
        isBenignNavigation
      }
    } catch {
      return null
    }
  }

  async click(ownerKey: string, input: {
    ref?: string
    selector?: string
    text?: string
    button?: 'left' | 'right' | 'middle'
    clickCount?: number
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      await this.hydrateRefFromBackendNode(contents, input.ref)
      const payload = JSON.stringify({
        ref: input.ref,
        selector: input.selector,
        text: input.text
      })
      const script = String.raw`
        (() => {
          const helpers = window.__ggtermBrowserRuntime;
          const target = helpers.resolveTarget(${payload});
          if (!target) return { ok: false };
          target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const state = helpers.actionability(target, 'click');
          if (!state.ok) return { ok: false, reason: state.reason };
          const rect = target.getBoundingClientRect();
          const label = helpers.describe(target);
          return {
            ok: rect.width > 0 && rect.height > 0,
            rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
            label
          };
        })()
      `
      const resolved = (await contents.executeJavaScript(script, false)) as {
        ok: boolean
        reason?: string
        rect?: { x: number; y: number; width: number; height: number }
        label?: string
      }
      if (!resolved.ok || !resolved.rect) {
        return {
          ok: false,
          error: resolved.reason || '未找到可点击的元素，请先调用 browser_inspect 查看页面元素引用'
        }
      }

      const x = Math.round(resolved.rect.x + resolved.rect.width / 2)
      const y = Math.round(resolved.rect.y + resolved.rect.height / 2)
      const shortLabel = resolved.label ? `点击 ${resolved.label.slice(0, 20)}` : '点击元素'

      await this.updateVirtualCursor(contents, {
        x,
        y,
        rect: resolved.rect,
        kind: 'click',
        label: shortLabel
      })
      await delay(60)

      const button = input.button ?? 'left'
      const clickCount = Math.max(1, Math.min(3, input.clickCount ?? 1))
      const { dispatched, popupTabId } = await this.dispatchGesture(
        contents,
        String.raw`
          (() => {
            const helpers = window.__ggtermBrowserRuntime;
            const target = helpers.resolveTarget(${payload});
            if (!target) return false;
            if (!helpers.actionability(target, 'click').ok) return false;
            return helpers.clickElement(target, ${JSON.stringify(button)}, ${clickCount});
          })()
        `,
        clickCount > 1 ? 120 : 80
      )
      if (!dispatched) return { ok: false, error: '页面元素无法执行点击，请重新调用 browser_inspect' }
      if (contents.isDestroyed()) {
        return { ok: true, tabId: target.tabId, summary: '已点击，目标页面已关闭' }
      }
      if (contents.isLoading()) {
        await this.waitForNavigation(contents, () => {}).catch(() => {})
      }
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        ...(popupTabId ? { popupTabId } : {}),
        matched: resolved.label,
        summary: `已点击${resolved.label ? `「${resolved.label}」` : '页面元素'}`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async typeText(ownerKey: string, input: {
    ref?: string
    selector?: string
    text: string
    clear?: boolean
    pressEnter?: boolean
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      await this.hydrateRefFromBackendNode(contents, input.ref)
      const payload = JSON.stringify({ ref: input.ref, selector: input.selector })
      const script = String.raw`
        (() => {
          const helpers = window.__ggtermBrowserRuntime;
          const target = helpers.resolveTarget(${payload});
          if (!target) return { ok: false };
          target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const state = helpers.actionability(target, 'type');
          if (!state.ok) return { ok: false, reason: state.reason };
          const rect = target.getBoundingClientRect();
          return {
            ok: true,
            label: helpers.describe(target),
            rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
          };
        })()
      `
      const resolved = (await contents.executeJavaScript(script, false)) as {
        ok: boolean
        reason?: string
        label?: string
        rect?: AgentCursorRect
      }
      if (!resolved.ok) {
        return {
          ok: false,
            error: resolved.reason || '未找到可输入的页面元素，请先调用 browser_inspect 查看页面元素引用'
        }
      }

      if (resolved.rect) {
        await this.updateVirtualCursor(contents, {
          x: Math.round(resolved.rect.x + resolved.rect.width / 2),
          y: Math.round(resolved.rect.y + resolved.rect.height / 2),
          rect: resolved.rect,
          kind: 'type',
          label: resolved.label ? `输入 ${resolved.label.slice(0, 18)}` : '输入文本'
        })
        await delay(60)
      }

      const updated = await contents.executeJavaScript(
        String.raw`
          (() => {
            const helpers = window.__ggtermBrowserRuntime;
            const target = helpers.resolveTarget(${payload});
            if (!target || !helpers.actionability(target, 'type').ok || !helpers.setValue(target, ${JSON.stringify(input.text)}, ${input.clear ? 'true' : 'false'})) return false;
            if (${input.pressEnter ? 'true' : 'false'}) helpers.submitOrEnter(target);
            return true;
          })()
        `,
        false
      )
      if (!updated) return { ok: false, error: '页面元素无法填写，请重新调用 browser_inspect' }
      await delay(80)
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
      return { ok: false, error: errorMessage(error) }
    }
  }

  async pressKey(ownerKey: string, input: {
    key: string
    modifiers?: string[]
    repeat?: number
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      const modifiers = normalizeModifiers(input.modifiers)
      const repeat = Math.max(1, Math.min(50, input.repeat ?? 1))
      await this.updateVirtualCursor(contents, {
        kind: 'key',
        label: `按键 ${modifiers.length ? `${modifiers.join('+')}+` : ''}${input.key}`
      })
      let popupTabId: string | undefined
      const keyPayload = JSON.stringify({ key: input.key, modifiers })
      for (let i = 0; i < repeat; i += 1) {
        const gesture = await this.dispatchGesture(
          contents,
          String.raw`
            (() => {
              const input = ${keyPayload};
              const key = String(input.key || '');
              const active = document.activeElement;
              if (key === 'ArrowDown' || key === 'Down') window.scrollBy({ top: 120, behavior: 'instant' });
              if (key === 'ArrowUp' || key === 'Up') window.scrollBy({ top: -120, behavior: 'instant' });
              if (key === 'PageDown') window.scrollBy({ top: window.innerHeight * 0.85, behavior: 'instant' });
              if (key === 'PageUp') window.scrollBy({ top: -window.innerHeight * 0.85, behavior: 'instant' });
              if ((key === 'Backspace' || key === 'Delete') && active && 'value' in active &&
                  typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number') {
                const start = active.selectionStart;
                const end = active.selectionEnd;
                const value = String(active.value || '');
                const from = start === end && key === 'Backspace' ? Math.max(0, start - 1) : start;
                const to = start === end && key === 'Delete' ? Math.min(value.length, end + 1) : end;
                const proto = Object.getPrototypeOf(active);
                const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'value');
                const next = value.slice(0, from) + value.slice(to);
                if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(active, next);
                else active.value = next;
                active.setSelectionRange(from, from);
                active.dispatchEvent(new Event('input', { bubbles: true }));
                active.dispatchEvent(new Event('change', { bubbles: true }));
              }
              return window.__ggtermBrowserRuntime.dispatchKey(key, input.modifiers || []);
            })()
          `,
          i === repeat - 1 ? 75 : 15
        )
        if (!gesture.dispatched) return { ok: false, error: '页面未接受该按键' }
        popupTabId = gesture.popupTabId
        if (popupTabId || contents.isDestroyed()) break
      }
      if (contents.isDestroyed()) return { ok: true, tabId: target.tabId, summary: '按键后目标页面已关闭' }
      return {
        ok: true,
        ...(popupTabId ? { popupTabId } : {}),
        ...(await this.getPageInfo(contents)),
        summary: `已发送按键 ${input.key}${modifiers.length ? `（${modifiers.join('+')}）` : ''}`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async copy(ownerKey: string, explicitTabId?: string): Promise<BrowserActionResult & { text?: string }> {
    try {
      const target = await this.ensureTargetContents(ownerKey, explicitTabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      const selected = String(
        await contents.executeJavaScript(
          `(() => {
            const selection = window.getSelection ? window.getSelection().toString() : '';
            if (selection) return selection;
            const active = document.activeElement;
            if (active && 'value' in active && typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number') {
              return String(active.value || '').slice(active.selectionStart, active.selectionEnd);
            }
            return '';
          })()`,
          false
        )
      )
      await this.updateVirtualCursor(contents, {
        kind: 'inspect',
        label: '复制内容',
        idleHideMs: 2200
      })
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        text: selected,
        summary: `已复制 ${selected.length} 个字符`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async paste(ownerKey: string, input: {
    text?: string
    ref?: string
    selector?: string
    pressEnter?: boolean
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      await this.hydrateRefFromBackendNode(contents, input.ref)
      const payload = JSON.stringify({ ref: input.ref, selector: input.selector })
      const resolved = (await contents.executeJavaScript(
        String.raw`
          (() => {
            const helpers = window.__ggtermBrowserRuntime;
            const target = helpers.resolveTarget(${payload}) || document.activeElement;
            if (!target) return null;
            target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const state = helpers.actionability(target, 'type');
            if (!state.ok) return { reason: state.reason };
            const rect = target.getBoundingClientRect();
            return { label: helpers.describe(target), rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height } };
          })()
        `,
        false
      )) as { label?: string; rect?: AgentCursorRect; reason?: string } | null
      if (!resolved?.rect) {
        return {
          ok: false,
          error: resolved?.reason || '未找到可粘贴的页面元素，请先调用 browser_inspect'
        }
      }
      await this.updateVirtualCursor(contents, {
        x: Math.round(resolved.rect.x + resolved.rect.width / 2),
        y: Math.round(resolved.rect.y + resolved.rect.height / 2),
        rect: resolved.rect,
        kind: 'type',
        label: resolved.label ? `粘贴 ${resolved.label.slice(0, 18)}` : '粘贴内容'
      })
      await delay(60)
      const pastedText = input.text ?? (await readClipboardText())
      const pasted = await contents.executeJavaScript(
        String.raw`
          (() => {
            const helpers = window.__ggtermBrowserRuntime;
            const target = helpers.resolveTarget(${payload}) || document.activeElement;
            if (!target || !helpers.actionability(target, 'type').ok || !helpers.setValue(target, ${JSON.stringify(pastedText)}, false)) return false;
            if (${input.pressEnter ? 'true' : 'false'}) helpers.submitOrEnter(target);
            return true;
          })()
        `,
        false
      )
      if (!pasted) return { ok: false, error: '页面元素无法粘贴，请重新调用 browser_inspect' }
      await delay(80)
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        matched: resolved.label,
        summary: `已粘贴 ${pastedText.length} 个字符`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async scroll(ownerKey: string, input: {
    direction: 'up' | 'down' | 'left' | 'right'
    amount?: number
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      const amount = Math.max(20, Math.min(5000, input.amount ?? 600))
      const dx = input.direction === 'left' ? -amount : input.direction === 'right' ? amount : 0
      const dy = input.direction === 'up' ? -amount : input.direction === 'down' ? amount : 0
      const dirLabel =
        input.direction === 'up'
          ? '向上滚动'
          : input.direction === 'down'
            ? '向下滚动'
            : input.direction === 'left'
              ? '向左滚动'
              : '向右滚动'
      await this.ensurePageRuntime(contents)
      await this.updateVirtualCursor(contents, {
        kind: 'scroll',
        label: dirLabel
      })
      const viewport = (await contents.executeJavaScript(
        `(() => {
          window.scrollBy({ left: ${dx}, top: ${dy}, behavior: 'instant' });
          return window.__ggtermBrowserRuntime.getViewport();
        })()`,
        false
      )) as BrowserViewportInfo
      await delay(60)
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        viewport,
        summary: `已向${input.direction}滚动 ${amount}px（scrollY=${viewport.scrollY}/${Math.max(0, viewport.scrollHeight - viewport.height)}，${viewport.canScrollDown ? '下方仍有内容' : '已到底部'}）`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async waitFor(ownerKey: string, input: {
    text?: string
    selector?: string
    state?: 'attached' | 'visible' | 'enabled' | 'stable'
    timeoutMs?: number
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      await this.ensurePageRuntime(contents)
      const timeout = Math.max(100, Math.min(30_000, input.timeoutMs ?? 5000))
      const started = Date.now()
      if (!input.text && !input.selector) {
        await delay(Math.min(timeout, 1000))
        return {
          ok: true,
          ...(await this.getPageInfo(contents)),
          summary: `已等待 ${Math.min(timeout, 1000)}ms`
        }
      }
      const payload = JSON.stringify({
        text: input.text,
        selector: input.selector,
        state: input.state ?? 'visible'
      })
      const script = String.raw`
        (() => {
          const input = ${payload};
          const state = input.state || 'visible';
          if (input.selector) {
            try {
              const element = document.querySelector(input.selector);
              if (!element) return false;
              if (state === 'attached') return true;
              const actionability = window.__ggtermBrowserRuntime.actionability(element, 'click');
              if (state === 'enabled') return !window.__ggtermBrowserRuntime.isDisabled(element);
              return actionability.ok;
            } catch { return false; }
          }
          if (input.text) {
            const needle = String(input.text).toLowerCase();
            const body = (document.body && (state === 'attached' ? document.body.textContent : document.body.innerText)) || '';
            if (body.toLowerCase().includes(needle)) return true;
          }
          return false;
        })()
      `
      while (Date.now() - started < timeout) {
        if (await contents.executeJavaScript(script, false)) {
          return {
            ok: true,
            ...(await this.getPageInfo(contents)),
            summary: `等待条件已满足（${Date.now() - started}ms）`
          }
        }
        await delay(120)
      }
      return {
        ok: false,
        ...(await this.getPageInfo(contents)),
        error: `等待条件超时（${timeout}ms）`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async screenshot(
    ownerKey: string,
    explicitTabId?: string,
    purpose?: 'layout' | 'canvas' | 'chart' | 'image' | 'css',
    persist = true
  ): Promise<BrowserScreenshotResult> {
    try {
      if (!purpose) {
        return { ok: false, error: '截图必须声明视觉用途：layout、canvas、chart、image 或 css' }
      }
      const target = await this.ensureTargetContents(ownerKey, explicitTabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      const currentUrl = contents.getURL()
      const lastInspectedUrl = this.inspectedUrlByContents.get(contents.id)
      if (!lastInspectedUrl || !urlsRoughlyMatch(lastInspectedUrl, currentUrl)) {
        return {
          ok: false,
          ...(await this.getPageInfo(contents)),
          error:
            '当前页面尚未执行结构化检查，禁止直接截图。请先调用 browser_inspect 读取 CDP 可访问性结构树（snapshot）和 DOM 元素，或使用 browser_query 查询属性、位置和计算样式；仅在结构化检查后仍需像素级视觉判断（canvas/chart/image/复杂视觉回归）时再调用 browser_screenshot。'
        }
      }
      let image: NativeImage = await this.capturePageImage(contents)
      const originalSize = image.getSize()
      if (originalSize.width > MAX_SCREENSHOT_WIDTH) {
        image = image.resize({ width: MAX_SCREENSHOT_WIDTH })
      }
      const png = image.toPNG()
      let filePath: string | undefined
      if (persist) {
        const outputDir = getScreenshotResourceDir(ownerKey)
        filePath = path.join(
          outputDir,
          `shot-${Date.now()}-${randomUUID().slice(0, 6)}.png`
        )
        await fs.writeFile(filePath, png)
      }
      const size = image.getSize()
      const page = await this.getPageInfo(contents)
      return {
        ...page,
        ok: true,
        ...(filePath ? { path: filePath } : {}),
        width: size.width,
        height: size.height,
        bytes: png.length,
        imageBase64: png.toString('base64'),
        summary: filePath
          ? `已为 ${purpose} 保存截图：${filePath}（${size.width}x${size.height}）`
          : '已截取网页画面，仅用于本次视觉检查'
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  private async captureAccessibilitySnapshot(
    contents: WebContents,
    elements: readonly BrowserElementSummary[],
    options?: { maxChars?: number; filter?: string; scopedSelector?: string }
  ): Promise<string | undefined> {
    let attachedHere = false
    try {
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3')
        attachedHere = true
      }

      let rootBackendNodeId: number | undefined
      if (options?.scopedSelector) {
        try {
          const evaluated = (await contents.debugger.sendCommand('Runtime.evaluate', {
            expression: `window.__ggtermBrowserRuntime?.querySelectorDeep(${JSON.stringify(options.scopedSelector)}) ?? null`,
            returnByValue: false
          })) as { result?: { objectId?: string } }
          const objectId = evaluated.result?.objectId
          if (objectId) {
            const described = (await contents.debugger.sendCommand('DOM.describeNode', {
              objectId,
              depth: 0
            })) as { node?: { backendNodeId?: number } }
            if (typeof described.node?.backendNodeId === 'number') {
              rootBackendNodeId = described.node.backendNodeId
            }
          }
        } catch {
          // Fall back to full tree if scoped node cannot be resolved via CDP.
        }
      }

      const tree = (await contents.debugger.sendCommand(
        'Accessibility.getFullAXTree',
        {}
      )) as { nodes?: CdpAccessibilityNode[] }
      const nodes = tree.nodes ?? []
      if (nodes.length === 0) return undefined

      const refByBackendNodeId = new Map<number, string>()
      const seenBackendIds = new Set<number>()
      const candidateBackendIds: number[] = []
      for (const node of nodes) {
        const backendId = node.backendDOMNodeId
        if (backendId === undefined || seenBackendIds.has(backendId)) continue
        if (!isInteractiveAccessibilityNode(node)) continue
        seenBackendIds.add(backendId)
        candidateBackendIds.push(backendId)
        if (candidateBackendIds.length >= MAX_CDP_DESCRIBE_NODES) break
      }

      for (let offset = 0; offset < candidateBackendIds.length; offset += CDP_DESCRIBE_CONCURRENCY) {
        const batch = candidateBackendIds.slice(offset, offset + CDP_DESCRIBE_CONCURRENCY)
        await Promise.all(
          batch.map(async (backendNodeId) => {
            try {
              const described = (await contents.debugger.sendCommand('DOM.describeNode', {
                backendNodeId,
                depth: 0
              })) as { node?: { attributes?: string[] } }
              const attributes = described.node?.attributes ?? []
              for (let index = 0; index + 1 < attributes.length; index += 2) {
                if (attributes[index] === 'data-ggterm-ref') {
                  refByBackendNodeId.set(backendNodeId, attributes[index + 1]!)
                  break
                }
              }
            } catch {
              // Some accessibility nodes do not map to a live DOM element.
            }
          })
        )
      }

      assignMissingAccessibilityRefs(nodes, refByBackendNodeId, elements.length)

      const backendNodeByRef = new Map<string, number>()
      for (const [backendNodeId, ref] of refByBackendNodeId.entries()) {
        backendNodeByRef.set(ref, backendNodeId)
      }
      this.backendNodeByRefByContents.set(contents.id, backendNodeByRef)

      return (
        buildAccessibilitySnapshot(nodes, elements, refByBackendNodeId, {
          maxChars: options?.maxChars,
          filter: options?.filter,
          rootBackendNodeId
        }) || undefined
      )
    } catch {
      return undefined
    } finally {
      if (attachedHere) {
        try {
          contents.debugger.detach()
        } catch {
          // Ignore detach errors if the view was destroyed during capture.
        }
      }
    }
  }

  private async capturePageImage(contents: WebContents): Promise<NativeImage> {
    try {
      const image = await contents.capturePage()
      const size = image.getSize()
      if (size.width > 0 && size.height > 0) return image
    } catch {
      // Fall through to CDP capture for hidden or background tabs.
    }
    let attachedHere = false
    try {
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3')
        attachedHere = true
      }
      const result = (await contents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false
      })) as { data?: string }
      if (!result?.data) throw new Error('无法捕获后台标签页画面')
      const image = nativeImage.createFromBuffer(Buffer.from(result.data, 'base64'))
      if (image.isEmpty()) throw new Error('无法捕获后台标签页画面')
      return image
    } finally {
      if (attachedHere) {
        try {
          contents.debugger.detach()
        } catch {
          // Ignore detach errors if the view was destroyed during capture.
        }
      }
    }
  }
}
