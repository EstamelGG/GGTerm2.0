import type { HostMetricSnapshot, HostRecord } from '@shared/types'
import type { SshManager, SshSftpOptions } from './ssh-manager'

const MAX_SERIES_POINTS = 24
const COUNTER_FRESH_WINDOW_MS = 30_000
const COLD_START_DELAY_SEC = 0.3

export interface PreviousHostCounters {
  sampledAtMs: number
  cpuTotal?: number
  cpuIdle?: number
  netRxBytes?: number
  netTxBytes?: number
  diskReadSectors?: number
  diskWriteSectors?: number
  cpuSeries: number[]
  memorySeries: number[]
  lastSnapshot?: HostMetricSnapshot
}

export function buildHostMetricsProbeCommand(coldStart: boolean): string {
  const coldSnippet = coldStart
    ? [
        'echo "===STAT1==="; head -n 1 /proc/stat 2>/dev/null',
        'echo "===NET1==="; cat /proc/net/dev 2>/dev/null',
        'echo "===DISK1==="; cat /proc/diskstats 2>/dev/null',
        `sleep ${COLD_START_DELAY_SEC}`
      ].join('; ')
    : ''

  const body = [
    'LC_ALL=C',
    'echo "===OS==="; uname -s 2>/dev/null',
    coldSnippet,
    'echo "===STAT==="; head -n 1 /proc/stat 2>/dev/null',
    'echo "===MEM==="; if [ -r /proc/meminfo ]; then grep -E "^(MemTotal|MemAvailable|MemFree|Buffers|Cached):" /proc/meminfo; else sysctl -n hw.memsize 2>/dev/null; vm_stat 2>/dev/null; fi',
    'echo "===DF==="; df -Pk / 2>/dev/null | tail -n 1',
    'echo "===NET==="; cat /proc/net/dev 2>/dev/null',
    'echo "===DISK==="; cat /proc/diskstats 2>/dev/null',
    'echo "===LOAD==="; if [ -r /proc/loadavg ]; then cat /proc/loadavg; else sysctl -n vm.loadavg 2>/dev/null || uptime 2>/dev/null; fi',
    'echo "===UPTIME==="; if [ -r /proc/uptime ]; then cat /proc/uptime; else sysctl -n kern.boottime 2>/dev/null; fi',
    'echo "===GPU==="; if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null; fi'
  ]
    .filter(Boolean)
    .join('; ')

  return `sh -c '${body}'`
}

function splitSections(raw: string): Record<string, string> {
  const sections: Record<string, string> = {}
  let currentKey: string | null = null
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  for (const line of lines) {
    const match = line.match(/^===([A-Z0-9]+)===$/)
    if (match) {
      currentKey = match[1]!
      sections[currentKey] = ''
      continue
    }
    if (currentKey !== null) {
      sections[currentKey] = sections[currentKey] ? `${sections[currentKey]}\n${line}` : line
    }
  }
  return sections
}

function parseCpuLine(text: string | undefined): { total: number; idle: number } | null {
  if (!text) return null
  const line = text
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith('cpu '))
  if (!line) return null
  const nums = line
    .split(/\s+/)
    .slice(1)
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n))
  if (nums.length < 4) return null
  const total = nums.reduce((acc, n) => acc + n, 0)
  const idle = (nums[3] ?? 0) + (nums[4] ?? 0)
  return { total, idle }
}

function parseMemoryPercent(text: string | undefined): number {
  if (!text) return 0
  const values: Record<string, number> = {}
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)/)
    if (match) values[match[1]!] = Number(match[2])
  }
  if (values.MemTotal && values.MemTotal > 0) {
    const available =
      values.MemAvailable ??
      (values.MemFree ?? 0) + (values.Buffers ?? 0) + (values.Cached ?? 0)
    const usedRatio = 1 - Math.max(0, Math.min(values.MemTotal, available)) / values.MemTotal
    return Math.round(usedRatio * 100)
  }

  // macOS fallback: first numeric line is hw.memsize bytes, followed by vm_stat output
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const totalBytes = Number(lines[0])
  if (Number.isFinite(totalBytes) && totalBytes > 0) {
    const pageSizeMatch = text.match(/page size of (\d+) bytes/i)
    const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096
    const readPages = (label: string): number => {
      const m = text.match(new RegExp(`${label}:\\s+(\\d+)`, 'i'))
      return m ? Number(m[1]) : 0
    }
    const active = readPages('Pages active')
    const wired = readPages('Pages wired down')
    const compressed = readPages('Pages occupied by compressor')
    const usedBytes = (active + wired + compressed) * pageSize
    if (usedBytes > 0) {
      return Math.max(0, Math.min(100, Math.round((usedBytes / totalBytes) * 100)))
    }
  }
  return 0
}

