// Presentation only. Host authorization always uses parseComposerInput on the
// original draft, including its ID, optional address and account fields.
const boundHost = /@\{([^{}|\r\n]+)\|([^{}|\r\n]+)(?:(?:\|[^{}|\r\n]+){3,4})?\}/g

function mentionText(token: string, value: string) {
  try {
    return '@' + decodeURIComponent(value)
  } catch {
    return token
  }
}

export function formatHostMentions(source: string, field: 'alias' | 'id' = 'alias'): string {
  return source.replace(boundHost, (token, alias: string, id: string) =>
    mentionText(token, field === 'alias' ? alias : id)
  )
}

export function hostMentionView(source: string) {
  const spans: { start: number; end: number; from: number; to: number }[] = []
  let hidden = 0
  const text = source.replace(boundHost, (token, alias: string, _id, start: number) => {
    const name = mentionText(token, alias)
    if (name === token) return token
    const from = start - hidden
    spans.push({ start, end: start + token.length, from, to: from + name.length })
    hidden += token.length - name.length
    return name
  })

  function toDisplay(offset: number) {
    let delta = 0
    for (const span of spans) {
      if (offset <= span.start) break
      if (offset < span.end) return span.to
      delta = span.end - span.to
    }
    return offset - delta
  }

  function toSource(offset: number, edge: 'start' | 'end' = 'end') {
    let delta = 0
    for (const span of spans) {
      if (offset <= span.from) break
      if (offset < span.to) return edge === 'start' ? span.start : span.end
      delta = span.end - span.to
    }
    return offset + delta
  }

  // Use the caret to distinguish edits to adjacent identical aliases. Only
  // replace the edited range, never re-resolve untouched names against inventory.
  function edit(next: string, caret: number) {
    if (!spans.length) return { source: next, caret }
    if (next === text) return { source, caret: toSource(caret) }
    let start = 0
    let end = text.length
    let nextEnd = next.length
    while (end && nextEnd > caret && text[end - 1] === next[nextEnd - 1]) {
      end--
      nextEnd--
    }
    while (start < end && start < nextEnd && text[start] === next[start]) start++
    while (end > start && nextEnd > start && text[end - 1] === next[nextEnd - 1]) {
      end--
      nextEnd--
    }
    // Treat a bound name as one unit. Deleting its last digit must not
    // silently turn it into a different, similarly named host.
    const left = toSource(start, 'start')
    const right = toSource(end)
    const inserted = next.slice(start, nextEnd)
    const updated = source.slice(0, left) + inserted + source.slice(right)
    const position = caret > nextEnd
      ? left + inserted.length + toSource(end + caret - nextEnd) - right
      : left + caret - start
    return { source: updated, caret: position }
  }

  return { text, toDisplay, toSource, edit }
}
