/// <reference lib="dom" />

import { ipcRenderer, webFrame } from 'electron'
import {
  BROWSER_AUTOFILL_ANCHOR_CHANNEL,
  BROWSER_LOGIN_CAPTURE_CHANNEL
} from '@shared/browser-credentials'

// Prevent embedded webview pages from stealing OS window focus or host
// keyboard focus before any page script executes.
const FOCUS_GUARD_SCRIPT = `(() => {
  if (window.__ggtermFocusGuardInstalled) return;
  window.__ggtermFocusGuardInstalled = true;

  try {
    Object.defineProperty(window, 'focus', {
      value: () => {},
      configurable: true,
      writable: true
    });
  } catch {
    try {
      window.focus = () => {};
    } catch {}
  }

  const canAcceptProgrammaticFocus = () => {
    try {
      if (document.hasFocus()) return true;
      return navigator.userActivation ? navigator.userActivation.isActive === true : false;
    } catch {}
    return false;
  };

  const wrapFocus = (proto) => {
    if (!proto || typeof proto.focus !== 'function') return;
    const originalFocus = proto.focus;
    proto.focus = function (...args) {
      if (!canAcceptProgrammaticFocus()) return;
      return originalFocus.apply(this, args);
    };
  };

  wrapFocus(typeof HTMLElement !== 'undefined' ? HTMLElement.prototype : null);
  wrapFocus(typeof SVGElement !== 'undefined' ? SVGElement.prototype : null);
})();`

void webFrame.executeJavaScript(FOCUS_GUARD_SCRIPT).catch(() => {})

let lastLoginCaptureKey = ''
let lastLoginCaptureAt = 0

function isUsableInput(input: HTMLInputElement): boolean {
  if (input.disabled || input.readOnly) return false
  const style = window.getComputedStyle(input)
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false
  }
  const rect = input.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function isTextInput(input: HTMLInputElement): boolean {
  const type = (input.getAttribute('type') || 'text').toLowerCase()
  return type === 'text' || type === 'email' || type === 'tel' || type === 'username'
}

function scoreUsernameInput(
  candidate: HTMLInputElement,
  passwordInput: HTMLInputElement
): number {
  let score = 0
  const type = (candidate.getAttribute('type') || 'text').toLowerCase()
  const autocomplete = (candidate.getAttribute('autocomplete') || '').toLowerCase()
  const hints = [
    candidate.getAttribute('name'),
    candidate.getAttribute('id'),
    candidate.getAttribute('placeholder'),
    candidate.getAttribute('aria-label')
  ]
    .filter(Boolean)
    .join(' ')
  if (autocomplete.includes('username') || autocomplete.includes('email')) score += 8
  if (type === 'email') score += 4
  if (/user|email|login|account|账号|用户|邮箱/i.test(hints)) score += 3
  if (candidate.compareDocumentPosition(passwordInput) & Node.DOCUMENT_POSITION_FOLLOWING) {
    score += 10
  }
  return score
}

function findPasswordInput(inputs: HTMLInputElement[]): HTMLInputElement | null {
  const candidates = inputs.filter(
    (input) => input.type === 'password' && input.value.length > 0 && isUsableInput(input)
  )
  return candidates[candidates.length - 1] ?? null
}

function captureLoginSnapshot(
  scope: ParentNode,
  explicitPasswordInput?: HTMLInputElement
): { origin: string; username: string; password: string } | null {
  const inputs = Array.from(scope.querySelectorAll<HTMLInputElement>('input'))
  const passwordInput =
    explicitPasswordInput &&
    explicitPasswordInput.type === 'password' &&
    explicitPasswordInput.value.length > 0 &&
    isUsableInput(explicitPasswordInput)
      ? explicitPasswordInput
      : findPasswordInput(inputs)
  if (!passwordInput) return null

  let usernameInput: HTMLInputElement | null = null
  let bestScore = -1
  const candidates = inputs.filter(
    (input) =>
      input !== passwordInput &&
      isTextInput(input) &&
      input.value.trim().length > 0 &&
      isUsableInput(input)
  )
  for (const candidate of candidates) {
    const score = scoreUsernameInput(candidate, passwordInput)
    if (score > bestScore) {
      bestScore = score
      usernameInput = candidate
    }
  }
  if (!usernameInput) return null
  const origin = location.origin
  if (origin === 'null') return null
  return {
    origin,
    username: usernameInput.value.trim(),
    password: passwordInput.value
  }
}

function maybeReportLogin(snapshot: {
  origin: string
  username: string
  password: string
} | null): void {
  if (!snapshot) return
  const activation = navigator.userActivation
  if (activation && !activation.isActive) return
  const now = Date.now()
  const key = `${snapshot.origin}\u0000${snapshot.username}\u0000${snapshot.password}`
  if (key === lastLoginCaptureKey && now - lastLoginCaptureAt < 2000) return
  lastLoginCaptureKey = key
  lastLoginCaptureAt = now
  ipcRenderer.sendToHost(BROWSER_LOGIN_CAPTURE_CHANNEL, snapshot)
}