function parseDiskPercent(text: string | undefined): number {
  if (!text) return 0
  const match = text.match(/(\d+)%/)
  if (!match) return 0
  return Math.max(0, Math.min(100, Number(match[1])))
}

function parseNetBytes(text: string | undefined): { rx: number; tx: number } | null {
  if (!text) return null
  let rx = 0
  let tx = 0
  let found = false
  for (const rawLine of text.split('\n')) {
    const colonIdx = rawLine.indexOf(':')
    if (colonIdx <= 0) continue
    const iface = rawLine.slice(0, colonIdx).trim()
    if (!iface || iface === 'lo' || iface.startsWith('lo:')) continue
    const cols = rawLine
      .slice(colonIdx + 1)
      .trim()
      .split(/\s+/)
    const rxVal = Number(cols[0])
    const txVal = Number(cols[8])
    if (Number.isFinite(rxVal) && Number.isFinite(txVal)) {
      rx += rxVal
      tx += txVal
      found = true
    }
  }
  return found ? { rx, tx } : null
}

const WHOLE_DISK_PATTERN = /^(?:sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/

function parseDiskSectors(text: string | undefined): { read: number; write: number } | null {
  if (!text) return null
  let read = 0
  let write = 0
  let found = false
  for (const rawLine of text.split('\n')) {
    const cols = rawLine.trim().split(/\s+/)
    if (cols.length < 10) continue
    const device = cols[2] ?? ''
    if (!WHOLE_DISK_PATTERN.test(device)) continue
    const readSectors = Number(cols[5])
    const writeSectors = Number(cols[9])
    if (Number.isFinite(readSectors) && Number.isFinite(writeSectors)) {
      read += readSectors
      write += writeSectors
      found = true
    }
  }
  return found ? { read, write } : null
}

function parseLoadAverage(text: string | undefined): [number, number, number] | undefined {
  if (!text) return undefined
  const trimmed = text.trim()
  const procMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/)
  if (procMatch) {
    return [Number(procMatch[1]), Number(procMatch[2]), Number(procMatch[3])]
  }
  const sysctlMatch = trimmed.match(
    /\{\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*\}/
  )
  if (sysctlMatch) {
    return [Number(sysctlMatch[1]), Number(sysctlMatch[2]), Number(sysctlMatch[3])]
  }
  const uptimeMatch = trimmed.match(
    /load averages?:\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/i
  )
  if (uptimeMatch) {
    return [Number(uptimeMatch[1]), Number(uptimeMatch[2]), Number(uptimeMatch[3])]
  }
  return undefined
}

export function formatHostUptime(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(secs / 86400)
  const hours = Math.floor((secs % 86400) / 3600)
  const minutes = Math.floor((secs % 3600) / 60)
  if (days > 0) return `${days}天 ${hours}小时`
  if (hours > 0) return `${hours}小时 ${minutes}分`
  return `${Math.max(1, minutes)}分钟`
}

function parseUptime(text: string | undefined, nowMs: number): string | undefined {
  if (!text) return undefined
  const trimmed = text.trim()
  const procMatch = trimmed.match(/^(\d+(?:\.\d+)?)/)
  if (procMatch) {
    return formatHostUptime(Number(procMatch[1]))
  }
  const bootMatch = trimmed.match(/sec\s*=\s*(\d+)/)
  if (bootMatch) {
    const bootSec = Number(bootMatch[1])
    if (Number.isFinite(bootSec) && bootSec > 0) {
      return formatHostUptime(Math.max(0, Math.floor(nowMs / 1000) - bootSec))
    }
  }
  return undefined
}

