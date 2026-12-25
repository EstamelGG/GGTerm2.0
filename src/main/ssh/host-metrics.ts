import { getLanguage, translate } from '@shared/i18n'
import type {
  HostGpuDevice,
  HostGpuProcess,
  HostDiskPartition,
  HostMetricSeries,
  HostMetricSnapshot,
  HostNetworkInterface,
  HostRecord
} from '@shared/types'
import {
  HOST_METRICS_STATIC_REFRESH_MS,
  HOST_METRICS_TREND_CAPACITY
} from '@shared/metrics'
import type { SshManager, SshSftpOptions } from './ssh-manager'

const COUNTER_FRESH_WINDOW_MS = 30_000
const COLD_START_DELAY_SEC = 0.3
const GPU_PROCESS_LIMIT = 5

interface CpuCounter {
  total: number
  idle: number
}

export interface PreviousHostCounters {
  sampledAtMs: number
  staticSampledAtMs?: number
  compact?: boolean
  cpuTotal?: number
  cpuIdle?: number
  cpuCoreCounters?: CpuCounter[]
  netRxBytes?: number
  netTxBytes?: number
  diskReadSectors?: number
  diskWriteSectors?: number
  cpuSeries: HostMetricSeries
  memorySeries: HostMetricSeries
  networkRxSeries: HostMetricSeries
  networkTxSeries: HostMetricSeries
  diskReadSeries: HostMetricSeries
  diskWriteSeries: HostMetricSeries
  lastSnapshot?: HostMetricSnapshot
}

interface InflightHostSample {
  compact: boolean
  promise: Promise<{ ok: true; snapshot: HostMetricSnapshot } | { ok: false; error: string }>
}

export function buildHostMetricsProbeCommand(
  coldStart: boolean,
  includeStaticInfo = true,
  compact = false
): string {
  const coldSnippet = coldStart
    ? compact
      ? `echo "===STAT1==="; grep "^cpu" /proc/stat 2>/dev/null; sleep ${COLD_START_DELAY_SEC}`
      : [
          'echo "===STAT1==="; grep "^cpu" /proc/stat 2>/dev/null',
          'echo "===NET1==="; cat /proc/net/dev 2>/dev/null',
          'echo "===DISK1==="; cat /proc/diskstats 2>/dev/null',
          `sleep ${COLD_START_DELAY_SEC}`
        ].join('; ')
    : ''

  const body = [
    'LC_ALL=C',
    includeStaticInfo && !compact
      ? 'echo "===SYS==="; uname -s 2>/dev/null; uname -r 2>/dev/null; uname -m 2>/dev/null; date "+%Z %z" 2>/dev/null; grep "^PRETTY_NAME=" /etc/os-release 2>/dev/null | head -n 1'
      : '',
    includeStaticInfo && !compact
      ? 'echo "===IP==="; if command -v ip >/dev/null 2>&1; then ip -o addr show scope global 2>/dev/null | awk "{print \\$2, \\$3, \\$4}"; else hostname -I 2>/dev/null; fi'
      : '',
    coldSnippet,
    'echo "===STAT==="; grep "^cpu" /proc/stat 2>/dev/null',
    'echo "===MEM==="; if [ -r /proc/meminfo ]; then grep -E "^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SReclaimable):" /proc/meminfo; else sysctl -n hw.memsize 2>/dev/null; vm_stat 2>/dev/null; fi',
    includeStaticInfo ? 'echo "===DF==="; df -Pk 2>/dev/null' : '',
    compact ? '' : 'echo "===NET==="; cat /proc/net/dev 2>/dev/null',
    compact ? '' : 'echo "===DISK==="; cat /proc/diskstats 2>/dev/null',
    compact
      ? ''
      : 'echo "===LOAD==="; if [ -r /proc/loadavg ]; then cat /proc/loadavg; else sysctl -n vm.loadavg 2>/dev/null || uptime 2>/dev/null; fi',
    compact
      ? ''
      : 'echo "===UPTIME==="; if [ -r /proc/uptime ]; then cat /proc/uptime; else sysctl -n kern.boottime 2>/dev/null; fi',
    compact
      ? ''
      : 'echo "===GPU==="; if command -v nvidia-smi >/dev/null 2>&1; then tmo=""; command -v timeout >/dev/null 2>&1 && tmo="timeout 4"; $tmo nvidia-smi --query-gpu=index,uuid,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,driver_version,name --format=csv,noheader,nounits 2>/dev/null | sed "s/^/G /"; $tmo nvidia-smi --query-compute-apps=gpu_uuid,pid,used_memory,process_name --format=csv,noheader,nounits 2>/dev/null | sed "s/^/A /"; fi'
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

function parseCpuStatRow(line: string): CpuCounter | null {
  const nums = line
    .trim()
    .split(/\s+/)
    .slice(1)
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n))
  if (nums.length < 4) return null
  const total = nums.reduce((acc, n) => acc + n, 0)
  const idle = (nums[3] ?? 0) + (nums[4] ?? 0)
  return { total, idle }
}

