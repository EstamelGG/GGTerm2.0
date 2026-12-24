import { translate } from './i18n'
import { errorMessage } from './error-message'
import type { TestConnectionHopInput } from './ipc'

export type SshFailureCode =
  | 'auth_failed'
  | 'host_key_failed'
  | 'permission_denied'
  | 'connection_refused'
  | 'timeout'
  | 'dns_failed'
  | 'network_unreachable'
  | 'remote_path_not_found'
  | 'config_invalid'
  | 'hop_missing'
  | 'operation_failed'
  | 'unknown'

export type SshFailureStage =
  | 'config'
  | 'hop_connect'
  | 'hop_forward'
  | 'target_forward'
  | 'target_connect'
  | 'operation'

export interface SshFailureDetail {
  code: SshFailureCode
  stage: SshFailureStage
  reason: string
  retryable: boolean
  hopIndex?: number
  hopCount?: number
  hopAlias?: string
  fromAlias?: string
  hostAlias?: string
  endpoint?: string
  username?: string
  rawMessage?: string
}

export interface SshSecretOverride {
  hostId: string
  username?: string
  password: string
}

export function applySshSecretToHop(
  hop: TestConnectionHopInput,
  hostId: string | undefined,
  override?: SshSecretOverride
): TestConnectionHopInput {
  if (!override || !hostId || override.hostId !== hostId) return hop
  return {
    ...hop,
    ...(override.username?.trim() ? { username: override.username.trim() } : {}),
    authMethod: 'password',
    password: override.password
  }
}