function parseGpuStats(
  text: string | undefined
): { gpuPercent: number; gpuMemoryPercent?: number; gpuTempC?: number } | undefined {
  if (!text) return undefined
  const rows = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(',').map((part) => Number(part.trim())))
    .filter((parts) => parts.length >= 4 && parts.every((n) => Number.isFinite(n)))
  if (rows.length === 0) return undefined

  const avgUtil = Math.round(rows.reduce((sum, r) => sum + r[0]!, 0) / rows.length)
  const totalUsed = rows.reduce((sum, r) => sum + r[1]!, 0)
  const totalMem = rows.reduce((sum, r) => sum + r[2]!, 0)
  const maxTemp = Math.round(Math.max(...rows.map((r) => r[3]!)))
  return {
    gpuPercent: Math.max(0, Math.min(100, avgUtil)),
    ...(totalMem > 0
      ? { gpuMemoryPercent: Math.max(0, Math.min(100, Math.round((totalUsed / totalMem) * 100))) }
      : {}),
    ...(Number.isFinite(maxTemp) ? { gpuTempC: maxTemp } : {})
  }
}

function roundRate(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.round(value * 100) / 100
}

function formatSampleClock(nowMs: number): string {
  return new Date(nowMs).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
}

export function parseHostMetricsOutput(
  rawOutput: string,
  host: Pick<HostRecord, 'id' | 'alias' | 'hostname'>,
  previous: PreviousHostCounters | null,
  nowMs = Date.now()
): { snapshot: HostMetricSnapshot; nextCounters: PreviousHostCounters } {
  const sections = splitSections(rawOutput)
  const cpuNow = parseCpuLine(sections.STAT)
  const cpuColdPrev = parseCpuLine(sections.STAT1)
  const netNow = parseNetBytes(sections.NET)
  const netColdPrev = parseNetBytes(sections.NET1)
  const diskNow = parseDiskSectors(sections.DISK)
  const diskColdPrev = parseDiskSectors(sections.DISK1)

  const hasFreshPrev =
    previous !== null &&
    nowMs - previous.sampledAtMs > 100 &&
    nowMs - previous.sampledAtMs <= COUNTER_FRESH_WINDOW_MS

  const baseCpu =
    cpuColdPrev ??
    (hasFreshPrev && previous.cpuTotal !== undefined && previous.cpuIdle !== undefined
      ? { total: previous.cpuTotal, idle: previous.cpuIdle }
      : null)

  let cpuPercent = 0
  if (cpuNow && baseCpu) {
    const deltaTotal = cpuNow.total - baseCpu.total
    const deltaIdle = cpuNow.idle - baseCpu.idle
    if (deltaTotal > 0) {
      cpuPercent = Math.max(0, Math.min(100, Math.round(((deltaTotal - deltaIdle) / deltaTotal) * 100)))
    }
  } else if (previous?.lastSnapshot) {
    cpuPercent = previous.lastSnapshot.cpuPercent
  }

  const elapsedSec = cpuColdPrev
    ? COLD_START_DELAY_SEC
    : hasFreshPrev
      ? (nowMs - previous.sampledAtMs) / 1000
      : 0

  let networkRxMBps = 0
  let networkTxMBps = 0
  const baseNet =
    netColdPrev ??
    (hasFreshPrev && previous.netRxBytes !== undefined && previous.netTxBytes !== undefined
      ? { rx: previous.netRxBytes, tx: previous.netTxBytes }
      : null)
  if (netNow && baseNet && elapsedSec > 0) {
    networkRxMBps = roundRate(Math.max(0, netNow.rx - baseNet.rx) / elapsedSec / 1_048_576)
    networkTxMBps = roundRate(Math.max(0, netNow.tx - baseNet.tx) / elapsedSec / 1_048_576)
  }

  let diskReadMBps: number | undefined
  let diskWriteMBps: number | undefined
  const baseDisk =
    diskColdPrev ??
    (hasFreshPrev &&
    previous.diskReadSectors !== undefined &&
    previous.diskWriteSectors !== undefined
      ? { read: previous.diskReadSectors, write: previous.diskWriteSectors }
      : null)
  if (diskNow && baseDisk && elapsedSec > 0) {
    diskReadMBps = roundRate(
      (Math.max(0, diskNow.read - baseDisk.read) * 512) / elapsedSec / 1_048_576
    )
    diskWriteMBps = roundRate(
      (Math.max(0, diskNow.write - baseDisk.write) * 512) / elapsedSec / 1_048_576
    )
  }

  const memoryPercent = parseMemoryPercent(sections.MEM)
  const diskPercent = parseDiskPercent(sections.DF)
  const loadAverage = parseLoadAverage(sections.LOAD)
  const uptime = parseUptime(sections.UPTIME, nowMs)
  const gpu = parseGpuStats(sections.GPU)

  const cpuSeries = [...(previous?.cpuSeries ?? []), cpuPercent].slice(-MAX_SERIES_POINTS)
  const memorySeries = [...(previous?.memorySeries ?? []), memoryPercent].slice(-MAX_SERIES_POINTS)

  const snapshot: HostMetricSnapshot = {
    hostId: host.id,
    hostAlias: host.alias,
    hostname: host.hostname,
    updatedAt: formatSampleClock(nowMs),
    cpuPercent,
    memoryPercent,
    diskPercent,
    networkMBps: roundRate(networkRxMBps + networkTxMBps),
    networkRxMBps,
    networkTxMBps,
    ...(diskReadMBps !== undefined ? { diskReadMBps } : {}),
    ...(diskWriteMBps !== undefined ? { diskWriteMBps } : {}),
    ...(gpu ? gpu : {}),
    ...(loadAverage ? { loadAverage } : {}),
    ...(uptime ? { uptime } : {}),
    cpuSeries,
    memorySeries
  }

  return {
    snapshot,
    nextCounters: {
      sampledAtMs: nowMs,
      ...(cpuNow ? { cpuTotal: cpuNow.total, cpuIdle: cpuNow.idle } : {}),
      ...(netNow ? { netRxBytes: netNow.rx, netTxBytes: netNow.tx } : {}),
      ...(diskNow ? { diskReadSectors: diskNow.read, diskWriteSectors: diskNow.write } : {}),
      cpuSeries,
      memorySeries,
      lastSnapshot: snapshot
    }
  }
}

