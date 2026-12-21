export function getCertificateTrustHost(rawUrlOrHost: string): string | null {
  const value = rawUrlOrHost.trim().toLowerCase()
  if (!value) return null
  if (value.includes('://')) {
    try {
      return new URL(value).hostname.toLowerCase() || null
    } catch {
      return null
    }
  }
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end > 0 ? value.slice(0, end + 1) : value
  }
  const colon = value.lastIndexOf(':')
  if (colon > 0 && value.indexOf(':') === colon && /^\d+$/.test(value.slice(colon + 1))) {
    return value.slice(0, colon)
  }
  return value
}
