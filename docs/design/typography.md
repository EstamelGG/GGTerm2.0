# 界面文本角色

组件根据文字的用途选择角色。[排版表](../../src/renderer/src/styles/typography.css)统一维护字号、行高和默认字重。主机名、命令、地址等内容仍可加 `font-mono`。文字颜色沿用主题变量，视觉层级不改变 HTML 标题或表单标签的语义。

| 位置 | 文本用途 | 角色 |
|---|---|---|
| 确认弹窗、草稿弹窗、主机选择器 | 标识当前操作 | `ui-dialog-title` |
| 确认及草稿弹窗 | 说明操作影响，执行或取消操作 | `ui-body`、`ui-action-label` |
| 主机选择器 | 当前范围、分组路径、选项名称、数量 | `ui-section-title`、`ui-item-title`、`ui-count` |
| 主机选择器 | 搜索输入、地址 | `ui-field-value`、`ui-metadata` |
| 主机监控卡片 | 标识整个卡片的主机名、地址和采样时间 | `ui-card-title`、`ui-metadata` |
| 主机监控卡片 | 操作系统等属性的名称和内容 | `ui-field-label`、`ui-field-value` |
| 仪表、趋势图、精简摘要 | 指标名称、读数 | `ui-metric-label`、`ui-metric-value` |
| 监控面板及卡片 | 采样状态、错误说明、重试按钮、空状态提示 | `ui-status-label`、`ui-feedback`、`ui-action-label`、`ui-help-text` |
| 设置与扩展 | 页面名称与说明、分区标题、网关卡片标题 | `ui-page-title`、`ui-subtitle`、`ui-section-title`、`ui-card-title` |
| 设置项与选择器 | 字段名、输入或当前值、展开后的可选项、选项的补充信息 | `ui-field-label`、`ui-field-value`、`ui-item-title`、`ui-metadata` |
| MCP 服务、技能和网站账号 | 服务或账号名称、路径或来源、启用状态、数量 | `ui-item-title`、`ui-metadata`、`ui-status-label`、`ui-count` |
| 账号和技能编辑 | 窗口标题、输入说明、校验失败原因、保存和取消 | `ui-dialog-title`、`ui-help-text`、`ui-feedback`、`ui-action-label` |
| 主机资产和审计 | 页面名称、根目录、主机及日志条目、地址和时间、列表数量 | `ui-page-title`、`ui-section-title`、`ui-item-title`、`ui-metadata`、`ui-count` |
| 资产导入和导出 | 风险说明、输入校验、完成状态、导入结果的主要数字 | `ui-body`、`ui-feedback`、`ui-card-title`、`ui-total` |
| 连接和跳板链编辑 | 地址及账号字段、输入内容、连接测试结果、默认项操作 | `ui-field-label`、`ui-field-value`、`ui-status-label`、`ui-action-label` |
| 文件编辑和审计明细 | 文本、命令及其输出，编辑区对应的行号 | `ui-code`、`ui-line-number` |
| 侧栏 | 品牌名、导航入口、可折叠分区、待处理标记、悬停预览标题 | `ui-wordmark`、`ui-nav-label`、`ui-nav-section`、`ui-nav-badge`、`ui-preview-title` |
| 会话和项目菜单 | 操作项、快捷键、已选数量 | `ui-menu-item`、`ui-shortcut`、`ui-count` |
| 观察台和终端 | 工具页签、终端会话页签、右键菜单和快捷键 | `ui-tab-label`、`ui-menu-item`、`ui-shortcut` |
| 资源目录和命令记录 | 分区标题、资源名或命令摘要、授权和执行状态、地址和时间 | `ui-card-title`、`ui-item-title`、`ui-status-label`、`ui-metadata` |
| 会话和输入区 | 欢迎页标题、会话标题、输入与高亮、正文、命令补全的按键提示 | `ui-welcome-title`、`ui-conversation-title`、`ui-composer`、`ui-message`、`ui-shortcut` |
| Markdown | 章节标题、列表和引用、行内命令、代码块、表格 | `ui-message-heading`、`ui-message`、`ui-inline-code`、`ui-code`、`ui-table-cell` |

同一个主机名在选择器中是列表项名称，在监控卡片上是卡片标题。即使两个角色今天采用相同字号，也应分别标出用途。新增角色前，先确认现有角色不能表达这段文字承担的任务。

