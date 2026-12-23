import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('bottom follow keeps following while content grows and resumes near the bottom', async (t) => {
  const load = await loadModules(t)
  const { isNearBottom, resolveBottomFollow } = await load(
    '/src/renderer/src/utils/scroll-follow.ts'
  )

  const metrics = { scrollTop: 500, scrollHeight: 800, clientHeight: 300 }
  assert.equal(isNearBottom(metrics), true)
  assert.equal(resolveBottomFollow(true, 500, { ...metrics, scrollHeight: 920 }), true)
  assert.equal(
    resolveBottomFollow(false, 620, { scrollTop: 620, scrollHeight: 920, clientHeight: 300 }),
    true
  )
})

test('upward scrolling pauses after leaving the bottom threshold', async (t) => {
  const load = await loadModules(t)
  const { resolveBottomFollow } = await load('/src/renderer/src/utils/scroll-follow.ts')

  const atBottom = { scrollTop: 500, scrollHeight: 800, clientHeight: 300 }
  assert.equal(resolveBottomFollow(true, 500, { ...atBottom, scrollTop: 485 }), true)
  assert.equal(resolveBottomFollow(true, 500, { ...atBottom, scrollTop: 450 }), false)
  assert.equal(
    resolveBottomFollow(false, 450, { ...atBottom, scrollTop: 460 }),
    false
  )
})

test('shrinking content clamped to the bottom keeps follow enabled', async (t) => {
  const load = await loadModules(t)
  const { resolveBottomFollow } = await load('/src/renderer/src/utils/scroll-follow.ts')

  assert.equal(
    resolveBottomFollow(true, 500, { scrollTop: 300, scrollHeight: 600, clientHeight: 300 }),
    true
  )
})

test('scrollable overflow is required before wheel input can pause follow', async (t) => {
  const load = await loadModules(t)
  const { hasVerticalOverflow } = await load('/src/renderer/src/utils/scroll-follow.ts')

  assert.equal(
    hasVerticalOverflow({ scrollTop: 0, scrollHeight: 300, clientHeight: 300 }),
    false
  )
  assert.equal(
    hasVerticalOverflow({ scrollTop: 0, scrollHeight: 301, clientHeight: 300 }),
    false
  )
  assert.equal(
    hasVerticalOverflow({ scrollTop: 0, scrollHeight: 320, clientHeight: 300 }),
    true
  )
})

test('intent transitions pause on upward gestures and only resume downward at bottom', async (t) => {
  const load = await loadModules(t)
  const {
    resolveFollowTailAfterIntent,
    resolveFollowTailState
  } = await load('/src/renderer/src/utils/scroll-follow.ts')

  const bottom = { scrollTop: 500, scrollHeight: 800, clientHeight: 300 }
  const nearBottom = { scrollTop: 495, scrollHeight: 800, clientHeight: 300 }
  const middle = { scrollTop: 300, scrollHeight: 800, clientHeight: 300 }

  assert.equal(resolveFollowTailAfterIntent(true, bottom, 'up'), false)
  assert.equal(resolveFollowTailAfterIntent(true, middle, 'down'), true)
  assert.equal(resolveFollowTailAfterIntent(false, bottom, 'down'), true)
  assert.equal(resolveFollowTailAfterIntent(false, middle, 'down'), false)
  assert.equal(
    resolveFollowTailAfterIntent(true, { scrollTop: 0, scrollHeight: 300, clientHeight: 300 }, 'up'),
    true
  )

  assert.equal(
    resolveFollowTailState({
      following: false,
      previousScrollTop: 495,
      current: nearBottom,
      recentIntent: 'up'
    }),
    false
  )
  assert.equal(
    resolveFollowTailState({
      following: false,
      previousScrollTop: 490,
      current: bottom,
      recentIntent: 'down'
    }),
    true
  )
  assert.equal(
    resolveFollowTailState({
      following: true,
      previousScrollTop: 500,
      current: { ...bottom, scrollHeight: 920 },
      recentIntent: null
    }),
    true
  )
  assert.equal(
    resolveFollowTailState({
      following: true,
      previousScrollTop: 500,
      current: middle,
      recentIntent: null
    }),
    false
  )
})

test('wheel direction ignores horizontal and pinch gestures', async (t) => {
  const load = await loadModules(t)
  const {
    normalizeWheelDirection,
    scrollKeyDirection,
    canScrollVertically
  } = await load('/src/renderer/src/utils/scroll-follow.ts')

  assert.equal(normalizeWheelDirection({ deltaX: 0, deltaY: -12 }), 'up')
  assert.equal(normalizeWheelDirection({ deltaX: 0, deltaY: 8 }), 'down')
  assert.equal(normalizeWheelDirection({ deltaX: 20, deltaY: 2 }), null)
  assert.equal(normalizeWheelDirection({ deltaX: 0, deltaY: -2, ctrlKey: true }), null)
  assert.equal(normalizeWheelDirection({ deltaX: 0, deltaY: 0 }), null)

  assert.equal(scrollKeyDirection('PageUp'), 'up')
  assert.equal(scrollKeyDirection('End'), 'down')
  assert.equal(scrollKeyDirection('ArrowLeft'), null)

  const metrics = { scrollTop: 20, scrollHeight: 800, clientHeight: 300 }
  assert.equal(canScrollVertically(metrics, 'up'), true)
  assert.equal(canScrollVertically(metrics, 'down'), true)
  assert.equal(canScrollVertically({ ...metrics, scrollTop: 0 }, 'up'), false)
  assert.equal(canScrollVertically({ ...metrics, scrollTop: 500 }, 'down'), false)
})

test('virtual list anchor preserves the visible item when heights above change', async (t) => {
  const load = await loadModules(t)
  const {
    captureVirtualScrollAnchor,
    resolveVirtualAnchorScrollTop
  } = await load('/src/renderer/src/utils/scroll-follow.ts')

  const keys = ['a', 'b', 'c']
  const offsets = [0, 100, 250]
  const heights = [100, 150, 100]
  const anchor = captureVirtualScrollAnchor(120, offsets, heights, keys)
  assert.deepEqual(anchor, { key: 'b', offsetInViewport: -20 })

  const nextOffsets = [0, 180, 330]
  assert.equal(resolveVirtualAnchorScrollTop(anchor, nextOffsets, keys), 200)
  assert.equal(
    resolveVirtualAnchorScrollTop(anchor, [0, 100, 250, 350], ['a', 'b', 'c', 'd']),
    120
  )
  assert.equal(resolveVirtualAnchorScrollTop(anchor, [0], ['a']), null)
  assert.equal(captureVirtualScrollAnchor(0, [], [], []), null)
})

test('programmatic scroll markers expire and can be cleared by kind', async (t) => {
  const load = await loadModules(t)
  const {
    getActiveProgrammaticScrollMarker,
    clearProgrammaticScrollMarker
  } = await load('/src/renderer/src/utils/scroll-follow.ts')

  const marker = { kind: 'jump', token: 1, until: 100 }
  assert.equal(getActiveProgrammaticScrollMarker(marker, 99), marker)
  assert.equal(getActiveProgrammaticScrollMarker(marker, 101), null)
  assert.equal(clearProgrammaticScrollMarker(marker, 'reveal'), marker)
  assert.equal(clearProgrammaticScrollMarker(marker, 'jump'), null)
  assert.equal(clearProgrammaticScrollMarker(null), null)
})
