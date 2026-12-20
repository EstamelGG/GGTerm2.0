import type { WebContents } from 'electron'

export interface AgentCursorRect {
  x: number
  y: number
  width: number
  height: number
}

export interface AgentCursorUpdate {
  fromX?: number
  fromY?: number
  x?: number
  y?: number
  rect?: AgentCursorRect | null
  kind: 'move' | 'click' | 'type' | 'key' | 'scroll' | 'inspect'
  label?: string
  idleHideMs?: number
}

const CURSOR_BOOTSTRAP_SCRIPT = String.raw`
(() => {
  const GLOBAL_KEY = '__ggtermVirtualCursor';
  if (window[GLOBAL_KEY] && document.getElementById('__ggterm_agent_cursor_host__')) {
    return window[GLOBAL_KEY];
  }

  const existingHost = document.getElementById('__ggterm_agent_cursor_host__');
  if (existingHost) existingHost.remove();

  const host = document.createElement('div');
  host.id = '__ggterm_agent_cursor_host__';
  host.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = [
    '<style>',
    '*, *::before, *::after { box-sizing: border-box; }',
    '.layer { position: fixed; inset: 0; pointer-events: none; }',
    '.ring {',
    '  position: fixed; left: 0; top: 0; width: 0; height: 0; opacity: 0;',
    '  border: 1.5px solid #2563eb; border-left-width: 1px; border-radius: 6px;',
    '  background: rgba(37, 99, 235, 0.10);',
    '  box-shadow: 4px 0 0 rgba(37, 99, 235, 0.14);',
    '  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), width 220ms cubic-bezier(0.22, 1, 0.36, 1), height 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;',
    '}',
    '.ripple {',
    '  position: fixed; left: 0; top: 0; width: 30px; height: 30px; margin-left: -15px; margin-top: -15px;',
    '  border-radius: 999px; border: 2px solid #2563eb; background: rgba(37, 99, 235, 0.18);',
    '  opacity: 0; pointer-events: none;',
    '}',
    '.ripple.active { animation: gg-ripple 440ms cubic-bezier(0.16, 1, 0.3, 1) forwards; }',
    '@keyframes gg-ripple {',
    '  0% { transform: translate3d(var(--rx), var(--ry), 0) scale(0.25); opacity: 0.9; }',
    '  100% { transform: translate3d(var(--rx), var(--ry), 0) scale(1.85); opacity: 0; }',
    '}',
    '.cursor {',
    '  position: fixed; left: 0; top: 0; opacity: 0; pointer-events: none;',
    '  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;',
    '  will-change: transform, opacity;',
    '}',
    '.pointer {',
    '  display: block; width: 22px; height: 22px;',
    '  filter: drop-shadow(0 2px 4px rgba(15, 23, 42, 0.32));',
    '  transform-origin: 2px 2px;',
    '  transition: transform 110ms ease;',
    '}',
    '.pointer.clicking { transform: scale(0.86); }',
    '.pill {',
    '  position: absolute; left: 16px; top: 16px;',
    '  display: inline-flex; align-items: center; gap: 5px;',
    '  padding: 3px 9px; border-radius: 999px;',
    '  background: rgba(15, 23, 42, 0.88); color: #ffffff;',
    '  border: 1px solid rgba(255, 255, 255, 0.14);',
    '  font: 500 11.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;',
    '  white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis;',
    '  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.24);',
    '  backdrop-filter: blur(6px);',
    '}',
    '.pill.flip-x { left: auto; right: 12px; }',
    '.pill.flip-y { top: auto; bottom: 18px; }',
    '.pill:empty { display: none; }',
    '.dot {',
    '  width: 6px; height: 6px; border-radius: 999px; background: #60a5fa; flex-shrink: 0;',
    '}',
    '</style>',
    '<div class="layer">',
    '  <div class="ring"></div>',
    '  <div class="ripple"></div>',
    '  <div class="cursor">',
    '    <svg class="pointer" viewBox="0 0 24 24" fill="none">',
    '      <path d="M4.2 2.6L19.6 11.1L12.7 13.1L9.5 19.7L4.2 2.6Z" fill="#2563eb" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>',
    '    </svg>',
    '    <div class="pill"></div>',
    '  </div>',
    '</div>'
  ].join('');

  (document.documentElement || document.body).appendChild(host);

  const ring = shadow.querySelector('.ring');
  const ripple = shadow.querySelector('.ripple');
  const cursor = shadow.querySelector('.cursor');
  const pointer = shadow.querySelector('.pointer');
  const pill = shadow.querySelector('.pill');

  let currentX = Math.round(window.innerWidth * 0.5);
  let currentY = Math.round(window.innerHeight * 0.35);
  let initialized = false;
  let idleTimer = null;
  let ringTimer = null;
  let clickTimer = null;

  const setCursorTransform = (x, y, instant) => {
    if (instant) {
      const prevTransition = cursor.style.transition;
      cursor.style.transition = 'none';
      cursor.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
      void cursor.offsetWidth;
      cursor.style.transition = prevTransition;
    } else {
      cursor.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }
  };

  const api = {
    update(opts) {
      const vw = Math.max(100, window.innerWidth || 800);
      const vh = Math.max(100, window.innerHeight || 600);
      const clampX = (v) => Math.max(6, Math.min(vw - 6, Math.round(v)));
      const clampY = (v) => Math.max(6, Math.min(vh - 6, Math.round(v)));

      if (!initialized) {
        const startX = typeof opts.fromX === 'number' ? clampX(opts.fromX) : clampX(vw * 0.5);
        const startY = typeof opts.fromY === 'number' ? clampY(opts.fromY) : clampY(vh * 0.3);
        currentX = startX;
        currentY = startY;
        setCursorTransform(startX, startY, true);
        initialized = true;
      }

      const nextX = typeof opts.x === 'number' ? clampX(opts.x) : currentX;
      const nextY = typeof opts.y === 'number' ? clampY(opts.y) : currentY;
      currentX = nextX;
      currentY = nextY;

      cursor.style.opacity = '1';
      setCursorTransform(nextX, nextY, false);

      if (opts.label) {
        pill.textContent = '';
        const dot = document.createElement('span');
        dot.className = 'dot';
        const text = document.createElement('span');
        text.textContent = String(opts.label).slice(0, 32);
        pill.appendChild(dot);
        pill.appendChild(text);
        pill.classList.toggle('flip-x', nextX > vw - 200);
        pill.classList.toggle('flip-y', nextY > vh - 56);
      } else {
        pill.textContent = '';
      }

      if (ringTimer) clearTimeout(ringTimer);
      if (opts.rect && opts.rect.width > 0 && opts.rect.height > 0) {
        const leftPad = 0;
        const rightPad = 5;
        const verticalPad = 2;
        const rx = Math.max(0, Math.round(opts.rect.x - leftPad));
        const ry = Math.max(0, Math.round(opts.rect.y - verticalPad));
        const rw = Math.max(4, Math.round(opts.rect.width + leftPad + rightPad));
        const rh = Math.max(4, Math.round(opts.rect.height + verticalPad * 2));
        ring.style.transform = 'translate3d(' + rx + 'px,' + ry + 'px,0)';
        ring.style.width = rw + 'px';
        ring.style.height = rh + 'px';
        ring.style.opacity = '1';
        ringTimer = setTimeout(() => {
          ring.style.opacity = '0';
        }, 1600);
      } else {
        ring.style.opacity = '0';
      }

      if (opts.kind === 'click') {
        if (clickTimer) clearTimeout(clickTimer);
        pointer.classList.add('clicking');
        ripple.style.setProperty('--rx', nextX + 'px');
        ripple.style.setProperty('--ry', nextY + 'px');
        ripple.classList.remove('active');
        void ripple.offsetWidth;
        ripple.classList.add('active');
        clickTimer = setTimeout(() => {
          pointer.classList.remove('clicking');
        }, 160);
      }

      if (idleTimer) clearTimeout(idleTimer);
      const hideMs = typeof opts.idleHideMs === 'number' ? opts.idleHideMs : 3600;
      idleTimer = setTimeout(() => {
        cursor.style.opacity = '0';
        ring.style.opacity = '0';
      }, hideMs);

      return { x: currentX, y: currentY };
    }
  };

  window[GLOBAL_KEY] = api;
  return api;
})()
`

export async function showAgentCursor(
  contents: WebContents,
  update: AgentCursorUpdate
): Promise<{ x: number; y: number } | null> {
  if (contents.isDestroyed()) return null
  try {
    const payload = JSON.stringify(update)
    const result = (await contents.executeJavaScript(
      `(${CURSOR_BOOTSTRAP_SCRIPT}).update(${payload})`,
      false
    )) as { x?: number; y?: number } | null
    if (result && typeof result.x === 'number' && typeof result.y === 'number') {
      return { x: result.x, y: result.y }
    }
    return null
  } catch {
    return null
  }
}
