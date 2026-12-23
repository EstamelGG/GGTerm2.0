export const BROWSER_LOGIN_CAPTURE_CHANNEL = 'ggterm:browser-login-submit'
export const BROWSER_AUTOFILL_ANCHOR_CHANNEL = 'ggterm:browser-autofill-anchor'

export interface BrowserCredential {
  id: string
  origin: string
  username: string
  password: string
  createdAt: number
  updatedAt: number
}

export interface SaveBrowserCredentialInput {
  id?: string
  origin: string
  username: string
  password: string
}

export interface BrowserCredentialMutationResult {
  ok: boolean
  credential?: BrowserCredential
  updated?: boolean
  error?: string
}

export interface BrowserCredentialDeleteResult {
  ok: boolean
  deleted?: boolean
  error?: string
}

export interface BrowserCredentialFillResult {
  ok: boolean
  filledUsername?: boolean
  filledPassword?: boolean
  reason?: 'password-input-not-found' | 'script-error'
}

export function normalizeBrowserCredentialOrigin(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

export function normalizeBrowserPasswordDisabledOrigins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const origins = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const origin = normalizeBrowserCredentialOrigin(item)
    if (origin) origins.add(origin)
  }
  return Array.from(origins).sort()
}

export function isBrowserPasswordManagerEnabledForOrigin(
  rawOrigin: string | undefined | null,
  rawDisabledOrigins: unknown
): boolean {
  const origin = normalizeBrowserCredentialOrigin(rawOrigin)
  if (!origin) return false
  return !normalizeBrowserPasswordDisabledOrigins(rawDisabledOrigins).includes(origin)
}

export function validateBrowserCredentialInput(
  raw: unknown
):
  | { ok: true; value: SaveBrowserCredentialInput }
  | { ok: false; error: string; field?: 'origin' | 'username' | 'password' } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '账号信息格式无效' }
  }
  const input = raw as Partial<SaveBrowserCredentialInput>
  const origin = normalizeBrowserCredentialOrigin(
    typeof input.origin === 'string' ? input.origin : undefined
  )
  if (!origin) {
    return { ok: false, field: 'origin', error: '仅支持保存 HTTP/HTTPS 网站账号' }
  }
  const username = typeof input.username === 'string' ? input.username.trim() : ''
  if (!username) {
    return { ok: false, field: 'username', error: '请输入账号' }
  }
  if (username.length > 256) {
    return { ok: false, field: 'username', error: '账号不能超过 256 个字符' }
  }
  if (typeof input.password !== 'string' || input.password.length === 0) {
    return { ok: false, field: 'password', error: '请输入密码' }
  }
  if (input.password.length > 4096) {
    return { ok: false, field: 'password', error: '密码不能超过 4096 个字符' }
  }
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined
  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      origin,
      username,
      password: input.password
    }
  }
}

function quoteScriptString(value: string): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export function buildBrowserCredentialFillScript(username: string, password: string): string {
  return `(() => {
  const usernameValue = ${quoteScriptString(username)};
  const passwordValue = ${quoteScriptString(password)};
  const isVisible = (input) => {
    if (!input || input.disabled || input.readOnly) return false;
    const style = window.getComputedStyle(input);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = input.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const isTextInput = (input) => {
    const type = String(input.getAttribute('type') || 'text').toLowerCase();
    return type === 'text' || type === 'email' || type === 'tel' || type === 'username';
  };
  const collectInputs = () => {
    const roots = [document];
    const visited = new Set(roots);
    for (let index = 0; index < roots.length; index += 1) {
      const root = roots[index];
      let elements;
      try {
        elements = root.querySelectorAll('*');
      } catch {
        continue;
      }
      for (const element of elements) {
        if (element.shadowRoot && !visited.has(element.shadowRoot)) {
          visited.add(element.shadowRoot);
          roots.push(element.shadowRoot);
        }
      }
    }
    const inputs = [];
    for (const root of roots) {
      try {
        inputs.push(...root.querySelectorAll('input'));
      } catch {}
    }
    return inputs;
  };
  const scoreUsernameInput = (candidate, passwordInput, scope) => {
    let score = 0;
    const type = String(candidate.getAttribute('type') || 'text').toLowerCase();
    const autocomplete = String(candidate.getAttribute('autocomplete') || '').toLowerCase();
    const hints = [
      candidate.getAttribute('name'),
      candidate.getAttribute('id'),
      candidate.getAttribute('placeholder'),
      candidate.getAttribute('aria-label')
    ].filter(Boolean).join(' ');
    if (autocomplete.includes('username') || autocomplete.includes('email')) score += 8;
    if (type === 'email') score += 4;
    if (/user|email|login|account|账号|用户|邮箱/i.test(hints)) score += 3;
    if (candidate.compareDocumentPosition(passwordInput) & 4) score += 10;
    if (scope === document || (scope && scope.contains(candidate))) score += 2;
    return score;
  };
  const setInputValue = (input, value) => {
    const prototype = input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  };
  try {
    const inputs = collectInputs();
    const passwordInputs = inputs.filter(
      (input) => input instanceof HTMLInputElement && input.type === 'password' && isVisible(input)
    );
    if (passwordInputs.length === 0) {
      return { ok: false, reason: 'password-input-not-found' };
    }
    let best = null;
    for (const passwordInput of passwordInputs) {
      const scope = passwordInput.form || document;
      let usernameInput = null;
      let bestScore = -1;
      for (const candidate of inputs) {
        if (
          !(candidate instanceof HTMLInputElement) ||
          candidate === passwordInput ||
          !isTextInput(candidate) ||
          !isVisible(candidate)
        ) {
          continue;
        }
        const score = scoreUsernameInput(candidate, passwordInput, scope);
        if (score > bestScore) {
          bestScore = score;
          usernameInput = candidate;
        }
      }
      const totalScore = (usernameInput ? 20 : 0) + (passwordInput.form ? 5 : 0);
      if (!best || totalScore > best.totalScore) {
        best = { passwordInput, usernameInput, totalScore };
      }
    }
    if (!best) return { ok: false, reason: 'password-input-not-found' };
    if (best.usernameInput) setInputValue(best.usernameInput, usernameValue);
    setInputValue(best.passwordInput, passwordValue);
    try {
      best.passwordInput.focus({ preventScroll: true });
    } catch {
      best.passwordInput.focus();
    }
    return {
      ok: true,
      filledUsername: Boolean(best.usernameInput),
      filledPassword: true
    };
  } catch {
    return { ok: false, reason: 'script-error' };
  }
})()`
}
