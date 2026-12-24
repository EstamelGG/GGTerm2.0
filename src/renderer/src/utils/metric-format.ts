export function formatThroughput(mbps?: number): string {
  if (mbps === undefined || !Number.isFinite(mbps)) return '--'
  if (mbps <= 0) return '0 B/s'
  if (mbps < 1) {
    const kbps = mbps * 1024
    return `${kbps >= 100 ? Math.round(kbps) : kbps.toFixed(kbps >= 10 ? 0 : 1)} KB/s`
  }
  return `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(2).replace(/\.?0+$/, '')} MB/s`
}

export function formatMemorySize(mb?: number): string {
  if (mb === undefined || !Number.isFinite(mb)) return '--'
  if (mb >= 1024) {
    const gb = mb / 1024
    return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1).replace(/\.0$/, '')}G`
  }
  return `${Math.round(mb)}M`
}

export function formatStorageSize(gb: number): string {
  if (!Number.isFinite(gb)) return '--'
  if (gb >= 1024) return `${(gb / 1024).toFixed(1).replace(/\.0$/, '')}T`
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1).replace(/\.0$/, '')}G`
}