function parseCpuStats(
  text: string | undefined
): { aggregate: CpuCounter | null; cores: CpuCounter[] } {
  if (!text) return { aggregate: null, cores: [] }
  let aggregate: CpuCounter | null = null
  const cores: CpuCounter[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line.startsWith('cpu ')) {
      aggregate = parseCpuStatRow(line)
    } else if (/^cpu\d+\s+/.test(line)) {
      const parsed = parseCpuStatRow(line)
      if (parsed) cores.push(parsed)
    }
  }
  return { aggregate, cores }
}

function computeCpuPercent(now: CpuCounter | null, prev: CpuCounter | null): number | null {
  if (!now || !prev) return null
  const deltaTotal = now.total - prev.total
  const deltaIdle = now.idle - prev.idle
  if (deltaTotal <= 0) return null
  return Math.max(0, Math.min(100, Math.round(((deltaTotal - deltaIdle) / deltaTotal) * 100)))
}

interface MemoryBreakdown {
  percent: number
  totalMB?: number
  usedMB?: number
  cachedMB?: number
  freeMB?: number
  usedPercent?: number
  cachedPercent?: number
}

function parseMemory(text: string | undefined): MemoryBreakdown {
  if (!text) return { percent: 0 }
  const values: Record<string, number> = {}
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)/)
    if (match) values[match[1]!] = Number(match[2])
  }
  if (values.MemTotal && values.MemTotal > 0) {
    const totalKB = values.MemTotal
    const freeKB = values.MemFree ?? 0
    const cachedKB = (values.Buffers ?? 0) + (values.Cached ?? 0) + (values.SReclaimable ?? 0)
    const availableKB = values.MemAvailable ?? freeKB + cachedKB
    const usedKB = Math.max(0, totalKB - availableKB)
    const effectiveCachedKB = Math.max(0, Math.min(totalKB - usedKB, cachedKB))
    const effectiveFreeKB = Math.max(0, totalKB - usedKB - effectiveCachedKB)
    const usedPercent = Math.max(0, Math.min(100, Math.round((usedKB / totalKB) * 100)))
    const cachedPercent = Math.max(
      0,
      Math.min(100 - usedPercent, Math.round((effectiveCachedKB / totalKB) * 100))
    )
    return {
      percent: usedPercent,
      totalMB: Math.round(totalKB / 1024),
      usedMB: Math.round(usedKB / 1024),
      cachedMB: Math.round(effectiveCachedKB / 1024),
      freeMB: Math.round(effectiveFreeKB / 1024),
      usedPercent,
      cachedPercent
    }
  }

  // macOS fallback
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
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
    const inactive = readPages('Pages inactive')
    const usedBytes = (active + wired + compressed) * pageSize
    const cachedBytes = Math.min(Math.max(0, totalBytes - usedBytes), inactive * pageSize)
    const freeBytes = Math.max(0, totalBytes - usedBytes - cachedBytes)
    const usedPercent = Math.max(0, Math.min(100, Math.round((usedBytes / totalBytes) * 100)))
    const cachedPercent = Math.max(
      0,
      Math.min(100 - usedPercent, Math.round((cachedBytes / totalBytes) * 100))
    )
    return {
      percent: usedPercent,
      totalMB: Math.round(totalBytes / 1_048_576),
      usedMB: Math.round(usedBytes / 1_048_576),
      cachedMB: Math.round(cachedBytes / 1_048_576),
      freeMB: Math.round(freeBytes / 1_048_576),
      usedPercent,
      cachedPercent
    }
  }
  return { percent: 0 }
}

