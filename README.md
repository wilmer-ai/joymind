# Joymind

Joymind 是一个本地优先、模型无关、工具可扩展的 Agent 工具软件。用户可以在明确的权限与预算约束下，通过自然语言完成文件、终端及其他工具支持的任务，并审查完整执行过程。

项目采用“**核心自控、外围复用**”的路线：自行实现 Agent 循环、任务状态、权限、上下文和恢复机制，复用成熟的模型协议、SQLite 与桌面生态，并在统一运行时内支持可选的 Super Agent 编排。

> **当前候选版 0.5.0-rc.1，完整 P0 尚未签收。** 已接入独立 CLI 分发、升级前自动备份和本地回归评测。Windows x64 CI 和 NSIS 安装、重启、升级与卸载已通过。macOS arm64 应用和 DMG 已分别签名及公证。全新 Mac 下载首装、Windows 正式签名与真实 API 验收待完成，详见[发布验收记录](./docs/release-0.5.0-rc.1.md)。现可试用本地 MCP、隔离扩展、Agent 包、工作区记忆、模板、网页验证与诊断导出。

## 文档入口

- [软件规格说明书（SPEC）](./SPEC.md)：产品需求、架构契约、安全、数据模型、Super Agent 和验收标准。
- [开发任务清单（TASKS）](./TASKS.md)：面向编码开发 Agent 的任务依赖、交付物、验收标准和执行批次。
- [MIT 许可证](./LICENSE)：第一方源码许可。

## 当前能力

### 多模型与双语体验

- 内置 OpenAI、DeepSeek、Anthropic、Google Gemini、Moonshot Kimi、阿里 Qwen、智谱 GLM、自定义 OpenAI 兼容端点和离线 Scripted Provider。
- 点击“获取模型列表”读取账户实际可用模型，支持 Anthropic/Gemini/Qwen 分页、自定义模型 ID、Base URL 覆盖、连接测试和最近选择持久化。
- 当前回退预设按 2026-11-11 官方资料更新；DeepSeek 使用 `deepseek-flash` / `deepseek-v4-pro`，不再推荐已停用的旧 ID。完整来源见 [Provider 模型目录调研](./docs/provider-model-catalog.md)。
- 桌面与 CLI 支持简体中文/English 切换；桌面默认跟随系统语言并记住选择。
- 原生文件夹选择、首次使用引导、示例目标和缺少配置时的操作提示。
- API 密钥使用 Electron 异步 safeStorage 加密保存，也可使用环境变量；密钥不进入偏好文件。
- 设置中的“获取模型列表”、连接测试和模型选择结果均按 Provider 协议处理，不伪造不支持的在线目录。

### 权限审批模式与通用偏好

- 支持三种权限模式：
  - **询问（Ask）**：默认逐次审批。可显式允许本任务在 5 分钟内写入同一文件，随时可撤销。
  - **自动（Auto）**：Agent 对每个非只读调用显式给出 `execute`/`ask` 评估及原因；普通写入可凭合法的 `execute` 免审批，删除和 Shell 仍逐次确认，缺失、非法或选择 `ask` 时失败关闭并进入审批。
  - **自主（Autonomous）**：用户启动前委托本次 Run，普通文件写入可直接执行，删除与 Shell 每次确认，仍受 Workspace、工具白名单、预算、取消和工具安全策略约束。
- Run 事件与快照记录本次实际权限模式；自动模式还记录评估原因，便于审计。
- 通用偏好支持默认权限模式、运行过程“详细/简略”显示，以及工具时间线显隐；简略模式只隐藏已完成工具的参数、Diff 和输出摘要，审批卡片始终完整显示。
- Assistant 回复以渲染后的 Markdown 呈现（GFM 标题、列表、代码块、表格、链接等），并经过 DOMPurify 消毒；脚本、样式注入和外部图片被禁止，链接仅允许 HTTP(S) 并通过系统浏览器打开。
- Electron 系统菜单提供中文/English 的文件、编辑、视图、语言、帮助菜单，语言切换即时生效并持久化。

### 单 Agent 与本地工具

- 流式响应、文件读取/搜索/写入、写前 Diff 和终端执行。
- 三种权限模式、高风险操作审批、暂停、恢复、取消、超时和预算控制。
- SQLite/Memory Store、Run Event、Artifact 元数据和中断恢复。
- 桌面端与 CLI 共用同一个 AgentRuntime。

### 计划与交付

