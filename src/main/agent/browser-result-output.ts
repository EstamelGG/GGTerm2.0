import type { JSONValue } from 'ai'
import { isMutatingBrowserEvalExpression } from '@shared/browser-eval-policy'
import type {
  BrowserActionResult, BrowserElementSummary, BrowserEvalResult, BrowserInspectResult, BrowserPageInfo,
  BrowserPageSnapshot, BrowserQueryElement, BrowserQueryResult, BrowserScreenshotResult
} from '../browser/browser-controller'
import { INLINE_BYTES, oncePerResult, saveModelResult } from './builtin-result-output'
import type { AgentToolExecutor } from './tool-runtime'
import { sensitiveKey, sensitiveText } from './sensitive-data'

const formControl = /^(?:input|textarea|select|textbox|searchbox|combobox)$/i
const pageScope = /(?:^|,)\s*(?:\*|body|html|:root)\s*(?:,|$)/i
const payloadBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
// Strip undefined optional keys before either an SDK call or a transcript write.
const json = (value: unknown) => ({ type: 'json' as const, value: JSON.parse(JSON.stringify(value)) as JSONValue })
const text = (value: unknown) => ({ type: 'text' as const, value: JSON.stringify(value) })

function label(value: string | undefined, limit = 160) {
  if (!value || sensitiveText.test(value) || /^data:/i.test(value)) return undefined
  return value.length > limit ? value.slice(0, limit) + '…' : value
}

function pageInfo(page: BrowserPageInfo) {
  return {
    ok: page.ok, tabId: page.tabId, title: label(page.title), url: label(page.url, 320),
    ...('status' in page && typeof page.status === 'string' ? { status: page.status } : {}),
    ...(!page.ok ? { error: label(page.error, 400) ?? 'Browser operation failed' } : {})
  }
}

// Return a page of fixed-shape rows without cutting a DOM reference in half.
function pageOf<T>(rows: readonly T[], budget: number, offset = 0) {
  const page: T[] = []
  for (const row of rows.slice(offset)) {
    budget -= payloadBytes(row) + 1
    if (budget < 0) break
    page.push(row)
  }
  return page
}

function privateControl(element: BrowserElementSummary) {
  return formControl.test(element.tag) || formControl.test(element.role ?? '') ||
    sensitiveKey.test(element.type ?? '')
}

function inspect({ output }: { output: BrowserInspectResult }) {
  const page = pageInfo(output)
  if (!output.ok) return text(page)
  const all = output.elements ?? []
  const privateRefs = new Map(all.filter(privateControl).map(item => {
    // Never use the current value or text as a form label.
    const name = item.placeholder || item.name
    const safeName = item.value && name?.includes(item.value) ? undefined : label(name, 80)
    return [item.ref, safeName || label(item.type, 40) || 'form control']
  }))
  const elements = all.map(element => {
    const { ref, tag, role, type, disabled, checked, selected, visible } = element
    const privateField = privateRefs.has(ref)
    return {
      ref, tag, role, type, disabled, checked, selected, visible,
      name: privateField ? privateRefs.get(ref) : label(element.name),
      text: privateField ? undefined : label(element.text),
      href: privateField ? undefined : label(element.href)
    }
  })
  const inSnapshot = new Set<string>()
  const snapshot = output.snapshot?.split('\n').map(line => {
    const ref = /\bref=(e\d+)\b/.exec(line)?.[1]
    if (ref) inSnapshot.add(ref)
    if ((ref && privateRefs.has(ref)) || sensitiveText.test(line) || /^\s*(?:textbox|searchbox|combobox)\b/i.test(line)) {
      return ref ? '[ref=' + ref + '] ' + (privateRefs.get(ref) ?? 'form control') : ''
    }
    return line
  }).join('\n')
  const extra = elements.filter(el => !inSnapshot.has(el.ref))
  const meta = {
    ...page, viewport: output.viewport, filter: label(output.filter), scopedSelector: label(output.scopedSelector),
    interactiveCount: all.length, totalInteractiveElements: output.totalElements ?? all.length,
    ...(output.truncatedElements ? { truncatedElements: true } : {})
  }
  const hint = 'Use browser_inspect with selector or filter to focus on a region or keyword.'
  const compact = {
    ...meta, snapshot,
    ...(privateRefs.size || !output.text || sensitiveText.test(output.text) ? {} : { text: output.text }),
    ...(extra.length ? { elements: extra } : {}),
    ...(output.truncatedElements ? { hint } : {})
  }
  if (payloadBytes(compact) <= INLINE_BYTES) return text(compact)
  // A page snapshot can contain incidental private text. Never persist it as an artifact.
  const refs = elements.map(({ ref, tag, role, type, disabled, name, text }) => ({
    ref, tag, role: label(role, 40), type: label(type, 40), disabled, name: label(name || text, 60)
  }))
  const visible = pageOf(refs, Math.max(0, 3300 - payloadBytes(meta)))
  return text({
    ...meta, truncated: true, hint,
    ...(visible.length
      ? { elements: visible }
      : snapshot ? { snapshot: snapshot.slice(0, 380) } : { text: compact.text?.slice(0, 380) })
  })
}

