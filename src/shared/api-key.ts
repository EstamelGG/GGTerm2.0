import { translate } from './i18n'
export function getApiKeyValidationError(value: string): string | null {
  const normalized = value.trim()
  if (!normalized) return null

  let index = 0
  for (const character of normalized) {
    const codePoint = character.codePointAt(0)!
    if (codePoint === 0xfffd) {
      return translate("API Key 含有乱码字符（U+FFFD），可能是复制或存储时损坏。请重新复制原始 API Key 并保存。")
    }
    if (codePoint < 0x21 || codePoint > 0x7e) {
      return translate("API Key 第 {0} 个字符无效。请粘贴 API 服务提供的原始密钥，不要包含空格、中文标点或不可见字符。", { 0: index + 1 })
    }
    index += 1
  }
  return null
}
