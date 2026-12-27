import { inViewport, viewportWidth as width } from './viewport'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@renderer/styles/app.css'
import { setLanguage } from '@shared/i18n'
import { createFolderRecord, createHostRecord } from '@shared/records'
import type { HostMetricSnapshot } from '@shared/types'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'
import { DraftSessionDialog } from '@renderer/components/DraftSessionDialog'
import { HostPickerModal } from '@renderer/components/HostPickerModal'
import { MetricHostCard } from '@renderer/components/metrics/MetricHostCard'

const host = createHostRecord('host01', {
  alias: 'Very-Long-Production-Host-Name-east-region', hostname: 'platform-01.example.com',
  username: 'admin', port: 22, folderId: 'a', authMethod: 'password'
})
const snapshot: HostMetricSnapshot = {
  hostId: host.id, hostAlias: host.alias, hostname: host.hostname, updatedAt: '12:34:56',
  cpuPercent: 100, cpuCoreCount: 48, cpuCores: [5, 50, 90, 100, 75, 47, 25, 99],
  cpuSeries: [3, 45, 6, 10, 12, 100], memorySeries: [10, 30, 45, 90, 80, 65],
  memoryPercent: 65, memoryUsedPercent: 65, memoryTotalMB: 65536, memoryCachedMB: 8192,
  memoryCachedPercent: 12, memoryFreeMB: 8192, memoryUsedMB: 32768,
  diskPercent: 89, diskPartitions: [{ mount: '/', usedGB: 456, totalGB: 512, percent: 89 }],
  osName: 'macOS', arch: 'arm64', kernel: 'Darwin 25', uptime: '42 days', timezone: 'Asia/Shanghai',
  gpuPercent: 23, gpuMemoryTotalMB: 32768, gpuMemoryUsedMB: 16384, gpuTempC: 58,
  gpuName: 'Graphics Processing Unit', networkMBps: 8,
  gpuDevices: [{
    index: 0, name: 'GPU', temperatureC: 45, powerW: 25, powerLimitW: 200, fanPercent: 12,
    utilizationPercent: 23, memoryTotalMB: 32768, memoryUsedMB: 16384,
    processes: [{ name: 'python', pid: 12345, memoryMB: 2345 }]
  }],
  networkInterfaces: [{ name: 'en0', addresses: ['172.16.0.123', '192.168.0.119'] }]
}

const root = createRoot(document.getElementById('root')!)
const html = document.documentElement
const noop = () => {}
const folders = [
  createFolderRecord('a', { name: 'East', parentId: 'b' }),
  createFolderRecord('b', { name: 'Region', parentId: null })
]
const hosts = [host, { ...host, id: 'host02', alias: 'Database', folderId: 'b' }]
const style = document.createElement('style')
style.textContent = '* { animation: none !important; transition: none !important }'
document.head.append(style)

const size = (selector: string) => parseFloat(getComputedStyle(document.querySelector(selector)!).fontSize)
const readouts = ['.ui-card-title', '.ui-metadata', '.ui-metric-value', '.ui-feedback']
const metrics = ['dense', 'compact'].flatMap(density =>
  [...readouts, '.ui-metric-label'].map(role => '[data-density=' + density + '] ' + role)
)

function checkLayout(dialog: boolean) {
  const panel = document.querySelector<HTMLElement>(dialog ? '[role=dialog]' : '#root')!
  for (const element of panel.querySelectorAll<HTMLElement>('*')) {
    if (element.clientWidth <= 1 || element.scrollWidth <= element.clientWidth + 2) continue
    if (element.closest('[aria-hidden=true]') || getComputedStyle(element).overflowX !== 'visible') continue
    throw Error('horizontal overflow in ' + element.className)
  }
  if (size('[data-density=compact] .ui-metadata') >= size('[data-density=dense] .ui-metadata')) {
    throw Error('compact metadata did not shrink')
  }
  for (const role of ['.ui-metric-value', '.ui-feedback']) {
    if (size('[data-density=compact] ' + role) !== size('[data-density=dense] ' + role)) {
      throw Error('density changed ' + role)
    }
  }
}

function checkIndependence() {
  const before = readouts.map(size)
  const override = document.createElement('style')
  override.textContent = '.ui-dialog-title { font-size: 21px } .ui-metric-label { font-size: 14px }'
  document.head.append(override)
  if (size('.ui-dialog-title') !== 21 || size('.ui-metric-label') !== 14 ||
      readouts.some((role, index) => size(role) !== before[index])) {
    throw Error('changing a role affected unrelated text')
  }
  override.remove()
}

let scenario = 'viewport'
function runMatrix() {
  let count = 0
  for (const theme of ['light', 'dark']) {
    for (const language of ['zh-CN', 'en-US']) {
      setLanguage(language)
      html.lang = language
      html.dataset.theme = theme
      const en = language === 'en-US'
      const cards = (
        <div style={{ width: width === 410 ? 268 : 365 }}>
          {[false, true].map(compact => (
            <MetricHostCard
              key={String(compact)} compact={compact} host={host} snapshot={snapshot}
              rowSpan={1} removing={false} isSampling={false} onSample={noop} onRemove={noop}
              metricError={en ? 'Connection failed connecting to platform-01.example.com' : '无法连接到 platform-01.example.com'}
            />
          ))}
        </div>
      )
      const screens = {
        confirm: <ConfirmDialog open title={en ? 'Delete production database?' : '删除生产数据库？'}
          description={en ? 'This operation cannot be undone' : '删除后无法恢复。'}
          confirmLabel={en ? 'Delete' : '删除'} onCancel={noop} onConfirm={noop} />,
        draft: <DraftSessionDialog open onCancel={noop} onDiscard={noop} onKeep={noop} />,
        picker: <HostPickerModal open hosts={hosts} folders={folders} initialSelectedHostIds={[]}
          onClose={noop} onConfirm={noop} />,
        cards: null
      }
      const baseline = new Map<string, number>()
      for (const scale of ['standard', 'small', 'large']) {
        html.dataset.fontSize = scale
        const factor = Number(getComputedStyle(html).getPropertyValue('--font-scale'))
        if ((scale === 'small' && !(factor > 0 && factor < 1)) ||
            (scale === 'large' && !(factor > 1)) || (scale === 'standard' && factor !== 1)) {
          throw Error('unexpected scale ' + scale + ' = ' + factor)
        }
        for (const [name, modal] of Object.entries(screens)) {
          scenario = [theme, language, scale, name].join(' / ')
          flushSync(() => root.render(<>{cards}{modal}</>))
          checkLayout(Boolean(modal))
          for (const role of modal ? [...metrics, '.ui-dialog-title'] : metrics) {
            if (!baseline.has(role)) baseline.set(role, size(role))
            if (Math.abs(size(role) - baseline.get(role)! * factor) > 0.01) {
              throw Error('inconsistent scale for ' + role)
            }
          }
          if (modal) checkIndependence()
          count++
        }
      }
    }
  }
  return count
}

await inViewport(runMatrix, () => scenario)
