# GGTerm2 第二轮重构与验收

基线为 `92d509f` 上的[首轮工作区](refactor-progress.md)。沿用[分阶段计划](refactor-plan.md)的任务编号。三个子 Agent 负责设置与扩展、模型预算与工具、SSH 与交互状态。主 Agent 负责 IPC、数据库、导出、共享协议、会话事件与交叉验收。改动保留在原工作区，未提交或发布。

下批工作的实施结果见[第三轮重构与验收](refactor-round-3.md)。

## 本轮变化

| 观察项 | 首轮结束时 | 本轮结束时 |
|---|---:|---:|
| 设置、扩展、浏览器设置、选择器的局部字号 | 169 | 0 |
| 图表与拓扑组件的局部字号，含 SVG | 32 | 0 |
| 全部 TSX 的 `text-[数字px]` | 998 | 803 |
| 其中旧倍率表未覆盖 | 69 | 53 |
| TSX 原生 button 标签 | 478 | 423 |
| 首步可见工具数 | 26 | 26 |
| 首步工具定义估算 tokens | 5,356 | 5,349 |
| 系统提示估算 tokens | 5,072 | 5,102 |
| 自动测试通过 / 跳过 | 413 / 1 | 463 / 1 |

局部字号统计包含 TSX 里的类名与内联字号。全局像素类统计只计 `text-[数字px]`，不计 6 处 SVG 内联字号。图内刻度、终端网格和用户内容有单独规则。原生按钮计数仅用于排查复用机会。模型估算采用首轮相同的空会话，启用子 Agent，无授权主机、浏览器页面与外部服务。首步工具定义的测试上限仍为 6,232。未使用生产模型或计费数据。

### 界面与交互 · UI-2、UI-4、UI-5

- [设置控件](../src/renderer/src/components/SettingsControls.tsx)统一分区、设置行、开关、单选组和反馈。设置、扩展、浏览器密码管理及 Select 按页面标题、字段、条目、说明、状态等[文本角色](design/typography.md)排版，保留紧凑密度与用户缩放。侧栏和常规页均支持切换语言。修复英文搜索定位与网站、账号计数的单复数。
- [FigureCard](../src/renderer/src/components/FigureCard.tsx)复用卡片和全屏弹层、焦点恢复及关闭动画。图表保留悬浮读数，拓扑保留缩放和平移。窄视口按原始比例打开时可横向滚动。
- [useThreadEvents](../src/renderer/src/hooks/useThreadEvents.ts)接管七类桥接事件，统一消息、未读、子任务与审计更新。设置页打开时收到回复不会误清未读。结束后忽略迟到的文本增量，仍可更新子任务，失败终态同步给界面。
- [浏览器验收入口](../tests/check-ui.mjs)覆盖原 96 个排版场景、新增 240 个设置布局场景，以及弹窗、范围选择、会话事件、导出与全屏交互。截图生成方式见[排版规范](design/typography.md)。用同源框架验证 410 像素的实际宽度，防止顶层浏览器窗口的最小尺寸掩盖裁切。

### 工具与上下文 · AG-3、AG-5、AG-6

- [逐步预算](../src/main/agent/step-budget.ts)按端点、供应商与模型区分校准。子任务按实际所用模型计算系统指令、可见工具、当轮新发现的定义、历史、附件和输出预留。空间紧张时停止调用工具并收尾，连收尾都放不下时明确失败。[子任务测试](../tests/subagent-budget.test.mjs)覆盖切换模型、续跑、长工具链、大图片、审批和终步。
- [五个内置工具](../src/main/agent/builtin-result-output.ts)接入模型结果转换，覆盖 `exec_command`、`run_background_command`、`write_stdin`、`local_read_file` 与 `sftp_read`。普通小结果保持原形。序列化超过 4,096 字节时，优先保存大字段，向模型返回预览、进程状态及结果 ID。此阈值决定是否转存。UI 与审计仍按原契约展示。禁用本机执行或转存失败时提供有限预览，禁止自动重跑。
- Shell 直接[标明截断](../tests/exec-truncation.test.mjs)，避免日志文本误判。截断片段不能当完整文件统计。通过 `tool_search` 发现 [query_tool_result](../src/main/agent/result-query.ts)，按字段、条件、分组或分页取回结果。用 `rawOffset` 提取数字原文或超长行，每次至多 500 个 UTF-16 单元，按返回游标继续。分块扫描仍需统计原文总长度。结构化查询仍会在主进程中解码完整文件。
- 复用原有 MCP 存储目录与配额。实时 SDK 和历史回放复用同一次转换。[分支测试](../tests/mcp-results.test.mjs)删除原文件后仍能查询副本，失效引用移除源路径，普通文件引用保持不变。
- [端口转发定义](../src/main/ssh/port-forward-definitions.ts)和列表筛选由 Agent 与 Gateway 共用。两端各自校验主机、凭据和调用权限。保留四个旧工具名，明确 `close_port_forward` 会永久删除已保存的规则。临时停用应使用应用界面。

