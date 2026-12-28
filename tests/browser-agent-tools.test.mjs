import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { generateText, stepCountIs } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { loadModules } from './load-modules.mjs'

const page = { ok: true, tabId: 'tab-2', title: 'example', url: 'https://example.test/data' }
const scope = { threadId: 'browser-t', messageId: 'browser-m' }
const rows = Array.from({ length: 25 }, (_, i) => ({
  index: i + 1, tag: 'td', ref: 'e' + (i + 1), text: 'entry' + i + 'x'.repeat(260), visible: true
}))
const dom = { ...page, selector: 'td', totalMatched: 80, elements: rows }
const queryInput = { tabId: page.tabId, reason: 'inspect', selector: 'td', limit: 25 }
const expression = 'Array.from(document.querySelectorAll("td")).map(el => el.innerText)'

async function fixture(t, options = {}) {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-browser-tools-'))
  app.getPath = () => dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { ModelTranscriptCollector } = await load('/src/main/agent/model-transcript.ts')
  const gate = new ApprovalGate()
  t.after(() => gate.rejectAllPending())
  const actions = []
  const parts = []
  const audits = []
  const controller = {
    isThreadControlBlocked: () => false,
    beginAgentAction: (...args) => actions.push(args),
    query: async () => dom,
    evaluate: async () => ({ ...page, formatted: JSON.stringify(rows), value: rows }),
    screenshot: async () => ({ ...page, imageBase64: 'AAAA', width: 450, height: 100 })
  }
  const executor = new AgentToolExecutor({
    ...scope, db: { listHosts: () => [] }, initialHosts: [], localDirs: [], localFiles: [],
    approvalPolicy: 'full-auto', approvalGate: gate, browserController: controller,
    browserOwnerKey: 'browser-t:owner', upsertPart: part => parts.push(part),
    onAuditUpdate: entry => audits.push(entry), ...options
  })
  const tools = createAgentTools(executor)
  const project = async (name, output, input = {}) => {
    const converted = await tools[name].toModelOutput({ toolCallId: 'call', output, input })
    return converted.type === 'text' ? JSON.parse(converted.value) : converted.value
  }
  const collector = new ModelTranscriptCollector({
    resolveToolOutput: args => tools[args.toolName].toModelOutput?.(args)
  })
  return { tools, controller, actions, parts, audits, executor, gate, project, collector, load,
    root: join(dir, 'resource-library') }
}

async function modelRound(tools, collector, name, input) {
  let next
  const model = new MockLanguageModelV4({ doGenerate: async options => {
    next = options.prompt.find(message => message.role === 'tool')
    return {
      content: next ? [{ type: 'text', text: 'OK' }] : [{
        type: 'tool-call', toolName: name, toolCallId: 'call', input: JSON.stringify(input)
      }],
      finishReason: { unified: next ? 'stop' : 'tool-calls' },
      usage: { inputTokens: { total: 20 }, outputTokens: { total: 5 } }, warnings: []
    }
  } })
  const result = await generateText({
    model, tools: { [name]: tools[name] }, prompt: 'test', stopWhen: stepCountIs(2)
  })
  const raw = result.steps[0].toolResults[0].output
  const call = { toolCallId: 'call', toolName: name, input }
  collector.addToolCall(call)
  await collector.addToolResult({ ...call, output: raw })
  const persisted = JSON.parse(JSON.stringify(collector.finalize()))
  assert.deepEqual(next.content[0].output, persisted[1].content[0].output)
  assert.ok(Buffer.byteLength(JSON.stringify(next)) < 4096)
  const output = next.content[0].output
  return { raw, value: output.type === 'text' ? JSON.parse(output.value) : output.value }
}

