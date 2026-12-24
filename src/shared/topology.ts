import { translate } from './i18n'
import type {
  TopologyEdge,
  TopologyGroup,
  TopologyGroupTone,
  TopologyNode,
  TopologyNodeKind,
  TopologyStatus
} from './types'

export const TOPOLOGY_NODE_WIDTH = 196
export const TOPOLOGY_NODE_HEIGHT = 68
export const TOPOLOGY_COLUMN_GAP = 64
export const TOPOLOGY_ROW_GAP = 20
export const TOPOLOGY_VERTICAL_LAYER_GAP = 34
export const TOPOLOGY_CANVAS_PADDING = 28
export const TOPOLOGY_GROUP_PAD_X = 16
export const TOPOLOGY_GROUP_PAD_TOP = 28
export const TOPOLOGY_GROUP_PAD_BOTTOM = 14

const NODE_KINDS: readonly TopologyNodeKind[] = [
  'internet',
  'cloud',
  'network',
  'gateway',
  'router',
  'firewall',
  'switch',
  'load-balancer',
  'server',
  'host',
  'database',
  'storage',
  'service',
  'client',
  'container',
  'custom'
]

const STATUSES: readonly TopologyStatus[] = [
  'neutral',
  'active',
  'success',
  'warning',
  'error'
]

const GROUP_TONES: readonly TopologyGroupTone[] = [
  'neutral',
  'blue',
  'green',
  'amber',
  'red',
  'purple'
]

const EDGE_DIRECTIONS = ['forward', 'both', 'none'] as const
const EDGE_STYLES = ['solid', 'dashed', 'dotted'] as const

export interface TopologyDraftInput {
  diagramId?: string
  title?: string
  caption?: string
  nodes: Array<{
    id: string
    label: string
    kind?: string
    detail?: string
    status?: string
    group?: string
    layer?: number
  }>
  edges?: Array<{
    id?: string
    from: string
    to: string
    label?: string
    direction?: string
    style?: string
    status?: string
  }>
  groups?: Array<{
    id: string
    label: string
    tone?: string
  }>
}

export interface NormalizedTopologyDraft {
  diagramId?: string
  title?: string
  caption?: string
  nodes: TopologyNode[]
  edges: TopologyEdge[]
  groups: TopologyGroup[]
}

export type NormalizeTopologyResult =
  | { ok: true; value: NormalizedTopologyDraft }
  | { ok: false; error: string }

function oneOf<T extends string>(
  value: string | undefined,
  allowed: readonly T[]
): T | undefined {
  return value && allowed.includes(value as T) ? (value as T) : undefined
}

function clipText(value: string | undefined, max: number): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

