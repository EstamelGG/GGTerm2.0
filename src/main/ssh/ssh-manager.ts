import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client, type ConnectConfig } from 'ssh2'
import type { Duplex } from 'node:stream'
import { buildTestHopFromHost, resolveHostConnectionTarget } from '@shared/host-utils'
import { runSimulatedConnectionTest } from '@shared/connection-test-sim'
import type {
  TestConnectionHopInput,
  TestConnectionStepResult,
  TestHostConnectionInput,
  TestHostConnectionResult
} from '@shared/ipc'
import type { HostRecord } from '@shared/types'

export interface SshExecOptions {
  timeoutMs?: number
  addressId?: string
  accountId?: string
  jumpChainId?: string
  /** All hosts available for resolving jump-chain hop records. */
  allHosts?: HostRecord[]
}

function expandHomePath(filePath: string): string {
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2))
  }
  return filePath
}

export interface SshExecResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  durationMs: number
  error?: string
}

/**
 * Manages ssh2 connections in the Electron main process.
 * Phase 2 expands this scaffold with connection pooling, keepalive, jump hosts, and SFTP.
 */
export class SshManager {
  private readonly activeClients = new Map<string, Client>()

  async execCommand(
    host: HostRecord,
    command: string,
    timeoutOrOptions: number | SshExecOptions = 15000
  ): Promise<SshExecResult> {
    const opts: SshExecOptions =
      typeof timeoutOrOptions === 'number' ? { timeoutMs: timeoutOrOptions } : timeoutOrOptions
    const timeoutMs = opts.timeoutMs ?? 15000
    const started = Date.now()
    if (host.isSample) {
      return {
        ok: false,
        stdout: '',
        stderr: 'Sample host is for interface preview only. Configure a real SSH host in 主机资产 to run commands.',
        exitCode: 1,
        durationMs: Date.now() - started,
        error: 'SAMPLE_HOST'
      }
    }

    const { address, account, jumpChain } = resolveHostConnectionTarget(host, {
      addressId: opts.addressId,
      accountId: opts.accountId,
      jumpChainId: opts.jumpChainId
    })

    const allHostsMap = new Map((opts.allHosts ?? []).map((h) => [h.id, h]))
    const hopInputs: TestConnectionHopInput[] = jumpChain
      ? jumpChain.hopHostIds
          .map((id) => allHostsMap.get(id))
          .filter((h): h is HostRecord => Boolean(h))
          .map((h) => buildTestHopFromHost(h))
      : []
    const targetInput = buildTestHopFromHost(host, { address, account })
    const chain: Array<{ role: 'hop' | 'target'; hop: TestConnectionHopInput }> = [
      ...hopInputs.map((hop) => ({ role: 'hop' as const, hop })),
      { role: 'target' as const, hop: targetInput }
    ]

    const openedClients: Client[] = []
    const cleanupChain = () => {
      for (let i = openedClients.length - 1; i >= 0; i--) {
        openedClients[i]!.end()
      }
      openedClients.length = 0
    }

    let prevClient: Client | null = null
    let targetClient: Client | null = null
    const connectTimeout = Math.min(8000, timeoutMs)
    for (let i = 0; i < chain.length; i++) {
      const { hop } = chain[i]!
      let tunnelSock: Duplex | undefined
      if (prevClient) {
        try {
          tunnelSock = await this.forwardHop(prevClient, hop.hostname.trim(), hop.port)
        } catch (err) {
          cleanupChain()
          const msg = this.formatSshError(err)
          return {
            ok: false,
            stdout: '',
            stderr: msg,
            exitCode: null,
            durationMs: Date.now() - started,
            error: msg
          }
        }
      }
      const built = this.buildConnectConfig(hop, connectTimeout, tunnelSock)
      if (!built.config) {
        cleanupChain()
        const msg = built.error ?? 'Invalid SSH connection config'
        return {
          ok: false,
          stdout: '',
          stderr: msg,
          exitCode: null,
          durationMs: Date.now() - started,
          error: msg
        }
      }
      try {
        const nextClient = await this.connectClient(built.config, connectTimeout)
        openedClients.push(nextClient)
        prevClient = nextClient
        if (i === chain.length - 1) targetClient = nextClient
      } catch (err) {
        cleanupChain()
        const msg = this.formatSshError(err)
        return {
          ok: false,
          stdout: '',
          stderr: msg,
          exitCode: null,
          durationMs: Date.now() - started,
          error: msg
        }
      }
    }
    if (!targetClient) {
      cleanupChain()
      return {
        ok: false,
        stdout: '',
        stderr: 'No target client available',
        exitCode: null,
        durationMs: Date.now() - started,
        error: 'NO_TARGET_CLIENT'
      }
    }

    const client = targetClient
    const remainingTimeout = Math.max(1000, timeoutMs - (Date.now() - started))

    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false

      const finish = (result: SshExecResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.activeClients.delete(host.id)
        cleanupChain()
        resolve(result)
      }

      const timer = setTimeout(() => {
        finish({
          ok: false,
          stdout,
          stderr,
          exitCode: null,
          durationMs: Date.now() - started,
          error: `SSH command timed out after ${timeoutMs}ms`
        })
      }, remainingTimeout)

      client
        .on('error', (err) => {
          finish({
            ok: false,
            stdout,
            stderr: err.message,
            exitCode: null,
            durationMs: Date.now() - started,
            error: err.message
          })
        })
      this.activeClients.set(host.id, client)
      client.exec(command, (err, stream) => {
        if (err) {
          finish({
            ok: false,
            stdout,
            stderr: err.message,
            exitCode: null,
            durationMs: Date.now() - started,
            error: err.message
          })
          return
        }

        stream
          .on('close', (code: number | null) => {
            finish({
              ok: code === 0,
              stdout,
              stderr,
              exitCode: code,
              durationMs: Date.now() - started
            })
          })
          .on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8')
          })
          .stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString('utf8')
          })
      })
    })
  }

  private buildConnectConfig(
    hop: TestConnectionHopInput,
    timeoutMs: number,
    sock?: Duplex
  ): { config?: ConnectConfig; error?: string } {
    if (!hop.hostname.trim()) {
      return { error: '地址为空' }
    }
    if (!Number.isInteger(hop.port) || hop.port < 1 || hop.port > 65535) {
      return { error: '端口无效' }
    }
    if (!hop.username.trim()) {
      return { error: '用户名为空' }
    }

    const config: ConnectConfig = {
      host: hop.hostname.trim(),
      port: hop.port,
      username: hop.username.trim(),
      readyTimeout: timeoutMs,
      ...(sock ? { sock } : {})
    }

    if (hop.authMethod === 'password') {
      config.password = hop.password ?? ''
    } else if (hop.privateKeyPath?.trim()) {
      try {
        config.privateKey = fs.readFileSync(expandHomePath(hop.privateKeyPath.trim()))
      } catch {
        return { error: '私钥读取失败' }
      }
    } else {
      const defaultKey = path.join(os.homedir(), '.ssh', 'id_ed25519')
      if (fs.existsSync(defaultKey)) {
        try {
          config.privateKey = fs.readFileSync(defaultKey)
        } catch {
          return { error: '私钥读取失败' }
        }
      } else {
        return { error: '未指定私钥' }
      }
    }

    return { config }
  }

  private connectClient(config: ConnectConfig, timeoutMs: number): Promise<Client> {
    return new Promise((resolve, reject) => {
      const client = new Client()
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        client.end()
        reject(new Error('连接超时'))
      }, timeoutMs)

      client
        .on('ready', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(client)
        })
        .on('error', (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          client.end()
          reject(err)
        })
        .connect(config)
    })
  }

  private forwardHop(client: Client, dstHost: string, dstPort: number): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      client.forwardOut('127.0.0.1', 0, dstHost, dstPort, (err, stream) => {
        if (err) {
          reject(err)
          return
        }
        resolve(stream)
      })
    })
  }

  private formatSshError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err)
    const lower = raw.toLowerCase()
    if (lower.includes('all configured authentication methods failed')) return '认证失败'
    if (lower.includes('econnrefused')) return '连接被拒绝'
    if (lower.includes('etimedout') || lower.includes('timed out') || raw === '连接超时') {
      return '连接超时'
    }
    if (lower.includes('enotfound')) return '域名解析失败'
    if (lower.includes('ehostunreach') || lower.includes('enetunreach')) return '网络不可达'
    return raw.length > 36 ? `${raw.slice(0, 36)}...` : raw
  }

  async testConnection(input: TestHostConnectionInput): Promise<TestHostConnectionResult> {
    const startedAt = Date.now()
    const timeoutMs = input.timeoutMs ?? 6000
    const hops = input.hops ?? []
    const chain: Array<{ role: 'hop' | 'target'; hop: TestConnectionHopInput }> = [
      ...hops.map((hop) => ({ role: 'hop' as const, hop })),
      { role: 'target' as const, hop: input.target }
    ]

    const hasSample = chain.some((item) => item.hop.isSample)
    if (hasSample) {
      return runSimulatedConnectionTest(input, { delayBaseMs: 90, delayStepMs: 45 })
    }

    const openedClients: Client[] = []
    const steps: TestConnectionStepResult[] = []

    try {
      let prevClient: Client | null = null
      for (let i = 0; i < chain.length; i++) {
        const { role, hop } = chain[i]!
        const stepStart = Date.now()
        const endpoint = `${hop.hostname.trim() || '未填'}:${hop.port}`

        let tunnelSock: Duplex | undefined
        if (prevClient) {
          try {
            tunnelSock = await this.forwardHop(prevClient, hop.hostname.trim(), hop.port)
          } catch (err) {
            const msg = this.formatSshError(err)
            steps.push({
              index: i,
              role,
              alias: hop.alias,
              endpoint,
              username: hop.username,
              ok: false,
              latencyMs: Date.now() - stepStart,
              error: msg
            })
            return {
              ok: false,
              totalMs: Date.now() - startedAt,
              steps,
              summary: `${hop.alias}: ${msg}`
            }
          }
        }

        const built = this.buildConnectConfig(hop, timeoutMs, tunnelSock)
        if (!built.config) {
          steps.push({
            index: i,
            role,
            alias: hop.alias,
            endpoint,
            username: hop.username,
            ok: false,
            latencyMs: Date.now() - stepStart,
            error: built.error ?? '配置无效'
          })
          return {
            ok: false,
            totalMs: Date.now() - startedAt,
            steps,
            summary: `${hop.alias}: ${built.error ?? '配置无效'}`
          }
        }

        try {
          const client = await this.connectClient(built.config, timeoutMs)
          openedClients.push(client)
          prevClient = client
          steps.push({
            index: i,
            role,
            alias: hop.alias,
            endpoint,
            username: hop.username,
            ok: true,
            latencyMs: Date.now() - stepStart
          })
        } catch (err) {
          const msg = this.formatSshError(err)
          steps.push({
            index: i,
            role,
            alias: hop.alias,
            endpoint,
            username: hop.username,
            ok: false,
            latencyMs: Date.now() - stepStart,
            error: msg
          })
          return {
            ok: false,
            totalMs: Date.now() - startedAt,
            steps,
            summary: `${hop.alias}: ${msg}`
          }
        }
      }

      const totalMs = Date.now() - startedAt
      return {
        ok: true,
        totalMs,
        steps,
        summary: `连通 · ${totalMs}ms`
      }
    } finally {
      for (let i = openedClients.length - 1; i >= 0; i--) {
        openedClients[i]!.end()
      }
    }
  }

  disposeAll(): void {
    for (const client of this.activeClients.values()) {
      client.end()
    }
    this.activeClients.clear()
  }
}
