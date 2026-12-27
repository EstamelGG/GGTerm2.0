# GGTerm2 第四轮重构与验收

本轮沿用[分阶段计划](refactor-plan.md)，基线为 `92d509f` 上包含[第三轮改动](refactor-round-3.md)与外部 MCP 设置更新的工作区。三名子 Agent 分别负责右侧抽屉、命令与 MCP 管理工具、首次启动读取。主 Agent 负责布局和状态拆分、增量刷新、授权共享、基准复测与集成验收。未创建提交，未发布。

下批工作的实施结果见[第五轮重构与验收](refactor-round-5.md)。

## 工作区加载与刷新 · INT-4

[数据库](../src/main/db/database.ts)按会话、创建时间和行号一次遍历消息，保留空会话与归档会话，结束遍历后再写回中断的交互。[主进程](../src/main/ipc/handlers.ts)沿用同步的 `APP_BOOTSTRAP` 协议，批量读取自动标题状态。[授权计算](../src/shared/workspace-authorizations.ts)在同一份快照内复用主机索引和相同的跳板路径，临时授权仍按会话查询。

| 合成会话数 | SQL 读取次数，改造前 → 后 | 耗时中位数，毫秒 | CPU 中位数，毫秒 | 完整 JSON 字节数，前后相同 |
|---:|---:|---:|---:|---:|
| 1 | 12 → 11 | 1.38 → 1.31 | 3.89 → 1.33 | 3,748 |
| 100 | 309 → 11 | 18.93 → 9.73 | 20.00 → 10.48 | 147,568 |
| 1,000 | 3,009 → 11 | 184.09 → 89.66 | 194.54 → 98.91 | 1,468,768 |

[基准测试](../tests/app-bootstrap.test.mjs)使用加密内存 SQLite、同一项目、每个会话两条消息。将本轮开始时的文件快照叠加在基线提交上作对照，交替运行前后版本，各取五次独立 Node 进程的中位数。用 `node --expose-gc --test --test-name-pattern='first APP_BOOTSTRAP' tests/app-bootstrap.test.mjs` 可复测当前版。每次仅测第一次主进程处理，计时排除建库、JSON 大小统计、IPC 传输和渲染。字节数按 UTF-8 JSON 计算。单会话 CPU 在早期单独测量时曾从 1.27 升至 1.83 毫秒，样本波动较大。

[变更读取](../src/shared/bootstrap.ts)和[工作区状态](../src/renderer/src/hooks/useWorkspaceData.ts)按通知类型合并 120 毫秒内的变更。前一批返回后再处理排队的通知。导航不会取消订阅。完整刷新保留正在流式输出的消息。

| 触发操作 | 读取范围 |
|---|---|
| 修改 MCP 或计划任务配置 | 只返回对应配置。1,000 会话且 MCP 列表为空时，1 次读取，0.19 毫秒，17 字节 |
| 修改会话标题、授权等元数据 | 会话与授权。相同样例下为 2 次读取，50.56 毫秒，679,380 字节 |
| 编辑项目或移动会话 | 同步项目、会话和授权 |
| 编辑主机或主机文件夹 | 同步主机、文件夹和授权，覆盖文件夹删除及跳板变化 |
| 分支、删除、改写消息、计划任务发起对话等 | 保留完整刷新 |

[增量测试](../tests/workspace-changes.test.mjs)会在误读消息正文、加载审计或执行自动归档时失败。浏览器另测通知合并、读取失败、切换页面和卸载。完整初始化仍会解码所有历史消息，元数据刷新仍会读取所有会话。未测真实磁盘冷启动。

## 抽屉与共享控件 · UI-4 / UI-5

