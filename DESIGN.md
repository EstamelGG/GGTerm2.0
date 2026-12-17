# GGTerm2.0 Design & Architecture Direction

## Identity & Product Core

- **Product Name**: GGTerm2.0
- **Positioning**: Conversation-first SSH infrastructure operations desktop workspace.
- **Core Philosophy**: The user stays focused in the centered conversation stream; SSH connections, diagnostics, file operations, and parallel sub-agent tasks run silently in the background. The right-hand workspace drawer is expanded only on demand to inspect sub-agents, operation audit logs, or host performance cards.
- **Design Reference**: macOS Codex Desktop light-mode aesthetic (see `docs/design/codex-reference.png` and `docs/design/mockup-01-new-chat.jpg` .. `mockup-03-perf-audit.jpg`).
- **Dial**: `ENERGY 1 / RHYTHM 2 / MOTION 1`

## Visual Direction

- **Default Theme**: Airy macOS native light mode (with clean dark-mode theme toggle planned cleanly from day one, never patched on).
  - Left sidebar surface: `#F5F5F5` (soft neutral macOS rail, no harsh dividers between rows)
  - Center & right main canvas: `#FFFFFF` (pure crisp white paper surface)
  - Hairline borders: `#EBEBEB` / `#E5E7EB`
  - Secondary pills & subtle trays: `#F3F4F6` / `#EAEAEA`
  - Primary ink: `#1A1A1A`; Secondary ink: `#737373` (WCAG AA verified)
  - Functional accent: `#2563EB` (primary send circle, active indicator), `#D97706` (approval/warning state only), `#16A34A` (healthy/completed state only)
- **Typography**:
  - UI & prose: macOS system sans (`-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif`)
  - Code, hostnames, IPs, commands, tabular metrics: monospace stack with `tabular-nums`
- **Restraint**: No decorative gradients, no glassmorphism sprawl, no glowing borders, no endless CSS loops, no fake terminal windows as decoration.

## Three-Column Codex Layout

1. **Left Sidebar (~220px, collapsible)**:
   - macOS traffic lights + sidebar toggle + back/forward controls
   - Header: `GGTerm2.0` title dropdown + minimal filter & search icon triggers
   - Compact primary nav: `新聊天`, `后台任务`, `主机资产`, `操作审计`, `插件`
   - `置顶` section
   - `主机` section (replaces Codex's `项目` list): single-line host rows with minimal icons and subtle inline activity indicator only when a background agent is actively operating on that host
   - `最近` section: recent conversation threads with live background activity indicator
   - Bottom bar: workspace profile + settings trigger
2. **Center Stage (Primary Focal Point)**:
   - Vast pure-white breathing space, centered reading column (`max-w-[740px]`)
   - Empty state: centered minimal mark + `我们要运维什么？`
   - Active stream: right-aligned soft-grey user bubbles (`#F4F4F5`), direct prose assistant replies on white canvas, compact clickable background-progress strips (`后台已派发 N 个子 Agent 并行排查 · 查看 >`), and clean inline risk-confirmation cards (`批准并后台执行` / `拒绝`)
   - Signature Codex two-tier floating bottom composer:
     - Upper light-grey attached shelf (`#F3F4F6`): target host scope (`目标主机` / `选择主机 / 集群`)
     - Floating white rounded card (`rounded-2xl`, subtle border & light elevation): spacious input (`随心输入`), `+` attachment button, approval policy selector (`只读自动 · 变更确认`), model picker, circular send button
3. **Right Expandable Workspace Drawer (~340px, collapsible)**:
   - Browser-style top tab strip (`+ 新标签页`, `子 Agent`, `操作记录`, `性能卡片`) + fullscreen expand & panel toggle buttons
   - Empty new-tab view: centered pill search input + `打开` launcher tiles (`子 Agent`, `操作记录`, `性能卡片`)
   - Active tabs:
     - `子 Agent`: background child agents, host bindings, live step checklist, pause/resume & jump to operations
     - `操作记录`: chronological audit trail of read-only diagnostics & approved changes, host filter, expandable command/output summary
     - `性能卡片`: per-host CPU/Memory/Disk/Network cards with minimalist trend sparklines and one-click `在对话中继续排查` action

## Greenfield Technical Architecture (Zero Legacy Baggage)

- **Stack**: Electron + React 19 + TypeScript + Tailwind CSS v4 + electron-vite + Vercel AI SDK 7.1 (`ToolLoopAgent`, `experimental_createSteering`) + `@ai-sdk/openai-compatible` (with `includeUsage: true`) + `ssh2` + local SQLite (`node:sqlite` or `better-sqlite3`).
- **Performance by Design**:
  - Structural sharing on streaming message parts (never clone unchanged historical parts)
  - Coalesce `text-delta`, `reasoning-delta`, and `tool-input-delta` before crossing Electron IPC
  - Block-level memoized streaming Markdown (completed blocks cached permanently, unclosed code fences defer highlighting)
  - Lazy calculation of collapsed operation outputs; GPU-composited transitions only; `content-visibility: auto` on off-screen history
- **Reliable Agent & Context Architecture**:
  - Main-process `AgentRuntime` + dedicated `SubAgentManager` (parent agent delegates background investigations via sub-agent tools; sub-agent events stream cleanly to the right inspector without flooding the center chat)
  - SQLite as single source of truth for hosts, threads, messages, sub-agent runs, and audit logs (no multi-MB full-file `JSON.stringify` writes)
  - Accurate CJK/ASCII token estimation, `includeUsage: true` bidirectional calibration, `user`-role summary messages, canonical `prefixHash`, progressive cut fallback, and generous retry output budgets for reasoning models
  - Static system prompt prefix for KV cache stability; concise deduplicated tool schemas; cached gate decisions per `toolCallId`
