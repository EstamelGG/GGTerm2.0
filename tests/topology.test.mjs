import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('topology drafts normalize defaults and reject invalid references', async (t) => {
  const load = await loadModules(t)
  const { normalizeTopologyDraft } = await load('/src/shared/topology.ts')

  const result = normalizeTopologyDraft({
    title: ' 办公网  ',
    nodes: [
      { id: 'internet', label: 'Internet', kind: 'internet' },
      { id: 'fw', label: '防火墙', kind: 'firewall', group: 'edge' },
      { id: 'db', label: 'PG 主库', kind: 'database', detail: '10.0.0.5:5432', status: 'success' }
    ],
    edges: [
      { from: 'internet', to: 'fw', label: 'WAN' },
      { from: 'fw', to: 'db', status: 'warning' }
    ],
    groups: [{ id: 'edge', label: '边界', tone: 'blue' }]
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.title, '办公网')
  assert.equal(result.value.nodes[1].status, 'neutral')
  assert.equal(result.value.edges[0].direction, 'forward')
  assert.equal(result.value.edges[0].style, 'solid')
  assert.equal(result.value.edges[1].status, 'warning')
  assert.deepEqual(result.value.groups, [
    { id: 'edge', label: '边界', tone: 'blue' }
  ])

  assert.equal(
    normalizeTopologyDraft({
      nodes: [{ id: 'a', label: 'A' }],
      edges: [{ from: 'a', to: 'missing' }]
    }).ok,
    false
  )
  assert.equal(
    normalizeTopologyDraft({
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'a', label: 'A2' }
      ]
    }).ok,
    false
  )
})

test('topology layout layers nodes left to right and routes edge geometry', async (t) => {
  const load = await loadModules(t)
  const {
    layoutTopology,
    buildTopologyEdgeGeometry,
    TOPOLOGY_NODE_WIDTH
  } = await load('/src/shared/topology.ts')

  const nodes = [
    { id: 'net', label: 'Internet', kind: 'internet' },
    { id: 'fw', label: 'Firewall', kind: 'firewall', group: 'edge' },
    { id: 'web', label: 'Web', kind: 'server' },
    { id: 'db', label: 'DB', kind: 'database' }
  ]
  const edges = [
    { id: 'e1', from: 'net', to: 'fw', direction: 'forward', style: 'solid', status: 'neutral' },
    { id: 'e2', from: 'fw', to: 'web', direction: 'forward', style: 'solid', status: 'neutral' },
    { id: 'e3', from: 'fw', to: 'db', direction: 'forward', style: 'dashed', status: 'warning' }
  ]
  const layout = layoutTopology(nodes, edges, [
    { id: 'edge', label: '边界', tone: 'blue' }
  ])
  const byId = new Map(layout.nodes.map((box) => [box.id, box]))

  assert.ok(byId.get('net').x < byId.get('fw').x)
  assert.ok(byId.get('fw').x < byId.get('web').x)
  assert.equal(byId.get('web').layer, 2)
  assert.equal(byId.get('db').layer, 2)
  assert.ok(layout.width >= TOPOLOGY_NODE_WIDTH * 3)
  assert.equal(layout.groups.length, 1)
  assert.ok(layout.groups[0].x < byId.get('fw').x)

  const geometry = buildTopologyEdgeGeometry(byId.get('fw'), byId.get('web'))
  assert.match(geometry.path, /^M /)
  assert.ok(geometry.labelX > byId.get('fw').x)
  assert.ok(geometry.labelX < byId.get('web').x)
})

test('topology layout handles cycles and edge-less inventories', async (t) => {
  const load = await loadModules(t)
  const { layoutTopology } = await load('/src/shared/topology.ts')

  const cyclic = layoutTopology(
    [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' }
    ],
    [
      { from: 'a', to: 'b', direction: 'both' },
      { from: 'b', to: 'a', direction: 'both' }
    ]
  )
  assert.equal(new Set(cyclic.nodes.map((box) => box.layer)).size, 2)

  const grid = layoutTopology(
    Array.from({ length: 5 }, (_, index) => ({
      id: `n${index}`,
      label: `Node ${index}`
    })),
    []
  )
  const gridById = new Map(grid.nodes.map((box) => [box.id, box]))
  assert.equal(new Set(grid.nodes.map((box) => box.layer)).size, 3)
  assert.ok(gridById.get('n0').x < gridById.get('n1').x)
  assert.ok(gridById.get('n1').x < gridById.get('n2').x)
  assert.ok(gridById.get('n3').y > gridById.get('n0').y)
})

test('topology layout turns long linear chains into a compact vertical flow', async (t) => {
  const load = await loadModules(t)
  const { layoutTopology } = await load('/src/shared/topology.ts')

  const nodes = Array.from({ length: 5 }, (_, index) => ({
    id: `n${index}`,
    label: `Node ${index}`
  }))
  const edges = Array.from({ length: 4 }, (_, index) => ({
    from: `n${index}`,
    to: `n${index + 1}`
  }))
  const layout = layoutTopology(nodes, edges)
  const byId = new Map(layout.nodes.map((box) => [box.id, box]))
  assert.equal(new Set(layout.nodes.map((box) => box.x)).size, 1)
  assert.ok(byId.get('n0').y < byId.get('n1').y)
  assert.ok(byId.get('n1').y < byId.get('n2').y)
  assert.ok(layout.width < layout.height)
})

