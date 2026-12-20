import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildHostMetricsProbeCommand,
  formatHostUptime,
  parseHostMetricsOutput
} from '../src/main/ssh/host-metrics.ts'

const SAMPLE_HOST = {
  id: 'host-1',
  alias: 'prod-gpu-01',
  hostname: '10.0.0.10'
}

test('parses Linux cold-start metrics including CPU, memory, disk, network, and GPU', () => {
  const raw = [
    '===OS===',
    'Linux',
    '===STAT1===',
    'cpu  1000 0 500 8500 0 0 0 0 0 0',
    '===NET1===',
    'Inter-|   Receive |  Transmit',
    ' face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed',
    '    lo: 10000 100 0 0 0 0 0 0 10000 100 0 0 0 0 0 0',
    '  eth0: 1048576 100 0 0 0 0 0 0 2097152 100 0 0 0 0 0 0',
    '===DISK1===',
    '   8       0 sda 100 0 2000 0 100 0 4000 0 0 0 0',
    '   8       1 sda1 100 0 2000 0 100 0 4000 0 0 0 0',
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0 0 0',
    '===MEM===',
    'MemTotal:       16000000 kB',
    'MemFree:         2000000 kB',
    'MemAvailable:    4000000 kB',
    '===DF===',
    '/dev/sda1 100000000 62000000 38000000 62% /',
    '===NET===',
    '    lo: 20000 200 0 0 0 0 0 0 20000 200 0 0 0 0 0 0',
    '  eth0: 1363149 120 0 0 0 0 0 0 2254438 110 0 0 0 0 0 0',
    '===DISK===',
    '   8       0 sda 110 0 3229 0 110 0 4614 0 0 0 0',
    '   8       1 sda1 110 0 3229 0 110 0 4614 0 0 0 0',
    '===LOAD===',
    '1.25 0.90 0.75 2/256 12345',
    '===UPTIME===',
    '1051200.50 4000000.00',
    '===GPU===',
    '64, 8192, 16384, 67',
    '36, 4096, 16384, 71'
  ].join('\n')

  const { snapshot, nextCounters } = parseHostMetricsOutput(raw, SAMPLE_HOST, null, 1_700_000_000_000)

  assert.equal(snapshot.cpuPercent, 40)
  assert.equal(snapshot.memoryPercent, 75)
  assert.equal(snapshot.diskPercent, 62)
  assert.equal(snapshot.networkRxMBps, 1)
  assert.equal(snapshot.networkTxMBps, 0.5)
  assert.equal(snapshot.networkMBps, 1.5)
  assert.equal(snapshot.diskReadMBps, 2)
  assert.equal(snapshot.diskWriteMBps, 1)
  assert.equal(snapshot.gpuPercent, 50)
  assert.equal(snapshot.gpuMemoryPercent, 38)
  assert.equal(snapshot.gpuTempC, 71)
  assert.deepEqual(snapshot.loadAverage, [1.25, 0.9, 0.75])
  assert.equal(snapshot.uptime, '12天 4小时')
  assert.deepEqual(snapshot.cpuSeries, [40])
  assert.deepEqual(snapshot.memorySeries, [75])
  assert.ok(nextCounters.cpuTotal && nextCounters.netRxBytes)
})

test('computes warm-start deltas from previous counters and appends rolling series', () => {
  const first = parseHostMetricsOutput(
    [
      '===STAT===',
      'cpu  1000 0 500 8500 0 0 0 0',
      '===MEM===',
      'MemTotal: 10000 kB',
      'MemAvailable: 6000 kB',
      '===DF===',
      '/dev/vda1 100 50 50 50% /',
      '===NET===',
      '  eth0: 1048576 0 0 0 0 0 0 0 1048576 0 0 0 0 0 0 0',
      '===DISK===',
      '   252 0 vda 0 0 2048 0 0 0 2048 0 0 0 0'
    ].join('\n'),
    SAMPLE_HOST,
    null,
    1_700_000_000_000
  )

  const second = parseHostMetricsOutput(
    [
      '===STAT===',
      'cpu  1500 0 500 9000 0 0 0 0',
      '===MEM===',
      'MemTotal: 10000 kB',
      'MemAvailable: 5000 kB',
      '===DF===',
      '/dev/vda1 100 55 45 55% /',
      '===NET===',
      '  eth0: 6291456 0 0 0 0 0 0 0 3670016 0 0 0 0 0 0 0',
      '===DISK===',
      '   252 0 vda 0 0 22528 0 0 0 12288 0 0 0 0'
    ].join('\n'),
    SAMPLE_HOST,
    first.nextCounters,
    1_700_000_005_000
  )

  assert.equal(second.snapshot.cpuPercent, 50)
  assert.equal(second.snapshot.memoryPercent, 50)
  assert.equal(second.snapshot.diskPercent, 55)
  assert.equal(second.snapshot.networkRxMBps, 1)
  assert.equal(second.snapshot.networkTxMBps, 0.5)
  assert.equal(second.snapshot.diskReadMBps, 2)
  assert.equal(second.snapshot.diskWriteMBps, 1)
  assert.deepEqual(second.snapshot.cpuSeries, [0, 50])
  assert.deepEqual(second.snapshot.memorySeries, [40, 50])
})

test('builds cold vs warm probe commands and formats uptime cleanly', () => {
  assert.ok(buildHostMetricsProbeCommand(true).includes('===STAT1==='))
  assert.ok(!buildHostMetricsProbeCommand(false).includes('===STAT1==='))
  assert.equal(formatHostUptime(90), '1分钟')
  assert.equal(formatHostUptime(3 * 3600 + 25 * 60), '3小时 25分')
  assert.equal(formatHostUptime(5 * 86400 + 2 * 3600), '5天 2小时')
})