export function normalizeTopologyDraft(input: TopologyDraftInput): NormalizeTopologyResult {
  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    return { ok: false, error: translate("拓扑图至少需要一个节点") }
  }
  if (input.nodes.length > 40) {
    return { ok: false, error: translate("拓扑图最多包含 40 个节点") }
  }
  const nodeIds = new Set<string>()
  const nodes: TopologyNode[] = []
  for (const raw of input.nodes) {
    const id = raw.id?.trim() ?? ''
    if (!id) return { ok: false, error: translate("节点 id 不能为空") }
    if (nodeIds.has(id)) return { ok: false, error: translate("节点 id 重复：{0}", { 0: id }) }
    nodeIds.add(id)
    const label = clipText(raw.label, 80)
    if (!label) return { ok: false, error: translate("节点 {0} 缺少 label", { 0: id }) }
    const group = raw.group?.trim() || undefined
    nodes.push({
      id,
      label,
      kind: oneOf(raw.kind, NODE_KINDS) ?? 'custom',
      status: oneOf(raw.status, STATUSES) ?? 'neutral',
      ...(clipText(raw.detail, 160) ? { detail: clipText(raw.detail, 160) } : {}),
      ...(group ? { group } : {}),
      ...(typeof raw.layer === 'number' && Number.isInteger(raw.layer) && raw.layer >= 0
        ? { layer: Math.min(20, raw.layer) }
        : {})
    })
  }

  const rawEdges = Array.isArray(input.edges) ? input.edges : []
  if (rawEdges.length > 80) {
    return { ok: false, error: translate("拓扑图最多包含 80 条连接") }
  }
  const edgeIds = new Set<string>()
  const edges: TopologyEdge[] = []
  for (let index = 0; index < rawEdges.length; index += 1) {
    const raw = rawEdges[index]!
    const from = raw.from?.trim() ?? ''
    const to = raw.to?.trim() ?? ''
    if (!from || !to) continue
    if (!nodeIds.has(from)) {
      return { ok: false, error: translate("连接引用了不存在的起点节点：{0}", { 0: from }) }
    }
    if (!nodeIds.has(to)) {
      return { ok: false, error: translate("连接引用了不存在的终点节点：{0}", { 0: to }) }
    }
    let id = raw.id?.trim() || `edge-${index + 1}`
    while (edgeIds.has(id)) id = `${id}-${index + 1}`
    edgeIds.add(id)
    edges.push({
      id,
      from,
      to,
      ...(clipText(raw.label, 80) ? { label: clipText(raw.label, 80) } : {}),
      direction: oneOf(raw.direction, EDGE_DIRECTIONS) ?? 'forward',
      style: oneOf(raw.style, EDGE_STYLES) ?? 'solid',
      status: oneOf(raw.status, STATUSES) ?? 'neutral'
    })
  }

  const groupDefs = new Map<string, TopologyGroup>()
  for (const raw of input.groups ?? []) {
    const id = raw.id?.trim()
    if (!id || groupDefs.has(id)) continue
    groupDefs.set(id, {
      id,
      label: clipText(raw.label, 60) || id,
      tone: oneOf(raw.tone, GROUP_TONES) ?? 'neutral'
    })
  }
  for (const node of nodes) {
    if (node.group && !groupDefs.has(node.group)) {
      groupDefs.set(node.group, {
        id: node.group,
        label: node.group,
        tone: 'neutral'
      })
    }
  }
  const usedGroups = new Set(nodes.map((node) => node.group).filter(Boolean))
  const groups = Array.from(groupDefs.values()).filter((group) => usedGroups.has(group.id))

  return {
    ok: true,
    value: {
      ...(clipText(input.diagramId, 64) ? { diagramId: clipText(input.diagramId, 64) } : {}),
      ...(clipText(input.title, 100) ? { title: clipText(input.title, 100) } : {}),
      ...(clipText(input.caption, 300) ? { caption: clipText(input.caption, 300) } : {}),
      nodes,
      edges,
      groups
    }
  }
}

export interface TopologyNodeBox {
  id: string
  x: number
  y: number
  width: number
  height: number
  layer: number
  row: number
}

export interface TopologyGroupBox {
  group: TopologyGroup
  x: number
  y: number
  width: number
  height: number
}

export interface TopologyLayoutResult {
  nodes: TopologyNodeBox[]
  groups: TopologyGroupBox[]
  width: number
  height: number
}

function computeLayers(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[]
): Map<string, number> {
  const nodeIds = nodes.map((node) => node.id)
  const adjacency = new Map<string, string[]>()
  for (const id of nodeIds) adjacency.set(id, [])
  let edgeCount = 0
  for (const edge of edges) {
    if (edge.from === edge.to) continue
    if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) continue
    adjacency.get(edge.from)!.push(edge.to)
    edgeCount += 1
    if (edge.direction === 'both') {
      adjacency.get(edge.to)!.push(edge.from)
      edgeCount += 1
    }
  }

  if (edgeCount === 0) {
    const columns = Math.min(3, Math.max(1, nodes.length))
    return new Map(nodeIds.map((id, index) => [id, index % columns]))
  }

  const state = new Map<string, 0 | 1 | 2>()
  const dag = new Map<string, string[]>()
  for (const id of nodeIds) {
    state.set(id, 0)
    dag.set(id, [])
  }
  const visit = (id: string) => {
    state.set(id, 1)
    for (const target of adjacency.get(id) ?? []) {
      const targetState = state.get(target) ?? 0
      if (targetState === 1) continue
      dag.get(id)!.push(target)
      if (targetState === 0) visit(target)
    }
    state.set(id, 2)
  }
  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) visit(id)
  }

  const indegree = new Map<string, number>(nodeIds.map((id) => [id, 0]))
  for (const targets of dag.values()) {
    for (const target of targets) {
      indegree.set(target, (indegree.get(target) ?? 0) + 1)
    }
  }
  const queue = nodeIds.filter((id) => (indegree.get(id) ?? 0) === 0)
  const rank = new Map<string, number>(nodeIds.map((id) => [id, 0]))
  let cursor = 0
  while (cursor < queue.length) {
    const id = queue[cursor++]!
    for (const target of dag.get(id) ?? []) {
      rank.set(target, Math.max(rank.get(target) ?? 0, (rank.get(id) ?? 0) + 1))
      indegree.set(target, (indegree.get(target) ?? 1) - 1)
      if ((indegree.get(target) ?? 0) === 0) queue.push(target)
    }
  }

  for (const node of nodes) {
    if (typeof node.layer === 'number') {
      rank.set(node.id, node.layer)
    }
  }
  const uniqueRanks = Array.from(new Set(rank.values())).sort((left, right) => left - right)
  const compact = new Map(uniqueRanks.map((value, index) => [value, index]))
  return new Map(nodeIds.map((id) => [id, compact.get(rank.get(id) ?? 0) ?? 0]))
}

