import { i18n, translate } from './i18n'

export const BROWSER_SESSION_PARTITION = 'persist:ggterm-browser'
const PLACEHOLDER_TITLE_KEYS = ['网页', '新标签页'] as const
const SUPPORTED_LANGUAGES = ['zh-CN', 'en-US'] as const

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
    return parsed.host || translate("网页")
  } catch {
    return translate("网页")
  }
}

export function isPlaceholderBrowserTitle(title: string | null | undefined): boolean {
  const value = title?.trim()
  if (!value) return true
  return PLACEHOLDER_TITLE_KEYS.some((key) =>
    SUPPORTED_LANGUAGES.some(
      (language) => value === key || value === i18n.t(key, { lng: language })
    )
  )
}

export function isCertificateErrorMessage(message: string): boolean {
  return message.includes('ERR_CERT_') || /\(-2(?:0\d|1[0-7])\)/.test(message)
}
