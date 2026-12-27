# GGTerm2 重构审查记录

基线为 `92d509f`，包版本 2.0.3。对应的[重构计划](refactor-plan.md)按问题编号安排负责人、依赖和回归测试。统计固定在此提交，后续工作区快照的复验结果单独列出。

**首要风险是操作由谁批准，以及停止后还会不会执行。** 两个并发会话可以读到同一份动态审批策略。SSH 等待连接期间收到取消，连接返回后仍可能发出命令。这两项建议优先于组件迁移和大文件拆分。

## 范围与证据

- 阅读了从 `d4edbb5` 到 `92d509f` 的 154 条提交记录，按文件变动频次筛选，再对重点路径用历史差异和逐行归属核对。共 352 个跟踪文件。扫描 `src` 下全部 231 个 TS、TSX、CSS 文件，共 104,727 行，其中渲染层 57,014 行、主进程 36,211 行、共享层 10,813 行、预加载 689 行。统计采用文本分行，包含注释、空行和语言包。
- 将候选重复片段与调用方一起核对。以连续 8 行相同有效文本为候选，去掉首尾空白、空行、单独的符号行、注释开头和 import 开头，排除英语词条文件。单文件相似实现另用同名函数、交互行为及历史核验。匹配行数不能直接换算成可删除代码量。
- 本机 Node 24.18.0、pnpm 11.22.0。类型检查通过。84 个测试文件共 307 项，306 通过，0 失败，1 项 Windows PowerShell 用例因平台跳过。以 `git archive` 导出基线，复用本机依赖执行 `electron-vite build` 成功。隔离目录下的 pnpm 包装命令因依赖目录是外部软链拒绝执行，使用了项目 build 脚本对应的本地二进制。
- 额外复验了含设置页、国际化、桥接、Vite 配置等 6 个并行修改文件的隔离快照。类型检查与构建通过，新增的国际化测试也通过。全套首次 308 项中 306 通过、1 失败、1 跳过，重跑 307 通过、1 跳过。见 R9。离线复核脚本在两份快照的输出一致。
- **复现**表示实际运行了内存数据库、SDK 模拟模型、隔离临时文件、IPC 或传输替身。**静查**表示由源码和调用链确认，未复现完整用户场景。没有连接生产主机、外部模型或真实 MCP 服务，没有验证桌面端视觉、签名安装、跨平台升级和长时间运行。测试通过仅代表现有断言通过。
- 优先级为本轮建议。P0 影响执行权限或用户停止指令，建议发布前修复。P1 影响数据、任务状态或关键功能。P2 为性能、交互与维护问题。表中行号固定在上述基线。

### 如何复核

随交付附上独立的 `ggterm-audit.mjs` 和 `baseline.json`，未加入应用依赖或测试入口。在装好项目依赖的仓库根目录运行 `node /path/to/ggterm-audit.mjs`，将路径换成脚本所在位置。脚本输出观察值，方便后续编写回归断言。使用内存 SQLite、临时目录、模拟模型及 SSH/MCP 替身，依赖基线的内部接口。R9 属于项目原有的 SSH 本地回环集成测试，需另行运行 `node --test --test-name-pattern='ssh Python' tests/shell-python.test.mjs`。

## 1. 执行、并发与数据