1. 选择工作区，点击“只读计划”。如需附加资料，展开“引用项目文件”，选择文件或目录。项目指令 `AGENTS.md` 需要主动勾选。预览实际附件后再发起任务。
2. 回答澄清问题，编辑执行步骤，填写工作范围与验收条件。确认后创建新的询问模式任务，原计划不会获得写入权限。
3. 任务结束后点击“审阅改动与交付”，或使用 `joymind --json runs review <run-id>`。核对文件、命令和未完成项，再选择复制变更摘要或 PR 草稿。复制不会提交或推送。
4. 展开某个文件的 Diff 可选择撤回。原有修改会恢复到本轮首次写入前，撤回新建文件会删除该文件。文件内容已变化时停止。Shell、目录递归删除、二进制和缺失检查点的操作需手动核对。

附件限制为 32 个文件、32 KiB。检查点覆盖最多 1 MiB 的 UTF-8 文本。检查点和附件属于本地历史，备份可能包含原文。已知密钥按规则过滤，发送给模型前请检查预览。

### 本地工具、模型与后台任务

- 在设置的 **MCP · stdio** 面板填入可信程序和工作目录的绝对路径，参数每行一个。核对系统弹窗后启动，再逐个勾选工具。新建编程任务后，每次调用都要审批。停止服务后，已有任务无法使用替换后的服务。不要在参数里填写密钥。子进程以本机账号运行，有访问文件和网络的能力。
- 在设置的 **本地模型 · Ollama** 面板选择端口，默认 11434。主动检测后选择声明支持工具的已安装模型。桌面会切换到只读审查员。应用重启后需重新检测。只连接本机回环地址，建议同时关闭 Ollama 的云功能。`Scripted (offline)` 仍是演示入口。
- 打开 **后台任务** 查看待审批、待输入、运行中、暂停、中断及最近结束的任务。点击任务或通知可返回详情。系统通知按应用会话开启，投递取决于系统授权。桌面仍有任务时关闭窗口会最小化，选择“文件 → 退出”会停止执行。重启后请检查未完成的操作并手动恢复。

