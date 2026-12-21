import type { ELK as ElkInstance, ElkNode, ElkPoint } from 'elkjs/lib/elk-api'
import {
  buildTopologyEdgeGeometry,
  layoutTopology,
  TOPOLOGY_NODE_HEIGHT,
  TOPOLOGY_NODE_WIDTH,
  type TopologyGroupBox,
  type TopologyNodeBox
} from '@shared/topology'
import type { TopologyEdge, TopologyGroup, TopologyNode } from '@shared/types'

export interface RenderedTopologyEdge {
  edge: TopologyEdge
  index: number
  path: string
  labelX: number
  labelY: number
  labelAvailableWidth: number
}

export interface RenderedTopologyLayout {
  nodes: TopologyNodeBox[]
  groups: TopologyGroupBox[]
  edges: RenderedTopologyEdge[]
  width: number
  height: number
}

let elkPromise: Promise<ElkInstance> | null = null
const elkLayoutCache = new Map<string, RenderedTopologyLayout>()
const MAX_ELK_CACHE_ENTRIES = 50

async function getElk(): Promise<ElkInstance> {
  if (!elkPromise) {
    elkPromise = import('elkjs/lib/elk.bundled.js').then(
      (module) => new module.default()
    )
  }
  return elkPromise
}

export function topologyLayoutKey(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
  groups: readonly TopologyGroup[]
): string {
  return JSON.stringify({ nodes, edges, groups })
}

function rememberLayout(key: string, layout: RenderedTopologyLayout): void {
  elkLayoutCache.set(key, layout)
  while (elkLayoutCache.size > MAX_ELK_CACHE_ENTRIES) {
    const oldest = elkLayoutCache.keys().next().value
    if (oldest === undefined) break
    elkLayoutCache.delete(oldest)
  }
}

export function getCachedElkTopologyRender(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
  groups: readonly TopologyGroup[]
): RenderedTopologyLayout | null {
  return elkLayoutCache.get(topologyLayoutKey(nodes, edges, groups)) ?? null
}

function edgeLabelAvailableWidth(
  source: TopologyNodeBox,
  target: TopologyNodeBox
): number {
  if (source.id === target.id) return 0
  const sourceCenterX = source.x + source.width / 2
  const sourceCenterY = source.y + source.height / 2
  const targetCenterX = target.x + target.width / 2
  const targetCenterY = target.y + target.height / 2
  const dx = targetCenterX - sourceCenterX
  if (dx < -12) {
    return Math.min(120, Math.max(36, Math.abs(target.x - source.x) - 16))
  }
  if (Math.abs(dx) <= 12) {
    const gap =
      targetCenterY >= sourceCenterY
        ? target.y - (source.y + source.height)
        : source.y - (target.y + target.height)
    return Math.max(0, gap - 8)
  }
  const gap =
    targetCenterX > sourceCenterX
      ? target.x - (source.x + source.width)
      : source.x - (target.x + target.width)
  return Math.max(0, gap - 12)
}

export function buildLocalTopologyRender(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
  groups: readonly TopologyGroup[]
): RenderedTopologyLayout {
  const layout = layoutTopology(nodes, edges, groups)
  const boxById = new Map(layout.nodes.map((box) => [box.id, box]))
  let detourLane = 0
  let canvasHeight = layout.height
  const renderedEdges: RenderedTopologyEdge[] = []
  edges.forEach((edge, index) => {
    const source = boxById.get(edge.from)
    const target = boxById.get(edge.to)
    if (!source || !target) return
    const geometry = buildTopologyEdgeGeometry(source, target, {
      obstacles: layout.nodes,
      detourLane
    })
    if (geometry.usedDetour) {
      detourLane += 1
      canvasHeight = Math.max(canvasHeight, geometry.detourBottom ?? layout.height)
    }
    renderedEdges.push({
      edge,
      index,
      path: geometry.path,
      labelX: geometry.labelX,
      labelY: geometry.labelY,
      labelAvailableWidth:
        geometry.labelAvailableWidth ?? edgeLabelAvailableWidth(source, target)
    })
  })
  return {
    nodes: layout.nodes,
    groups: layout.groups,
    edges: renderedEdges,
    width: layout.width,
    height: canvasHeight
  }
}