| 编号 | 触发条件与观察 | 证据与修复方向 |
|---|---|---|
| **R1 · P0** | **复现** 同一个运行时中启动严格模式 A，再启动宽松模式 B。拦截 A 的只读工具入口，读取其策略回调，返回值从 `confirm-all` 变为 `full-auto`。未执行实际运维命令。计划任务有独立保存的策略，能与手动会话并行。 | [单例创建](../src/main/index.ts#L520) → [共享字段](../src/main/agent/runtime.ts#L612) → [每轮覆盖](../src/main/agent/runtime.ts#L1160) → [闭包读取](../src/main/agent/runtime.ts#L848)。[子任务](../src/main/agent/subagent-manager.ts#L636)也继承同一回调。把策略绑定到运行实例。全局默认值、显式更改当前运行、计划任务策略须分开。 |
| **R1b · P1** | **静查** 审批缓存、等待队列和活跃集合只用 `toolCallId`。不同轮次复用 ID 时，旧结论会参与新轮判断。切换宽松模式还会批量同意所有未强制审批的待办。 | [ApprovalGate](../src/main/agent/approval-gate.ts#L180)、[缓存命中路径](../src/main/agent/tool-runtime.ts#L854)、[设置入口](../src/main/ipc/handlers.ts#L3018)。用运行作用域内的调用标识，重复请求再校验动作与目标一致性。完成后回收，保留同一次调用重试的幂等性。 |
| **R2 · P0** | **复现** 在获取 SSH 连接租约期间取消，替身返回租约后仍收到 **1 次** `exec`。只证明提交了请求，无法据此断言远端已执行成功。 | [ssh-manager.ts 616–653](../src/main/ssh/ssh-manager.ts#L616) 仅在等待前检查。取得租约后、调用前再次检查。已派发的命令单独报告停止结果或未知状态。 |
| **R3 · P1** | **复现** 在真实 IPC 处理器中用模拟运行时调用 `onFailure`，最终消息为 `failed`，任务却是 `completed`。复用同一会话连续执行时，第二次虽报忙，结束后仍有 1 条消息处于生成中。 | [流结束通知](../src/main/ipc/handlers.ts#L453)按 threadId 写完成，[任务发起](../src/main/ipc/handlers.ts#L2248)绕过普通消息的忙碌判断，[消息写入](../src/main/ipc/handlers.ts#L2238)早于 [turns.begin](../src/main/ipc/handlers.ts#L2648)。以运行 ID 和消息 ID 关联真实终态，先占用再写入。 |
| **R3b · P1** | **静查** 重启会丢掉内存里的任务映射，定时器跳过数据库中仍为 `running` 的任务。**复现** 关闭“在此电脑上运行”后传给运行时的本地目录仍有 1 个。未执行本机命令。 | [定时器](../src/main/ipc/handlers.ts#L1188)、[任务设置](../src/main/ipc/handlers.ts#L2257)、[默认目录](../src/main/ipc/handlers.ts#L2600)、[UI 开关](../src/renderer/src/components/ScheduledTasksView.tsx#L510)。应明确开关控制的是本机执行还是目录继承。恢复中断记录时避免自动重放可能已执行的变更。 |
| **R4 · P1** | **复现** SDK 取走插话后、确认送达前，编辑显示成功，实际已取走原文。移除后原文仍送达，界面记录为空。用队列手动控制时序，真实窗口出现频率未测。 | [takeMessages](../src/main/agent/thread-turns.ts#L163)、[remove/edit](../src/main/agent/thread-turns.ts#L273)、[送达记录](../src/main/agent/runtime.ts#L1320)。处理底层编辑和撤回失败，进入发送阶段后冻结原文，以 SDK 回执维护显示与历史的一致性。 |
| **R5 · P1** | **复现** 有根目录 A 和子目录 B，Agent 将 A 移入 B，返回成功，库内形成 A ↔ B。**静查** 选择器遇到环内主机时路径循环没有退出条件。未在真实应用中触发死循环。 | [update_folder](../src/main/agent/tools.ts#L1727)、[数据库更新](../src/main/db/database.ts#L1555)、[HostPickerModal](../src/renderer/src/components/HostPickerModal.tsx#L51)。在写入层拒绝后代作为父级。读取共用已有的[带环检测的路径函数](../src/shared/host-utils.ts#L269)。 |
| **R6 · P1** | **复现** 本地编辑器使用的读写函数读取带 BOM 的 UTF-16LE、UTF-16BE 和 UTF-8 文本 A，追加 B 后三者均写成 `41 42`。UTF-16LE 原本应为 `FF FE 41 00 42 00`。 | [解码](../src/shared/local-file-format.ts#L39)未返回编码，[编辑器](../src/renderer/src/components/FileEditorModal.tsx#L105)仅恢复换行，[保存](../src/main/local/local-files.ts#L256)直接写字符串。读写协议携带编码、BOM 和换行，未知编码保留只读。 |
| **R7 · P1** | **静查** IPC 删除先删库再中断。Agent 删除其他会话还跳过排队消息、交互请求与调试记录清理。**复现** 内存库删除后，模拟迟到的消息写入触发 `FOREIGN KEY constraint failed`。完整取消竞态未做桌面复现。 | [IPC 删除](../src/main/ipc/handlers.ts#L2143)、[工具删除](../src/main/agent/tools.ts#L2522)、[完成写入](../src/main/ipc/handlers.ts#L2727)。统一关闭入口，阻止新工作，取消并等待活动写入，保护迟到回调，再删除数据库与资源。 |
| **R8 · P2** | **复现** SFTP 的 `stat` 成功但条目为普通文件，`mkdir` 仍返回成功。 | [ssh-manager.ts 1408–1446](../src/main/ssh/ssh-manager.ts#L1408)。检查条目类型，区分不存在和权限错误，并发创建后再次核验。Agent 和 Gateway 共用此路径。 |
| **R9 · P1 待定位** | **间歇失败** 在含并行修改的快照上，SSH 回环 PTY 粘贴 10,000 个中文字符，Python 返回 `MATCH 10007 False`。同一快照整套重跑通过，原基线单项连续 3 次通过。两个快照的测试、SSH 与 Shell 文件没有差异。 | [测试断言](../tests/shell-python.test.mjs#L137)、[写入分块与节奏](../src/main/shell/shell-input.ts#L119)，历史 `10121e4`。在 Python 3.14.7 上核对传输字节、粘贴边界和回显时序。尚不能判定应用、解释器或测试等待条件哪一处导致失败。 |

## 2. Agent、MCP 和上下文

**已有基础可以保留。** `tool_search` 已能在下一步暴露延迟工具。浏览器、SFTP 和子任务控制也已有状态门槛。外部 MCP 普通长文本会落盘，模型拿到路径。原生历史收集器会调用工具的 `toModelOutput`。主要缺口集中在混合结果、跨轮可用性和未定义模型输出的工具。

| 编号 | 触发条件与观察 | 证据与修复方向 |
|---|---|---|
| **A1 · P1** | **复现** MCP 同时返回文本 `200 items` 和 `structuredContent.rows` 的 200 条记录。执行对象仍有 200 条，模型只收到 9 字符说明，也没有数据文件可查。 | [内容选取](../src/main/plugins/mcp-agent-tools.ts#L48)、[落盘](../src/main/plugins/mcp-agent-tools.ts#L172)、[模型输出](../src/main/plugins/mcp-agent-tools.ts#L204)。文本说明和结构化数据分开保存。按数据体决定交付，重复内容去重，有输出 schema 时校验。参见 [MCP 结构化结果规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。 |
| **A1b · P1** | **复现** 短 JSON 文本里的整数 `9007199254740993` 经内联解析变为 `9007199254740992`。32,000,001 字符的结果会截断，文件末尾出现截断标记，模型却被告知结果完整。 | [解析](../src/main/plugins/mcp-agent-tools.ts#L98)、[截断](../src/main/agent/tool-runtime.ts#L129)、[完整性说明](../src/main/plugins/mcp-agent-tools.ts#L236)。保留原始文本，超出安全整数范围时按无损文本处理。标明实际长度、截断及可恢复性。参见 [MDN 的 JSON 数值精度说明](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse)。 |
| **A2 · P1** | **复现** 将会话的 `tmp/mcp-results` 目录修改时间置为 25 小时前，运行维护后普通 201 字符的结果文件消失。**静查** 历史仍存绝对路径，分支直接复制记录，删除原会话还会使分支引用失效。 | [临时目录](../src/main/plugins/mcp-agent-tools.ts#L119)、[维护](../src/main/local/storage-maintenance.ts#L50)、[历史复制](../src/main/db/database.ts#L2393)。清理以整个子目录的修改时间为准，并非每个文件严格存活 24 小时。把需回放的结果移入会话 artifacts，明确过期、分支和删除语义。 |
| **A3 · P1** | **复现** 单个已结束子任务，24 个步骤，每步 12,000 字符。模拟模型下一步的 tool 消息序列化后，`list_subagents` 为 **97,927 字符**，含 8 份输出，`wait_subagents({})` 为 **293,213 字符**，含 24 份输出。当前没有运行中的子任务。 | [步骤保存](../src/main/agent/subagent-manager.ts#L718)、[列表及等待](../src/main/agent/tools.ts#L4583)、[返回所有存档](../src/main/agent/subagent-manager.ts#L1437)、[回放截断](../src/main/agent/model-transcript.ts#L77)。模型只需要状态、问题、结论与证据引用。保留 UI 轨迹。统一处理 spawn、message、list、wait、stop。 |
| **A4 · P1** | **复现** 7 条用户和助手交替消息，第 5、7 条附图。无压缩时送入模型 2 张，自动压缩保留第 5–7 条却只剩 1 张，复用摘要也只剩 1 张。手动压缩仅保留第 7 条时为 0 张。原始存档未被删除。 | [合并摘要](../src/main/agent/runtime.ts#L1017)仅拼接文本，丢掉首条保留消息的 images 等字段。保持用户消息原对象所承载的信息，检查自动、手动、复用和取消四条路径。 |
| **A5 · P1** | **复现** 模拟 MCP 返回两页工具及 `nextCursor`，连接测试和运行时都只看见第一页。**静查** 会话存在时复用已缓存清单，未处理目录变更通知。 | [测试连接](../src/main/plugins/mcp-client-manager.ts#L107)、[运行时建连](../src/main/plugins/mcp-client-manager.ts#L161)。已装的 `@ai-sdk/mcp@2.0.119` 中 `listTools()` 返回单页，`tools()` 才自行翻页。复用带页数上限和重复游标保护的枚举器。参见 [MCP 分页规范](https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination)。 |
| **A6 · P1** | **静查** 精确计算被指定为本机任务，同时主提示、上下文和参数说明要求未指定本机时先询问。子 Agent 被要求调用 `request_secret`，但其工具构建禁用了该工具，执行器也未配置相应 gate。 | [计算指引](../src/main/agent/llm-helpers.ts#L21)、[主提示](../src/main/agent/runtime.ts#L106)、[目标说明](../src/main/agent/tools.ts#L2555)、[子提示](../src/main/agent/subagent-manager.ts#L67)、[子工具集](../src/main/agent/subagent-manager.ts#L774)、[能力开关](../src/main/agent/tools.ts#L717)。按角色与能力组装指引，敏感操作交回主 Agent。 |
| **A7 · P2** | **复现** 空白上下文用量预览调用 1 次 `getBindings`。**静查** 预览、主任务、子任务都等待绑定。冷启动依次等待每个启用服务，已有会话会复用。定义延迟加载没有消除首次连接等待。 | [App](../src/renderer/src/App.tsx#L409)、[预览](../src/main/agent/runtime.ts#L694)、[执行](../src/main/agent/runtime.ts#L1249)、[连接循环](../src/main/plugins/mcp-client-manager.ts#L210)。预览使用目录快照，后台有界刷新。避免无关服务阻塞首步。 |
| **A8 · P2** | **复现** 无外部工具时，搜索“删除会话”得到 2 个会话工具和 6 个本地文件工具，缺少 `delete_thread`。英文 `delete thread` 能命中。 | [别名与打分](../src/main/agent/tool-loading.ts#L70)把“删除”扩展为一组本地文件动作。先区分对象和动词，按精确名称、领域与动作匹配排序，再做描述兜底。模型下一步看到的集合不代表排名顺序。 |
| **A9 · P2** | **静查** 开始压缩时只估计历史，实际用量还包含系统指令、工具定义与动态作用域。单独的用户附件没有计入普通用户文本预算。只尝试一次切分，失败后继续使用原历史。 | [估算器](../src/main/agent/context-compactor.ts#L76)、[压缩触发](../src/main/agent/runtime.ts#L1031)、[校准](../src/main/agent/runtime.ts#L1362)。[架构文档](ARCHITECTURE.md)约定的 60% → 45% → 30% 多次切分没有完整实现。预留输出并在每个模型步骤检查预算。 |
| **A10 · P1** | **静查** 外部服务的 `readOnlyHint` 直接决定只读分类，自动模式据此决定是否需要进一步评估。没有在此路径区分服务信任级别。 | [读取注解](../src/main/plugins/mcp-client-manager.ts#L227)、[分类](../src/main/plugins/mcp-agent-tools.ts#L168)、[执行策略](../src/main/agent/tool-runtime.ts#L900)。在用户明确授权的服务和操作范围内采纳注解。其余交给本地审批策略。参见 [MCP 工具注解信任要求](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。 |

空库、无外部工具、无主机和浏览器页面时，主 Agent 配置含 88 个内置工具，37 个延迟、20 个按状态隐藏。首步可见 31 个内置工具及 `tool_search`。项目自身估算工具定义约 8,903 tokens，系统指令及作用域约 5,400 tokens。后者会随目录长度和环境变化。两者都不是供应商实测账单值。上表中的大结果数字是单条模型消息 JSON 的字符数。

## 3. UI 与重复实现

对 75 个 TSX 文件匹配 `text-\[([0-9.]+)px\]`、`<button\b`、`<Modal\b`、`<ConfirmDialog\b`。结果为源码出现次数，不代表实际渲染次数或可以直接替换的数量。

| 编号 | 范围与发现 | 优先处理位置 |
|---|---|---|
| **U1** | 59 个文件、1,071 处显式字号、23 种数值。现有倍率规则漏掉 8 种数值，涉及 31 个文件的 97 处。标准与大号下，草稿弹窗标题均为 18px，确认弹窗标题从 18.5px 变为 21.09px。按 CSS 计算，未做像素截图。 | [倍率与逐类覆盖](../src/renderer/src/styles/app.css#L1958)、[草稿标题](../src/renderer/src/components/DraftSessionDialog.tsx#L30)、[确认标题](../src/renderer/src/components/ConfirmDialog.tsx#L38)。裸字号最多的四处为 ExtensionsSettings 75、CenterStage 69、HostEditorModal 66、SecondaryViews 64。 |
| **U2** | 58 个文件内 487 处原生按钮。至少 5 处图标按钮使用完全相同的长类名。剪贴板写入与 1.5 秒复位也重复。 | [确认](../src/renderer/src/components/ConfirmDialog.tsx#L42)、[选择主机](../src/renderer/src/components/HostPickerModal.tsx#L319)、[草稿](../src/renderer/src/components/DraftSessionDialog.tsx#L32)、[凭据](../src/renderer/src/components/BrowserCredentialsModal.tsx#L203)、[面板](../src/renderer/src/components/PaneToggleButtons.tsx#L14)。对照 [CopyButton](../src/renderer/src/components/CopyButton.tsx#L5) 和 [CopyTextButton](../src/renderer/src/components/SecondaryViews.tsx#L186)。 |
| **U3** | 已有 17 处 Modal 和 11 处 ConfirmDialog。静查发现 `dismissible=false` 会关闭 Escape 监听，遮罩处理仍只判断 `closeOnBackdropClick`。已有焦点归还，缺少统一的进入和 Tab 循环。 | [Modal](../src/renderer/src/components/Modal.tsx#L70)、[useDismissable](../src/renderer/src/hooks/useDismissable.ts#L25)、[调用点](../src/renderer/src/components/HostPickerModal.tsx#L301)。[图表](../src/renderer/src/components/ChartBlock.tsx#L719)和[拓扑](../src/renderer/src/components/TopologyDiagram.tsx#L234)重复维护全屏状态、Portal、退出动画与键盘。 |
| **U4** | 侧栏、资产页均维护可见行、锚点、Shift 范围和 Ctrl/Cmd 增选。拖放编码都支持多 ID 与旧单 ID，接收 JSON 字符串时行为不同。 | [LeftSidebar](../src/renderer/src/components/LeftSidebar.tsx#L760)、[SecondaryViews](../src/renderer/src/components/SecondaryViews.tsx#L996)、[host-drag](../src/renderer/src/utils/host-drag.ts#L51)、[thread-drag](../src/renderer/src/utils/thread-drag.ts#L40)。复用选择逻辑与行布局，保留不同键、MIME 和业务行为。 |

**U1 的迁移依据。** [监控卡片](../src/renderer/src/components/metrics/MetricHostCard.tsx#L135)有 21 处局部字号，共 7 种，18 处未被现有倍率规则覆盖。同样的 10.5px 同时用于[地址和采样时间](../src/renderer/src/components/metrics/MetricHostCard.tsx#L164)、[系统信息的字段名和字段值](../src/renderer/src/components/metrics/MetricHostCard.tsx#L175)，[仪表盘读数](../src/renderer/src/components/metrics/MetricRingGauge.tsx#L113)也使用了这个字号。若按数字批量映射，后续调小辅助信息会连带缩小读数。建议按文本用途划分角色，保留小卡片的紧凑排版。数值种类仅用于清点，验收看角色使用、缩放和可读性。

## 4. 重复业务逻辑、性能与发布

| 编号 | 证据 | 改动边界 |
|---|---|---|
| **D1** | [用户选择过期](../src/main/ipc/handlers.ts#L2898)与[密码过期](../src/main/ipc/handlers.ts#L2969)有 36 行连续有效文本一致。启动恢复也重复判断存活请求。[SSH 主进程](../src/main/ssh/ssh-manager.ts#L198)与[共享函数](../src/shared/ssh-errors.ts#L48)的跳板认证覆盖逻辑相同。 | 抽出消息状态归约函数，保留凭据生命周期独立处理。复用 `applySshSecretToHop`。 |
| **D2** | [Agent](../src/main/agent/tools.ts#L5275)和 [MCP Gateway](../src/main/plugins/mcp-gateway.ts#L1082)的端口映射定义重复。二者都只描述到应用退出，遗漏[规则持久化与重启恢复](../src/main/ssh/port-forward-manager.ts#L124)。主提示把 close 描述为停止，实际 [close 会删规则](../src/main/ssh/port-forward-manager.ts#L691)，UI 可单独停用。 | 共用字段校验和生命周期说明，保留各入口的授权、审计和返回包装。暂停、恢复与删除应区分，验证重启后状态。 |
| **D3** | [Agent 资产处理](../src/main/agent/tools.ts#L157)与[导入](../src/main/local/host-assets-import.ts#L274)分别维护账号、地址与跳链归一化。前者需继承缺省值，后者需修复无效数据并警告。[前台命令](../src/main/agent/tools.ts#L2603)和[后台命令](../src/main/agent/tools.ts#L2720)重复目标解析与审批构造。 | 共享默认项唯一性、ID 去重、参数约束和命令审查构建。保留导入修复策略、编辑继承语义、前后台超时与存活策略。 |
| **D4** | 命令活跃输出按 [180ms](../src/main/agent/tool-runtime.ts#L47) 刷新。[每次 part 更新](../src/main/ipc/handlers.ts#L2692)为定位单条消息而[读取并解码整段历史](../src/main/db/database.ts#L2484)。[每步工具激活](../src/main/agent/runtime.ts#L907)调用 [listRuns](../src/main/agent/subagent-manager.ts#L268)，从[全库子任务](../src/main/db/database.ts#L2705)中过滤。 | 用单条查询、按会话存在性查询和活动消息快照。该发现针对 part 更新，不涉及每个文本 token。用查询计数和事件循环延迟验证，卡顿幅度尚未测量。 |
| **D5** | [会话导出](../src/main/thread-export.ts#L52)汇集消息、模型历史、审计全文、调试轮次与排队输入，再[一次性序列化](../src/main/ipc/handlers.ts#L2108)。[存储维护](../src/main/local/storage-maintenance.ts#L36)在主进程同步遍历、计算目录大小和回收空间。 | 建议分离分享与诊断导出，显式选择敏感字段，分批读取和写入。维护先测耗时再拆分，保留数据库单写入者。参见 [Electron 主进程性能建议](https://www.electronjs.org/docs/latest/tutorial/performance)。 |
| **D6** | 构建警告显示 [App](../src/renderer/src/App.tsx) 动态加载 HostPickerModal，另有编辑器、端口映射、快速连接、指标面板静态引用。主渲染 JS 约 3.24 MB，另有独立的高亮与布局分块。手动[发布工作流](../.github/workflows/release.yml#L70)缺少本地 [ship](../scripts/ship-local.mjs#L32) 的类型和测试检查。 | 按实际入口统一导入策略。分块大小为构建产物，不能直接推算启动时延。共享 CI 校验，应在创建草稿和签名前运行。 |

## 5. 提交历史揭示的交叉影响

基线之前最近的本地标签为 `v2.0.2`，之后的 16 个提交改动 63 个文件，新增 4,586 行、删除 478 行。下表给出关键演变，前一项通常建立能力，后续功能改变了原有假设。提交关联用于定位复核范围，不能单凭提交标题认定回归来源。

| 历史路径 | 留下的检查点 |
|---|---|
| `27c0d5a` 动态审批 → `acfd459` 按线程串行 → `30a1bcd` 计划任务 | 单线程串行仍允许跨线程并发。R1、R3 要用两个不同策略的运行一起测。 |
| `b0590dc` 终端与连接 → `c6f12ac` 取消与资源授权 → `bfaee2e` 会话统一 | 共享连接租约和单个操作的取消是两个生命周期。R2 应保留其他共享者。 |
| `d4edbb5` 本地目录遍历 → `a43741c` 统一主机选择器 | 统一入口扩大了路径算法的使用范围。R5 应同时保护写入和旧数据读取。 |
| `8fba811` 字号规则 → `e2fdccb` 侧栏选择 → `495e14d` 资产多选与拓扑 → `e70fc25` 图表 | 字号、列表行为、全屏逻辑沿功能页复制。U1–U4 从已有组件逐步合并。 |
| `b41c109` 交互选择 → `bf130ef` 密码请求 → `1667ac7` 子任务执行详情 | UI 需要完整追踪，模型和不同角色只需要部分字段与能力。A3、A6 分开建模。 |
| `7ef63d7` 原生工具历史 → `7831d81` 审计输出 → `a33ca36` 延迟加载和大输出 → `59e552d` 结构化结果与导出 → `92d509f` 回放对齐 | 实时模型、历史、UI、审计、导出共用一条执行结果。A1–A4 验收要逐个检查出口。 |
| `c277500` 精确计算 → `e9debd6` 本机计算 → `a33ca36` 本地查询大结果 | 计算规则变更后，主提示、动态范围、子提示与工具说明要同步。 |
| `237a91d` Gateway 暴露端口映射 → `33f344c` 持久化 | 生命周期改变时，工具说明、审批文案和 UI 操作必须一同更新。 |

最常变化的入口为 App.tsx 57 次、RightDrawer.tsx 和 handlers.ts 各 48 次、app.css 46 次、shared/ipc.ts 和 state/bridge.ts 各 45 次。27 个源码文件超过 1,000 行，15 个超过 2,000 行。拆分顺序应优先考虑行为出错和多人同时修改的概率，行数只用于定位。