export function layoutTopology(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
  groups: readonly TopologyGroup[] = []
): TopologyLayoutResult {
  if (nodes.length === 0) {
    return { nodes: [], groups: [], width: 0, height: 0 }
  }
  const layers = computeLayers(nodes, edges)
  const layerCount = Math.max(...Array.from(layers.values())) + 1
  const columns: TopologyNode[][] = Array.from({ length: layerCount }, () => [])
  for (const node of nodes) {
    columns[layers.get(node.id) ?? 0]!.push(node)
  }
  const verticalChain =
    layerCount >= 4 && columns.every((column) => column.length === 1)

  if (verticalChain) {
    const width = TOPOLOGY_CANVAS_PADDING * 2 + TOPOLOGY_NODE_WIDTH
    const height =
      TOPOLOGY_CANVAS_PADDING * 2 +
      layerCount * TOPOLOGY_NODE_HEIGHT +
      Math.max(0, layerCount - 1) * TOPOLOGY_VERTICAL_LAYER_GAP
    const boxes = columns.map((column, layer) => ({
      id: column[0]!.id,
      x: TOPOLOGY_CANVAS_PADDING,
      y:
        TOPOLOGY_CANVAS_PADDING +
        layer * (TOPOLOGY_NODE_HEIGHT + TOPOLOGY_VERTICAL_LAYER_GAP),
      width: TOPOLOGY_NODE_WIDTH,
      height: TOPOLOGY_NODE_HEIGHT,
      layer,
      row: 0
    }))
    const boxById = new Map(boxes.map((box) => [box.id, box]))
    return {
      nodes: boxes,
      groups: buildGroupBoxes(nodes, groups, boxById),
      width,
      height
    }
  }

  const columnHeights = columns.map((column) =>
    column.length > 0
      ? column.length * TOPOLOGY_NODE_HEIGHT + (column.length - 1) * TOPOLOGY_ROW_GAP
      : 0
  )
  const maxColumnHeight = Math.max(...columnHeights, TOPOLOGY_NODE_HEIGHT)
  const width =
    TOPOLOGY_CANVAS_PADDING * 2 +
    layerCount * TOPOLOGY_NODE_WIDTH +
    Math.max(0, layerCount - 1) * TOPOLOGY_COLUMN_GAP
  const height = TOPOLOGY_CANVAS_PADDING * 2 + maxColumnHeight

  const boxes: TopologyNodeBox[] = []
  columns.forEach((column, layer) => {
    const columnHeight = columnHeights[layer] ?? 0
    const offsetY = TOPOLOGY_CANVAS_PADDING + (maxColumnHeight - columnHeight) / 2
    column.forEach((node, row) => {
      boxes.push({
        id: node.id,
        x:
          TOPOLOGY_CANVAS_PADDING +
          layer * (TOPOLOGY_NODE_WIDTH + TOPOLOGY_COLUMN_GAP),
        y: offsetY + row * (TOPOLOGY_NODE_HEIGHT + TOPOLOGY_ROW_GAP),
        width: TOPOLOGY_NODE_WIDTH,
        height: TOPOLOGY_NODE_HEIGHT,
        layer,
        row
      })
    })
  })

  const boxById = new Map(boxes.map((box) => [box.id, box]))
  return {
    nodes: boxes,
    groups: buildGroupBoxes(nodes, groups, boxById),
    width,
    height
  }
}

