export interface CdpAccessibilityNode {
  nodeId: string
  ignored?: boolean
  role?: { value?: string }
  name?: { value?: string }
  value?: { value?: unknown }
  properties?: Array<{ name: string; value?: { value?: unknown } }>
  childIds?: string[]
  backendDOMNodeId?: number
}

export interface SnapshotElementInfo {
  ref: string
  href?: string
  placeholder?: string
  value?: string
  disabled?: boolean
  checked?: boolean
  selected?: boolean
}

const INTERACTIVE_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'listbox',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'textbox',
  'treeitem'
])

const STRUCTURAL_ROLES = new Set([
  'alert',
  'alertdialog',
  'application',
  'article',
  'banner',
  'cell',
  'columnheader',
  'complementary',
  'contentinfo',
  'dialog',
  'document',
  'feed',
  'figure',
  'form',
  'grid',
  'gridcell',
  'heading',
  'image',
  'img',
  'list',
  'listitem',
  'main',
  'menu',
  'menubar',
  'navigation',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'search',
  'separator',
  'status',
  'tablist',
  'tabpanel',
  'table',
  'toolbar',
  'tree'
])

const INLINE_TEXT_ROLES = new Set([
  'paragraph',
  'listitem',
  'cell',
  'columnheader',
  'rowheader',
  'heading',
  'option',
  'menuitem',
  'tab',
  'treeitem',
  'gridcell',
  'statictext',
  'text'
])

