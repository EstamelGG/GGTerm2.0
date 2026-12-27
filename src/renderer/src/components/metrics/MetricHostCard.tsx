import { translate } from '@shared/i18n'
import { useI18n } from '../../i18n'
import { memo, useMemo, useState } from 'react'
import type { HostMetricSnapshot, HostRecord } from '@shared/types'
import {
  getHostAccounts,
  getHostAddresses,
  getHostJumpChains
} from '@shared/host-utils'
import {
  ActivityRingIcon,
  HostNodeIcon,
  RefreshIcon,
  TrashIcon
} from '../Icons'
import { CopyButton } from '../CopyButton'
import { MetricRingGauge } from './MetricRingGauge'
import { MetricCompactSummary } from './MetricCompactSummary'
import { MetricTrendChart } from './MetricTrendChart'
import {
  formatMemorySize,
  formatStorageSize,
  formatThroughput
} from '../../utils/metric-format'
import {
  getMetricRingColor,
  METRIC_AMBER,
  METRIC_BLUE,
  METRIC_GREEN,
  METRIC_IDLE,
  METRIC_RED,
  METRIC_VIOLET
} from '../../utils/metric-colors'

const MAX_VISIBLE_CPU_CORES = 24
const MAX_VISIBLE_NETWORK_INTERFACES = 6

export interface MetricHostCardProps {
  host: HostRecord
  snapshot?: HostMetricSnapshot
  isSampling: boolean
  metricError?: string
  rowSpan: number
  removing: boolean
  compact: boolean
  onSample: (hostId: string) => void
  onRemove: (hostId: string) => void
}