function buildGroupBoxes(
  nodes: readonly TopologyNode[],
  groups: readonly TopologyGroup[],
  boxById: ReadonlyMap<string, TopologyNodeBox>
): TopologyGroupBox[] {
  const groupBoxes: TopologyGroupBox[] = []
  for (const group of groups) {
    const members = nodes
      .filter((node) => node.group === group.id)
      .map((node) => boxById.get(node.id))
      .filter((box): box is TopologyNodeBox => Boolean(box))
    if (members.length === 0) continue
    const minX = Math.min(...members.map((box) => box.x))
    const minY = Math.min(...members.map((box) => box.y))
    const maxX = Math.max(...members.map((box) => box.x + box.width))
    const maxY = Math.max(...members.map((box) => box.y + box.height))
    const x = Math.max(0, minX - TOPOLOGY_GROUP_PAD_X)
    const y = Math.max(0, minY - TOPOLOGY_GROUP_PAD_TOP)
    groupBoxes.push({
      group,
      x,
      y,
      width: maxX + TOPOLOGY_GROUP_PAD_X - x,
      height: maxY + TOPOLOGY_GROUP_PAD_BOTTOM - y
    })
  }
  groupBoxes.sort(
    (left, right) => right.width * right.height - left.width * left.height
  )
  return groupBoxes
}

export interface TopologyEdgeGeometry {
  path: string
  labelX: number
  labelY: number
  usedDetour?: boolean
  detourBottom?: number
  labelAvailableWidth?: number
}

export interface TopologyEdgeRoutingOptions {
  obstacles?: readonly TopologyNodeBox[]
  detourLane?: number
}

const round = (value: number) => Math.round(value * 10) / 10

function segmentIntersectsBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  box: TopologyNodeBox,
  padding: number
): boolean {
  const minX = box.x - padding
  const maxX = box.x + box.width + padding
  const minY = box.y - padding
  const maxY = box.y + box.height + padding
  if (Math.max(x1, x2) < minX || Math.min(x1, x2) > maxX) return false
  if (Math.max(y1, y2) < minY || Math.min(y1, y2) > maxY) return false
  if (Math.abs(x2 - x1) < 0.5) {
    return x1 >= minX && x1 <= maxX
  }
  const slope = (y2 - y1) / (x2 - x1)
  const yAtLeft = y1 + slope * (Math.max(Math.min(x1, x2), minX) - x1)
  const yAtRight = y1 + slope * (Math.min(Math.max(x1, x2), maxX) - x1)
  return (
    Math.max(yAtLeft, yAtRight) >= minY &&
    Math.min(yAtLeft, yAtRight) <= maxY
  )
}

