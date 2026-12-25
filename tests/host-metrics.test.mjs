import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const {
  buildHostMetricsProbeCommand,
  formatHostUptime,
  HostMetricsCollector,
  parseHostMetricsOutput
} = await loader.load('/src/main/ssh/host-metrics.ts')

const SAMPLE_HOST = {
  id: 'host-1',
  alias: 'prod-gpu-01',
  hostname: '10.0.0.10'
}

const FULL_SAMPLE_RAW = [
  '===SYS===',
  'Linux',
  '5.15.0-91-generic',
  'x86_64',
  'CST +0800',
  'PRETTY_NAME="Ubuntu 22.04.4 LTS"',
  '===IP===',
  'eth0 inet 10.0.0.10/24',
  'wg0 inet 10.66.66.1/24',
  '===STAT1===',
  'cpu  1000 0 500 8500 0 0 0 0 0 0',
  'cpu0 500 0 250 4250 0 0 0 0 0 0',
  'cpu1 500 0 250 4250 0 0 0 0 0 0',
  '===NET1===',
  '    lo: 10000 100 0 0 0 0 0 0 10000 100 0 0 0 0 0 0',
  '  eth0: 1048576 100 0 0 0 0 0 0 2097152 100 0 0 0 0 0 0',
  '===DISK1===',
  '   8       0 sda 100 0 2000 0 100 0 4000 0 0 0 0',
  '===STAT===',
  'cpu  1300 0 600 9100 0 0 0 0 0 0',
  'cpu0 700 0 300 4500 0 0 0 0 0 0',
  'cpu1 600 0 300 4600 0 0 0 0 0 0',
  '===MEM===',
  'MemTotal:       16384000 kB',
  'MemFree:         2048000 kB',
  'MemAvailable:    4096000 kB',
  'Buffers:          512000 kB',
  'Cached:          1536000 kB',
  'SReclaimable:     512000 kB',
  '===DF===',
  'Filesystem     1024-blocks      Used Available Capacity Mounted on',
  'tmpfs              1638400       100   1638300       1% /run',
  '/dev/sda1        104857600  65011712  39845888      62% /',
  '/dev/sdb1        524288000 104857600 419430400      20% /maildata',
  '===NET===',
  '    lo: 20000 200 0 0 0 0 0 0 20000 200 0 0 0 0 0 0',
  '  eth0: 1363149 120 0 0 0 0 0 0 2254438 110 0 0 0 0 0 0',
  '===DISK===',
  '   8       0 sda 110 0 3229 0 110 0 4614 0 0 0 0',
  '===LOAD===',
  '1.25 0.90 0.75 2/256 12345',
  '===UPTIME===',
  '1051200.50 4000000.00',
  '===GPU===',
  'NVIDIA RTX 4090, 64, 8192, 16384, 67, 210.4',
  'NVIDIA RTX 4090, 36, 4096, 16384, 71, 149.6'
].join('\n')

const COMPACT_SAMPLE_RAW = [
  '===STAT1===',
  'cpu  1000 0 500 8500 0 0 0 0 0 0',
  'cpu0 500 0 250 4250 0 0 0 0 0 0',
  'cpu1 500 0 250 4250 0 0 0 0 0 0',
  '===STAT===',
  'cpu  1300 0 600 9100 0 0 0 0 0 0',
  'cpu0 700 0 300 4500 0 0 0 0 0 0',
  'cpu1 600 0 300 4600 0 0 0 0 0 0',
  '===MEM===',
  'MemTotal:       16384000 kB',
  'MemFree:         2048000 kB',
  'MemAvailable:    4096000 kB',
  'Buffers:          512000 kB',
  'Cached:          1536000 kB',
  'SReclaimable:     512000 kB',
  '===DF===',
  'Filesystem     1024-blocks      Used Available Capacity Mounted on',
  '/dev/sda1        104857600  65011712  39845888      62% /',
  '/dev/sdb1        524288000 104857600 419430400      20% /maildata'
].join('\n')