const IGNORED_FS_PREFIXES = [
  'tmpfs',
  'devtmpfs',
  'udev',
  'overlay',
  'squashfs',
  'efivarfs',
  'none',
  'shm',
  'cgmfs',
  'devfs',
  'map '
]
const IGNORED_MOUNT_PREFIXES = ['/dev', '/run', '/sys', '/proc', '/snap', '/var/lib/docker', '/System/Volumes']

function parseDiskPartitions(
  text: string | undefined,
  rootOnly = false
): { rootPercent: number; partitions: HostDiskPartition[] } {
  if (!text) return { rootPercent: 0, partitions: [] }
  const partitions: HostDiskPartition[] = []
  const seenMounts = new Set<string>()
  const seenDevices = new Set<string>()

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('Filesystem')) continue
    const cols = line.split(/\s+/)
    if (cols.length < 6) continue
    const device = cols[0]!
    const totalKB = Number(cols[1])
    const usedKB = Number(cols[2])
    const pctMatch = cols[4]!.match(/^(\d+)%$/)
    const mount = cols.slice(5).join(' ')
    if (!pctMatch || !Number.isFinite(totalKB) || totalKB <= 0 || !Number.isFinite(usedKB)) continue
    if (IGNORED_FS_PREFIXES.some((prefix) => device.startsWith(prefix))) continue
    if (mount !== '/' && IGNORED_MOUNT_PREFIXES.some((prefix) => mount.startsWith(prefix))) continue
    if (seenMounts.has(mount)) continue
    if (device.startsWith('/dev/') && seenDevices.has(device) && mount !== '/') continue
    seenMounts.add(mount)
    if (device.startsWith('/dev/')) seenDevices.add(device)

    const percent = Math.max(0, Math.min(100, Number(pctMatch[1])))
    partitions.push({
      mount,
      device,
      usedGB: Math.round((usedKB / 1_048_576) * 10) / 10,
      totalGB: Math.round((totalKB / 1_048_576) * 10) / 10,
      percent
    })
  }

  partitions.sort((a, b) => {
    if (a.mount === '/') return -1
    if (b.mount === '/') return 1
    return b.totalGB - a.totalGB
  })

  const root = partitions.find((p) => p.mount === '/') ?? partitions[0]
  return {
    rootPercent: root?.percent ?? 0,
    partitions: rootOnly ? (root ? [root] : []) : partitions.slice(0, 6)
  }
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
  if (days > 0) return translate("{0}天 {1}小时", { 0: days, 1: hours })
  if (hours > 0) return translate("{0}小时 {1}分", { 0: hours, 1: minutes })
  return translate("{0}分钟", { 0: Math.max(1, minutes) })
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