function containsCredentials(data: unknown, depth = 0): boolean {
  if (typeof data === 'string') {
    return sensitiveText.test(data) || /(?:^|url\(["']?)data:|<!doctype html|<html[\s>]/i.test(data)
  }
  if (!data || typeof data !== 'object') return false
  if (depth > 15) return true
  return Object.entries(data).some(([key, value]) =>
    sensitiveKey.test(key) || containsCredentials(value, depth + 1))
}

function privateRow(row: BrowserQueryElement) {
  return formControl.test(row.tag) || formControl.test(row.role ?? '') ||
    /^(?:script|style|noscript|template)$/i.test(row.tag) ||
    Object.keys(row.attributes ?? {}).some(key => /^(?:value|srcdoc|on[a-z]+)$/i.test(key)) ||
    containsCredentials(row)
}

// Keep the archive independent of page metadata and any future controller-only fields.
function selectedRow(row: BrowserQueryElement) {
  const { index, tag, ref, id, className, role, text, visible, attributes, rect, styles } = row
  return { index, tag, ref, id, className, role, text, visible, attributes, rect, styles }
}

function action({ output }: { output: BrowserActionResult }) {
  return json({
    ...pageInfo(output), summary: label(output.summary), matched: label(output.matched),
    viewport: output.viewport, popupTabId: output.popupTabId
  })
}

function screenshot({ output }: { output: BrowserScreenshotResult }) {
  if (!output.ok) return text(pageInfo(output))
  const { path, width, height, bytes } = output
  const imageWillBeAttached = Boolean(output.imageBase64)
  return text({
    ...pageInfo(output), path, width, height, bytes, summary: label(output.summary), imageWillBeAttached,
    ...(imageWillBeAttached ? { note: '截图会在下一条用户消息中作为图像提供，请直接查看图像。' } : {})
  })
}

export function createBrowserResultOutputs(executor: AgentToolExecutor) {
  const local = executor.deps.allowLocalExecution !== false
  const storeQuery = oncePerResult(async (output: BrowserQueryResult) =>
    saveModelResult(executor, JSON.stringify(output.elements?.map(selectedRow)), 'json'))
  const storeEval = oncePerResult(async (output: BrowserEvalResult) =>
    saveModelResult(executor, output.formatted!, 'json'))
  const queryNote = 'Discover query_tool_result with tool_search. Page by resultId, offset and limit. '
  const arrayNote = queryNote + 'The saved array is at the root (omit path).'
  const fallback = local ? 'Result storage failed.' : 'Local result storage is disabled.'

  async function query({ input, output }: {
    input: { selector: string; includeHidden?: boolean; maxTextChars?: number }
    output: BrowserQueryResult
  }) {
    const page = pageInfo(output)
    if (!output.ok) return json(page)
    const rows = output.elements ?? []
    const total = output.totalMatched ?? rows.length
    const selector = output.selector ?? input?.selector
    const filtered = rows.some(privateRow)
    const base = {
      ...page, selector: label(selector), totalMatched: total, returned: rows.length,
      ...(total > rows.length ? { truncatedElements: true } : {}),
      ...(rows.some(row => (row.text?.length ?? 0) >= (input?.maxTextChars ?? 500)) ? { textMayBeTruncated: true } : {})
    }
    const preview = rows.map(({ ref, index, tag, text, visible, rect }) => ({
      ref, index, tag, visible, rect, ...(!filtered ? { text: label(text, 72) } : {})
    }))
    const compact = { ...base, elements: rows.map(selectedRow) }
    if (!filtered && payloadBytes(compact) <= INLINE_BYTES) return json(compact)
    const summary = { ...base, elements: pageOf(preview, Math.max(0, 2900 - payloadBytes(base))) }
    const canStore = !filtered && !input?.includeHidden && selector && !pageScope.test(selector) &&
      rows.length > 0 && rows.every(row => row.visible !== false)
    if (local && canStore) {
      try {
        const file = await storeQuery(output)
        return json({
          ...summary, ...file, delivery: 'file', format: 'json', savedFields: ['elements'],
          note: arrayNote + (total > rows.length ? ' Only the returned matches are saved. Narrow the selector for others.' : '')
        })
      } catch { /* The DOM query itself succeeded. Keep its references available. */ }
    }
    return json({
      ...summary, delivery: 'inline', unavailable: true, truncated: true,
      note: (canStore ? fallback : 'Page-wide, hidden or sensitive data was not saved.') +
        ' Preview only. Use a narrower selector and request only necessary attributes.'
    })
  }

  async function evaluate({ input, output }: { input: { expression: string }; output: BrowserEvalResult }) {
    const page = pageInfo(output)
    if (!output.ok) return text(page)
    const expression = input?.expression ?? ''
    const source = output.formatted ?? ''
    const privateAccess = sensitiveKey.test(expression) ||
      /localStorage|sessionStorage|indexedDB|clipboard|\.forms\b|(?:input|textarea|form).*\.value\b/i.test(expression)
    let data: unknown
    if (!privateAccess && !output.truncated && /^\s*[\[{]/.test(source)) {
      try { data = JSON.parse(source) } catch { /* Plain text, not a structured result. */ }
    }
    if (privateAccess || sensitiveText.test(source) || containsCredentials(data)) {
      return text({ ...page, redacted: true, note: 'Sensitive result withheld. Do not request credentials.' })
    }
    const compact = { ...page, result: source, ...(output.truncated ? { truncated: true } : {}) }
    if (payloadBytes(compact) <= INLINE_BYTES) return text(compact)
    const readOnly = !isMutatingBrowserEvalExpression(expression)
    const canStore = data && expression && readOnly &&
      !/innerHTML|outerHTML|document\.(?:body|documentElement)\.(?:innerText|textContent)/i.test(expression)
    if (local && canStore) {
      try {
        const file = await storeEval(output)
        return json({
          ...page, ...file, delivery: 'file', format: 'json', savedFields: ['result'],
          ...(Array.isArray(data)
            ? { rowCount: data.length, note: arrayNote }
            : { note: queryNote + 'Omit path to list keys, then select an array by path.' })
        })
      } catch { /* Never retry a browser action because its result could not be saved. */ }
    }
    return text({
      ...page, delivery: 'inline', result: source.slice(0, 300), unavailable: true, truncated: true,
      note: (output.truncated ? 'Source already truncated.' : canStore ? fallback : 'Result not saved.') +
        ' Preview only. Narrow read-only extraction. Do not rerun a mutation.'
    })
  }

  function tabs({ input, output }: {
    input: { offset?: number }
    output: BrowserPageInfo & { tabs?: BrowserPageSnapshot[] }
  }) {
    if (!output.ok) return json(pageInfo(output))
    const all = output.tabs ?? []
    const offset = input?.offset ?? 0
    const visible = pageOf(all.map(({ tabId, title, url, active, agentActive, openerTabId, popupVisible }) => ({
      tabId, title: label(title, 100), url: label(url, 200), active, agentActive, openerTabId, popupVisible
    })), 3400, offset)
    const next = offset + visible.length
    return json({
      ok: true, tabs: visible, total: all.length, ...(next < all.length ? { nextOffset: next } : {})
    })
  }

  function copy({ output }: { output: BrowserPageInfo & { text?: string } }) {
    if (!output.ok) return json(pageInfo(output))
    const selected = output.text ?? ''
    const snippet = selected === '' ? '' : label(selected,
      payloadBytes(selected) <= 2800 ? selected.length : 420)
    return json({
      ...pageInfo(output), text: snippet, totalChars: selected.length,
      ...(snippet !== selected ? { truncated: true, note: 'Select a shorter non-sensitive range.' } : {})
    })
  }

  return { inspect, query, eval: evaluate, tabs, copy, action, screenshot }
}
