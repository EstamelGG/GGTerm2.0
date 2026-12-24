import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const mockTerminalPlugin = {
  name: 'mock-terminal-deps',
  enforce: 'pre',
  resolveId(id) {
    if (id === '@xterm/xterm' || id === '@xterm/addon-fit' || id.endsWith('.css')) {
      return `\0mock:${id}`
    }
    return null
  },
  load(id) {
    if (id === '\0mock:@xterm/xterm') return 'export class Terminal {}'
    if (id === '\0mock:@xterm/addon-fit') return 'export class FitAddon {}'
    if (id.startsWith('\0mock:') && id.endsWith('.css')) return ''
    return null
  }
}

test('closing and disposing terminal workspaces clears their sessions and readonly tabs', async (t) => {
  const load = await loadModules(t, [mockTerminalPlugin])
  const workspace = await load('/src/renderer/src/state/terminal-workspace.ts')
  const key = 'session:test-terminal-workspace'

  const local = workspace.createInteractiveTerminalSession(key, {
    mode: 'local',
    title: '本地终端'
  })
  workspace.selectTerminalSession(key, {
    kind: 'readonly',
    id: 'exec-session-1'
  })

  assert.deepEqual(workspace.getTerminalWorkspaceSnapshot(key), {
    sessions: [local],
    selection: { kind: 'readonly', id: 'exec-session-1' },
    readonlySessionIds: ['exec-session-1']
  })
  assert.equal(workspace.countVisibleTerminalSessions(key), 2)

  workspace.closeReadonlyTerminalSession(key, 'exec-session-1')
  assert.deepEqual(workspace.getTerminalWorkspaceSnapshot(key), {
    sessions: [local],
    selection: null,
    readonlySessionIds: []
  })
  assert.equal(workspace.countVisibleTerminalSessions(key), 1)

  workspace.selectTerminalSession(key, {
    kind: 'readonly',
    id: 'exec-session-2'
  })
  workspace.disposeTerminalWorkspace(key)

  assert.deepEqual(workspace.getTerminalWorkspaceSnapshot(key), {
    sessions: [],
    selection: null,
    readonlySessionIds: []
  })
  assert.equal(workspace.countVisibleTerminalSessions(key), 0)
})

test('closing an interactive terminal keeps an explicitly opened readonly tab', async (t) => {
  const load = await loadModules(t, [mockTerminalPlugin])
  const workspace = await load('/src/renderer/src/state/terminal-workspace.ts')
  const key = 'asset:test-terminal-workspace'

  const remote = workspace.createInteractiveTerminalSession(key, {
    mode: 'remote',
    hostId: 'host-1',
    title: '主机'
  })
  workspace.selectTerminalSession(key, {
    kind: 'readonly',
    id: 'exec-session-3'
  })
  workspace.selectTerminalSession(key, {
    kind: 'interactive',
    id: remote.id
  })
  workspace.closeInteractiveTerminalSessions(key, [remote.id])

  assert.deepEqual(workspace.getTerminalWorkspaceSnapshot(key), {
    sessions: [],
    selection: null,
    readonlySessionIds: ['exec-session-3']
  })
  assert.equal(workspace.countVisibleTerminalSessions(key), 1)
})
