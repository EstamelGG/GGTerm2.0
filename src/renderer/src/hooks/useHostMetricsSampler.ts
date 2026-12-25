import { translate } from '@shared/i18n'
import { useCallback, useRef, useState } from 'react'
import type { HostMetricSnapshot } from '@shared/types'
import type { GGTermBridgeAPI, HostMetricsSampleResult } from '@shared/ipc'
import { HOST_METRICS_POLL_INTERVAL_MS } from '@shared/metrics'
import {
  canAttemptHostMetricsSample,
  recordHostMetricsFailure,
  type HostMetricsBackoffState
} from '../utils/metrics-poll-backoff'

export interface HostMetricsSampleOptions {
  manual?: boolean
  force?: boolean
  compact?: boolean
}

type HostMetricsBridge = Pick<
  GGTermBridgeAPI,
  'sampleHostMetrics' | 'clearHostMetrics'
>

interface InflightHostMetricsSample {
  compact: boolean
  promise: Promise<HostMetricsSampleResult>
}

export function useHostMetricsSampler(bridge: HostMetricsBridge) {
  const [snapshots, setSnapshots] = useState<Record<string, HostMetricSnapshot>>({})
  const [samplingHostIds, setSamplingHostIds] = useState<Set<string>>(() => new Set())
  const [errorsByHost, setErrorsByHost] = useState<Record<string, string>>({})
  const samplingHostIdsRef = useRef<Set<string>>(new Set())
  const inflightRef = useRef<Map<string, InflightHostMetricsSample>>(new Map())
  const requestedCompactRef = useRef<Map<string, boolean>>(new Map())
  const generationRef = useRef<Map<string, number>>(new Map())
  const backoffRef = useRef<Map<string, HostMetricsBackoffState>>(new Map())
  const lastSampleAtRef = useRef<Map<string, number>>(new Map())

  const replaceSnapshots = useCallback(
    (next: Record<string, HostMetricSnapshot>) => setSnapshots(next),
    []
  )

  const clearHost = useCallback(
    (hostId: string) => {
      generationRef.current.set(hostId, (generationRef.current.get(hostId) ?? 0) + 1)
      backoffRef.current.delete(hostId)
      lastSampleAtRef.current.delete(hostId)
      requestedCompactRef.current.delete(hostId)
      samplingHostIdsRef.current.delete(hostId)
      inflightRef.current.delete(hostId)
      setSamplingHostIds((previous) => {
        if (!previous.has(hostId)) return previous
        const next = new Set(previous)
        next.delete(hostId)
        return next
      })
      setErrorsByHost((previous) => {
        if (!(hostId in previous)) return previous
        const next = { ...previous }
        delete next[hostId]
        return next
      })
      setSnapshots((previous) => {
        if (!(hostId in previous)) return previous
        const next = { ...previous }
        delete next[hostId]
        return next
      })
      try {
        if (typeof bridge.clearHostMetrics === 'function') {
          void bridge.clearHostMetrics(hostId).catch(() => {})
        }
      } catch {}
    },
    [bridge]
  )

  const sampleHost = useCallback(
    (hostId: string, options: HostMetricsSampleOptions = {}): Promise<HostMetricsSampleResult> => {
      const compact = options.compact === true
      requestedCompactRef.current.set(hostId, compact)
      const start = (): Promise<HostMetricsSampleResult> => {
        const existing = inflightRef.current.get(hostId)
        if (existing) {
          if (existing.compact === compact) return existing.promise
          return existing.promise.catch(() => undefined).then(start)
        }

        const now = Date.now()
        if (!options.manual && !options.force) {
          const lastSampleAt = lastSampleAtRef.current.get(hostId) ?? 0
          if (now - lastSampleAt < HOST_METRICS_POLL_INTERVAL_MS - 250) {
            return Promise.resolve({ ok: false, error: translate("未到采样时间") })
          }
        }
        if (
          !canAttemptHostMetricsSample(backoffRef.current.get(hostId), now, {
            manual: options.manual
          })
        ) {
          return Promise.resolve({ ok: false, error: translate("采样退避中") })
        }

        const generation = generationRef.current.get(hostId) ?? 0
        lastSampleAtRef.current.set(hostId, now)
        samplingHostIdsRef.current.add(hostId)
        setSamplingHostIds(new Set(samplingHostIdsRef.current))

        let task: Promise<HostMetricsSampleResult> | null = null
        const promise = (async (): Promise<HostMetricsSampleResult> => {
          try {
            const result = await bridge.sampleHostMetrics(
              hostId,
              compact ? { compact: true } : undefined
            )
            if ((generationRef.current.get(hostId) ?? 0) !== generation) {
              return result
            }
            if (requestedCompactRef.current.get(hostId) !== compact) {
              return result
            }
            if (result.ok && result.snapshot) {
              backoffRef.current.delete(hostId)
              setSnapshots((previous) => ({
                ...previous,
                [hostId]: result.snapshot!
              }))
            } else {
              backoffRef.current.set(
                hostId,
                recordHostMetricsFailure(
                  backoffRef.current.get(hostId),
                  Date.now()
                )
              )
            }
            setErrorsByHost((previous) => {
              if (result.ok) {
                if (!(hostId in previous)) return previous
                const next = { ...previous }
                delete next[hostId]
                return next
              }
              return { ...previous, [hostId]: result.error || translate("采样失败") }
            })
            return result
          } catch (error) {
            if ((generationRef.current.get(hostId) ?? 0) !== generation) {
              return { ok: false, error: error instanceof Error ? error.message : translate("采样失败") }
            }
            const message = error instanceof Error ? error.message : translate("采样失败")
            if (requestedCompactRef.current.get(hostId) !== compact) {
              return { ok: false, error: message }
            }
            backoffRef.current.set(
              hostId,
              recordHostMetricsFailure(backoffRef.current.get(hostId), Date.now())
            )
            setErrorsByHost((previous) => ({ ...previous, [hostId]: message }))
            return { ok: false, error: message }
          } finally {
            if (
              task &&
              inflightRef.current.get(hostId)?.promise === task &&
              (generationRef.current.get(hostId) ?? 0) === generation
            ) {
              inflightRef.current.delete(hostId)
              samplingHostIdsRef.current.delete(hostId)
              setSamplingHostIds(new Set(samplingHostIdsRef.current))
            }
          }
        })()

        task = promise
        inflightRef.current.set(hostId, { compact, promise })
        return promise
      }
      return start()
    },
    [bridge]
  )

  return {
    snapshots,
    samplingHostIds,
    errorsByHost,
    replaceSnapshots,
    sampleHost,
    clearHost
  }
}