test('agent sees popup IDs and closes only the specified popup through the tool gate', async t => {
  const { controller, tools, project, actions, collector } = await fixture(t)
  const tabId = 'popup-a'
  const click = await project('browser_click', { ...page, popupTabId: tabId })
  assert.equal(click.popupTabId, tabId)
  const list = await project('browser_list_tabs', {
    ok: true, tabs: [{ ...page, tabId, openerTabId: page.tabId }]
  })
  assert.equal(list.tabs[0].openerTabId, page.tabId)
  controller.closePopup = t.mock.fn(() => ({ ok: true, tabId }))
  const { value } = await modelRound(tools, collector, 'browser_close_popup', { tabId, reason: 'done' })
  assert.equal(value.tabId, tabId)
  assert.equal(actions[0][2].tabId, tabId)
  assert.deepEqual(controller.closePopup.mock.calls[0].arguments, ['browser-t:owner', tabId])
})

for (const name of ['browser_query', 'browser_eval']) {
  test(name + ' preserves the UI, saves only selected rows and supports paged SDK and replay output', async t => {
    const { tools, parts, actions, collector } = await fixture(t)
    const input = name === 'browser_query' ? queryInput : { expression, reason: 'read', tabId: page.tabId }
    const { raw, value } = await modelRound(tools, collector, name, input)
    assert.equal(raw.elements ?? raw.value, rows)
    assert.ok(parts.some(part => part.liveOutput?.includes('entry0')))
    assert.equal(actions[0][2].tabId, page.tabId)
    assert.equal(actions[0][2].ownerKey, 'browser-t:owner')
    t.diagnostic(name + ' model result ' + Buffer.byteLength(JSON.stringify(value)) + ' bytes')
    assert.equal(value.delivery, 'file')
    assert.equal(value.tabId, page.tabId)
    assert.match(value.note, /query_tool_result/)
    assert.deepEqual(readdirSync(dirname(value.outputFile)), [value.resultId])
    const stored = JSON.parse(readFileSync(value.outputFile, 'utf8'))
    assert.deepEqual(stored, rows)
    if (name === 'browser_query') {
      assert.equal(value.totalMatched, 80)
      assert.equal(value.returned, 25)
      assert.equal(value.truncatedElements, true)
      assert.match(JSON.stringify(value), /"e1"/)
    }
    const request = { resultId: value.resultId, fields: ['index', 'ref'], offset: 19, limit: 2 }
    const data = await tools.query_tool_result.execute(request, { toolCallId: 'query-file' })
    assert.deepEqual(data.rows, [{ index: 20, ref: 'e20' }, { index: 21, ref: 'e21' }])
    assert.equal(data.nextOffset, 21)
  })
}

test('inspect prioritizes exact refs and viewport, without persisting full pages or form values', async t => {
  const { tools, controller, root, project, collector } = await fixture(t)
  const elements = [{ tag: 'button', ref: 'e1', text: 'OK' }]
  const small = await project('browser_inspect', { ...page, snapshot: 'button [ref=e10]', elements })
  assert.equal(small.elements[0].ref, 'e1')
  controller.inspect = async () => ({
    ...page, viewport: { width: 800, height: 600, scrollY: 80, canScrollDown: true },
    snapshot: 'caption '.repeat(2000) + '\nbutton "Save" [ref=e1]\ntextbox "Password" [ref=e2]: PRIVATE',
    text: 'PRIVATE'.repeat(2000),
    elements: [...elements, { ref: 'e2', tag: 'input', type: 'password', name: 'Login field', value: 'PRIVATE', text: 'PRIVATE' }],
    totalElements: 300, truncatedElements: true
  })
  const { value } = await modelRound(tools, collector, 'browser_inspect', { reason: 'inspect' })
  const body = JSON.stringify(value)
  assert.match(body, /e1/)
  assert.match(body, /e2/)
  assert.match(body, /Login field/)
  assert.doesNotMatch(body, /PRIVATE/)
  assert.equal(value.viewport.canScrollDown, true)
  assert.equal(value.totalInteractiveElements, 300)
  assert.match(body, /selector|filter/)
  assert.equal(existsSync(root), false)
})

