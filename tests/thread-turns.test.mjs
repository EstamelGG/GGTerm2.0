import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const input = (content, mode, threadId = 'a') => ({ threadId, content, mode })

test('one main run per thread, independent threads and cancellable FIFO turns', async t => {
  const load = await loadModules(t)
  const { ThreadTurns } = await load('/src/main/agent/thread-turns.ts')
  const turns = new ThreadTurns(() => {})
  turns.begin('a')
  assert.throws(() => turns.begin('a'), /已有任务/)
  turns.begin('b')
  for (const text of ['first', 'remove', 'last']) turns.defer(input(text, 'queue'), text)
  const [, second] = turns.pending('a')
  turns.remove('a', second.id, false)
  assert.deepEqual(turns.pending('b'), [])
  assert.equal(turns.finish('a', false).content, 'first')
  turns.begin('a')
  assert.equal(turns.finish('a', false).content, 'last')
  assert.equal(turns.has('b'), true)
  assert.deepEqual(turns.pending('a'), [])
})

test('stop or failure pauses undelivered input and never auto-runs it', async t => {
  const load = await loadModules(t)
  const { ThreadTurns } = await load('/src/main/agent/thread-turns.ts')
  for (const failed of [false, true]) {
    const turns = new ThreadTurns(() => {})
    const run = turns.begin('a')
    turns.defer(input('update'), 'update')
    turns.defer(input('later', 'queue'), 'later')
    if (!failed) {
      assert.equal(turns.stop('a'), true)
      assert.equal(run.controller.signal.aborted, true)
      assert.throws(() => turns.begin('a'))
    }
    assert.equal(turns.finish('a', failed), undefined)
    const paused = turns.pending('a')
    assert.deepEqual(paused.map(item => item.mode), ['paused', 'paused'])
    turns.begin('a')
    assert.equal(turns.finish('a', false), undefined)
    assert.equal(turns.remove('a', paused[1].id, true).content, 'later')
    assert.equal(turns.remove('a', paused[1].id, true), undefined)
    turns.clear('a')
    assert.deepEqual(turns.pending('a'), [])
  }
})

test('only unconsumed steering falls back to the next turn before the queue', async t => {
  const load = await loadModules(t)
  const { ThreadTurns } = await load('/src/main/agent/thread-turns.ts')
  const turns = new ThreadTurns(() => {})
  turns.begin('a')
  turns.defer(input('queued', 'queue'), 'queued')
  turns.defer(input('delivered'), 'delivered')
  turns.defer(input('late'), 'late')
  const [, delivered] = turns.pending('a')
  assert.equal(turns.accept('a', delivered.id).text, 'delivered')
  assert.equal(turns.accept('a', delivered.id), undefined)
  assert.equal(turns.finish('a', false).content, 'late')
  assert.deepEqual(turns.pending('a').map(item => item.content), ['queued'])
})

test('the runtime records accepted steering in order and replays it as user input only once', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-steer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  app.getPath = () => dir
  const { AgentRuntime } = await load('/src/main/agent/runtime.ts')
  const { ThreadTurns } = await load('/src/main/agent/thread-turns.ts')
  const turns = new ThreadTurns(() => {})
  const { steering } = turns.begin('a')
  const images = [{ data: 'AQID', mediaType: 'image/png' }]
  turns.defer({ ...input('new goal'), images }, 'new goal')
  const [item] = turns.pending('a')
  const runtime = new AgentRuntime({ getSettings: () => ({}) })
  runtime.createAgent = () => ({
    stream: async options => {
      assert.equal(options.experimental_steering, steering)
      return { fullStream: (async function* () {
        yield { type: 'text-delta', id: 't', text: 'before' }
        yield { type: 'finish-step', usage: {} }
        yield { type: 'steering-message', id: item.id }
        yield { type: 'text-delta', id: 't', text: 'after' }
      })() }
    }
  })
  const params = {
    threadId: 'a', config: { baseURL: 'http://localhost', modelId: 'test', apiKey: 'test' },
    localDirs: [dir], localFiles: [], hosts: [], history: [], onPartUpdate() {}, onDelta() {},
    steering, acceptSteering: id => turns.accept('a', id)
  }
  const { parts } = await runtime.run(params)
  assert.deepEqual(parts.map(p => p.text), ['before', 'new goal', 'after'])
  assert.equal(turns.finish('a', false), undefined)
  const { messages } = await runtime.prepareModelMessages({
    ...params, history: [
      { id: 'one', role: 'assistant', parts },
      { id: 'two', role: 'user', parts: [{ type: 'text', text: 'next' }] }
    ]
  }, null, () => {})
  assert.deepEqual(messages.map(m => m.role), ['assistant', 'user', 'assistant', 'user'])
  assert.equal(messages[1].content[1].data.data, images[0].data)
  assert.equal(JSON.stringify(messages).split('new goal').length, 2)
  const { getTaskActivityLayout } = await load('/src/renderer/src/components/TaskActivity.tsx')
  const layout = getTaskActivityLayout(parts)
  assert.deepEqual(layout.steps.map(s => s.type), ['text', 'steering'])
  assert.deepEqual(layout.answer.map(p => p.text), ['after'])
})

