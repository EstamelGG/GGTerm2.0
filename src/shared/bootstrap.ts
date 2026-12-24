import { DEFAULT_CONTEXT_WINDOW } from './context-window'
import { DEFAULT_COMMAND_BLACKLIST } from './command-blacklist'
import type { AppSettings, BootstrapPayload } from './types'

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: 'zh-CN',
  theme: 'system',
  themePreset: 'default',
  accentColor: 'blue',
  customAccentColor: '#2563eb',
  fontFamily: 'system',
  fontSize: 'standard',
  reduceMotion: false,
  rgbEffects: true,
  defaultApprovalPolicy: 'readonly-auto',
  commandBlacklist: [...DEFAULT_COMMAND_BLACKLIST],
  selectedModelId: 'deepseek-v4-pro',
  contextWindow: DEFAULT_CONTEXT_WINDOW,
  contextWindowSource: 'default',
  reasoningEffort: 'default',
  apiBaseURL: 'https://api.deepseek.com/v1',
  apiKeyConfigured: false,
  discoveredModels: [],
  sendShortcut: 'enter',
  spellCheck: true,
  showContextUsage: true,
  autoArchiveInactiveDays: 0,
  browserPasswordDisabledOrigins: [],
  mcpClients: [],
  mcpGateway: {
    enabled: false,
    host: '127.0.0.1',
    port: 3927,
    authToken: ''
  },
  skills: [],
  skillDirectories: [],
  scheduledTasks: []
}

export function createEmptyBootstrapPayload(settings: AppSettings): BootstrapPayload {
  return {
    projects: [],
    hosts: [],
    folders: [],
    threads: [],
    messagesByThread: {},
    subAgents: [],
    auditLogs: [],
    resourceAuthorizations: [],
    metricsByHost: {},
    settings,
    models: []
  }
}