test('sensitive, mutating, whole-page, selected and incomplete browser data are not archived', async t => {
  const { root, project } = await fixture(t)
  const formatted = JSON.stringify(rows)
  const secret = 'PRIVATE-CONTENT'
  for (const expr of ['document.cookie', 'sessionStorage.getItem("test")', 'document.querySelector("input").value']) {
    const result = await project('browser_eval', { ...page, formatted: secret + formatted }, { expression: expr })
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE-CONTENT|resultId|outputFile/)
  }
  for (const input of [
    { expression: 'document.body.innerText' }, { expression: 'document.querySelector("b").click()' },
    { expression, truncated: true }
  ]) {
    const result = await project('browser_eval', { ...page, formatted, truncated: input.truncated }, input)
    assert.ok(JSON.stringify(result).length < 4096)
    assert.equal(result.resultId, undefined)
  }
  const nested = await project('browser_eval', {
    ...page, formatted: JSON.stringify({ headers: { Authorization: secret }, data: rows })
  }, { expression })
  assert.doesNotMatch(JSON.stringify(nested), /PRIVATE-CONTENT|resultId|outputFile/)
  const query = await project('browser_query', {
    ...dom, elements: [{ ...rows[0], attributes: { value: secret, 'data-token': secret } }, ...rows]
  }, { ...queryInput, attributes: ['value', 'data-token'] })
  assert.doesNotMatch(JSON.stringify(query), /PRIVATE-CONTENT|resultId|outputFile/)
  const copied = await project('browser_copy', { ...page, text: formatted })
  assert.ok(JSON.stringify(copied).length < 4096)
  assert.equal(existsSync(root), false)
})

test('restricted execution, closed sessions and failed storage preserve controls without a file', async t => {
  for (const mode of ['disabled', 'abort', 'failure']) {
    const { root, project } = await fixture(t, {
      allowLocalExecution: mode !== 'disabled',
      ...(mode === 'abort' ? { abortSignal: AbortSignal.abort() } : {})
    })
    if (mode === 'failure') writeFileSync(root, 'blocked')
    const value = await project('browser_query', dom, queryInput)
    assert.ok(value.ok)
    assert.equal(value.tabId, page.tabId)
    assert.equal(value.totalMatched, 80)
    assert.match(JSON.stringify(value), /"e1"/)
    assert.equal(value.unavailable, true)
    assert.match(value.note, /selector/)
    assert.doesNotMatch(JSON.stringify(value), /outputFile|resultId|query_tool_result/)
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < 4096)
    if (mode !== 'failure') assert.equal(existsSync(root), false)
  }
})

test('browser approvals, blocked controls and screenshot delivery survive domain extraction', async t => {
  const { root, actions, tools, parts, gate } =
    await fixture(t, { approvalPolicy: 'confirm-all' })
  const pending = tools.browser_eval.execute({ expression: 'document.cookie', reason: 'test' }, { toolCallId: 'eval' })
  assert.ok(parts.some(part => part.status === 'pending'))
  assert.equal(actions.length, 0)
  assert.ok(gate.decide('eval', 'rejected', scope))
  assert.equal((await pending).ok, false)
  assert.equal(existsSync(root), false)
  const { tools: safeTools, controller: safeBrowser, executor: safeExecutor, collector: safeCollector } =
    await fixture(t)
  safeBrowser.isThreadControlBlocked = () => true
  assert.equal((await safeTools.browser_query.execute(queryInput, { toolCallId: 'blocked' })).ok, false)
  safeBrowser.isThreadControlBlocked = () => false
  const { value } = await modelRound(safeTools, safeCollector, 'browser_screenshot', {
    reason: 'inspect pixels', purpose: 'image'
  })
  assert.equal(value.imageWillBeAttached, true)
  assert.doesNotMatch(JSON.stringify(value), /AAAA/)
  assert.deepEqual(safeExecutor.drainModelImages(), [{ data: 'AAAA', mediaType: 'image/png' }])
  assert.deepEqual(safeExecutor.drainModelImages(), [])
})

