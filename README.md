# GGTerm2.0

以 AI 对话为中心的桌面运维工具。连接 SSH 主机，在同一个工作区里排查问题、执行命令、查看文件和操作网页。

## 核心功能

- **对话运维**：用自然语言描述任务，支持 OpenAI 兼容接口、自选模型和并行子 Agent。
- **主机管理**：管理 SSH 连接、跳板机和认证信息，支持主机资产导入导出。
- **终端与文件**：内置本地 Shell、远程终端、本地文件编辑和 SFTP 远程文件预览。
- **内置浏览器**：在会话中打开网页，由 Agent 操作页面，也可手动接管。
- **运维面板**：查看主机性能、管理端口转发，追踪命令输出和操作审计。
- **权限与扩展**：按策略审批操作、限制资源访问，通过 MCP 和 Skills 扩展能力。

## 界面预览

以下为仓库中的设计稿，实际界面以当前版本为准。

![对话工作区设计预览](docs/design/mockup-01-new-chat.jpg)

![并行子 Agent 设计预览](docs/design/mockup-02-active-subagents.jpg)

## 开始使用

从 [Releases](https://github.com/EstamelGG/GGTerm2.0/releases) 下载 macOS（Apple Silicon）或 Windows（x64）版本。

启动后，在「设置 → 模型与接口」填写接口地址、API Key 和模型；添加 SSH 主机，再新建对话开始任务。

## 本地开发

需要 Node.js 24 和 pnpm。

```bash
pnpm install
pnpm dev
```

```bash
pnpm build      # 构建
pnpm typecheck  # 类型检查
pnpm test       # 测试
```

## macOS 发行签名

`pnpm dist:mac`、`pnpm release:local` 和 `pnpm ship` 只接受 **Developer ID Application** 发行证书，并会执行 Hardened Runtime 签名、Apple 公证、stapling 与 Gatekeeper 校验。

本地打包前需把 Developer ID Application 证书和私钥安装到钥匙串，并安装包含对应 Bundle ID 与 `keychain-access-groups` 的 Developer ID provisioning profile（也可用 `GGTERM_MAC_PROVISIONING_PROFILE` 指定文件）。公证凭据支持：

- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`
- `APPLE_API_KEY`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`
- `GGTERM_NOTARY_KEYCHAIN_PROFILE`

GitHub Actions 在线发布需在仓库 **Settings → Secrets and variables → Actions** 配置：

- `MAC_CERTIFICATE_P12`：Developer ID Application `.p12` 的 Base64 内容
- `MAC_CERTIFICATE_PASSWORD`：`.p12` 密码
- `MAC_PROVISIONING_PROFILE`：Developer ID provisioning profile 的 Base64 内容
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：Apple 公证凭据

手动发布前先更新 `package.json` 版本并推送提交，然后在 GitHub Actions 中运行 **Manual desktop release**；构建通过后会创建 tag 和 Release。
