# Joymind 0.5.0-rc.1 发布说明与验收记录

> **2026-12-30 收尾**　[当前状态](../TASKS.md#release-close)和[操作清单](./release-checklist.md)优先。N05 已补齐，macOS arm64 本地 DMG 覆盖 28 项安装包测试。Linux x64 已通过 AppImage 解包及剪贴板验收。macOS arm64 应用与 DMG 已分别签名、公证和装订票据。全新 Mac 的下载首装、Windows 正式签名、真实模型及原生交互仍须独立取证。下文保留早期候选版的历史结果。

2026-12-28 · 起点 `b08eb1f` · 第三批 R14–R18 · **Windows 安装验收通过，真实 API 待验，未发布完整 P0**

相对 0.4.0 新增可单独安装的 CLI、数据库升级快照和恢复命令、26 项本地任务评测及三个独立的真实 API 验收入口。三批任务的逐项状态见 [TASKS](../TASKS.md#三批开发验收记录)。本候选版未发布到 npm 或外部下载渠道。

## 九项发布验收

| [SPEC 第 23.2 节](../SPEC.md#232-p0-发布门槛) | 本轮已验证 | 完整签收还缺什么 |
| --- | --- | --- |
| 1. Workspace 和 Session | [桌面](../packages/e2e/tests/history.spec.ts)创建、续问、删除与重载，保留工作文件，已用 Windows 安装版复跑 | 已通过 |
| 2. 两个独立 Provider 流式对话 | 两套 HTTP/SSE 协议、工具回传、后续回答、鉴权归类、取消、用量与脱敏 | 真实兼容端点、Anthropic Messages，另验 DeepSeek |
| 3. 工具修改工作区 | [CLI 和桌面](../packages/e2e/tests/desktop.spec.ts)真实写盘，回环服务经实际 CLI 写入并回读 | 外部模型驱动的写后验证 |
| 4. 未授权禁止写入 | [CLI](../packages/e2e/tests/cli.spec.ts)拒绝、单文件授权、过期审批、策略与拒绝零副作用 | 外部模型拒绝与审批验证 |
| 5. Diff、终端和错误 | [审批 Diff](../packages/e2e/tests/desktop.spec.ts)、[Shell 超时](../packages/tools/src/shell.test.ts)、[暂停审批、终端输出、退出码和失败提示](../packages/e2e/tests/history.spec.ts)、大输出回看 | Windows 安装环境已通过 |
| 6. 暂停、恢复、取消、重启 | Runtime 状态机，CLI 被杀后唯一接管，桌面取消活动 CLI，旧版和候选版各启动两次 | Windows 进程树、应用重启和升级已通过 |
| 7. 桌面与 CLI 共享历史 | 独立 npm 包读桌面写入并备份恢复，桌面读 CLI 活动任务并取消 | 已在 Windows NSIS 安装目录通过 |
| 8. 升级保留历史 | v1、原始 v3、v4、WAL、产物、故障回滚、拒绝新库与损坏库，[存储验证](../packages/storage/test/backup.test.ts)和两版 macOS 应用实测 | Windows 升级和卸载后历史保留已通过 |
| 9. 构建与自动化 | macOS 本机及独立目录冻结安装、构建、检查、测试与评测通过 | [同一提交 CI 矩阵](https://github.com/wilmer-ai/joymind/actions/runs/52320787466)及 [Windows 安装生命周期](https://github.com/wilmer-ai/joymind/actions/runs/52320787452/job/161814755264)已通过 |

## macOS arm64 分发验收 · E05

`Joymind-0.5.0-rc.1-mac-arm64.dmg` 的最终 SHA-256 为 `1d78415d44b970359976772ff84c5b7969d1f1dd08d730634d5f009376dc0a6a`。应用标识为 `dev.joymind.desktop`，版本为 `0.5.0-rc.1`。仅此文件对应以下结论，同名旧镜像及重新构建的文件须重新核对。

- 应用与 DMG 使用同一获授权的 Developer ID Application 签名。应用启用加固运行时，嵌套代码和可信时间戳已校验。
- 两次 Apple 提交均为 `Accepted`，两份回执均无问题。已逐一比对提交 ID 和上传时 SHA-256，装订并验证两层票据。Gatekeeper 对镜像和复制出的应用均报告 `Notarized Developer ID`，`syspolicy_check distribution` 通过。
- 本机签名应用和最终镜像安装副本各 28/28 项 E2E 通过。隔离目录中从 0.4.0 升级，旧版及签名版各启动两次，原任务、产物和迁移备份验证通过。[详细结果](../TASKS.md#e05)
- 对应[复核步骤](./release-checklist.md)。已签名的安装包保留在本地。未上传公有下载渠道，也未向 GitHub 提供签名身份或公证凭据。

## 平台和模型矩阵

| 目标 | 证据 | 范围限制 |
| --- | --- | --- |
| macOS 27.2.1 arm64、Apple M4 | Node 22.24.0、pnpm 11.22.0、Electron 45.2.3。已通过上方 E05 签名、公证和 Gatekeeper 检查 | 仍需全新 Mac 下载隔离、Finder 首次启动与重启签收 |
| macOS 15 Intel | [GitHub 托管源码验证](https://github.com/wilmer-ai/joymind/actions/runs/52320787466/job/161814755533)，136 项单元及集成测试、13 项 E2E 和 26 项评测通过 | Intel CI 构建不使用签名凭据，arm64 公证结果不适用于 Intel |
| Windows x64 | GitHub 托管 Windows Server 2025，用 NSIS 安装并执行 0.4.0 与 0.5.0-rc.1，覆盖实际 CLI、桌面、重启、升级与卸载。见[验收记录](#windows-x64-安装验收) | Authenticode 返回 `NotSigned`。未签名，未验证面向公众分发的信誉或签名 |
| Linux x64 | [Ubuntu 24.04 实测 28/28](https://github.com/wilmer-ai/joymind/actions/runs/52669617416)，构建、解包并启动 AppImage，核对真实剪贴板 | 未覆盖原生 FUSE、其他发行版与架构 |
| scripted-default | 12/12，含实际命令、崩溃、参数错误、拒绝和大输出 | 确定性输入 |
| fixture-v1 | 兼容端点 6/6、Anthropic 4/4、DeepSeek 4/4 | 本机回环服务，无外部模型质量结论 |
| 真实 OpenAI 兼容、Anthropic、DeepSeek | [验收入口](../evals/README.md) | 无验收凭据，模型 ID、Token 和账单待填 |
| 其他目录模型 | 保留既有目录和协议覆盖 | 本轮无外部验证，目录不代表工具能力 |

### 首轮本机自动化、性能与安全

- `pnpm build`、`lint`、`typecheck`、`release:check`、`test`、`test:e2e`、`eval`。136 项单元和集成测试通过，另有 12 项 E2E。`test` 已含 E2E，独立复跑不重复计数。干净目录排除 node_modules、dist 和 release，离线冻结安装复用 pnpm 包缓存。
- 本地 `p0-v2` 26/26，强约束通过。一次同配置复跑较基线成功率差 0、记录 Token 差 0，合计 871 个模拟 Token，耗时 2757 ms 对 3026 ms。真实账单与估算均未知。基线只用于同配置回归。
- `JOYMIND_PERF=1` 源码新用户目录冷启动 5 次 P95 787 ms，本地反馈 20 次 P95 23 ms，事件到界面 20 次 P95 44 ms。解包运行观察值 540/23/41 ms，镜像内运行 609/28/46 ms。未清系统缓存，限本机。10 万事件仅加载尾页、向前翻页和终态一致性通过。
- 风险回归涵盖路径与符号链接、命令审批和取消、分片密钥、IPC 入参、Renderer 隔离、Markdown 注入、备份损坏和恢复冲突。打包应用忽略开发服务器 URL。已知边界包括不可信进程并发替换路径的竞态、未知敏感格式漏检、工具输出与快照含项目数据。MCP 和 Extension 未纳入本版。
- CLI 与桌面分发 [AgentDefinition v1alpha1](../schemas/agent-definition.v1alpha1.json)、MIT 原文与 [第三方运行时许可](./third-party.md)，桌面另含 Electron 和 Chromium 声明。构建脚本新增直接开发依赖 esbuild 0.28.2（MIT）用于打包 CLI。更新锁文件或定义后执行 `pnpm build`、`pnpm --filter @joymind/desktop exec tsx scripts/release.ts update`，审阅生成差异并运行 `pnpm release:check`。

## 升级、备份与回退

1. 停止旧版任务并关闭所有桌面和 CLI 进程，保留旧程序。为数据库和外置输出准备足够的可用空间。用新 CLI `joymind --json backup <db>` 可先手动备份，命令不升级数据库。首次由新版本打开旧库还会自动创建快照，CLI 输出位置到 stderr，桌面可在升级当次的“关于”查看。
2. v5 新增两条历史排序索引。第七批升级到 v6，备份还包含已安装扩展、工作区记忆和模板，恢复后扩展默认停用。第八批升级到 v7，增加只读任务图表与索引，快照保留子任务来源、用量和受管结果。`<db>.backups/` 下每份快照含 manifest.json、history.sqlite 和存在时的 history.sqlite.artifacts。使用数据库写锁、SQLite 序列化和受管文件校验。处理期间占用与库大小相关的内存，其他写入可能等待。未完成的 `.pending-` 目录不用于恢复。摘要用于检测损坏，不能证明来源可信。
3. 若失败，保留原库及其侧文件。排查空间、权限、损坏或版本错误。仅从可信完整快照执行 `joymind restore <快照目录> <空闲新路径>`。目标文件系统需支持硬链接。恢复到新路径后设置 `JOYMIND_DB`，用对应版本核对历史、事件序号和产物内容。旧库回退请使用升级前快照和匹配旧版，交给新程序打开会再升级。禁止在同一库上混跑或直接用旧程序降级。
4. 恢复历史不会还原用户工作区、偏好或凭据，也不会包含快照之后的新 Run。快照不加密且独立保留，删除会话后仍需单独管理备份。故障测试使用 `134656a` 的 [v3 样本](../packages/storage/test/fixtures/v3.sql)。另用 `b08eb1f` 的 0.4.0 解包应用实际生成 v4 任务和长输出，升级后两次重启检查均可读，只有一份自动快照。

## 待验 · 真实 API 凭据

使用有额度上限的独立测试账户分别执行[三组命令](../evals/README.md#真实-api-待验)。逐组保留版本、平台、模型、端点摘要、写后验证、拒绝、取消、鉴权错误、实际用量和脱敏检查。每组须 4/4，DeepSeek 另确认多轮工具回传。对比上一次同配置真实报告，有账单时另记来源。禁止提交原始对话或凭据。

## Windows x64 安装验收

使用 [CI](../.github/workflows/ci.yml) 和 [Windows installer acceptance](../.github/workflows/windows-installer.yml)。可从 Actions 手动启动安装工作流，也可在 `main` 推送的最后一次提交消息中包含 `[windows-installer]`。以同一提交的作业结论为准，检查安装步骤是否执行。测试不会向发布渠道上传安装程序。

**同一提交复验**　[`474c895`](https://github.com/wilmer-ai/joymind/commit/474c895a2be43791789bb59c172530c373d6adb4) 的 [Windows x64](https://github.com/wilmer-ai/joymind/actions/runs/52320787466/job/161814755912)、[macOS 15 Intel](https://github.com/wilmer-ai/joymind/actions/runs/52320787466/job/161814755533) 和 [NSIS 安装生命周期](https://github.com/wilmer-ai/joymind/actions/runs/52320787452/job/161814755264)均通过。源码矩阵每个平台执行冻结安装、构建、lint、10 个包类型检查、136 项单元和集成测试、13 项 E2E 及独立复跑、发布检查和 26 项评测。两份评测 JSON 均匹配 `p0-v2`，强约束全过。安装转录另验证 13 项 E2E、两次旧版启动和两次升级后启动。

| 现场问题 | 修复与复验 |
| --- | --- |
| [首次 Windows 测试](https://github.com/wilmer-ai/joymind/actions/runs/52316861374/job/161801220750)和[第二次测试](https://github.com/wilmer-ai/joymind/actions/runs/52317140650/job/161802211489)中，10 万事件用例分别耗时 64.6 s、38.1 s，超出 30 s | `245daa7` 将存储和界面用例的准备工作从 100 次提交改为 2 次各 5 万条，保留总量、分页、重连和超时门槛。首次修复后存储用例用时 3.1 s |
| [旧版安装器构建](https://github.com/wilmer-ai/joymind/actions/runs/52317140688/job/161802211173)将配置值当成了文件名 | PowerShell 会拆分带点参数。引用完整 `-c.npmRebuild=false` 后成功生成历史版本 NSIS |
| [首次通过的安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52317816359)中，实际启动路径只在在线日志中可见 | `a466417` 让 PowerShell 同步记录 Playwright 输出，工作流检查转录中的安装路径、版本和 CLI 记录。首次运行的旧归档仅保留哈希、签名和生命周期摘要 |
| 托管机首次复验时，安装版从点击到持久化标题的 P95 为 123 ms | 立即显示待启动目标，收到正式快照才提供任务控制。跳过未改变的偏好写入。保留持久化耗时和原本机断言，单列即时反馈耗时 |
| [macOS ARM 作业](https://github.com/wilmer-ai/joymind/actions/runs/52317816499/job/161804535566)排队后因托管容量不足被取消 | `474c895` 保留默认 `macos-latest`，允许推送时用 `[macos-intel]` 明确选择 Intel 运行器，Windows 和两平台的检查步骤不变 |
| [macOS 取消测试](https://github.com/wilmer-ai/joymind/actions/runs/52319181595/job/161809213397)曾测得 663 ms，混入点击前的自动等待和轮询延时 | `b732bcd` 增加即时取消提示，分别测量点击事件到界面更新、到 CLI 取消事件的延迟。保留真实点击、500 ms 上限和最终停止断言 |
| 终端错误显示原先要手工复核 | `d3e646f` 增加审批中暂停、恢复、批准前无写入、批准后只执行一次、stdout、stderr、退出 7 和可见错误断言 |

首次全新 [Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52317816499/job/161804536116) 日志确认 pnpm 缓存未命中，使用冻结锁文件安装，构建、lint、类型检查、136 项单元及集成测试、12 项 E2E、发布文件检查和 26 项评测通过。后续新增终端用例，独立复跑不重复计数。

[Windows 安装版终端测试](https://github.com/wilmer-ai/joymind/actions/runs/52319514211/job/161810348352)在 `d3e646f` 通过。`windows-acceptance` 归档含 17 条安装目录启动记录。核对的方法如下。

1. 在全新 Windows x64 运行器上安装候选版，核对安装器和已安装 EXE 的 SHA-256、安装器签名状态、实际路径及版本。CLI 从本次生成的 npm 包离线安装。执行 13 项 E2E，覆盖双向读取历史、审批、取消、崩溃恢复与 10 万条事件分页，然后卸载。
2. 安装 `b08eb1f` 构建的 0.4.0（v4），启动两次，创建并重新打开会话与长输出。覆盖安装 0.5.0-rc.1（v5），再启动两次，检查旧会话、受管输出可读且仅有一份 v4 自动备份。卸载后验证程序已移除、历史库仍存在。
3. 将所有启动记录中的路径与 `%LOCALAPPDATA%\Programs\Joymind\Joymind.exe` 比对。确认两次安装的候选版安装器摘要一致，两个版本的安装器签名状态均为 `NotSigned`。归档仅含转录，未发布安装程序。

### 取消与性能复验

`b732bcd` 的 [Windows 源码测试](https://github.com/wilmer-ai/joymind/actions/runs/52320222589/job/161812771710)和 [NSIS 安装测试](https://github.com/wilmer-ai/joymind/actions/runs/52320222588/job/161812771474)均通过。下表单位为毫秒。冷启动取 5 次的 P95，首次反馈、持久化确认与事件可见分别取 20 次的 P95。取消两列为单次实际点击后的观测值。

| 环境 | 冷启动 | 首次反馈 | 持久化确认 | 事件可见 | 取消 UI | CLI 取消事件 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 本机 macOS arm64 | 643 | 18 | 28 | 58 | 1.6 | 67 |
| Windows CI 源码，独立 E2E | 438 | 15 | 96 | 42 | 3.3 | 20 |
| Windows NSIS | 554 | 13 | 101 | 43 | 3.3 | 27 |
| `474c895` Windows CI 源码，独立 E2E | 654 | 16 | 80 | 40 | 4.7 | 57 |
| `474c895` Windows NSIS | 755 | 17 | 182 | 50 | 4.6 | 24 |
| `474c895` macOS Intel 源码，独立 E2E | 1563 | 357 | 357 | 234 | 4.7 | 65 |
| `a48b84b` [Windows 源码，独立 E2E](https://github.com/wilmer-ai/joymind/actions/runs/52322144975/job/161819344985) | 476 | 15 | 97 | 41 | 3.4 | 32 |
| `a48b84b` [Windows NSIS](https://github.com/wilmer-ai/joymind/actions/runs/52322145107/job/161819346092) | 559 | 17 | 94 | 43 | 3.9 | 54 |

常规开发机开启 `JOYMIND_PERF=1` 通过全部性能断言。托管虚拟机记录 P95 样本，未启用开发机 P95 断言。Windows 安装版三次持久化确认 P95 为 94～182 ms，首次反馈 P95 为 13～17 ms。macOS Intel 托管机的反馈和事件可见延迟均超过开发机目标。两项取消断言在本机和托管环境均强制执行。

`a48b84b` 只更新文档。[Windows 评测](https://github.com/wilmer-ai/joymind/actions/runs/52322144975/artifacts/18061541386)和[安装转录](https://github.com/wilmer-ai/joymind/actions/runs/52322145107/artifacts/18061476693)已下载并核对 GitHub 归档摘要，分别确认 26/26 和 17 条实际安装路径记录。该次 [macOS 作业](https://github.com/wilmer-ai/joymind/actions/runs/52322144975/job/161819345648)未分配到运行器，整组 CI 标为失败。双平台签收证据采用同一代码的 `474c895`。