test('reused browser call IDs cannot execute a different request or leak an earlier result', async t => {
  const { tools, project } = await fixture(t)
  const first = await tools.browser_eval.execute({ expression, reason: 'read' }, { toolCallId: 'call' })
  const again = await tools.browser_eval.execute({ expression: '1+1', reason: 'read' }, { toolCallId: 'call' })
  assert.equal(first.ok, true)
  assert.equal(again.ok, false)
  const a = await project('browser_eval', first, { expression })
  const b = await project('browser_eval', { ...first, formatted: JSON.stringify(rows.slice(0, 20)) }, { expression })
  assert.notEqual(a.resultId, b.resultId)
})

test('the real screenshot path requires inspection and only writes PNG files with local access', async t => {
  for (const allowLocalExecution of [false, true]) {
    const { load, controller, tools, root, executor, project } = await fixture(t, { allowLocalExecution })
    const { BrowserController } = await load('/src/main/browser/browser-controller.ts')
    const real = new BrowserController(() => null)
    const contents = { id: 11, getURL: () => page.url, getTitle: () => page.title }
    real.ensureTargetContents = async () => ({ contents })
    real.capturePageImage = async () => ({
      getSize: () => ({ width: 300, height: 160 }), toPNG: () => Buffer.from('mock-png')
    })
    controller.screenshot = real.screenshot.bind(real)
    const call = id => tools.browser_screenshot.execute(
      { tabId: page.tabId, reason: 'inspect pixels', purpose: 'chart' }, { toolCallId: id }
    )
    assert.equal((await call('before')).ok, false)
    assert.deepEqual(executor.drainModelImages(), [])
    real.inspectedUrlByContents.set(contents.id, page.url)
    const output = await call('after')
    assert.equal(output.ok, true, output.error)
    const projected = await project('browser_screenshot', output)
    assert.equal(projected.imageWillBeAttached, true)
    assert.equal(executor.drainModelImages().length, 1)
    if (allowLocalExecution) {
      assert.equal(readFileSync(projected.path, 'utf8'), 'mock-png')
    } else {
      assert.equal(projected.path, undefined)
      assert.doesNotMatch(JSON.stringify(projected), /已保存/)
      assert.equal(existsSync(root), false)
    }
  }
})

test('tab pagination covers all active tabs without persisting URLs or returning credential parameters', async t => {
  const { tools, controller, root, project } = await fixture(t)
  const tabs = Array.from({ length: 100 }, (_, i) => ({
    tabId: 'tab-' + i, title: 'site-' + i, active: i === 80, agentActive: i === 42,
    url: 'https://example.test/?access_token=PRIVATE-' + i
  }))
  controller.listOpenPages = () => tabs
  const seen = []
  let offset = 0
  while (offset !== undefined) {
    const input = { reason: 'tabs', offset }
    const output = await tools.browser_list_tabs.execute(input, { toolCallId: 'tabs-' + offset })
    const value = await project('browser_list_tabs', output, input)
    assert.equal(value.total, tabs.length)
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < 4096)
    assert.doesNotMatch(JSON.stringify(value), /PRIVATE/)
    seen.push(...value.tabs)
    assert.ok(value.nextOffset === undefined || value.nextOffset > offset)
    offset = value.nextOffset
  }
  assert.deepEqual(seen.map(row => row.tabId), tabs.map(row => row.tabId))
  assert.equal(seen.find(row => row.agentActive).tabId, 'tab-42')
  assert.equal(seen.find(row => row.active).tabId, 'tab-80')
  assert.equal(existsSync(root), false)
})