export class HostMetricsCollector {
  private readonly countersByHost = new Map<string, PreviousHostCounters>()
  private readonly inflightByHost = new Map<
    string,
    Promise<{ ok: true; snapshot: HostMetricSnapshot } | { ok: false; error: string }>
  >()

  getCachedSnapshots(): Record<string, HostMetricSnapshot> {
    const out: Record<string, HostMetricSnapshot> = {}
    for (const [hostId, state] of this.countersByHost.entries()) {
      if (state.lastSnapshot) out[hostId] = state.lastSnapshot
    }
    return out
  }

  async sampleHost(
    sshManager: SshManager,
    host: HostRecord,
    options: SshSftpOptions = {}
  ): Promise<{ ok: true; snapshot: HostMetricSnapshot } | { ok: false; error: string }> {
    const existing = this.inflightByHost.get(host.id)
    if (existing) return existing

    const task = (async () => {
      const prev = this.countersByHost.get(host.id) ?? null
      const now = Date.now()
      const coldStart = !prev || now - prev.sampledAtMs > COUNTER_FRESH_WINDOW_MS
      const command = buildHostMetricsProbeCommand(coldStart)
      const res = await sshManager.execProbe(host, command, { ...options, timeoutMs: 9_000 })
      if (!res.ok) {
        return { ok: false as const, error: res.error }
      }
      const { snapshot, nextCounters } = parseHostMetricsOutput(res.stdout, host, prev, Date.now())
      this.countersByHost.set(host.id, nextCounters)
      return { ok: true as const, snapshot }
    })().finally(() => {
      this.inflightByHost.delete(host.id)
    })

    this.inflightByHost.set(host.id, task)
    return task
  }
}
