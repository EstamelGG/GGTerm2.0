# GGTerm2.0 架构与分阶段开发计划

> 设计定调：以对话为中心的 SSH 基础设施运维桌面工作区，采用 macOS Codex 浅色极简美学（同步内建深色主题切换），Dial 为 `ENERGY 1 / RHYTHM 2 / MOTION 1`。

## 1. 核心架构分层

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Renderer (React 19 + TypeScript + Tailwind CSS v4)                      │
│  ├─ LeftSidebar      主机列表 / 置顶 / 最近会话 / 导航 / 主题与设置      │
│  ├─ CenterStage      居中对话流 / 块级 memo Markdown / 双层悬浮输入框    │
│  ├─ RightDrawer      浏览器式多标签观察台（新标签页 / 子 Agent / 记录 / 性能）│
│  └─ Structural Store 结构共享流式归约器（未变 part 引用零克隆）          │
└───────────────────────────────▲──────────────────────────────────────────┘
                                │ Typed contextBridge (window.ggterm)
                                │ + IpcDeltaCoalescer (24ms 合并帧预算)
┌───────────────────────────────▼──────────────────────────────────────────┐
│ Electron Main Process (Node 24 + Electron 45)                           │
│  ├─ AgentRuntime     Vercel AI SDK 7.1 (ToolLoopAgent + steering)        │
│  │                   + @ai-sdk/openai-compatible (includeUsage: true)   │
│  ├─ SubAgentManager  并行主机排查子 Agent 调度与结构化进度流              │
│  ├─ ApprovalGate     只读/变更分类 + 按 toolCallId 缓存审批决策           │
│  ├─ ContextCompactor CJK/ASCII 双向校准 + prefixHash + user 角色摘要     │
│  ├─ SshManager       ssh2 连接池 / keepalive / 只读巡检 / 变更执行       │
│  └─ GGTermDatabase   node:sqlite (WAL) 单一事实源，告别整文件 JSON 重写   │
└──────────────────────────────────────────────────────────────────────────┘
```

## 2. 关键工程原则（第一天内建）

1. **流式渲染零卡顿**
   - 主进程 `IpcDeltaCoalescer` 在跨 IPC 前合并 `text-delta`、`reasoning-delta`、`tool-input-delta`（24ms 窗口），避免高频事件阻塞渲染线程。
   - 渲染层 `applyStreamDelta` 严格采用结构共享：未发生变化的 `ChatMessage` 与历史 `MessagePart` 保持原对象引用不变。
   - `MarkdownBlocks` 按块切分并 `React.memo` 缓存已完成块；流式未闭合的代码围栏延迟高亮，历史长对话使用 `content-visibility: auto`。
2. **Agent 与上下文可靠性**
   - 静态 `STATIC_SYSTEM_PROMPT` 前缀保持字节稳定，提高上游 KV Cache 命中率；动态主机上下文与 steering 信号按轮次追加。
   - 启用 `@ai-sdk/openai-compatible` 的 `includeUsage: true`，用真实 `promptTokens` 对 CJK/ASCII 估算器做双向指数平滑校准。
   - 上下文压缩使用规范化 `prefixHash` 防漂移，采用 `user` 角色摘要消息兼容更多 OpenAI 兼容模型，支持 `60% -> 45% -> 30%` 渐进回退切分并为推理模型预留充足重试输出预算。
   - `ApprovalGate` 按 `toolCallId` 缓存审批结论，防止多步工具重试触发重复弹窗。
3. **SQLite 单一事实源**
   - 直接使用 Node 24 内建 `node:sqlite` (`DatabaseSync` + WAL 模式)，无原生 C++ ABI 重编译风险。
   - `hosts`、`threads`、`messages`、`subagent_runs`、`audit_logs`、`context_summaries`、`app_settings` 关系化落盘，按索引增量读写。
4. **原生双主题与可访问性**
   - 浅色（默认）与深色主题全部通过 CSS Custom Properties 在 `app.css` 源码中统一定义，所有文本/控件对比度通过 WCAG AA 校验，支持完整键盘操作与 `prefers-reduced-motion`。

## 3. 分阶段开发计划

| 阶段 | 目标 | 核心交付物 | 验收标准 |
|---|---|---|---|
| **阶段 1（当前）** | 工程底座与 Codex 三栏可交互外壳 | `package.json`、`electron-vite` 配置、主进程/预加载/SQLite 骨架、`AgentRuntime` 与压缩/审批/合并器核心模块、三栏可交互 UI（浅/深双主题 + 块级 memo Markdown + 响应式） | `typecheck` 与 `electron-vite build` 全绿；所有导航/标签页/弹窗/审批卡片/主题切换可真实交互且控制台零报错 |
| **阶段 2** | 真实 SSH 引擎与资产管理 | `ssh2` 连接池、SSH Agent/密钥/口令认证、JumpHost 跳板机、主机连通性探测、主机分组与 `~/.ssh/config` 导入、只读命令超时与输出截断 | 在 `主机资产` 新增真实主机后可完成只读命令执行并自动写入 `audit_logs` |
| **阶段 3** | AgentRuntime 实时流与子 Agent 编排 | 接通 `ToolLoopAgent` 实时流式输出与 `experimental_createSteering` 运行中纠偏、父 Agent 派发多主机并行只读子 Agent、变更命令挂起审批卡片与执行回写、上下文自动压缩落库 | 多主机并行排查在右侧「子 Agent」实时推进；变更命令经「批准并后台执行」后落库并更新审计记录 |
| **阶段 4** | 轻量性能采集、插件与打包分发 | 后台低开销主机指标采样（CPU/内存/磁盘/网络 Sparkline 真实数据）、快捷排查插件机制、macOS DMG 签名打包与自动更新 | 性能卡片展示真实主机时序曲线；应用打包可在 macOS Apple Silicon 独立启动 |