test('evaluation saves its own object shape without an extra wrapper and preserves raw numbers', async t => {
  const { tools, project } = await fixture(t)
  const raw = '{"records":' + JSON.stringify(rows) + ',"name":"example"}'
  const output = await project('browser_eval', { ...page, formatted: raw }, { expression })
  const query = (input, toolCallId) =>
    tools.query_tool_result.execute({ resultId: output.resultId, ...input }, { toolCallId })
  assert.match(output.note, /list keys/)
  assert.deepEqual((await query({}, 'keys')).keys, ['records', 'name'])
  const reply = await query({ path: ['records'], fields: ['ref'], limit: 1 }, 'filter')
  assert.deepEqual(reply.rows, [{ ref: 'e1' }])
  const precise = '{"id":9007199254740993,"label":"' + 'q'.repeat(5000) + '"}'
  const file = await project('browser_eval', { ...page, formatted: precise }, { expression })
  assert.equal(readFileSync(file.outputFile, 'utf8'), precise)
})

test('duplicate pending calls with the same provider ID cannot change their input', async t => {
  const { tools, gate, actions } = await fixture(t, { approvalPolicy: 'confirm-all' })
  const call = expression => tools.browser_eval.execute({ expression, reason: 'extract' }, { toolCallId: 'reused' })
  const first = call('document.title')
  const different = call('document.URL')
  assert.ok(gate.decide('reused', 'approved', scope))
  assert.equal((await first).ok, true)
  assert.equal((await different).ok, false)
  assert.equal(actions.length, 1)
})

test('browser popup controls require a browser page like other advanced tools', async t => {
  const { tools, load } = await fixture(t)
  const { prepareToolsForLoading, getActiveToolNames } = await load('/src/main/agent/tool-loading.ts')
  const visible = hasBrowserPages => getActiveToolNames(prepareToolsForLoading(tools), {
    hasBrowserPages, hasAuthorizedHosts: false, hasSubAgents: false
  }).filter(name => name.startsWith('browser_'))
  assert.deepEqual(visible(false), ['browser_list_tabs', 'browser_open'])
  assert.deepEqual(visible(true), [
    'browser_list_tabs', 'browser_open', 'browser_navigate', 'browser_history', 'browser_inspect',
    'browser_query', 'browser_eval', 'browser_click', 'browser_type', 'browser_press_key',
    'browser_copy', 'browser_paste', 'browser_scroll', 'browser_wait_for', 'browser_screenshot',
    'browser_close_popup', 'browser_release_control'
  ])
})

test('browser results use session lifecycle tracking and remain queryable in an independent fork', async t => {
  const { executor, project, load } = await fixture(t)
  const { ThreadLifecycle } = await load('/src/main/thread-lifecycle.ts')
  const { forkToolResults, rebaseForkedResults } = await load('/src/main/local/tool-results.ts')
  const { createResultQueryTool } = await load('/src/main/agent/result-query.ts')
  const db = executor.deps.db
  db.hasThread = id => id === scope.threadId
  const lifecycle = new ThreadLifecycle(db, {})
  t.after(() => lifecycle.dispose())
  const tracked = t.mock.method(lifecycle, 'track')
  const value = await project('browser_query', dom, queryInput)
  assert.equal(tracked.mock.calls.length, 1)
  assert.equal(tracked.mock.calls[0].arguments[0], scope.threadId)
  const child = forkToolResults(scope.threadId, 'branch')
  const output = { type: 'json', value }
  const part = { type: 'tool-result', toolName: 'browser_query', output }
  assert.ok(rebaseForkedResults([{ role: 'tool', content: [part] }], child.paths))
  assert.notEqual(part.output.value.outputFile, value.outputFile)
  rmSync(value.outputFile)
  assert.ok(existsSync(part.output.value.outputFile))
  const query = createResultQueryTool({ deps: { threadId: 'branch' }, runGated: opt => opt.execute() })
  const result = await query.execute(
    { resultId: value.resultId, offset: 4, limit: 1, fields: ['ref'] }, { toolCallId: 'read-fork' }
  )
  assert.deepEqual(result.rows, [{ ref: 'e5' }])
  db.hasThread = () => false
  const stale = await project('browser_query', { ...dom }, queryInput)
  assert.equal(stale.unavailable, true)
  assert.equal(stale.resultId, undefined)
  assert.equal(tracked.mock.calls.length, 1)
  assert.deepEqual(readdirSync(dirname(value.outputFile)), [])
})
