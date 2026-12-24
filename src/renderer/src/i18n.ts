import { initReactI18next, useTranslation } from 'react-i18next'
import {
  i18n,
  normalizeLanguage,
  translate,
  type AppLanguage
} from '@shared/i18n'

i18n.use(initReactI18next)
initReactI18next.init(i18n)

export { i18n, translate }
export type { AppLanguage }
export type TranslateFn = (source: string, values?: Record<string, unknown>) => string

export function useI18n(): { language: AppLanguage; t: TranslateFn } {
  const { t } = useTranslation()
  return {
    language: normalizeLanguage(i18n.language),
    t: t as unknown as TranslateFn
  }
}

export function useLocaleSubscription(): void {
  useTranslation()
}