window.addEventListener(
  'submit',
  (event) => {
    const target = event.target
    const scope =
      target && typeof (target as ParentNode).querySelectorAll === 'function'
        ? (target as ParentNode)
        : document
    maybeReportLogin(captureLoginSnapshot(scope))
  },
  true
)

window.addEventListener(
  'click',
  (event) => {
    const target = event.target instanceof Element
      ? event.target.closest('button, input[type="submit"], input[type="button"]')
      : null
    if (!(target instanceof HTMLButtonElement) && !(target instanceof HTMLInputElement)) {
      return
    }
    const label = (
      target instanceof HTMLButtonElement
        ? target.innerText || target.getAttribute('aria-label') || ''
        : target.value || target.getAttribute('aria-label') || ''
    ).trim()
    const isSubmit = target.type === 'submit' || /登录|登陆|sign\s*in|log\s*in/i.test(label)
    if (!isSubmit) return
    const scope =
      target.closest('form') ??
      document
    maybeReportLogin(captureLoginSnapshot(scope))
  },
  true
)

window.addEventListener(
  'keydown',
  (event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    const target = event.target
    if (!(target instanceof HTMLInputElement) || target.type !== 'password') return
    const scope =
      target.form ??
      (target.closest('form') as HTMLFormElement | null) ??
      document
    maybeReportLogin(captureLoginSnapshot(scope, target))
  },
  true
)

type AutofillInputKind = 'username' | 'password'

let activeAutofillInput: HTMLInputElement | null = null
let activeAutofillKind: AutofillInputKind | null = null
let autofillHideTimer: number | null = null
let autofillFrame: number | null = null

function clearAutofillHideTimer(): void {
  if (autofillHideTimer === null) return
  window.clearTimeout(autofillHideTimer)
  autofillHideTimer = null
}

function resolveAutofillTarget(
  target: EventTarget | null
): { input: HTMLInputElement; kind: AutofillInputKind } | null {
  if (!(target instanceof HTMLInputElement) || !isUsableInput(target)) return null
  if (target.type !== 'password' && !isTextInput(target)) return null

  const scope =
    target.form ??
    (target.closest('form') as HTMLFormElement | null) ??
    document
  const inputs = Array.from(scope.querySelectorAll<HTMLInputElement>('input'))
  const passwordInput = inputs.find(
    (input) => input.type === 'password' && isUsableInput(input)
  )
  if (!passwordInput) return null
  if (target === passwordInput) {
    return { input: target, kind: 'password' }
  }
  return { input: target, kind: 'username' }
}

function emitAutofillAnchor(
  visible: boolean,
  kind?: AutofillInputKind,
  input?: HTMLInputElement | null
): void {
  if (
    !visible ||
    !kind ||
    !input ||
    !document.contains(input) ||
    !isUsableInput(input)
  ) {
    ipcRenderer.sendToHost(BROWSER_AUTOFILL_ANCHOR_CHANNEL, { visible: false })
    return
  }
  const rect = input.getBoundingClientRect()
  ipcRenderer.sendToHost(BROWSER_AUTOFILL_ANCHOR_CHANNEL, {
    visible: true,
    inputKind: kind,
    rect: {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height
    },
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight
    }
  })
}

function updateAutofillAnchor(): void {
  if (autofillFrame !== null) return
  autofillFrame = window.requestAnimationFrame(() => {
    autofillFrame = null
    if (!activeAutofillInput || !activeAutofillKind) return
    if (!document.contains(activeAutofillInput) || !isUsableInput(activeAutofillInput)) {
      activeAutofillInput = null
      activeAutofillKind = null
      emitAutofillAnchor(false)
      return
    }
    emitAutofillAnchor(true, activeAutofillKind, activeAutofillInput)
  })
}

function showAutofillAnchor(target: EventTarget | null): void {
  const resolved = resolveAutofillTarget(target)
  if (!resolved) {
    scheduleHideAutofillAnchor()
    return
  }
  clearAutofillHideTimer()
  activeAutofillInput = resolved.input
  activeAutofillKind = resolved.kind
  updateAutofillAnchor()
}

function scheduleHideAutofillAnchor(delayMs = 140): void {
  clearAutofillHideTimer()
  autofillHideTimer = window.setTimeout(() => {
    autofillHideTimer = null
    activeAutofillInput = null
    activeAutofillKind = null
    emitAutofillAnchor(false)
  }, delayMs)
}

window.addEventListener(
  'focusin',
  (event) => {
    showAutofillAnchor(event.target)
  },
  true
)

window.addEventListener(
  'mousedown',
  (event) => {
    if (
      event.target instanceof HTMLInputElement &&
      resolveAutofillTarget(event.target)
    ) {
      showAutofillAnchor(event.target)
      return
    }
    scheduleHideAutofillAnchor()
  },
  true
)

window.addEventListener(
  'focusout',
  () => {
    scheduleHideAutofillAnchor()
  },
  true
)

window.addEventListener(
  'scroll',
  () => {
    if (activeAutofillInput) updateAutofillAnchor()
  },
  true
)

window.addEventListener('resize', () => {
  if (activeAutofillInput) updateAutofillAnchor()
})

window.addEventListener('pagehide', () => {
  clearAutofillHideTimer()
  activeAutofillInput = null
  activeAutofillKind = null
  emitAutofillAnchor(false)
})
