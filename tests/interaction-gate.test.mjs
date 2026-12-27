import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { UserChoiceGate } = await loader.load('/src/main/agent/user-choice-gate.ts')
const { SecretGate } = await loader.load('/src/main/agent/secret-gate.ts')

const call = 'reused:id'
const first = { threadId: 'a:b', messageId: 'c', toolCallId: call }
const other = { threadId: 'a', messageId: 'b:c', toolCallId: call }
const next = { ...first, messageId: 'next' }
const request = { ...first, question: 'test', options: [], allowOther: true }
const cancelled = { outcome: 'cancelled' }

for (const { Gate, answer, status } of [
  { Gate: UserChoiceGate, answer: text => ({ customText: text }), status: 'answered' },
  { Gate: SecretGate, answer: text => ({ value: text }), status: 'provided' }
]) {
  test(Gate.name + ' isolates repeated IDs by thread and message, including aborts and cached replies',
    { timeout: 3000 }, async t => {
      const gate = new Gate()
      t.after(() => gate.rejectAllPending())
      const controller = new AbortController()
      const original = gate.waitForResponse(request, controller.signal)
      const concurrent = gate.waitForResponse({ ...request, ...other })
      const later = gate.waitForResponse({ ...request, ...next })
      const stale = { ...other, messageId: 'unrelated' }
      assert.equal(gate.isActive(call), true)
      assert.equal(gate.isActive(call, stale), false)
      assert.match(gate.respond({ ...stale, ...answer('invalid') }).error, /不属于当前会话/)
      controller.abort()
      assert.deepEqual(await original, cancelled)
      assert.equal(gate.isActive(call, first), false)
      assert.equal(gate.isActive(call, next), true)
      assert.equal(gate.isActive(call, other), true)
      const response = gate.respond({ ...other, ...answer('other') })
      assert.equal(response.status, status)
      assert.deepEqual(gate.respond({ ...other, ...answer('ignored') }), response)
      assert.equal(gate.isActive(call, other), false)
      assert.equal(gate.isActive(call), true)
      const second = gate.respond({ ...next, ...answer('next') })
      assert.equal(second.status, status)
      assert.deepEqual(gate.respond({ ...other, ...answer('ignored') }), response)
      assert.equal(gate.isActive(call), false)
      const items = await Promise.all([concurrent, later])
      if (Gate === UserChoiceGate) {
        assert.deepEqual(items.map(item => item.answer), ['other', 'next'])
      } else {
        assert.doesNotMatch(JSON.stringify([response, second, items]), /other|next|ignored/)
        assert.equal(gate.resolveForLocalSession(items[0].secretId, other).password, 'other')
        assert.equal(gate.resolveForLocalSession(items[1].secretId, next).password, 'next')
        assert.equal(gate.resolveForLocalSession(items[1].secretId, other).ok, false)
      }
      gate.clearThread(first.threadId)
      assert.match(gate.respond({ ...next, ...answer('stale') }).error, /失效/)
      assert.deepEqual(gate.respond({ ...other, ...answer('ignored') }), response)
    })

  test(Gate.name + ' keeps the first request on duplicate registration and removes abort listeners',
    { timeout: 3000 }, async t => {
      const gate = new Gate()
      t.after(() => gate.rejectAllPending())
      const controller = new AbortController()
      const original = gate.waitForResponse(request, controller.signal)
      const duplicate = gate.waitForResponse({ ...request, question: 'different' })
      assert.deepEqual(await gate.waitForResponse(request, AbortSignal.abort()), cancelled)
      assert.equal(gate.respond({ ...first, ...answer('') }).accepted, false)
      assert.equal(gate.isActive(call, first), true)
      assert.equal(gate.respond({ ...first, ...answer('ok') }).status, status)
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
      assert.equal((await original).outcome, status)
      assert.deepEqual(await duplicate, cancelled)
      assert.deepEqual(await gate.waitForResponse(request), cancelled)
      gate.clearThread(first.threadId)
      const fresh = gate.waitForResponse(request)
      controller.abort()
      assert.equal(gate.isActive(call, first), true)
      gate.rejectAllPending()
      assert.deepEqual(await fresh, cancelled)
    })

  test(Gate.name + ' clearing one thread cancels only its pending requests', { timeout: 3000 }, async t => {
    const gate = new Gate()
    t.after(() => gate.rejectAllPending())
    const controller = new AbortController()
    const original = gate.waitForResponse(request, controller.signal)
    const unaffected = gate.waitForResponse({ ...request, ...other })
    gate.clearThread(first.threadId)
    assert.equal(gate.isActive(call, first), false)
    assert.equal(gate.isActive(call, other), true)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
    assert.deepEqual(await original, cancelled)
    gate.rejectAllPending()
    assert.deepEqual(await unaffected, cancelled)
  })
}

test('secret cancellation is idempotent and receipts do not extend credential lifetime', { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 })
  const gate = new SecretGate()
  t.after(() => gate.dispose())
  const pending = gate.waitForResponse(request)
  const active = gate.waitForResponse({ ...request, ...next })
  const receipt = gate.respond({ ...first, cancelled: true })
  assert.deepEqual(receipt, { accepted: true, status: 'cancelled' })
  assert.deepEqual(await pending, cancelled)
  assert.deepEqual(gate.respond({ ...first, value: 'ignored' }), receipt)
  assert.equal(gate.respond({ ...next, value: 'ok' }).status, 'provided')
  const result = await active
  assert.equal(gate.resolveForLocalSession(result.secretId, next).password, 'ok')
  t.mock.timers.tick(5 * 60_000)
  assert.equal(gate.respond({ ...next, value: 'ignored' }).status, 'provided')
  assert.match(gate.resolveForLocalSession(result.secretId, next).error, /已过期/)
  gate.dispose()
  assert.equal(gate.respond({ ...next, value: 'ignored' }).accepted, false)
})

test('invalid submissions keep the prompt live and clearing credentials preserves only the receipt',
  { timeout: 3000 }, async t => {
    const choice = new UserChoiceGate()
    const secret = new SecretGate()
    t.after(() => choice.dispose())
    t.after(() => secret.dispose())
    const answer = choice.waitForResponse(request)
    const password = secret.waitForResponse(request)
    assert.match(choice.respond({ ...first, selectedOptionId: 'x', customText: 'y' }).error, /同时提交/)
    assert.match(choice.respond({ ...first, selectedOptionId: 'missing' }).error, /不存在/)
    assert.match(choice.respond({ ...first, customText: 'a'.repeat(2001) }).error, /2000/)
    assert.match(secret.respond({ ...first, value: 'b'.repeat(4097) }).error, /4096/)
    assert.equal(choice.isActive(call, first), true)
    assert.equal(secret.isActive(call, first), true)
    choice.respond({ ...first, customText: '  yes  ' })
    const receipt = secret.respond({ ...first, value: ' value ' })
    assert.equal((await answer).answer, 'yes')
    const { secretId } = await password
    assert.equal(secret.resolveForLocalSession(secretId, first).password, ' value ')
    secret.clearThreadSecrets(first.threadId)
    assert.deepEqual(secret.respond({ ...first, value: 'new' }), receipt)
    assert.equal(secret.resolveForLocalSession(secretId, first).ok, false)
  })
