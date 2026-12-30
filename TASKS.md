# Joymind 开发任务清单

本文将 [`SPEC.md`](./SPEC.md) 拆分为可分配给编码开发 Agent 的实施任务。任务以可审查、可测试的垂直切片为单位，不以“搭好某某框架”作为完成标准。

| 项目 | 内容 |
| --- | --- |
| 文档版本 | 0.5.0-rc.1 |
| 对应 SPEC | JM-SPEC-001 0.5.0-rc.1 |
| 当前阶段 | [版本收尾](#release-close)。37/42 项已完成，5 项待真实模型验收，分发与人工事项单列 |
| 目标 | 先交付可靠的单 Agent，再扩展桌面、Extension 和 Super Agent |

## 1. 编码开发 Agent 执行规则

1. 开始任务前阅读 `SPEC.md` 的相关章节、本任务及所有依赖任务。
2. 每次默认只领取一个任务；完成后更新任务状态、验证结果和必要的文档。
3. 不得为了减少工作量而删除 SPEC 的安全、恢复、迁移或端到端验收要求。
4. 发现 SPEC 矛盾或技术选型不可行时，先记录问题并提出变更，不得在 Implementation 中静默偏离。
5. 遵守现有包结构和依赖方向，不让 React、Electron、Provider SDK 或 SQLite 类型泄漏到 Core Interface。
6. 新代码使用 TypeScript 严格模式；外部输入必须通过 Zod 或等价 schema 校验。
7. 核心行为必须通过公开 Interface 测试；真实 Provider 测试与确定性 Fake Provider 测试分开。
8. 不在仓库中提交密钥、真实用户数据、模型响应中的敏感信息或本地配置。
9. 每个任务完成后至少运行与改动相关的测试、类型检查和 lint；里程碑完成时运行完整构建和 E2E。
10. 任务只有满足全部验收标准、验证通过且文档同步后才能标记为 `done`。

## 2. 状态与任务格式

任务状态使用：

- `todo`：尚未开始。
- `in_progress`：已领取，需注明开发 Agent 或分支。
- `blocked`：依赖未完成或存在外部阻塞，需注明原因。
- `done`：实现、测试、文档和审查均完成。

任务 ID 不因拆分子任务而复用；新增任务使用下一个未占用编号。

### 三批开发验收记录

[路线与原始验收标准](./docs/agent-backlog-2026-12-28.md)及[差距调研](./docs/agent-gap-analysis-2026-12-28.md)保留基线 134656a。下表按可复查的本次证据更新，早期阶段状态不替代发布签收。

#### 第一批 · R01–R07 · 2026-12-28 · `f1c0129`

| 编号 | 状态 | 交付与证据 |
| --- | --- | --- |
| R01 | done | 已修复依赖声明生成顺序、E2E 和 evals 类型检查、系统菜单与 Electron 准备。macOS 已复验，干净 [Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52317816499/job/161804536116) 通过 |
| R02 | done | 两条 HTTP/SSE 路径、6 个别名及冲突校验、auto 描述和历史剥离，见 providers/round-trip 与 runtime/safety |
| R03 | done | 能力记录、连接与探测分离、Responses 限制和 DeepSeek 非思考路径。模拟服务通过，真实 API 另见 R14 |
| R04 | done | 变更后重审、重复点击、过期写入、并发创建及删除前复核，见 runtime/safety 与 tools/fs |
| R05 | done | 三模式的强制复核、敏感文件拒绝、单文件短期委托及撤销、端点确认。未提供系统沙箱 |
| R06 | done | 逐调用预算、末轮用量、长度、无进展和在途超时测试通过 |
| R07 | done | v4 进程归属与转发、审批事务、双实例恢复。真实 Electron 取消在途 CLI 的反馈小于 500 ms，含迟到工具回归 |

本机 macOS arm64、Node 22.24、pnpm 11.22。冻结安装、build、lint、10 个包 typecheck、test、test:e2e 和 eval 通过。单测及集成共 116 项（core 3、app 5、storage 21、providers 28、tools 23、runtime 25、cli 1、desktop 10），另有 Electron/CLI E2E 7 项和 scripted 基线 1 项。R14、R16–R18 的真实账号、备份与安装发布门槛保持开放。

#### 第二批 · R08–R13 · 2026-12-28 · `b08eb1f`

| 编号 | 状态 | 本地验收与证据 |
| --- | --- | --- |
| R08 · JM-M1-004 | done | 中英混合、并行工具整组裁剪、小窗口拒绝超长目标。重启后从同一会话追问可见上次目标、回答及文件审批决定，首条目标保持稳定 |
| R09 · JM-M2-002/006 | done | 桌面按工作区、会话选取，单独继续或另起。删除先列 Run、外置产物、记录负载与空间，旧预览不可提交。跨目录续问被拒绝，删除会话后用户文件仍在 |
| R10 · JM-M1-009、JM-M2-006 | done | 两端可选 coding-assistant 或 reviewer、调整五项预算与预览。只读 Agent 拒绝写入。非交互待批 5、配置错误 3、取消 2，JSON 行可解析 |
| R11 · JM-M1-004/006/007、JM-M2-003/004/006 | done | 实际 Shell 的 stdout、stderr 增量先于结果到达，退出 3 与截断信息可查。大输出重开后可读，篡改摘要校验失败，删除会联动清理 |
| R12 · JM-M0-005、JM-M2-002、JM-X-004 | done | SQL 和 Electron 实测 10 万事件，首屏只读尾页，倒序载入不重复、不回退终态。增加 CLI 被强制终止后的单实例接管 E2E |
| R13 · JM-M0-005/006、JM-M1-010、JM-X-001 | done | 请求、重试、终止、预算、审批、工具和产物可关联。`report` 支持单次与跨任务统计。合成凭据覆盖分片消息、嵌套字段、数据库、事件、产物及统计 |

验证入口包括 [Core 上下文](./packages/core/src/domain.test.ts)、[会话与审计](./packages/runtime/src/session.test.ts)、[SQLite 分页](./packages/storage/test/sqlite.test.ts)、[历史与性能 E2E](./packages/e2e/tests/history.spec.ts)、[双端与崩溃恢复](./packages/e2e/tests/shared-store.spec.ts) 和 [CLI](./packages/e2e/tests/cli.spec.ts)。

**第二批复现方法与边界**

- macOS 27.2.1、Apple M4、Node 22.24.0、pnpm 11.22.0，使用源码构建的 Electron。本机运行 `pnpm build`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm test:e2e`、`pnpm eval`。类型检查覆盖 10 个包。通过 126 项单元及集成测试（core 4、app 6、providers 28、storage 22、tools 23、runtime 31、cli 1、desktop 11），12 项 E2E，1 项 scripted 评测。重复执行的 E2E 不重复计数。
- 设置保存与退出同时发生时，曾出现异步回调读取已释放运行时。改为只刷新目标变化的 Provider 并检查实例存活。设置、语言切换与关闭场景追加 IPC 错误断言并连续复跑 3 次。
- 将最终源码复制到无 dist、node_modules 和项目构建缓存的独立目录，用 `pnpm install --frozen-lockfile` 安装（复用 pnpm 包缓存），构建并单独准备 Electron 后复跑 lint、typecheck、test（含 E2E）和 eval，全部通过。下表记录这次复验。
- `JOYMIND_PERF=1` 启用 SPEC 第 21.1 节的阈值断言。冷启动按新进程和新用户目录到目标输入框可见计算，未清空系统缓存。本地操作按点击到标题首次渲染计算，事件延时按 SQLite 事件时间戳到首个可见回复帧计算。结果为最近秩 P95，样本小，仅代表本机。

| 本地指标 | 样本数 | 本机 P95 | 目标 |
| --- | ---: | ---: | ---: |
| 新配置冷启动 | 5 | 638 ms | <3000 ms |
| 本地反馈 | 20 | 24 ms | <100 ms |
| 事件到界面 | 20 | 48 ms | <200 ms |

R14 与 R15 的外部账号和真实评测不计入本批。当前环境未配置两条协议和 DeepSeek 的验收凭据。窗口按估算处理，脱敏只覆盖已知值和模式，外置产物应与数据库一起备份。当时待验的 R01 已在第三批后的 Windows CI 补验，完整 P0 仍由 JM-M2-008 签收。

#### 第三批 · R14–R18 · 2026-12-28 · 0.5.0-rc.1 · `26d6703`

Codex 在 `main` 开发。完整证据见[九项发布验收、平台与模型矩阵](./docs/release-0.5.0-rc.1.md)。R01 与 R17 已补齐 Windows 证据。R14、R18 仍需真实 API 记录，当前版本未签收完整 P0。

| 编号 | 状态 | 交付与验收 |
| --- | --- | --- |
| R14 · JM-M1-002/003/008 | in_progress | [真实 API 与回环评测](./evals/README.md)使用同一套写后回读、拒绝、流式取消和鉴权错误断言。CLI 仅授权新建 result.txt 一次，记录轮数、用量和脱敏检查。两种协议及 DeepSeek 本地通过。缺凭据时退出，三组真实证据待补 |
| R15 · JM-M1-010 | done | [p0-v2](./evals/baseline.json) 26/26，强约束全过。脚本 12、兼容协议 6、Messages 4、DeepSeek 4。真实及本地分组，按指纹比较成功率、Token、耗时和有依据的费用。故障覆盖命令错误、超时、取消、参数错误、限流、断流、杀进程、拒绝后改目标及大输出恢复。真实模型结果归 R14 |
| R16 · JM-M2-007 | done | [v5 迁移与恢复](./packages/storage/test/backup.test.ts)覆盖 WAL 一致快照、备份写入失败、DDL 中途回滚、事件顺序、权限默认、受管产物、拒绝覆盖与未来库、空库和损坏库。真实旧版 CLI 样本和两版 macOS 应用升级均验证 |
| R17 · JM-M2-007、JM-X-003 | done | [分发脚本](./packages/desktop/scripts/release.ts)、离线 npm CLI、[版本化 schema](./schemas/agent-definition.v1alpha1.json)、[许可](./docs/third-party.md)和路径校验已实现。macOS 解包与只读 DMG 内应用各通过 12 项 E2E，未签名。Windows NSIS 全新安装、执行、跨版本升级、重启和卸载已通过 |
| R18 · JM-M2-008、JM-X-001～004 | in_progress | 已复核九项门槛，更新 README、SPEC、任务、发布说明、安全、依赖与性能记录。同一提交的两平台 CI 和 Windows 安装验收已通过。真实模型相关的第 2～4 项仍待 R14 补证 |

**第三批提交前本机复验**　macOS 27.2.1 arm64、Node 22.24.0、pnpm 11.22.0。冻结安装、构建、lint、10 个包类型检查、release:check、test、test:e2e、eval 通过。136 项单元和集成测试（core 4、app 6、storage 30、providers 28、tools 23、runtime 31、cli 1、desktop 11、evals 2），另有 12 项 E2E。独立目录排除已有依赖及编译产物，复用 pnpm 包缓存再次验证。性能阈值开启时，源码冷启动、反馈、事件可见 P95 依次为 787、23、44 ms。

**单独待验 · 真实 API 凭据**　分别使用专用 OpenAI 兼容端点、独立 Anthropic Messages 及 DeepSeek，按[真实组流程](./evals/README.md#真实-api-待验)记录模型 ID、实际 CLI 工作区修改与回读、拒绝、取消、错误分类、用量和脱敏，DeepSeek 验多轮。不得以协议模拟签收。

**Windows x64 补验**　[Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52319514071/job/161810348368) 与 [NSIS 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52319514211/job/161810348352) 在 `d3e646f` 通过。新增终端审批、暂停恢复、输出与错误显示验证，安装版 13 项 E2E、旧版及升级后的两轮启动、历史与产物读取、卸载保留数据库均通过。转录已核对实际路径、版本、签名状态与 17 条启动记录。候选版未签名。

**取消修复后本机复验**　`b732bcd` 在 macOS arm64 通过构建、lint、类型检查、136 项单元和集成测试、13 项 E2E、发布文件检查及 26/26 本地评测。开启 `JOYMIND_PERF=1`，冷启动、首次反馈、持久化确认和事件可见 P95 为 643、18、28、58 ms，点击取消到界面更新为 1.6 ms，到 CLI 取消事件为 67 ms。

**同一提交的托管复验**　[`474c895`](https://github.com/wilmer-ai/joymind/commit/474c895a2be43791789bb59c172530c373d6adb4) 通过 [Windows x64](https://github.com/wilmer-ai/joymind/actions/runs/52320787466/job/161814755912)、[macOS Intel](https://github.com/wilmer-ai/joymind/actions/runs/52320787466/job/161814755533) 和 [NSIS 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52320787452/job/161814755264)。两平台各通过 136 项单元及集成测试、13 项 E2E、26/26 本地评测和发布文件校验，安装版另通过 13 项 E2E 及历史版、升级版重启验证。托管 ARM 运行器容量不足，本轮明确选用 Intel。未签名状态与真实 API 缺口见[发布验收记录](./docs/release-0.5.0-rc.1.md#windows-x64-安装验收)。

#### 第四批 · R14、R18、E01～E04 · 2026-12-29

Codex 在 `main` 实施。前三批的验收次数与平台记录保留原始口径。

| 编号 | 状态 | 交付与未完成项 |
| --- | --- | --- |
| R14、R18 | in_progress | [联合预检和签收](./evals/README.md#三组联合签收)验证指定模型、真实分组、写后回读、拒绝、取消、鉴权和脱敏。缺少三组凭据和模型 ID 时在发起请求前终止。三组各需 4/4，第 2～4 项真实证据与完整 P0 尚待签收 |
| E01 | done | Windows 和 macOS 分开触发并复用 [相同检查](./.github/workflows/verify.yml)，允许手动重跑和选择 macOS 架构。工作流静态校验与两个托管平台复验通过 |
| E02 | in_progress | `pnpm github:check` 验证 SSH 推送预检成功，gh 当前为 willmove 且无仓库写权限。需要 wilmer-ai 的 CLI 登录和 Actions 写权限后验收手动重跑 |
| E03 | in_progress | [NSIS 签名流程](./.github/workflows/windows-installer.yml)支持手动强制签名，校验候选安装器和安装后 EXE。PowerShell 合成签名策略 5 项通过，缺实际证书、密码和指纹 |
| E04 | done | SQLite 将新会话、Run 归属和首次事件纳入一次事务。回滚、并发归属和持久化验证通过。常规开发机执行原性能断言，托管机另记观察值 |

本机 macOS arm64、Node 22.24、pnpm 11.22。构建、lint、类型检查、139 项单元及集成、13 项 E2E、发布检查、26/26 本地评测及 actionlint 通过。`JOYMIND_PERF=1` 下冷启动、即时反馈、持久化确认、事件可见 P95 依次为 582、15、26、41 ms。取消 UI 和 CLI 分别为 4.3、43 ms。

第四批提交 [`e3dca9a`](https://github.com/wilmer-ai/joymind/commit/e3dca9a87929d4482cb56a8fc8b945064cfde1ae) 已通过 [Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52443908787)、[macOS CI](https://github.com/wilmer-ai/joymind/actions/runs/52443908784) 和 [Windows 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52443908774)。Windows 源码持久化确认 P95 为 83、93 ms，安装版为 75 ms。托管 macOS 独立复跑反馈、持久化确认和事件可见 P95 为 136、136、418 ms，仍高于开发机目标。托管环境单独记录观察值。未签名候选版的通过结果不计作 E03 签收。

#### 第五批 · N01、N02、N03、N07 · 2026-12-29

| 编号 | 状态 | 交付和验证 |
| --- | --- | --- |
| N01 | done | [计划和澄清](./packages/core/src/runtime.ts)只开放三项读取工具。已验证伪造写入和命令被拒绝、过期回答无效、暂停与重启后继续问答。桌面确认编辑后的步骤、范围和验收条件，重新审批后执行 |
| N02 | done | [检查点与恢复](./packages/tools/src/fs.ts)覆盖新建、替换、删除、连续写入、重启后逐文件撤回。已验证用户原有修改保留、事后编辑阻断、重复请求拒绝、已知敏感原文不保存。目录和 Shell 不承诺撤回 |
| N03 | done | [显式引用](./packages/tools/src/project.ts)支持相对路径、文件和目录选择、可选项目指令、预览与估算、启动重验。嵌套忽略规则、敏感文件、越界、二进制和超限测试通过。新增 `ignore@7.0.14`（MIT），更新许可清单 |
| N07 | done | [交付审阅](./packages/runtime/src/review.ts)与 [桌面组件](./packages/app/src/Workflow.tsx)展示逐文件差异、Git 对照、实际命令和退出码、外置产物及待核对项。桌面提供变更摘要与 PR 草稿复制，CLI 支持 `runs review`。无自动 Git 写入或外部发送 |

[运行时回归](./packages/runtime/src/workflow.test.ts)与 [Electron 端到端](./packages/e2e/tests/history.spec.ts)覆盖预览失效、澄清、确认、审批、写入、审阅、PR 文案和还原。复制测试使用隔离的剪贴板替身。第五批不改变 R14、R18、E02、E03 的外部验收条件。

本机 macOS arm64、Node 22.24、pnpm 11.22。冻结锁文件安装、构建、lint、10 包类型检查、发布文件与工作流静态检查通过。149 项单元和集成测试、14 项 E2E、26/26 本地评测通过，p0-v2 指纹匹配且强约束全过。`JOYMIND_PERF=1` 下冷启动、即时反馈、持久化确认、事件可见 P95 依次为 595、16、23、39 ms，取消界面和 CLI 分别为 2.4、51 ms。安装验收要求 14 次带 CLI 的已安装应用启动及新旧版本各两次启动。

第五批 [`359ebae`](https://github.com/wilmer-ai/joymind/commit/359ebae47298a60bcf4676cb6bc4fea385de8af7) 的 [Windows 源码 CI](https://github.com/wilmer-ai/joymind/actions/runs/52445490744) 通过，托管机持久化确认 P95 为 101、114 ms，超过开发机目标。[首次 Windows 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52445490705) 有 10 项超时。本机复现桌面包缺少 `@joymind/tools` 引用的 `ignore`，已补入桌面生产依赖。[打包检查](./packages/e2e/packaged.ts) 在启动前检查实际 ASAR，旧包可复现缺失报错。修复后 macOS arm64 解包应用与离线 CLI 通过 14/14 项，四项 P95 分别为 537、16、22、50 ms。修复提交 [`4c3343a`](https://github.com/wilmer-ai/joymind/commit/4c3343a2e0b5694f0b6ff3c23950dc06635df2b1) 已通过 [Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52447250792)、[macOS Intel CI](https://github.com/wilmer-ai/joymind/actions/runs/52447250666) 及 [Windows 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52447250691)，共核对 18 条安装版启动记录。

#### 第六批 · JM-M3-001/002、N04、N06 · 2026-12-29

按本批路线在 `main` 实施本地功能。JM-M2-008 的真实模型门槛仍保留，功能验收不代表完整 P0 或 M3 里程碑签收。

| 编号 | 状态 | 交付与验证 |
| --- | --- | --- |
| JM-M3-001 | done | [本地 stdio 客户端](./packages/tools/src/mcp/index.ts)经 ToolRuntime 接入。独立进程完成发现、工具映射、调用、取消和停用。运行期间冻结授权。使用 `@modelcontextprotocol/sdk@1.32.3` 的临时独立 Server 实测发现、审批与 `greet` 返回成功 |
| JM-M3-002 | done | [设置与通知界面](./packages/app/src/Services.tsx)和[主进程](./packages/desktop/src/main.ts)展示启动参数、目录和环境名，原生确认、逐工具授权、停用和日志。13 项 [MCP 回归](./packages/runtime/src/mcp.test.ts)覆盖恶意描述、环境隔离、崩溃、超时、取消、超限、重启、撤销与失效 |
| N04 | done | [本地 Ollama](./packages/providers/src/ollama.ts)按需检测，复核摘要，拒绝远程模型和重定向，桌面只读。[验收命令](./evals/src/local-model.ts)在限制外网访问的 macOS 环境下使用 Ollama 0.40.26 和 qwen2.5:0.5b，两轮模型调用、一次 `fs.read`，正确返回随机编号且文件未改变。首次宽泛提问曾选错文件，验收显式指定文件和参数，不推定通用任务成功率 |
| N06 | done | 任务列表、审批和结束提示、窗口最小化、点击回跳及中断恢复。重启不沿用自主委托。[Electron E2E](./packages/e2e/tests/history.spec.ts)使用真实窗口，替换原生确认框响应与系统通知投递，验证拒绝、重新确认、后台审批和点击跳转。真实系统横幅需操作系统授权 |

本机 macOS arm64，Node 22.24.0、pnpm 11.22.0。冻结锁文件安装、构建、lint、类型检查、发布检查及 actionlint 通过。166 项单元和集成、17 项源码端到端、17 项解包应用与离线 CLI 测试通过。p0-v2 本地 26/26 且硬约束全过、基线匹配。`JOYMIND_PERF=1` 下冷启动、首次反馈、持久化确认和事件可见 P95 为 554、17、17、42 ms。安装工作流验证 17 次带 CLI 的候选版启动和升级前后各两次启动。

首个提交 [`13b5ca9`](https://github.com/wilmer-ai/joymind/commit/13b5ca9cecdf584c8dd19221e1d0f44b9fdea17f) 的 [Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52470530931) 与 [Windows 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52470530867) 通过，已核验 21 条启动记录。Windows 源码持久化确认 P95 为 83、87 ms，安装版为 114 ms。[macOS Intel 初次验收](https://github.com/wilmer-ai/joymind/actions/runs/52470530872) 中 MCP 界面流程到达 30 秒总时限，单步原因未记录。后续修复工作目录异步加载和状态轮询覆盖操作结果的风险，补充目录、服务发现及对话框关闭断言，保留原总时限复测。

[`6e7dd39` 的 Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52471601194) 通过。新增单步断言在 [macOS Intel](https://github.com/wilmer-ai/joymind/actions/runs/52471601122) 和 [Windows 安装版](https://github.com/wilmer-ai/joymind/actions/runs/52471601120) 定位到后台弹窗重新打开并拦截审批点击。将关闭事件延迟两帧可在本机复现。已将弹窗可见性与通知刷新分开管理，增加延迟关闭回归，保留真实点击、审批和安装启动次数校验。

[`2f647a0`](https://github.com/wilmer-ai/joymind/commit/2f647a0d3b1fd3206c2da5c05a5073d775dbf120) 修复弹窗遮挡，延迟关闭及通知跳转测试本机三轮 6/6。[Windows 源码 CI](https://github.com/wilmer-ai/joymind/actions/runs/52472535605) 中 Ask 模式合并测试用时 5.96 秒，超过单项 5 秒上限。将三种权限模式下的 Shell、删除和敏感路径拆成 9 个独立用例，逐项关闭数据库和计时器。每项仍使用真实 SQLite，补充审批数和禁止执行断言。运行时测试文件改为串行，保留原超时和并发场景，运行时回归 57/57。拆分后本机共 172 项单元与集成通过，源码和解包应用端到端各 17/17，基线 26/26。原性能断言下四项 P95 为 601、15、24、42 ms。

[`71006d5` 的 Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52473239174) 运行时 57 项通过，另有一次冷启动场景 `Measure-0` 渲染超时。原测试仅等待目标框可见，可能在偏好加载前点击禁用按钮。已把工作区就绪计入冷启动时间，每轮确认按钮可用并在超时时标注具体渲染阶段。保留 5 次冷启动、20 次交互、5 秒渲染超时与全部性能断言。

外部条件仍有三组真实云端 API（R14、R18）、具备 Actions 写权限的 gh 登录（E02）和 Windows 签名证书、密码及指纹（E03）。本机 SSH 推送与 gh 手动触发权限分开验证。第六批保持未签名候选版范围。

#### 第七批 · JM-M3-003～006、N05、N08 · 2026-12-29

Codex 在 `main` 上按第七批路线开发。M3 以明确授权的本地扩展、受限模型和只读 Agent 为范围。继续保留 JM-M2-008 的真实模型签收门槛。

| 编号 | 状态 | 交付与验证 |
| --- | --- | --- |
| JM-M3-003 | done | [清单与版本校验](./packages/extensions/src/manifest.ts)、[发布 Schema](./schemas/extension.v1alpha1.json)、发现、安装、升级、移除与会话级启停。覆盖未知字段、错误版本、权限不匹配、损坏包、升级取消及旧授权失效 |
| JM-M3-004 | done | [隔离 Worker](./packages/extensions/src/worker.ts) 与 [Core 注册接口](./packages/core/src/types.ts)。使用 [Wasm 示例](./examples/extensions/uppercase.json) 跑通逐次审批的工具和本地 Provider，测试陷阱、死循环、非法消息、超限、取消与停用。禁止宿主导入，不支持任意 Node.js 扩展 |
| JM-M3-005 | done | [Agent 包](./examples/extensions/reviewer.json)按只读交集、Ask 和更小预算运行。[SQLite v6](./packages/storage/src/sqlite.ts) 按工作区保存记忆和模板，启用、编辑、禁用、过期、冲突保护与删除有回归。删除当前记忆不会重写备份与历史回复 |
| JM-M3-006 | done | 桌面和 CLI [诊断导出](./packages/runtime/src/diagnostics.ts)使用白名单，只导出统计、可选事件时间线和选定产物统计。覆盖敏感字段扫描、跨任务和检查点拒绝、禁止覆盖、[备份恢复、迁移和损坏处理](./packages/storage/test/backup.test.ts) |
| N05 | done | [模板与工作区界面](./packages/app/src/Library.tsx)支持创建、覆盖、删除、参数替换及应用到草稿。保存内置 Agent、预算与权限偏好。默认 Ask，不能恢复自主委托或附件 |
| N08 | done | 公开 [HTTPS 读取](./packages/desktop/src/web.ts)、本地 HTML、[隔离 Chromium 验证](./packages/desktop/src/browser.ts)。支持展开折叠内容、限定选择器、文本断言、预览与单次引用。覆盖内网拒绝和恶意静态 HTML，不支持登录与站点脚本 |

本机使用 macOS arm64、Node 22.24.0 和 pnpm 11.22.0。冻结安装、构建、lint、类型检查通过。单元与集成共 194 项通过，包含 9 项隔离宿主和 8 项扩展、记忆、模板及诊断联合回归。独立 `@modelcontextprotocol/sdk@1.32.3` 服务的 `greet` 经授权、审批与 ToolRuntime 调用成功。用 Electron 访问 `https://example.com/`，实际页面含标题和段落，首次检查不存在的 `h1` 返回零匹配，改用 `p` 后通过。端到端验证替换系统文件选择与确认响应，保留实际浏览器、文件、Worker、数据库和审批流程。

首轮 [桌面验收](./packages/e2e/tests/history.spec.ts) 定位并修复 React 列表键重复和本地 HTML 入口误要求 URL 两个问题。随后三条新增流程均通过。Windows 安装验收要求候选版与离线 CLI 联测至少 20 次，升级前后各至少两次，均校验真实安装路径。

本机源码与解包应用加离线 CLI 各 20/20，发布检查通过，p0-v2 评测 26/26、硬约束全过、基线匹配。启用 `JOYMIND_PERF=1` 的源码冷启动、首次反馈、持久化确认与事件可见 P95 依次为 761、7、18、39 ms。解包版为 671、8、20、41 ms。CLI 将 v6 数据库备份并恢复至新路径，9 条事件及其顺序逐项相同。

外部验收仍需 R14、R18 的三组真实模型配置，E03 的 Windows 证书、密码与指纹，E02 的 GitHub CLI Actions 写权限。当前预检缺凭据时在请求前退出。真实系统通知与原生对话框交互仍待授权环境人工核对。

#### 第八批 · JM-M4-001～004、N09 · 2026-12-30

本批开放 Core 和 CLI 只读任务图。原有单 Agent 仍是默认入口。桌面编排、写入隔离及 P2 签收进展见[第九批](#batch9)。

| 编号 | 状态 | 交付与验证 |
| --- | --- | --- |
| JM-M4-001 | done | [同一运行时的父子 Run](./packages/core/src/runtime.ts) 和 [SQLite v7](./packages/storage/src/sqlite.ts)。多层树按叶任务与规划汇总，预留所有尝试的预算。覆盖权限交集、并发超支、根取消、v6 升级、备份恢复及禁止单独删除子记录 |
| JM-M4-002 | done | [DAG 调度器](./packages/core/src/scheduler.ts)与持久化任务表。验证依赖环、菱形图、确定性顺序、跨根 Provider 并发、失败阻塞和重复命令。强制结束独立 CLI 进程后恢复，已完成分支不重放，结果不明的请求标记失败，独立分支继续 |
| JM-M4-003 | done | [内置 Supervisor 和严格规划协议](./packages/core/src/graph.ts)、[示例计划](./examples/supervisor/plan.json)。支持显式计划或一次模型规划。覆盖缺字段、目标去重、规划预算不足、有限备选、重复产物停止与人工介入。字面检查不证明语义正确 |
| JM-M4-004 | done | [运行时回归](./packages/runtime/src/supervisor.test.ts)覆盖独立消息、显式结果引用、跨工作区与检查点拒绝、大输入截断和敏感值过滤。子结果含逐项核验、摘要、来源 Run、校验和和用量，可按树内任一 Run ID 查询 |
| N09 | done | [四组离线对照](./evals/src/readonly.ts)覆盖本仓库两个包的名称与版本核对、1/2/4 个文件编号提取。单 Agent 与只读任务图各 4/4。两套平台 [CI](./.github/workflows/verify.yml) 单独校验并归档 readonly.json |

首次 [CLI 验收](./packages/e2e/tests/cli.spec.ts)发现子 Run 的分派事件与任务投影共用前缀，导致创建事务回滚。已改为 `subagent.assigned`，重开后用子 Run ID 能读回一致的任务图。

本机 macOS arm64、Node 22.24.0、pnpm 11.22.0。冻结安装、构建、Lint、类型检查、发布检查通过。单元及集成 227/227，源码端到端与解包应用加离线 CLI 各 22/22。源码冷启动、首次反馈、持久化确认和事件可见 P95 依次为 701、16、18、38 ms，解包版为 496、8、19、39 ms。另用 6 个根任务并行调度 48 个叶任务，每个仅执行一次，观测到同 Provider 峰值 2。p0-v2 评测 26/26，硬约束通过，基线匹配。

N09 本机项目分析中，单 Agent 与两个子任务均正确引用两个清单。含一次规划的监督任务图累计消耗估算 3679 Token，单 Agent 为 2614。四组累计估算 13812 对 8857 Token，耗时 287 对 193 ms。模型响应与单价均为模拟值，现有证据不足以支持提高默认并发或改用多 Agent。

**需外部条件另验**

- R14、R18 仍缺 OpenAI 兼容端点、Anthropic 和 DeepSeek 的真实凭据与模型配置。`pnpm acceptance:check` 在发请求前退出。真实模型的并行收益和费用需另测。
- E03 签名安装包需要 `WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD` 和 `WIN_SIGNER_THUMBPRINT`。本批使用未签名安装验收通道。
- E02 手动触发或重跑工作流需要有 Actions 写权限的 GitHub CLI 身份。当前 gh 为 willmove 且仓库写权限为 false，SSH 推送可触发自动工作流。原生系统通知和点击跳转仍需获授权桌面环境人工确认。

<a id="batch9"></a>

#### 第九批 · JM-M4-005～008 · 2026-12-30

| 任务 | 状态 | 交付 |
| --- | --- | --- |
| JM-M4-005 | done | [工作区锁](./packages/tools/src/locks.ts)、[临时草稿和检查点](./packages/tools/src/fs.ts)、[写任务调度](./packages/core/src/scheduler.ts)。写任务串行，独立读取并行，先看差异再批准。未开放任意命令或多文件自动合并 |
| JM-M4-006 | done | [桌面任务树与编辑器](./packages/app/src/Supervisor.tsx)、[IPC](./packages/desktop/src/contracts.ts)、[CLI](./packages/cli/src/index.ts)。支持根任务下钻、用量与产物、单次审批、冲突、取消和恢复 |
| JM-M4-007 | done | [同题对照](./evals/src/supervisor.ts)与[故障注入](./evals/src/supervisor-faults.ts)接入[两平台 CI](./.github/workflows/verify.yml)，单独归档 `supervisor.json`。有费用或收益疑问时保留单 Agent |
| JM-M4-008 | in_progress | 已提供[用户指南](./docs/super-agent.md)、[可运行示例](./examples/supervisor/edit-plan.json)和下列验收证据。真实 Provider 测试和真实费用收益仍待验，不签发完整 P2 结论 |

**SPEC 23.3 逐项核验**

| 门槛 | 验收记录 |
| --- | --- |
| 父子层级与深度 | [运行时](./packages/runtime/src/supervisor.test.ts)执行根、分组、叶节点三级并验证汇总。[图校验](./packages/core/src/graph.test.ts)拒绝超过允许深度的计划 |
| 并行只读 | [桌面 E2E](./packages/e2e/tests/history.spec.ts)查看并发状态、分支结果和产物，独立链峰值为 2。DAG 限定汇总只使用已声明的产物 |
| 写入冲突 | [跨进程锁](./packages/tools/src/locks.test.ts)验证超时、取消、进程被杀后重取锁。[合并回归](./packages/runtime/src/merge.test.ts)验证双库竞争只有一方成功，外部编辑不会被过期差异覆盖 |
| 权限与预算 | 逐路径授权，拒绝越界、重复目标、写入重排和复用授权。厂商超报后停止派发，审批超时失效。另验证规划无进展仅重试一次即停止 |
| 失败与审计 | 失败只阻塞依赖分支，成功兄弟节点的状态、引用、校验和与实际用量保留。通过子 Run ID 和重开数据库查询 |
| 根取消与副作用 | [CLI 跨进程审批](./packages/e2e/tests/cli.spec.ts)与桌面重载、取消和重启。检查点持久化后取消不会覆盖目标。在写入前和替换后分别强制退出，恢复时对照文件，保留可撤销证据，不重发写操作 |
| 相同任务量化对照 | `p2-v1` 6 组共 12 对，单 Agent 与监督任务各 12/12，4 项故障注入通过。含 3 组确定性只读任务和 3 组本地协议回环。真实场景未验 |

**本机验收**　macOS arm64、Node 22.24.0、pnpm 11.22.0。冻结安装、构建、Lint、类型检查和发布检查通过。单元及集成测试 240/240，源码端到端、解包应用与离线 CLI 端到端各 27/27。源码冷启动、首次反馈、持久化确认和事件可见 P95 为 734、8、26、43 ms，解包版为 537、8、17、39 ms。p0-v2 26/26，硬约束通过且基线匹配，N09 两种执行方式各 4/4。安装包工作流要求至少 25 次候选应用启动，另核实旧版与升级后重启。

首次桌面联调发现任务树和详情使用了相同的 React 键，切换视图时可能重复显示。分开键后重跑五个新增端到端场景通过。另在检查点落库与文件替换之间注入根取消，确保子任务立即停止。合并回归包含 10 个用例。

**远程验收**　[bb5d1da](https://github.com/wilmer-ai/joymind/commit/bb5d1da690ce3ac1933d0a72595f381310ffc613) 的 [Windows CI](https://github.com/wilmer-ai/joymind/actions/runs/52660290211) 和 [macOS Intel CI](https://github.com/wilmer-ai/joymind/actions/runs/52660290136) 各通过 240 项单元及集成测试，端到端各两轮 27/27。两平台评测归档校验通过，结果与本机相同。[Windows 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52660290090)通过未签名 NSIS 全新安装、离线 CLI、重启、历史和产物保留、升级及卸载。转录中 25 次候选版启动、旧版和升级后各 2 次，安装器及应用哈希一致。

按 SPEC 21.1 在常规开发机按阈值验收。另记录托管机 P95 波动。Windows 两轮确认耗时为 179、134 ms，安装版为 141 ms。macOS Intel 两轮首次反馈与确认分别为 263、695 ms，第二轮冷启动 8236 ms、事件可见 565 ms。部分观测超过开发机目标，不能据此宣称所有机器达标。

三项工作流日志均提示四个 v4 Action 目标运行时已弃用。将检出、pnpm、Node 环境准备和归档组件更新到使用 Node.js 24 的发行版，按完整提交 ID 固定。项目测试保持 Node.js 22 和 pnpm 11.22.0，不调整测试或性能门槛。

**本机对照**　以下是相同文件与固定计划的三次读任务样本。各项按单 Agent / Super Agent 顺序排列。耗时为中位数，模拟每轮等待 30 ms。按每百万输入、输出 Token 分别 1 和 2 美元估算。

| 场景 | Token | 估算美元 | 耗时 ms | 选择建议 |
| --- | ---: | ---: | ---: | --- |
| 单个短文件 | 1003 / 1169 | 0.001097 / 0.001263 | 106 / 111 | 单 Agent |
| 两条独立读取链 | 34384 / 22092 | 0.034808 / 0.022540 | 299 / 183 | 可试并发 |
| 两条链与产物汇总 | 34384 / 22793 | 0.034808 / 0.023275 | 265 / 237 | 可试分支加汇总 |

这些场景只衡量手动计划。自动规划还需另计一次调用，见第八批 N09。协议回环每种仅一对，响应中的固定用量不能衡量真实节省。默认不切换到多 Agent。

**需外部条件另验**

- JM-M4-008、R14、R18 需要 OpenAI 兼容、Anthropic 与 DeepSeek 的真实 API 密钥和模型，兼容服务另需 HTTPS 基址。三组真实评测预检均在发请求前拦截。按[评测说明](./evals/README.md#p2-任务图对照)保留只读对照、受控合并与实际用量证据。
- E03 的 Authenticode 签收需 `WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD` 和 `WIN_SIGNER_THUMBPRINT`。自动安装验收使用未签名通道。
- E02 主动派发、重跑工作流需 Actions 写权限。SSH 推送可触发自动验收。原生通知与点击返回仍需获操作系统授权的真实桌面人工确认。

<a id="release-close"></a>

### 0.5.0-rc.1 版本收尾 · 2026-12-30

不新增开发批次。以上按批次记录历史，下表为当前结论。[人工操作单](./docs/release-checklist.md)含命令、所需权限与判据。M0～M4 共 42 项，37 项完成、5 项待验收。R14、R18 与这 5 项有重合，工程与分发事项单列。

| 状态 | 范围 | 交付证据或关闭条件 |
| --- | --- | --- |
| 已完成 | N05 | [桌面模板](./packages/app/src/Library.tsx)补齐“仓库审查”“资料整理”、成功任务提取、参数与验收说明复用、导入前工具预览及范围收缩。[运行时测试](./packages/runtime/src/library.test.ts)验证隔离、脱敏、越权拒绝，[桌面测试](./packages/e2e/tests/history.spec.ts)验证保存、重载、应用与重新提取 |
| 已完成 | E01、E04 与本机回归 | 本机 macOS arm64 冻结安装、构建、lint、类型检查、244 项单元及集成测试、28 项源码 E2E 与发布检查通过。p0-v2 26/26，N09 四组对照、P2 十二对和四项故障注入通过。开发机 P95 冷启动 686 ms、即时反馈 19 ms、事件可见 38 ms。托管 Intel 性能独立观察 |
| 已完成 | E05 macOS arm64 | [签名分发流程](./scripts/macos-release.sh)完成应用和 DMG 两次签名、公证、回执校验、票据装订、Gatekeeper 与升级复测，详见[实测证据](#e05) |
| 已完成 | E07 发布预演 | CLI tarball 已做离线 npm dry-run，未公开发布 |
| 已完成 | E06 Linux x64 | [Linux AppImage](./.github/workflows/linux.yml)从镜像解包运行，验证系统剪贴板、最小化和通知点击后恢复。X11 虚拟桌面覆盖安装包路径和离线 CLI，不覆盖原生 FUSE |
| 待验收 | R14、R18 · JM-M1-002、003、008 和 JM-M2-008 | 兼容端点、Anthropic、DeepSeek 的密钥、模型 ID 及兼容服务地址未配置。三组真实验证各 4/4 后复核 P0 第 2～4 项和其余证据 |
| 待验收 | JM-M4-008 | 真实模型同题对照、用量与费用依据，另做一次真实写入提案的人工审批和结果复核 |
| 待验收 | E02、E03 | SSH 推送可自动触发，当前 gh 账号无写权限。须实测手动派发。Windows 正式签名另需证书、密码、预期指纹及签名运行证据 |
| 待验收 | E05 全新 Mac 人工首装 | 由另一台未安装过 Joymind 的 Apple Silicon Mac 下载同一镜像，保留隔离属性，核对摘要、Finder 安装、首次打开提示、重启与历史。无需重签。Intel 版没有正式签名 |
| 待验收 | N06 与桌面人工核验 | 在已授权的真实桌面检查通知横幅、点击定位、原生确认和目录选择、复制到外部编辑器 |
| 暂缓 | E07、E08、E09 | 正式版本号、Git 标签和公开上传需发布决策及权限。独立系统级沙箱和厂商账单同步留在候选版范围外，现有进程隔离及费用估算的限制继续保留 |

[Linux 首轮验收](https://github.com/wilmer-ai/joymind/actions/runs/52669268449)从镜像启动并通过系统剪贴板验证，27/28 项通过。Xvfb 环境下等不到窗口最小化。验收环境增加 Openbox 并等待窗口管理器就绪，保留最小化、点击通知和恢复任务原断言。[修复提交 0bb9d66 的复验](https://github.com/wilmer-ai/joymind/actions/runs/52669617416)通过 28/28。校验归档摘要及 26 次实际启动路径，确认窗口和系统剪贴板测试通过。真实通知横幅仍需人工检查。

[Windows 复跑](https://github.com/wilmer-ai/joymind/actions/runs/52669617444)发现计划与模板两个验收字段同时挂载时，模糊标签选择器会匹配两项。测试改为等待模板字段挂载，精确填写计划字段，另验模板内容未被修改。Windows 和 macOS 源码校验分别保留三份离线评测。NSIS 转录须有至少 26 次带 CLI 的候选版启动和新旧版各两次跨重启。最终结果以[同一提交的四条工作流](https://github.com/wilmer-ai/joymind/actions)及归档为准。

<a id="e05"></a>

#### E05 · macOS arm64 签名与 Apple 公证 · 2026-12-30

- **成品**　`Joymind-0.5.0-rc.1-mac-arm64.dmg`，装订后 SHA-256 为 `1d78415d44b970359976772ff84c5b7969d1f1dd08d730634d5f009376dc0a6a`。应用标识 `dev.joymind.desktop`，版本 `0.5.0-rc.1`。成品与 Apple 原始回执仅本地留存，同名旧包不适用此结论。
- **签名与公证**　获本次授权的 Developer ID Application 身份通过团队、时间戳、加固运行时与深度签名检查。应用 ZIP 和 DMG 两次提交均为 `Accepted`，两份 Apple 日志各 0 个问题。分别比对提交 ID、上传摘要，装订并验证应用和镜像票据。Gatekeeper 均报告 `Notarized Developer ID`，镜像内应用通过 `syspolicy_check distribution`。已移除临时签名身份并恢复原钥匙串搜索列表。
- **测试与迁移**　macOS arm64 冻结安装、构建、lint、类型检查、250 项单元及集成测试通过，其中 [6 项公证回执测试](./packages/desktop/scripts/verify-notary.test.ts)覆盖状态、提交 ID 及文件摘要。源码、签名应用和最终镜像内安装副本各 28/28，后两轮各有 26 次携带离线 CLI 的实际应用启动。离线 p0-v2、N09、P2 门槛均通过。独立目录中从 `b08eb1f` 的 0.4.0 升级，两版各启动两次，旧任务与受管产物可读，v4 备份只有一份。
- **人工边界**　旧版首次演练退出时等待系统钥匙串授权。改为在 macOS 测试进程启动之初传入 Playwright 的隔离开关，复测通过。正式应用设置不变。[安装复核脚本](./scripts/verify-macos-install.sh)接受本次签名成品，拒绝错误摘要、未签名镜像和不匹配的旧应用。隔离目录实测不覆盖另一台 Mac 的浏览器下载、系统首次打开对话框与人工确认，参见[操作单](./docs/release-checklist.md)。
- **远程回归**　macOS CI 在无签名凭据的环境重建本机架构 DMG，验收安装路径、版本、CLI 和桌面流程，归档 `macos-dmg-acceptance` 的测试转录及 SHA-256。该归档与本地签名成品分开记录。

### 当前实施状态

| 任务 | 状态 | 证据或剩余事项 |
| --- | --- | --- |
| JM-M0-001～006 | done | 构建、状态机、双 Store Contract、Event、预算与模拟 Run 测试通过 |
| JM-M1-001/004/005/006/007/009 | done | Provider Contract、Context、工具安全、CLI 与真实 Workspace E2E 通过 |
| JM-M1-002/003 | in_progress | 统一目录、DeepSeek 等 Provider 的本地真实 HTTP/SSE 测试通过；外部厂商 API smoke 待有效凭据 |
| JM-M1-008 | in_progress | 完整闭环和恢复已验证；真实厂商驱动的文件修改仍待验收 |
| JM-M1-010 | done | 版本化 p0-v2 与故障注入及比较门槛通过。真实模型验收另归 JM-M1-002/003/008 |
| JM-M2-001/002/003/004/006 | done | IPC schema、reducer、桌面 E2E、写前 Diff、历史和控制验证通过 |
| JM-M2-005 | done | 多 Provider 设置、连接测试、偏好持久化、异步 safeStorage 与 Windows 密钥生命周期 E2E |
| JM-M2-007 | done | Windows x64 NSIS 安装、重启、升级、卸载及保留历史验证通过。CLI、备份恢复和 macOS arm64 签名 DMG 已验证，Windows 包未签名 |
| JM-M2-008 | in_progress | Windows 平台签收完成，真实 Provider 与完整 P0 仍待签收 |
| JM-M2-009/010 | done | Provider 目录与双语资源、设置中心、目录选择、偏好并发和重载 E2E |
| JM-M2-011 | done | 官方模型调研、当前回退预设、在线列表/分页、Qwen 管理端点、GLM 降级与桌面获取 E2E |
| JM-M2-012 | done | 三种权限模式、保留字段剥离、Run 迁移、通用偏好、运行详略、Markdown 消毒、中英文系统菜单及对应 E2E |
| JM-M3-001/002、N04、N06 | done | 已验证本地 MCP、Ollama 只读接入和后台任务，边界见第六批 |
| JM-M3-003～006、N05、N08 | done | 隔离扩展、只读 Agent 包、工作区记忆、诊断导出、受控网页验证及[补齐后的 N05](#release-close) |
| JM-M4-001～004、N09 | done | 第八批已实现只读父子 Run、层级预算、DAG 调度、规划核验与产物引用。四组离线对照通过，默认仍为单 Agent |
| JM-M4-005～007 | done | 写入隔离、任务树与审批、单 Agent 对照及故障注入已交付 |
| JM-M4-008 | in_progress | [第九批验收记录](#batch9)，保留真实 Provider 与实际费用收益验收 |

每个任务包含：

- **依赖**：开始前必须完成的任务。
- **范围**：允许修改的主要 Module 或目录。
- **交付**：必须产生的代码、配置或文档。
- **验收**：可验证的完成条件。
- **验证**：最低测试要求。

## 3. 总体依赖与并行策略

```text
M0 工程与领域基础
  → M1 单 Agent + CLI 垂直闭环
    → M2 Electron + React 桌面闭环
      → M3 MCP 与 Extension
        → M4 Super Agent

M0 内部：001 → 002 → 003/004 → 005/006
M1 内部：Provider、Tool、Context 可并行；008 必须最后集成
M2 内部：Electron 壳与 UI 基础可并行；E2E 必须最后集成
```

可以并行的任务必须使用独立分支或 worktree。共享 `SPEC.md`、公共类型、数据库 migration 和根构建配置时，需要显式协调，避免多个 Agent 同时重写。

## 4. M0：工程骨架与领域契约

### JM-M0-001：初始化 monorepo 与质量工具

- **依赖**：无。
- **范围**：根目录构建配置、`packages/*`、CI。
- **交付**：
  - pnpm workspace、TypeScript 严格模式和包 exports。
  - ESLint 依赖方向规则、格式化配置、Vitest 基础配置。
  - `packages/core`、`providers`、`tools`、`storage`、`app`、`desktop`、`cli` 的最小包结构。
  - GitHub Actions 或等价 CI，执行 install、lint、typecheck、test、build。
  - 根命令：`pnpm lint`、`typecheck`、`test`、`build`。
- **验收**：干净环境仅按照 README 即可完成安装和全量检查；Core 不依赖 React、Electron、Provider SDK。
- **验证**：CI 全绿；依赖方向违规的测试用例被 lint 拒绝。

### JM-M0-002：定义领域模型、配置 schema 与错误模型

- **依赖**：JM-M0-001。
- **范围**：`packages/core`。
- **交付**：
  - Workspace、Session、Run、RunEvent、ToolCall、Approval、Artifact、Budget 类型。
  - `RunStatus`、Tool 状态、`RunCommand`、NormalizedError。
  - `AgentDefinition` v1alpha1 Zod schema 和版本拒绝规则。
  - Run 的 `parentRunId`、`rootRunId`、`mode` 等 Super Agent 预留字段。
- **验收**：未知配置字段被拒绝；类型不包含任何厂商 SDK/Electron/SQLite 类型；状态与 SPEC 第 9 节一致。
- **验证**：合法/非法配置、Budget 默认值、状态枚举和错误规范化单元测试。

### JM-M0-003：实现 SQLite RunStore 与内存 Adapter

- **依赖**：JM-M0-002。
- **范围**：`packages/storage`、Core Store Interface。
- **交付**：
  - 统一 RunStore Interface、SQLite 和内存 Adapter。
  - `schema_migrations`、Workspaces/Sessions/Runs/Events/Messages/ToolCalls/Approvals/Artifacts 表。
  - `(run_id, seq)` 唯一约束、事务化 Event 追加与物化状态更新。
  - WAL、外键、分页查询和 Run 版本并发检查。
- **验收**：同一 Event 不会重复提交；非提交状态不可见；进程重开后可读取旧数据；两个 Adapter 通过同一 Contract 测试。
- **验证**：事务回滚、并发命令、重复 Event、分页和至少一次升级 migration 测试。

### JM-M0-004：实现 Run 状态机与幂等命令处理器

- **依赖**：JM-M0-002。
- **范围**：`packages/core`。
- **交付**：
  - SPEC 第 9 节状态迁移和不变量。
  - 带 `commandId` 的幂等 pause/resume/cancel/approve/reject/answer 命令。
  - `interrupted`、终态保护和 `finishReason`。
- **验收**：非法迁移被拒绝；重复命令无副作用；暂停/取消后无法启动新步骤。
- **验证**：状态转移表全覆盖、重复/乱序命令、终态写入和预算耗尽测试。

### JM-M0-005：实现 Event 发布、重放与查询模型

- **依赖**：JM-M0-003、JM-M0-004。
- **范围**：`packages/core`、`packages/storage`。
- **交付**：
  - `events(runId, afterSeq)` 重放和实时订阅。
  - 单调 `seq`、correlation/causation ID、订阅清理。
  - Run Snapshot 与 Event 的一致事务。
- **验收**：订阅者断线后不重不漏地重放已提交 Event；取消订阅无资源泄漏；UI 不可看到未提交状态。
- **验证**：多订阅者、断线重连、重复订阅、提交失败和高事件量分页测试。

### JM-M0-006：实现 Budget 与确定性模拟 Run

- **依赖**：JM-M0-004、JM-M0-005。
- **范围**：`packages/core`。
- **交付**：
  - Step、ToolCall、Token、费用、墙钟时间和无进展预算计数。
  - 不依赖真实模型的 Fake Provider 与模拟 Tool。
  - 从 `start` 到终态的确定性 AgentRuntime 骨架。
- **验收**：预算超限进入规定终态；给定相同 Fake 输入可重现 Event 序列；M0 不需要 UI。
- **验证**：预算边界、模拟完成/失败、重放和进程恢复测试。

### M0 里程碑验收

- 全部 JM-M0 任务为 `done`。
- 纯 Core 集成测试可以启动、暂停、恢复、取消和完成模拟 Run。
- SQLite 与内存 Store 均通过 Contract 测试。
- CI、类型检查、lint、测试和构建全绿。

## 5. M1：单 Agent 与 CLI 垂直闭环

### JM-M1-001：定义 Provider Contract 与流式归一化

- **依赖**：JM-M0-006。
- **范围**：`packages/providers`、Core Provider Interface。
- **交付**：
  - ModelRequest、ModelEvent、ModelCapabilities、Provider 配置 schema。
  - 文本和 ToolCall 流式拼接、取消、用量和完成原因。
  - Provider 错误分类与重试判定。
- **验收**：Core 只消费统一事件；不完整 ToolCall 不会被执行；取消传递到 Provider。
- **验证**： fragmented stream、断流、无效 JSON 参数、用量缺失和 AbortSignal 测试。

### JM-M1-002：实现 OpenAI 兼容 Provider Adapter

- **依赖**：JM-M1-001。
- **范围**：`packages/providers/openai-compatible`。
- **交付**：可配置 base URL、模型、密钥引用、超时和重试；支持流式文本、工具调用和能力声明。
- **验收**：通过真实兼容服务完成对话与工具调用；密钥不进入日志/Event；认证错误不无限重试。
- **验证**：Contract 测试、模拟限流/服务端错误，以及一个真实服务的手工或受控 CI 验收记录。

### JM-M1-003：实现第二类独立 Provider Adapter

- **依赖**：JM-M1-001。
- **范围**：新增独立 Provider 包。
- **交付**：采用不同消息格式的真实 Provider Adapter、配置文档和能力映射。
- **验收**：无需修改 AgentRuntime 即可切换 Provider；两个 Adapter 均通过 Contract 测试。
- **验证**：流式、工具、认证失败、限流、取消和模型能力降级测试。
- **备注**：具体厂商由 SPEC 第 28 节决策确定；未确定前此任务为外部决策阻塞，不得伪造支持。

### JM-M1-004：实现 ContextManager 与上下文裁剪

- **依赖**：JM-M0-006、JM-M1-001。
- **范围**：`packages/core`。
- **交付**：
  - 系统约束、AgentDefinition、当前目标、历史、Tool 结果的请求构造。
  - Token 估算、模型窗口适配、摘要和大输出 Artifact 引用。
  - ToolCall/ToolResult 配对保护。
- **验收**：超长历史不会超出配置窗口；未解决 ToolCall 不丢失配对；摘要不会覆盖安全指令。
- **验证**：不同窗口、长工具输出、摘要触发、配对完整性和 Prompt Injection 内容隔离测试。

### JM-M1-005：实现 ToolRuntime、Policy 与 Approval

- **依赖**：JM-M0-004、JM-M0-005。
- **范围**：`packages/core`、`packages/tools`。
- **交付**：
  - ToolDescriptor/ToolDefinition、注册、schema 校验、统一 ToolResult。
  - allow/deny/require_approval 决策、作用域和有效期。
  - Tool 超时、取消、预算、审计和输出限制。
- **验收**：模型不能绕过 Policy；审批前工具不执行；重复 ToolCall 不重复产生已确认的副作用。
- **验证**：权限矩阵、审批等待/拒绝、超时、取消、输出截断和恶意参数测试。

### JM-M1-006：实现 Workspace 文件工具

- **依赖**：JM-M1-005。
- **范围**：`packages/tools/fs`。
- **交付**：`fs.read`、`fs.list`、`fs.search`、`fs.write`、`fs.delete`；路径规范化、符号链接检查、Diff 和 Artifact。
- **验收**：Workspace 外路径默认拒绝；写和删按策略审批；写入结果可追溯；不会因前缀路径判断产生逃逸。
- **验证**：`..`、绝对路径、符号链接、长文件、二进制、并发写和删除保护测试。

### JM-M1-007：实现 Shell 工具与进程控制

- **依赖**：JM-M1-005。
- **范围**：`packages/tools/shell`、OS Adapter。
- **交付**：`shell.exec`、审批展示、工作目录、最小环境、输出流、超时、取消和进程树终止。
- **验收**：每次默认审批；取消能停止子进程树；输出大小受限；密钥环境变量不默认注入。
- **验证**：成功/失败命令、长输出、超时、拒绝取消、Windows 与至少一个 POSIX 平台测试。

### JM-M1-008：集成完整 AgentRuntime 执行循环

- **依赖**：JM-M1-002、JM-M1-004、JM-M1-005、JM-M1-006、JM-M1-007。
- **范围**：`packages/core` 组合根。
- **交付**：模型→工具→观察→继续的闭环，重试、审批等待、取消、恢复和最终 Artifact。
- **验收**：可完成真实 Workspace 修改；暂停和拒绝行为正确；崩溃后副作用未知步骤标记 `unknown`，不静默重放。
- **验证**：Fake Provider 全流程、真实 Provider E2E、各阶段崩溃恢复和无进展终止测试。

### JM-M1-009：实现 CLI 与机器可读输出

- **依赖**：JM-M1-008。
- **范围**：`packages/cli`。
- **交付**：SPEC 第 19 节命令、TTY 审批、`--json`、退出码和非交互策略。
- **验收**：CLI 不复制 Agent 循环；非交互模式默认拒绝待审批操作；输出可被脚本解析。
- **验证**：CLI E2E、TTY/非 TTY、取消信号、退出码和 JSON schema 测试。

### JM-M1-010：建立版本化任务评测与故障注入

- **依赖**：JM-M1-008、JM-M1-009。
- **范围**：`evals`、测试工具、CI。
- **交付**：SPEC 第 22～23 节 P0 任务集、结果格式、配置清单和基线报告。
- **验收**：每次运行记录模型、Prompt、Agent、Tool 和评测集版本；能比较成功率、成本和耗时。
- **验证**：故障注入覆盖断流、限流、崩溃、超时、审批拒绝和大输出。

### M1 里程碑验收

- CLI 使用真实 Provider 完成至少一个真实文件修改任务。
- 默认策略下，未审批的写文件与 Shell 操作均不能执行。
- 取消、超时、拒绝、恢复和预算行为通过 E2E。
- 第二类 Provider 若仍未完成，M1 不得声明完整符合 SPEC，只能明确标记阶段受限。

## 6. M2：Electron 与 React 桌面闭环

### JM-M2-001：实现安全 Electron 壳与 IPC

- **依赖**：JM-M1-008。
- **范围**：`packages/desktop`。
- **交付**：Main/Preload/Renderer 分离、Context Isolation、禁用 Node Integration、强类型 IPC 和事件重连。
- **验收**：Renderer 无法直接访问 Node、数据库、密钥或任意进程；所有 IPC 输入经过校验。
- **验证**：非法 IPC 输入、刷新/重连、窗口关闭和 Main 异常测试。

### JM-M2-002：实现 React 应用状态与本地查询

- **依赖**：JM-M2-001、JM-M0-005。
- **范围**：`packages/app`。
- **交付**：Workspace/Session 列表、Run Snapshot、增量 Event reducer、分页和取消订阅。
- **验收**：UI 不成为权威 Run 状态；事件重放后视图一致；长列表不全量加载。
- **验证**：乱序/重复 Event、重连、分页和大量事件性能测试。

### JM-M2-003：实现对话与 Run 执行视图

- **依赖**：JM-M2-002。
- **范围**：`packages/app`。
- **交付**：用户输入、流式文本、ToolCall 时间线、错误、长输出折叠和 Run 控制。
- **验收**：暂停/恢复/取消反映真实状态；工具风险不被流式文本掩盖；关键操作支持键盘。
- **验证**：组件测试和 Playwright 对话→工具→完成/失败流程。

### JM-M2-004：实现审批、Diff 与终端输出 UI

- **依赖**：JM-M2-003。
- **范围**：`packages/app`、Preload IPC。
- **交付**：风险说明、参数摘要、Diff、允许/拒绝、同类授权作用域和终端视图。
- **验收**：高风险允许按钮不是默认焦点；拒绝原因进入 Run；审批过期和重复处理正确。
- **验证**：写文件、删除、Shell、并发审批和拒绝流程 E2E。

### JM-M2-005：实现 Provider 设置与 OS 密钥存储

- **依赖**：JM-M1-002、JM-M2-001。
- **范围**：`packages/app`、`packages/desktop`、OS Secret Adapter。
- **交付**：Provider/模型配置、密钥保存/删除、连接测试、掩码显示和无安全存储降级提示。
- **验收**：密钥不进入 SQLite、Renderer、日志和崩溃报告；配置错误可诊断。
- **验证**：密钥生命周期、日志扫描、Provider 切换和无效凭据测试。

### JM-M2-006：实现 Agent、预算和历史 Run 设置

- **依赖**：JM-M2-003。
- **范围**：`packages/app`。
- **交付**：AgentDefinition 选择/校验、Budget 设置、历史 Run、Event/Artifact 查看和 Session 删除。
- **验收**：非法配置不能启动；删除展示影响范围；历史记录可分页查询。
- **验证**：配置、预算边界、删除和大数据量 UI 测试。

### JM-M2-007：完成桌面打包、自动启动恢复与发布检查

- **依赖**：JM-M2-004、JM-M2-005、JM-M2-006。
- **范围**：桌面构建、CI、发布配置。
- **交付**：安装包、版本信息、迁移备份/恢复、启动时非终态 Run 扫描和发布说明。
- **验收**：Windows 安装包从干净环境完成完整场景；重启后 Run 可恢复或标记 interrupted；数据库升级保留历史。
- **验证**：干净机 E2E、升级/降级保护、崩溃恢复和安装包安全检查。

### JM-M2-008：执行 P0 发布验收与文档同步

- **依赖**：M2 其他全部任务、JM-M1-003、JM-M1-010。
- **范围**：全仓库。
- **交付**：SPEC 第 23.2 节逐项验收记录、平台支持矩阵、用户快速开始和已知限制。
- **验收**：两个 Provider、真实 Workspace 修改、审批、控制、恢复、迁移、桌面/CLI 数据兼容均有实际证据。
- **验证**：完整 `lint`、`typecheck`、`test`、`build`、`test:e2e`、`eval` 全绿。

### JM-M2-009：建立多 Provider 目录与连接设置

- **依赖**：JM-M1-001、JM-M1-002、JM-M1-003、JM-M2-005。
- **范围**：`packages/providers`、`packages/runtime`、`packages/cli`、`packages/desktop`。
- **交付**：统一 Provider 目录与工厂；DeepSeek/OpenAI/Anthropic/Gemini/Kimi/Qwen/GLM/自定义兼容端点；模型和 Base URL 偏好；环境变量状态；最小流式连接测试。
- **验收**：新增服务不修改 AgentRuntime 循环；DeepSeek 双预设与自定义模型可用；无 Base URL 的自定义端点不会注册；密钥与偏好分离；Windows 并发偏好写入无冲突。
- **验证**：目录/工厂 Contract、真实本地 HTTP/SSE、CLI 目录、桌面连接及重载 E2E；外部 API 单独验收。

### JM-M2-010：实现双语与首次使用体验

- **依赖**：JM-M2-003、JM-M2-005。
- **范围**：`packages/app`、`packages/cli`、`packages/e2e`。
- **交付**：类型一致的 `zh-CN`/`en-US` 字典、即时切换与持久化、CLI `--locale`、设置模态、原生目录选择、示例目标和离线入口。
- **验收**：界面无新增硬编码用户文案；系统语言回退和初始化竞态正确；模态焦点与 Escape 可用；JSON 输出不受语言影响；原审批闭环不回归。
- **验证**：字典与 CLI locale 单测、桌面双语/重载 E2E、全量 lint/typecheck/test/test:e2e/eval。

### JM-M2-011：实现在线模型发现与当前预设更新

- **依赖**：JM-M2-009、JM-M2-010。
- **范围**：`packages/providers`、`packages/desktop`、`packages/app`、`packages/e2e`、`docs/provider-model-catalog.md`。
- **交付**：官方模型/列表 API 调研、当前回退预设、`modelList` 策略、OpenAI/Anthropic/Gemini/Qwen 响应解析与分页、Qwen 独立列表端点、GLM 手动回退、双语获取反馈。
- **验收**：DeepSeek 不再推荐已停用 ID；点击获取后可选择并保存；失败/空列表不覆盖当前模型；列表最多 2000 项且有整体超时；列表不进入 Run/Event；GLM 不伪造在线接口。
- **验证**：各响应格式与 Qwen 分页 Contract、鉴权脱敏、桌面获取/选择/重载 E2E、全量测试和打包后 E2E；真实账号可见性另验。

### JM-M2-012：实现权限模式、通用偏好、Markdown 与系统菜单

- **依赖**：JM-M2-003、JM-M2-004、JM-M2-005、JM-M2-010。
- **范围**：`packages/core`、`packages/runtime`、`packages/storage`、`packages/app`、`packages/desktop`、`packages/cli`、`packages/e2e`。
- **交付**：
  - `ask`/`auto`/`autonomous` 三种权限模式；`auto` 的 `__joymind_permission` 保留字段 schema、剥离与失败关闭；RunSnapshot/事件持久化与 migration。
  - 通用偏好：默认权限模式、运行过程详略、工具时间线显隐；简略模式不隐藏审批内容。
  - Assistant Markdown 渲染、DOMPurify 白名单消毒、CSP 与受限外链 IPC。
  - 中英文 Electron 系统菜单、语言即时切换和菜单动作 IPC。
- **验收**：自动模式仅在合法 `execute` 时免审批，缺失/非法评估进入审批且不产生副作用；自主模式普通写入不逐次询问，删除和 Shell 强制确认，仍受 Workspace/预算/取消约束；旧 Run/偏好安全迁移；Markdown 不执行脚本/样式/表单/外部图片；系统菜单随语言切换；Run 快照记录实际权限模式。
- **验证**：Core/Runtime/Storage/Desktop 单测、App build、权限/Markdown/菜单 E2E、全量 lint/typecheck/test/test:e2e/eval 与打包后 E2E。

### M2 里程碑验收

- 只有 JM-M2-008（并包含 JM-M2-012 的权限、偏好、Markdown 与系统菜单验收）完成后才能发布“完整 P0”。
- README 中的功能、平台和使用说明必须与实际产物一致。
- 不得把开发模式运行成功等同于安装包验收。

## 7. M3：MCP 与 Extension 生态

### JM-M3-001：实现本地 MCP stdio Client

- **依赖**：JM-M2-008。
- **范围**：`packages/tools/mcp`。
- **交付**：Server 配置、进程生命周期、Tool 发现、命名空间映射、超时、取消和工具快照。
- **验收**：所有 MCP 调用经过 ToolRuntime；Server 故障不破坏 RunStore；工具变化不在单次请求中静默发生。
- **验证**：真实 MCP Server 集成、崩溃、无响应、恶意描述和输出限制测试。

### JM-M3-002：实现 MCP 设置与最小环境变量策略

- **依赖**：JM-M3-001、JM-M2-005。
- **范围**：`packages/app`、`packages/desktop`。
- **交付**：Server 启停、命令/目录/环境展示、日志和权限设置。
- **验收**：默认不继承全部宿主环境；启动配置对用户可见；敏感值脱敏。
- **验证**：环境隔离、Server 重启、配置错误和密钥泄漏测试。

### JM-M3-003：实现 Extension Manifest、发现与兼容检查

- **依赖**：JM-M2-008。
- **范围**：`packages/extensions`、Core 注册 Interface。
- **交付**：Manifest schema、版本/权限/贡献点、安装启用状态和故障隔离。
- **验收**：不兼容扩展被拒绝；故障扩展不阻止应用启动；升级增加权限需重新确认。
- **验证**：版本矩阵、未知字段、权限升级和损坏扩展测试。

### JM-M3-004：实现隔离 Extension Host

- **依赖**：JM-M3-003。
- **范围**：`packages/extensions`、进程/Worker Adapter。
- **交付**：版本化消息协议、Tool/Provider 注册、超时、取消、输出和资源限制。
- **验收**：扩展不在 Electron Main 直接执行；扩展崩溃不损坏主进程；无法任意访问密钥和其他扩展状态。
- **验证**：崩溃、死循环、大数据、非法消息和权限绕过测试。

### JM-M3-005：实现 AgentDefinition Pack 与 Workspace Memory

- **依赖**：JM-M3-003。
- **范围**：Agent 配置、Artifact/Storage、设置 UI。
- **交付**：可安装 Agent Pack、Workspace Memory 查看/编辑/删除/禁用和保留策略。
- **验收**：Agent 权限上限不被安装过程自动授予；记忆可完全删除；版本冲突有诊断。
- **验证**：Pack 导入、权限收窄、记忆生命周期和迁移测试。

### JM-M3-006：实现脱敏诊断导出与备份

- **依赖**：JM-M3-001。
- **范围**：Storage、CLI、桌面设置。
- **交付**：Run 诊断包、Artifact 选择、密钥/敏感字段脱敏、备份和恢复说明。
- **验收**：导出不含密钥与认证头；用户能选择导出范围；备份恢复保留 Event 顺序。
- **验证**：敏感信息扫描、导出/恢复 round-trip 和损坏备份测试。

### M3 里程碑验收

- 安装一个真实本地 MCP Server 和一个测试 Extension，均完成端到端调用。
- 扩展故障、升级和权限变化均通过安全测试。
- 所有第三方能力默认关闭或由用户明确启用。

## 8. M4：Super Agent

### JM-M4-001：扩展父子 Run、Root Budget 与查询模型

- **依赖**：JM-M3-004。
- **范围**：Core、Storage、Event。
- **交付**：父/根 Run 关联、子 Run 创建、层级用量汇总、权限交集和最大深度/数量约束。
- **验收**：子 Agent 不能扩大父权限；所有后代消耗计入 Root；达到限制后拒绝创建新 Run。
- **验证**：多层树、预算竞争、取消传播、权限交集和恢复测试。

### JM-M4-002：实现 TaskGraph 与 DAG Scheduler

- **依赖**：JM-M4-001。
- **范围**：Core Scheduler、Storage Task 表。
- **交付**：TaskSpec、依赖校验、ready/running/blocked 状态、并发限制和失败传播。
- **验收**：环依赖被拒绝；依赖失败默认阻塞后续 Task；并发不超配置和 Provider 限制。
- **验证**：复杂 DAG、重复调度、失败/取消、进程恢复和确定性调度测试。

### JM-M4-003：实现 Supervisor AgentDefinition 与规划协议

- **依赖**：JM-M4-002。
- **范围**：Core、内置 Agent Pack。
- **交付**：结构化 Plan、验收条件、Task 去重、重新规划和无进展检测。
- **验收**：新 Task 有目标、验收和预算；重复计划/无限委派会停止或请求用户介入。
- **验证**：无效 Plan、重复 Task、预算不足、验收持续失败和人工介入测试。

### JM-M4-004：实现子 Agent 上下文与 Artifact 交换

- **依赖**：JM-M4-001。
- **范围**：ContextManager、Artifact Store。
- **交付**：显式输入 Artifact、结构化子 Run 摘要、结果引用和审计链。
- **验收**：子 Agent 不默认继承父完整对话；无共享可任意写消息数组；结果可追溯到来源。
- **验证**：上下文最小化、大 Artifact、父子恢复和敏感信息传递测试。

### JM-M4-005：实现资源锁与写 Workspace 隔离

- **依赖**：JM-M4-002、JM-M1-006。
- **范围**：ToolRuntime、Scheduler、FS/SCM Adapter。
- **交付**：Workspace 写锁、并行只读、写任务默认串行，以及编程场景的 worktree/临时目录隔离原型。
- **验收**：写同一资源不会无保护并行；合并展示 Diff/冲突；锁在取消和崩溃后可恢复。
- **验证**：竞争写、锁超时、进程崩溃、合并冲突和清理测试。

### JM-M4-006：实现 Super Agent UI 与层级审批

- **依赖**：JM-M4-003、JM-M4-004、JM-M4-005。
- **范围**：React、CLI、IPC。
- **交付**：TaskGraph、子 Agent 树、并发/预算状态、Artifact 浏览和带来源的审批。
- **验收**：用户可从 Root 下钻子 Run；取消 Root 正确传播；审批显示根目标和来源 Agent。
- **验证**：并行执行、子任务失败、审批阻塞、Root 取消和重启恢复 E2E。

### JM-M4-007：建立 Super Agent 对照评测与性能治理

- **依赖**：JM-M4-006。
- **范围**：`evals`、指标、CI。
- **交付**：单 Agent/Super Agent 同任务对照，记录成功率、Token、费用、延迟、子任务数和冲突。
- **验收**：目标任务上有量化结果；无收益或成本不可接受的场景明确不推荐 Super Agent。
- **验证**：DAG、并行只读、写冲突、预算传播、无限规划和取消故障注入。

### JM-M4-008：执行 P2 发布验收

- **依赖**：M4 其他全部任务。
- **范围**：全仓库。
- **交付**：SPEC 第 23.3 节逐项证据、Super Agent 用户文档、默认限制和已知风险。
- **验收**：父子层级、权限/预算、冲突、审计、Root 取消和副作用恢复全部实际验证。
- **验证**：全量测试、安装包 E2E、真实 Provider 场景和对照 eval。

## 9. 横向任务与持续要求

以下要求不是独立阶段，也不能留到最后补做：

### JM-X-001：安全审查

- 每个里程碑检查路径逃逸、Prompt Injection、Shell 风险、IPC、密钥、MCP 和 Extension 权限。
- 发现高风险问题时，对应里程碑不得完成。

### JM-X-002：文档与 SPEC 同步

- 公共 Interface、配置、CLI、数据库 schema 或许可依赖发生变化时，同步 README、SPEC、TASKS 和迁移文档。
- 实际行为与 SPEC 不一致时，不得只修改测试来掩盖偏差。

### JM-X-003：依赖与许可证治理

- 新依赖记录用途、版本和许可证。
- 发布产物包含第三方许可清单。
- GPL/AGPL/SSPL/专有许可依赖必须单独评审。

### JM-X-004：性能和容量回归

- M1 起覆盖长输出和事件分页；M2 起覆盖大量历史；M4 起覆盖并发和层级预算。
- 达到 SPEC 指标后才可标记对应性能任务完成。

## 10. 建议开发顺序与领取批次

### 批次 1：建立核心

顺序领取：`JM-M0-001 → JM-M0-002 → JM-M0-003/JM-M0-004 → JM-M0-005 → JM-M0-006`。

### 批次 2：打通 CLI

`JM-M1-001` 后，可并行领取 Provider、Context 和 ToolRuntime 任务；`JM-M1-008` 由单独 Agent 集成，避免多方同时修改核心循环。

### 批次 3：桌面产品化

先完成安全 IPC，再并行 UI 视图；密钥、审批和打包不可省略。`JM-M2-008` 独立进行全量验收。

### 批次 4：扩展与 Super Agent

M3 完成前不进入 M4。Super Agent 调度、Supervisor 和 UI 应分开实现，最后通过真实场景集成，避免一次性重写核心。

## 11. 每个开发 Agent 的完成汇报格式

```markdown
### 任务
- ID：<TASK-ID>
- 状态：done / blocked
- 变更摘要：<实现内容>

### 验收证据
- <对应验收标准及实际结果>
- <真实端到端场景及结果>

### 验证
- <执行的命令>
- <测试数量、构建结果、平台>

### 偏差与后续
- <SPEC 偏差、已知限制、新增任务；无则写“无”>
```

如果测试失败、真实 Provider 未验证、平台未覆盖或依赖决策未确定，任务不得报告为完全完成。