function preferenceDirection(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[]
): 'RIGHT' | 'DOWN' {
  const fallback = layoutTopology(nodes, edges, [])
  const columns = new Set(fallback.nodes.map((box) => Math.round(box.x)))
  const rows = new Set(fallback.nodes.map((box) => Math.round(box.y)))
  return columns.size === 1 && rows.size >= 4 ? 'DOWN' : 'RIGHT'
}

function dedupePoints(points: ElkPoint[]): ElkPoint[] {
  const result: ElkPoint[] = []
  for (const point of points) {
    const last = result.at(-1)
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.5) continue
    result.push(point)
  }
  return result
}

function roundedPolylinePath(points: readonly ElkPoint[], radius: number): string {
  if (points.length === 0) return ''
  const round = (value: number) => Math.round(value * 10) / 10
  if (points.length === 1) {
    return `M ${round(points[0]!.x)} ${round(points[0]!.y)}`
  }
  let path = `M ${round(points[0]!.x)} ${round(points[0]!.y)}`
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1]!
    const current = points[index]!
    const next = points[index + 1]!
    const inX = current.x - previous.x
    const inY = current.y - previous.y
    const outX = next.x - current.x
    const outY = next.y - current.y
    const inLength = Math.hypot(inX, inY)
    const outLength = Math.hypot(outX, outY)
    if (inLength < 0.5 || outLength < 0.5) continue
    const cornerRadius = Math.min(radius, inLength / 2, outLength / 2)
    const beforeX = current.x - (inX / inLength) * cornerRadius
    const beforeY = current.y - (inY / inLength) * cornerRadius
    const afterX = current.x + (outX / outLength) * cornerRadius
    const afterY = current.y + (outY / outLength) * cornerRadius
    path += ` L ${round(beforeX)} ${round(beforeY)} Q ${round(current.x)} ${round(
      current.y
    )} ${round(afterX)} ${round(afterY)}`
  }
  const last = points.at(-1)!
  return `${path} L ${round(last.x)} ${round(last.y)}`
}

function longestSegmentMidpoint(points: readonly ElkPoint[]): {
  x: number
  y: number
  length: number
} {
  let best = {
    x: points[0]?.x ?? 0,
    y: points[0]?.y ?? 0,
    length: 0
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]!
    const end = points[index + 1]!
    const length = Math.hypot(end.x - start.x, end.y - start.y)
    if (length <= best.length) continue
    best = {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
      length
    }
  }
  return best
}

