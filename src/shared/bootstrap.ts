import type { AppSettings, BootstrapPayload } from './types'

export function createEmptyBootstrapPayload(settings: AppSettings): BootstrapPayload {
  return {
    projects: [],
    hosts: [],
    folders: [],
    threads: [],
    messagesByThread: {},
    subAgents: [],
    auditLogs: [],
    metricsByHost: {},
    settings,
    models: []
  }
}
