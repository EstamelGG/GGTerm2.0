import { translate } from '@shared/i18n'
import { useLocaleSubscription } from '../i18n'
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  MessagePart,
  TopologyGroupTone,
  TopologyNodeKind,
  TopologyStatus
} from '@shared/types'
import {
  buildElkTopologyRender,
  buildLocalTopologyRender,
  getCachedElkTopologyRender,
  topologyLayoutKey,
  type RenderedTopologyLayout
} from '../utils/topology-layout'
import { isReducedMotion } from '../utils/motion'
import { useOverlayZIndex } from '../hooks/useOverlayLayer'
import {
  AuditShieldIcon,
  CloudIcon,
  CloseIcon,
  DatabaseIcon,
  ExpandIcon,
  GlobeIcon,
  HostNodeIcon,
  MetricsPulseIcon,
  MonitorIcon,
  PluginGridIcon,
  SubAgentTreeIcon,
  TopologyIcon
} from './Icons'

type TopologyPart = Extract<MessagePart, { type: 'topology' }>

const KIND_ICONS: Record<TopologyNodeKind, typeof HostNodeIcon> = {
  internet: GlobeIcon,
  cloud: CloudIcon,
  network: GlobeIcon,
  gateway: HostNodeIcon,
  router: HostNodeIcon,
  firewall: AuditShieldIcon,
  switch: HostNodeIcon,
  'load-balancer': SubAgentTreeIcon,
  server: HostNodeIcon,
  host: HostNodeIcon,
  database: DatabaseIcon,
  storage: DatabaseIcon,
  service: MetricsPulseIcon,
  client: MonitorIcon,
  container: PluginGridIcon,
  custom: HostNodeIcon
}

const NODE_STATUS_CLASSES: Record<TopologyStatus, string> = {
  neutral: 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]',
  active: 'border-[var(--accent)]/55 bg-[var(--accent-soft-bg)]',
  success: 'border-[var(--status-ok-dot)]/45 bg-[var(--status-ok-bg)]',
  warning: 'border-[var(--status-warn-dot)]/55 bg-[var(--status-warn-bg)]',
  error: 'border-[var(--status-err-dot)]/55 bg-[var(--status-err-bg)]'
}

const ICON_STATUS_CLASSES: Record<TopologyStatus, string> = {
  neutral: 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
  active: 'bg-[var(--accent-soft-bg)] text-[var(--accent-link)]',
  success: 'bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]',
  warning: 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]',
  error: 'bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
}

const STATUS_DOT_CLASSES: Record<TopologyStatus, string> = {
  neutral: 'bg-[var(--ink-secondary)]',
  active: 'bg-[var(--accent)]',
  success: 'bg-[var(--status-ok-dot)]',
  warning: 'bg-[var(--status-warn-dot)]',
  error: 'bg-[var(--status-err-dot)]'
}

const EDGE_STATUS_COLORS: Record<TopologyStatus, string> = {
  neutral: 'var(--ink-secondary)',
  active: 'var(--accent)',
  success: 'var(--status-ok-dot)',
  warning: 'var(--status-warn-dot)',
  error: 'var(--status-err-dot)'
}

const GROUP_TONE_CLASSES: Record<TopologyGroupTone, string> = {
  neutral:
    'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]',
  blue:
    'border-[var(--accent)]/25 bg-[var(--accent-soft-bg)] text-[var(--accent-link)]',
  green:
    'border-[var(--status-ok-dot)]/25 bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]',
  amber:
    'border-[var(--status-warn-dot)]/30 bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]',
  red:
    'border-[var(--status-err-dot)]/30 bg-[var(--status-err-bg)] text-[var(--status-err-ink)]',
  purple:
    'border-[var(--remote-link-border)] bg-[var(--remote-link-bg)] text-[var(--remote-link-ink)]'
}

function getTopologyStatusLabel(status: Exclude<TopologyStatus, 'neutral'>): string {
  switch (status) {
    case 'active':
      return translate("使用中")
    case 'success':
      return translate("正常")
    case 'warning':
      return translate("警告")
    case 'error':
      return translate("异常")
  }
}