## 密度和缩放

普通弹窗沿用默认密度。监控面板和完整卡片使用 `data-density="dense"`，精简卡片使用 `data-density="compact"`。精简模式可缩小辅助信息和标签，读数、错误说明保留原规格。长文案优先换行或减少列数，需截断的标识保留完整内容的查看路径。

用户的小、标准、大设置仍由 [app.css](../../src/renderer/src/styles/app.css) 提供 `--font-scale`。每个角色把自己的基准字号与倍率相乘一次。组件内部不再乘倍率。

## 设置与扩展

[SettingsControls](../../src/renderer/src/components/SettingsControls.tsx) 提供页面标题、带操作区的分区、设置行、原生单选组、开关和错误提示。设置行根据内容区宽度决定是否分行，侧栏占用的宽度不参与判断。搜索跳转支持稳定的原文键和翻译后的字段标题。标题带有动态计数时，传入固定的 `searchName`。

[Select](../../src/renderer/src/components/Select.tsx) 的触发器按控件高度选用默认、`dense` 或 `compact` 密度。展开后的选项保持列表项规格。扩展列表中，MCP 服务和技能复用 `ExtensionItem` 与 `ExtensionEmpty`。紧凑操作区单独声明密度，服务名称、路径、校验反馈保留普通规格。

| 文件 | 本轮局部字号数量 | 复用方式 |
|---|---|---|
| SettingsPage | 42 → 0 | 视觉风格、发送方式和黑名单操作共用分区、单选组或按钮。主题缩略图、导航和策略卡片保留专用布局。 |
| ExtensionsSettings | 75 → 0 | 共用网关与传输方式单选组、列表行、空态、图标操作和技能弹窗。 |
| BrowserSettings | 44 → 0 | 账号创建与行内编辑共用密码显隐按钮，表单显式指定提交按钮。网站行保持整行可点击。 |
| Select | 8 → 0 | 组合框保持键盘焦点，通过 `aria-controls` 和 `aria-activedescendant` 关联菜单和当前选项。 |

## 主机资产和文件编辑

主机导入、导出共用[密码输入、错误与完成提示](../../src/renderer/src/components/HostAssetFields.tsx)。导入完成后的主机、目录、项目和凭据主机数量是用户需要核对的结果，使用 `ui-total`。列表旁的主机数、警告条数等辅助计数使用 `ui-count`。连接地址与登录账号使用同一个连接行，窄窗口下将默认项和删除操作放在输入区域上方。

[SecondaryViews](../../src/renderer/src/components/SecondaryViews.tsx) 处理页面切换和加载状态。主机资产和操作审计分别保留搜索和分组状态，共用页眉。审计分组复用设置页的原生单选组，空间不足时换行。主机菜单按内容尺寸定位，避免放大文字后底部操作超出窗口。

文件编辑区和行号的字体可以不同，但必须共享行高、上下内边距和滚动位置。行号宽度由内容决定。文本编码、字节顺序标记和换行方式来自文件元数据。审计记录中的命令和按需加载的输出复用 `ui-code`，独立终端仍使用终端设置。

本组清除了主机导入 25 处、导出 16 处、主机编辑 66 处、文件编辑 17 处和原 SecondaryViews 64 处局部字号。拆出的组件同样执行零局部字号限额。

## 右侧观察台

观察台标签和终端会话标签都用 `ui-tab-label`，内层终端标签标记 `data-density="compact"`。终端输出继续遵循终端自身的显示设置。[工具入口](../../src/renderer/src/components/DrawerLauncher.tsx)用 `ui-action-label` 和 `ui-count` 区分动作与数量，允许长名称换行。资源目录按主机、目录、文件的显示顺序排列键盘焦点。可用宽度不足时，授权状态单独占一行，保留资源名和操作按钮的空间。

观察台和终端共用[标签菜单](../../src/renderer/src/components/TabContextMenu.tsx)。左右方向键、Home 和 End 只移动焦点，Enter 或空格激活标签。Shift+F10 或菜单键打开菜单，方向键跳过禁用项，Escape 返回原标签。观察台菜单聚焦时可按 W 关闭当前标签或按 O 关闭其他标签。

本组清除了 RightDrawer 31 处、LocalFileTree 21 处、TerminalPanel 8 处及两个标签菜单共 4 处局部字号。

## 聊天区与只读终端

