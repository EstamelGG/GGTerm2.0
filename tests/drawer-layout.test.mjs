import assert from 'node:assert/strict'
import test from 'node:test'
import { getDrawerLayout } from '../src/renderer/src/utils/drawer-layout.ts'

test('automatic drawer width accounts for the visible sidebar and caps at 600', () => {
  assert.equal(getDrawerLayout(1600, 256, true, true, null).drawerWidth, 600)
  assert.equal(getDrawerLayout(1320, 256, true, true, null).drawerWidth, 511)
  assert.equal(getDrawerLayout(1320, 256, false, true, null).drawerWidth, 600)
  assert.equal(getDrawerLayout(1320, 400, true, true, null).drawerWidth, 380)
})

test('docked panels leave room for chat, including after manual resizing', () => {
  for (let viewport = 720; viewport <= 1920; viewport += 5) {
    for (const preference of [null, 200, 600, 900]) {
      const layout = getDrawerLayout(viewport, 480, true, true, preference)
      const available = viewport - (layout.leftVisible ? layout.sidebarWidthPx : 0)
      assert.ok(layout.drawerWidth >= 280)
      assert.ok(available - layout.drawerWidth >= 440)
      if (preference === null && available >= 820) {
        assert.ok(available - layout.drawerWidth >= 540)
      }
    }
  }
  assert.equal(getDrawerLayout(1320, 256, true, true, 600).drawerWidth, 600)
})

test('narrow windows hide the sidebar first, then use a single pane', () => {
  assert.equal(getDrawerLayout(920, 256, true, true, null).sidebarWidthPx, 200)
  assert.equal(getDrawerLayout(919, 256, true, true, null).leftVisible, false)
  assert.equal(getDrawerLayout(919, 256, true, false, null).leftVisible, true)
  assert.equal(getDrawerLayout(720, 256, true, true, null).compact, false)
  assert.equal(getDrawerLayout(719, 256, true, true, null).compact, true)
})
