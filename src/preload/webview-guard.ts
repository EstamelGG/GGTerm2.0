import { webFrame } from 'electron'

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
