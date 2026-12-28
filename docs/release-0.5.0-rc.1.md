# Joymind 0.5.0-rc.1 发布说明与验收记录

2026-12-28 · 起点 `b08eb1f` · 第三批 R14–R18 · **待验，未发布完整 P0**

相对 0.4.0 新增可单独安装的 CLI、数据库升级快照和恢复命令、26 项本地任务评测及三个独立的真实 API 验收入口。三批任务的逐项状态见 [TASKS](../TASKS.md#三批开发验收记录)。本候选版未发布到 npm 或外部下载渠道。

## 九项发布验收

| [SPEC `23.2](../SPEC.md#232-p0-发布门槛) | 本轮已验证 | 完整签收还缺什么 |
| --- | --- | --- |
| 1. Workspace 和 Session | [桌面](../packages/e2e/tests/history.spec.ts)创建、续问、删除与重载，保留工作文件 | Windows 安装环境复跑 |
| 2. 两个独立 Provider 流式对话 | 两套 HTTP/SSE 协议、工具回传、后续回答、鉴权归类、取消、用量与脱敏 | 真实兼容端点、Anthropic Messages，另验 DeepSeek |
| 3. 工具修改工作区 | [CLI 和桌面](../packages/e2e/tests/desktop.spec.ts)真实写盘，回环服务经实际 CLI 写入并回读 | 外部模型驱动的写后验证 |
| 4. 未授权禁止写入 | [CLI](../packages/e2e/tests/cli.spec.ts)拒绝、单文件授权、过期审批、策略与拒绝零副作用 | 已安装版本和外部模型再验 |
| 5. Diff、终端和错误 | [审批 Diff](../packages/e2e/tests/desktop.spec.ts)、[Shell 输出、退出码和超时](../packages/tools/src/shell.test.ts)、大输出回看 | Windows 安装环境复核显示 |
| 6. 暂停、恢复、取消、重启 | Runtime 状态机，CLI 被杀后唯一接管，桌面取消活动 CLI，旧版和候选版各启动两次 | Windows 进程树、实际重启与升级 |
| 7. 桌面与 CLI 共享历史 | 独立 npm 包读桌面写入并备份恢复，桌面读 CLI 活动任务并取消 | Windows NSIS 安装目录的双向证据 |
| 8. 升级保留历史 | v1、原始 v3、v4、WAL、产物、故障回滚、拒绝新库与损坏库，[存储验证](../packages/storage/test/backup.test.ts)和两版 macOS 应用实测 | Windows 安装升级和卸载后保留数据 |
| 9. 构建与自动化 | macOS 本机及独立目录冻结安装、构建、检查、测试与评测通过 | 同一提交的托管 CI 矩阵和 Windows 生命周期记录 |

## 平台和模型矩阵

| 目标 | 证据 | 范围限制 |
| --- | --- | --- |
| macOS 27.2.1 arm64、Apple M4 | Node 22.24.0、pnpm 11.22.0、Electron 45.2.3。源码、解包应用、只读挂载 DMG 内应用分别通过 12 项 E2E。镜像通过 `hdiutil verify` | 未签名、未公证，未做 Gatekeeper 或全新 Mac 安装签收 |
| Windows x64 | 已提供 [CI](../.github/workflows/ci.yml)、[安装器工作流](../.github/workflows/windows-installer.yml)与[脚本](../scripts/windows-acceptance.ps1) | 本机无 Windows。以前的解包记录不计入本版。未验证 Authenticode |
| Linux 及其他架构 | 只保留构建目标 | 未构建、未验收 |
| scripted-default | 12/12，含实际命令、崩溃、参数错误、拒绝和大输出 | 确定性输入 |
| fixture-v1 | 兼容端点 6/6、Anthropic 4/4、DeepSeek 4/4 | 本机回环服务，无外部模型质量结论 |
| 真实 OpenAI 兼容、Anthropic、DeepSeek | [验收入口](../evals/README.md) | 无验收凭据，模型 ID、Token 和账单待填 |
| 其他目录模型 | 保留既有目录和协议覆盖 | 本轮无外部验证，目录不代表工具能力 |

### 自动化、性能与安全

- `pnpm build`、`lint`、`typecheck`、`release:check`、`test`、`test:e2e`、`eval`。136 项单元和集成测试通过，另有 12 项 E2E。`test` 已含 E2E，独立复跑不重复计数。干净目录排除 node_modules、dist 和 release，离线冻结安装复用 pnpm 包缓存。
- 本地 `p0-v2` 26/26，强约束通过。一次同配置复跑较基线成功率差 0、记录 Token 差 0，合计 871 个模拟 Token，耗时 2757 ms 对 3026 ms。真实账单与估算均未知。基线只用于同配置回归。
- `JOYMIND_PERF=1` 源码新用户目录冷启动 5 次 P95 787 ms，本地反馈 20 次 P95 23 ms，事件到界面 20 次 P95 44 ms。解包运行观察值 540/23/41 ms，镜像内运行 609/28/46 ms。未清系统缓存，限本机。10 万事件仅加载尾页、向前翻页和终态一致性通过。
- 风险回归涵盖路径与符号链接、命令审批和取消、分片密钥、IPC 入参、Renderer 隔离、Markdown 注入、备份损坏和恢复冲突。打包应用忽略开发服务器 URL。已知边界包括不可信进程并发替换路径的竞态、未知敏感格式漏检、工具输出与快照含项目数据。MCP 和 Extension 未纳入本版。
- CLI 与桌面分发 [AgentDefinition v1alpha1](../schemas/agent-definition.v1alpha1.json)、MIT 原文与 [第三方运行时许可](./third-party.md)，桌面另含 Electron 和 Chromium 声明。构建脚本新增直接开发依赖 esbuild 0.28.2（MIT）用于打包 CLI。更新锁文件或定义后执行 `pnpm build`、`pnpm --filter @joymind/desktop exec tsx scripts/release.ts update`，审阅生成差异并运行 `pnpm release:check`。

## 升级、备份与回退

1. 停止旧版任务并关闭所有桌面和 CLI 进程，保留旧程序。为数据库和外置输出准备足够的可用空间。用新 CLI `joymind --json backup <db>` 可先手动备份，命令不升级数据库。首次由新版本打开旧库还会自动创建快照，CLI 输出位置到 stderr，桌面可在升级当次的“关于”查看。
2. v5 新增两条历史排序索引。`<db>.backups/` 下每份快照含 manifest.json、history.sqlite 和存在时的 history.sqlite.artifacts。使用数据库写锁、SQLite 序列化和受管文件校验。处理期间占用与库大小相关的内存，其他写入可能等待。未完成的 `.pending-` 目录不用于恢复。摘要用于检测损坏，不能证明来源可信。
3. 若失败，保留原库及其侧文件。排查空间、权限、损坏或版本错误。仅从可信完整快照执行 `joymind restore <快照目录> <空闲新路径>`。目标文件系统需支持硬链接。恢复到新路径后设置 `JOYMIND_DB`，用对应版本核对历史、事件序号和产物内容。旧库回退请使用升级前快照和匹配旧版，交给新程序打开会再升级。禁止在同一库上混跑或直接用旧程序降级。
4. 恢复历史不会还原用户工作区、偏好或凭据，也不会包含快照之后的新 Run。快照不加密且独立保留，删除会话后仍需单独管理备份。故障测试使用 `134656a` 的 [v3 样本](../packages/storage/test/fixtures/v3.sql)。另用 `b08eb1f` 的 0.4.0 解包应用实际生成 v4 任务和长输出，升级后两次重启检查均可读，只有一份自动快照。

## 待验一 · 真实 API 凭据

使用有额度上限的独立测试账户分别执行[三组命令](../evals/README.md#真实-api-待验)。逐组保留版本、平台、模型、端点摘要、写后验证、拒绝、取消、鉴权错误、实际用量和脱敏检查。每组须 4/4，DeepSeek 另确认多轮工具回传。对比上一次同配置真实报告，有账单时另记来源。禁止提交原始对话或凭据。

## 待验二 · Windows 环境

在包含 `b08eb1f` 的同一提交历史上手动启动 Windows installer acceptance，使用一次性全新 Windows x64 运行器。工作流构建历史版与候选版 NSIS，记录 SHA-256 和签名状态。先静默安装候选版，跑 `test:packaged` 后卸载，再安装 0.4.0、创建含大输出的历史、重启、升级到候选版、重启并卸载。核对用户库保留，归档 `windows-acceptance.log` 和对应 CI 的评测报告。

逐次检查 `app.getPath('exe')`、`app.isPackaged`、实际版本和 CLI 安装路径。另在交互式 Windows 会话检查系统密钥、权限对话框、终端与错误显示、取消与进程树清理。验收前不声明 Windows 可发布。发布签名、公证和对外上传均未执行。
