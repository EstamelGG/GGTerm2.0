import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { isMutatingBrowserEvalExpression } from '@shared/browser-eval-policy'
import { createBrowserResultOutputs } from './browser-result-output'
import type { AgentToolExecutor } from './tool-runtime'

export function createBrowserTools(executor: AgentToolExecutor): ToolSet {
  const { browserOwnerKey, browserController } = executor.deps
  const project = createBrowserResultOutputs(executor)
  const browserRevealFields = {
    reveal: z
      .boolean()
      .optional()
      .describe(
        'Set true only when the user must see or interact with this page right away. Defaults to false (keeps right panel untouched).'
      ),
    highlightSelector: z
      .string()
      .optional()
      .describe('Optional CSS selector to highlight with a flashing border to draw user attention.'),
    highlightLabel: z
      .string()
      .optional()
      .describe('Optional short label shown above the highlighted element (e.g. "请在此处登录").')
  }

  return {
    browser_list_tabs: tool({
      toModelOutput: project.tabs,
      description:
        'List embedded browser tabs and popups (openerTabId identifies their parent) in the current session with their tabId, URL, title, whether it is your current target tab, and whether it is the user foreground tab. Use tabIds from this list to operate specific pages.',
      inputSchema: z.object({
        offset: z.number().int().min(0).optional().describe('Continue a long tab list from nextOffset.'),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_list_tabs',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: '列出已打开的网页标签页',
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const tabs = browserController.listOpenPages(browserOwnerKey, { includeBlank: true })
            return {
              ok: true,
              tabs,
              summary: `共 ${tabs.length} 个已打开标签页`
            }
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '已列出网页标签页'
        })
      }
    }),
    browser_open: tool({
      toModelOutput: project.action,
      description:
        'Open a URL in a new embedded browser tab and make it your target tab. By default (reveal=false), the tab opens quietly in the background without expanding the right panel (the UI shows a subtle ripple dot). Only pass reveal=true when the user explicitly needs to see or interact with the page (e.g., login, CAPTCHA, or key visual UI), optionally with highlightSelector and highlightLabel to flash a border around the target DOM element. After opening, call browser_inspect to read the CDP accessibility tree and element refs (never screenshot immediately).',
      inputSchema: z.object({
        url: z.string().min(1),
        reason: z.string().min(1),
        ...browserRevealFields
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_open',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `打开网页 ${input.url}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          deferBrowserLock: true,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.open(browserOwnerKey, input.url, {
              reveal: input.reveal,
              highlightSelector: input.highlightSelector,
              highlightLabel: input.highlightLabel
            })
          },
          summarize: (value) =>
            value.ok && 'title' in value && value.title
              ? `已打开 ${value.title}`
              : '打开网页完成'
        })
      }
    }),
    browser_navigate: tool({
      toModelOutput: project.action,
      description:
        'Navigate your target embedded browser tab (or the tab specified by tabId) to a different URL. Keeps the right panel untouched unless reveal=true is explicitly passed for user attention. After navigation, call browser_inspect to read the CDP accessibility tree and element refs.',
      inputSchema: z.object({
        url: z.string().min(1),
        tabId: z.string().optional(),
        reason: z.string().min(1),
        ...browserRevealFields
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_navigate',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `浏览器导航到 ${input.url}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.navigate(browserOwnerKey, input.url, input.tabId, {
              reveal: input.reveal,
              highlightSelector: input.highlightSelector,
              highlightLabel: input.highlightLabel
            })
          },
          summarize: (value) => (value.ok ? '页面导航完成' : '页面导航失败')
        })
      }
    }),
    browser_history: tool({
      toModelOutput: project.action,
      description:
        'Perform browser history action (back, forward, or reload) on your target tab or the tab specified by tabId. Avoid reload unless the page is broken or the user explicitly asks; prefer continuing from the current page state.',
      inputSchema: z.object({
        action: z.enum(['back', 'forward', 'reload']),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_history',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `浏览器历史操作：${input.action}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.history(browserOwnerKey, input.action, input.tabId)
          },
          summarize: (value) => (value.ok ? '浏览器历史操作完成' : '浏览器历史操作失败')
        })
      }
    }),
    browser_inspect: tool({
      description:
        'Primary structured page inspection tool powered by CDP Accessibility tree + DOM (pierces open Shadow DOM). Call this first on any page instead of taking screenshots. Returns `snapshot` (hierarchical ARIA tree with roles, names, states, values, and stable `ref=eN` handles for browser_click/browser_type/browser_paste), viewport/scroll metrics (`canScrollDown`, `scrollHeight`), and element counts. On large pages, pass `selector` to scope inspection to a specific container (e.g. "main", "[role=dialog]", "table") or `filter` to narrow by keyword instead of taking a screenshot. Set `includeText=true` only when raw body text is needed in addition to `snapshot`, and `includeHidden=true` only for collapsed menus or hidden inputs.',
      inputSchema: z.object({
        selector: z
          .string()
          .optional()
          .describe('Optional CSS selector to scope DOM inspection to a specific region (pierces open Shadow DOM).'),
        filter: z
          .string()
          .optional()
          .describe('Optional case-insensitive keyword to filter the accessibility snapshot and interactive elements.'),
        includeText: z.boolean().optional(),
        includeHidden: z.boolean().optional(),
        maxElements: z.number().int().min(1).max(160).optional(),
        maxChars: z.number().int().min(1000).max(20000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_inspect',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: input.selector
            ? `检查网页局部区域（${input.selector}）`
            : input.filter
              ? `检查网页内容（筛选：${input.filter}）`
              : '检查当前网页结构树与可交互元素',
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async (onOutput) => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const result = await browserController.inspect(browserOwnerKey, {
              selector: input.selector,
              filter: input.filter,
              includeText: input.includeText,
              includeHidden: input.includeHidden,
              maxElements: input.maxElements,
              maxChars: input.maxChars,
              tabId: input.tabId
            })
            if (result.ok) {
              const headerParts: string[] = []
              if (result.title) headerParts.push(result.title)
              if (result.url) headerParts.push(result.url)
              const metaParts: string[] = []
              if (result.viewport) {
                metaParts.push(
                  `视口 ${result.viewport.width}x${result.viewport.height} · scrollY=${result.viewport.scrollY}/${Math.max(0, result.viewport.scrollHeight - result.viewport.height)}`
                )
              }
              if (result.totalElements !== undefined) {
                metaParts.push(
                  `交互元素 ${result.elements?.length ?? 0}/${result.totalElements}`
                )
              }
              if (result.scopedSelector) metaParts.push(`范围 ${result.scopedSelector}`)
              if (result.filter) metaParts.push(`筛选 "${result.filter}"`)
              const lines: string[] = []
              if (headerParts.length > 0) lines.push(headerParts.join(' · '))
              if (metaParts.length > 0) lines.push(metaParts.join(' | '))
              if (result.snapshot) {
                lines.push('', result.snapshot)
              } else if (result.elements && result.elements.length > 0) {
                lines.push(
                  '',
                  ...result.elements.map(
                    (el) =>
                      `- ${el.role || el.tag}${el.name || el.text ? ` "${el.name || el.text}"` : ''} [ref=${el.ref}]`
                  )
                )
              }
              if (lines.length > 0) onOutput('stdout', lines.join('\n'))
            }
            return result
          },
          summarize: (value) =>
            value.ok
              ? 'title' in value && value.title
                ? `已检查页面：${value.title}`
                : 'url' in value && value.url
                  ? `已检查页面：${value.url}`
                  : '页面检查完成'
              : '检查网页失败'
        })
      },
      toModelOutput: project.inspect
    }),
    browser_query: tool({
      toModelOutput: project.query,
      description:
        'Structured DOM query tool (pierces open Shadow DOM) for targeted inspection without taking screenshots. Use this to count elements, extract table rows or list items, inspect HTML attributes, check element bounding boxes (`includeRect=true`), or verify computed CSS styles (`styles: ["display", "color", "background-color", "font-size", "overflow"]`). Always prefer browser_query over browser_screenshot for DOM/attribute/CSS/geometry checks.',
      inputSchema: z.object({
        selector: z.string().min(1).describe('CSS selector to query (pierces open Shadow DOM).'),
        attributes: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('Optional HTML attribute names to read from each matched element.'),
        styles: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('Optional computed CSS property names (e.g. "display", "color", "font-size", "position").'),
        includeRect: z
          .boolean()
          .optional()
          .describe('Set true to include bounding box {x, y, width, height} for layout/alignment verification.'),
        includeHidden: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        maxTextChars: z
          .number()
          .int()
          .min(50)
          .max(4000)
          .optional()
          .describe('Max characters of text per matched element (default 500, up to 4000).'),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_query',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `查询网页元素 ${input.selector}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async (onOutput) => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const result = await browserController.query(browserOwnerKey, {
              selector: input.selector,
              attributes: input.attributes,
              styles: input.styles,
              includeRect: input.includeRect,
              includeHidden: input.includeHidden,
              limit: input.limit,
              maxTextChars: input.maxTextChars,
              tabId: input.tabId
            })
            if (result.ok && result.elements && result.elements.length > 0) {
              const lines = [
                `${result.selector} → 匹配 ${result.totalMatched ?? result.elements.length} 个元素`,
                ...result.elements.map((el) => {
                  const tags = [el.tag]
                  if (el.id) tags.push(`#${el.id}`)
                  if (el.ref) tags.push(`[ref=${el.ref}]`)
                  if (el.rect) tags.push(`rect(${el.rect.x},${el.rect.y},${el.rect.width}x${el.rect.height})`)
                  const textPart = el.text ? `: ${el.text.slice(0, 120)}` : ''
                  const stylePart = el.styles
                    ? ` { ${Object.entries(el.styles)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join('; ')} }`
                    : ''
                  return `- ${tags.join(' ')}${textPart}${stylePart}`
                })
              ]
              onOutput('stdout', lines.join('\n'))
            }
            return result
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '查询网页元素完成'
        })
      }
    }),
    browser_eval: tool({
      description:
        'Evaluate a JavaScript expression in your target embedded browser page (or the tab specified by tabId) to extract structured data (tables, lists, API docs, Shadow DOM text, or page state) in a single step instead of guessing many CSS selectors. A `helpers` argument with `querySelectorDeep(sel)` and `querySelectorAllDeep(sel)` is available. Read-only data extraction runs automatically; expressions that mutate the DOM, trigger network requests, or access storage require approval. Do not use it to force-click or mutate covered/hidden elements to bypass modals, loading masks, or other UI overlays.',
      inputSchema: z.object({
        expression: z
          .string()
          .min(1)
          .describe(
            'JavaScript expression or function body returning JSON-serializable data (e.g. "Array.from(document.querySelectorAll(\'a\')).map(a => ({ text: a.innerText.trim(), href: a.href }))").'
          ),
        maxResultChars: z.number().int().min(200).max(16000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const category = isMutatingBrowserEvalExpression(input.expression)
          ? 'mutation'
          : 'readonly'
        return executor.runGated({
          toolName: 'browser_eval',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `执行页面脚本（${category === 'readonly' ? '只读提取' : '页面变更'}）`,
          reason: input.reason,
          category,
          hostAlias: '内嵌浏览器',
          audit: category === 'mutation',
          browserTargetTabId: input.tabId,
          execute: async (onOutput) => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            const result = await browserController.evaluate(browserOwnerKey, {
              expression: input.expression,
              maxResultChars: input.maxResultChars,
              tabId: input.tabId
            })
            if (result.ok && result.formatted) {
              onOutput('stdout', result.formatted)
            }
            return result
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '页面脚本执行完成'
        })
      },
      toModelOutput: project.eval
    }),
    browser_click: tool({
      toModelOutput: project.action,
      description:
        'Click an element in your target embedded browser page (or the tab specified by tabId). If popupTabId is returned, inspect it using that tabId. Prefer ref from browser_inspect; selector or visible text are also accepted. Check the topmost visible UI layer first: do not click elements covered by a modal, backdrop, loading mask, dropdown, or sticky overlay even if they exist in the DOM; resolve the visible overlay first.',
      inputSchema: z.object({
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string().optional(),
        button: z.enum(['left', 'right', 'middle']).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const targetMeta = browserController
          ? await browserController.describeTarget(browserOwnerKey, {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              tabId: input.tabId
            })
          : null
        const targetDisplay = targetMeta?.label
          ? `「${targetMeta.label.slice(0, 48)}」${targetMeta.ariaExpanded !== undefined ? '（展开/折叠）' : targetMeta.tag === 'a' ? '（链接）' : ''}`
          : input.ref || input.selector || input.text || ''
        return executor.runGated({
          toolName: 'browser_click',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `点击网页元素 ${targetDisplay}`.trim(),
          reason: input.reason,
          category: targetMeta?.isBenignNavigation ? 'readonly' : 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.click(browserOwnerKey, {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              button: input.button,
              clickCount: input.clickCount,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '点击网页元素完成'
        })
      }
    }),
    browser_type: tool({
      toModelOutput: project.action,
      description:
        'Fill an input, textarea, or contenteditable element in your target tab (or the tab specified by tabId) through the structured page model. Set clear=true to replace existing content, pressEnter=true to submit. This does not activate the desktop window.',
      inputSchema: z.object({
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string(),
        clear: z.boolean().optional(),
        pressEnter: z.boolean().optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_type',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `向网页输入 ${input.text.length} 个字符`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.typeText(browserOwnerKey, {
              ref: input.ref,
              selector: input.selector,
              text: input.text,
              clear: input.clear,
              pressEnter: input.pressEnter,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '网页输入完成'
        })
      }
    }),
    browser_press_key: tool({
      toModelOutput: project.action,
      description:
        'Send a keyboard key (including arrow keys, Enter, Escape, Tab, Backspace, Delete, Home, End) with optional modifiers to your target tab or the tab specified by tabId.',
      inputSchema: z.object({
        key: z.string().min(1),
        modifiers: z.array(z.string()).optional(),
        repeat: z.number().int().min(1).max(50).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_press_key',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `浏览器按键 ${input.key}${
            input.modifiers?.length ? ` + ${input.modifiers.join('+')}` : ''
          }`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.pressKey(browserOwnerKey, {
              key: input.key,
              modifiers: input.modifiers,
              repeat: input.repeat,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '浏览器按键完成'
        })
      }
    }),
    browser_copy: tool({
      toModelOutput: project.copy,
      description:
        'Copy the current selection (or focused page selection) from your target embedded browser page (or the tab specified by tabId) and return the copied text.',
      inputSchema: z.object({
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_copy',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: '复制网页选中文本',
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.copy(browserOwnerKey, input.tabId)
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '复制网页内容完成'
        })
      }
    }),
    browser_paste: tool({
      toModelOutput: project.action,
      description:
        'Paste clipboard content (or provided text) into the focused element of your target tab (or the tab specified by tabId). Optionally press Enter afterwards.',
      inputSchema: z.object({
        text: z.string().optional(),
        ref: z.string().optional(),
        selector: z.string().optional(),
        pressEnter: z.boolean().optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_paste',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `粘贴到网页${input.text !== undefined ? `（${input.text.length} 字符）` : ''}`,
          reason: input.reason,
          category: 'mutation',
          hostAlias: '内嵌浏览器',
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.paste(browserOwnerKey, {
              text: input.text,
              ref: input.ref,
              selector: input.selector,
              pressEnter: input.pressEnter,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '粘贴到网页完成'
        })
      }
    }),
    browser_scroll: tool({
      toModelOutput: project.action,
      description:
        'Scroll your target embedded browser page (or the tab specified by tabId) up, down, left, or right. Returns updated viewport scroll metrics (`scrollY`, `scrollHeight`, `canScrollDown`). Call browser_inspect afterwards to read newly revealed content; never take a screenshot just to see scroll results.',
      inputSchema: z.object({
        direction: z.enum(['up', 'down', 'left', 'right']),
        amount: z.number().int().min(20).max(5000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_scroll',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `网页向${input.direction}滚动${input.amount ? ` ${input.amount}px` : ''}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.scroll(browserOwnerKey, {
              direction: input.direction,
              amount: input.amount,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '网页滚动完成'
        })
      }
    }),
    browser_wait_for: tool({
      toModelOutput: project.action,
      description:
        'Wait for page text or a CSS selector in your target tab (or the tab specified by tabId). For selectors, state controls the condition: attached, visible, enabled, or stable. If neither text nor selector is provided, wait briefly without inspecting a screenshot.',
      inputSchema: z.object({
        text: z.string().optional(),
        selector: z.string().optional(),
        state: z.enum(['attached', 'visible', 'enabled', 'stable']).optional(),
        timeoutMs: z.number().int().min(100).max(30_000).optional(),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_wait_for',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `等待网页条件${input.selector ? `（${input.selector}）` : input.text ? `（${input.text}）` : ''}`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.waitFor(browserOwnerKey, {
              text: input.text,
              selector: input.selector,
              state: input.state,
              timeoutMs: input.timeoutMs,
              tabId: input.tabId
            })
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '等待网页完成'
        })
      }
    }),
    browser_screenshot: tool({
      description:
        'LAST-RESORT visual tool (high latency and token cost). Requires calling browser_inspect on the current page first (direct calls without prior browser_inspect are rejected). Use ONLY when pixel-level visual inspection is strictly unavoidable (canvas rendering, raster charts/graphs, image content, or complex visual regressions that cannot be verified with browser_inspect or browser_query). NEVER use for reading text, discovering buttons/links/forms, checking tables/lists, verifying scroll results, or reading basic CSS/bounding-box values (use browser_inspect and browser_query instead).',
      inputSchema: z.object({
        purpose: z.enum(['layout', 'canvas', 'chart', 'image', 'css']),
        tabId: z.string().optional(),
        reason: z.string().min(1)
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        const result = await executor.runGated({
          toolName: 'browser_screenshot',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: `截取当前网页画面（${input.purpose}）`,
          reason: input.reason,
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          browserTargetTabId: input.tabId,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            return browserController.screenshot(
              browserOwnerKey, input.tabId, input.purpose, executor.deps.allowLocalExecution !== false
            )
          },
          summarize: (value) =>
            value.ok && 'summary' in value && value.summary
              ? value.summary
              : '网页截图完成'
        })
        if (result.ok && 'imageBase64' in result && typeof result.imageBase64 === 'string') {
          executor.queueModelImage(result.imageBase64, 'image/png')
        }
        return result
      },
      toModelOutput: project.screenshot
    }),
    browser_close_popup: tool({
      toModelOutput: project.action,
      description: 'Close a website popup by its exact tabId from browser_list_tabs or popupTabId from a click. Cannot close normal browser tabs.',
      inputSchema: z.object({ tabId: z.string().trim().min(1), reason: z.string().min(1) }),
      execute: async (input, { toolCallId, abortSignal }) => executor.runGated({
        toolName: 'browser_close_popup',
        toolCallId,
        callIdentity: input,
        abortSignal,
        action: `关闭网页弹窗 ${input.tabId}`,
        reason: input.reason,
        category: 'mutation',
        hostAlias: '内嵌浏览器',
        browserTargetTabId: input.tabId,
        execute: async () => browserController?.closePopup(browserOwnerKey, input.tabId)
          ?? { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
      })
    }),
    browser_release_control: tool({
      toModelOutput: project.action,
      description:
        'Release the manual browser control lock so the user can interact with the embedded webpage again. Call this when you finish operating the page or need the user to take over (for example login, CAPTCHA, or manual confirmation). Pass reveal=true with tabId to show a background popup or expand the right panel while the app is focused. Optionally pass highlightRef/highlightSelector + highlightLabel to highlight an element.',
      inputSchema: z.object({
        reason: z.string().optional(),
        tabId: z.string().optional(),
        ...browserRevealFields,
        highlightRef: z
          .string()
          .optional()
          .describe('Optional element ref from browser_inspect to highlight with a flashing border.')
      }),
      execute: async (input, { toolCallId, abortSignal }) => {
        return executor.runGated({
          toolName: 'browser_release_control',
          toolCallId,
          callIdentity: input,
          abortSignal,
          action: '释放网页控制权',
          reason: input.reason?.trim() || 'Agent 已完成或暂停网页操作，恢复用户交互',
          category: 'readonly',
          hostAlias: '内嵌浏览器',
          audit: false,
          execute: async () => {
            if (!browserController) {
              return { ok: false, error: '当前运行环境未启用内嵌浏览器控制器' }
            }
            browserController.releaseAgentControlForThread(executor.deps.threadId)
            if (input.reveal || input.highlightRef || input.highlightSelector) {
              const revealed = await browserController.revealTab(browserOwnerKey, {
                tabId: input.tabId,
                highlightRef: input.highlightRef,
                highlightSelector: input.highlightSelector,
                highlightLabel: input.highlightLabel
              })
              if (!revealed.ok) return { ok: false, error: revealed.error ?? '已释放网页控制权，目标页面不可用' }
              if (revealed.popupVisible !== undefined) {
                return {
                  ok: true,
                  tabId: revealed.tabId,
                  summary: revealed.popupVisible
                    ? '已释放网页控制权并显示弹窗'
                    : '已释放网页控制权，应用处于后台，弹窗仍隐藏'
                }
              }
              return {
                ok: true,
                summary: revealed.highlighted
                  ? '已释放网页控制权并展开高亮目标元素'
                  : '已释放网页控制权并展开右侧面板'
              }
            }
            return { ok: true, summary: '已释放网页控制权' }
          },
          summarize: (value) =>
            value.ok ? value.summary || '已释放网页控制权' : '释放网页控制权失败'
        })
      }
    })
  }
}
