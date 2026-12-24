import i18next, { type i18n as I18nextInstance } from 'i18next'
import { enUS } from './locales/en-US'

export type AppLanguage = 'zh-CN' | 'en-US'

export const DEFAULT_APP_LANGUAGE: AppLanguage = 'zh-CN'

export const i18n: I18nextInstance = i18next.createInstance()

void i18n.init({
  resources: {
    'zh-CN': { translation: {} },
    'en-US': { translation: enUS }
  },
  lng: DEFAULT_APP_LANGUAGE,
  fallbackLng: DEFAULT_APP_LANGUAGE,
  supportedLngs: ['zh-CN', 'en-US'],
  initAsync: false,
  interpolation: {
    escapeValue: false,
    prefix: '{',
    suffix: '}'
  },
  keySeparator: false,
  nsSeparator: false,
  returnNull: false
})

export function normalizeLanguage(value: unknown): AppLanguage {
  return value === 'en-US' ? 'en-US' : DEFAULT_APP_LANGUAGE
}

export function getLanguage(): AppLanguage {
  return normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)
}

export function setLanguage(value: unknown): void {
  const next = normalizeLanguage(value)
  if (next === getLanguage()) return
  void i18n.changeLanguage(next)
}

export function t(
  source: string,
  values?: Record<string, unknown> | ReadonlyArray<unknown>
): string {
  if (values === undefined) return String(i18n.t(source))
  return String(i18n.t(source, values as never))
}

export { t as translate }
