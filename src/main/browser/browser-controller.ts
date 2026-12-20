import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  app,
  clipboard,
  nativeImage,
  webContents,
  type BrowserWindow,
  type NativeImage,
  type WebContents
} from 'electron'
import { errorMessage } from '@shared/error-message'
import { isCertificateErrorMessage, normalizeBrowserUrl } from '@shared/browser-url'
import {
  IPC_CHANNELS,
  type BrowserAgentControlState,
  type BrowserRegisterViewInput,
  type BrowserRegisterViewResult
} from '@shared/ipc'
import {
  showAgentCursor,
  type AgentCursorRect,
  type AgentCursorUpdate
} from './virtual-cursor'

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
  visible?: boolean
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

export function sessionKeyFromBrowserOwnerKey(ownerKey: string): string | null {
  if (!ownerKey.startsWith('thread:')) return null
  const rest = ownerKey.slice('thread:'.length)
  const subIndex = rest.indexOf(':sub:')
  const sessionKey = subIndex >= 0 ? rest.slice(0, subIndex) : rest
  return sessionKey || null
}

const OPEN_TAB_TIMEOUT_MS = 12_000
const NAVIGATION_TIMEOUT_MS = 25_000
const DOM_READY_SETTLE_MS = 350
const MAX_INSPECT_TEXT_CHARS = 8_000
const MAX_INSPECT_ELEMENTS = 120
const MAX_SCREENSHOT_WIDTH = 1280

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
  private readonly trustedCertificateOrigins = new Map<number, Set<string>>()
  private readonly lastCursorPos = new Map<number, { x: number; y: number }>()
  private readonly agentControlByTab = new Map<string, BrowserAgentControlState>()
  private readonly agentTabByOwner = new Map<string, string>()
  private readonly blockedControlThreads = new Set<string>()
  private pendingAgentControls: PendingAgentControl[] = []
  private activeTabId: string | null = null
  private pendingOpen: PendingOpen | null = null
  private openQueue: Promise<void> = Promise.resolve()

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  allowCertificate(tabId: string, rawUrl: string): boolean {
    const entry = this.views.get(tabId)
    if (!entry) return false
    let origin: string
    try {
      origin = new URL(rawUrl).origin
    } catch {
      return false
    }
    const origins = this.trustedCertificateOrigins.get(entry.webContentsId) ?? new Set<string>()
    origins.add(origin)
    this.trustedCertificateOrigins.set(entry.webContentsId, origins)
    return true
  }

  shouldTrustCertificate(webContentsId: number, rawUrl: string): boolean {
    const origins = this.trustedCertificateOrigins.get(webContentsId)
    if (!origins) return false
    try {
      return origins.has(new URL(rawUrl).origin)
    } catch {
      return false
    }
  }

  private broadcastAgentControl(tabId: string, state: BrowserAgentControlState): void {
    const win = this.getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(IPC_CHANNELS.BROWSER_AGENT_CONTROL, { tabId, ...state })
  }

  private findTabIdForContents(contents: WebContents): string | null {
    for (const entry of this.views.values()) {
      if (entry.webContentsId === contents.id) return entry.tabId
    }
    return this.activeTabId
  }

  private getContentsForTab(tabId: string | null | undefined): WebContents | null {
    if (!tabId) return null
    const entry = this.views.get(tabId)
    if (!entry) return null
    const contents = webContents.fromId(entry.webContentsId)
    if (contents && !contents.isDestroyed()) return contents
    this.views.delete(tabId)
    return null
  }

  private getActiveTabId(): string | null {
    if (this.activeTabId && this.getContentsForTab(this.activeTabId)) return this.activeTabId
    for (const entry of Array.from(this.views.values()).reverse()) {
      if (this.getContentsForTab(entry.tabId)) {
        this.activeTabId = entry.tabId
        return entry.tabId
      }
    }
    return null
  }

  private setAgentTarget(ownerKey: string, tabId: string): void {
    this.agentTabByOwner.set(ownerKey, tabId)
  }

  private applyPendingAgentControl(ownerKey: string, tabId: string): void {
    const index = this.pendingAgentControls.findIndex(
      (pending) => !pending.ownerKey || pending.ownerKey === ownerKey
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
      if (matches(entry) && this.getContentsForTab(entry.tabId)) return entry.tabId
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
    const pages: BrowserPageSnapshot[] = []
    for (const [tabId, entry] of this.views) {
      if (ownerSessionKey && entry.sessionKey && entry.sessionKey !== ownerSessionKey) continue
      const contents = webContents.fromId(entry.webContentsId)
      if (!contents || contents.isDestroyed()) continue
      const url = contents.getURL()
      if (!options?.includeBlank && isBlankUrl(url)) continue
      pages.push({
        tabId,
        url,
        title: contents.getTitle() || (isBlankUrl(url) ? '空白页' : '未命名页面'),
        active: tabId === this.activeTabId,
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
    this.views.set(input.tabId, {
      tabId: input.tabId,
      webContentsId: input.webContentsId,
      ...(sessionKey ? { sessionKey } : {})
    })
    if (!isNewView) {
      const agentControl = this.agentControlByTab.get(input.tabId) ?? null
      if (agentControl) this.broadcastAgentControl(input.tabId, agentControl)
      return { ok: true, ...(agentControl ? { agentControl } : {}) }
    }
    this.attachWindowOpenHandler(contents)
    try {
      contents.setBackgroundThrottling(false)
    } catch {
      // Background throttling preferences may be unavailable on older Electron builds.
    }
    const agentControl = this.agentControlByTab.get(input.tabId) ?? null
    if (agentControl) this.broadcastAgentControl(input.tabId, agentControl)

    const pending = this.pendingOpen
    if (pending) {
      this.pendingOpen = null
      clearTimeout(pending.timer)
      pending.resolve({ tabId: input.tabId, contents })
    }
    return { ok: true, ...(agentControl ? { agentControl } : {}) }
  }

  unregisterView(tabId: string): void {
    const existing = this.views.get(tabId)
    if (existing) {
      this.lastCursorPos.delete(existing.webContentsId)
      this.trustedCertificateOrigins.delete(existing.webContentsId)
    }
    this.views.delete(tabId)
    this.agentControlByTab.delete(tabId)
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
    const activeTabId = this.getActiveTabId()
    return activeTabId ? this.getContentsForTab(activeTabId) : null
  }

  private sendRendererOpenRequest(
    url: string,
    ownerKey?: string
  ): Promise<{ tabId: string; contents: WebContents }> {
    const win = this.getWindow()
    if (!win || win.isDestroyed()) {
      return Promise.reject(new Error('主窗口不可用，无法打开内嵌网页'))
    }
    const sessionKey = ownerKey ? sessionKeyFromBrowserOwnerKey(ownerKey) : null

    return new Promise<{ tabId: string; contents: WebContents }>((resolve, reject) => {
      const requestId = randomUUID().slice(0, 8)
      const timer = setTimeout(() => {
        if (this.pendingOpen?.requestId === requestId) {
          this.pendingOpen = null
        }
        reject(new Error('打开内嵌网页超时，请确认右侧观察台可以显示网页标签'))
      }, OPEN_TAB_TIMEOUT_MS)

      this.pendingOpen = { requestId, url, resolve, reject, timer }
      win.webContents.send(IPC_CHANNELS.BROWSER_OPEN_REQUEST, {
        requestId,
        url,
        ...(sessionKey ? { sessionKey } : {})
      })
    })
  }

  private requestRendererOpenTab(
    url: string,
    ownerKey?: string
  ): Promise<{ tabId: string; contents: WebContents }> {
    const request = () => this.sendRendererOpenRequest(url, ownerKey)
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
    const entry =
      Array.from(this.views.values()).find((view) => view.webContentsId === contents.id) ??
      this.views.get(this.activeTabId ?? '')
    return {
      tabId: entry?.tabId ?? this.activeTabId ?? undefined,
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

  async open(ownerKey: string, rawUrl: string): Promise<BrowserPageInfo> {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return { ok: false, error: `无效的网址：${rawUrl}` }

    let opened: { tabId: string; contents: WebContents } | null = null
    try {
      opened = await this.requestRendererOpenTab(url, ownerKey)
      this.setAgentTarget(ownerKey, opened.tabId)
      this.applyPendingAgentControl(ownerKey, opened.tabId)
      const contents = opened.contents
      const currentUrl = contents.getURL()
      if (urlsRoughlyMatch(currentUrl, url) && !contents.isLoadingMainFrame()) {
        return { ok: true, ...(await this.getPageInfo(contents)) }
      }
      if (contents.isLoading() || contents.isLoadingMainFrame()) {
        await this.waitForNavigation(contents, () => {}, { expectNonBlank: !isBlankUrl(url) })
        if (isBlankUrl(contents.getURL()) && !isBlankUrl(url)) {
          await this.loadUrlOn(contents, url)
        }
      } else if (!urlsRoughlyMatch(currentUrl, url)) {
        await this.loadUrlOn(contents, url)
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
    explicitTabId?: string
  ): Promise<BrowserPageInfo> {
    const url = normalizeBrowserUrl(rawUrl)
    if (!url) return { ok: false, error: `无效的网址：${rawUrl}` }
    try {
      const target = await this.ensureTargetContents(ownerKey, explicitTabId, url)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      if (urlsRoughlyMatch(contents.getURL(), url)) {
        if (contents.isLoadingMainFrame()) {
          await this.waitForNavigation(contents, () => {}, { expectNonBlank: !isBlankUrl(url) })
        }
        return { ok: true, ...(await this.getPageInfo(contents)) }
      }
      await this.loadUrlOn(contents, url)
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

  async inspect(ownerKey: string, options?: {
    includeText?: boolean
    includeHidden?: boolean
    maxElements?: number
    tabId?: string
  }): Promise<BrowserInspectResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, options?.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      const maxElements = Math.max(
        1,
        Math.min(MAX_INSPECT_ELEMENTS, options?.maxElements ?? 80)
      )
      const script = String.raw`
        (() => {
          const helpers = ${PAGE_HELPERS};
          const selectors = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"],[onclick],label';
          const nodes = Array.from(document.querySelectorAll(selectors)).filter((node) =>
            ${options?.includeHidden ? 'true' : 'helpers.isVisible(node)'}
          );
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
              disabled: 'disabled' in el ? Boolean(el.disabled) : undefined,
              visible: helpers.isVisible(el)
            });
          }
          const bodyText = ${options?.includeText === false
            ? "''"
            : options?.includeHidden
              ? "(document.body && document.body.textContent) || ''"
              : "(document.body && document.body.innerText) || ''"};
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
      await this.updateVirtualCursor(contents, {
        kind: 'inspect',
        label: '检查页面',
        idleHideMs: 2200
      })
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
      const payload = JSON.stringify({
        ref: input.ref,
        selector: input.selector,
        text: input.text
      })
      const script = String.raw`
        (() => {
          const helpers = ${PAGE_HELPERS};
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
      const meta = (await contents.executeJavaScript(script, true)) as {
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
      await delay(170)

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

      const button = input.button ?? 'left'
      const clickCount = Math.max(1, Math.min(3, input.clickCount ?? 1))
      // Electron's native input events require the containing window to be
      // focused. When the user is working in another app, use the page's DOM
      // click path instead so the Agent can continue without activating GGTerm.
      if (!(this.getWindow()?.isFocused() ?? false) && button === 'left' && clickCount === 1) {
        await contents.executeJavaScript(
          String.raw`
            (() => {
              const helpers = ${PAGE_HELPERS};
              const target = helpers.resolveTarget(${payload});
              if (!target || typeof target.click !== 'function') return false;
              target.click();
              return true;
            })()
          `,
          true
        )
        await delay(180)
        return {
          ok: true,
          ...(await this.getPageInfo(contents)),
          matched: resolved.label,
          summary: `已点击${resolved.label ? `「${resolved.label}」` : '页面元素'}`
        }
      }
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
      const payload = JSON.stringify({ ref: input.ref, selector: input.selector })
      // Do not activate/focus the embedded page when GGTerm itself is in the
      // background. Browser automation should not steal focus from another
      // macOS application. Input still targets the resolved page contents.
      const allowPageFocus = this.getWindow()?.isFocused() ?? false
      const script = String.raw`
        (() => {
          const helpers = ${PAGE_HELPERS};
          const target = helpers.resolveTarget(${payload});
          if (!target) return { ok: false };
          target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          if (${allowPageFocus ? 'true' : 'false'} && typeof target.focus === 'function') target.focus();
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
          const rect = target.getBoundingClientRect();
          return {
            ok: true,
            label: helpers.describe(target),
            rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
          };
        })()
      `
      const resolved = (await contents.executeJavaScript(script, true)) as {
        ok: boolean
        label?: string
        rect?: AgentCursorRect
      }
      if (!resolved.ok) {
        return {
          ok: false,
          error: '未找到可输入的页面元素，请先调用 browser_inspect 查看页面元素引用'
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
        await delay(140)
      }

      if (!(this.getWindow()?.isFocused() ?? false)) {
        const backgroundInput = await contents.executeJavaScript(
          String.raw`
            (() => {
              const helpers = ${PAGE_HELPERS};
              const target = helpers.resolveTarget(${payload});
              if (!target) return false;
              const text = ${JSON.stringify(input.text)};
              const clear = ${input.clear ? 'true' : 'false'};
              if (target.isContentEditable) {
                if (clear) target.textContent = '';
                target.textContent = String(target.textContent || '') + text;
              } else if ('value' in target) {
                const next = clear ? text : String(target.value || '') + text;
                const proto = Object.getPrototypeOf(target);
                const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'value');
                if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(target, next);
                else target.value = next;
              } else {
                return false;
              }
              target.dispatchEvent(new Event('input', { bubbles: true }));
              target.dispatchEvent(new Event('change', { bubbles: true }));
              if (${input.pressEnter ? 'true' : 'false'}) {
                if (target.form && typeof target.form.requestSubmit === 'function') target.form.requestSubmit();
                else {
                  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
                  target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
                }
              }
              return true;
            })()
          `,
          true
        )
        if (!backgroundInput) {
          return { ok: false, error: '后台操作时无法写入该页面元素，请将 GGTerm 切回前台后重试' }
        }
        await delay(180)
        return {
          ok: true,
          ...(await this.getPageInfo(contents)),
          matched: resolved.label,
          summary: `已向${resolved.label ? `「${resolved.label}」` : '页面元素'}输入 ${input.text.length} 个字符`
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
      const modifiers = normalizeModifiers(input.modifiers)
      const keyCode = mapKeyCode(input.key)
      const repeat = Math.max(1, Math.min(50, input.repeat ?? 1))
      await this.updateVirtualCursor(contents, {
        kind: 'key',
        label: `按键 ${modifiers.length ? `${modifiers.join('+')}+` : ''}${input.key}`
      })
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
      return { ok: false, error: errorMessage(error) }
    }
  }

  async copy(ownerKey: string, explicitTabId?: string): Promise<BrowserActionResult & { text?: string }> {
    try {
      const target = await this.ensureTargetContents(ownerKey, explicitTabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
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
      await this.updateVirtualCursor(contents, {
        kind: 'inspect',
        label: '复制内容',
        idleHideMs: 2200
      })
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
      let targetRect: AgentCursorRect | undefined
      if (input.ref || input.selector) {
        const payload = JSON.stringify({ ref: input.ref, selector: input.selector })
        const allowPageFocus = this.getWindow()?.isFocused() ?? false
        const rectResult = (await contents.executeJavaScript(
          String.raw`
            (() => {
              const helpers = ${PAGE_HELPERS};
              const target = helpers.resolveTarget(${payload});
              if (!target) return null;
              target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
              if (${allowPageFocus ? 'true' : 'false'} && typeof target.focus === 'function') target.focus();
              const rect = target.getBoundingClientRect();
              return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
            })()
          `,
          true
        )) as AgentCursorRect | null
        if (rectResult) targetRect = rectResult
      }
      await this.updateVirtualCursor(contents, {
        ...(targetRect
          ? {
              x: Math.round(targetRect.x + targetRect.width / 2),
              y: Math.round(targetRect.y + targetRect.height / 2),
              rect: targetRect
            }
          : {}),
        kind: 'type',
        label: '粘贴内容'
      })
      if (!(this.getWindow()?.isFocused() ?? false)) {
        const pastedText = input.text ?? (await readClipboardText())
        const backgroundPaste = await contents.executeJavaScript(
          String.raw`
            (() => {
              const helpers = ${PAGE_HELPERS};
              const target = helpers.resolveTarget(${JSON.stringify({ ref: input.ref, selector: input.selector })}) || document.activeElement;
              if (!target) return false;
              const text = ${JSON.stringify(pastedText)};
              if (target.isContentEditable) target.textContent = String(target.textContent || '') + text;
              else if ('value' in target) {
                const proto = Object.getPrototypeOf(target);
                const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'value');
                const next = String(target.value || '') + text;
                if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(target, next);
                else target.value = next;
              } else return false;
              target.dispatchEvent(new Event('input', { bubbles: true }));
              target.dispatchEvent(new Event('change', { bubbles: true }));
              if (${input.pressEnter ? 'true' : 'false'}) {
                if (target.form && typeof target.form.requestSubmit === 'function') target.form.requestSubmit();
                else target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
              }
              return true;
            })()
          `,
          true
        )
        if (!backgroundPaste) {
          return { ok: false, error: '后台操作时无法粘贴到该页面元素，请将 GGTerm 切回前台后重试' }
        }
        await delay(180)
        return {
          ok: true,
          ...(await this.getPageInfo(contents)),
          summary: `已粘贴 ${pastedText.length} 个字符`
        }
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
      await this.updateVirtualCursor(contents, {
        kind: 'scroll',
        label: dirLabel
      })
      await contents.executeJavaScript(
        `window.scrollBy({ left: ${dx}, top: ${dy}, behavior: 'smooth' })`,
        true
      )
      await delay(80)
      return {
        ok: true,
        ...(await this.getPageInfo(contents)),
        summary: `已向${input.direction}滚动 ${amount}px`
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async waitFor(ownerKey: string, input: {
    text?: string
    selector?: string
    timeoutMs?: number
    tabId?: string
  }): Promise<BrowserActionResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, input.tabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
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
      return { ok: false, error: errorMessage(error) }
    }
  }

  async screenshot(ownerKey: string, explicitTabId?: string): Promise<BrowserScreenshotResult> {
    try {
      const target = await this.ensureTargetContents(ownerKey, explicitTabId)
      if ('error' in target) return { ok: false, error: target.error }
      const contents = target.contents
      let image: NativeImage = await this.capturePageImage(contents)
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
      return { ok: false, error: errorMessage(error) }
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