| 指标 | 本轮开始 | 本轮结束 |
|---|---:|---:|
| 右侧抽屉、资源树、终端面板和两个标签菜单中的局部字号 | 64 | 0 |
| 全部 TSX 的静态 `text-[数字px]` | 567 | 503 |
| 其中旧倍率表未覆盖 | 48 | 45 |
| TSX 原生 button 标签 | 336 | 297 |
| App.tsx 行数 | 3,059 | 2,605 |
| RightDrawer.tsx 行数 | 2,316 | 1,907 |
| LocalFileTree.tsx 行数 | 658 | 448 |

- 抽屉拆出[工具入口](../src/renderer/src/components/DrawerLauncher.tsx)和[审计行](../src/renderer/src/components/DrawerAuditRow.tsx)。终端和抽屉共用[标签菜单](../src/renderer/src/components/TabContextMenu.tsx)。资源树共用文件行和授权标记。按操作、元数据、状态、数量等[文本角色](design/typography.md)控制显示。终端内容沿用用户配置，独立的 ReadOnlyTerminal 仍有旧样式。
- [布局状态](../src/renderer/src/hooks/useWorkspaceLayout.ts)集中处理拖动、折叠、全屏与快捷键。分隔条支持方向键、Shift 加速、Home 和 End。失焦与卸载恢复原光标和选择状态。修复快速切换后菜单误关及复制失败仍显示成功。
- 会话切换时立即隐藏旧临时目录，丢弃迟到的响应。抽屉按当前选择计算常驻授权，只合并本会话未过期的临时授权，避免撤销的条目再次出现。
- 外部 MCP 保留与 Skill 对齐的右侧操作区。启用后自动发现工具，关闭后隐藏标签。设置页回归覆盖旧请求迟到与服务地址变更。

## 命令与 MCP 管理 · AG-6

[命令工具](../src/main/agent/command-tools.ts)和[MCP 管理工具](../src/main/agent/mcp-management-tools.ts)各拆出 5 个。`tools.ts` 从 3,738 行降至 2,745 行。沿用第三轮的空会话预算口径，首步可见 26 个工具，工具定义估算 5,382 tokens，系统提示估算 5,129 tokens，均未增加。

- 前台命令和交互输入同时响应运行与单次调用的取消。已成功启动的后台任务保持独立。列出、输入和关闭旧会话时检查所属会话及资源权限。审批结束后再次核对目标授权。
- 工具调用回放核对参数。MCP 更新、删除和测试在审批后复核配置，防止覆盖并发编辑。禁用本机访问时隐藏并限制 stdio 服务。URL 摘要移除用户信息与片段，遮蔽查询参数值。路径及命令参数仍可能包含敏感文本。
- [命令回归](../tests/agent-command-tools.test.mjs)与[MCP 回归](../tests/agent-mcp-management.test.mjs)使用本地夹具，无真实凭据或生产服务。

## 集成验收与下一批

在 macOS arm64、Node 24.18.0、pnpm 11.22.0 上运行 `pnpm typecheck`、`pnpm test`、`pnpm test:ui`、`pnpm build`、`node tests/check-query-worker.mjs` 和 `git diff --check`。526 项自动化测试中 525 项通过，跳过 1 项 Windows PowerShell 专项。Chrome 验收保存 42 张截图，其中抽屉 10 张。使用 `GGTERM_UI_SCREENSHOTS=/tmp/ggterm-ui pnpm test:ui` 可复现。抽屉场景覆盖 276 和 540 像素，布局测试覆盖 410 和 1,320 像素。Chrome 使用合成事件和只读终端，未验证真实输入法、系统快捷键或真实主机。

1. **UI-4 / UI-5**　迁移聊天区与独立只读终端的文本角色，继续拆分 CenterStage，覆盖长消息、代码块和窄屏标签。
2. **AG-3 至 AG-6**　拆分主机及项目资产工具，复核 URL 路径、命令参数与审计输出的敏感信息处理，补真实模型发现率和并发大 JSON 内存测试。
3. **INT-4 / OPS-5**　按会话 ID 缩小元数据刷新范围，测量磁盘冷启动、IPC 与首屏渲染，再评估按需加载历史。补 Windows、真实网络抖动及慢盘导出回归。