const AUTH_FAILURE_PATTERN =
  /all configured authentication methods failed|authentication failed|auth(?:entication)? fail|unable to authenticate|no supported authentication|permission denied \(publickey|认证失败|认证.*失败|密码错误|私钥.*错误/i
const HOST_KEY_FAILURE_PATTERN =
  /host key verification failed|hostkey|host key.*mismatch|remote host identification has changed|fingerprint.*mismatch|主机密钥校验失败/i
const TIMEOUT_PATTERN = /etimedout|timed out|timeout|连接超时/i
const DNS_PATTERN = /enotfound|getaddrinfo|name or service not known|could not resolve hostname|域名解析失败/i
const NETWORK_UNREACHABLE_PATTERN =
  /ehostunreach|enetunreach|network is unreachable|host is unreachable|no route to host|网络不可达|不可达/i
const CONNECTION_REFUSED_PATTERN = /econnrefused|connection refused|连接被拒绝/i
const PERMISSION_DENIED_PATTERN = /permission denied|eacces|权限不足|无权限/i
const PATH_NOT_FOUND_PATTERN = /no such file|enoent|远程路径不存在/i
const RETRYABLE_PATTERN =
  /timeout|timed out|连接超时|etimedout|econnreset|econnaborted|ehostunreach|enetunreach|connection lost|handshake|reset by peer|不可达/i

export function classifySshError(error: unknown): Pick<
  SshFailureDetail,
  'code' | 'reason' | 'retryable' | 'rawMessage'
> {
  const raw = errorMessage(error).trim()
  const rawMessage = raw ? raw.slice(0, 300) : undefined
  if (!raw) {
    return {
      code: 'unknown',
      reason: translate("连接失败"),
      retryable: false
    }
  }
  if (HOST_KEY_FAILURE_PATTERN.test(raw)) {
    return {
      code: 'host_key_failed',
      reason: translate("主机密钥校验失败"),
      retryable: false,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (AUTH_FAILURE_PATTERN.test(raw)) {
    return {
      code: 'auth_failed',
      reason: translate("认证失败"),
      retryable: false,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (CONNECTION_REFUSED_PATTERN.test(raw)) {
    return {
      code: 'connection_refused',
      reason: translate("连接被拒绝"),
      retryable: false,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (TIMEOUT_PATTERN.test(raw)) {
    return {
      code: 'timeout',
      reason: translate("连接超时"),
      retryable: true,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (DNS_PATTERN.test(raw)) {
    return {
      code: 'dns_failed',
      reason: translate("域名解析失败"),
      retryable: false,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (NETWORK_UNREACHABLE_PATTERN.test(raw)) {
    return {
      code: 'network_unreachable',
      reason: translate("网络不可达"),
      retryable: true,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (PERMISSION_DENIED_PATTERN.test(raw)) {
    return {
      code: 'permission_denied',
      reason: translate("权限不足"),
      retryable: false,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  if (PATH_NOT_FOUND_PATTERN.test(raw)) {
    return {
      code: 'remote_path_not_found',
      reason: translate("远程路径不存在"),
      retryable: false,
      ...(rawMessage ? { rawMessage } : {})
    }
  }
  return {
    code: 'unknown',
    reason: raw.length > 160 ? `${raw.slice(0, 160)}...` : raw,
    retryable: RETRYABLE_PATTERN.test(raw),
    ...(rawMessage ? { rawMessage } : {})
  }
}

export function createSshFailure(input: {
  error?: unknown
  code?: SshFailureCode
  reason?: string
  retryable?: boolean
  stage: SshFailureStage
  hopIndex?: number
  hopCount?: number
  hopAlias?: string
  fromAlias?: string
  hostAlias?: string
  endpoint?: string
  username?: string
}): SshFailureDetail {
  const classified = input.error !== undefined ? classifySshError(input.error) : null
  const code = input.code ?? classified?.code ?? 'unknown'
  const reason = input.reason ?? classified?.reason ?? translate("连接失败")
  const retryable =
    input.retryable ??
    classified?.retryable ??
    (code === 'timeout' || code === 'network_unreachable')
  return {
    code,
    stage: input.stage,
    reason,
    retryable,
    ...(input.hopIndex !== undefined ? { hopIndex: input.hopIndex } : {}),
    ...(input.hopCount !== undefined ? { hopCount: input.hopCount } : {}),
    ...(input.hopAlias ? { hopAlias: input.hopAlias } : {}),
    ...(input.fromAlias ? { fromAlias: input.fromAlias } : {}),
    ...(input.hostAlias ? { hostAlias: input.hostAlias } : {}),
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    ...(input.username ? { username: input.username } : {}),
    ...(classified?.rawMessage ? { rawMessage: classified.rawMessage } : {})
  }
}

function endpointLabel(failure: SshFailureDetail): string {
  if (!failure.endpoint) return ''
  const target = failure.username
    ? `${failure.username}@${failure.endpoint}`
    : failure.endpoint
  return translate("（{0}）", { 0: target })
}

function hopLabel(failure: SshFailureDetail): string {
  return failure.hopIndex !== undefined ? ` ${failure.hopIndex + 1}` : ''
}

export function formatSshFailure(failure: SshFailureDetail): string {
  const hop = hopLabel(failure)
  const endpoint = endpointLabel(failure)
  switch (failure.stage) {
    case 'config':
      if (failure.hopAlias) {
        return translate("跳板{0}「{1}」配置错误：{2}", { 0: hop, 1: failure.hopAlias, 2: failure.reason })
      }
      if (failure.hostAlias) {
        return translate("目标主机「{0}」配置错误：{1}", { 0: failure.hostAlias, 1: failure.reason })
      }
      return failure.reason
    case 'hop_connect':
      return translate("跳板{0}「{1}」{2}{3}", { 0: hop, 1: failure.hopAlias ?? translate("未知跳板"), 2: endpoint, 3: failure.reason })
    case 'hop_forward':
      return translate("跳板「{0}」无法转发到跳板{1}「{2}」{3}：{4}", { 0: failure.fromAlias ?? translate("上一跳"), 1: hop, 2: failure.hopAlias ?? translate("未知跳板"), 3: endpoint, 4: failure.reason })
    case 'target_forward':
      return translate("跳板「{0}」无法转发到目标主机「{1}」{2}：{3}", { 0: failure.fromAlias ?? translate("上一跳"), 1: failure.hostAlias ?? translate("目标主机"), 2: endpoint, 3: failure.reason })
    case 'target_connect':
      return translate("目标主机「{0}」{1}{2}", { 0: failure.hostAlias ?? translate("目标主机"), 1: endpoint, 2: failure.reason })
    case 'operation':
      return failure.reason
  }
}

export class SshConnectionError extends Error {
  readonly failure: SshFailureDetail

  constructor(failure: SshFailureDetail) {
    super(formatSshFailure(failure))
    this.name = 'SshConnectionError'
    this.failure = failure
  }
}

export function getSshFailure(error: unknown): SshFailureDetail | undefined {
  if (error instanceof SshConnectionError) return error.failure
  if (error && typeof error === 'object' && 'failure' in error) {
    const failure = (error as { failure?: unknown }).failure
    if (
      failure &&
      typeof failure === 'object' &&
      'stage' in failure &&
      'reason' in failure
    ) {
      return failure as SshFailureDetail
    }
  }
  return undefined
}