function parseSysInfo(text: string | undefined): {
  osName?: string
  kernel?: string
  arch?: string
  timezone?: string
} {
  if (!text) return {}
  const lines = text.split('\n').map((l) => l.trim())
  const unameOs = lines[0] || undefined
  const kernel = lines[1] || undefined
  const arch = lines[2] || undefined
  const timezone = lines[3] || undefined
  const prettyLine = lines.find((l) => l.startsWith('PRETTY_NAME='))
  const osName = prettyLine
    ? prettyLine.slice('PRETTY_NAME='.length).replace(/^["']|["']$/g, '').trim()
    : unameOs
  return {
    ...(osName ? { osName } : {}),
    ...(kernel ? { kernel } : {}),
    ...(arch ? { arch } : {}),
    ...(timezone ? { timezone } : {})
  }
}

function parseNetworkInterfaces(text: string | undefined): {
  interfaces?: HostNetworkInterface[]
  ipAddresses?: string[]
} {
  if (!text) return {}
  const byIface = new Map<string, string[]>()
  const fallbackIps: string[] = []

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const cols = line.split(/\s+/)
    // Structured format from `ip -o addr show scope global`: "<iface> inet|inet6 <addr/prefix>"
    if (cols.length >= 3 && (cols[1] === 'inet' || cols[1] === 'inet6')) {
      const iface = cols[0]!.replace(/@.*$/, '')
      const addr = cols[2]!.split('/')[0] ?? ''
      if (
        !iface ||
        iface === 'lo' ||
        iface.startsWith('veth') ||
        !addr ||
        addr === '127.0.0.1' ||
        addr === '::1' ||
        addr.startsWith('fe80:')
      ) {
        continue
      }
      const list = byIface.get(iface) ?? []
      if (!list.includes(addr)) list.push(addr)
      byIface.set(iface, list)
      continue
    }
    // Plain fallback from `hostname -I`
    for (const token of cols) {
      const addr = token.split('/')[0] ?? ''
      if (addr && addr !== '127.0.0.1' && addr !== '::1' && !addr.startsWith('fe80:')) {
        if (!fallbackIps.includes(addr)) fallbackIps.push(addr)
      }
    }
  }

  if (byIface.size > 0) {
    const interfaces: HostNetworkInterface[] = Array.from(byIface.entries())
      .map(([name, addresses]) => ({ name, addresses }))
      .slice(0, 6)
    const ipAddresses = Array.from(new Set(interfaces.flatMap((i) => i.addresses))).slice(0, 6)
    return { interfaces, ipAddresses }
  }

  if (fallbackIps.length > 0) {
    return {
      interfaces: [{ name: 'default', addresses: fallbackIps.slice(0, 4) }],
      ipAddresses: fallbackIps.slice(0, 4)
    }
  }

  return {}
}

function parseGpuStats(text: string | undefined): {
  gpuName?: string
  gpuPercent: number
  gpuMemoryPercent?: number
  gpuMemoryUsedMB?: number
  gpuMemoryTotalMB?: number
  gpuTempC?: number
  gpuPowerW?: number
  gpuDevices?: HostGpuDevice[]
  gpuProcesses?: HostGpuProcess[]
} | undefined {
  if (!text) return undefined
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const gpuLines = lines.filter((line) => line.startsWith('G '))
  const appLines = lines.filter((line) => line.startsWith('A '))
  const legacyLines = gpuLines.length === 0 ? lines.filter((line) => !line.startsWith('A ')) : []
  const clampPercent = (value: number): number => Math.max(0, Math.min(100, value))
  const parseNumber = (value: string | undefined): number | null => {
    const raw = value?.trim() ?? ''
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }

  type ParsedGpuRow = {
    index: number
    uuid: string
    name: string
    driver: string
    utilizationPercent: number | null
    memoryUsedMB: number | null
    memoryTotalMB: number | null
    temperatureC: number | null
    powerW: number | null
    powerLimitW: number | null
    fanPercent: number | null
  }

  const parseGpuRow = (line: string): ParsedGpuRow | null => {
    const fields = line.slice(2).split(',')
    if (fields.length < 11) return null
    const index = parseNumber(fields[0])
    if (index === null || index < 0) return null
    const util = parseNumber(fields[2])
    const memUsedRaw = parseNumber(fields[3])
    const memTotalRaw = parseNumber(fields[4])
    const fan = parseNumber(fields[8])
    return {
      index: Math.round(index),
      uuid: fields[1]?.trim() ?? '',
      name: fields.slice(10).join(',').trim(),
      driver: fields[9]?.trim() ?? '',
      utilizationPercent: util === null ? null : clampPercent(util),
      memoryUsedMB: memUsedRaw === null ? null : Math.max(0, memUsedRaw),
      memoryTotalMB: memTotalRaw === null ? null : Math.max(0, memTotalRaw),
      temperatureC: parseNumber(fields[5]),
      powerW: parseNumber(fields[6]),
      powerLimitW: parseNumber(fields[7]),
      fanPercent: fan === null ? null : clampPercent(fan)
    }
  }

  const parseGpuAppRow = (line: string): { uuid: string; process: HostGpuProcess } | null => {
    const fields = line.slice(2).split(',')
    if (fields.length < 4) return null
    const uuid = fields[0]?.trim() ?? ''
    const pid = parseNumber(fields[1])
    if (!uuid || pid === null || pid <= 0) return null
    return {
      uuid,
      process: {
        pid: Math.round(pid),
        name: fields.slice(3).join(',').trim(),
        memoryMB: Math.max(0, parseNumber(fields[2]) ?? 0)
      }
    }
  }

  const parseLegacyGpuRow = (line: string, index: number): ParsedGpuRow | null => {
    const parts = line.split(',').map((part) => part.trim())
    if (parts.length < 4) return null
    const hasName = Number.isNaN(Number(parts[0]))
    const offset = hasName ? 1 : 0
    const util = parseNumber(parts[offset])
    const memUsed = parseNumber(parts[offset + 1])
    const memTotal = parseNumber(parts[offset + 2])
    const temperature = parseNumber(parts[offset + 3])
    if (util === null || memUsed === null || memTotal === null || temperature === null) return null
    return {
      index,
      uuid: `gpu-${index}`,
      name: hasName ? (parts[0] ?? '') : '',
      driver: '',
      utilizationPercent: clampPercent(util),
      memoryUsedMB: Math.max(0, memUsed),
      memoryTotalMB: Math.max(0, memTotal),
      temperatureC: temperature,
      powerW: parseNumber(parts[offset + 4]),
      powerLimitW: null,
      fanPercent: null
    }
  }

  const parsedRows = gpuLines.length > 0
    ? gpuLines.map(parseGpuRow).filter((row): row is ParsedGpuRow => row !== null)
    : legacyLines
        .map(parseLegacyGpuRow)
        .filter((row): row is ParsedGpuRow => row !== null)

  if (parsedRows.length === 0) return undefined

  const processesByUuid = new Map<string, HostGpuProcess[]>()
  for (const line of appLines) {
    const parsed = parseGpuAppRow(line)
    if (!parsed) continue
    const list = processesByUuid.get(parsed.uuid) ?? []
    list.push(parsed.process)
    processesByUuid.set(parsed.uuid, list)
  }

  const devices: HostGpuDevice[] = parsedRows
    .map((row) => {
      const allProcesses = (processesByUuid.get(row.uuid) ?? [])
        .slice()
        .sort((left, right) => right.memoryMB - left.memoryMB)
      const processes = allProcesses.slice(0, GPU_PROCESS_LIMIT)
      const memoryUsedMB = row.memoryUsedMB !== null ? Math.round(row.memoryUsedMB) : null
      const memoryTotalMB = row.memoryTotalMB !== null ? Math.round(row.memoryTotalMB) : null
      return {
        index: row.index,
        ...(row.uuid ? { uuid: row.uuid } : {}),
        name: row.name || 'GPU',
        ...(row.driver ? { driver: row.driver } : {}),
        utilizationPercent: row.utilizationPercent,
        memoryUsedMB,
        memoryTotalMB,
        ...(memoryUsedMB !== null && memoryTotalMB !== null && memoryTotalMB > 0
          ? {
              memoryPercent: clampPercent(
                Math.round((memoryUsedMB / memoryTotalMB) * 100)
              )
            }
          : {}),
        ...(row.temperatureC !== null
          ? { temperatureC: Math.round(row.temperatureC) }
          : {}),
        ...(row.powerW !== null ? { powerW: Math.round(row.powerW) } : {}),
        ...(row.powerLimitW !== null
          ? { powerLimitW: Math.round(row.powerLimitW) }
          : {}),
        ...(row.fanPercent !== null
          ? { fanPercent: Math.round(row.fanPercent) }
          : {}),
        processes
      }
    })
    .sort((left, right) => left.index - right.index)

  const utilizationValues = devices
    .map((device) => device.utilizationPercent)
    .filter((value): value is number => value !== null)
  const avgUtil =
    utilizationValues.length > 0
      ? Math.round(
          utilizationValues.reduce((sum, value) => sum + value, 0) /
            utilizationValues.length
        )
      : 0
  const memoryDevices = devices.filter(
    (device): device is HostGpuDevice & { memoryUsedMB: number; memoryTotalMB: number } =>
      device.memoryUsedMB !== null && device.memoryTotalMB !== null
  )
  const totalUsed = Math.round(
    memoryDevices.reduce((sum, device) => sum + device.memoryUsedMB, 0)
  )
  const totalMem = Math.round(
    memoryDevices.reduce((sum, device) => sum + device.memoryTotalMB, 0)
  )
  const temperatures = devices
    .map((device) => device.temperatureC)
    .filter((value): value is number => value !== undefined)
  const maxTemp =
    temperatures.length > 0 ? Math.round(Math.max(...temperatures)) : undefined
  const powers = devices
    .map((device) => device.powerW)
    .filter((value): value is number => value !== undefined)
  const totalPower =
    powers.length > 0 ? Math.round(powers.reduce((sum, value) => sum + value, 0)) : undefined
  const firstName = devices[0]?.name
  const gpuName =
    firstName && devices.length > 1 ? `${firstName} ×${devices.length}` : firstName
  const gpuProcesses = devices
    .flatMap((device) =>
      device.processes.map((process) => ({
        ...process,
        gpuIndex: device.index
      }))
    )
    .sort((left, right) => right.memoryMB - left.memoryMB)
    .slice(0, GPU_PROCESS_LIMIT)

  return {
    ...(gpuName ? { gpuName } : {}),
    gpuPercent: Math.max(0, Math.min(100, avgUtil)),
    ...(totalMem > 0
      ? {
          gpuMemoryPercent: Math.max(0, Math.min(100, Math.round((totalUsed / totalMem) * 100))),
          gpuMemoryUsedMB: totalUsed,
          gpuMemoryTotalMB: totalMem
        }
      : {}),
    ...(Number.isFinite(maxTemp) ? { gpuTempC: maxTemp } : {}),
    ...(totalPower !== undefined ? { gpuPowerW: totalPower } : {}),
    gpuDevices: devices,
    ...(gpuProcesses.length > 0 ? { gpuProcesses } : {})
  }
}

function roundRate(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.round(value * 100) / 100
}

function formatSampleClock(nowMs: number): string {
  return new Date(nowMs).toLocaleTimeString(getLanguage(), {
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
  nowMs = Date.now(),
  options: { includeStaticInfo?: boolean; compact?: boolean } = {}
): { snapshot: HostMetricSnapshot; nextCounters: PreviousHostCounters } {
  const includeStaticInfo = options.includeStaticInfo !== false
  const compact = options.compact === true
  const previousSnapshot = previous?.lastSnapshot
  const sections = splitSections(rawOutput)
  const cpuNow = parseCpuStats(sections.STAT)
  const cpuColdPrev = parseCpuStats(sections.STAT1)
  const netNow = parseNetBytes(sections.NET)
  const netColdPrev = parseNetBytes(sections.NET1)
  const diskNow = parseDiskSectors(sections.DISK)
  const diskColdPrev = parseDiskSectors(sections.DISK1)

  const hasFreshPrev =
    previous !== null &&
    nowMs - previous.sampledAtMs > 100 &&
    nowMs - previous.sampledAtMs <= COUNTER_FRESH_WINDOW_MS

  const baseCpu =
    cpuColdPrev.aggregate ??
    (hasFreshPrev && previous.cpuTotal !== undefined && previous.cpuIdle !== undefined
      ? { total: previous.cpuTotal, idle: previous.cpuIdle }
      : null)

  const computedCpu = computeCpuPercent(cpuNow.aggregate, baseCpu)
  const cpuPercent = computedCpu ?? previous?.lastSnapshot?.cpuPercent ?? 0

  const baseCores =
    cpuColdPrev.cores.length > 0
      ? cpuColdPrev.cores
      : hasFreshPrev && previous.cpuCoreCounters?.length
        ? previous.cpuCoreCounters
        : []

  const cpuCores = compact
    ? undefined
    : cpuNow.cores.length > 0 && baseCores.length === cpuNow.cores.length
      ? cpuNow.cores.map((core, idx) => computeCpuPercent(core, baseCores[idx] ?? null) ?? 0)
      : previous?.lastSnapshot?.cpuCores

  const cpuCoreCount = cpuNow.cores.length > 0 ? cpuNow.cores.length : previous?.lastSnapshot?.cpuCoreCount

  const elapsedSec = cpuColdPrev.aggregate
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
  const hasNetworkRate = Boolean(netNow && baseNet && elapsedSec > 0)
  if (!compact && hasNetworkRate && netNow && baseNet) {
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
  if (!compact && diskNow && baseDisk && elapsedSec > 0) {
    diskReadMBps = roundRate(
      (Math.max(0, diskNow.read - baseDisk.read) * 512) / elapsedSec / 1_048_576
    )
    diskWriteMBps = roundRate(
      (Math.max(0, diskNow.write - baseDisk.write) * 512) / elapsedSec / 1_048_576
    )
  }

  const memory = parseMemory(sections.MEM)
  const disk = includeStaticInfo
    ? parseDiskPartitions(sections.DF, compact)
    : {
        rootPercent: previousSnapshot?.diskPercent ?? 0,
        partitions: compact
          ? (previousSnapshot?.diskPartitions ?? []).slice(0, 1)
          : previousSnapshot?.diskPartitions ?? []
      }
  const loadAverage = compact ? undefined : parseLoadAverage(sections.LOAD)
  const uptime = compact ? undefined : parseUptime(sections.UPTIME, nowMs)
  const gpu = compact ? undefined : parseGpuStats(sections.GPU)
  const sysInfo = compact
    ? {}
    : includeStaticInfo
      ? parseSysInfo(sections.SYS)
      : {
          ...(previousSnapshot?.osName ? { osName: previousSnapshot.osName } : {}),
          ...(previousSnapshot?.kernel ? { kernel: previousSnapshot.kernel } : {}),
          ...(previousSnapshot?.arch ? { arch: previousSnapshot.arch } : {}),
          ...(previousSnapshot?.timezone ? { timezone: previousSnapshot.timezone } : {})
        }
  const { interfaces: networkInterfaces, ipAddresses } = compact
    ? { interfaces: undefined, ipAddresses: undefined }
    : includeStaticInfo
      ? parseNetworkInterfaces(sections.IP)
      : {
          interfaces: previousSnapshot?.networkInterfaces,
          ipAddresses: previousSnapshot?.ipAddresses
        }

  const memorySample = memory.totalMB !== undefined ? memory.percent : null
  const networkRxSample = hasNetworkRate ? networkRxMBps : null
  const networkTxSample = hasNetworkRate ? networkTxMBps : null
  const diskReadSample = diskReadMBps ?? null
  const diskWriteSample = diskWriteMBps ?? null
  const cpuSeries = [...(previous?.cpuSeries ?? []), computedCpu].slice(
    -HOST_METRICS_TREND_CAPACITY
  )
  const memorySeries = [...(previous?.memorySeries ?? []), memorySample].slice(
    -HOST_METRICS_TREND_CAPACITY
  )
  const networkRxSeries = compact
    ? (previous?.networkRxSeries ?? [])
    : [...(previous?.networkRxSeries ?? []), networkRxSample].slice(
        -HOST_METRICS_TREND_CAPACITY
      )
  const networkTxSeries = compact
    ? (previous?.networkTxSeries ?? [])
    : [...(previous?.networkTxSeries ?? []), networkTxSample].slice(
        -HOST_METRICS_TREND_CAPACITY
      )
  const diskReadSeries = compact
    ? (previous?.diskReadSeries ?? [])
    : [...(previous?.diskReadSeries ?? []), diskReadSample].slice(
        -HOST_METRICS_TREND_CAPACITY
      )
  const diskWriteSeries = compact
    ? (previous?.diskWriteSeries ?? [])
    : [...(previous?.diskWriteSeries ?? []), diskWriteSample].slice(
        -HOST_METRICS_TREND_CAPACITY
      )

  const snapshot: HostMetricSnapshot = {
    hostId: host.id,
    hostAlias: host.alias,
    hostname: host.hostname,
    updatedAt: formatSampleClock(nowMs),
    cpuPercent,
    ...(cpuCoreCount ? { cpuCoreCount } : {}),
    ...(!compact && cpuCores && cpuCores.length > 0 ? { cpuCores } : {}),
    memoryPercent: memory.percent,
    ...(memory.totalMB !== undefined ? { memoryTotalMB: memory.totalMB } : {}),
    ...(memory.usedMB !== undefined ? { memoryUsedMB: memory.usedMB } : {}),
    ...(memory.cachedMB !== undefined ? { memoryCachedMB: memory.cachedMB } : {}),
    ...(memory.freeMB !== undefined ? { memoryFreeMB: memory.freeMB } : {}),
    ...(memory.usedPercent !== undefined ? { memoryUsedPercent: memory.usedPercent } : {}),
    ...(memory.cachedPercent !== undefined ? { memoryCachedPercent: memory.cachedPercent } : {}),
    diskPercent: disk.rootPercent,
    ...(disk.partitions.length > 0 ? { diskPartitions: disk.partitions } : {}),
    networkMBps: compact ? 0 : roundRate(networkRxMBps + networkTxMBps),
    ...(!compact ? { networkRxMBps, networkTxMBps } : {}),
    ...(!compact && diskReadMBps !== undefined ? { diskReadMBps } : {}),
    ...(!compact && diskWriteMBps !== undefined ? { diskWriteMBps } : {}),
    ...(!compact && gpu ? gpu : {}),
    ...(!compact && loadAverage ? { loadAverage } : {}),
    ...(uptime ? { uptime } : {}),
    ...(!compact && networkInterfaces ? { networkInterfaces } : {}),
    ...(!compact && ipAddresses ? { ipAddresses } : {}),
    ...sysInfo,
    cpuSeries,
    memorySeries,
    ...(!compact
      ? {
          networkRxSeries,
          networkTxSeries,
          diskReadSeries,
          diskWriteSeries
        }
      : {})
  }

  return {
    snapshot,
    nextCounters: {
      sampledAtMs: nowMs,
      compact,
      ...(includeStaticInfo
        ? { staticSampledAtMs: nowMs }
        : previous?.staticSampledAtMs !== undefined
          ? { staticSampledAtMs: previous.staticSampledAtMs }
          : {}),
      ...(cpuNow.aggregate ? { cpuTotal: cpuNow.aggregate.total, cpuIdle: cpuNow.aggregate.idle } : {}),
      ...(!compact && cpuNow.cores.length > 0 ? { cpuCoreCounters: cpuNow.cores } : {}),
      ...(!compact && netNow ? { netRxBytes: netNow.rx, netTxBytes: netNow.tx } : {}),
      ...(!compact && diskNow
        ? { diskReadSectors: diskNow.read, diskWriteSectors: diskNow.write }
        : {}),
      cpuSeries,
      memorySeries,
      networkRxSeries,
      networkTxSeries,
      diskReadSeries,
      diskWriteSeries,
      lastSnapshot: snapshot
    }
  }
}

export class HostMetricsCollector {
  private readonly countersByHost = new Map<string, PreviousHostCounters>()
  private readonly generationByHost = new Map<string, number>()
  private readonly inflightByHost = new Map<string, InflightHostSample>()

  clearHost(hostId: string): void {
    this.generationByHost.set(hostId, (this.generationByHost.get(hostId) ?? 0) + 1)
    this.countersByHost.delete(hostId)
    this.inflightByHost.delete(hostId)
  }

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
    options: SshSftpOptions = {},
    sampleOptions: { compact?: boolean } = {}
  ): Promise<{ ok: true; snapshot: HostMetricSnapshot } | { ok: false; error: string }> {
    const compact = sampleOptions.compact === true
    for (;;) {
      const existing = this.inflightByHost.get(host.id)
      if (!existing) break
      if (existing.compact === compact) return existing.promise
      await existing.promise.catch(() => undefined)
    }

    const generation = this.generationByHost.get(host.id) ?? 0
    let task: Promise<
      { ok: true; snapshot: HostMetricSnapshot } | { ok: false; error: string }
    > | null = null
    const promise = (async (): Promise<
      { ok: true; snapshot: HostMetricSnapshot } | { ok: false; error: string }
    > => {
      try {
        const prev = this.countersByHost.get(host.id) ?? null
        const now = Date.now()
        const modeChanged = prev !== null && Boolean(prev.compact) !== compact
        const coldStart =
          !prev ||
          modeChanged ||
          now - prev.sampledAtMs > COUNTER_FRESH_WINDOW_MS
        const includeStaticInfo =
          coldStart ||
          prev?.staticSampledAtMs === undefined ||
          now - prev.staticSampledAtMs >= HOST_METRICS_STATIC_REFRESH_MS
        const command = buildHostMetricsProbeCommand(
          coldStart,
          includeStaticInfo,
          compact
        )
        const res = await sshManager.execProbe(host, command, {
          ...options,
          connectTimeoutMs: options.connectTimeoutMs ?? 20_000,
          timeoutMs: 9_000
        })
        if (!res.ok) {
          return { ok: false as const, error: res.error }
        }
        const { snapshot, nextCounters } = parseHostMetricsOutput(
          res.stdout,
          host,
          prev,
          Date.now(),
          { includeStaticInfo, compact }
        )
        if ((this.generationByHost.get(host.id) ?? 0) === generation) {
          this.countersByHost.set(host.id, nextCounters)
        }
        return { ok: true as const, snapshot }
      } finally {
        if (
          task &&
          this.inflightByHost.get(host.id)?.promise === task &&
          (this.generationByHost.get(host.id) ?? 0) === generation
        ) {
          this.inflightByHost.delete(host.id)
        }
      }
    })()

    task = promise
    this.inflightByHost.set(host.id, { compact, promise })
    return promise
  }
}