const STATUS_ORDER: TopologyStatus[] = [
  'active',
  'success',
  'warning',
  'error'
]

function estimateTextWidth(label: string): number {
  return Array.from(label).reduce(
    (sum, char) => sum + (char.charCodeAt(0) > 255 ? 11 : 6.5),
    0
  )
}

function edgeDashArray(style: TopologyPart['edges'][number]['style']): string | undefined {
  if (style === 'dashed') return '5 5'
  if (style === 'dotted') return '1.5 4'
  return undefined
}

function TopologyDiagramComponent({
  part,
  displayMode = 'inline',
  scale = 1
}: {
  part: TopologyPart
  displayMode?: 'inline' | 'modal'
  scale?: number
}) {
  useLocaleSubscription()
  const isModal = displayMode === 'modal'
  const markerUid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [fullscreen, setFullscreen] = useState(false)
  const [fullscreenClosing, setFullscreenClosing] = useState(false)
  const [fullscreenZoom, setFullscreenZoom] = useState(1)
  const fullscreenCloseTimerRef = useRef<number | null>(null)
  const groups = useMemo(() => part.groups ?? [], [part.groups])
  const fallbackLayout = useMemo(
    () => buildLocalTopologyRender(part.nodes, part.edges, groups),
    [groups, part.edges, part.nodes]
  )
  const layoutKey = useMemo(
    () => topologyLayoutKey(part.nodes, part.edges, groups),
    [groups, part.edges, part.nodes]
  )
  const [elkState, setElkState] = useState<{
    key: string
    layout: RenderedTopologyLayout
  } | null>(() => {
    const cached = getCachedElkTopologyRender(part.nodes, part.edges, groups)
    return cached ? { key: layoutKey, layout: cached } : null
  })

  useEffect(() => {
    let active = true
    const cached = getCachedElkTopologyRender(part.nodes, part.edges, groups)
    if (cached) {
      setElkState({ key: layoutKey, layout: cached })
      return () => {
        active = false
      }
    }
    void buildElkTopologyRender(part.nodes, part.edges, groups)
      .then((result) => {
        if (active) setElkState({ key: layoutKey, layout: result })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [groups, layoutKey, part.edges, part.nodes])

  const layout = elkState?.key === layoutKey ? elkState.layout : fallbackLayout
  const boxById = useMemo(
    () => new Map(layout.nodes.map((box) => [box.id, box])),
    [layout.nodes]
  )
  const edgeRenderData = useMemo(() => {
    const nodeById = new Map(part.nodes.map((node) => [node.id, node]))
    return layout.edges
      .map((item) => {
        const label = item.edge.label?.trim() || ''
        let labelMode: 'none' | 'inline' | 'note' = 'none'
        let labelWidth = 0
        if (label) {
          const needed = estimateTextWidth(label) + 14
          if (needed <= item.labelAvailableWidth && needed <= 180) {
            labelMode = 'inline'
            labelWidth = needed
          } else {
            labelMode = 'note'
            labelWidth = 18
          }
        }
        return {
          ...item,
          label,
          labelMode,
          labelWidth,
          sourceLabel: nodeById.get(item.edge.from)?.label ?? item.edge.from,
          targetLabel: nodeById.get(item.edge.to)?.label ?? item.edge.to
        }
      })
  }, [layout.edges, part.nodes])
  const edgeNotes = useMemo(
    () => edgeRenderData.filter((item) => item.labelMode === 'note'),
    [edgeRenderData]
  )
  const statusSet = useMemo(() => {
    const statuses = new Set<TopologyStatus>()
    for (const node of part.nodes) {
      if (node.status && node.status !== 'neutral') statuses.add(node.status)
    }
    for (const edge of part.edges) {
      if (edge.status && edge.status !== 'neutral') statuses.add(edge.status)
    }
    return statuses
  }, [part.nodes, part.edges])
  const fullscreenHost =
    !isModal && fullscreen && typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>('[data-chat-fullscreen-host]')
      : null
  const overlayZIndex = useOverlayZIndex(
    !isModal && fullscreen && !fullscreenHost && typeof document !== 'undefined'
  )

  const openFullscreen = useCallback(() => {
    if (fullscreenCloseTimerRef.current !== null) {
      window.clearTimeout(fullscreenCloseTimerRef.current)
      fullscreenCloseTimerRef.current = null
    }
    setFullscreenClosing(false)
    setFullscreenZoom(1)
    setFullscreen(true)
  }, [])

  const closeFullscreen = useCallback(() => {
    if (!fullscreen || fullscreenClosing) return
    setFullscreenClosing(true)
    if (fullscreenCloseTimerRef.current !== null) {
      window.clearTimeout(fullscreenCloseTimerRef.current)
    }
    fullscreenCloseTimerRef.current = window.setTimeout(() => {
      fullscreenCloseTimerRef.current = null
      setFullscreen(false)
      setFullscreenClosing(false)
    }, isReducedMotion() ? 0 : 180)
  }, [fullscreen, fullscreenClosing])

  useEffect(() => {
    if (!fullscreen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeFullscreen()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeFullscreen, fullscreen])

  useEffect(
    () => () => {
      if (fullscreenCloseTimerRef.current !== null) {
        window.clearTimeout(fullscreenCloseTimerRef.current)
      }
    },
    []
  )

  if (layout.nodes.length === 0) return null

  return (
    <>
      <section
        aria-label={part.title ? translate("拓扑图：{0}", { 0: part.title }) : translate("拓扑图")}
        className={
          isModal
            ? 'bg-[var(--bg-canvas)]'
            : 'overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-inline-card)]'
        }
      >
        {!isModal && (
          <header className="flex items-start gap-2.5 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)]">
              <TopologyIcon size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <h3 className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                  {part.title || translate("拓扑图")}
                </h3>
                <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                  {translate("{0} 节点 · {1} 连接", { 0: part.nodes.length, 1: part.edges.length })}</span>
              </div>
              {part.caption && (
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {part.caption}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={openFullscreen}
              aria-label={translate("全屏查看拓扑图")}
              title={translate("全屏查看")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ExpandIcon size={13} />
            </button>
          </header>
        )}

        <div
          className={isModal ? '' : 'overflow-auto bg-[var(--bg-canvas)]'}
          style={isModal ? undefined : { maxHeight: 540 }}
        >
          <div
            className="relative mx-auto"
            style={{ width: layout.width * scale, height: layout.height * scale }}
          >
            <div
              className="relative"
              style={{
                width: layout.width,
                height: layout.height,
                transform: scale === 1 ? undefined : `scale(${scale})`,
                transformOrigin: 'top left'
              }}
            >
              {layout.groups.map(({ group, x, y, width, height }) => (
                <div
                  key={group.id}
                  aria-hidden="true"
                  className={`pointer-events-none absolute z-0 rounded-2xl border border-dashed ${
                    GROUP_TONE_CLASSES[group.tone ?? 'neutral']
                  }`}
                  style={{ left: x, top: y, width, height }}
                >
                  <span className="absolute left-2.5 top-1.5 max-w-[calc(100%-20px)] truncate text-[10.5px] font-medium">
                    {group.label}
                  </span>
                </div>
              ))}

              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-[1]"
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
              >
                <defs>
                  {(['neutral', ...STATUS_ORDER] as TopologyStatus[]).map((status) => (
                    <marker
                      key={status}
                      id={`${markerUid}-arrow-${status}`}
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="6.5"
                      markerHeight="6.5"
                      orient="auto-start-reverse"
                      markerUnits="strokeWidth"
                    >
                      <path
                        d="M 0.5 1.2 L 9 5 L 0.5 8.8 Z"
                        style={{
                          fill: EDGE_STATUS_COLORS[status],
                          fillOpacity: status === 'neutral' ? 0.65 : 0.95
                        }}
                      />
                    </marker>
                  ))}
                </defs>
                {edgeRenderData.map(
                  ({ edge, index, path, labelX, labelY, label, labelMode, labelWidth }) => {
                    const status = edge.status ?? 'neutral'
                    const marker =
                      edge.direction === 'none'
                        ? undefined
                        : `url(#${markerUid}-arrow-${status})`
                    return (
                      <g key={edge.id ?? `${edge.from}-${edge.to}-${index}`}>
                        <path
                          d={path}
                          fill="none"
                          strokeLinecap="round"
                          strokeWidth={status === 'neutral' ? 1.5 : 1.8}
                          strokeDasharray={edgeDashArray(edge.style)}
                          markerEnd={marker}
                          markerStart={edge.direction === 'both' ? marker : undefined}
                          style={{
                            stroke: EDGE_STATUS_COLORS[status],
                            strokeOpacity: status === 'neutral' ? 0.6 : 0.9
                          }}
                        />
                        {label && labelMode === 'inline' && (
                          <g>
                            <rect
                              x={labelX - labelWidth / 2}
                              y={labelY - 8}
                              width={labelWidth}
                              height={16}
                              rx={5}
                              style={{
                                fill: 'var(--bg-canvas)',
                                stroke: 'var(--border-hairline)',
                                strokeWidth: 0.6
                              }}
                            />
                            <text
                              x={labelX}
                              y={labelY}
                              textAnchor="middle"
                              dominantBaseline="central"
                              style={{
                                fill: 'var(--ink-secondary)',
                                fontSize: '10.5px',
                                fontFamily: 'var(--font-family-ui)'
                              }}
                            >
                              {label}
                            </text>
                          </g>
                        )}
                        {label && labelMode === 'note' && (
                          <g>
                            <circle
                              cx={labelX}
                              cy={labelY}
                              r={8.5}
                              style={{
                                fill: 'var(--bg-canvas)',
                                stroke: EDGE_STATUS_COLORS[status],
                                strokeWidth: 1.1
                              }}
                            />
                            <text
                              x={labelX}
                              y={labelY}
                              textAnchor="middle"
                              dominantBaseline="central"
                              style={{
                                fill: EDGE_STATUS_COLORS[status],
                                fontSize: '9.5px',
                                fontWeight: 600,
                                fontFamily: 'var(--font-family-ui)'
                              }}
                            >
                              {index + 1}
                            </text>
                          </g>
                        )}
                      </g>
                    )
                  }
                )}
              </svg>

              {part.nodes.map((node) => {
                const box = boxById.get(node.id)
                if (!box) return null
                const status = node.status ?? 'neutral'
                const NodeIcon = KIND_ICONS[node.kind ?? 'custom']
                return (
                  <div
                    key={node.id}
                    data-topology-node={node.id}
                    title={[
                      node.label,
                      node.detail,
                      status !== 'neutral'
                        ? getTopologyStatusLabel(status as Exclude<TopologyStatus, 'neutral'>)
                        : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    className={`absolute z-[2] flex items-center gap-2.5 overflow-hidden rounded-2xl border px-2.5 py-2 shadow-[var(--shadow-inline-card)] ${
                      NODE_STATUS_CLASSES[status]
                    }`}
                    style={{
                      left: box.x,
                      top: box.y,
                      width: box.width,
                      height: box.height
                    }}
                  >
                    <span
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                        ICON_STATUS_CLASSES[status]
                      }`}
                    >
                      <NodeIcon size={15} />
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
                      <div className="line-clamp-2 break-words text-[12px] font-semibold leading-[1.25] text-[var(--ink-primary)]">
                        {node.label}
                      </div>
                      {node.detail && (
                        <div className="truncate font-mono text-[10px] leading-[1.25] text-[var(--ink-secondary)]">
                          {node.detail}
                        </div>
                      )}
                    </div>
                    {status !== 'neutral' && (
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASSES[status]}`}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {(statusSet.size > 0 || edgeNotes.length > 0) && (
          <footer className="border-t border-[var(--border-hairline)] px-3.5 py-2.5">
          {edgeNotes.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">{translate("链路说明")}</div>
              <div className="space-y-1.5">
                {edgeNotes.map(({ edge, index, sourceLabel, targetLabel, label }) => {
                  const status = edge.status ?? 'neutral'
                  const color = EDGE_STATUS_COLORS[status]
                  const arrow =
                    edge.direction === 'both'
                      ? '↔'
                      : edge.direction === 'none'
                        ? '—'
                        : '→'
                  return (
                    <div
                      key={edge.id ?? `${edge.from}-${edge.to}-${index}`}
                      className="flex items-start gap-2 text-[11.5px] leading-snug"
                    >
                      <span
                        className="mt-[1px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9.5px] font-semibold"
                        style={{ borderColor: color, color }}
                      >
                        {index + 1}
                      </span>
                      <span className="min-w-0 text-[var(--ink-secondary)]">
                        <span className="font-medium text-[var(--ink-primary)]">
                          {sourceLabel} {arrow} {targetLabel}
                        </span>
                        <span className="ml-1.5 break-words">{label}</span>
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          {statusSet.size > 0 && (
            <div
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-secondary)] ${
                edgeNotes.length > 0
                  ? 'mt-2 border-t border-[var(--border-hairline)] pt-2'
                  : ''
              }`}
            >
              {STATUS_ORDER.filter((status) => statusSet.has(status)).map((status) => (
                <span key={status} className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT_CLASSES[status]}`}
                  />
                  {getTopologyStatusLabel(status as Exclude<TopologyStatus, 'neutral'>)}
                </span>
              ))}
            </div>
          )}
        </footer>
      )}
      </section>
      {!isModal &&
        fullscreen &&
        (fullscreenHost || overlayZIndex !== null) &&
        createPortal(
          <div
            className={`topology-fullscreen-layer app-no-drag inset-0 isolate flex flex-col bg-[var(--bg-canvas)] ${
              fullscreenHost ? 'absolute z-[100]' : 'fixed'
            } ${fullscreenClosing ? 'topology-fullscreen-exit' : 'topology-fullscreen-enter'}`}
            style={fullscreenHost ? undefined : { zIndex: overlayZIndex ?? undefined }}
            role="dialog"
            aria-modal="true"
            aria-label={part.title ? translate("全屏查看拓扑图：{0}", { 0: part.title }) : translate("全屏查看拓扑图")}
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-link)]">
                  <TopologyIcon size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <h2 className="truncate text-[15px] font-semibold text-[var(--ink-primary)]">
                      {part.title || translate("拓扑图")}
                    </h2>
                    <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                      {translate("{0} 节点 · {1} 连接", { 0: part.nodes.length, 1: part.edges.length })}</span>
                  </div>
                  {part.caption && (
                    <p className="mt-0.5 truncate text-[12px] text-[var(--ink-secondary)]">
                      {part.caption}
                    </p>
                  )}
                </div>
              </div>
              <div className="relative z-10 flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setFullscreenZoom((value) => Math.max(0.5, Math.round((value - 0.25) * 100) / 100))
                  }
                  disabled={fullscreenZoom <= 0.5}
                  aria-label={translate("缩小拓扑图")}
                  title={translate("缩小")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => setFullscreenZoom(1)}
                  aria-label={translate("重置缩放")}
                  title={translate("重置缩放")}
                  className="inline-flex h-8 min-w-12 items-center justify-center rounded-lg px-2 font-mono text-[11.5px] tabular-nums text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  {Math.round(fullscreenZoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFullscreenZoom((value) => Math.min(2.5, Math.round((value + 0.25) * 100) / 100))
                  }
                  disabled={fullscreenZoom >= 2.5}
                  aria-label={translate("放大拓扑图")}
                  title={translate("放大")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
                >
                  +
                </button>
                <span
                  aria-hidden="true"
                  className="mx-1 h-5 w-px shrink-0 bg-[var(--border-hairline)]"
                />
                <button
                  type="button"
                  onClick={closeFullscreen}
                  aria-label={translate("关闭全屏拓扑图")}
                  title={translate("关闭全屏 (Esc)")}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <CloseIcon size={15} />
                </button>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] p-6">
              <div className="flex min-h-full w-max min-w-full items-center justify-center">
                <div className="shrink-0">
                  <TopologyDiagram part={part} displayMode="modal" scale={fullscreenZoom} />
                </div>
              </div>
            </div>
          </div>,
          fullscreenHost ?? document.body
        )}
    </>
  )
}

export const TopologyDiagram = memo(TopologyDiagramComponent)