### 交互状态与 SSH · D1、OPS-5

- 密码和选择请求共享[等待与回执逻辑](../src/main/agent/interaction-gate.ts)。[过期状态处理](../src/main/agent/interaction-state.ts)核对会话、消息和调用 ID。旧审批不会结束仍有其他有效请求的消息。跨页审计直接按标识查询，避免只检查最近 100 条。IPC 清理时取消标题回填，防止数据库关闭后继续访问。[回归用例](../tests/interaction-state.test.mjs)覆盖同 ID 并发、启动恢复与迟到回执。
- **R9 已复现并修复。** macOS 上的 Python 3.14 交互终端在读取停顿后，可能于第 1,022 字节拆开中文字符。本机与回环 SSH 均复现过 `MATCH 10007 False`。当时发送和读取的 30,018 字节相同，分段解码产生替换字符。
- [输入处理](../src/main/shell/shell-input.ts)只在 Python PTY 检测到括号粘贴和重绘信号后，将长 Unicode 粘贴拆成不超过 512 字节的完整帧，逐帧确认重绘。单帧超时 5 秒或丢失粘贴状态时阻止排队的回车，使用 raw 模式发送 Ctrl+C 清空后恢复。其他终端保留原路径。
- [压力测试](../tests/shell-python.test.mjs)分别注入 0 次和 7 次读取停顿。本机、SSH 共四组均为 61 个完整帧、30,738 字节、0 个替换字符，结果为 `MATCH 10000 True`。高延迟链路会增加逐帧等待成本，尚未测量。

### 会话导出 · INT-4

[导出对话框](../src/renderer/src/components/ThreadExportDialog.tsx)和 [IPC](../src/main/ipc/thread-export.ts)默认选择分享版，省略模式的旧调用也使用该默认值。分享版只输出格式、版本、已结束且未失败的对话角色与正文。**正文内的敏感信息仍会保留。** 诊断版需显式选择，沿用 v1 格式，可能含原始命令和输出、附件、模型历史、项目配置、排队消息与调试记录。两种文件均为明文 JSON。

[写入器](../src/main/thread-export.ts)从独立只读 SQLite 快照逐行迭代，调试记录按轮处理。到 64 个片段或 128 KiB 后刷新，单条超大记录仍可能超过阈值。在同目录创建临时文件，同步并关闭后改名。取消、失败时清理临时文件，保留原目标。原窗口可取消导出，关闭会话时检查生命周期。[文件测试](../tests/thread-export-stream.test.mjs)与 [IPC 测试](../tests/thread-export-ipc.test.mjs)验证字段白名单、导出中途写入、失败、取消和删除。

#### 本机导出对照

每种方式使用三个独立 Node 进程，取各列中位数。1,000 条合成消息及其模型记录，生成的紧凑 JSON 都为 24,760,230 字节。对照使用保留的同步 v1 接口一次组装整包。峰值 RSS 包含测试进程与 SQLite，最长间隔由 1 毫秒定时器采样。分批写入降低了长时间阻塞与内存峰值，CPU 用量有所上升。

| 方式 | 总耗时 | CPU 时间 | 最长计时器间隔 | 进程峰值 RSS |
|---|---:|---:|---:|---:|
| 一次组装 | 142 ms | 150 ms | 100 ms | 361 MiB |
| 分批写入 | 147 ms | 194 ms | 2 ms | 262 MiB |

```sh
node --expose-gc tests/benchmark-thread-export.mjs bundle
node --expose-gc tests/benchmark-thread-export.mjs stream
```

## 整体验收与下一轮

本机 macOS arm64、Node 24.18.0、pnpm 11.22.0、Python 3.14.7。类型检查、`pnpm test:ui`、`pnpm build` 与 `git diff --check` 通过。`pnpm test` 共 464 项，463 项通过，0 项失败，跳过 Windows PowerShell 专属用例。Chrome 使用合成输入和隔离数据。未连接真实业务主机，未运行远端 CI、签名或发布。

1. **UI-4 / UI-5**　下批迁移主机资产与编辑器，再处理侧栏、抽屉和聊天。继续拆分 App、CenterStage、SecondaryViews。补桌面快捷键、真实输入法和终端重排检查。
2. **AG-3 至 AG-6**　补浏览器工具等输出协议，继续拆命令、文件和资产工具。测量接近文件配额时的结构化查询开销，评估流式解析或后台线程。用真实模型评估检索成功率与预算偏差。
3. **OPS-5 / INT-4**　补高延迟 SSH、Windows 实机和跨平台包验证。覆盖超大单条记录、慢磁盘、长读事务与维护并发，补首屏启动基线。
