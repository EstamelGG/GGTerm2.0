import type {
  AppSettings,
  AuditLogEntry,
  BootstrapPayload,
  ChatMessage,
  HostFolder,
  HostMetricSnapshot,
  HostRecord,
  ModelPreset,
  ProjectRecord,
  SubAgentRun,
  ThreadRecord
} from './types'

export const DEFAULT_MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek-V4-Pro',
    providerName: 'deepseek',
    baseURL: 'https://api.deepseek.com/v1',
    modelId: 'deepseek-reasoner',
    contextWindow: 128000,
    effortLabel: '高'
  },
  {
    id: 'deepseek-v4-flash',
    label: 'DeepSeek-V4-Flash',
    providerName: 'deepseek',
    baseURL: 'https://api.deepseek.com/v1',
    modelId: 'deepseek-chat',
    contextWindow: 128000,
    effortLabel: '标准'
  },
  {
    id: 'openai-compatible-custom',
    label: '自定义 OpenAI 兼容模型',
    providerName: 'custom',
    baseURL: 'http://127.0.0.1:11434/v1',
    modelId: 'qwen2.5-coder:32b',
    contextWindow: 65536,
    effortLabel: '本地'
  }
]

export function createSampleBootstrapPayload(settings: AppSettings): BootstrapPayload {
  const now = Date.now()

  const folders: HostFolder[] = [
    { id: 'folder-prod', name: '生产环境', parentId: null, createdAt: now - 7200_000, updatedAt: now - 7200_000 },
    { id: 'folder-prod-east', name: '华东集群', parentId: 'folder-prod', createdAt: now - 7100_000, updatedAt: now - 7100_000 },
    { id: 'folder-prod-gw', name: '核心网关', parentId: 'folder-prod-east', createdAt: now - 7000_000, updatedAt: now - 7000_000 },
    { id: 'folder-prod-db', name: '数据层', parentId: 'folder-prod-east', createdAt: now - 6900_000, updatedAt: now - 6900_000 },
    { id: 'folder-prod-k8s', name: '容器编排', parentId: 'folder-prod', createdAt: now - 6800_000, updatedAt: now - 6800_000 },
    { id: 'folder-staging', name: '预发环境', parentId: null, createdAt: now - 6700_000, updatedAt: now - 6700_000 }
  ]

  const hosts: HostRecord[] = [
    {
      id: 'sample-host-api-01',
      alias: 'prod-api-01',
      hostname: '10.24.1.11',
      port: 22,
      username: 'ops',
      groupName: '核心网关',
      folderId: 'folder-prod-gw',
      authMethod: 'key',
      accounts: [
        {
          id: 'acc-api01-ops',
          label: '运维',
          username: 'ops',
          authMethod: 'key',
          privateKeyPath: '~/.ssh/id_ed25519',
          isDefault: true
        },
        {
          id: 'acc-api01-root',
          label: '管理员',
          username: 'root',
          authMethod: 'key',
          privateKeyPath: '~/.ssh/prod_root_ed25519',
          isDefault: false
        },
        {
          id: 'acc-api01-deploy',
          label: '部署',
          username: 'deploy',
          authMethod: 'password',
          isDefault: false
        }
      ],
      addresses: [
        { id: 'addr-api01-lan', label: '机房内网', hostname: '10.24.1.11', port: 22, isDefault: true },
        { id: 'addr-api01-office', label: '办公网', hostname: '172.16.10.11', port: 22, isDefault: false }
      ],
      jumpChains: [
        {
          id: 'jump-api01-office',
          name: '办公跳板',
          addressId: 'addr-api01-office',
          hopHostIds: ['sample-host-bastion-01']
        },
        {
          id: 'jump-api01-remote',
          name: '远程双跳',
          addressId: 'addr-api01-lan',
          hopHostIds: ['sample-host-bastion-01', 'sample-host-gw-01']
        }
      ],
      isPinned: true,
      isSample: true,
      activeSubAgentCount: 2,
      lastUsedAt: now - 30_000,
      createdAt: now - 3600_000,
      updatedAt: now - 30_000
    },
    {
      id: 'sample-host-api-02',
      alias: 'prod-api-02',
      hostname: '10.24.1.12',
      port: 22,
      username: 'ops',
      groupName: '核心网关',
      folderId: 'folder-prod-gw',
      authMethod: 'key',
      accounts: [
        {
          id: 'acc-api02-ops',
          label: '运维',
          username: 'ops',
          authMethod: 'key',
          privateKeyPath: '~/.ssh/id_ed25519',
          isDefault: true
        },
        { id: 'acc-api02-root', label: '管理员', username: 'root', authMethod: 'password', isDefault: false }
      ],
      addresses: [
        { id: 'addr-api02-lan', label: '机房内网', hostname: '10.24.1.12', port: 22, isDefault: true }
      ],
      jumpChains: [
        {
          id: 'jump-api02-office',
          name: '办公跳板',
          addressId: 'addr-api02-lan',
          hopHostIds: ['sample-host-bastion-01']
        }
      ],
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 60_000,
      createdAt: now - 3600_000,
      updatedAt: now - 60_000
    },
    {
      id: 'sample-host-pg-01',
      alias: 'prod-pg-primary',
      hostname: '10.24.2.10',
      port: 22,
      username: 'postgres',
      groupName: '数据层',
      folderId: 'folder-prod-db',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 120_000,
      createdAt: now - 3600_000,
      updatedAt: now - 120_000
    },
    {
      id: 'sample-host-k8s-01',
      alias: 'k8s-master-01',
      hostname: '10.24.3.5',
      port: 22,
      username: 'ops',
      groupName: '容器编排',
      folderId: 'folder-prod-k8s',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 180_000,
      createdAt: now - 3600_000,
      updatedAt: now - 180_000
    },
    {
      id: 'sample-host-gw-01',
      alias: 'gateway-hz-01',
      hostname: '10.24.4.8',
      port: 22,
      username: 'ops',
      groupName: '核心网关',
      folderId: 'folder-prod-gw',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 240_000,
      createdAt: now - 3600_000,
      updatedAt: now - 240_000
    },
    {
      id: 'sample-host-redis-01',
      alias: 'redis-cache-01',
      hostname: '10.24.2.21',
      port: 22,
      username: 'ops',
      groupName: '数据层',
      folderId: 'folder-prod-db',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 300_000,
      createdAt: now - 3600_000,
      updatedAt: now - 300_000
    },
    {
      id: 'sample-host-worker-01',
      alias: 'staging-worker-01',
      hostname: '10.24.8.21',
      port: 22,
      username: 'ops',
      groupName: '预发环境',
      folderId: 'folder-staging',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 360_000,
      createdAt: now - 3600_000,
      updatedAt: now - 360_000
    },
    {
      id: 'sample-host-k8s-02',
      alias: 'k8s-node-01',
      hostname: '10.24.3.11',
      port: 22,
      username: 'ops',
      groupName: '容器编排',
      folderId: 'folder-prod-k8s',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 420_000,
      createdAt: now - 3600_000,
      updatedAt: now - 420_000
    },
    {
      id: 'sample-host-k8s-03',
      alias: 'k8s-node-02',
      hostname: '10.24.3.12',
      port: 22,
      username: 'ops',
      groupName: '容器编排',
      folderId: 'folder-prod-k8s',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 480_000,
      createdAt: now - 3600_000,
      updatedAt: now - 480_000
    },
    {
      id: 'sample-host-pg-02',
      alias: 'prod-pg-replica',
      hostname: '10.24.2.11',
      port: 22,
      username: 'postgres',
      groupName: '数据层',
      folderId: 'folder-prod-db',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 540_000,
      createdAt: now - 3600_000,
      updatedAt: now - 540_000
    },
    {
      id: 'sample-host-worker-02',
      alias: 'staging-worker-02',
      hostname: '10.24.8.22',
      port: 22,
      username: 'ops',
      groupName: '预发环境',
      folderId: 'folder-staging',
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 600_000,
      createdAt: now - 3600_000,
      updatedAt: now - 600_000
    },
    {
      id: 'sample-host-bastion-01',
      alias: 'bastion-edge-01',
      hostname: '10.24.0.2',
      port: 2222,
      username: 'admin',
      groupName: '未分组',
      folderId: null,
      authMethod: 'key',
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      lastUsedAt: now - 660_000,
      createdAt: now - 3600_000,
      updatedAt: now - 660_000
    }
  ]

  const projects: ProjectRecord[] = [
    {
      id: 'sample-proj-gateway',
      name: 'api-gateway-deploy',
      localDirs: ['~/deploy/api-gateway'],
      hostIds: ['sample-host-api-01', 'sample-host-api-02'],
      isPinned: true,
      isSample: true,
      activeSubAgentCount: 2,
      createdAt: now - 7200_000,
      updatedAt: now - 60_000
    },
    {
      id: 'sample-proj-k8s',
      name: 'k8s-cluster-ops',
      localDirs: ['~/infra/k8s-manifests'],
      hostIds: ['sample-host-k8s-01', 'sample-host-k8s-02'],
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      createdAt: now - 7100_000,
      updatedAt: now - 300_000
    },
    {
      id: 'sample-proj-pg',
      name: 'pg-ha-migration',
      localDirs: ['~/ops/pg-scripts', '~/.ssh/prod-keys'],
      hostIds: ['sample-host-pg-01', 'sample-host-pg-02'],
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      createdAt: now - 7000_000,
      updatedAt: now - 600_000
    }
  ]

  const sampleThreadId = 'sample-thread-502'
  const sampleThreadRateLimitId = 'sample-thread-ratelimit'
  const threads: ThreadRecord[] = [
    {
      id: sampleThreadId,
      title: '排查网关 502 与内存上涨 (示例)',
      projectId: 'sample-proj-gateway',
      localDirs: ['~/deploy/api-gateway'],
      hostIds: ['sample-host-api-01', 'sample-host-api-02'],
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 2,
      createdAt: now - 900_000,
      updatedAt: now - 60_000
    },
    {
      id: sampleThreadRateLimitId,
      title: '灰度发布限流配置核对 (示例)',
      projectId: 'sample-proj-gateway',
      localDirs: ['~/deploy/api-gateway'],
      hostIds: ['sample-host-api-02'],
      isPinned: false,
      isSample: true,
      activeSubAgentCount: 0,
      createdAt: now - 3200_000,
      updatedAt: now - 1800_000
    }
  ]

  const messagesByThread: Record<string, ChatMessage[]> = {
    [sampleThreadId]: [
      {
        id: 'sample-msg-1',
        threadId: sampleThreadId,
        role: 'user',
        createdAt: now - 420_000,
        parts: [
          {
            id: 'sample-p-1',
            type: 'text',
            text: 'prod-api-01 的 502 变多了，和 prod-api-02 对比看看是不是单机问题'
          }
        ]
      },
      {
        id: 'sample-msg-2',
        threadId: sampleThreadId,
        role: 'assistant',
        createdAt: now - 360_000,
        parts: [
          {
            id: 'sample-p-2-strip',
            type: 'subagent-summary',
            runIds: ['sample-sa-1', 'sample-sa-2', 'sample-sa-3'],
            totalCount: 3,
            runningCount: 2,
            label: '后台已派发 3 个子 Agent 并行排查 · 2 运行中'
          },
          {
            id: 'sample-p-2-text',
            type: 'text',
            text: [
              '以下是示例排查对话，展示多主机并行诊断与变更确认流程：',
              '',
              '- `prod-api-01` 上 `worker-3` 内存持续上涨触发上游超时，导致 502 增多',
              '- `prod-api-02` 负载、连接池与配置均处于正常区间，可排除集群级变更影响',
              '- 建议对 `prod-api-01` 执行平滑重载以释放异常进程，不中断现有连接'
            ].join('\n')
          },
          {
            id: 'sample-p-2-approval',
            type: 'approval-request',
            toolCallId: 'sample-tc-reload',
            hostId: 'sample-host-api-01',
            hostAlias: 'prod-api-01',
            command: 'systemctl reload api-gateway',
            reason: '变更类命令需人工确认后由后台执行（示例交互）',
            status: 'pending'
          }
        ]
      }
    ],
    [sampleThreadRateLimitId]: [
      {
        id: 'sample-rl-msg-1',
        threadId: sampleThreadRateLimitId,
        role: 'user',
        createdAt: now - 3000_000,
        parts: [
          {
            id: 'sample-rl-p-1',
            type: 'text',
            text: '核对一下 prod-api-02 上当前的 nginx limit_req 限流配置是否与本地目录一致'
          }
        ]
      },
      {
        id: 'sample-rl-msg-2',
        threadId: sampleThreadRateLimitId,
        role: 'assistant',
        createdAt: now - 2950_000,
        parts: [
          {
            id: 'sample-rl-p-2',
            type: 'text',
            text: '已比对本地 `~/deploy/api-gateway/nginx.conf` 与 `prod-api-02` 在线配置：`limit_req_zone` 与 `burst=40 nodelay` 参数完全一致，无需变更（示例回复）。'
          }
        ]
      }
    ]
  }

  const subAgents: SubAgentRun[] = [
    {
      id: 'sample-sa-1',
      threadId: sampleThreadId,
      title: '日志排查子 Agent',
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      status: 'running',
      startedAt: now - 380_000,
      updatedAt: now - 45_000,
      isSample: true,
      steps: [
        { id: 's1', label: '拉取 nginx error.log 最近 500 行', status: 'done' },
        { id: 's2', label: '统计 502 Bad Gateway 分布', status: 'done' },
        { id: 's3', label: '追踪 upstream worker-3 超时日志', status: 'running' }
      ]
    },
    {
      id: 'sample-sa-2',
      threadId: sampleThreadId,
      title: '进程快照子 Agent',
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      status: 'waiting-approval',
      startedAt: now - 375_000,
      updatedAt: now - 55_000,
      isSample: true,
      steps: [
        { id: 's4', label: '采集 RSS 内存与文件句柄占用', status: 'done' },
        { id: 's5', label: '等待确认执行 systemctl reload', status: 'waiting' }
      ]
    },
    {
      id: 'sample-sa-3',
      threadId: sampleThreadId,
      title: '对照巡检子 Agent',
      hostId: 'sample-host-api-02',
      hostAlias: 'prod-api-02',
      status: 'completed',
      startedAt: now - 370_000,
      updatedAt: now - 120_000,
      isSample: true,
      steps: [
        { id: 's6', label: '对比 CPU、内存与连接池配置', status: 'done' },
        { id: 's7', label: '确认运行正常无 502 异常', status: 'done' }
      ]
    }
  ]

  const auditLogs: AuditLogEntry[] = [
    {
      id: 'sample-audit-1',
      threadId: sampleThreadId,
      messageId: 'sample-msg-2',
      toolCallId: 'sample-tc-reload',
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      timestamp: '08:52',
      command: 'systemctl reload api-gateway',
      summary: '等待人工确认后执行平滑重载',
      category: 'mutation',
      status: 'pending',
      outputPreview: '等待批准：策略为「只读自动 · 变更确认」。',
      isSample: true
    },
    {
      id: 'sample-audit-2',
      threadId: sampleThreadId,
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      timestamp: '08:51',
      command: 'ps -eo pid,ppid,cmd,%mem,%cpu --sort=-%mem | head -n 15',
      summary: 'ps 进程内存快照',
      category: 'readonly',
      status: 'completed',
      durationMs: 142,
      outputPreview: 'worker-3 (PID 4182) RSS 3.4GB (示例输出)',
      isSample: true
    },
    {
      id: 'sample-audit-3',
      threadId: sampleThreadId,
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      timestamp: '08:50',
      command: 'tail -n 500 /var/log/nginx/error.log | grep 502',
      summary: '读取 Nginx error.log',
      category: 'readonly',
      status: 'completed',
      durationMs: 196,
      outputPreview: 'upstream prematurely closed connection while reading response header (示例输出)',
      isSample: true
    },
    {
      id: 'sample-audit-4',
      threadId: sampleThreadId,
      hostId: 'sample-host-api-02',
      hostAlias: 'prod-api-02',
      timestamp: '08:50',
      command: 'uptime && free -m && ss -s',
      summary: '对照主机基础健康采样',
      category: 'readonly',
      status: 'completed',
      durationMs: 118,
      outputPreview: 'load average: 0.42, 0.39, 0.35; 502 count: 0 (示例输出)',
      isSample: true
    },
    {
      id: 'sample-audit-5',
      threadId: sampleThreadRateLimitId,
      hostId: 'sample-host-api-02',
      hostAlias: 'prod-api-02',
      timestamp: '08:12',
      command: 'nginx -T 2>/dev/null | grep -E "limit_req"',
      summary: '核对 Nginx 限流配置',
      category: 'readonly',
      status: 'completed',
      durationMs: 94,
      outputPreview: 'limit_req zone=api_burst burst=40 nodelay; (示例输出)',
      isSample: true
    }
  ]

  const metricsByHost: Record<string, HostMetricSnapshot> = {
    'sample-host-api-01': {
      hostId: 'sample-host-api-01',
      hostAlias: 'prod-api-01',
      hostname: '10.24.1.11',
      isSample: true,
      updatedAt: '示例采样',
      cpuPercent: 36,
      memoryPercent: 52,
      diskPercent: 62,
      networkMBps: 18,
      cpuSeries: [72, 76, 74, 58, 41, 38, 37, 36],
      memorySeries: [64, 67, 68, 61, 54, 52, 52, 52]
    },
    'sample-host-api-02': {
      hostId: 'sample-host-api-02',
      hostAlias: 'prod-api-02',
      hostname: '10.24.1.12',
      isSample: true,
      updatedAt: '示例采样',
      cpuPercent: 24,
      memoryPercent: 44,
      diskPercent: 55,
      networkMBps: 14,
      cpuSeries: [26, 25, 28, 24, 23, 25, 24, 24],
      memorySeries: [43, 44, 44, 45, 44, 44, 44, 44]
    }
  }

  return {
    projects,
    hosts,
    folders,
    threads,
    messagesByThread,
    subAgents,
    auditLogs,
    metricsByHost,
    settings,
    models: DEFAULT_MODEL_PRESETS
  }
}