export function buildTopologyEdgeGeometry(
  source: TopologyNodeBox,
  target: TopologyNodeBox,
  options: TopologyEdgeRoutingOptions = {}
): TopologyEdgeGeometry {
  if (source.id === target.id) {
    const centerX = source.x + source.width / 2
    const top = source.y
    return {
      path: `M ${round(centerX - 12)} ${round(top)} C ${round(centerX - 28)} ${round(
        top - 22
      )}, ${round(centerX + 28)} ${round(top - 22)}, ${round(centerX + 12)} ${round(top)}`,
      labelX: round(centerX),
      labelY: round(top - 19)
    }
  }

  const sourceCenterX = source.x + source.width / 2
  const sourceCenterY = source.y + source.height / 2
  const targetCenterX = target.x + target.width / 2
  const targetCenterY = target.y + target.height / 2
  const dx = targetCenterX - sourceCenterX
  const dy = targetCenterY - sourceCenterY

  if (dx < -12) {
    const startX = sourceCenterX
    const startY = source.y
    const endX = targetCenterX
    const endY = target.y
    const bendY = Math.max(8, Math.min(startY, endY) - 24)
    return {
      path: `M ${round(startX)} ${round(startY)} C ${round(startX)} ${round(
        bendY
      )}, ${round(endX)} ${round(bendY)}, ${round(endX)} ${round(endY)}`,
      labelX: round((startX + endX) / 2),
      labelY: round(0.125 * (startY + endY) + 0.75 * bendY)
    }
  }

  if (Math.abs(dx) <= 12) {
    if (dy >= 0) {
      const startX = sourceCenterX
      const startY = source.y + source.height
      const endX = targetCenterX
      const endY = target.y
      const bend = Math.max(22, Math.abs(endY - startY) * 0.45)
      return {
        path: `M ${round(startX)} ${round(startY)} C ${round(startX)} ${round(
          startY + bend
        )}, ${round(endX)} ${round(endY - bend)}, ${round(endX)} ${round(endY)}`,
        labelX: round((startX + endX) / 2),
        labelY: round((startY + endY) / 2)
      }
    }
    const startX = sourceCenterX
    const startY = source.y
    const endX = targetCenterX
    const endY = target.y + target.height
    const bend = Math.max(22, Math.abs(startY - endY) * 0.45)
    return {
      path: `M ${round(startX)} ${round(startY)} C ${round(startX)} ${round(
        startY - bend
      )}, ${round(endX)} ${round(endY + bend)}, ${round(endX)} ${round(endY)}`,
      labelX: round((startX + endX) / 2),
      labelY: round((startY + endY) / 2)
    }
  }

  const goingRight = dx > 0
  const startX = goingRight ? source.x + source.width : source.x
  const startY = sourceCenterY
  const endX = goingRight ? target.x : target.x + target.width
  const endY = targetCenterY
  if (goingRight) {
    const obstacles = (options.obstacles ?? []).filter(
      (box) => box.id !== source.id && box.id !== target.id
    )
    const blocking = obstacles.filter((box) =>
      segmentIntersectsBox(startX, startY, endX, endY, box, 10)
    )
    if (blocking.length > 0) {
      const obstacleBottom = Math.max(
        ...blocking.map((box) => box.y + box.height)
      )
      const lane = options.detourLane ?? 0
      const detourY = obstacleBottom + 24 + lane * 18
      const lead = Math.min(44, Math.max(22, (endX - startX) * 0.18))
      if (endX - startX >= lead * 3 + 12) {
        return {
          path: `M ${round(startX)} ${round(startY)} C ${round(startX + lead)} ${round(
            startY
          )}, ${round(startX + lead)} ${round(detourY)}, ${round(
            startX + lead * 2
          )} ${round(detourY)} L ${round(endX - lead * 2)} ${round(
            detourY
          )} C ${round(endX - lead)} ${round(detourY)}, ${round(endX - lead)} ${round(
            endY
          )}, ${round(endX)} ${round(endY)}`,
          labelX: round((startX + endX) / 2),
          labelY: round(detourY),
          usedDetour: true,
          detourBottom: round(detourY + 16),
          labelAvailableWidth: Math.max(32, endX - startX - lead * 4 - 16)
        }
      }
    }
  }
  const bend = Math.max(32, Math.abs(endX - startX) * 0.45) * (goingRight ? 1 : -1)
  return {
    path: `M ${round(startX)} ${round(startY)} C ${round(startX + bend)} ${round(
      startY
    )}, ${round(endX - bend)} ${round(endY)}, ${round(endX)} ${round(endY)}`,
    labelX: round((startX + endX) / 2),
    labelY: round((startY + endY) / 2)
  }
}

export function summarizeTopologyForContext(part: {
  title?: string
  caption?: string
  nodes: readonly TopologyNode[]
  edges: readonly TopologyEdge[]
}): string {
  const nodes = part.nodes
    .map((node) => {
      const detail = node.detail ? `(${node.detail})` : ''
      const status = node.status && node.status !== 'neutral' ? `[${node.status}]` : ''
      return `${node.id}:${node.label}${detail}${status}`
    })
    .join(translate("；"))
  const edges = part.edges
    .map((edge) => {
      const symbol =
        edge.direction === 'both' ? '<->' : edge.direction === 'none' ? '--' : '->'
      const label = edge.label ? `(${edge.label})` : ''
      return `${edge.from}${symbol}${edge.to}${label}`
    })
    .join(translate("；"))
  const header = translate("[拓扑图] {0}{1}", {
    0: part.title || translate("未命名拓扑"),
    1: part.caption ? translate("：{0}", { 0: part.caption }) : ''
  })
  const text = translate("{0}\n节点：{1}{2}", {
    0: header,
    1: nodes,
    2: edges ? `\n${translate("连接：{0}", { 0: edges })}` : ''
  })
  return text.length > 2000 ? `${text.slice(0, 1999)}…` : text
}