test('parses Linux cold-start metrics including per-core CPU, memory breakdown, partitions, sysinfo, and GPU', () => {
  const raw = [
    '===SYS===',
    'Linux',
    '5.15.0-91-generic',
    'x86_64',
    'CST +0800',
    'PRETTY_NAME="Ubuntu 22.04.4 LTS"',
    '===IP===',
    'eth0 inet 10.0.0.10/24',
    'wg0 inet 10.66.66.1/24',
    'lo inet 127.0.0.1/8',
    '===STAT1===',
    'cpu  1000 0 500 8500 0 0 0 0 0 0',
    'cpu0 500 0 250 4250 0 0 0 0 0 0',
    'cpu1 500 0 250 4250 0 0 0 0 0 0',
    '===NET1===',
    '    lo: 10000 100 0 0 0 0 0 0 10000 100 0 0 0 0 0 0',
    '  eth0: 1048576 100 0 0 0 0 0 0 2097152 100 0 0 0 0 0 0',
    '===DISK1===',
    '   8       0 sda 100 0 2000 0 100 0 4000 0 0 0 0',
    '   8       1 sda1 100 0 2000 0 100 0 4000 0 0 0 0',
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0 0 0',
    'cpu0 700 0 300 4500 0 0 0 0 0 0',
    'cpu1 600 0 300 4600 0 0 0 0 0 0',
    '===MEM===',
    'MemTotal:       16384000 kB',
    'MemFree:         2048000 kB',
    'MemAvailable:    4096000 kB',
    'Buffers:          512000 kB',
    'Cached:          1536000 kB',
    'SReclaimable:     512000 kB',
    '===DF===',
    'Filesystem     1024-blocks      Used Available Capacity Mounted on',
    'tmpfs              1638400       100   1638300       1% /run',
    '/dev/sda1        104857600  65011712  39845888      62% /',
    '/dev/sdb1        524288000 104857600 419430400      20% /data',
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
    'NVIDIA RTX 4090, 64, 8192, 16384, 67, 210.4',
    'NVIDIA RTX 4090, 36, 4096, 16384, 71, 149.6'
  ].join('\n')

  const { snapshot, nextCounters } = parseHostMetricsOutput(raw, SAMPLE_HOST, null, 1_700_000_000_000)

  assert.equal(snapshot.osName, 'Ubuntu 22.04.4 LTS')
  assert.equal(snapshot.kernel, '5.15.0-91-generic')
  assert.equal(snapshot.arch, 'x86_64')
  assert.equal(snapshot.timezone, 'CST +0800')
  assert.deepEqual(snapshot.ipAddresses, ['10.0.0.10', '10.66.66.1'])
  assert.deepEqual(snapshot.networkInterfaces, [
    { name: 'eth0', addresses: ['10.0.0.10'] },
    { name: 'wg0', addresses: ['10.66.66.1'] }
  ])
  assert.equal(snapshot.cpuPercent, 40)
  assert.equal(snapshot.cpuCoreCount, 2)
  assert.deepEqual(snapshot.cpuCores, [50, 30])
  assert.equal(snapshot.memoryPercent, 75)
  assert.equal(snapshot.memoryUsedPercent, 75)
  assert.equal(snapshot.memoryCachedPercent, 16)
  assert.equal(snapshot.memoryTotalMB, 16000)
  assert.equal(snapshot.memoryUsedMB, 12000)
  assert.equal(snapshot.memoryCachedMB, 2500)
  assert.equal(snapshot.memoryFreeMB, 1500)
  assert.equal(snapshot.diskPercent, 62)
  assert.equal(snapshot.diskPartitions?.length, 2)
  assert.equal(snapshot.diskPartitions?.[0]?.mount, '/')
  assert.equal(snapshot.diskPartitions?.[1]?.mount, '/data')
  assert.equal(snapshot.networkRxMBps, 1)
  assert.equal(snapshot.networkTxMBps, 0.5)
  assert.equal(snapshot.diskReadMBps, 2)
  assert.equal(snapshot.diskWriteMBps, 1)
  assert.equal(snapshot.gpuName, 'NVIDIA RTX 4090 ×2')
  assert.equal(snapshot.gpuPercent, 50)
  assert.equal(snapshot.gpuMemoryPercent, 38)
  assert.equal(snapshot.gpuMemoryUsedMB, 12288)
  assert.equal(snapshot.gpuMemoryTotalMB, 32768)
  assert.equal(snapshot.gpuTempC, 71)
  assert.equal(snapshot.gpuPowerW, 360)
  assert.deepEqual(snapshot.loadAverage, [1.25, 0.9, 0.75])
  assert.equal(snapshot.uptime, '12天 4小时')
  assert.deepEqual(snapshot.cpuSeries, [40])
  assert.deepEqual(snapshot.memorySeries, [75])
  assert.deepEqual(snapshot.diskReadSeries, [2])
  assert.deepEqual(snapshot.diskWriteSeries, [1])
  assert.equal(nextCounters.cpuCoreCounters?.length, 2)
})

