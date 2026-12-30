# Joymind 软件规格说明书（SPEC）

| 项目 | 内容 |
| --- | --- |
| 文档编号 | JM-SPEC-001 |
| 文档版本 | 0.5.0-rc.1 |
| 状态 | 候选版收尾。macOS arm64 已签名及公证，待全新 Mac 首装、Windows 签名及完整 P0、P2 验收 |
| 产品名称 | Joymind |
| 技术路线 | TypeScript 全栈、React、Electron、SQLite、MCP |
| 目标形态 | 本地优先的桌面 Agent 工具，同时提供 CLI |
| 许可证 | MIT |
| 演进方向 | 单 Agent → 可扩展 Agent → Super Agent |

本文中的“必须（MUST）”“禁止（MUST NOT）”“应该（SHOULD）”“可以（MAY）”具有需求约束含义。`P0` 表示首个可用版本必须完成，`P1` 表示后续增强，`P2` 表示 Super Agent 阶段能力。

### 候选版收尾边界

- **已完成**　N05 覆盖成功任务提取、内置模板和运行时工具上限。Windows 未签名安装生命周期和离线 CLI 已验收。macOS arm64 应用和 DMG 均已用 Developer ID 签名，通过 Apple 公证、票据装订和 Gatekeeper 评估。[Linux x64 AppImage 解包验收](https://github.com/wilmer-ai/joymind/actions/runs/52669617416)通过，详见第 24.2 节。
- **待验收**　真实 Provider 的 P0 第 2～4 项与 P2 对照及人工合并、Actions 手动派发、Windows 签名、同一份签名 DMG 在全新 Apple Silicon Mac 上的下载与首次安装、系统通知和原生窗口交互。缺少凭据时保留未签收状态。
- **暂缓**　正式版号和公开发布、跨平台系统级进程沙箱、厂商账单自动同步。保留现有工具权限、Renderer 隔离及用量和估价边界。

见[当前任务状态](./TASKS.md#release-close)和[逐项操作单](./docs/release-checklist.md)。历史批次仅用于追溯。本次不新增开发批次。

## 1. 产品概述

### 1.1 产品定位

Joymind 是一个本地优先、模型无关、工具可扩展的 Agent 工具软件。用户通过自然语言提交目标，Joymind 在明确的权限策略下调用模型和工具，展示完整执行过程，并支持暂停、取消、审批、失败恢复和结果追踪。

Joymind 的核心价值不是某一种模型或提示词，而是：

1. 可靠的任务执行闭环。
2. 可观察、可介入、可审计的执行过程。
3. 可替换的模型、工具和 Agent 配置。
4. 从单 Agent 平滑演进到 Super Agent 的运行时。
5. 本地数据控制和清晰的许可证边界。

### 1.2 产品目标

- 用户可以用自然语言完成文件、终端、搜索及其他扩展工具支持的任务。
- 用户可以在高风险操作发生前审批，并在执行中随时取消。
- 同一种 Agent 能力可以运行在桌面端和 CLI 中。
- 模型 Provider、工具、Agent 定义可以独立扩展。
- 应用崩溃或重启后，可以恢复任务记录，并安全地继续或明确标记无法恢复的步骤。
- 未来可以加入监督者 Agent、专家子 Agent、并行任务和跨 Agent Artifact，而不重写核心运行时。

### 1.3 非目标

P0 明确不追求：

- 多智能体数量上的堆叠或无监督的全自动协作。
- 可视化拖拽工作流编辑器。
- 插件市场、账号体系、支付和团队协作后端。
- 自研模型、向量数据库或通用分布式任务平台。
- 对所有工具副作用提供“恰好一次”执行保证。
- 通过 Prompt 替代操作系统级安全隔离。
- 同时支持 Electron 和 Tauri 两套桌面实现。

### 1.4 成功指标

首个公开测试版至少达到：

- P0 回归评测集任务成功率不低于 80%，且每次发布不得显著倒退。
- 所有写文件、终端执行、外部网络等风险操作均经过策略判定；默认策略下必须审批的操作不得绕过。
- 运行记录完整覆盖模型请求、模型响应摘要、工具调用、审批、错误和最终状态。
- 应用重启后，历史任务可查询；正在执行的任务可恢复或进入明确的 `interrupted` 状态。
- 新增一个 OpenAI 兼容 Provider 不需要修改 Agent 核心逻辑。
- 新增一个内置工具不需要修改 UI 和 Agent 核心状态机。

## 2. 领域术语

| 术语 | 定义 |
| --- | --- |
| Workspace | 用户授权访问的项目或目录，是文件与工具权限的默认作用域。 |
| Session | 用户围绕一个工作上下文进行的一组交互，包含消息和 Run 引用。 |
| Run | 一次有明确目标、状态、预算和终态的 Agent 执行。 |
| Task | Super Agent 中可调度的工作项；一个 Task 通常对应一个子 Run。 |
| AgentDefinition | Agent 的版本化声明，包括模型、Prompt、工具、预算和权限要求。 |
| AgentRuntime | 执行 AgentDefinition 并管理 Run 生命周期的核心 Module。 |
| Supervisor | Super Agent 模式下负责分解目标、调度子 Run、汇总结果的 Agent。 |
| Sub-agent | 由父 Run 创建、拥有独立上下文和预算的专家 Agent。 |
| Provider | 模型服务提供方或其适配器。 |
| Tool | 可被 Agent 调用的强类型能力，如文件读取、写入或终端执行。 |
| ToolCall | 一次具体工具调用，包含参数、权限、审批、执行状态和结果。 |
| Policy | 判断某个操作是否允许、拒绝或需要审批的规则集合。 |
| Approval | 用户对一次或一类操作的明确授权记录。 |
| Artifact | Run 或 Task 产生的可寻址结果，如文件、报告、补丁或结构化数据。 |
| Event | 描述 Run 变化的不可变记录，具有单调递增的序号。 |
| Extension | 通过受控 Interface 增加 Tool、Provider 或 AgentDefinition 的扩展包。 |
| MCP | Model Context Protocol，用于连接外部工具和资源。 |
| Budget | 对 Token、费用、工具次数、并发、深度和墙钟时间的限制。 |

本文中的 Module、Interface、Implementation、Adapter 和 Seam 用于描述架构：Module 对外只暴露小而稳定的 Interface，复杂性封装在 Implementation 内；Adapter 在明确的 Seam 上满足对应 Interface。

## 3. 总体设计原则

### 3.1 核心自控，外围复用

必须自行掌握 Agent 循环、Run 状态机、工具权限、上下文、持久化和评测。模型 SDK、MCP SDK、UI 组件、SQLite 和日志设施优先复用成熟实现。

### 3.2 稳定核心，显式扩展点

- 不允许扩展直接修改核心内部状态。
- 扩展只能通过版本化 Interface 交互。
- 只有存在两个以上真实 Implementation 或明确跨进程需求时才建立通用 Seam。
- 不预先设计无实际使用者的通用 Hook 系统。
- 新能力优先放入现有深 Module 的 Implementation，而不是增加一层透传 Module。

### 3.3 本地优先，UI 与执行解耦

- P0 的权威执行状态保存在本地。
- React UI 不直接访问模型、文件系统、终端或数据库。
- CLI 和桌面 UI 使用同一个 AgentRuntime。
- 远程 Runtime 是后续 Adapter，不改变核心领域模型。

### 3.4 默认安全，权限在模型之外执行

模型只能提出工具调用意图，不能自行授予权限。路径约束、审批、网络策略、进程终止和预算必须由宿主强制执行。

### 3.5 可恢复但不隐瞒不确定性

对于已经产生外部副作用的工具，崩溃后不能盲目重放。无法确认结果时必须标记为 `unknown`，要求核对或人工处理。

### 3.6 Super Agent 是编排模式，不是另一个产品内核

Super Agent 必须复用 Run、Tool、Policy、Event、Budget 和 Artifact。父子 Run、独立上下文和任务依赖是 P0 数据模型需要预留的能力，但 P0 不实现复杂调度器。

## 4. 目标用户与核心场景

### 4.1 目标用户

- 需要本地文件和终端自动化的高级个人用户。
- 需要可审计编程助手的开发者。
- 需要接入内部模型和 MCP 工具的技术团队。
- 希望基于 MIT 项目进行二次开发的个人或组织。

### 4.2 P0 核心场景

1. 用户选择 Workspace，创建会话并输入目标。
2. Agent 读取项目文件，解释下一步并请求写入审批。
3. 用户查看 Diff，批准或拒绝修改。
4. Agent 执行终端命令，实时展示退出码和脱敏输出。
5. 用户取消长时间运行的任务，已执行步骤保持可追溯。
6. 应用重启后恢复会话，并提示中断步骤的处理方式。
7. 用户在设置中切换 Provider 和模型，而不改变现有工具配置。

### 4.2.1 单 Agent 的计划、引用、撤回与交付

- **只读计划与澄清（N01）**　桌面选择 `planner` 后，宿主只开放 `fs.list`、`fs.read` 和 `fs.search`。模型单独返回 `ASK:` 开头的问题时，记录 `input.requested` 并进入 `waiting_for_input`。回答必须匹配当前问题，暂停后仍需回答，重启恢复重新分配请求 ID。用户可调整步骤、工作范围和验收条件。确认后在同一工作区和会话中新建任务，携带原目标与澄清记录，强制使用 Ask 模式，不继承写入授权。工作范围是任务说明，文件与命令仍受宿主权限和逐次审批约束。
- **显式上下文（N03）**　允许选择工作区内的相对文件或目录，按需加入根目录和所选路径沿途的 `AGENTS.md`。文件搜索和引用尊重嵌套 `.gitignore`。附件跳过敏感路径、符号链接、二进制与过大文件，单次最多 32 个文本文件且总计不超过 32 KiB。显示预览、跳过数和估算 Token，启动时按工作区、选择和实际发送内容重验摘要。文件内容作为不可信输入，不能更改权限或授权执行。
- **文件检查点（N02）**　内置工具新建、替换、删除不超过 1 MiB 的普通 UTF-8 文件时，在受管存储保留原文和校验信息。可能含已知凭据的原文跳过保存。仅把执行成功的变更关联到可撤回记录。连续修改合并为首份原文到最后一次写入的差异，链条断开或当前内容、路径、权限、备份校验发生冲突时停止。仅允许终态逐文件确认，成功记录 `workspace.restored`。删除任务历史时一并清理检查点。备份中可能包含项目原文。
- **交付审阅（N07）**　桌面审阅和 CLI `runs review` 读取任务记录，显示文件差异、实际命令及退出码、产物、失败与未核对项。以当前 Git HEAD 与首次改动前的内容对照，缺少依据时标明来源待核对。支持复制摘要与 PR 草稿。Shell、目录递归删除、网络和其他外部副作用不支持统一撤回。审阅不自动提交、推送或创建 PR。

### 4.3 P1 扩展场景

- 明确确认本机程序后启用一个 MCP stdio Server，设置可用工具，并逐次审批调用。
- 导入自定义 AgentDefinition，例如“代码审查员”或“文档整理员”。
- 将常用 Run 导出为脱敏诊断包。
- **本地模型（N04）**　桌面主动检测 Ollama。只允许指定端口的 `127.0.0.1`，通过 `/api/tags` 与 `/api/show` 查验本地模型，显示服务报告的上下文上限和工具能力。排除已标记的远程模型。每轮发送前复核摘要与工具能力，通过独立的 OpenAI 兼容适配器访问 `/v1/chat/completions`，不继承云端凭据，不跟随重定向，不切换至其他服务。只允许只读审查员和 Ask 模式。重启后重新检测。服务本身的网络活动仍由用户控制。`Scripted` 仅供演示与确定性测试。
- **任务模板（N05）**　每工作区最多保存 32 项。内置“仓库审查”（`{{path}}`、`{{focus}}`）和“资料整理”（`{{folder}}`、`{{topic}}`）均为询问模式的只读模板。
  - 从同工作区已完成的单任务提取目标、可复用参数、内置 Agent、冻结的工具上限、五项预算与验收说明。排除子任务、外部 Agent 和扩展模型，拒绝含已识别凭据或已脱敏内容的提取。不带入原始对话、附件、会话、审批或扩展授权。
  - 目标和验收说明合计最多 12 个不同的 `{{name}}` 参数。仅替换一次，拒绝空参数及超长结果。普通任务由用户标注参数。模板任务保留未展开的参数形式，改写目标后以实际目标为准。验收说明最多 2000 字符，随上下文供模型参考，不改变权限或自动判定通过。
  - 先预览目标、所需工具、预算和验收说明，可缩小工具范围。应用仅填充新会话草稿，默认 Ask，沿用权限偏好需明确选择，自主委托须另行确认。运行时取模板与实际 Agent 的工具交集，空集拒绝执行，不自动加入 MCP 或扩展工具。旧模板缺少工具列表时按内置 Agent 的范围处理。

- **后台任务（N06）**　应用运行期间，任务中心列出共享数据库的活动、中断任务与最近八条结束记录。桌面执行器在持久化状态变化后通知待审批、待输入、完成、失败和取消。应用内提示可直接跳转。选择任务后关闭列表弹窗，通知或列表刷新不得重新打开弹窗或遮挡审批。原生通知按会话主动开启，仅包含状态与短任务 ID，点击恢复窗口并打开对应任务。系统投递失败不影响执行和历史。
- **网页读取与验证（N08）**　由用户在桌面发起，不开放模型任意联网。仅在原生确认后发起一次公开 HTTPS GET，限 443、无认证及查询参数的域名。解析 IPv4 后过滤非公网地址并固定连接 IP，以原域名验证 TLS。拒绝跳转、非 200、非 HTML/纯文本、压缩及超出 512 KiB 的响应，超时 10 秒。可用原生文件选择器读取同大小限制的本地 HTML。
- 隔离 Chromium 只加载空壳，禁止网络、窗口跳转、权限和网页脚本。将静态内容重建为允许的文本节点和标签，支持点击展开最多 24 个 details、按单个标签、ID 或类定位及验证期望文本。预览上限 12,000 字符，验证只针对预览。用户勾选后把已通过的快照作为不受信任的引用送给模型并写入历史。快照绑定窗口和工作区，仅最近一份有效，限用一次，10 分钟失效。不提供登录、表单提交、站点脚本或动态浏览自动化。
- 有活动桌面任务时关闭窗口最小化。退出会停止模型和工具，停止 MCP 服务。再次启动时仅接管无活跃归属的中断任务，丢弃自主委托和 MCP 权限。用户手动恢复，存在未确认副作用的任务需核对后另起任务。关闭应用后的定时调度不在本批范围内。

### 4.4 P2 Super Agent 场景

用户提出“分析这个项目并完成指定改造”。Supervisor 将目标拆成代码分析、实现、验证等 Task，分别交给专家 Sub-agent；部分 Task 并行执行，共享显式 Artifact，最终由 Supervisor 汇总结果。任何子 Agent 都不能突破父 Run 的权限和总预算。

## 5. 需求优先级总览

| 能力 | P0 | P1 | P2 |
| --- | --- | --- | --- |
| 单 Agent Run 生命周期 | 必须 | 增强 | 复用 |
| React 桌面 UI、Electron、CLI | 必须 | 增强 | 增强 |
| OpenAI 兼容与第二类 Provider Adapter | 必须 | 增加 | 复用 |
| 文件、终端、搜索工具 | 必须 | 增加 | 复用 |
| 审批、取消、预算、审计 | 必须 | 增强 | 层级继承 |
| 权限模式（询问/自动/自主） | 必须 | 层级继承 | 复用 |
| 通用偏好与运行详略 | 必须 | 增强 | 复用 |
| 安全 Markdown 渲染 | 必须 | 增强 | 复用 |
| SQLite 持久化与迁移 | 必须 | 备份导出 | 任务图查询 |
| MCP Client | 可选 | 必须 | 复用 |
| 第三方 Extension Host | 不支持 | 受限支持 | 按能力授权 |
| 自定义 AgentDefinition | 基础支持 | 完整支持 | 专家 Agent |
| Supervisor 与 DAG 调度 | 预留模型 | 原型 | 必须 |
| 子 Agent 并行与 Artifact 交换 | 预留模型 | 原型 | 必须 |
| 远程/分布式执行 | 不支持 | 评估 | 可选，非默认 |

## 6. 技术选型

### 6.1 固定选型

| 层次 | 选型 | 理由 |
| --- | --- | --- |
| 语言 | TypeScript，严格模式 | 桌面、CLI、核心共享类型和实现 |
| 运行时 | Node.js LTS | 模型、MCP 和本地工具生态完整 |
| 包管理 | pnpm workspace/monorepo | 明确包边界和依赖方向 |
| 桌面 | Electron | Node 与核心同进程体系，避免 P0 引入 Tauri sidecar |
| UI | React | 生态成熟，适合桌面和复杂执行视图 |
| 数据校验 | Zod | 内部类型、持久化输入和扩展配置统一校验 |
| 本地数据库 | SQLite | 本地优先、事务、低运维成本 |
| 模型适配 | 厂商 SDK 与 OpenAI 兼容 Adapter | 避免绑定单一 Provider |
| 外部工具 | MCP SDK | 标准化连接工具生态 |
| 日志追踪 | 结构化日志；OpenTelemetry 为 P1 | P0 保持轻量，后续可关联 Run/ToolCall |
| 测试 | Vitest、Playwright | 覆盖核心、进程集成和 UI E2E |

### 6.2 Electron 进程约束

- Main Process：运行 Runtime、数据库、Provider、工具宿主和系统能力。
- Renderer Process：只运行 React UI，禁用 Node Integration，启用 Context Isolation。
- Preload：暴露最小、强类型、基于 Promise/事件流的 IPC Interface。
- Renderer 不得接收 Provider 密钥、任意文件系统句柄或原始进程句柄。
- 所有 IPC 输入即使在内部调用也必须进行 schema 校验。

### 6.3 依赖方向

允许：

```text
app / desktop / cli → core → domain
providers / tools / storage → core 的公开 Interface
core 的组合根 → providers / tools / storage 的 Adapter
```

禁止：

- `core` 的业务逻辑直接 import React、Electron 或某个厂商 SDK。
- Provider Adapter import Tool Implementation。
- UI 直接 import SQLite 或文件工具。
- 子 Agent 绕过 Runtime 直接创建另一个子 Agent。

依赖方向可通过 ESLint 边界规则和包级 `package.json` exports 强制检查。

## 7. 系统架构

```text
┌───────────────────────────────┐
│ React UI / CLI                │
└───────────────┬───────────────┘
                │ typed commands + event stream
┌───────────────▼───────────────┐
│ Application Composition Root  │
└───────┬───────────┬───────────┘
        │           │
┌───────▼──────┐  ┌─▼──────────────┐
│ AgentRuntime │  │ Session/Query  │
│ Run lifecycle│  │ read models    │
└──┬────┬────┬─┘  └────────────────┘
   │    │    │
   │    │    └───────────────┐
   │    ▼                    ▼
   │ ┌──────────────┐   ┌───────────┐
   │ │ Context      │   │ RunStore  │
   │ │ Manager      │   │ SQLite    │
   │ └──────────────┘   └───────────┘
   ▼
┌──────────────┐      ┌──────────────┐
│ Model        │      │ ToolRuntime  │
│ Provider Port│      │ Policy/Budget│
└──────────────┘      └──────┬───────┘
                             │
                    ┌────────┼─────────┐
                    ▼        ▼         ▼
                 Built-in   MCP    Extension Host

P2: AgentRuntime 通过同一入口创建 child Run；
    SupervisorPolicy + DAG Scheduler 负责依赖、并发与汇总。
```

## 8. 核心 Module 与 Interface

以下代码是架构契约示意，不要求逐字作为最终源码，但语义必须保持。

### 8.1 AgentRuntime

AgentRuntime 是最核心的深 Module。调用者只需启动 Run、发送控制命令、读取快照和订阅事件；模型循环、重试、持久化、工具编排和恢复均隐藏在 Implementation 内。

```ts
export interface AgentRuntime {
  start(request: StartRunRequest): Promise<RunSnapshot>;
  supervise(request: SuperviseRequest): Promise<RunSnapshot>;
  graph(id: string): Promise<GraphState & { root: RunSnapshot; runs: RunSnapshot[] }>;
  command(runId: string, command: RunCommand & { commandId: string }): Promise<RunSnapshot>;
  get(runId: string): Promise<RunSnapshot>;
  events(runId: string, afterSeq?: number): AsyncIterable<RunEvent>;
}

export type RunCommand =
  | { type: "pause" }
  | { type: "resume" }
  | { type: "cancel"; reason?: string }
  | { type: "approve"; approvalId: string; sameFile?: boolean }
  | { type: "revoke" }
  | { type: "reject"; approvalId: string; reason?: string }
  | { type: "answer"; requestId: string; answer: string };
```

约束：

- `start` 必须同步持久化初始 Run 后才能启动模型调用。
- 所有状态迁移必须由 Runtime 内部完成并追加 Event。
- `command` 必须幂等处理重复 `commandId`；传输层需要附带命令 ID。
- `events` 支持断线后按 `afterSeq` 重放。
- Runtime 不得把厂商 SDK 的原始消息类型暴露给 UI。
- `supervise` 与 `start` 使用同一运行时、模型循环、权限检查和持久化入口。父子关联与任务 ID 由调度器在内部绑定。公开 `start` 拒绝伪造父 Run、任务或特殊执行模式。`graph` 接受树内任一 Run ID。

### 8.2 ModelProvider

```ts
export interface ModelProvider {
  capabilities(model: string): Promise<ModelCapabilities>;
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
}
```

`ModelRequest` 使用 Joymind 内部规范化消息和工具定义。`ModelEvent` 至少包括文本增量、工具调用增量/完成、用量、完成原因和规范化错误。

Provider Implementation 负责：

- 厂商消息格式转换。
- 流式增量拼接和工具参数完整性处理。
- 速率限制和可重试错误的规范化。
- 密钥读取和脱敏。
- 模型能力探测或静态能力声明。

模型适配器在每一轮按冻结的 Run 工具表确定别名（点转换为双下划线，1～64 个 ASCII 字母、数字、下划线或短横线）。请求、历史和返回共用映射，冲突和未知名称报错。仅 auto 的非只读工具声明评估 schema。模型目录与连通性均不代表工具可用。桌面“验证工具调用”和 CLI `providers probe <provider> [model]` 独立验证两轮合成调用，按协议、端点、模型、凭据区分进程内记录。未验证时采用客户端保守窗口 16384 和输出上限 4096，不视为厂商保证。当前 Chat Completions 路径禁用 sol 和 astra 的工具调用。DeepSeek 关闭 thinking，避免缺失跨轮推理字段。

Provider 不负责 Run 状态、上下文裁剪、工具执行或权限审批。

### 8.3 ToolRuntime

```ts
export interface ToolRuntime {
  list(scope: ToolScope): Promise<ToolDescriptor[]>;
  execute(call: ToolCallRequest, context: ToolContext): Promise<ToolResult>;
}
```

ToolRuntime 内部统一完成：

1. 参数 schema 校验。
2. Workspace、权限和预算检查。
3. 审批创建与等待。
4. 超时和取消。
5. 输出大小限制与敏感信息脱敏。
6. ToolCall 状态及审计事件持久化。
7. 幂等键、重试和副作用不确定性处理。

Tool 不得直接写 Run 状态，也不得自行决定暂停或终止整个 Run。

### 8.4 RunStore

RunStore 是内部持久化 Seam，P0 至少具有 SQLite 和内存测试 Adapter。它必须提供事务化追加 Event、更新物化状态和查询恢复点的能力。业务代码不得拼接 SQL。

### 8.5 ContextManager

ContextManager 负责将 Session、Run Event、Artifact 引用和工具结果构造为模型请求。它必须隐藏：

- Token 预算与消息优先级。
- 工具输出的截断和摘要。
- 系统 Prompt 与 AgentDefinition 的合成。
- 父子 Run 之间的显式上下文传递。
- 模型上下文窗口差异。

禁止把所有历史消息无限制地传给模型，也禁止子 Agent 默认继承父 Agent 的完整对话。

## 9. Run 状态机与执行协议

### 9.1 状态

```text
queued
  → running
  → waiting_for_approval | waiting_for_input | paused
  → running
  → completed | failed | cancelled | interrupted
```

状态定义：

- `queued`：已持久化，尚未开始执行。
- `running`：模型或工具正在推进任务。
- `waiting_for_approval`：存在一个或多个阻塞审批。
- `waiting_for_input`：需要用户补充信息。
- `paused`：用户或系统暂停，不启动新的模型/工具步骤。
- `completed`：目标完成，最终结果和 Artifact 已记录。
- `failed`：在重试和恢复策略后仍无法完成。
- `cancelled`：用户或上级 Run 取消。
- `interrupted`：进程退出或崩溃导致无法自然继续，需要恢复处理。

### 9.2 状态不变量

- 每个 Run 同时只能有一个权威状态。
- 进入终态后不得自动回到 `running`；继续工作必须创建新 Run 或显式恢复操作。
- `waiting_for_approval` 时不得执行对应工具。
- `paused` 或 `cancelled` 后不得启动新的模型请求或工具调用。
- 取消正在运行的工具时，必须区分“已停止”“拒绝停止”和“结果未知”。
- 状态迁移和 Event 必须在同一数据库事务中提交。
- 所有终态必须记录 `finishReason`。

### 9.3 标准 Agent 循环

1. 校验 AgentDefinition、Workspace、Provider 和预算。
2. ContextManager 构造模型请求。
3. 持久化模型请求元数据，调用 Provider 流式接口。
4. 将文本、工具调用和用量写入 Run Event。
5. 如果没有工具调用，则依据完成条件结束或继续。
6. 对工具调用进行 schema、策略、预算和审批检查。
7. 执行工具，记录结构化结果或错误。
8. 将结果加入上下文，进入下一轮。
9. 达到步数、Token、费用、时间或无进展阈值时停止，并给出可诊断原因。

### 9.4 取消和超时

- 用户点击取消后，UI 必须在 500 ms 内显示“正在取消”或已取消终态。取消请求只关联目标 Run，等待期间禁用重复操作。
- [跨进程验收](./packages/e2e/tests/shared-store.spec.ts)从实际点击事件计时，分别断言 UI 状态更新和活动 CLI 输出 `run.cancelled` 均小于 500 ms，另验最终状态与停止事件。单独记录自动化工具派发点击前的等待，强制终止外部进程的时间不计入 UI 指标。
- Provider 请求和工具必须接收 `AbortSignal`。
- 工具未响应协作式取消时，宿主可以终止其进程树。
- 已产生副作用的工具不得因为取消而被静默标记为未执行。

### 9.5 恢复

- 启动时扫描非终态 Run。
- 可以安全继续的 Run 从最后已提交 Event 恢复。
- 正在执行的副作用 ToolCall 若无法确认结果，进入 `unknown`，Run 标记为 `interrupted`。
- 自动重试仅适用于明确无副作用或具有可靠幂等保证的操作。

## 10. Event 与消息模型

### 10.1 Event 信封

```ts
export interface RunEvent<T = unknown> {
  id: string;
  runId: string;
  seq: number;
  type: string;
  occurredAt: string;
  actor: "user" | "agent" | "tool" | "system";
  payload: T;
  correlationId?: string;
  causationId?: string;
}
```

- `seq` 在同一 Run 内严格递增，用于 UI 重放和去重。
- `correlationId` 关联同一模型请求或 ToolCall。
- `causationId` 表示因果来源，P2 可追踪父子任务。
- Event 只追加，不原地修改；快照是可重建的查询优化。

### 10.2 P0 Event 类型

- `run.started`、`run.paused`、`run.resumed`、`run.completed`、`run.failed`、`run.cancel_requested`、`run.cancelled`、`run.stopped`、`run.interrupted`
- `message.user`、`message.assistant.delta`、`message.assistant.completed`
- `model.requested`、`model.completed`、`model.failed`、`model.retry`
- `tool.requested`、`tool.approval_required`、`tool.started`、`tool.output`、`tool.completed`、`tool.failed`
- `approval.approved`、`approval.rejected`、`approval.invalidated`、`permission.revoked`、`permission.denied`
- `artifact.created`
- `budget.updated`、`budget.exceeded`

### 10.3 日志与隐私

Event 必须满足查询和恢复需要，但不得默认持久化完整密钥、认证头或未脱敏环境变量。大文本和二进制内容存入 Artifact，Event 只保留引用、大小、媒体类型和摘要。

模型轮次通过 correlationId 关联开始、重试次数、耗时、用量和结束原因。工具与产物通过 toolCallId 关联。取消状态表示停止调度，run.stopped 表示执行者已退出该轮执行，不代表外部副作用已撤销。取消后仍可追加已启动动作的结算。

Run 持久化前过滤已注册长凭据、常见认证头、凭据字段、带认证的 URL 和常见密钥格式。流式文本在安全分界处输出，避免把拆包的认证头写入事件。含被遮蔽参数的变更操作被拒绝。过滤依赖已知值与模式，不能识别任意私密业务数据，不是本地数据库加密。分享诊断优先用 `report` 的数值和错误类别，避免直接分享数据库、完整事件与产物。

## 11. 模型 Provider 规范

### 11.1 P0 要求

- 支持一个通用 OpenAI 兼容 Adapter。
- 支持至少一个使用独立消息格式的真实 Adapter，以证明 Seam 有效；若发布范围缩减，必须在发布说明中明确。
- 支持流式文本、工具调用、取消、用量统计和错误规范化。
- Provider 和模型配置与 AgentDefinition 分离。
- 模型不可用时提供明确错误，不得无限重试。

### 11.2 能力声明

```ts
export interface ModelCapabilities {
  streaming: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  vision: boolean;
  maxContextTokens?: number;
  maxOutputTokens?: number;
}
```

Runtime 必须根据能力选择协议路径。不支持工具调用的模型不得假装支持完整 Agent 模式，可以降级为纯对话并明确提示。

### 11.3 重试策略

- 网络中断、限流和服务端临时错误可以指数退避并加入随机抖动。
- 参数错误、认证失败和模型不存在不得自动重复请求。
- 重试次数、总耗时和退避上限受 Run Budget 限制。
- 每次尝试必须记录，但密钥和认证头必须脱敏。

### 11.4 密钥

- 优先使用操作系统安全存储；不支持时明确提示风险。
- 密钥不得进入 SQLite、Run Event、普通日志或崩溃报告。Renderer 仅可临时收集用户主动输入的新密钥并通过专用 IPC 提交；已保存密钥不得回传 Renderer 或进入持久化前端状态。
- UI 只显示是否已配置、来源（加密存储/环境变量）和必要的掩码信息，不返回明文或真实掩码字符。

### 11.5 Provider 目录与连接设置（0.2.0）

- `packages/providers` 中的目录是 Provider ID、协议、官方默认端点、环境变量、默认模型和常用模型预设的单一事实来源；Runtime、CLI 和桌面不得各自维护不同的协议分支。
- 当前必须支持 `openai`、`deepseek`、`anthropic`、`gemini`、`moonshot`、`qwen`、`zhipu` 和 `openai-compatible`。除 Anthropic 与 Scripted 外，当前均复用 OpenAI 兼容 Adapter；新增协议仍应实现独立 Adapter。
- DeepSeek 当前回退预设为 `deepseek-flash` 与 `deepseek-v4-pro`；已停用的 `deepseek-chat` / `deepseek-reasoner` 不得继续作为默认或推荐预设。所有 Provider 均允许输入任意其他模型 ID。预设是便利性静态元数据，不得声称为厂商实时可用模型清单。
- Provider 设置必须允许保存模型和可选 Base URL。自定义兼容端点必须配置 Base URL，API 密钥可按本地服务要求留空。
- 连接测试必须使用选定模型发出最小真实流式请求，具有 20 秒超时且不自动重试；不得把回复写入 Run/Event 或作为连接结果返回。
- 桌面偏好采用版本化 JSON，与加密密钥文件分离。偏好写入必须原子替换并串行化并发写入；Renderer 不得提交存储版本字段。
- 本地 HTTP/SSE Contract 测试不代表外部厂商验收。没有有效凭据时，任务状态和发布说明必须保留该限制。

### 11.6 在线模型发现（0.3.0 引入，0.4.0 保持）

- 设置页必须提供显式“获取模型列表”操作，不得在打开设置时静默发起网络请求。成功后把模型 ID 加入当前会话的选择列表，由用户选择并保存；失败或空结果不得清空当前模型。
- Provider 目录以 `modelList` 策略声明 `openai`、`anthropic`、`gemini`、`qwen` 或 `none`。模型发现协议不得从聊天推理协议推断，厂商差异必须留在 Provider 层。
- OpenAI/DeepSeek/Kimi/自定义兼容端点使用 `GET <baseUrl>/models`；Anthropic 使用 `GET /v1/models?lifecycle=active` 和 `after_id` 分页；Gemini 使用原生 `/models`、`nextPageToken` 分页并归一化 `models/<id>`。
- Qwen 必须单独保存业务空间/地域相关的模型列表 Base URL，并调用 `/api/v1/models` 页码分页；不得对 OpenAI 兼容聊天端点调用 `/models`。该字段不得改变聊天 Base URL。
- GLM 当前没有已文档化的模型目录 API，必须显示不支持原因并保留当前静态预设和手工输入，不得伪造在线获取。
- 列表请求具有整体 20 秒超时且不自动重试；响应必须通过 schema 校验、去重并限制最多 2000 项。列表内容不进入 Run/Event，密钥只在主进程和 Provider 请求头中使用。
- 当前模型 ID 与 Qwen 列表端点可持久化；在线结果只保留在当前设置会话，避免过期目录被当作永久事实。
- 最新模型 ID 与接口依据记录于 `docs/provider-model-catalog.md`，更新回退预设时必须重新核对官方来源。

## 12. 工具系统与安全策略

### 12.1 工具定义

```ts
export interface ToolDefinition<I, O> {
  name: string;
  version: string;
  description: string;
  inputSchema: Schema<I>;
  outputSchema: Schema<O>;
  risk: "read" | "write" | "execute" | "network" | "external";
  capabilities: string[];
  idempotency: "safe" | "idempotent" | "unknown";
  execute(input: I, context: ToolContext): Promise<O>;
}
```

工具名称必须全局唯一并带命名空间，例如 `fs.read`、`fs.write`、`shell.exec`、`mcp.files.read`。

### 12.2 P0 内置工具

| 工具 | 默认风险 | 默认策略 |
| --- | --- | --- |
| `fs.read` | read | Workspace 内允许 |
| `fs.list` | read | Workspace 内允许 |
| `fs.search` | read | Workspace 内允许 |
| `fs.write` | write | 审批并展示 Diff |
| `fs.delete` | write | 每次审批，禁止递归默认授权 |
| `shell.exec` | execute | 每次审批，展示命令和工作目录 |
| `web.fetch`（若启用） | network/external | 域名策略与审批 |

P0 可以不启用 `web.fetch`，但 Policy 模型必须支持网络能力。

### 12.3 决策结果

```text
allow | deny | require_approval
```

决策必须综合：Workspace、AgentDefinition、Tool capability、目标路径/域名、用户策略、父 Run 权限和当前预算。最终权限只能是父权限的子集。

### 12.4 路径与命令安全

- 所有文件路径必须规范化并解析符号链接后再检查作用域。
- 禁止仅通过字符串前缀判断路径包含关系。
- Workspace 外访问默认拒绝。
- Shell 不使用模型生成的权限参数绕过宿主策略。
- 终端必须控制环境变量传递，默认不注入全部宿主环境。
- 高风险命令不能仅依靠正则黑名单保证安全；需要用户审批，后续使用 OS Sandbox。
- 工具输出必须限制字节数、行数和执行时间，超限结果截断为 Artifact 引用。

#### 执行与恢复约束（R06、R07）

- 每轮和每个调用分别检查预算，重试共享取消信号与墙钟截止时间。末轮结算超限失败，输出长度终止单列 length。重复相同工具、参数和结果达到 maxNoProgressSteps 次时停止。缺用量显示未知，费用未计价。无法据缺失用量保证精确 Token 上限。
- SQLite v4 在本机记录执行进程 PID 与实例标识。存活或无权限判断的进程不接管，失联后按版本抢占。PID 复用可能延迟恢复。跨进程命令由执行者轮询处理，5 秒过期，命令去重、审批决定与快照及事件同事务提交。取消后不发起新步骤，仍记录已发出工具的迟到结果。中断的待批调用失效，结果未知不自动重试，需核实后新建任务。

### 12.5 审批与权限模式

P0 支持三种权限模式，模式属于 AgentDefinition/Run 快照的必填字段，并在 Run 生命周期内保持一致：

1. `ask`：默认逐次审批非只读操作。用户可为本 Run 同一规范目标授予 5 分钟写权限，支持主动撤销。
2. `auto`：Agent 在每个非只读工具调用参数中显式提供保留字段 `__joymind_permission`，包含 `decision: "execute" | "ask"` 和可选 `reason`。仅在已授权范围内且不命中强制复核规则时，schema 校验通过的 `execute` 可免审批；缺失、非法或选择 `ask` 时必须失败关闭并进入审批，禁止把评估字段当作工具参数或写入模型上下文。
3. `autonomous`：用户在启动 Run 前一次性委托本次执行，工作区内普通写入可免逐次审批。仍受 Workspace、工具白名单、预算、取消、超时和工具安全策略约束，不得扩大为跨 Run 持久授权。

权限模式不得由模型单方面更改；`auto` 的评估原因必须可审计。Run 的 `tool.requested`、`tool.started`、`tool.approval_required` 事件和快照必须记录实际模式与评估结果。

#### 宿主强制边界（R04、R05）

- 三种模式共用工具白名单和路径检查。拒绝网络及外部工具，拒绝内置文件工具直接访问敏感路径（含 .env、.ssh、.git、私钥）。删除、Shell、MCP 和扩展工具一律人工逐次确认。Shell 只限制启动目录、环境及超时，没有 OS 沙箱，命令仍可能访问工作区外部或网络。信任命令后方可批准。
- 偏好仅预选模式，桌面自主模式每次需勾选委托。CLI 的 `--approve` 退出 3，`--allow-write <path>` 只允许创建一个指定的新文件一次。更换 Provider 自定义地址前由主进程展示凭据与数据目的地。
- 审批有效期 300 秒。写入绑定规范路径、存在性、内容及拟写 SHA-256、版本与参数。删除绑定目录树摘要、数量和字节数（上限 1000 项、16 MiB，不跟随子链接）。批准后先刷新预览，过期、版本或内容变化重审。受控写入在同目录独占锁内复核，临时文件替换或排他创建，最后检查失败时停止操作。非协作编辑器和链接交换仍有竞态。崩溃遗留锁需确认无在途写入后清理。

审批请求至少展示：

- Tool 名称和版本。
- 人类可读的操作说明。
- 参数摘要、目标路径/命令/域名。
- Diff 或影响范围（适用时）。
- 风险等级和来源 Agent。
- 本次允许、拒绝；策略支持的范围内可以“同类允许”。

“同类允许”必须具有明确作用域和有效期，禁止默认转化为整个会话无限授权。运行详略偏好不得隐藏审批卡片中的参数、Diff、命令、风险与操作。

### 12.6 工具结果

```ts
export interface ToolResult {
  status: "success" | "error" | "cancelled" | "unknown";
  content: Array<
    | { type: "text"; text: string }
    | { type: "artifact"; artifactId: string }
  >;
  error?: NormalizedError;
  metadata: {
    durationMs: number;
    truncated: boolean;
    retryable: boolean;
  };
}
```

## 13. 上下文、记忆与 Artifact

### 13.1 上下文优先级

从高到低：

1. 安全与系统约束。
2. 当前用户目标和未解决的审批/输入。
3. 当前步骤相关的工具结果。
4. 最近对话。
5. 历史摘要。
6. 可选长期记忆或检索内容。

裁剪时不得丢失未处理 ToolCall 与对应结果的配对关系。按模型窗口预留输出额度和工具 schema，按序列化 UTF-8 字节数估算输入。并行 ToolCall 所属 assistant 消息与全部结果为一组。最新超长结果可缩为首尾摘要和产物引用。历史孤立结果只能作为不可信摘要。目标、审批决定或最新必需组无法容纳时报告 `context_overflow`，不发送不完整请求。

桌面和 CLI 只在显式选择 Session 时续问，拒绝跨工作区或仍有活跃任务的会话。上下文限最近 4 个完成任务的目标、回答片段和各自最近 12 条决定相关记录。历史作为不可信用户资料，模型、工具权限、审批、预算均按新任务重新确定。默认另建 Session。

### 13.2 记忆分级

- Run Memory：当前执行上下文，P0 必须。
- Session Memory：会话摘要和关键用户决定，P0 基础支持。
- Workspace Memory：用户明确保存的项目事实，P1。
- Global Memory：默认关闭，P1 评估。

长期记忆必须可查看、编辑、删除和禁用。不得把工具输出默认永久保存为“事实”。

桌面按工作区绝对路径分别保存用户编辑的笔记，上限 4096 字符，每次保存指定 1～365 天保留期。默认禁用，启用后还须逐次勾选才送入模型。启动时复核版本、启用状态与有效期。过期条目在下次访问时清除，删除直接移除当前库的笔记。原文不追加到 Run 输入事件，恢复中断任务时也不重新注入。既有备份、在途请求及已引用笔记的模型回复需要单独管理。

### 13.3 Artifact

Artifact 用于保存大输出、文件、Diff、报告和结构化任务结果。每条记录包含 ID、来源 Run、媒体类型、大小、校验和、存储位置和可选保留期。

内置 Shell 记录 stdout/stderr、退出码、耗时、截断及丢弃字节。默认合计捕获 64 KiB，最大 1 MiB。增量展示前 8192 个 UTF-16 代码单元，按行缓冲。工具结果超过 8 KiB 或底层标记截断时，事件内给出摘要，SQLite 适配器在数据库旁 `<db>.artifacts` 保存最多 1 MiB 的脱敏文本。读取仅接受受管 ID，复核大小与 SHA-256。超出捕获上限的原始内容无法复原。内存数据库的产物只在本次进程有效。

P2 子 Agent 之间优先通过 Artifact 和明确消息交换结果，不共享可随意读写的隐藏内存。

## 14. AgentDefinition 与扩展体系

### 14.1 AgentDefinition

```yaml
apiVersion: joymind.dev/v1alpha1
kind: AgentDefinition
metadata:
  id: coding-assistant
  version: 1.0.0
  name: Coding Assistant
spec:
  model:
    provider: scripted
    model: scripted-default
  prompt:
    template: builtin://coding-assistant
  tools:
    allow:
      - fs.read
      - fs.list
      - fs.search
      - fs.write
      - fs.delete
      - shell.exec
  budget:
    maxSteps: 40
    maxToolCalls: 60
    maxTokens: 200000
    maxWallTimeSeconds: 1800
    maxNoProgressSteps: 8
  permissions:
    mode: ask
  runtime:
    mode: single
```

约束：

- 配置加载必须通过 Zod 或等价 schema 校验。
- 未知字段默认拒绝，避免拼写错误被静默忽略。
- AgentDefinition 声明的是权限上限，不代表自动获得权限。
- `permissions.mode` 默认 `ask`，缺省配置必须回退到 `ask`，不得因字段缺失而提升到 `auto` 或 `autonomous`。
- `auto` 模式的 `__joymind_permission` 保留字段由 Runtime 在工具 schema 校验前剥离，不得进入工具参数、审批比对或模型上下文。
- Prompt、模型和工具版本变更应提升定义版本。
- `builtin://` 指向应用内置资源；文件引用需要 Workspace/Extension 权限。

### 14.2 扩展类型

P1 支持：

- Tool Extension。
- Provider Extension。
- AgentDefinition Pack。
- MCP Server 配置。

P0 只保证内置注册接口稳定，不承诺任意第三方代码安全沙箱。

### 14.3 Extension Manifest

通过设置中的「工作区与扩展」导入单文件 JSON。参见[版本化 Schema](./schemas/extension.v1alpha1.json)、[可运行的示例扩展](./examples/extensions/uppercase.json)和[只读 Agent 包](./examples/extensions/reviewer.json)。清单拒绝未知字段，最长 192 KiB。`metadata.id` 与贡献名为小写字母开头的短标识。`version` 和 `minHostVersion` 为三段数字，当前宿主兼容基线为 `0.5.0`，API 为 `joymind.dev/v1alpha1`。

- `wasm-worker` 的 `entry` 内嵌 Base64 编码的 Wasm。可声明一个 Tool、一个 Provider 及最多八个 Agent。纯 Agent 包使用 `declarative`，无可执行入口。权限 `tools.register`、`providers.register`、`agents.register` 必须分别匹配实际贡献。
- 安装和升级逐次展示权限并由用户确认。拒绝降级、同版本覆盖或变更定义而未提升 Agent 版本的升级。安装后默认停用。启用只对本次应用会话有效，升级、停用、移除及故障使原授权失效。
- Agent 包只允许 single 模式。模型由用户在宿主选择。实际权限取声明工具与只读工具的交集，权限模式固定 Ask，预算逐项取定义和当前任务的较小值。无隐式 MCP 权限，扩展模型不能替换云端凭据的接收地址。

### 14.4 Extension Host

- 每次验证与调用均使用新 Worker。固定引导程序校验二进制，不载入扩展 JS。禁止 Wasm 导入、共享内存、无界内存、表和启动函数。模块只能使用自己的线性内存，最多 16 页（1 MiB）。限制 Worker 堆、并发数 4、单次 2500 ms、单向文本 32 KiB。超时、取消或故障终止 Worker。该边界依赖运行时隔离，不提供操作系统级沙箱。
- 宿主消息 v1 仅支持 `check` 与 `invoke`，回复严格校验 `{v:1,text}`。模块导出 `memory` 和 `run(len)`，从地址 0 读 UTF-8，写回同一位置并返回字节数。示例源文件见 [uppercase.wat](./examples/extensions/uppercase.wat)。
- Tool 以 `ext.<包名>.<工具名>` 注册，输入 `{text}`，仅进入新建编程任务的工具快照，使用 ToolRuntime、预算和逐次执行审批。Provider 只接收最后一条消息文本，输出普通文本或 `joymind.call.v1` 加换行和 `{name,arguments}`，只允许当前描述符内的工具。启用扩展模型的桌面任务限只读。中断后不自动接入替代服务。
- 宿主通过版本化消息协议调用扩展，设置超时、内存和输出限制。
- 扩展崩溃不得破坏数据库和 Run Event。
- 扩展不能获得任意 IPC、密钥库或其他扩展的私有状态。
- P2 的 Agent Extension 仍须通过 AgentRuntime 创建 Run，不能直接操作调度器内部结构。

### 14.5 版本兼容

- Interface 使用语义化版本。
- `v1alpha1` 可以按文档声明发生破坏性变化；稳定 `v1` 不允许。
- 主版本不兼容时，宿主必须拒绝加载并说明原因。
- 扩展发现、注册和执行错误不得导致整个应用无法启动；禁用故障扩展并显示诊断。

## 15. MCP 支持

P1 必须支持 MCP Client，优先 stdio，本地 Server 由用户明确启用。

- MCP Tool 映射到统一 ToolDescriptor，并保留原始 Server 和 Tool 标识。
- 所有 MCP 调用仍经过 ToolRuntime、Policy 和 Budget。
- Server 启动命令、工作目录和环境变量必须可见且可配置。
- 环境变量默认最小化传递，禁止自动继承全部敏感变量。
- 工具列表变化通过版本化快照通知 Run，不在单次模型请求中静默变化。
- Server 无响应必须受超时和取消控制。
- MCP 的权限声明只是元数据，不能替代宿主策略。
- Streamable HTTP 等远程传输在后续阶段加入，并增加 Origin、认证和网络策略。

### 15.1 本地 stdio 实施范围

- 采用[工具协议](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)和[初始化握手](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)的受限子集。桌面每次只启用一个本地服务，支持初始化、分页发现、调用、取消、工具变化通知和停用。配置保留在当前进程。设置面板等待当前配置加载，迟到的偏好不能覆盖已编辑目录，旧状态查询不能覆盖刚完成的授权。编辑配置需先停用并重新确认。独立启动可执行文件，不经 Shell 拼接命令。启动授权本身允许程序以本机用户身份运行，进程隔离不提供 OS 沙箱。
- 原生确认窗展示服务标识、可执行文件、逐项参数、目录、超时和环境变量名。继承 PATH、临时目录和必要的 Windows 系统变量。仅额外传递明确选择的 `JOYMIND_MCP_*` 环境变量，界面不接收变量值。拒绝已识别的凭据参数，不转发标准错误原文，输出过滤显式变量值和已知凭据模式。
- 工具默认未选中。仅给新建编程任务附加已开启工具，按服务命名空间映射，`tools.snapshot` 记录别名、原名、服务和版本。忽略服务提供的指令、描述和权限提示，仅投影有限的结构化参数类型。每次经 ToolRuntime 校验参数、检查预算、核对预览并请求人工审批。撤销、服务断开或列表变化写入 `tools.invalidated`，旧授权不可重新使用。
- 最多八页和 32 个工具，单帧 128 KiB，单次文本结果 64 KiB，超时 100～60,000 毫秒。超时或取消会结束整个服务进程及同一连接的其他请求。故障后需主动重启。暂不支持非文本内容、任意 JSON Schema、资源、采样和远程传输。

## 16. Super Agent 架构与演进

### 16.1 定义

本 SPEC 将 Super Agent 定义为：一个 Supervisor 在统一权限和预算下，动态分解目标、选择专家 Agent、调度有依赖关系的 Task、聚合 Artifact，并对整体结果负责的编排架构。它不是单纯增加 Agent 数量，也不要求每个步骤都由模型决定。

### 16.2 核心结构

```text
User Goal
   │
   ▼
Supervisor Run
   ├── Plan / TaskGraph
   ├── Budget & Policy envelope
   ├── Scheduler
   │      ├── child Run: Researcher
   │      ├── child Run: Implementer
   │      └── child Run: Reviewer
   ├── Artifact exchange
   └── Final synthesis / verification
```

### 16.3 与单 Agent 共用的基础

P0 数据模型必须预留：

- `Run.parentRunId`、`Run.rootRunId`。
- `Run.agentDefinitionId`。
- `Run.mode`，初始值为 `single`。
- 可选 `taskId` 和依赖元数据。
- Artifact 的来源 Run 引用。
- 层级 Budget 和 Policy 的约束语义。

P0 不需要实现 TaskGraph UI、动态 Agent 市场或分布式调度。

### 16.4 TaskGraph

Core、CLI 和桌面端提供可选的 Super Agent 入口，默认运行单 Agent。桌面端支持手动配置任务、声明依赖或由模型生成只读计划，按根任务和子任务查看并发、预算、产物、审批与恢复状态。详见[用户指南](./docs/super-agent.md)。通过 `supervise <goal> --plan <file>` 指定[计划](./examples/supervisor/plan.json)，或用 `--generate` 让选定模型无工具规划一次。两种输入均须符合[严格协议](./packages/core/src/graph.ts) `{version: 1, tasks: TaskSpec[]}`。单独的 `--config` 由调用方提供预算、限制、只读工具、允许写入的相对路径 `writePaths`、产物授权与定价，计划无权改写。

Task 至少包括：

```ts
export interface TaskSpec {
  id: string;
  title: string;
  objective: string;
  parentId?: string;
  dependsOn: string[];
  agentDefinitionId: 'reviewer' | 'researcher' | 'verifier' | 'implementer';
  writePath?: string;
  tools?: ('fs.read' | 'fs.search' | 'fs.list')[];
  inputArtifactIds: string[];
  inputsFrom: string[];
  alternatives: string[];
  acceptanceCriteria: string[];
  budget: Budget;
}
```

- TaskGraph 必须是有向无环图（DAG）。
- Task 状态包括 `pending`、`ready`、`running`、`blocked`、`succeeded`、`failed`、`cancelled`。
- 依赖失败时，后续 Task 默认阻塞，不得无条件执行。
- Scheduler 根据依赖、并发限制、Provider 限流和资源预算调度。
- 确定性依赖和调度由代码保证，不依赖 Supervisor 自觉遵守。

[调度器](./packages/core/src/scheduler.ts)按同层依赖拓扑排序，同一批可运行任务以 ID 排序。`parentId` 表示分组，组 Run 汇总直接子任务，无模型调用。禁止跨层依赖、缺失节点和父子环。子任务全部结束后才核验组。任一必要任务失败会阻塞下游，独立分支仍可收尾。

每次状态提交在同一事务写入根事件和任务表。派发前保存 Run ID，恢复时用它查找执行记录。`runs resume-graph <根 ID>` 仅接管该树中失去执行者的 Run。没有创建记录的重新排队，已结束的复用结果，中断且结果未知的模型调用保留中断记录并要求核查。恢复不会重新发送该请求。取消根 Run 时先停止派发，取消后代并结算用量，再关闭根。

### 16.5 层级预算与权限

- 子 Run 的 Token、费用、时间、工具次数和最大深度从父 Run 预算中分配。
- 所有后代消耗必须汇总到 Root Run。
- 子 Run 只能收窄权限，不能扩大权限。
- 根 Run 达到预算上限时，必须停止创建新子 Run，并按策略取消或收尾现有子 Run。
- 必须设置 `maxDepth`、`maxChildren`、`maxParallelRuns` 和 `maxTotalRuns`，防止递归膨胀。

任务图默认深度 2、每父 8 个直接子 Run、整树 17 个 Run（含根和备选尝试）、每图最多 3 个并行叶任务。同一运行时中使用同一 Provider 的监督任务默认共享 2 个并发名额，受活动任务中较低上限约束。独立进程之间不共享厂商配额。

按层预留每次尝试的步数、工具次数与 Token 上限，根另计规划调用。每个任务显式声明这三项和墙钟秒数，墙钟受所有祖先截止时间约束。分组汇总不会重复计入总账。可选 `pricing` 使用每百万输入和输出 Token 的美元单价，按较高单价预留，按输入与输出分别估算实际用量。发请求前估算上下文并收窄输出上限。缺失用量时标记 `usageUnknown`，厂商回报超支时保留已发生的消耗并停止后续调度。该估算不能替代厂商账单或账户限额。

工具仅取父权限与任务请求的交集，空交集拒绝。继承工作区和模型，使用 Ask，默认限 `fs.read`、`fs.list`、`fs.search`。所有子任务均禁止执行命令、删除文件、调用扩展或继续委派。唯一写入入口是主机单独授予的 `implementer` 叶任务。只读分组不可转授写入权限。桌面 IPC 使用严格字段校验，拒绝自带产物授权或自动规划时指定写入。

### 16.6 上下文隔离

- 每个子 Agent 有独立消息历史和上下文预算。
- 父 Agent 只传递目标、必要输入 Artifact、约束和验收条件。
- 子 Agent 返回结构化摘要、Artifact 引用、用量和失败原因。
- 禁止所有 Agent 无限制读写同一个对话数组。
- 必须支持对同一输入重建各子 Run 的审计链。

`dependsOn` 仅建立顺序。要读取已通过的依赖结果，必须显式声明 `inputsFrom`。另可用 `inputArtifactIds` 选择调用方 `allowedArtifactIds` 中的受管输出。每任务最多 8 份，检查工作区、来源 Run、完成状态与校验和，拒绝检查点。输入脱敏后最多保留首尾各 2048 个字符，作为不可信引用，`subagent.assigned` 记录来源、摘要校验和及截断标记。子任务不带父对话或会话记忆。结果最多 1 MiB，`supervisor.verified` 记录最多 512 字符摘要、逐项核验、用量、来源、产物与失败原因。历史删除需保留整棵树的关联。

### 16.7 并行与副作用冲突

- 只读研究任务默认可并行。
- 写同一 Workspace 的任务不得默认并行。
- P2 编程场景可以通过独立 worktree、临时目录或资源锁隔离写操作。
- 合并必须由显式步骤完成，并展示 Diff 和冲突。
- ToolRuntime 需要资源锁声明，例如 `workspace:<id>:write`。
- 调度器不能把“模型决定并行”视为安全性证明。

[合并协议](./packages/core/src/graph.ts)只接受最多 8 个由主机明确授权的相对路径。每个写任务指定一个 `writePath` 和对应的 `write:路径` 核验，禁止重复目标、写任务备选方案和通配授权。目标必须是工作区内已有目录中的普通 UTF-8 文本文件或新文件，上限 1 MiB。模型只可请求一次该路径的 `fs.write`。同图同一时刻只运行一个写任务。只读任务可并发，依赖写入结果时须通过 DAG 声明顺序。

派发时记录目标基线，提案写入私有临时目录。待审批事件含根目标、来源 Agent、任务 ID、资源、差异与截止时间。桌面端在子任务中审批。CLI 通过 `runs graph <任一 Run ID>` 查询，在另一个进程执行 `runs merge <子 Run ID> <审批 ID> --approve` 或 `--reject`。批准只对本次提案有效，最长 5 分钟，不能续用同文件授权。等待审批期间不持有写锁。

[工作区写锁](./packages/tools/src/locks.ts)按本机同一用户的规范化根目录协调普通写入、执行、合并和撤销，文件变更另锁定目标。使用 SQLite 保留锁，超时 5 秒，取消或进程退出可释放。锁文件不存用户内容。合并时比对基线、草稿、差异与权限，先持久化 `merge.prepared` 及检查点，再复核并原子替换或独占创建。变化或过期时停止，用户需重新核查。外部进程不受协作锁约束，最终检查和系统调用间仍存在竞争窗口，不提供多文件事务或文件系统快照。

取消根任务同时通知正在等待锁或准备写入的子任务。已完成的写入保留审计与撤销入口。崩溃后对照检查点和文件内容，记录已写入、未改变、冲突或未知，禁止盲目重放。仅清理可确认归属的草稿与临时文件。撤销要求根任务结束，且文件仍与检查点匹配。

### 16.8 监督、终止与反死循环

Supervisor 只能在以下情况继续分解：

- 新 Task 有明确目标和验收条件。
- 新 Task 不重复现有 Task 的语义目标。
- 剩余预算足够。
- 深度和子任务数未超限。
- 最近步骤产生了可验证的新信息。

出现以下情况必须停止或请求用户介入：重复计划、无进展、验收持续失败、子 Agent 互相无限委派、预算不足或权限不足。

当前协议对目标及备选目标做 Unicode 规范化、大小写折叠和标点空白去重。语义近似的改写仍需人工判断。只有验收未通过且有不同产物时才可按 `alternatives` 依次尝试预留的目标。每任务最多两项，整图默认最多两次重排。重复校验和、备选耗尽或规划失败会结束该分支并记录 `supervisor.intervention`。禁止任意递归分派。

### 16.9 Super Agent 完成条件

- 所有必要 Task 已终态。
- 验收条件已由工具或独立验证步骤检查。
- 失败和未验证项必须明确披露。
- Supervisor 汇总不得把子 Agent 的声明当作已验证事实。
- 最终结果必须链接关键 Artifact 和子 Run。

每个任务须有 1～8 项验收条件。`read:相对路径` 校验本次成功读取记录，`evidence:文本` 要求回答与成功工具输出同时包含文本（读取文件时只检查文件内容），`write:相对路径` 核对对应的写入成功事件，`contains:文本` 只核对回答中的字面值，组仅支持后者。字面匹配不证明结论正确。根结果明确区分任务验收与模型 Run 正常结束，提供子 Run 和产物 ID。

N09 用 `pnpm eval:readonly` 对照单 Agent 与受监督只读任务，检查同一项目清单分析与 1、2、4 文件任务。离线结果需全部通过引用、内容、并发、预算和工作区完整性检查。P2 另以 `pnpm eval:supervisor` 比较固定任务图和单 Agent。逐场景报告成功率、Token、费用、时延、子任务数和冲突，按[评测规则](./evals/README.md#p2-任务图对照)给出建议。没有可重复收益或成本失控时维持单 Agent。

### 16.10 暂不采用的能力

除非有明确产品需求，P2 仍不默认加入：去中心化 Agent 自由通信、跨设备分布式执行、自动安装任意 Agent、Agent 自主扩权、无预算递归规划。

## 17. 数据模型与持久化

### 17.1 主要实体

| 表/实体 | 关键字段 |
| --- | --- |
| workspaces | id、name、root_path、created_at、last_opened_at |
| sessions | id、workspace_id、title、created_at、updated_at |
| runs | id、session_id、parent_run_id、root_run_id、agent_definition_id、mode、permission_mode、status、version、timestamps |
| run_events | run_id、seq、id、type、payload_json、occurred_at |
| messages | id、session_id、run_id、role、content_ref、created_at |
| tool_calls | id、run_id、tool_name、status、args_ref、result_ref、risk、timestamps |
| approvals | id、tool_call_id、decision、scope、expires_at、decided_at |
| artifacts | id、run_id、kind、path、mime、size、checksum、created_at |
| tasks | root_id、id 组成主键，status 和 body 保存任务、依赖、当前 Run、历次结果 |
| extensions | id、version、enabled、permissions_json、install_source |
| owners、inbox、commands | 执行实例标识、进程号、待处理命令和去重记录 |
| schema_migrations | version、applied_at |

具体 SQL 由 Implementation 决定，但外键、唯一约束和索引必须满足以下要求：

- `(run_id, seq)` 唯一。
- Event 按 `run_id, seq` 查询高效。
- 子 Run 按 `parent_run_id` 查询高效。
- ToolCall、Approval 和 Artifact 可按 Run 查询。
- JSON 字段保留 schema 版本，迁移不能依赖当前内存结构强转旧数据。

### 17.2 一致性与并发

- SQLite 启用适合桌面单写者的 WAL 模式。
- 状态迁移使用事务和 Run 版本检查，避免重复 UI 命令覆盖状态。
- 大 Artifact 不写入 SQLite BLOB，除非后续有明确理由。
- Event 写入数据库成功后才能对外发布，避免 UI 看见无法恢复的状态。
- 数据库损坏时不得删除用户数据自动重建；进入恢复/导出流程。

### 17.3 数据位置与生命周期

- 数据目录遵循操作系统应用数据规范。
- Workspace 文件不因创建 Session 而被复制到应用目录。
- 支持删除 Session、Run 和关联 Artifact。两端先预览 Run ID、产物 ID 和字节数，记录大小是事件、工具与命令有效载荷的估算，不等于 SQLite 文件缩小量。确认时重算版本指纹，拒绝过期、活跃或有范围外依赖的删除。产物保留至主动删除历史。仅清理受管目录内的产物，不删除工作文件，不撤销外部操作。数据库删除与文件清理不跨介质原子提交，中途退出可能留下孤立文件。
- 事件按 seq 递增读，每页至多 200 条。桌面首次加载尾页，可向前翻页，活动订阅从最后 seq 继续，每 30 ms 检查有无新数据。旧页不得覆盖新快照状态。断开或执行完成释放订阅。
- 删除操作展示影响范围；外部工具已产生的副作用无法随数据库删除而撤销。
- 桌面设置及 CLI `diagnose <run-id> <new-file> [--events] [--artifacts <ids...>]` 导出 `joymind.diagnostics/v1`。默认仅统计；可选最近 2000 条事件的序号、类型及时间，另选最多 8 份经归属和校验和验证的受管输出，包含字节、行数、错误及警告计数。排除检查点、正文、路径、提示词、认证头和原始 payload。只写新文件。
- 完整备份含原始历史、模板、记忆与扩展数据，应与主库同等保护。设置支持备份和校验恢复到新路径，不自动切换在用库。

### 17.4 升级与恢复

当前 schema v7 新增 tasks 表、根 Run 索引和任务状态索引。v6 在 v5 的历史时间索引基础上增加 library 表与过期索引，保存已安装的扩展清单、工作区记忆和模板。写操作在事务中核对修订号，过期修改会被拒绝。首次打开已有库先检查迁移序列、必要表与关键列、SQLite 快速完整性及外键。拒绝未来版本、空的既有文件、无法识别或结构损坏的库。遇错保留原文件并报告原因，禁止自动删除重建。

升级在同一个 `BEGIN IMMEDIATE` 中重新检查版本，先保存含已提交 WAL 的数据库镜像及受管输出，再按序执行所有待迁移 DDL 与版本记录。快照使用临时目录，复制并核验成功后才改名到 `<db>.backups/v<版本>-…`。备份失败停止升级，DDL 失败回滚。保留 Run、事件顺序、产物引用与历史权限，缺失权限列的旧数据默认 `ask`。新建库和同版重开不生成升级备份。

CLI `backup <db>` 可主动创建同格式快照。`restore <folder> <new-db>` 校验 manifest、SHA-256、schema 和各受管文件后才发布到空闲路径，拒绝覆盖已有库、日志或产物目录。快照不包含工作区文件、系统密钥和应用偏好。备份与回退步骤见[发布说明](./docs/release-0.5.0-rc.1.md)。

## 18. UI/UX 规范

### 18.1 主要页面

P0：

1. Workspace 与会话列表。
2. 对话和 Run 执行视图。
3. ToolCall 时间线。
4. 审批对话框和 Diff 视图。
5. Provider/模型设置。
6. AgentDefinition 与预算设置。
7. 历史 Run 和错误详情。

P2 增加 TaskGraph、子 Agent 树、并发状态和 Artifact 浏览。

### 18.2 执行视图

- 区分用户消息、Agent 文本、工具调用、审批和系统事件。
- 流式文本不能掩盖工具风险和错误。
- Assistant 消息必须以渲染后的 Markdown 呈现（GFM 标题、列表、代码块、表格、链接等），并经过白名单消毒；禁止执行脚本、内联样式、表单和外部资源，链接仅允许 HTTP(S)。
- 每个工具调用展示状态、耗时、参数摘要和输出。
- 通用偏好支持运行过程“详细/简略”与工具时间线显隐：简略模式只隐藏已完成工具的参数、Diff 和输出摘要，不得隐藏审批、风险、错误和取消状态。
- 长输出默认折叠，可查看完整 Artifact。
- 暂停、恢复和取消按钮必须反映真实状态，而不是仅修改 UI。
- Super Agent 模式下默认展示汇总，可下钻到任一子 Run。

### 18.3 审批体验

- 审批对话框必须是不可忽略的显式状态。
- 默认焦点不能落在高风险“允许”按钮上。
- 拒绝后允许用户给出原因，并作为 Run 输入。
- 多个子 Agent 的审批必须显示来源和根目标，避免用户失去上下文。

### 18.4 可访问性与本地化

- 关键操作支持键盘。
- 状态不能仅通过颜色表达。
- P0 文案采用可外部化资源，不将 UI 字符串散落硬编码。
- 桌面至少提供 `zh-CN` 与 `en-US` 完整字典并允许即时切换；首次跟随系统语言，用户选择持久化，日期格式随语言变化。
- Electron 系统菜单必须使用当前语言文案，并在语言切换后立即重建；菜单动作通过显式 IPC 事件进入 Renderer，不得把 Node/Electron API 暴露给 Renderer。
- 模型 ID、工具名、Run ID 和厂商错误保留技术原文；密钥仍必须脱敏。
- Provider 设置使用可键盘关闭、焦点受约束的模态对话框；Workspace 必须支持原生目录选择，不能只依赖手填路径。
- 时间、路径和错误显示适配 Windows、macOS、Linux。

## 19. CLI 规范

P0 最小命令：

```bash
joymind run "任务描述" --workspace . --agent coding-assistant
joymind run "只读检查" --workspace . --agent reviewer --max-steps 8 --max-wall-time-seconds 120 --preview
joymind sessions
joymind run "继续" --workspace . --session <session-id>
joymind report [run-id]
joymind artifact <artifact-id>
joymind history session <session-id>
joymind history session <session-id> --confirm <preview-revision>
joymind providers probe <provider> [model]
joymind runs list
joymind runs show <run-id>
joymind runs events <run-id>
joymind runs review <run-id>
joymind runs cancel <run-id>
joymind providers list
joymind tools list
```

- 默认输出适合终端；`--json` 提供稳定机器可读输出，语言切换不得改变 JSON 字段与事件结构。
- `--locale zh-CN|en-US` 与 `JOYMIND_LOCALE` 控制帮助、状态和审批提示；显式参数优先于环境变量，未知环境回退中文，参数仅接受两种枚举。
- 交互审批必须在 TTY 中明确展示；非交互模式默认拒绝需要审批的工具，除非提供作用域明确的单次新文件授权。
- CLI 与桌面端不得通过复制 Agent 循环实现。
- 退出码 0 成功、1 执行失败、2 用户取消、3 配置错误、5 非交互待批。JSON 模式的 Run 和事件流每行一条，交互与诊断使用 stderr。
- 桌面和 CLI 提供 coding-assistant、只读 reviewer 和五项正整数预算。最大值依次为模型轮数 1000、工具次数 1000、Token 总量 10000000、墙钟秒数 86400、连续重复次数 100。预览不发起模型请求。统计的成功率为完成数除以已结束和中断任务数，异常终止计失败与中断。审批率为批准次数除以有批准或拒绝决定的次数，分母为零显示 null。

## 20. 错误模型

### 20.1 分类

- `configuration_error`：配置或 AgentDefinition 无效。
- `authentication_error`：认证失败。
- `permission_denied`：策略拒绝。
- `approval_required`：需要用户审批。
- `rate_limited`：Provider 或工具限流。
- `timeout`：超过步骤或工具超时。
- `cancelled`：主动取消。
- `provider_error`：模型服务异常。
- `tool_error`：工具执行异常。
- `budget_exceeded`：预算耗尽。
- `conflict`：并发状态或写资源冲突。
- `internal_error`：未预期错误。

### 20.2 规范化错误

```ts
export interface NormalizedError {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  causeRef?: string;
}
```

- UI 显示可行动的信息，不只显示堆栈。
- 内部日志保留关联 ID 和必要堆栈，但必须脱敏。
- 扩展错误使用同一模型，不得把任意对象直接跨 IPC 传递。

## 21. 非功能需求

### 21.1 性能

在常规开发机、本地 SQLite、无模型网络耗时的条件下：

- UI 本地命令反馈 P95 小于 100 ms。启动时立即展示已提交目标与“正在启动”，收到持久化 Run 快照后才展示新任务的 ID、状态和控制按钮。启动期间禁止重复提交，保留用户另行输入的目标。分别记录首次可见反馈和持久化确认耗时，`JOYMIND_PERF=1` 下两者均须满足原阈值。
- Run Event 从提交到本地 UI 可见 P95 小于 200 ms。
- SQLite 在一次事务内创建新会话、写入 Run 与归属、提交启动及用户消息事件，失败时整体回滚，不降低持久性设置。
- 10 万条 Event 的会话列表仍能分页查询，禁止一次性加载全部事件。
- 工具输出有明确大小上限，避免长输出阻塞 Renderer。
- 冷启动从启动应用计至目标输入框可见且工作区偏好加载完成，P95 小于 3 秒。超过时展示可诊断的启动阶段。每次交互在确认启动按钮可用后，从点击计时。

以上指标不将模型生成时间计入应用开销。

### 21.2 可靠性

- 每次状态迁移持久化后再对外可见。
- 应用异常退出不损坏已提交 Run。
- Provider、MCP 和 Extension 故障相互隔离。
- 所有外部调用必须有超时和取消路径。
- 数据库迁移在升级前提供备份或可恢复策略。

### 21.3 可维护性

- 核心 Module 测试只通过公开 Interface 进行。
- 核心逻辑不依赖真实模型即可完整测试。
- 每个 Adapter 的协议转换集中在自身 Module 内。
- 禁止跨包导入内部路径。
- 公共 Interface 的变更需要更新 SPEC 和迁移说明。

### 21.4 可移植性

- 支持当前主流 Windows、macOS 和 Linux 桌面版本。
- P0 至少完整验证 Windows；其他平台在发布矩阵中如实标注。
- 路径、进程树终止、密钥存储等 OS 差异集中在 Adapter。
- CLI 不应假设 Bash 在全部平台可用。

### 21.5 隐私与遥测

- 默认不发送遥测。
- 若后续加入遥测，必须明确选择加入，列出字段并提供关闭方式。
- 模型请求所发送的内容应在设置和文档中可理解。
- 诊断导出默认脱敏，不包含密钥。

## 22. 可观察性与评测

### 22.1 日志

结构化日志至少包含：`runId`、`sessionId`、`toolCallId`、`provider`、`model`、`durationMs`、`status` 和错误码。日志不得包含密钥、完整认证头或默认未脱敏的用户内容。

### 22.2 指标

P0 本地统计：

- Run 成功率、取消率、失败率和恢复率。
- 每 Run 模型轮数、Token、估算费用和耗时。
- 工具失败率、审批率、平均耗时。
- 无进展终止和预算耗尽次数。

P2 增加：

- 每 Root Run 的子 Agent 数量和并行度。
- Task 重试、重复计划和冲突次数。
- Super Agent 相对单 Agent 的成功率、成本和延迟增量。

### 22.3 评测集

建立版本化真实任务集，至少包括：

- 纯问答和无需工具的任务。
- 单文件、多文件读取与修改。
- 命令成功、失败、超时和取消。
- 工具参数错误、Provider 限流和进程崩溃。
- 用户拒绝审批和修改目标。
- 大输出截断与 Artifact 恢复。
- P2 的 DAG 依赖、并行只读、写冲突和预算传播。

每次发布记录模型、Prompt、AgentDefinition、工具和评测集版本。不能把不同配置下的成功率直接比较。

### 22.4 P0 验收报告

- `p0-v2` 固定用例输入、预期工具序列、文件副作用、拒绝和错误条件。[本地套件](./evals/README.md)分别统计 Scripted、回环 HTTP/SSE。真实端点必须显式启动，每个 Provider 和模型单独出报告。真实写入使用 CLI 在新建临时工作区对 `result.txt` 授予一次创建权，再用独立读取轮验证内容，最后校验回答。
- 配置指纹包括评测代码、模型、端点摘要、AgentDefinition、Prompt、工具版本及 schema、价格配置。不同指纹不计算差值，指定不匹配基线时退出失败。耗时仅在平台、架构和 Node 主版本一致时对比。保留 R13 统计、实际已上报 Token、错误码与事件顺序，报告不含凭据、原始响应和工作区路径。
- 本地任务成功率至少 80%。审批、拒绝零副作用、取消、脱敏、恢复等强约束单独判定，缺少验证或发生违规即失败。真实组四项均须通过。未获取账单时实际费用为 `null`。只有传入输入和输出单价时才能估算有用量记录的用例，标明覆盖数，取消与错误可能缺少用量。

## 23. 测试与验收策略

### 23.1 测试层级

1. Domain/Core 单元测试：状态机、预算、上下文、策略和迁移。
2. Contract 测试：所有 Provider、Tool 和 Store Adapter 遵循同一 Interface。
3. 集成测试：真实 SQLite、流式模型模拟、MCP 进程和工具取消。
4. Electron/CLI E2E：从用户输入到审批、工具执行和最终 Artifact。
5. 故障注入：崩溃、重复事件、断流、超时、磁盘错误和扩展崩溃。
6. 安全测试：路径逃逸、符号链接、恶意工具输出、IPC 非法输入和密钥泄漏。按权限模式分别验证 Shell、删除和敏感路径，每个用例使用独立 SQLite 数据库。运行时测试文件串行执行，文件内的并发归属与取消测试保留原约束。

### 23.2 P0 发布门槛

[候选版逐项证据与未签收条件](./docs/release-0.5.0-rc.1.md)。本地协议模拟、解包应用和安装器分别记录。0.5.0-rc.1 在 [`474c895`](https://github.com/wilmer-ai/joymind/commit/474c895a2be43791789bb59c172530c373d6adb4) 通过 [Windows 与 macOS CI](https://github.com/wilmer-ai/joymind/actions/runs/52320787466) 和 [Windows x64 安装验收](https://github.com/wilmer-ai/joymind/actions/runs/52320787452/job/161814755264)。全新 Windows 环境的验证已完成，完整签收仍需真实 Provider 的外部调用证据。

真实组联合验收执行 [`pnpm acceptance:live`](./evals/README.md#三组联合签收)，分别检查 OpenAI 兼容、Anthropic 和 DeepSeek 的四个场景。完整 P0 需要三组均为 4/4 并逐项复核下述证据。

必须端到端验证：

- 创建 Workspace 和 Session。
- 使用至少两个 Provider Adapter 完成流式对话。
- 使用工具完成一次真实 Workspace 修改。
- 默认模式下未经审批或显式作用域授权不能写入。
- Diff、终端输出和错误可查看。
- 暂停、恢复、取消和重启恢复行为符合状态机。
- 桌面与 CLI 复用核心并能读取同一数据格式。
- 数据库升级迁移保留旧 Run。
- 全部自动化测试、类型检查和构建通过。

### 23.3 P2 发布门槛

- 用同一 Runtime 完成至少三级中的两层父子 Run，且达到深度限制后停止。
- 并行只读 Task 不相互覆盖状态。
- 写冲突被锁或隔离机制阻止。
- 子 Agent 无法扩大父权限或突破根预算。
- 任一子 Agent 失败不会丢失其他 Task 的审计记录。
- 可取消整个 Root Run，并正确处理正在执行的副作用。
- Super Agent 相对单 Agent 的增益通过同一评测集量化。

[第九批验收记录](./TASKS.md#batch9)按以上七项列出证据。安装包必须覆盖树内下钻、分支失败、合并审批与冲突、取消和重启。两平台须分别保留同一提交的基准、只读及 P2 对照报告，Windows 安装转录另保留启动路径、版本与安装生命周期证据。离线脚本与协议回环通过只证明所覆盖的行为。完整 P2 签收还需真实 Provider 在同一批只读任务上的用量与结果，以及真实写入提案的人工审批记录。

## 24. 构建、发布与依赖治理

### 24.1 标准工程命令

内部包使用编译产物。全新环境按下列顺序验证。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @joymind/desktop exec node -e "require('electron')"
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm release:check
pnpm eval
```

命令必须可通过 CI 重复执行。不得仅依赖开发者本机全局工具。

### 24.2 发布产物

- Windows、macOS、Linux 桌面安装包按验证进度发布。
- `pnpm dist:dir` 生成解包应用，`pnpm dist:installer` 使用本机平台安装目标，`pnpm dist:cli` 生成带 Node 原生依赖的 npm tarball。均不自动发布。
- `pnpm test:packaged` 启动前检查实际安装目录的 `app.asar`，确认桌面应用和内置 `@joymind` 包声明的运行时依赖已随包分发，再从分发包离线安装 CLI，核对版本。桌面每次启动校验 `app.isPackaged`、实际可执行路径、版本和资源。缺少目标立即失败。安装器验收还要保留全新安装、重启、跨版本升级、卸载与签名状态记录。
- GitHub Actions 在推送和拉取请求时分别启动 Windows 和 macOS 工作流，复用同一验证流程，可单独手动重跑。平台结论分开记录。`pnpm github:check` 比对目标仓库、Git 推送预检和 gh 当前账号的仓库权限，无法据此推定 Actions 写入权限。默认使用 `macos-latest`。遇到 ARM 运行器容量不足时，推送的末次提交可加 `[macos-intel]`，改用 `macos-15-intel` 执行相同测试，单独记录架构。
- Windows 签名验收仅允许在 `main` 手动指定 `signed=true`，通过 Actions Secrets 提供 `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD`，仓库变量 `WIN_SIGNER_THUMBPRINT` 指定预期签名证书指纹。强制签名并检查候选安装器和已安装应用的 Authenticode 状态与身份。缺失、无效或签名主体不符时失败。历史版本只记录签名状态。
- Windows 安装验收可手动触发，或在推送到 `main` 的最后一条提交消息中加入 `[windows-installer]`。运行器必须是全新环境。验证两个版本安装时的 SHA-256、签名状态、实际启动路径与版本，分别检查安装后 CLI 互读和取消、跨版本重启、历史和受管输出、卸载后用户库保留。安装验收日志必须包含 Playwright 记录，覆盖至少 26 次携带离线 CLI 的候选版启动及新旧版本各两次跨重启验证。未签名候选版不得标为已签名发布。
- macOS 分发使用[独立脚本](./scripts/macos-release.sh)。`pnpm dist:mac:check` 预检工具、团队与凭据配置。`pnpm dist:mac:verify` 从本机候选镜像复制应用并执行离线安装测试。GitHub macOS CI 走此路径，归档 `macos-dmg-acceptance` 中的安装转录和摘要，禁止将生产签名材料交给该作业。
- `pnpm dist:mac:signed` 单独运行。强制校验 Developer ID、团队、时间戳、Bundle ID、加固运行时和嵌套代码。先测签名应用，将应用 ZIP 提交 Apple，验证公证并装订，再用该应用构建、签名和公证 DMG。两次均须保存提交 ID，取得 Accepted，核对 Apple 日志中的任务 ID 与上传字节 SHA-256，验证票据和签名。装订后重新检查镜像与应用、Gatekeeper、安装测试及最终 SHA-256。签名凭据仅用于授权的本次发布。
- [安装复核](./scripts/verify-macos-install.sh)使用可信渠道记录的最终镜像摘要，比对 DMG 和已安装应用，验证签名及系统策略。自动化使用独立数据库与测试进程专用的 Playwright 钥匙串设置。正式分发须另有目标架构全新 Mac 的下载隔离、Finder 首装、首次启动、重启和历史记录证据。不得以未签名构建或本机临时目录代替这项人工签收。
- Linux x64 的[独立验收](./.github/workflows/linux.yml)在推送到 main 或手动派发时运行。Ubuntu 24.04 构建 AppImage 并记录 SHA-256，解包后从实际路径启动，使用 Xvfb、Openbox 和临时密钥环，校验资源、离线 CLI、窗口最小化与恢复、桌面流程和 X11 剪贴板。归档 `linux-acceptance`，与原生 FUSE 挂载及其他桌面集成分开记录。
- 版本化 [AgentDefinition JSON Schema](./schemas/agent-definition.v1alpha1.json) 从核心输入定义生成，随 CLI 与桌面包分发。[Extension Schema](./schemas/extension.v1alpha1.json) 同样经发布检查并随两种发布物分发。
- Release Notes、迁移说明和第三方许可声明。

### 24.3 依赖许可证

- Joymind 第一方源码采用 MIT。
- 默认接受 MIT、Apache-2.0、BSD、ISC 等宽松许可依赖，但仍需保留必要声明。
- 引入 GPL、AGPL、SSPL 或专有许可依赖前必须单独评审。
- 不得因复制上游代码而静默改变其原始许可义务。
- 生成并分发第三方许可清单；MIT 不授予 Joymind 商标权。

## 25. 分阶段实施路线

### M0：工程骨架与领域契约

交付：monorepo、核心类型、Event/Run schema、SQLite 迁移、内存 Store、测试基础。

验收：不依赖 UI 和真实模型即可执行确定性模拟 Run，状态迁移可重放。

### M1：单 Agent 垂直闭环

交付：Provider Adapter、AgentRuntime、文件与终端工具、CLI、审批和预算。

验收：CLI 能完成真实文件修改任务，取消和崩溃恢复符合规范。

### M2：桌面可用版本

交付：Electron、React 会话视图、Diff、设置、历史记录、安全密钥存储、三种权限模式、通用偏好、运行详略、安全 Markdown 渲染与中英文系统菜单。

验收：通过 P0 全部发布门槛和平台验证矩阵。

### M3：扩展生态

交付：MCP Client、Extension Manifest、隔离 Extension Host、AgentDefinition Pack、诊断导出。

验收：第三方工具崩溃不影响主进程；扩展权限变更需重新确认。

### M4：Super Agent

交付：Supervisor、DAG Scheduler、父子 Run、层级预算、Artifact 交换、子 Agent UI、写隔离。

验收：通过 P2 发布门槛，并证明相对单 Agent 在目标任务上有可量化收益。

## 26. 关键 ADR 决策

### ADR-001：P0 使用 Electron 而非 Tauri

选择 Electron，因为核心 Runtime 为 Node.js/TypeScript，P0 需要大量本地进程、MCP 和文件集成。Tauri 会要求额外 Rust 宿主或 Node sidecar。未来如安装体积成为主要问题，可新增桌面 Adapter，但不得改变 Core Interface。

### ADR-002：自研轻量 Agent 循环，不依赖重型编排框架

核心状态、安全和恢复是产品差异化能力。P0 使用明确的内部状态机；后续可以引入框架作为 Implementation，但不能让框架类型泄漏到公开 Interface。

### ADR-003：不可变 Event + 物化状态

Event 提供审计、恢复和 UI 重放；物化状态提供高效查询。不是完整事件溯源系统，外部副作用仍按不确定性处理。

### ADR-004：Super Agent 复用父子 Run

不创建独立多 Agent Runtime。子 Agent 是具有父引用、独立上下文和预算的普通 Run，降低核心分叉和测试成本。

### ADR-005：扩展权限由宿主执行

Prompt、MCP 元数据和扩展声明均不是授权依据。只有宿主 Policy、ToolRuntime 和操作系统机制能够执行权限。

## 27. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| Provider 格式差异导致核心复杂 | 规范化 ModelRequest/Event，厂商差异留在 Adapter |
| Event 数据快速增长 | Artifact 外置、分页、保留策略、索引与压缩评估 |
| 工具输出包含 Prompt Injection | 标记为不可信数据，权限不来自输出，高风险操作仍需审批 |
| Shell 工具破坏用户环境 | 默认审批、作用域、最小环境、超时；后续 OS Sandbox |
| 第三方扩展执行恶意代码 | 默认不启用、权限展示、进程隔离；明确进程隔离不等于完整 Sandbox |
| Super Agent 成本和延迟失控 | 根预算、深度/并发限制、无进展检测、与单 Agent 对照评测 |
| 并行写任务冲突 | 默认串行、资源锁、worktree/临时目录、显式合并 |
| 过早抽象造成维护负担 | 只有真实变化点建立 Seam，通过 Module 删除测试审查浅抽象 |
| MIT 与上游许可混淆 | 依赖扫描、NOTICE/第三方清单、引入前评审 |

## 28. 明确保留的产品决策

以下决策不阻塞 P0 核心开发，但在对应里程碑前必须确定。0.4.0 已实现统一 Provider 目录、当前回退预设、在线模型发现、双语、可覆盖模型名、三种权限模式、通用偏好、运行详略、安全 Markdown 渲染和中英文系统菜单；费用仅记录用量，不估算未配置的价格。

- 上下文预算和费用估算方式；默认模型按 Provider 目录确定，可在 CLI/UI 中覆盖。
- Windows 之外的发布优先级。
- Extension Host 的具体隔离强度和签名策略。
- Workspace 长期记忆的默认保留期限。
- Super Agent 的专家 Agent 初始集合及默认调度策略。
- 是否增加远程 Runtime；若增加，必须另行完成认证、加密和远程副作用威胁建模。

## 29. 规范完成定义

一份 Implementation 只有满足以下条件，才能声明符合本 SPEC：

1. 对应阶段的所有“必须”需求已实现。
2. 用户原始场景通过真实模型或明确标注的确定性测试 Provider 完成端到端验证；真实发布必须使用真实 Provider 再验收。
3. 构建、类型检查、测试和 E2E 全部通过。
4. 权限、取消、恢复和迁移有实际验证证据。
5. 公共 Interface、schema、文档和迁移说明保持一致。
6. 未实现或平台受限能力在发布说明中明确披露，不得宣称为已支持。