[消息正文](../../src/renderer/src/components/ChatMessageView.tsx)和[输入区](../../src/renderer/src/components/CenterStage.tsx)分别使用 `ui-message` 和 `ui-composer`。调整输入字号或行高时，真实文本框、高亮背景和预测文本必须同步。输入区宽度改变时重新测量高度。长路径和连续字符可在任意位置换行，代码块保持原始行，通过自身的滚动区查看超长行。代码块和表格的滚动区可用 Tab 聚焦。

[Markdown 标题](../../src/renderer/src/components/MarkdownBlocks.tsx)保留源文档的标题层级。文章内部使用标题标签与 `ui-message-heading` 一起区分层级，独立于弹窗和页面标题。表格复制输出制表符分隔的文本，代码复制保留源代码。复制按钮在剪贴板写入成功后显示成功状态。

输入 `/` 和 `@` 共用[候选列表](../../src/renderer/src/components/ComposerSuggestions.tsx)。输入框保持焦点，上下方向键选择，Enter 或 Tab 插入，Shift+Tab 离开，Escape 收起。待处理消息编辑和上下文用量各自维护状态。上下文估算将历史消息和当前草稿分开计算，输入时可复用已有的历史估算。

会话摘要和模型、审批菜单按聊天区的可用宽度定位。只读终端在窄栏中将主机和命令置于状态及操作按钮上方。界面字号控制工具栏和状态，终端内容继续使用终端设置。

本组清除了 CenterStage 69 处、MarkdownBlocks 17 处、SessionSummaryButton 15 处及 ReadOnlyTerminal 7 处局部字号，合计 108 处。新增组件同样保持零限额。

## 后续迁移

1. 分清同一行内的主次文本，给相应元素标角色。删除局部字号和与新角色冲突的固定行高。数字、日期等需要对齐时保留等宽数字。
2. 对照中英文、浅色深色、三档缩放检查窄窗口和正常窗口。单独改动一个角色，检查相关页面同步变化，其他角色保持稳定。
3. 运行 `node --test tests/ui-typography.test.mjs`。按文件减少[存量限额](../../tests/ui-typography-legacy.json)，清零后删除该条。新页面默认不允许局部字号。检查覆盖源码内的常见静态写法，动态拼接与同一文件内等量替换仍需人工复核。

## 共享弹窗和按钮

普通标题通过 `Modal` 的 `title` 传入，组件自动关联标题 ID。`titleAside` 用于附带选中计数，`footer` 放置操作按钮，`sectioned` 在主机选择器这类分区弹窗中添加分隔线。原有自定义标题可继续使用 `ariaLabelledBy`。需要优先聚焦输入框或取消按钮时，传入 `initialFocusRef`。

`Button` 和 `IconButton` 默认使用普通按钮行为。触发表单提交需显式传入 `type="submit"`。图标按钮必须提供 `aria-label`。文本按钮的 `loading` 会阻止重复点击并保留可访问名称。

## 全屏图表与拓扑

[FigureCard](../../src/renderer/src/components/FigureCard.tsx) 统一内嵌卡片、全屏标题栏、说明、操作区、进出动画和键盘焦点。内嵌标题用 `ui-card-title`，全屏标题用 `ui-dialog-title`，统计信息和说明分别用 `ui-metadata`、`ui-help-text`。优先在聊天区的 `data-chat-fullscreen-host` 内展示，缺少宿主时覆盖当前窗口。

打开后焦点进入关闭按钮。按 Tab 可进入滚动区，用方向键查看超出窗口的图形。Escape 只关闭最上层弹窗，退出后焦点回到展开按钮。拓扑维护自己的缩放范围，50% 至 250%，每次调整 25 个百分点，重置和重新打开均回到 100%。

图形内部的 17 处字号也已收归排版表。图例、悬浮提示、节点名称与链路说明使用 `ui-figure-legend`、`ui-figure-tooltip`、`ui-diagram-node` 和 `ui-figure-note` 等角色，随用户字号设置变化。坐标轴刻度、环形图读数、连线标注和编号等通过 `ui-chart-tick`、`ui-chart-value`、`ui-diagram-edge`、`ui-diagram-index` 等角色保留绘图坐标里的字号，由视图缩放。验收同时检查刻度与连线标注的计算字号，以及用户倍率只作用一次。

## 本地浏览器验收