test('computes warm-start deltas from previous counters and appends rolling series', () => {
  const first = parseHostMetricsOutput(
    [
      '===STAT===',
      'cpu  1000 0 500 8500 0 0 0 0',
      'cpu0 500 0 250 4250 0 0 0 0',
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
      'cpu0 1000 0 250 4750 0 0 0 0',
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
  assert.deepEqual(second.snapshot.cpuCores, [50])
  assert.equal(second.snapshot.memoryPercent, 50)
  assert.equal(second.snapshot.diskPercent, 55)
  assert.equal(second.snapshot.networkRxMBps, 1)
  assert.equal(second.snapshot.networkTxMBps, 0.5)
  assert.equal(second.snapshot.diskReadMBps, 2)
  assert.equal(second.snapshot.diskWriteMBps, 1)
  assert.deepEqual(first.snapshot.cpuSeries, [null])
  assert.deepEqual(first.snapshot.networkRxSeries, [null])
  assert.deepEqual(first.snapshot.diskReadSeries, [null])
  assert.deepEqual(second.snapshot.cpuSeries, [null, 50])
  assert.deepEqual(second.snapshot.memorySeries, [40, 50])
  assert.deepEqual(second.snapshot.networkRxSeries, [null, 1])
  assert.deepEqual(second.snapshot.networkTxSeries, [null, 0.5])
  assert.deepEqual(second.snapshot.diskReadSeries, [null, 2])
  assert.deepEqual(second.snapshot.diskWriteSeries, [null, 1])
})

test('records unavailable throughput samples as null slots', () => {
  const raw = [
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0',
    '===MEM===',
    'MemTotal: 10000 kB',
    'MemAvailable: 6000 kB'
  ].join('\n')

  const { snapshot, nextCounters } = parseHostMetricsOutput(
    raw,
    SAMPLE_HOST,
    null,
    1_700_000_000_000
  )

  assert.equal(snapshot.diskReadMBps, undefined)
  assert.equal(snapshot.diskWriteMBps, undefined)
  assert.deepEqual(snapshot.networkRxSeries, [null])
  assert.deepEqual(snapshot.networkTxSeries, [null])
  assert.deepEqual(snapshot.diskReadSeries, [null])
  assert.deepEqual(snapshot.diskWriteSeries, [null])

  const second = parseHostMetricsOutput(
    raw,
    SAMPLE_HOST,
    nextCounters,
    1_700_000_005_000
  )

  assert.deepEqual(second.snapshot.networkRxSeries, [null, null])
  assert.deepEqual(second.snapshot.networkTxSeries, [null, null])
  assert.deepEqual(second.snapshot.diskReadSeries, [null, null])
  assert.deepEqual(second.snapshot.diskWriteSeries, [null, null])
})

test('keeps a 15-minute rolling window for every trend series', () => {
  const raw = [
    '===STAT1===',
    'cpu  1000 0 500 8500 0 0 0 0',
    '===NET1===',
    '  eth0: 1048576 0 0 0 0 0 0 0 1048576 0 0 0 0 0 0 0',
    '===DISK1===',
    '   8 0 sda 100 0 2000 0 100 0 4000 0 0 0 0',
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0',
    '===MEM===',
    'MemTotal: 10000 kB',
    'MemAvailable: 6000 kB',
    '===NET===',
    '  eth0: 1363149 0 0 0 0 0 0 0 2254438 0 0 0 0 0 0 0',
    '===DISK===',
    '   8 0 sda 110 0 3229 0 110 0 4614 0 0 0 0'
  ].join('\n')

  let counters = null
  let snapshot = null
  for (let index = 0; index < 190; index += 1) {
    const result = parseHostMetricsOutput(
      raw,
      SAMPLE_HOST,
      counters,
      1_700_000_000_000 + index * 5_000
    )
    counters = result.nextCounters
    snapshot = result.snapshot
  }

  for (const series of [
    snapshot.cpuSeries,
    snapshot.memorySeries,
    snapshot.networkRxSeries,
    snapshot.networkTxSeries,
    snapshot.diskReadSeries,
    snapshot.diskWriteSeries
  ]) {
    assert.equal(series.length, 180)
    assert.ok(series.every((value) => Number.isFinite(value)))
  }
})

test('keeps null collection slots in the bounded rolling history', () => {
  const raw = [
    '===STAT1===',
    'cpu  1000 0 500 8500 0 0 0 0',
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0',
    '===MEM===',
    'MemTotal: 10000 kB',
    'MemAvailable: 6000 kB'
  ].join('\n')

  let counters = null
  let snapshot = null
  for (let index = 0; index < 200; index += 1) {
    const result = parseHostMetricsOutput(
      raw,
      SAMPLE_HOST,
      counters,
      1_700_000_000_000 + index * 5_000
    )
    counters = result.nextCounters
    snapshot = result.snapshot
  }

  assert.equal(snapshot.cpuSeries.length, 180)
  assert.ok(snapshot.cpuSeries.every((value) => Number.isFinite(value)))
  for (const series of [
    snapshot.networkRxSeries,
    snapshot.networkTxSeries,
    snapshot.diskReadSeries,
    snapshot.diskWriteSeries
  ]) {
    assert.equal(series.length, 180)
    assert.ok(series.every((value) => value === null))
  }
})

test('clearing host metrics drops cached history and stale in-flight samples', async () => {
  const raw = [
    '===STAT1===',
    'cpu  1000 0 500 8500 0 0 0 0',
    '===NET1===',
    '  eth0: 1048576 0 0 0 0 0 0 0 1048576 0 0 0 0 0 0 0',
    '===DISK1===',
    '   8 0 sda 100 0 2000 0 100 0 4000 0 0 0 0',
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0',
    '===MEM===',
    'MemTotal: 10000 kB',
    'MemAvailable: 6000 kB',
    '===NET===',
    '  eth0: 1363149 0 0 0 0 0 0 0 2254438 0 0 0 0 0 0 0',
    '===DISK===',
    '   8 0 sda 110 0 3229 0 110 0 4614 0 0 0 0'
  ].join('\n')
  const collector = new HostMetricsCollector()
  const sshManager = {
    execProbe: async () => ({ ok: true, stdout: raw })
  }

  const first = await collector.sampleHost(sshManager, SAMPLE_HOST)
  assert.equal(first.ok, true)
  assert.ok(collector.getCachedSnapshots()[SAMPLE_HOST.id])

  collector.clearHost(SAMPLE_HOST.id)
  assert.deepEqual(collector.getCachedSnapshots(), {})

  const fresh = await collector.sampleHost(sshManager, SAMPLE_HOST)
  assert.equal(fresh.ok, true)
  assert.deepEqual(fresh.snapshot.cpuSeries, [40])
  assert.deepEqual(fresh.snapshot.networkRxSeries, [1])
  assert.deepEqual(fresh.snapshot.diskReadSeries, [2])

  let release = () => {}
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const delayedSshManager = {
    execProbe: async () => {
      await gate
      return { ok: true, stdout: raw }
    }
  }
  const pending = collector.sampleHost(delayedSshManager, SAMPLE_HOST)
  collector.clearHost(SAMPLE_HOST.id)
  release()
  await pending

  assert.deepEqual(collector.getCachedSnapshots(), {})
})

test('builds cold vs warm probe commands and formats uptime cleanly', () => {
  assert.ok(buildHostMetricsProbeCommand(true).includes('===STAT1==='))
  assert.ok(!buildHostMetricsProbeCommand(false).includes('===STAT1==='))
  const command = buildHostMetricsProbeCommand(false)
  assert.ok(command.includes('--query-gpu=index,uuid,utilization.gpu,memory.used,memory.total'))
  assert.ok(command.includes('--query-compute-apps=gpu_uuid,pid,used_memory,process_name'))
  assert.equal(formatHostUptime(90), '1分钟')
  assert.equal(formatHostUptime(3 * 3600 + 25 * 60), '3小时 25分')
  assert.equal(formatHostUptime(5 * 86400 + 2 * 3600), '5天 2小时')
})

test('warm probes omit static sections and reuse cached static details', () => {
  const dynamicOnly = buildHostMetricsProbeCommand(false, false)
  assert.ok(!dynamicOnly.includes('===SYS==='))
  assert.ok(!dynamicOnly.includes('===IP==='))
  assert.ok(!dynamicOnly.includes('===DF==='))
  assert.ok(dynamicOnly.includes('===STAT==='))
  assert.ok(dynamicOnly.includes('===MEM==='))
  assert.ok(dynamicOnly.includes('===NET==='))
  assert.ok(dynamicOnly.includes('===DISK==='))
  assert.ok(dynamicOnly.includes('===GPU==='))

  const firstRaw = [
    '===SYS===',
    'Linux',
    '6.8.0',
    'x86_64',
    'CST +0800',
    'PRETTY_NAME="Ubuntu 24.04 LTS"',
    '===IP===',
    'eth0 inet 10.0.0.10/24',
    '===STAT1===',
    'cpu  1000 0 500 8500 0 0 0 0',
    '===DF===',
    '/dev/sda1 100 40 60 40% /',
    '===STAT===',
    'cpu  1300 0 600 9100 0 0 0 0',
    '===MEM===',
    'MemTotal: 10000 kB',
    'MemAvailable: 6000 kB',
    '===NET===',
    '  eth0: 1048576 0 0 0 0 0 0 0 1048576 0 0 0 0 0 0 0',
    '===DISK===',
    '   8 0 sda 100 0 2000 0 100 0 4000 0 0 0 0'
  ].join('\n')
  const first = parseHostMetricsOutput(
    firstRaw,
    SAMPLE_HOST,
    null,
    1_700_000_000_000
  )

  const warmRaw = [
    '===STAT===',
    'cpu  1600 0 600 9400 0 0 0 0',
    '===MEM===',
    'MemTotal: 10000 kB',
    'MemAvailable: 5000 kB',
    '===NET===',
    '  eth0: 2097152 0 0 0 0 0 0 0 1572864 0 0 0 0 0 0 0',
    '===DISK===',
    '   8 0 sda 110 0 2048 0 110 0 4096 0 0 0 0'
  ].join('\n')
  const second = parseHostMetricsOutput(
    warmRaw,
    SAMPLE_HOST,
    first.nextCounters,
    1_700_000_005_000,
    { includeStaticInfo: false }
  )

  assert.equal(second.snapshot.osName, 'Ubuntu 24.04 LTS')
  assert.equal(second.snapshot.kernel, '6.8.0')
  assert.deepEqual(second.snapshot.ipAddresses, ['10.0.0.10'])
  assert.equal(second.snapshot.diskPercent, 40)
  assert.equal(second.nextCounters.staticSampledAtMs, 1_700_000_000_000)
})

test('parses multi-GPU devices with utilization, VRAM and top VRAM processes', () => {
  const raw = [
    '===GPU===',
    'G 0, GPU-aaa, 72, 10240, 24576, 66, 180.5, 350, 55, 550.54.15, NVIDIA A100-PCIE-40GB',
    'G 1, GPU-bbb, 5, 2048, 24576, 41, 30.2, 350, 30, 550.54.15, NVIDIA A100-PCIE-40GB',
    'A GPU-aaa, 500, 100, /usr/bin/python3',
    'A GPU-aaa, 101, 6400, /opt/app/train.py',
    'A GPU-aaa, 202, 2048, /usr/bin/python3',
    'A GPU-aaa, 303, 1024, /usr/bin/ffmpeg',
    'A GPU-aaa, 404, 512, /usr/bin/python3',
    'A GPU-aaa, 505, 256, /usr/bin/python3',
    'A GPU-bbb, 777, 2048, /usr/bin/inference-server',
    'A GPU-unknown, 999, 9999, /usr/bin/orphan'
  ].join('\n')

  const { snapshot } = parseHostMetricsOutput(raw, SAMPLE_HOST, null, 1_700_000_000_000)

  assert.equal(snapshot.gpuName, 'NVIDIA A100-PCIE-40GB ×2')
  assert.equal(snapshot.gpuPercent, 39)
  assert.equal(snapshot.gpuMemoryUsedMB, 12288)
  assert.equal(snapshot.gpuMemoryTotalMB, 49152)
  assert.equal(snapshot.gpuMemoryPercent, 25)
  assert.equal(snapshot.gpuTempC, 66)
  assert.equal(snapshot.gpuPowerW, 211)

  assert.equal(snapshot.gpuDevices?.length, 2)
  const [first, second] = snapshot.gpuDevices
  assert.equal(first.index, 0)
  assert.equal(first.uuid, 'GPU-aaa')
  assert.equal(first.driver, '550.54.15')
  assert.equal(first.utilizationPercent, 72)
  assert.equal(first.memoryUsedMB, 10240)
  assert.equal(first.memoryTotalMB, 24576)
  assert.equal(first.memoryPercent, 42)
  assert.equal(first.temperatureC, 66)
  assert.equal(first.powerW, 181)
  assert.equal(first.powerLimitW, 350)
  assert.equal(first.fanPercent, 55)
  assert.deepEqual(
    first.processes.map((proc) => [proc.pid, proc.name, proc.memoryMB]),
    [
      [101, '/opt/app/train.py', 6400],
      [202, '/usr/bin/python3', 2048],
      [303, '/usr/bin/ffmpeg', 1024],
      [404, '/usr/bin/python3', 512],
      [505, '/usr/bin/python3', 256]
    ]
  )
  assert.equal(second.index, 1)
  assert.equal(second.utilizationPercent, 5)
  assert.deepEqual(
    second.processes.map((proc) => [proc.pid, proc.name, proc.memoryMB]),
    [[777, '/usr/bin/inference-server', 2048]]
  )

  assert.deepEqual(
    snapshot.gpuProcesses?.map((proc) => [proc.gpuIndex, proc.pid, proc.memoryMB]),
    [
      [0, 101, 6400],
      [0, 202, 2048],
      [1, 777, 2048],
      [0, 303, 1024],
      [0, 404, 512]
    ]
  )
})

test('parses unified-memory GPUs where nvidia-smi reports memory as N/A', () => {
  const raw = [
    '===GPU===',
    'G 0, GPU-4cc7e6fb-ec55-6efb-3ce7-3eb0e2367341, 0, [N/A], [N/A], 34, 8.69, [N/A], [N/A], 580.159.03, NVIDIA GB10',
    'A GPU-4cc7e6fb-ec55-6efb-3ce7-3eb0e2367341, 3378, 53327, VLLM::EngineCore'
  ].join('\n')

  const { snapshot } = parseHostMetricsOutput(raw, SAMPLE_HOST, null, 1_700_000_000_000)

  assert.equal(snapshot.gpuName, 'NVIDIA GB10')
  assert.equal(snapshot.gpuPercent, 0)
  assert.equal(snapshot.gpuMemoryUsedMB, undefined)
  assert.equal(snapshot.gpuMemoryTotalMB, undefined)
  assert.equal(snapshot.gpuMemoryPercent, undefined)
  assert.equal(snapshot.gpuTempC, 34)
  assert.equal(snapshot.gpuPowerW, 9)

  assert.equal(snapshot.gpuDevices?.length, 1)
  const [device] = snapshot.gpuDevices
  assert.equal(device.name, 'NVIDIA GB10')
  assert.equal(device.driver, '580.159.03')
  assert.equal(device.utilizationPercent, 0)
  assert.equal(device.memoryUsedMB, null)
  assert.equal(device.memoryTotalMB, null)
  assert.equal(device.memoryPercent, undefined)
  assert.equal(device.powerLimitW, undefined)
  assert.equal(device.fanPercent, undefined)
  assert.deepEqual(
    device.processes.map((proc) => [proc.pid, proc.name, proc.memoryMB]),
    [[3378, 'VLLM::EngineCore', 53327]]
  )
  assert.deepEqual(
    snapshot.gpuProcesses?.map((proc) => [proc.gpuIndex, proc.pid, proc.memoryMB]),
    [[0, 3378, 53327]]
  )
})

test('compact probes collect only CPU, memory, disk and no system details', () => {
  const cold = buildHostMetricsProbeCommand(true, true, true)
  for (const section of ['===STAT1===', '===STAT===', '===MEM===', '===DF===']) {
    assert.ok(cold.includes(section), `expected compact probe to include ${section}`)
  }
  for (const section of [
    '===SYS===',
    '===IP===',
    '===NET1===',
    '===DISK1===',
    '===NET===',
    '===DISK===',
    '===LOAD===',
    '===UPTIME===',
    '===GPU===',
    'nvidia-smi'
  ]) {
    assert.ok(!cold.includes(section), `expected compact probe to omit ${section}`)
  }

  const warm = buildHostMetricsProbeCommand(false, false, true)
  assert.ok(warm.includes('===STAT==='))
  assert.ok(warm.includes('===MEM==='))
  assert.ok(!warm.includes('===STAT1==='))
  assert.ok(!warm.includes('===DF==='))
  assert.ok(!warm.includes('===SYS==='))
  assert.ok(!warm.includes('===NET==='))
  assert.ok(!warm.includes('===DISK==='))
  assert.ok(!warm.includes('===GPU==='))
  assert.ok(!warm.includes('===UPTIME==='))
})

test('compact parsing keeps only CPU, memory and root disk metrics', () => {
  const { snapshot, nextCounters } = parseHostMetricsOutput(
    FULL_SAMPLE_RAW,
    SAMPLE_HOST,
    null,
    1_700_000_000_000,
    { compact: true }
  )

  assert.equal(snapshot.cpuPercent, 40)
  assert.equal(snapshot.cpuCoreCount, 2)
  assert.equal(snapshot.cpuCores, undefined)
  assert.equal(snapshot.memoryPercent, 75)
  assert.equal(snapshot.memoryUsedPercent, 75)
  assert.equal(snapshot.memoryTotalMB, 16000)
  assert.equal(snapshot.diskPercent, 62)
  assert.deepEqual(
    snapshot.diskPartitions?.map((partition) => partition.mount),
    ['/']
  )
  assert.equal(snapshot.osName, undefined)
  assert.equal(snapshot.kernel, undefined)
  assert.equal(snapshot.arch, undefined)
  assert.equal(snapshot.timezone, undefined)
  assert.equal(snapshot.uptime, undefined)
  assert.equal(snapshot.ipAddresses, undefined)
  assert.equal(snapshot.networkInterfaces, undefined)
  assert.equal(snapshot.networkMBps, 0)
  assert.equal(snapshot.networkRxMBps, undefined)
  assert.equal(snapshot.networkTxMBps, undefined)
  assert.equal(snapshot.diskReadMBps, undefined)
  assert.equal(snapshot.diskWriteMBps, undefined)
  assert.equal(snapshot.gpuPercent, undefined)
  assert.equal(snapshot.gpuDevices, undefined)
  assert.equal(snapshot.loadAverage, undefined)
  assert.equal(snapshot.networkRxSeries, undefined)
  assert.equal(snapshot.networkTxSeries, undefined)
  assert.equal(snapshot.diskReadSeries, undefined)
  assert.equal(snapshot.diskWriteSeries, undefined)
  assert.deepEqual(snapshot.cpuSeries, [40])
  assert.deepEqual(snapshot.memorySeries, [75])
  assert.equal(nextCounters.compact, true)
  assert.equal(nextCounters.cpuCoreCounters, undefined)
  assert.equal(nextCounters.netRxBytes, undefined)
  assert.equal(nextCounters.diskReadSectors, undefined)
})

test('switches sampling modes with a cold-start probe and restores full metrics', async () => {
  const commands = []
  const sshManager = {
    execProbe: async (_host, command) => {
      commands.push(command)
      return {
        ok: true,
        stdout: command.includes('===GPU===') ? FULL_SAMPLE_RAW : COMPACT_SAMPLE_RAW
      }
    }
  }
  const collector = new HostMetricsCollector()

  const full = await collector.sampleHost(sshManager, SAMPLE_HOST)
  assert.equal(full.ok, true)
  assert.equal(full.snapshot.gpuPercent, 50)
  assert.equal(full.snapshot.diskPartitions?.length, 2)
  assert.equal(full.snapshot.osName, 'Ubuntu 22.04.4 LTS')
  assert.equal(full.snapshot.uptime, '12天 4小时')

  const compact = await collector.sampleHost(sshManager, SAMPLE_HOST, {}, { compact: true })
  assert.equal(compact.ok, true)
  assert.ok(commands[1].includes('===STAT1==='))
  assert.ok(commands[1].includes('===DF==='))
  assert.ok(!commands[1].includes('===SYS==='))
  assert.ok(!commands[1].includes('===UPTIME==='))
  assert.ok(!commands[1].includes('===GPU==='))
  assert.equal(compact.snapshot.cpuPercent, 40)
  assert.equal(compact.snapshot.memoryPercent, 75)
  assert.equal(compact.snapshot.diskPercent, 62)
  assert.deepEqual(
    compact.snapshot.diskPartitions?.map((partition) => partition.mount),
    ['/']
  )
  assert.equal(compact.snapshot.osName, undefined)
  assert.equal(compact.snapshot.uptime, undefined)
  assert.equal(compact.snapshot.gpuPercent, undefined)
  assert.equal(compact.snapshot.networkInterfaces, undefined)

  const restored = await collector.sampleHost(sshManager, SAMPLE_HOST)
  assert.equal(restored.ok, true)
  for (const section of ['===STAT1===', '===SYS===', '===IP===', '===NET===', '===DISK===', '===LOAD===', '===GPU===']) {
    assert.ok(commands[2].includes(section), `expected full probe to include ${section}`)
  }
  assert.equal(restored.snapshot.osName, 'Ubuntu 22.04.4 LTS')
  assert.equal(restored.snapshot.uptime, '12天 4小时')
  assert.equal(restored.snapshot.gpuPercent, 50)
  assert.equal(restored.snapshot.diskPartitions?.length, 2)
  assert.equal(restored.snapshot.networkRxMBps, 1)
  assert.equal(restored.snapshot.diskReadMBps, 2)
})

test('a mode change waits for the in-flight sample and then collects the requested mode', async () => {
  const commands = []
  let release = () => {}
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let firstCall = true
  const sshManager = {
    execProbe: async (_host, command) => {
      commands.push(command)
      if (firstCall) {
        firstCall = false
        await gate
        return { ok: true, stdout: FULL_SAMPLE_RAW }
      }
      return { ok: true, stdout: COMPACT_SAMPLE_RAW }
    }
  }
  const collector = new HostMetricsCollector()

  const fullPromise = collector.sampleHost(sshManager, SAMPLE_HOST)
  const compactPromise = collector.sampleHost(sshManager, SAMPLE_HOST, {}, { compact: true })
  release()
  const [full, compact] = await Promise.all([fullPromise, compactPromise])

  assert.equal(commands.length, 2)
  assert.ok(commands[0].includes('===GPU==='))
  assert.ok(!commands[1].includes('===GPU==='))
  assert.ok(commands[1].includes('===STAT1==='))
  assert.equal(full.ok, true)
  assert.equal(full.snapshot.gpuPercent, 50)
  assert.equal(compact.ok, true)
  assert.equal(compact.snapshot.gpuPercent, undefined)
  assert.deepEqual(
    compact.snapshot.diskPartitions?.map((partition) => partition.mount),
    ['/']
  )
})
