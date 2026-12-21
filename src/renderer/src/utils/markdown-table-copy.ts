const INLINE_LINK_RE =
  /\[([^\]\n]+)\]\((?:https?:\/\/|ggterm:\/\/)(?:[^\s()]|\([^\s()]*\))+\)/g

function stripInlineMarkdown(value: string): string {
  return value
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(INLINE_LINK_RE, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
}

function normalizeTableCell(value: string): string {
  return stripInlineMarkdown(value).replace(/[\t\r\n]+/g, ' ').trim()
}

export function formatTableForClipboard(
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>
): string {
  return [headers, ...rows]
    .map((row) => headers.map((_, index) => normalizeTableCell(row[index] ?? '')).join('\t'))
    .join('\n')
}
