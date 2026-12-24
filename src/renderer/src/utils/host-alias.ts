import { translate } from '@shared/i18n'

const LOCAL_HOST_ALIAS_KEYS = new Set(['本机', '工作区', '内嵌浏览器'])

export function formatHostAlias(
  alias: string | null | undefined,
  fallback = ''
): string {
  if (!alias) return fallback
  return LOCAL_HOST_ALIAS_KEYS.has(alias) ? translate(alias) : alias
}
