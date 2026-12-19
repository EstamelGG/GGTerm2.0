export const BROWSER_SESSION_PARTITION = 'persist:ggterm-browser'

export function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(trimmed)
  ) {
    return `http://${trimmed}`
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+((:\d+)?)(\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`
  }
  return null
}

export function formatBrowserTabTitle(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.host || '网页'
  } catch {
    return '网页'
  }
}

export function isCertificateErrorMessage(message: string): boolean {
  return message.includes('ERR_CERT_') || /\(-2(?:0\d|1[0-7])\)/.test(message)
}
