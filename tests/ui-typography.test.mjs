import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModules } from './load-modules.mjs'

const root = new URL('../src/renderer/src/', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')

// Shrink this budget as legacy screens migrate. New files start at zero.
const legacy = JSON.parse(readFileSync(new URL('./ui-typography-legacy.json', import.meta.url), 'utf8'))

function localSizes(source, isCss = false) {
  const utilities = /\btext-(?:xs\b|sm\b|base\b|lg\b|\d?xl\b|\[(?:length:|[\d.]+(?:px|r?em|pt|%|vh|vw)|(?:clamp|calc|min|max)\())/g
  const inline = /(?:(?<!\.)\bfontSize\s*(?:=(?!=)|:)|\bfont(?:-size)?\s*:)(?!\s*inherit\b)/g
  return (isCss ? 0 : [...source.matchAll(utilities)].length) + [...source.matchAll(inline)].length
}

test('typography guard distinguishes size overrides from color and scale settings', () => {
  assert.equal(localSizes('text-[var(--ink)] hover:text-[#444] text-left data-font-size="large"'), 0)
  assert.equal(localSizes('text-[12.5px] md:text-base text-sm text-[1rem] text-[length:var(--x)]'), 5)
  assert.equal(localSizes('font-size: 12px; font: 1em sans-serif; fontSize: 13, fontSize={12}'), 4)
})

test('ordinary UI uses semantic text roles without increasing local size overrides', () => {
  const failures = []
  for (const path of globSync('**/*.{tsx,css}', { cwd: root })) {
    const name = path.replaceAll('\\', '/')
    if (name === 'styles/typography.css') continue
    // Stored preference values in SettingsPage are data, not style declarations.
    const source = name === 'components/SettingsPage.tsx'
      ? read(name).replace(/fontSize: ('standard'|choice\.value)/g, '')
      : read(name)
    const count = localSizes(source, name.endsWith('.css'))
    const limit = legacy[name] ?? 0
    if (count > limit) failures.push(name + ' (' + count + ' > ' + limit + ')')
  }
  assert.deepEqual(failures, [], 'Use a text role from styles/typography.css: ' + failures.join(', '))
})

test('all three dialog headings share one semantic role', () => {
  const styles = read('styles/typography.css')
  assert.match(read('styles/app.css'), /@import ['"].\/typography\.css['"]/)
  for (const file of ['ConfirmDialog', 'DraftSessionDialog', 'HostPickerModal']) {
    assert.match(read('components/' + file + '.tsx'), /<Modal\s[\s\S]*?\btitle=\{/)
  }
  assert.match(read('components/Modal.tsx'), /<h2\b[^>]*\bui-dialog-title\b/)
  assert.ok(styles.includes('.ui-dialog-title'))
})

test('metric card preserves primary readings, error feedback and role identity in both densities', async t => {
  const load = await loadModules(t)
  const { MetricHostCard } = await load('/src/renderer/src/components/metrics/MetricHostCard.tsx')
  const { setLanguage } = await load('/src/shared/i18n.ts')
  const host = { id: 'prod', alias: 'Prod', username: 'admin', hostname: 'host.example', port: 22 }
  const snapshot = {
    cpuPercent: 100, memoryPercent: 52, memoryCachedPercent: 17, diskPercent: 0,
    cpuSeries: [], memorySeries: [], updatedAt: '09:10:11'
  }
  for (const language of ['zh-CN', 'en-US']) {
    setLanguage(language)
    for (const compact of [true, false]) {
      const html = renderToStaticMarkup(createElement(MetricHostCard, {
        compact, host, snapshot, metricError: 'Connection failed',
        rowSpan: 1, removing: false, isSampling: false, onSample() {}, onRemove() {}
      }))
      assert.ok(html.includes(compact ? 'data-density="compact"' : 'data-density="dense"'))
      for (const role of ['card-title', 'metadata', 'metric-label', 'metric-value', 'feedback']) {
        assert.ok(html.includes('ui-' + role), role)
      }
      assert.match(html, /aria-valuenow="100"/)
      assert.match(html, /aria-valuenow="0"/)
      assert.match(html, /Connection failed/)
      if (compact) {
        assert.match(html, /aria-valuetext="[^"]*52%[^"]*17%[^"]*31%"/)
        for (const value of [100, 52, 17, 31, 0]) assert.ok(html.includes('>' + value + '%<'))
      }
    }
  }
})

test('settings controls carry their text roles and native form semantics across translations', async t => {
  const load = await loadModules(t)
  const { SectionHeader, SettingGroup, SettingRow, SettingChoices, SettingNotice } =
    await load('/src/renderer/src/components/SettingsControls.tsx')
  const { Select } = await load('/src/renderer/src/components/Select.tsx')
  const options = [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]
  const onChange = () => {}
  for (const title of ['界面语言', 'Language']) {
    const html = renderToStaticMarkup(createElement('main', null,
      createElement(SectionHeader, { title, description: 'Description' }),
      createElement(SettingGroup, { label: title },
        createElement(SettingRow, { title, description: 'Help', searchName: '界面语言', htmlFor: 'setting' },
          createElement(Select, { id: 'setting', options, value: 'off', size: 'xs', onChange }))),
      createElement(SettingChoices, { label: title, options, value: 'on', onChange }),
      createElement(SettingNotice, null, 'Invalid')
    ))
    for (const role of ['page-title', 'subtitle', 'section-title', 'field-label', 'field-value', 'help-text', 'action-label', 'feedback']) {
      assert.ok(html.includes('ui-' + role), role)
    }
    assert.match(html, /<label for="setting"/)
    assert.match(html, /data-setting-name="界面语言"/)
    assert.match(html, /role="combobox" data-density="compact"/)
    assert.equal(html.match(/type="radio"/g)?.length, 2)
    assert.equal(html.match(/checked=""/g)?.length, 1)
    assert.match(html, /role="alert"/)
  }
})