export async function buildElkTopologyRender(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
  groups: readonly TopologyGroup[]
): Promise<RenderedTopologyLayout> {
  const key = topologyLayoutKey(nodes, edges, groups)
  const cached = elkLayoutCache.get(key)
  if (cached) return cached
  const fallback = buildLocalTopologyRender(nodes, edges, groups)
  try {
    const elk = await getElk()
    const direction = preferenceDirection(nodes, edges)
    const usedGroupIds = new Set(
      nodes.map((node) => node.group).filter((id): id is string => Boolean(id))
    )
    const groupDefs = new Map(groups.map((group) => [`group:${group.id}`, group]))
    const nodeId = (id: string) => `node:${id}`
    const children: ElkNode[] = []
    for (const group of groups) {
      if (!usedGroupIds.has(group.id)) continue
      const memberNodes = nodes.filter((node) => node.group === group.id)
      if (memberNodes.length === 0) continue
      children.push({
        id: `group:${group.id}`,
        layoutOptions: {
          'elk.direction': direction,
          'elk.padding': '[top=28,left=16,bottom=16,right=16]',
          'elk.spacing.nodeNode': '28',
          'elk.layered.spacing.nodeNodeBetweenLayers': '56'
        },
        children: memberNodes.map((node) => ({
          id: nodeId(node.id),
          width: TOPOLOGY_NODE_WIDTH,
          height: TOPOLOGY_NODE_HEIGHT
        }))
      })
    }
    for (const node of nodes) {
      if (node.group && usedGroupIds.has(node.group)) continue
      children.push({
        id: nodeId(node.id),
        width: TOPOLOGY_NODE_WIDTH,
        height: TOPOLOGY_NODE_HEIGHT
      })
    }
    const graph: ElkNode = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
        'elk.spacing.nodeNode': '28',
        'elk.layered.spacing.nodeNodeBetweenLayers': '72',
        'elk.layered.spacing.edgeNodeBetweenLayers': '24',
        'elk.layered.spacing.edgeEdgeBetweenLayers': '16',
        'elk.spacing.edgeNode': '24',
        'elk.spacing.edgeEdge': '14',
        'elk.spacing.componentComponent': '40',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.cycleBreaking.strategy': 'GREEDY',
        'elk.padding': '[top=16,left=16,bottom=16,right=16]'
      },
      children,
      edges: edges.map((edge, index) => ({
        id: `edge:${index}`,
        sources: [nodeId(edge.from)],
        targets: [nodeId(edge.to)]
      }))
    }
    const result = await elk.layout(graph)
    const nodeById = new Map<string, TopologyNodeBox>()
    const groupById = new Map<string, TopologyGroupBox>()
    const groupOffsets = new Map<string, ElkPoint>()
    const walk = (
      items: readonly ElkNode[] | undefined,
      offsetX: number,
      offsetY: number
    ) => {
      for (const child of items ?? []) {
        const x = offsetX + (child.x ?? 0)
        const y = offsetY + (child.y ?? 0)
        const group = groupDefs.get(child.id)
        if (group) {
          groupOffsets.set(child.id, { x, y })
          groupById.set(group.id, {
            group,
            x,
            y,
            width: child.width ?? 0,
            height: child.height ?? 0
          })
          walk(child.children, x, y)
          continue
        }
        if (!child.id.startsWith('node:')) continue
        const id = child.id.slice(5)
        nodeById.set(id, {
          id,
          x,
          y,
          width: child.width ?? TOPOLOGY_NODE_WIDTH,
          height: child.height ?? TOPOLOGY_NODE_HEIGHT,
          layer: 0,
          row: 0
        })
      }
    }
    walk(result.children, 0, 0)
    const renderedNodes = nodes
      .map((node) => nodeById.get(node.id))
      .filter((box): box is TopologyNodeBox => Boolean(box))
    if (renderedNodes.length !== nodes.length) return fallback
    const renderedGroups = groups
      .map((group) => groupById.get(group.id))
      .filter((box): box is TopologyGroupBox => Boolean(box))
    const elkEdges = new Map(
      (result.edges ?? []).map((edge) => [edge.id, edge])
    )
    const renderedEdges = edges.map((edge, index): RenderedTopologyEdge => {
      const fallbackEdge = fallback.edges.find((item) => item.index === index)!
      const elkEdge = elkEdges.get(`edge:${index}`)
      const section = elkEdge?.sections?.[0]
      if (!section) return fallbackEdge
      const offset =
        elkEdge?.container && elkEdge.container !== 'root'
          ? groupOffsets.get(elkEdge.container) ?? { x: 0, y: 0 }
          : { x: 0, y: 0 }
      const points = dedupePoints([
        section.startPoint,
        ...(section.bendPoints ?? []),
        section.endPoint
      ].map((point) => ({ x: offset.x + point.x, y: offset.y + point.y })))
      if (points.length < 2) return fallbackEdge
      const label = longestSegmentMidpoint(points)
      return {
        edge,
        index,
        path: roundedPolylinePath(points, 10),
        labelX: label.x,
        labelY: label.y,
        labelAvailableWidth: Math.max(0, label.length - 12)
      }
    })
    const rendered: RenderedTopologyLayout = {
      nodes: renderedNodes,
      groups: renderedGroups,
      edges: renderedEdges,
      width: result.width ?? fallback.width,
      height: result.height ?? fallback.height
    }
    rememberLayout(key, rendered)
    return rendered
  } catch {
    return fallback
  }
}
