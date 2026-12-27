# 第五轮后的稳定性验收

本次从 `92d509f` 上已有的[第五轮工作区](refactor-round-5.md)继续，保留了当时的 240 个已改动或新增文件。改动集中在端口映射和回归用例。历史索引、进一步拆分组件和调整 Agent 提示词留待出现具体问题再评估。

## 端口映射

[复现用例](../tests/port-forward.test.mjs)在目标和跳板上都设置了默认账号 `primary`，只给 Agent 授权 `limited`。原来首次连接使用两个 `limited`，重启后两个都切成了 `primary`。原因是原有规则只保存调用方显式传入的账号，重新加载时没有会话的账号筛选条件。

[映射管理器](../src/main/ssh/port-forward-manager.ts)现在会保存实际选中的目标账号、地址、直连或跳板链，以及每一跳的主机、账号、地址 ID。界面、Agent 和 MCP 网关创建的规则共用这个逻辑。[数据库迁移](../src/main/db/database.ts)给旧表增加一个允许为空的列，映射记录中不保存密码或私钥。

- 重启和停用后再启用都沿用保存的 ID。删除所选账号、替换地址 ID、修改跳板顺序或损坏绑定信息时，管理器在调用 SSH 前停止。一次性凭据的用户名与所选账号冲突时，创建失败。
- 旧规则在首次启动时按现有配置补齐。目标没记录账号且有多个候选，或跳板有多个账号时，规则保留并显示错误，需核对后重新创建。旧记录无法证明过去已被删除的唯一账号或地址是什么。
- 绑定遵循资产 ID。同一 ID 下更新用户名或主机地址会使用新值。映射作为持久规则独立于会话存在，本轮没有改变会话授权过期时的映射生命周期。

[端口面板](../src/renderer/src/components/PortForwardPanel.tsx)直接显示失败原因，重试失败时展示最新结果。操作栏允许换行，窄面板上保留批量删除图标和选中数。13 处局部字号改用现有文本角色。Chrome 在 276 和 540 像素宽度检查重试、重复点击保护、停止和错误清除。

## 任务回放

| 场景 | 验收结果 |
|---|---|
| [两台主机检查磁盘](../tests/agent-command-tools.test.mjs) | 取消数据库主机的待审批请求后，旧审批作废。另一台主机正常执行。重新审批后两台主机各收到一次命令，重复调用和未授权主机没有额外下发。 |
| [长日志定位](../tests/builtin-result-output.test.mjs) | 3,601 行中间的错误未出现在初始模型预览中。按结果 ID 查询只返回该行，原命令退出码 2 得以保留。 |
| [MCP 按需发现](../tests/mcp-discovery.test.mjs)及[大结果查询](../tests/mcp-results.test.mjs) | 分别验证按需发现、搜索再调用，以及 10,000 行结果在本地筛出 5,000 行失败记录，分为 5 组。首次给模型的 JSON 少于 1,500 个字符，跨会话查询被拒绝。 |
| [高频交互](../tests/check-ui.mjs) | 会话切换、草稿重试、终端、设置和映射均通过。外部 MCP 启用后显示工具标签，关闭后隐藏，迟到的响应不会恢复标签，右侧操作与 Skill 对齐。 |

可单独重跑相关测试。

```sh
node --test tests/port-forward.test.mjs tests/agent-command-tools.test.mjs tests/builtin-result-output.test.mjs tests/mcp-discovery.test.mjs tests/mcp-results.test.mjs
node tests/check-drawer-dom.mjs
```

## 验收与回退

在 macOS 上完成 `pnpm typecheck`、`pnpm test`、`pnpm test:ui`、`pnpm build`、`node tests/check-query-worker.mjs` 和 `git diff --check`。551 项测试中 550 项通过，1 项 Windows PowerShell 测试跳过。Chrome 生成 54 张截图。构建后运行[独立 Electron 工作区测试](../tests/benchmark-workspace.mjs)，1,000 个合成会话、5 个窗口，从导航到侧栏显示的中位时间为 274 ms。这项计时不包含真实数据库和应用冷启动。

场景使用模拟 SSH、MCP 和脚本化模型响应，验证了实际工具执行和结果传递。没有接入生产主机、外部模型或真实 MCP 服务，也没有评估模型自主选对工具的概率。

本地交付的 `GGTerm2-stability.bundle` 包含修复前后的两个源码快照。可在包所在目录执行以下命令，不会覆盖原工作区。

```sh
git clone -b stabilized GGTerm2-stability.bundle GGTerm2-review
git -C GGTerm2-review switch before-stabilization
git -C GGTerm2-review switch stabilized
```

回退只切换源码，包内不含用户数据库、凭据、依赖、构建产物或原仓库提交历史。旧版会忽略跳板绑定，回退到旧代码运行前应先停用受影响的映射。
