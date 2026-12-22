export function normalizeEntityNameKey(name: string): string {
  return name.trim().toLowerCase()
}

export function makeUniqueEntityName(
  baseName: string,
  isUsed: (normalizedName: string) => boolean
): string {
  const trimmed = baseName.trim()
  if (!isUsed(normalizeEntityNameKey(trimmed))) return trimmed
  let suffix = 1
  while (true) {
    const candidate = `${trimmed}(${suffix})`
    if (!isUsed(normalizeEntityNameKey(candidate))) return candidate
    suffix += 1
  }
}
