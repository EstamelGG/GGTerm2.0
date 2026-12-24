import { translate } from './i18n'
import type {
  TestConnectionHopInput,
  TestConnectionStepResult,
  TestHostConnectionInput,
  TestHostConnectionResult
} from './ipc'
import { createSshFailure, formatSshFailure } from './ssh-errors'

export interface SimulatedTestOptions {
  /** Base delay in ms per hop step (keeps preview tests visibly progressive). */
  delayBaseMs?: number
  /** Extra delay per hop index. */
  delayStepMs?: number
}

/** Deterministic connection-test simulator used by the browser preview bridge. */
export async function runSimulatedConnectionTest(
  input: TestHostConnectionInput,
  options: SimulatedTestOptions = {}
): Promise<TestHostConnectionResult> {
  const delayBase = options.delayBaseMs ?? 140
  const delayStep = options.delayStepMs ?? 60
  const hops = input.hops ?? []
  const chain: Array<{ role: 'hop' | 'target'; hop: TestConnectionHopInput }> = [
    ...hops.map((hop) => ({ role: 'hop' as const, hop })),
    { role: 'target' as const, hop: input.target }
  ]
  const steps: TestConnectionStepResult[] = []

  const fail = (
    index: number,
    role: 'hop' | 'target',
    hop: TestConnectionHopInput,
    endpoint: string,
    error: string,
    latencyMs = 0
  ): TestHostConnectionResult => {
    const isTimeout = error === '连接超时' || error === translate("连接超时")
    const isMissingCredential = error === '未填密码' || error === translate("未填密码")
    const failure = createSshFailure({
      code: isTimeout ? 'timeout' : isMissingCredential ? 'auth_failed' : 'config_invalid',
      reason: error,
      retryable: isTimeout,
      stage: isMissingCredential
        ? 'config'
        : role === 'hop'
          ? 'hop_connect'
          : 'target_connect',
      ...(role === 'hop'
        ? { hopIndex: index, hopCount: hops.length, hopAlias: hop.alias }
        : { hostAlias: hop.alias }),
      endpoint,
      username: hop.username
    })
    steps.push({
      index,
      role,
      alias: hop.alias,
      endpoint,
      username: hop.username,
      ok: false,
      latencyMs,
      error: failure.reason,
      failure
    })
    return {
      ok: false,
      totalMs: steps.reduce((sum, s) => sum + s.latencyMs, 0),
      steps,
      summary: formatSshFailure(failure),
      failure,
      isSimulated: true
    }
  }

  for (let i = 0; i < chain.length; i++) {
    const { role, hop } = chain[i]!
    const endpoint = `${hop.hostname.trim() || translate("未填")}:${hop.port || 22}`
    if (delayBase > 0) {
      await new Promise((r) => setTimeout(r, delayBase + i * delayStep))
    }

    if (!hop.hostname.trim()) {
      return fail(i, role, hop, endpoint, translate("地址为空"))
    }
    if (!Number.isInteger(hop.port) || hop.port < 1 || hop.port > 65535) {
      return fail(i, role, hop, endpoint, translate("端口无效"))
    }
    if (!hop.username.trim()) {
      return fail(i, role, hop, endpoint, translate("用户名为空"))
    }
    if (hop.hostname.trim() === '0.0.0.0' || hop.hostname.includes('timeout')) {
      return fail(i, role, hop, endpoint, translate("连接超时"), 1200)
    }
    if (hop.authMethod === 'password' && !hop.password) {
      return fail(i, role, hop, endpoint, translate("未填密码"), 42)
    }

    const latencyMs = 11 + ((hop.hostname.length * 7 + hop.username.length * 3 + i * 13) % 26)
    steps.push({
      index: i,
      role,
      alias: hop.alias,
      endpoint,
      username: hop.username,
      ok: true,
      latencyMs
    })
  }

  const totalMs = steps.reduce((sum, s) => sum + s.latencyMs, 0)
  return {
    ok: true,
    totalMs,
    steps,
    summary: translate("模拟连通 · {0}ms", { 0: totalMs }),
    isSimulated: true
  }
}
