# GGTerm2 第五轮重构与验收

基线为 `92d509f` 上的[第四轮工作区](refactor-round-4.md)。沿用[分阶段计划](refactor-plan.md)。三名子 Agent 分别负责聊天区和只读终端、资产工具、数据库与复杂 JSON 基准。主 Agent 负责跨进程协议、工作区状态、授权与敏感信息复核、Electron 实测和集成验收。保留原工作区，未提交或发布。

## 会话刷新与历史读取 · INT-4

**修改一个会话的标题或授权只读取这个会话。** [变更批次](../src/shared/workspace-changes.ts)按 ID 合并通知。新建、分支时读取对应历史，后到的标题通知不会取消历史或项目刷新。[数据库](../src/main/db/database.ts)对 ID 去重，每批最多绑定 500 个参数，跨批仍按置顶、更新时间、插入顺序排列。[渲染层](../src/renderer/src/hooks/useWorkspaceData.ts)替换目标会话的授权，包含撤销全部授权的情况。其他会话与流式历史保留原引用。

| 1,000 个会话，每个会话 2 条消息 | 全部元数据 | 单会话元数据 |
|---|---:|---:|
| SQL 读取次数 | 2 | 2 |
| 返回 JSON 字节数 | 679,380 | 730 |
| 主进程处理耗时中位数 | 47.58 ms | 0.44 ms |
| 进程 CPU 时间中位数 | 53.73 ms | 0.52 ms |

[主进程测试](../tests/app-bootstrap.test.mjs)使用同一项目、合成会话和加密内存 SQLite。对同一工作区分别发出全量与按 ID 请求，取五个独立进程的中位数。字节数按 UTF-8 JSON 估计，计时排除序列化、通知合并等待与 UI。两条路径均读取主机，变化主要来自减少会话解码与返回内容。项目变动仍同步全体相关元数据。删除、改写历史和计划任务发起对话仍可触发完整刷新。

**分支保留文本与结果，结束原有交互。** [分支副本](../src/main/agent/interaction-state.ts)停掉流式状态和压缩，结清旧审批、执行标记、选择及密码请求，不影响源会话。分支沿用重建时间轴，已结束消息的完成时间对齐副本创建时间，原始耗时保留在源会话。

[文件基准](../tests/benchmark-thread-reads.mjs)为每次操作重开加密 SQLite 文件，保留系统页缓存。1,000 个会话各 12 条消息时，重开连接约 0.68 ms，读取元数据和完整历史为 206.67 ms，单 ID 元数据为 0.12 ms。一个会话 1,000 条消息的全读为 12.42 ms，最近 20 条为 0.29 ms。首次启动仍需清理失效互动、定位侧栏最后一条非空消息、恢复跨会话待审批及运行状态，直接截断会遗漏这些数据。保留完整初始化协议，后续先为这些行为建立独立查询和一致性测试。

## 聊天区与只读终端 · UI-4 / UI-5

| 指标 | 改造前 | 改造后 |
|---|---:|---:|
| 本组四个组件的局部字号 | 108 | 0 |
| 全部 TSX 静态 `text-[数字px]` | 503 | 395 |
| 旧字号倍率表未覆盖 | 45 | 37 |
| TSX 原生 button 标签 | 297 | 280 |
| CenterStage.tsx 行数 | 3,267 | 2,418 |

[聊天区](../src/renderer/src/components/CenterStage.tsx)拆出[消息正文](../src/renderer/src/components/ChatMessageView.tsx)、[队列](../src/renderer/src/components/PendingMessageQueue.tsx)、[上下文用量](../src/renderer/src/components/ContextUsageMeter.tsx)、补全和菜单。输入草稿时复用历史用量估算。长代码块和表格可通过键盘聚焦后独立横向滚动。修复窄屏下长模型名和会话摘要越界、补全后丢失焦点及剪贴板拒绝仍显示复制成功。只读终端工具栏使用[文本角色](design/typography.md)，内容区沿用终端设置。输入、附件、预测和模型切换仍由 CenterStage 管理。

## 工具、审批与敏感信息 · AG-3 至 AG-6