function scalarText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function normalize(text: string, maxLength = 160): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function quote(text: string): string {
  return text.replace(/"/g, '`')
}

function propertyValue(node: CdpAccessibilityNode, name: string): unknown {
  return node.properties?.find((property) => property.name === name)?.value?.value
}

export function isInteractiveAccessibilityNode(node: CdpAccessibilityNode): boolean {
  if (node.ignored) return false
  const role = scalarText(node.role?.value).toLowerCase()
  if (INTERACTIVE_ROLES.has(role)) return true
  if (propertyValue(node, 'focusable') === true) return true
  const editable = propertyValue(node, 'editable')
  return typeof editable === 'string' && editable !== 'none' && editable !== 'false'
}

export function assignMissingAccessibilityRefs(
  nodes: readonly CdpAccessibilityNode[],
  refByBackendNodeId: Map<number, string>,
  startingIndex: number,
  maxNewRefs = 80
): number {
  let nextIndex = startingIndex
  let added = 0
  for (const node of nodes) {
    if (added >= maxNewRefs) break
    if (node.backendDOMNodeId === undefined) continue
    if (!isInteractiveAccessibilityNode(node)) continue
    if (refByBackendNodeId.has(node.backendDOMNodeId)) continue
    const role = scalarText(node.role?.value).toLowerCase()
    const name = normalize(scalarText(node.name?.value))
    // Skip unlabeled generic focusable containers to avoid ref noise.
    if (!INTERACTIVE_ROLES.has(role) && !name) continue
    nextIndex += 1
    refByBackendNodeId.set(node.backendDOMNodeId, `e${nextIndex}`)
    added += 1
  }
  return added
}

export interface BuildAccessibilitySnapshotOptions {
  maxChars?: number
  filter?: string
  rootBackendNodeId?: number
}

export function buildAccessibilitySnapshot(
  nodes: readonly CdpAccessibilityNode[],
  elements: readonly SnapshotElementInfo[],
  refByBackendNodeId: ReadonlyMap<number, string>,
  maxCharsOrOptions: number | BuildAccessibilitySnapshotOptions = 10_000
): string {
  if (nodes.length === 0) return ''

  const maxChars =
    typeof maxCharsOrOptions === 'number'
      ? maxCharsOrOptions
      : (maxCharsOrOptions.maxChars ?? 10_000)
  const filterNeedle =
    typeof maxCharsOrOptions === 'object' && maxCharsOrOptions.filter
      ? normalize(maxCharsOrOptions.filter, 120).toLowerCase()
      : ''

  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const childNodes = (node: CdpAccessibilityNode): CdpAccessibilityNode[] =>
    (node.childIds ?? [])
      .map((id) => byId.get(id))
      .filter((child): child is CdpAccessibilityNode => Boolean(child))
  const elementsByRef = new Map(elements.map((element) => [element.ref, element]))

  const matchingSubtree = new Map<string, boolean>()
  const nodeMatchesFilter = (node: CdpAccessibilityNode): boolean => {
    if (!filterNeedle) return true
    const cached = matchingSubtree.get(node.nodeId)
    if (cached !== undefined) return cached
    const role = scalarText(node.role?.value).toLowerCase()
    const name = normalize(scalarText(node.name?.value)).toLowerCase()
    const value = normalize(scalarText(node.value?.value)).toLowerCase()
    const ref =
      node.backendDOMNodeId !== undefined
        ? refByBackendNodeId.get(node.backendDOMNodeId)
        : undefined
    const element = ref ? elementsByRef.get(ref) : undefined
    const selfMatched =
      name.includes(filterNeedle) ||
      value.includes(filterNeedle) ||
      role.includes(filterNeedle) ||
      Boolean(element?.href?.toLowerCase().includes(filterNeedle)) ||
      Boolean(element?.placeholder?.toLowerCase().includes(filterNeedle)) ||
      Boolean(element?.value?.toLowerCase().includes(filterNeedle))
    if (selfMatched) {
      matchingSubtree.set(node.nodeId, true)
      return true
    }
    const childMatched = childNodes(node).some((child) => nodeMatchesFilter(child))
    matchingSubtree.set(node.nodeId, childMatched)
    return childMatched
  }

  const collectInlineText = (
    node: CdpAccessibilityNode,
    depth = 0
  ): string | null => {
    if (depth > 6) return null
    const role = scalarText(node.role?.value).toLowerCase()
    if (role === 'inlinetextbox' || role === 'linebreak') return ''
    if (role === 'statictext' || role === 'text') {
      return normalize(scalarText(node.name?.value) || scalarText(node.value?.value))
    }
    if (node.ignored) {
      const parts: string[] = []
      for (const child of childNodes(node)) {
        const text = collectInlineText(child, depth + 1)
        if (text === null) return null
        if (text) parts.push(text)
      }
      return parts.join(' ')
    }
    if (INTERACTIVE_ROLES.has(role) || STRUCTURAL_ROLES.has(role)) return null
    const parts: string[] = []
    for (const child of childNodes(node)) {
      const text = collectInlineText(child, depth + 1)
      if (text === null) return null
      if (text) parts.push(text)
    }
    return parts.join(' ')
  }

  const lines: string[] = []
  let totalChars = 0
  let truncated = false

  const pushLine = (depth: number, content: string): void => {
    if (truncated) return
    const line = `${'  '.repeat(depth)}- ${content}`
    if (totalChars + line.length + 1 > maxChars) {
      truncated = true
      return
    }
    lines.push(line)
    totalChars += line.length + 1
  }

  const renderNode = (node: CdpAccessibilityNode, depth: number, parentName: string): void => {
    if (truncated) return
    if (filterNeedle && !nodeMatchesFilter(node)) return
    const role = scalarText(node.role?.value).toLowerCase()
    const children = childNodes(node)
    if (role === 'rootwebarea' || role === 'webarea') {
      for (const child of children) renderNode(child, depth, parentName)
      return
    }
    if (node.ignored || role === 'none' || role === 'presentation') {
      for (const child of children) renderNode(child, depth, parentName)
      return
    }
    if (role === 'inlinetextbox' || role === 'linebreak') return
    if (role === 'statictext' || role === 'text') {
      const text = normalize(scalarText(node.name?.value) || scalarText(node.value?.value))
      if (!text) return
      if (parentName && (parentName === text || parentName.includes(text))) return
      pushLine(depth, `text: ${text}`)
      return
    }

    const name = normalize(scalarText(node.name?.value))
    const ref =
      node.backendDOMNodeId !== undefined
        ? refByBackendNodeId.get(node.backendDOMNodeId)
        : undefined
    const element = ref ? elementsByRef.get(ref) : undefined
    const interactive = INTERACTIVE_ROLES.has(role) || Boolean(ref)
    const structural = STRUCTURAL_ROLES.has(role)
    const namedGroup = role === 'group' && name.length > 0
    const inlineText =
      !name && INLINE_TEXT_ROLES.has(role) ? normalize(collectInlineText(node) ?? '') : ''

    if (!interactive && !structural && !namedGroup && !name && !inlineText) {
      for (const child of children) renderNode(child, depth, parentName)
      return
    }

    const parts: string[] = []
    if (ref) parts.push(`ref=${ref}`)
    const level = propertyValue(node, 'level')
    if (typeof level === 'number') parts.push(`level=${level}`)
    const checked = propertyValue(node, 'checked')
    if (checked === true || checked === 'true') parts.push('checked')
    else if (checked === 'mixed') parts.push('checked=mixed')
    const disabled = propertyValue(node, 'disabled') === true || element?.disabled === true
    if (disabled) parts.push('disabled')
    const expanded = propertyValue(node, 'expanded')
    if (typeof expanded === 'boolean') parts.push(`expanded=${expanded}`)
    const selected = propertyValue(node, 'selected') === true || element?.selected === true
    if (selected) parts.push('selected')
    if (propertyValue(node, 'required') === true) parts.push('required')
    if (propertyValue(node, 'readonly') === true) parts.push('readonly')
    const pressed = propertyValue(node, 'pressed')
    if (typeof pressed === 'boolean') parts.push(`pressed=${pressed}`)
    const invalid = propertyValue(node, 'invalid')
    if (typeof invalid === 'string' && invalid !== '' && invalid !== 'false') {
      parts.push(`invalid=${invalid}`)
    }
    if (element?.href) parts.push(`url=${normalize(element.href, 120)}`)
    if (element?.placeholder && !name.includes(element.placeholder)) {
      parts.push(`placeholder="${quote(normalize(element.placeholder, 80))}"`)
    }

    let line = role || 'node'
    if (name) line += ` "${quote(name)}"`
    if (parts.length > 0) line += ` [${parts.join(' ')}]`
    const suffixText =
      inlineText ||
      (['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider'].includes(role)
        ? normalize(element?.value ?? scalarText(node.value?.value), 160)
        : '')
    if (suffixText) line += `: ${suffixText}`
    pushLine(depth, line)

    const nextParentName = name || inlineText
    for (const child of children) renderNode(child, depth + 1, nextParentName)
  }

  const rootBackendNodeId =
    typeof maxCharsOrOptions === 'object' ? maxCharsOrOptions.rootBackendNodeId : undefined
  const scopedRoot =
    rootBackendNodeId !== undefined
      ? (nodes.find((node) => node.backendDOMNodeId === rootBackendNodeId) ?? null)
      : null
  const root =
    scopedRoot ??
    nodes.find((node) => {
      const role = scalarText(node.role?.value).toLowerCase()
      return role === 'rootwebarea' || role === 'webarea'
    }) ??
    null

  if (root) {
    renderNode(root, 0, '')
  } else {
    const referenced = new Set<string>()
    for (const node of nodes) {
      for (const childId of node.childIds ?? []) referenced.add(childId)
    }
    for (const node of nodes) {
      if (!referenced.has(node.nodeId)) renderNode(node, 0, '')
    }
  }

  if (truncated) {
    lines.push(
      '  …（页面结构过大，快照已截断；可传入 selector 或 filter 聚焦局部区域）'
    )
  }
  return lines.join('\n')
}