test('ELK layout routes multi-layer edges around intermediate nodes', async (t) => {
  const load = await loadModules(t)
  const { buildElkTopologyRender, buildLocalTopologyRender } = await load(
    '/src/renderer/src/utils/topology-layout.ts'
  )
  const nodes = [
    { id: 'ext', label: '公网访问', kind: 'client', status: 'neutral' },
    {
      id: 'nginx_443',
      label: 'nginx :443',
      kind: 'gateway',
      status: 'active',
      group: 'wg_host'
    },
    {
      id: 'nginx_80',
      label: 'nginx :80',
      kind: 'gateway',
      status: 'active',
      group: 'wg_host'
    },
    {
      id: 'eve_mcp',
      label: 'eve-mcp 容器',
      kind: 'container',
      status: 'active',
      group: 'wg_host'
    },
    {
      id: 'wg_easy',
      label: 'wg-easy 容器',
      kind: 'container',
      status: 'active',
      group: 'wg_host'
    },
    { id: 'vpn', label: 'WireGuard VPN 客户端', kind: 'client', status: 'neutral' }
  ]
  const edges = [
    { id: 'edge-1', from: 'ext', to: 'nginx_443' },
    { id: 'edge-2', from: 'ext', to: 'nginx_80' },
    { id: 'edge-3', from: 'vpn', to: 'wg_easy', label: '51820/udp' },
    { id: 'edge-4', from: 'nginx_443', to: 'eve_mcp' },
    { id: 'edge-5', from: 'nginx_80', to: 'wg_easy' }
  ]
  const groups = [{ id: 'wg_host', label: 'Wireguard 主机', tone: 'blue' }]
  const pointInsideBox = (x, y, box) =>
    x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height

  for (const layout of [
    buildLocalTopologyRender(nodes, edges, groups),
    await buildElkTopologyRender(nodes, edges, groups)
  ]) {
    const boxes = layout.nodes
    for (const edge of layout.edges) {
      for (const box of boxes) {
        assert.equal(
          pointInsideBox(edge.labelX, edge.labelY, box),
          false,
          `edge ${edge.index} label overlaps node ${box.id}`
        )
      }
    }
    const vpnEdge = layout.edges.find((item) => item.index === 2)
    assert.ok(vpnEdge)
    assert.ok(vpnEdge.labelAvailableWidth >= 72)
  }
})

test('render_topology tool creates and updates a persistent topology part', async (t) => {
  const load = await loadModules(t)
  const { ApprovalGate } = await load('/src/main/agent/approval-gate.ts')
  const { AgentToolExecutor } = await load('/src/main/agent/tool-runtime.ts')
  const { createAgentTools } = await load('/src/main/agent/tools.ts')
  const { BUILTIN_SKILLS, BUILTIN_SKILLS_VERSION } = await load(
    '/src/main/plugins/builtin-skills.ts'
  )
  const { getTaskActivityLayout } = await load(
    '/src/renderer/src/components/TaskActivity.tsx'
  )

  const parts = []
  const executor = new AgentToolExecutor({
    db: {},
    sshManager: {},
    localShellManager: {},
    browserController: null,
    browserOwnerKey: 'topology-test',
    approvalGate: new ApprovalGate(),
    model: {},
    approvalPolicy: 'readonly-auto',
    threadId: 'thread-topology',
    messageId: 'message-topology',
    localDirs: [],
    localFiles: [],
    initialHosts: [],
    userGoal: '绘制拓扑图',
    upsertPart: (part) => {
      const index = parts.findIndex((item) => item.id === part.id)
      if (index === -1) parts.push(part)
      else parts[index] = part
    }
  })
  const tools = createAgentTools(executor)
  assert.ok(tools.render_topology)

  const first = await tools.render_topology.execute(
    {
      diagramId: 'office',
      title: '办公网拓扑',
      nodes: [
        { id: 'internet', label: 'Internet', kind: 'internet' },
        { id: 'fw', label: '防火墙', kind: 'firewall' },
        { id: 'pg', label: 'PG 主库', kind: 'database', detail: '10.0.0.5' }
      ],
      edges: [
        { from: 'internet', to: 'fw', label: 'WAN' },
        { from: 'fw', to: 'pg' }
      ]
    },
    { toolCallId: 'topology-call-1' }
  )
  assert.equal(first.ok, true)
  assert.equal(parts.length, 1)
  assert.equal(parts[0].id, 'part-topology-office')
  assert.equal(parts[0].type, 'topology')
  assert.equal(parts[0].nodes.length, 3)

  const second = await tools.render_topology.execute(
    {
      diagramId: 'office',
      title: '办公网拓扑（更新）',
      nodes: [{ id: 'internet', label: 'Internet', kind: 'internet' }],
      edges: []
    },
    { toolCallId: 'topology-call-2' }
  )
  assert.equal(second.ok, true)
  assert.equal(parts.length, 1)
  assert.equal(parts[0].title, '办公网拓扑（更新）')

  const layout = getTaskActivityLayout(parts)
  assert.equal(layout.topologies.length, 1)
  assert.equal(layout.topologies[0].id, 'part-topology-office')
  assert.equal(layout.steps.length, 0)

  assert.equal(BUILTIN_SKILLS_VERSION, 4)
  const skill = BUILTIN_SKILLS.find((item) => item.slug === 'topology-diagram')
  assert.ok(skill)
  assert.match(skill.description, /render_topology|拓扑/)
})