在项目根目录运行 `pnpm test:ui`，也可用下表命令单独检查。各入口共用[独立 Chrome 测试环境](../../tests/ui/chrome.mjs)，可设置 `CHROME_BIN` 指向 Chromium 可执行文件。测试只在回环地址托管测试页，使用临时浏览器配置和内存样例。

| 命令 | 检查内容 |
|---|---|
| `node tests/check-typography-dom.mjs` | 410 与 1024 像素视口、两种主题、中英双语、三档用户字号、三个弹窗和监控卡片，共 96 个场景。检查计算字号、密度、角色独立调整和意外横向溢出。 |
| `node tests/check-dialog-dom.mjs` | Tab 循环、Escape、嵌套菜单、遮罩、焦点恢复、标题关联、表单提交和主机单选多选。 |
| `node tests/check-selection-dom.mjs` | 在侧栏与资产页上验证 Shift 范围、Ctrl/Cmd 增选、Esc 清除、折叠或筛选后的锚点处理。 |
| `node tests/check-sidebar-dom.mjs` | 410 和 1024 像素下测量菜单边界，检查键盘切换、待审批提示、移动预览及确认参数。 |
| `node tests/check-workspace-dom.mjs` | 验证会话切换、通知合并和流式消息保留，另在 410 和 1,320 像素下测量分隔条、折叠、全屏、键盘和失焦恢复。 |
| `node tests/check-drawer-dom.mjs` | 276 和 540 像素下覆盖中英文、三档字号、会话和资产入口、资源、审计和终端，共 60 个布局场景。另测标签拖放、键盘菜单、资源授权、目录刷新、按需读取审计输出、剪贴板拒绝和只读终端切换。 |
| `node tests/check-chat-dom.mjs` | 320 和 880 像素、中英文、三档字号，覆盖欢迎页、长消息和代码、待处理队列与只读终端，共 48 个布局场景。另测编辑、复制、补全、菜单焦点、审批失败反馈、排队发送和终端内容复制。 |
| `node tests/check-draft-dom.mjs` | 并发创建、切换会话、丢弃后复用草稿、授权迁移、失败与重试。 |
| `node tests/check-assets-dom.mjs` | 410 像素深色与 1024 像素浅色窗口，中英文、三档字号、七个界面共 84 个布局场景。另测资产拖放、菜单边界、密码与私钥显隐、跳板链选主机、审计按需读取、文件保存与远程只读。 |
| `node tests/check-settings-dom.mjs` | 410 与 1080 像素视口，两种主题、中英双语、三档用户字号、九个设置页与侧栏，共 240 个布局场景。另测语言选择、搜索定位、扩展编辑和密码显隐。 |
| `node tests/check-export-dom.mjs` | 410 与 1024 像素视口，中英文导出对话框的边界、默认焦点、诊断告知、重复提交、重试和取消。 |
| `node tests/check-thread-events-dom.mjs` | 会话事件的订阅、卸载、未读状态、迟到的消息更新与失败终态。 |
| `node tests/check-fullscreen-dom.mjs` | 检查聊天区和窗口两种宿主、320 像素宽的窄聊天区、焦点循环与恢复、叠加弹窗、图表悬浮读数、拓扑缩放和平移、退出时重新打开及卸载。 |

将环境变量 `GGTERM_UI_SCREENSHOTS` 指向输出目录后运行设置验收，可保存外观、扩展、语言下拉列表和添加账号弹窗的中英文截图。窄屏单独展示内容区，宽屏同时展示侧栏。手工验收时从侧栏搜索界面字号，进入外观页后用 Tab 聚焦字号单选组并用方向键切换。在常规页聚焦语言选择器，按方向键展开，Home 或 End 定位，Enter 保存，Escape 取消。

全屏、导出、侧栏、观察台、聊天区及资产验收支持同一截图变量。使用 `GGTERM_UI_SCREENSHOTS=/tmp/ggterm-ui pnpm test:ui` 运行全部检查并保存截图。单独运行资产验收可生成主机列表、审计、主机编辑、跳板链、导入、导出与文件编辑的 14 张截图。小于 Chrome 顶层窗口最小宽度的场景使用[同源框架](../../tests/ui/viewport.ts)验证实际视口宽度。

键盘和鼠标事件由测试页派发。桌面系统快捷键、真实输入法候选窗，以及有意截断后是否仍能读到完整内容，需要另行检查。