export const MetricHostCard = memo(function MetricHostCard({
  host,
  snapshot,
  isSampling,
  metricError,
  rowSpan,
  removing,
  compact,
  onSample,
  onRemove
}: MetricHostCardProps) {
  const { language } = useI18n()
  const [showAllCores, setShowAllCores] = useState(false)
  const [showAllNetworkInterfaces, setShowAllNetworkInterfaces] = useState(false)
  const extraMeta = useMemo(() => {
    const addrCount = getHostAddresses(host).length
    const accCount = getHostAccounts(host).length
    const jumpCount = getHostJumpChains(host).length
    return [
      addrCount > 1 ? translate("{0} 地址", { 0: addrCount }) : null,
      accCount > 1 ? translate("{0} 账号", { 0: accCount }) : null,
      jumpCount > 0 ? translate("{0} 跳板", { 0: jumpCount }) : null
    ]
      .filter(Boolean)
      .join(' · ')
  }, [host, language])

  const hasGpu = snapshot?.gpuPercent !== undefined
  const gpuDevices = snapshot?.gpuDevices ?? []
  const rootPart =
    snapshot?.diskPartitions?.find((partition) => partition.mount === '/') ??
    snapshot?.diskPartitions?.[0]
  const memUsedPct = snapshot?.memoryUsedPercent ?? snapshot?.memoryPercent ?? 0
  const memCachedPct = snapshot?.memoryCachedPercent ?? 0
  const memSegments =
    snapshot?.memoryCachedPercent !== undefined
      ? [
          { percent: memUsedPct, color: METRIC_RED },
          { percent: memCachedPct, color: METRIC_AMBER }
        ]
      : undefined
  const sysInfoRows = useMemo(() => {
    if (!snapshot) return []
    return [
      snapshot.osName
        ? {
            label: translate("系统"),
            value: snapshot.arch
              ? `${snapshot.osName} (${snapshot.arch})`
              : snapshot.osName
          }
        : null,
      snapshot.kernel ? { label: translate("内核"), value: snapshot.kernel } : null,
      snapshot.timezone ? { label: translate("时区"), value: snapshot.timezone } : null,
      snapshot.uptime ? { label: translate("开机"), value: snapshot.uptime } : null
    ].filter((item): item is { label: string; value: string } => Boolean(item))
  }, [snapshot, language])

  const cpuCores = snapshot?.cpuCores ?? []
  const visibleCpuCores = showAllCores
    ? cpuCores
    : cpuCores.slice(0, MAX_VISIBLE_CPU_CORES)
  const hiddenCoreCount = Math.max(0, cpuCores.length - visibleCpuCores.length)
  const networkInterfaces = snapshot?.networkInterfaces ?? []
  const visibleNetworkInterfaces = showAllNetworkInterfaces
    ? networkInterfaces
    : networkInterfaces.slice(0, MAX_VISIBLE_NETWORK_INTERFACES)
  const hiddenNetworkInterfaceCount = Math.max(
    0,
    networkInterfaces.length - visibleNetworkInterfaces.length
  )

  const address = [`${host.username}@${host.hostname}:${host.port}`, extraMeta]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      data-metric-host-id={host.id}
      data-density={compact ? 'compact' : 'dense'}
      style={{ gridRowEnd: `span ${rowSpan}` }}
      className={`metric-card-layout mb-1.5 ${
        removing ? 'metric-card-leave' : 'metric-card-enter'
      }`}
    >
      <section className="group @container rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 transition-colors duration-150 hover:border-[var(--accent)]/70">
        <div data-metric-card-content className="flow-root">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <HostNodeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
              <span title={host.alias} className="truncate font-mono ui-card-title text-[var(--ink-primary)]">
                {host.alias}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={isSampling}
                onClick={() => onSample(host.id)}
                aria-label={translate("刷新 {0} 性能指标", { 0: host.alias })}
                title={translate("立即采样")}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                <RefreshIcon
                  size={11}
                  className={isSampling ? 'activity-ring' : undefined}
                />
              </button>
              <button
                type="button"
                onClick={() => onRemove(host.id)}
                aria-label={translate("删除 {0} 性能监控卡片", { 0: host.alias })}
                title={translate("删除监控卡片")}
                className="inline-flex h-5 w-5 items-center justify-center rounded bg-[var(--status-err-bg)] text-[var(--status-err-ink)] transition-colors duration-150 hover:bg-[var(--status-err-bg-hover)]"
              >
                <TrashIcon size={11} />
              </button>
            </div>
          </div>
          <div className="mt-0.5 flex items-start justify-between gap-2 font-mono ui-metadata text-[var(--ink-secondary)]">
            <span title={address} className="min-w-0 flex-1 truncate">
              {address}
            </span>
            <span
              className={snapshot
                ? 'shrink-0 whitespace-nowrap tabular-nums'
                : 'ui-status-label shrink-0 whitespace-nowrap'}
            >
              {snapshot ? snapshot.updatedAt : isSampling ? translate("采样中...") : translate("未采样")}
            </span>
          </div>

          {!compact && sysInfoRows.length > 0 && (
            <div className="metric-inset mt-1.5 grid grid-cols-1 gap-x-2.5 gap-y-0.5 rounded-lg px-2 py-1.5 @[290px]:grid-cols-2">
              {sysInfoRows.map((row) => (
                <CopyButton
                  key={row.label}
                  value={row.value}
                  title={translate("点击复制{0}信息：{1}", { 0: row.label, 1: row.value })}
                  className="-mx-1 flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                >
                  <span className="ui-field-label min-w-7 shrink-0 text-[var(--ink-secondary)]">
                    {row.label}
                  </span>
                  <span className="ui-field-value min-w-0 flex-1 truncate font-mono tabular-nums text-[var(--ink-primary)]">
                    {row.value}
                  </span>
                </CopyButton>
              ))}
            </div>
          )}

          {metricError && (
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[var(--status-err-bg)] px-2 py-1 ui-feedback text-[var(--status-err-ink)]">
              <span className="min-w-0 [overflow-wrap:anywhere]" title={metricError}>
                {metricError}
              </span>
              <button
                type="button"
                disabled={isSampling}
                onClick={() => onSample(host.id)}
                className="ui-action-label shrink-0 underline-offset-2 hover:underline disabled:opacity-50"
              >{translate("重试")}</button>
            </div>
          )}

          {!snapshot ? (
            <div className="metric-inset mt-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 ui-status-label text-[var(--ink-secondary)]">
              {isSampling && <ActivityRingIcon size={12} />}
              <span>{isSampling ? translate("正在连接主机并采样指标...") : translate("暂无采样")}</span>
            </div>
          ) : compact ? (
            <MetricCompactSummary snapshot={snapshot} rootPart={rootPart} />
          ) : (
            <div className="metric-details-expand">
              <div>
                <div className="mt-1.5 grid grid-cols-1 gap-1.5 @[300px]:grid-cols-2">
                  <MetricRingGauge
                    label="CPU"
                    percent={snapshot.cpuPercent}
                    color={METRIC_GREEN}
                    headerMeta={
                      snapshot.cpuCoreCount ? translate("{0} 核", { 0: snapshot.cpuCoreCount }) : undefined
                    }
                    legend={[
                      {
                        label: translate("已用"),
                        value: `${snapshot.cpuPercent}%`,
                        color: getMetricRingColor(snapshot.cpuPercent, METRIC_GREEN)
                      },
                      {
                        label: translate("空闲"),
                        value: `${Math.max(0, 100 - snapshot.cpuPercent)}%`,
                        color: METRIC_IDLE
                      }
                    ]}
                  />
                  <MetricRingGauge
                    label={translate("内存")}
                    percent={snapshot.memoryPercent}
                    color={METRIC_RED}
                    segments={memSegments}
                    headerMeta={
                      snapshot.memoryTotalMB !== undefined
                        ? formatMemorySize(snapshot.memoryTotalMB)
                        : undefined
                    }
                    legend={
                      snapshot.memoryTotalMB !== undefined
                        ? [
                            {
                              label: translate("已用"),
                              value: formatMemorySize(snapshot.memoryUsedMB),
                              color: METRIC_RED
                            },
                            {
                              label: translate("缓存"),
                              value: formatMemorySize(snapshot.memoryCachedMB),
                              color: METRIC_AMBER
                            },
                            {
                              label: translate("空闲"),
                              value: formatMemorySize(snapshot.memoryFreeMB),
                              color: METRIC_IDLE
                            }
                          ]
                        : [
                            {
                              label: translate("已用"),
                              value: `${snapshot.memoryPercent}%`,
                              color: METRIC_RED
                            },
                            {
                              label: translate("空闲"),
                              value: `${Math.max(0, 100 - snapshot.memoryPercent)}%`,
                              color: METRIC_IDLE
                            }
                          ]
                    }
                  />
                  <MetricRingGauge
                    label={translate("磁盘")}
                    percent={snapshot.diskPercent}
                    color={METRIC_BLUE}
                    headerMeta={
                      rootPart ? formatStorageSize(rootPart.totalGB) : undefined
                    }
                    legend={
                      rootPart
                        ? [
                            {
                              label: translate("已用"),
                              value: formatStorageSize(rootPart.usedGB),
                              color: getMetricRingColor(snapshot.diskPercent, METRIC_BLUE)
                            },
                            {
                              label: translate("可用"),
                              value: formatStorageSize(
                                Math.max(0, rootPart.totalGB - rootPart.usedGB)
                              ),
                              color: METRIC_IDLE
                            }
                          ]
                        : [
                            {
                              label: translate("已用"),
                              value: `${snapshot.diskPercent}%`,
                              color: getMetricRingColor(snapshot.diskPercent, METRIC_BLUE)
                            },
                            {
                              label: translate("空闲"),
                              value: `${Math.max(0, 100 - snapshot.diskPercent)}%`,
                              color: METRIC_IDLE
                            }
                          ]
                    }
                  />
                  {hasGpu && (
                    <MetricRingGauge
                      label={gpuDevices.length > 1 ? `GPU ×${gpuDevices.length}` : 'GPU'}
                      percent={snapshot.gpuPercent!}
                      color={METRIC_VIOLET}
                      headerMeta={
                        snapshot.gpuTempC !== undefined
                          ? `${snapshot.gpuTempC}°C`
                          : undefined
                      }
                      title={snapshot.gpuName}
                      legend={[
                        {
                          label: translate("算力"),
                          value: `${snapshot.gpuPercent}%`,
                          color: METRIC_VIOLET
                        },
                        {
                          label: translate("显存"),
                          value:
                            snapshot.gpuMemoryUsedMB !== undefined &&
                            snapshot.gpuMemoryTotalMB !== undefined &&
                            snapshot.gpuMemoryTotalMB > 0
                              ? `${formatMemorySize(snapshot.gpuMemoryUsedMB)}/${formatMemorySize(snapshot.gpuMemoryTotalMB)}`
                              : translate("无法采集"),
                          color: METRIC_BLUE
                        }
                      ]}
                    />
                  )}
                </div>

                {cpuCores.length > 0 && (
                  <div className="metric-inset mt-1.5 rounded-lg px-2 py-1.5">
                    <div className="mb-1 ui-metric-label flex flex-wrap items-center justify-between gap-x-2 text-[var(--ink-secondary)]">
                      <span>{translate("CPU 核心 (")}{cpuCores.length})</span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {hiddenCoreCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowAllCores(true)}
                            className="ui-action-label rounded px-1 text-[var(--accent-link)] hover:bg-[var(--bg-hover)]"
                          >{(translate("展开其余") + " ")}{hiddenCoreCount}{(" " + translate("核"))}</button>
                        )}
                        {showAllCores && cpuCores.length > MAX_VISIBLE_CPU_CORES && (
                          <button
                            type="button"
                            onClick={() => setShowAllCores(false)}
                            className="ui-action-label rounded px-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          >{translate("收起")}</button>
                        )}
                        <span className="ui-metric-value font-mono">{(translate("峰值") + " ")}{Math.max(...cpuCores)}%
                        </span>
                      </span>
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(74px,1fr))] gap-1">
                      {visibleCpuCores.map((pct, idx) => (
                        <div
                          key={idx}
                          title={`Core ${idx}: ${pct}%`}
                          className="rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/90 px-1.5 py-0.5 transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)]"
                        >
                          <div className="flex items-center justify-between font-mono">
                            <span className="ui-metric-label text-[var(--ink-secondary)]">C{idx}</span>
                            <span className="ui-metric-value text-[var(--ink-primary)]">{pct}%</span>
                          </div>
                          <div className="mt-0.5 h-[3px] overflow-hidden rounded-full bg-[var(--border-hairline)]">
                            <div
                              className="h-full rounded-full transition-[width] duration-300"
                              style={{
                                width: `${Math.max(pct > 0 ? 6 : 0, pct)}%`,
                                backgroundColor: getMetricRingColor(pct, METRIC_GREEN)
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <MetricTrendChart
                  hostId={host.id}
                  hostAlias={host.alias}
                  snapshot={snapshot}
                />

                {networkInterfaces.length > 0 && (
                  <div className="metric-inset mt-1.5 space-y-0.5 rounded-lg px-2 py-1.5">
                    <div className="ui-metric-label flex flex-wrap items-center justify-between gap-x-2 text-[var(--ink-secondary)]">
                      <span>{translate("网卡与 IP (")}{networkInterfaces.length})</span>
                      {hiddenNetworkInterfaceCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowAllNetworkInterfaces(true)}
                          className="ui-action-label rounded px-1 text-[var(--accent-link)] hover:bg-[var(--bg-hover)]"
                        >{(translate("展开其余") + " ")}{hiddenNetworkInterfaceCount}{(" " + translate("项"))}</button>
                      )}
                      {showAllNetworkInterfaces &&
                        networkInterfaces.length > MAX_VISIBLE_NETWORK_INTERFACES && (
                          <button
                            type="button"
                            onClick={() => setShowAllNetworkInterfaces(false)}
                            className="ui-action-label rounded px-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          >{translate("收起")}</button>
                        )}
                    </div>
                    {visibleNetworkInterfaces.map((nic) => (
                      <div
                        key={nic.name}
                        className="flex w-full items-center gap-2 font-mono tabular-nums"
                      >
                        <span className="ui-field-label w-16 shrink-0 truncate text-left text-[var(--ink-secondary)]">
                          {nic.name}
                        </span>
                        <CopyButton
                          value={nic.addresses.join('\n')}
                          title={translate("点击复制 {0} 的 IP 地址：{1}", { 0: nic.name, 1: nic.addresses.join(', ') })}
                          className="flex min-w-0 flex-1 items-center justify-end gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                        >
                          <span className="ui-field-value min-w-0 truncate text-right text-[var(--ink-primary)]">
                            {nic.addresses.join(' · ')}
                          </span>
                        </CopyButton>
                      </div>
                    ))}
                  </div>
                )}

                {hasGpu && (
                  <div className="metric-inset mt-1.5 space-y-1.5 rounded-lg px-2 py-1.5">
                    <div className="ui-metric-label flex flex-wrap items-center justify-between gap-x-2 text-[var(--ink-secondary)]">
                      <span
                        className="min-w-0 truncate font-medium text-[var(--ink-primary)]"
                        title={snapshot.gpuName}
                      >
                        {snapshot.gpuName ?? 'GPU'}
                      </span>
                      {snapshot.gpuMemoryUsedMB !== undefined &&
                        snapshot.gpuMemoryTotalMB !== undefined &&
                        snapshot.gpuMemoryTotalMB > 0 && (
                          <span className="shrink-0 font-mono">{translate("显存")}{' '}
                            <span className="ui-metric-value text-[var(--ink-primary)]">
                              {formatMemorySize(snapshot.gpuMemoryUsedMB)}/
                              {formatMemorySize(snapshot.gpuMemoryTotalMB)}
                            </span>
                          </span>
                        )}
                    </div>
                    {gpuDevices.map((device) => {
                      const utilPct = device.utilizationPercent
                      const utilWidth =
                        utilPct === null ? 0 : Math.max(utilPct > 0 ? 4 : 0, utilPct)
                      const memoryUsedMB = device.memoryUsedMB
                      const memoryTotalMB = device.memoryTotalMB
                      const hasMemory =
                        memoryUsedMB !== null &&
                        memoryTotalMB !== null &&
                        memoryTotalMB > 0
                      const memPct = hasMemory
                        ? device.memoryPercent ??
                          Math.round((memoryUsedMB / memoryTotalMB) * 100)
                        : 0
                      const memWidth = Math.max(memPct > 0 ? 4 : 0, memPct)
                      const deviceMeta = [
                        device.temperatureC !== undefined
                          ? `${device.temperatureC}°C`
                          : null,
                        device.powerW !== undefined
                          ? device.powerLimitW !== undefined
                            ? `${device.powerW}/${device.powerLimitW}W`
                            : `${device.powerW}W`
                          : null,
                        device.fanPercent !== undefined
                          ? translate("风扇 {0}%", { 0: device.fanPercent })
                          : null
                      ].filter((item): item is string => Boolean(item))
                      const deviceTitle = [
                        `#${device.index} ${device.name || 'GPU'}`,
                        device.driver ? translate("驱动 {0}", { 0: device.driver }) : null,
                        ...deviceMeta
                      ]
                        .filter(Boolean)
                        .join(' · ')
                      return (
                        <div
                          key={device.index}
                          className={
                            gpuDevices.length > 1
                              ? 'space-y-1 border-t border-[var(--border-hairline)]/60 pt-1.5 first:border-t-0 first:pt-0'
                              : 'space-y-1'
                          }
                        >
                          <div className="ui-metadata flex flex-wrap items-center justify-between gap-x-2">
                            <span
                              className="min-w-0 truncate font-mono text-[var(--ink-secondary)]"
                              title={deviceTitle}
                            >
                              {gpuDevices.length > 1
                                ? `#${device.index} ${device.name || 'GPU'}`
                                : device.driver
                                  ? translate("驱动 {0}", { 0: device.driver })
                                  : `GPU #${device.index}`}
                            </span>
                            {deviceMeta.length > 0 && (
                              <span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[var(--ink-secondary)]">
                                {deviceMeta.map((item) => (
                                  <span key={item}>{item}</span>
                                ))}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 font-mono ui-metric-value">
                            <span className="ui-metric-label min-w-7 shrink-0 font-sans text-[var(--ink-secondary)]">{translate("算力")}</span>
                            <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                              <div
                                className="h-full rounded-full transition-[width] duration-300"
                                style={{
                                  width: `${utilWidth}%`,
                                  backgroundColor: getMetricRingColor(
                                    utilPct ?? 0,
                                    METRIC_VIOLET
                                  )
                                }}
                              />
                            </div>
                            <span className="w-9 shrink-0 text-right text-[var(--ink-primary)]">
                              {utilPct === null ? '--' : `${utilPct}%`}
                            </span>
                          </div>
                          {hasMemory ? (
                            <div className="flex items-center gap-1.5 font-mono ui-metric-value">
                              <span className="ui-metric-label min-w-7 shrink-0 font-sans text-[var(--ink-secondary)]">{translate("显存")}</span>
                              <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                                <div
                                  className="h-full rounded-full transition-[width] duration-300"
                                  style={{
                                    width: `${memWidth}%`,
                                    backgroundColor: getMetricRingColor(memPct, METRIC_BLUE)
                                  }}
                                />
                              </div>
                              <span className="shrink-0 text-right text-[var(--ink-primary)]">
                                {formatMemorySize(memoryUsedMB)}/
                                {formatMemorySize(memoryTotalMB)}
                              </span>
                              <span className="min-w-7 shrink-0 text-right text-[var(--ink-secondary)]">
                                {memPct}%
                              </span>
                            </div>
                          ) : (
                            <div
                              title={translate("nvidia-smi 未提供显存总量/占用量（部分统一内存设备如 GB10 不支持该字段）")}
                              className="flex items-center justify-between gap-2 ui-metric-label"
                            >
                              <span className="shrink-0 font-sans text-[var(--ink-secondary)]">{translate("显存")}</span>
                              <span className="shrink-0 ui-status-label text-[var(--ink-secondary)]">{translate("无法采集")}</span>
                            </div>
                          )}
                          {device.processes.length > 0 && (
                            <div className="space-y-0.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/85 px-1.5 py-1">
                              <div className="ui-metric-label text-[var(--ink-secondary)]">{(translate("进程显存占用 Top") + " ")}{device.processes.length}
                              </div>
                              {device.processes.map((proc) => (
                                <div
                                  key={`${device.index}:${proc.pid}`}
                                  title={`${proc.name} · PID ${proc.pid} · ${formatMemorySize(proc.memoryMB)}`}
                                  className="-mx-1 flex items-baseline gap-1.5 rounded-md px-1 font-mono ui-field-value tabular-nums transition-colors hover:bg-[var(--bg-hover)]"
                                >
                                  <span className="min-w-0 flex-1 truncate text-[var(--ink-primary)]">
                                    {proc.name}
                                  </span>
                                  <span className="shrink-0 ui-metadata text-[var(--ink-secondary)]">
                                    {proc.pid}
                                  </span>
                                  <span className="ui-metric-value min-w-10 shrink-0 text-right text-[var(--ink-primary)]">
                                    {formatMemorySize(proc.memoryMB)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {(snapshot.diskReadMBps !== undefined ||
                  snapshot.diskWriteMBps !== undefined ||
                  (snapshot.diskPartitions &&
                    snapshot.diskPartitions.length > 0)) && (
                  <div className="metric-inset mt-1.5 space-y-1 rounded-lg px-2 py-1.5">
                    <div className="ui-metric-label flex flex-wrap items-center justify-between gap-x-2 text-[var(--ink-secondary)]">
                      <span>{translate("磁盘分区")}{snapshot.diskPartitions?.length
                          ? ` (${snapshot.diskPartitions.length})`
                          : ''}
                      </span>
                      {(snapshot.diskReadMBps !== undefined ||
                        snapshot.diskWriteMBps !== undefined) && (
                        <span className="flex items-center gap-2 font-mono ui-metric-value text-[var(--ink-primary)]">
                          <span>
                            <span style={{ color: METRIC_GREEN }}>{(translate("读") + " ")}</span>
                            {formatThroughput(snapshot.diskReadMBps)}
                          </span>
                          <span>
                            <span style={{ color: METRIC_RED }}>{(translate("写") + " ")}</span>
                            {formatThroughput(snapshot.diskWriteMBps)}
                          </span>
                        </span>
                      )}
                    </div>
                    {snapshot.diskPartitions?.map((partition) => (
                      <div
                        key={`${partition.device ?? ''}:${partition.mount}`}
                        className="flex w-full items-center gap-1.5 font-mono ui-metric-value"
                      >
                        <CopyButton
                          value={partition.mount}
                          title={translate("点击复制分区地址：{0}{1}", { 0: partition.mount, 1: partition.device ? translate("（{0}）", { 0: partition.device }) : '' })}
                          className="flex w-24 min-w-0 items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                        >
                          <span className="ui-metric-label min-w-0 flex-1 truncate text-left text-[var(--ink-primary)]">
                            {partition.mount}
                          </span>
                        </CopyButton>
                        <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(
                                partition.percent > 0 ? 4 : 0,
                                partition.percent
                              )}%`,
                              backgroundColor: getMetricRingColor(
                                partition.percent,
                                METRIC_BLUE
                              )
                            }}
                          />
                        </div>
                        <span className="shrink-0 ui-metric-value text-[var(--ink-secondary)]">
                          {formatStorageSize(partition.usedGB)}/
                          {formatStorageSize(partition.totalGB)}
                        </span>
                        <span className="min-w-7 shrink-0 text-right text-[var(--ink-primary)]">
                          {partition.percent}%
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  )
})
