export function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim()
  const shortMatch = /^#?([0-9a-f]{3})$/i.exec(trimmed)
  if (shortMatch) {
    const [red, green, blue] = shortMatch[1]!.split('')
    return `#${red}${red}${green}${green}${blue}${blue}`.toLowerCase()
  }
  const fullMatch = /^#?([0-9a-f]{6})$/i.exec(trimmed)
  if (fullMatch) {
    return `#${fullMatch[1]!.toLowerCase()}`
  }
  return null
}

function toLinearChannel(channel: number): number {
  const normalized = channel / 255
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4
}

export function getReadableInk(background: string): '#111827' | '#ffffff' {
  const normalized = normalizeHexColor(background)
  if (!normalized) return '#111827'
  const red = toLinearChannel(parseInt(normalized.slice(1, 3), 16))
  const green = toLinearChannel(parseInt(normalized.slice(3, 5), 16))
  const blue = toLinearChannel(parseInt(normalized.slice(5, 7), 16))
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  return luminance > 0.45 ? '#111827' : '#ffffff'
}