test('pending messages support edit, send now and delete for steering and queued items', async t => {
  const load = await loadModules(t)
  const { CancellableSteering, ThreadTurns } = await load(
    '/src/main/agent/thread-turns.ts'
  )
  const steeringRunStarter = Symbol.for('vercel.ai.steering.start')
  const turns = new ThreadTurns(() => {})
  const { steering } = turns.begin('a')
  const steeringRun = steering[steeringRunStarter]()

  turns.defer(input('steer original'), 'steer original')
  turns.defer(input('queued item', 'queue'), 'queued item')
  const [steerItem, queuedItem] = turns.pending('a')

  assert.equal(
    turns.edit(
      'a',
      steerItem.id,
      { ...input('steer edited'), images: [] },
      'steer edited'
    ),
    true
  )
  assert.equal(turns.pending('a')[0].content, 'steer edited')
  assert.deepEqual(
    steeringRun.takeMessages().map((message) => message.content),
    ['steer edited']
  )
  const delivered = steeringRun.resolveTakenMessages({
    stepNumber: 0,
    sentMessages: []
  })
  assert.equal(delivered[0].id, steerItem.id)

  assert.equal(turns.sendNow('a', queuedItem.id), undefined)
  assert.equal(turns.pending('a').find((item) => item.id === queuedItem.id).mode, 'steer')
  assert.deepEqual(
    steeringRun.takeMessages().map((message) => message.content),
    ['queued item']
  )
  steeringRun.resolveTakenMessages({ stepNumber: 1, sentMessages: [] })

  turns.defer(input('steer to delete'), 'steer to delete')
  const deleting = turns.pending('a').at(-1)
  turns.remove('a', deleting.id, false)
  assert.equal(
    turns.pending('a').some((item) => item.id === deleting.id),
    false
  )
  assert.deepEqual(steeringRun.takeMessages(), [])

  steeringRun.end('finished')
})

test('CancellableSteering lets a queued message be promoted and interrupted immediately', async (t) => {
  const load = await loadModules(t)
  const { CancellableSteering } = await load('/src/main/agent/thread-turns.ts')
  const steering = new CancellableSteering()
  const run = steering[Symbol.for('vercel.ai.steering.start')]()
  const outcome = steering.steer('later', { id: 'message-1' })

  const cancelOutcome = steering.steer('cancelled', { id: 'message-2' })
  assert.equal(steering.cancel('message-2'), true)
  assert.equal((await cancelOutcome).type, 'not-delivered')

  assert.equal(steering.edit('message-1', { role: 'user', content: 'edited' }), true)
  let interrupted = false
  const stop = run.watchInterrupt(() => {
    interrupted = true
  })
  assert.equal(steering.interrupt('message-1'), true)
  assert.equal(interrupted, true)
  stop()
  assert.deepEqual(
    run.takeMessages().map((message) => message.content),
    ['edited']
  )
  const delivered = run.resolveTakenMessages({ stepNumber: 0, sentMessages: [] })
  assert.equal(delivered[0].id, 'message-1')
  assert.equal((await outcome).type, 'delivered')
  run.end('finished')
})

test('steering cannot be edited or withdrawn after the model takes it', async t => {
  const load = await loadModules(t)
  const { ThreadTurns } = await load('/src/main/agent/thread-turns.ts')
  const turns = new ThreadTurns(() => {})
  const { steering } = turns.begin('a')
  const run = steering[Symbol.for('vercel.ai.steering.start')]()
  turns.defer(input('original'), 'original')
  const [item] = turns.pending('a')
  assert.equal(run.takeMessages()[0].content, 'original')
  assert.equal(turns.edit('a', item.id, input('replacement'), 'replacement'), false)
  assert.equal(turns.remove('a', item.id, false), false)
  assert.deepEqual(turns.pending('a'), [item])
  run.resolveTakenMessages({ stepNumber: 0, sentMessages: [] })
  assert.equal(turns.accept('a', item.id).text, 'original')
  run.end('finished')
  assert.equal(turns.finish('a', false), undefined)
})

test('a new host reference always starts a fresh turn, even after editing or send now', async t => {
  const { ThreadTurns } = await (await loadModules(t))('/src/main/agent/thread-turns.ts')
  for (const edited of [false, true]) {
    const turns = new ThreadTurns(() => {})
    turns.begin('a')
    const message = input('@{db|host-456} 查看内存', 'steer')
    if (edited) {
      turns.defer(input('continue', 'steer'), 'continue')
      assert.equal(turns.edit('a', turns.pending('a')[0].id, message, message.content, true), true)
    } else {
      turns.defer(message, message.content, true)
    }
    const [item] = turns.pending('a')
    assert.equal(item.mode, 'queue')
    assert.equal(turns.sendNow('a', item.id), undefined)
    assert.equal(turns.pending('a')[0].mode, 'queue')
    assert.equal(turns.finish('a', false).content, message.content)
  }
})
