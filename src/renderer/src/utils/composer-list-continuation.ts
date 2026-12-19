export interface ComposerListContinuation {
  value: string
  caret: number
}

const ORDERED_LIST_LINE = /^([ \t]*)(\d+)\.([ \t]+)(.*)$/

export function continueOrderedList(
  value: string,
  selectionStart: number,
  selectionEnd: number = selectionStart
): ComposerListContinuation | null {
  if (selectionStart !== selectionEnd) return null

  const caret = Math.max(0, Math.min(selectionStart, value.length))
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1
  const lineEndIndex = value.indexOf('\n', caret)
  const lineEnd = lineEndIndex === -1 ? value.length : lineEndIndex
  const line = value.slice(lineStart, lineEnd)
  const match = ORDERED_LIST_LINE.exec(line)
  if (!match) return null

  const leading = match[1] ?? ''
  const number = match[2] ?? ''
  const gap = match[3] ?? ''
  const content = match[4] ?? ''
  const contentStart = lineStart + leading.length + number.length + 1 + gap.length
  if (caret < contentStart) return null

  if (content.length === 0) {
    return {
      value: value.slice(0, lineStart) + value.slice(lineEnd),
      caret: lineStart
    }
  }

  const insertion = `\n${leading}${BigInt(number) + 1n}.${gap}`
  return {
    value: value.slice(0, caret) + insertion + value.slice(caret),
    caret: caret + insertion.length
  }
}