- [主机](../src/main/agent/host-tools.ts)、[文件夹](../src/main/agent/folder-tools.ts)、[项目](../src/main/agent/project-tools.ts)共 18 个工具独立成模块，复用[资源校验](../src/main/agent/asset-scope.ts)。`tools.ts` 从 2,745 行降至 1,538 行。空会话首步可见工具 26 个，工具定义估算 5,382 tokens，系统提示估算 5,129 tokens，均与第四轮相同。未使用生产供应商计费数据。
- [SSH 目标解析](../src/main/agent/tool-helpers.ts)在命令、连接测试、SFTP 和新建端口映射中复用。逐跳核对允许的账号，执行前再次检查授权、连接目标与凭据。账号失效时不回退到默认账号。SFTP 另复查本地路径。跨重启恢复已有端口规则仍沿用原持久化逻辑。
- [MCP 预览](../src/main/plugins/mcp-preview.ts)保留来源和常规路由，隐藏不透明路径、查询和已保存的命令参数值。审批与审计预览遮蔽常见敏感参数。脱敏占位符不能写回替换原配置。连接错误向 Agent 提供分类信息。发现工具时在审批后和目录返回后检查配置是否变化。服务实际接收原参数。字段和文本检测无法识别所有未标记的秘密，服务业务响应、原始日志和诊断导出仍须按敏感数据处理。
- [并发基准](../tests/benchmark-result-query-concurrent.mjs)每份合成 JSON 含 40,000 条嵌套记录，7,246,420 字节。五次独立进程中位数如下，峰值 RSS 包含测试运行环境。四路请求最多同时运行两个解析线程，分组与分页返回的行数组分别为 156 和 3,159 字符。取消场景等待两个线程上线，未保证中断点位于解析函数内部。

| JSON 查询 | 总耗时 | 主线程最长采样间隔 | 峰值 RSS |
|---|---:|---:|---:|
| 两路 | 131.08 ms | 1.79 ms | 297.4 MiB |
| 四路 | 217.37 ms | 2.04 ms | 302.5 MiB |
| 四路，取消运行中和排队请求各一个 | 125.80 ms | 1.86 ms | 286.9 MiB |

[慢写入模拟](../tests/benchmark-thread-export.mjs)在临时文件的每次写入中额外等待 5 ms。导出 1,000 条消息，24,760,230 字节分 189 批完成，最大单批 128 KiB。期间插入 18 条消息，导出快照计数仍为 1,000。单次耗时 1,404 ms，峰值 RSS 276 MiB，实际慢盘和长时间外部锁仍需另测。

## 集成验收与复现

macOS arm64、Node 24.18.0、pnpm 11.22.0。运行 `pnpm typecheck`、`pnpm test`、`pnpm test:ui`、`pnpm build`、`node tests/check-query-worker.mjs` 与 `git diff --check`。548 项自动化测试中 547 项通过，1 项 Windows PowerShell 专项跳过。首次回归发现两项旧用例使用未登记的地址，补齐测试主机的三个地址，并另测不存在的地址和跳板链必须被拒绝。Chrome 保存 52 张截图，其中聊天区 10 张，覆盖 320 和 880 像素、中英文、三档字号、编辑、复制、补全和队列等交互。

[Electron 45.8.0 基准](../tests/benchmark-workspace.mjs)使用构建后的 preload、渲染器和隔离配置目录，主进程返回预先生成的合成载荷。5 个隐藏窗口从页面导航到侧栏出现会话标题后两帧的中位时间为 276.1 ms。每窗口交替取样，两种请求各舍弃前两次，合计各 50 次。全部元数据 IPC 往返中位数 1.6 ms，单 ID 为 0.1 ms。另通过真实通知验证新标题可见。该样本没有主机授权，数据形状与 SQLite 测试不同。此读数不包含进程启动与数据库耗时，不能作为整机冷启动时间。

| 验证内容 | 复现命令 |
|---|---|
| 同一工作区中的两种元数据读取 | `node --expose-gc --test --test-name-pattern='first APP_BOOTSTRAP' tests/app-bootstrap.test.mjs` |
| 加密 SQLite 文件重开和历史读取 | `node --expose-gc tests/benchmark-thread-reads.mjs` |
| 窗口加载、IPC 和侧栏更新 | `pnpm build && node tests/benchmark-workspace.mjs` |
| 多路 JSON 分析 | `node --expose-gc tests/benchmark-result-query-concurrent.mjs 4`，分别换成 `2` 和 `cancel` |
| 慢写入 | `node --expose-gc tests/benchmark-thread-export.mjs slow` |
| 全部浏览器场景与截图 | `GGTERM_UI_SCREENSHOTS=/tmp/ggterm-ui pnpm test:ui` |

## 未覆盖范围与下一批

1. **INT-4**　为最后非空消息、未结束交互和活跃任务建立可回填索引。验证旧库、归档、搜索、复制、分支和运行中切换，再切换首屏历史读取策略。
2. **UI-4 / UI-5**　继续拆出聊天输入、附件和模型选择，按角色迁移浏览器面板、账号弹窗与待审批面板。补系统输入法、原生选区和终端重排。当前 Chrome 使用模拟剪贴板和合成键鼠事件。
3. **AG-3 至 AG-6 / OPS-5**　补真实模型工具发现率和大结果预算验证，检查诊断信息、持久化端口映射重启时的账号与跳板限制。补 Windows、真实网络抖动和长时间慢盘测试。此次未连接生产模型、外部 MCP 或真实 SSH 主机，未执行远程 CI、签名或发布。