执行 `pnpm build` 后可用 `pnpm acceptance:ollama --model qwen2.5:0.5b --port 11434` 验收已有本机模型。该命令在临时工作区检查真实的文件读取、随机编号回传和原文保留。不会安装模型。详见 [MCP 边界](./SPEC.md#15-mcp-支持) 和 [第六批任务](./TASKS.md#当前实施状态)。

### 扩展、记忆和任务模板

1. 选择工作区，在「设置 → 工作区与扩展」安装 [uppercase.json](./examples/extensions/uppercase.json) 或 [reviewer.json](./examples/extensions/reviewer.json)，检查权限并点击启用。升级、重启后需重新启用。前者提供一个逐次审批的文本工具和一个用于演示的本地大写转换 Provider。后者提供只读文档审阅 Agent。
2. 在同一页面手动保存项目笔记并设置有效期。展开「模板、记忆与网页验证」，可为本次任务附加记忆或选用只读 Agent 包。已有回复、历史与备份中可能保留被模型引用过的内容。
3. 选择「仓库审查」或「资料整理」，先看所需工具。也可选中同一工作区的成功单任务，点「从成功任务提取」。在目标和验收说明里用 {{file}} 标注参数，按需缩小工具范围，命名并保存。填写参数后应用到新会话草稿，确认预算、验收说明与工具上限再启动。默认回到询问模式，不继承自主委托。
4. 输入不含查询参数的公开 HTTPS 网址，或留空并选择本地 HTML。可勾选展开折叠内容，通过标签、`#id` 或 `.class` 选择正文，输入预期文本。仅在验证通过且手动勾选后把预览发给模型。页面脚本和外部资源不加载。

### Super Agent 任务图

在仓库根目录执行 `pnpm build` 后，可用以下命令离线核对两个包的依赖。示例读取真实文件，模型回复来自[固定脚本](./examples/supervisor/script.json)。在 PowerShell 中先用 `$env:JOYMIND_SCRIPT = "examples/supervisor/script.json"` 设置变量，再执行 `node` 命令。

```bash
JOYMIND_SCRIPT=examples/supervisor/script.json node packages/cli/dist/index.js supervise "核对工具包依赖" --plan examples/supervisor/plan.json --workspace . --json
node packages/cli/dist/index.js runs graph "<根或子 Run ID>" --json
node packages/cli/dist/index.js runs resume-graph "<中断的根 Run ID>"
pnpm eval:readonly
```

`--plan` 和 `--generate` 二选一。使用真实模型时通过 `--provider` 和 `--model` 明确选择，规划及子请求均可能产生费用。`--config` 可单独限制预算、并发、可读工具和产物。重启后需提供同一模型配置，结果未知的请求不会自动重发。参见[任务协议与验收](./SPEC.md#164-taskgraph)。桌面端可从新任务启用 Super Agent，查看子任务、用量和产物。默认只读，写任务须单独授权路径、审阅差异并逐次批准。参见[操作指南与离线合并示例](./docs/super-agent.md)。

### 诊断与恢复

选中任务后在「设置 → 工作区与扩展」导出统计、事件时间线和选定产物的统计信息。也可使用 `joymind diagnose <run-id> <new-file> --events --artifacts <id>`。完整快照含私有内容，请勿作为诊断包分享。使用 `joymind backup <db>` 与 `joymind restore <folder> <new-db>`，或在同一设置页恢复至新路径。核对恢复结果后再通过 `JOYMIND_DB` 指向新库并重启。

下一阶段计划包括 Supervisor、TaskGraph、并行子 Agent 和写隔离。

Super Agent 的既定设计包括：

- Supervisor 分解目标并维护 TaskGraph。
- 专家子 Agent 使用独立上下文和层级预算。
- DAG 调度、受控并行、Artifact 交换和结果汇总。
- 子 Agent 只能收窄权限，不能突破根 Run 的预算与授权。
- 写冲突通过资源锁、worktree 或临时目录隔离。

Super Agent 将复用单 Agent 的 Run、Tool、Policy、Event 和 Artifact，而不是另建一套运行时。

## 技术架构

| 层次 | 规划选型 |
| --- | --- |
| 语言与运行时 | TypeScript 严格模式、Node.js LTS |
| 工程组织 | pnpm workspace/monorepo |
| 桌面端 | Electron |
| UI | React |
| 本地存储 | SQLite |
| 数据校验 | Zod |
| 工具协议 | MCP stdio 子集，使用 MCP SDK 服务进行互操作验证 |
| 测试 | Vitest、Playwright |
| 可观察性 | 结构化日志，后续接入 OpenTelemetry |

桌面端选择 Electron，是为了让 Node.js AgentRuntime、MCP 和本地进程工具在首版保持简单。React Renderer 不直接访问模型、数据库、密钥、文件系统或终端。

```text
React UI / CLI
      │
      ▼
AgentRuntime ───── RunStore / SQLite
      │
      ├── ContextManager
      ├── ModelProvider Adapters
      └── ToolRuntime
             ├── Built-in Tools
             ├── MCP
             └── Extension Host

未来：AgentRuntime 创建父子 Run，
      Supervisor + DAG Scheduler 提供 Super Agent 编排。
```

更详细的 Module Interface、依赖方向和进程约束见 [SPEC 第 6～8 节](./SPEC.md#6-技术选型)。

## 实施路线

| 里程碑 | 目标 | 主要结果 |
| --- | --- | --- |
| M0 | 工程与领域基础 | monorepo、Run/Event、SQLite、状态机、模拟 Run |
| M1 | 单 Agent 与 CLI | Provider、工具、审批、预算、恢复、真实任务闭环 |
| M2 | 桌面可用版本 | Electron、React、Diff、密钥存储、打包与 P0 验收 |
| M3 | 扩展生态 | MCP、Extension Host、Agent Pack、诊断导出 |
| M4 | Super Agent | Supervisor、DAG、父子 Run、并行隔离和对照评测 |

任务 ID、依赖关系和建议并行方式见 [TASKS.md](./TASKS.md)。在 M2 完整验收前，不应将任何构建称为完整 P0 发布。

## 参与开发

1. 阅读 [SPEC.md](./SPEC.md)，确认任务对应的需求和架构约束。
2. 在 [TASKS.md](./TASKS.md) 中选择依赖已完成的任务，从 M0 开始。
3. 使用独立分支或 worktree，避免多个 Agent 同时修改核心循环、公共 schema 或 migration。
4. 实现功能及相应测试，不省略审批、取消、恢复和迁移要求。
5. 运行相关 lint、类型检查、测试和构建；里程碑还需运行 E2E 与评测。
6. 按 TASKS 中的格式报告验收证据、实际验证命令、平台和已知限制。
7. 如果实际行为需要偏离 SPEC，先提出并记录规格变更，不要静默改变行为。

## 快速开始

要求 Node.js 22.12+ 和 pnpm 11。首次 Electron E2E 会下载 Electron 二进制。

```bash
pnpm install
pnpm build
pnpm dev
```

[版本收尾操作单](./docs/release-checklist.md)列出真实模型、原生桌面、Windows 签名和 macOS 公证步骤。`pnpm dist:mac:verify` 可在 Mac 上独立验证未签名 DMG。`pnpm dist:mac:signed` 仅供获授权的发布者使用，分别向 Apple 提交应用和 DMG 公证。已安装的用户可以按操作单核验镜像与应用。

在目标系统构建。产物在 `packages/desktop/release/`，命令均不发布到外部。

```bash
pnpm dist:dir          # 当前平台解包应用，旧命令 pnpm dist 保留
pnpm dist:installer    # Windows NSIS、macOS DMG 或 Linux AppImage
pnpm dist:cli          # npm 包，包含原生预构建文件
pnpm release:check     # 比对 schema 和第三方许可清单
```

在独立目录用 `npm install --offline --ignore-scripts /绝对路径/joymind-cli-0.5.0-rc.1.tgz` 安装，再执行 `npx --offline joymind --version`。桌面端和 CLI 默认共用 `~/.joymind/joymind.db`。升级前先退出旧进程。第一次打开旧库会在同级 `joymind.db.backups/` 保存快照。快照含项目历史与受管输出，须按敏感数据保管。

```bash
node packages/cli/dist/index.js --json backup ~/.joymind/joymind.db
node packages/cli/dist/index.js restore "<返回的备份目录>" ./restored.db
node packages/cli/dist/index.js --db ./restored.db runs list
```

恢复只写新路径。详见[升级、恢复与平台范围](./docs/release-0.5.0-rc.1.md)、[Agent 配置 schema](./schemas/agent-definition.v1alpha1.json)和[第三方依赖](./docs/third-party.md)。

桌面端打开后，可在右上角切换中文/English，也可使用顶部“语言”菜单切换；系统菜单会随当前语言即时更新。通过“设置”选择 Provider，输入或选择模型（可点击“获取模型列表”读取账户实际可用模型），保存密钥并测试连接。在“通用”偏好中设置默认权限模式、运行过程详略和工具时间线显隐。回到主界面选择项目文件夹、描述目标并启动；本次权限模式会显示在输入框附近，历史 Run 标题也会显示快照中的实际模式。删除和 Shell 命令每次确认。普通文件写入按模式执行，`ask` 逐次审批，`auto` 仅在 Agent 给出合法 `execute` 评估时免审批，`autonomous` 在启动前一次性委托后不再逐次询问。Assistant 的最终回复会按 Markdown 渲染，点击其中链接会交给系统浏览器打开。Scripted 离线演示无需密钥，但只用于熟悉运行流程，不会替代真实模型完成任务。

CLI 离线冒烟与 Provider 目录：

```bash
node packages/cli/dist/index.js run "检查当前项目" --workspace . --locale zh-CN
node packages/cli/dist/index.js providers list
```

DeepSeek 示例：

```bash
DEEPSEEK_API_KEY=<你的密钥> node packages/cli/dist/index.js run "检查当前项目" --workspace . --provider deepseek --model deepseek-flash --locale zh-CN
```

桌面端使用下列快捷键，macOS 上将 Ctrl 换成 ⌘。

| 操作 | 入口 |
| --- | --- |
| 新会话 | 点击侧栏“新会话”或按 `Ctrl+N`，清空当前草稿、引用和本次写入授权，保留工作区与模型选择 |
| 查找历史任务 | 按 `Ctrl+K` 展开侧栏并搜索目标或任务 ID。可按工作区、会话和状态组合筛选，悬停查看完整目标 |
| 准备任务 | 在顶部选择编程助手、只读审查、只读计划或 Super Agent。“快速开始”会把示例追加到目标里，方便修改 |
| 配置和启动 | 在目标下方引用项目文件、套用模板或展开“运行参数”调整预算。确认权限后，在目标框中按 `Ctrl+Enter` 启动 |
| 续问和统计 | 打开历史任务后点击“继续此会话”追问。点击“运行统计”查看本次用量，侧栏“本地统计”汇总所有任务 |

默认情况下新任务独立建会话。删除前可预览受影响的任务与产物，工作文件保持不变。CLI 也可预览配置、查看会话、读取大输出和导出本地统计。

```bash
node packages/cli/dist/index.js run "检查依赖" --agent reviewer --max-steps 8 --max-wall-time-seconds 120 --preview
node packages/cli/dist/index.js sessions --json
node packages/cli/dist/index.js report --json
```

续问时在原工作区执行 `run "继续" --session <session-id>`，读取产物用 `artifact <artifact-id>`。用 `history session <session-id>` 或 `history run <run-id>` 预览清理范围，确认时在原命令后追加 `--confirm <revision>`。

CLI 的 `run` 子命令同样支持 `--permission ask|auto|autonomous`（默认 `ask`）；权限模式会写入 AgentDefinition 与 Run 快照。全局批准参数已停用，单次创建指定新文件可使用 `--allow-write result.txt`。双轮工具能力探测用 `providers probe deepseek`，该命令会调用配置的远程服务。

| Provider | 密钥环境变量 | Base URL 环境变量 |
| --- | --- | --- |
| OpenAI | `OPENAI_API_KEY` | `OPENAI_BASE_URL` |
| DeepSeek | `DEEPSEEK_API_KEY` | `DEEPSEEK_BASE_URL` |
| Anthropic | `ANTHROPIC_API_KEY` | `ANTHROPIC_BASE_URL` |
| Google Gemini | `GEMINI_API_KEY` | `GEMINI_BASE_URL` |
| Moonshot Kimi | `MOONSHOT_API_KEY` | `MOONSHOT_BASE_URL` |
| Qwen / DashScope | `DASHSCOPE_API_KEY` | `DASHSCOPE_BASE_URL` |
| Zhipu GLM | `ZHIPUAI_API_KEY` | `ZHIPUAI_BASE_URL` |
| 自定义 OpenAI 兼容 | `OPENAI_COMPATIBLE_API_KEY`（可选） | `OPENAI_COMPATIBLE_BASE_URL`（必需） |

所有 Provider 均可用 `--model <模型ID>` 覆盖预设。桌面设置中的 Base URL 留空时使用官方端点；自定义兼容端点必须填写 URL。点击“获取模型列表”可读取当前账户实际可用模型，再选择和保存；静态预设仅用于回退。

Qwen 的在线获取还需要单独填写“模型列表 Base URL”，例如 `https://<workspace>.cn-beijing.maas.aliyuncs.com`，用于 `/api/v1/models` 管理接口；聊天仍使用兼容端点。智谱 GLM 暂无已文档化的模型列表 API，因此保留最新静态预设与手工输入。

偏好保存于桌面用户数据目录的 `preferences.json`，加密密钥单独保存于 `private/provider-secrets.json`。在线模型列表仅在当前设置会话中缓存，不写入 Run/Event。

## 验证命令

```bash
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm release:check
pnpm eval
```

`pnpm eval` 在本地运行 26 项用例。`pnpm eval:live` 单独计费验收，需显式指定模型和测试凭据，见[分组、参数与证据要求](./evals/README.md)。构建 CLI 和桌面包后，设置 `JOYMIND_EXECUTABLE` 为实际安装的可执行文件绝对路径，运行 `pnpm test:packaged`。

E2E 使用独立临时 Workspace、数据库、桌面用户数据目录和本地 HTTP/SSE 服务，覆盖未审批零副作用、审批后真实文件修改、历史持久化、Electron IPC 与 Renderer 隔离、DeepSeek 模型连接、双语切换、偏好重载、三种权限模式、Markdown/XSS 防护和中英文系统菜单。

## 安全与隐私原则

- 模型只能提出工具调用意图，不能自行授权。
- 写文件、删除、Shell 和网络操作由宿主 Policy 强制执行约束。
- 默认使用 Workspace 作用域、最小环境变量和高风险操作审批。
- 密钥不写入 SQLite、Run Event 或普通日志；已保存密钥不回传 Renderer，新密钥仅通过专用 IPC 临时提交给 Electron Main。
- 工具输出属于不可信数据，不能通过 Prompt Injection 扩大权限。
- 默认不发送遥测；长期记忆和外部工具需要用户明确控制。
- Provider 默认拒绝 HTTP 重定向，避免自定义认证头被转发到其他源。

已知边界：当前路径校验不能抵御本地攻击者在校验和使用之间切换符号链接/junction 的竞态；不要把可被不可信进程并发修改的目录作为 Workspace，后续需要原生目录句柄或 OS Sandbox。CLI 与桌面通过共享 SQLite 轮询活动任务和命令。工具输出可能包含项目数据，分享前检查内容。`backup` 会一并保存数据库旁 `<数据库名>.artifacts` 中的受管输出。清理历史不会同步清理历史快照。

外部厂商 API（包括 DeepSeek）需要持有效密钥单独验收；自动化中的协议服务是本地 HTTP/SSE 测试服务器，不代表外部厂商已验证。模型预设不是实时模型目录，若厂商调整模型，可直接输入新的模型 ID。

安全模型和威胁缓解详见 [SPEC 第 12、14、15、21、27 节](./SPEC.md)。

## 许可证

Joymind 第一方源码采用 [MIT License](./LICENSE)。分发时仍需遵守第三方依赖各自的许可义务；MIT 许可证不授予 Joymind 商标权。
