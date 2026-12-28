import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('connection progress emits one start per attempt and one notice per real retry', async t => {
  const load = await loadModules(t)
  const {
    createShellConnectionAttemptId,
    ShellConnectionProgressTracker
  } = await load('/src/renderer/src/utils/shell-connection-progress.ts')

  const targetLabel = 'NAS 内网 · 直连 · 192.168.5.27'
  const firstAttemptId = createShellConnectionAttemptId('remote:pane-1')
  const secondAttemptId = createShellConnectionAttemptId('remote:pane-1')
  assert.notEqual(firstAttemptId, secondAttemptId)

  const tracker = new ShellConnectionProgressTracker()
  assert.equal(tracker.start(firstAttemptId, targetLabel), `正在连接 ${targetLabel}`)
  assert.equal(tracker.start(firstAttemptId, targetLabel), null)
  assert.equal(
    tracker.retry({
      attemptId: firstAttemptId,
      hostId: 'host-nas',
      attempt: 1,
      totalAttempts: 3
    }),
    null
  )
  assert.equal(
    tracker.retry({
      attemptId: firstAttemptId,
      hostId: 'host-nas',
      attempt: 2,
      totalAttempts: 3
    }),
    `正在重试连接 ${targetLabel}（第 2/3 次尝试）`
  )
  assert.equal(
    tracker.retry({
      attemptId: firstAttemptId,
      hostId: 'host-nas',
      attempt: 2,
      totalAttempts: 3
    }),
    null
  )
  assert.equal(
    tracker.retry({
      attemptId: firstAttemptId,
      hostId: 'host-nas',
      attempt: 3,
      totalAttempts: 3
    }),
    `正在重试连接 ${targetLabel}（第 3/3 次尝试）`
  )
  assert.equal(
    tracker.retry({
      attemptId: firstAttemptId,
      hostId: 'host-nas',
      attempt: 4,
      totalAttempts: 3
    }),
    null
  )
  assert.equal(
    tracker.retry({
      attemptId: secondAttemptId,
      hostId: 'host-nas',
      attempt: 2,
      totalAttempts: 3
    }),
    null
  )

  assert.equal(tracker.start(secondAttemptId, targetLabel), `正在连接 ${targetLabel}`)
  assert.equal(
    tracker.retry({
      attemptId: firstAttemptId,
      hostId: 'host-nas',
      attempt: 3,
      totalAttempts: 3
    }),
    null
  )
  assert.equal(
    tracker.retry({
      attemptId: secondAttemptId,
      hostId: 'host-nas',
      attempt: 2,
      totalAttempts: 2
    }),
    `正在重试连接 ${targetLabel}（第 2/2 次尝试）`
  )

  tracker.clear(secondAttemptId)
  assert.equal(
    tracker.retry({
      attemptId: secondAttemptId,
      hostId: 'host-nas',
      attempt: 3,
      totalAttempts: 3
    }),
    null
  )
})

test('SSH phase notices identify the current jump and ignore stale connections', async t => {
  const load = await loadModules(t)
  const { ShellConnectionProgressTracker } = await load('/src/renderer/src/utils/shell-connection-progress.ts')
  const tracker = new ShellConnectionProgressTracker()
  tracker.start('second', 'server')
  assert.equal(tracker.phase({ attemptId: 'first', phase: 'tcp' }), null)
  assert.equal(tracker.phase({ attemptId: 'second', phase: 'tcp' }), '正在建立 TCP 连接')
  assert.match(tracker.phase({ attemptId: 'second', phase: 'handshake', hopAlias: 'jump' }), /jump.*SSH 握手/)
  assert.match(tracker.phase({ attemptId: 'second', phase: 'authentication' }), /身份认证/)
  tracker.clear('second')
  assert.equal(tracker.phase({ attemptId: 'second', phase: 'shell' }), null)
})

test('classifies network-related shell failures', async t => {
  const load = await loadModules(t)
  const { isNetworkRelatedShellFailure } = await load(
    '/src/renderer/src/utils/shell-connection-progress.ts'
  )

  assert.equal(
    isNetworkRelatedShellFailure({ code: 'timeout', retryable: true }),
    true
  )
  assert.equal(
    isNetworkRelatedShellFailure({ code: 'network_unreachable', retryable: true }),
    true
  )
  assert.equal(
    isNetworkRelatedShellFailure({ code: 'connection_refused', retryable: false }),
    true
  )
  assert.equal(
    isNetworkRelatedShellFailure({ code: 'dns_failed', retryable: false }),
    true
  )
  assert.equal(
    isNetworkRelatedShellFailure({ code: 'auth_failed', retryable: false }),
    false
  )
  assert.equal(
    isNetworkRelatedShellFailure({ code: 'host_key_failed', retryable: false }),
    false
  )
  assert.equal(
    isNetworkRelatedShellFailure({ code: 'config_invalid', retryable: false }),
    false
  )
  assert.equal(isNetworkRelatedShellFailure(null), false)
})

test('ShellErrorToast renders an accessible floating alert with retry and dismiss actions', async t => {
  const load = await loadModules(t)
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { ShellErrorToast } = await load('/src/renderer/src/components/ShellErrorToast.tsx')

  const html = renderToStaticMarkup(
    React.createElement(ShellErrorToast, {
      message: '认证失败（已重试 1 次）',
      actionLabel: '重试',
      actionTitle: '重试连接',
      onAction: () => {},
      onDismiss: () => {}
    })
  )
  assert.match(html, /role="alert"/)
  assert.match(html, /aria-atomic="true"/)
  assert.match(html, /pointer-events-none absolute/)
  assert.match(html, /top-11 z-30/)
  assert.match(html, /pointer-events-auto/)
  assert.match(html, /items-center/)
  assert.match(html, /rounded-xl/)
  assert.match(html, /var\(--status-err-bg\)/)
  assert.match(html, /var\(--status-err-ink\)/)
  assert.match(html, /var\(--shadow-popover\)/)
  assert.match(html, /认证失败（已重试 1 次）/)
  assert.match(html, /重试/)
  assert.match(html, /aria-label="关闭错误提示"/)

  const withoutAction = renderToStaticMarkup(
    React.createElement(ShellErrorToast, {
      message: 'Shell 会话不存在或已关闭',
      onDismiss: () => {}
    })
  )
  assert.doesNotMatch(withoutAction, />重试</)
  assert.match(withoutAction, /Shell 会话不存在或已关闭/)
})
