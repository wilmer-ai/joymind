# Joymind 0.4.0 未完成事项与同类 Agent 工具差距分析

> 本文分析基线为 `134656a`。后续改进与本地验证见 [TASKS 开发记录](../TASKS.md#三批开发验收记录)。

2026-12-28 · 本地 `main` · [134656a](https://github.com/wilmer-ai/joymind/commit/134656aa45a76eb915f64163e42b5673eb6c8581) · [建议任务、依赖和验收标准](./agent-backlog-2026-12-28.md)

**建议继续按 M2 预览版管理，暂缓完整 P0 发布。** 桌面和命令行已能共用单 Agent 流程。用户仍可能遇到三类问题。连接测试通过后，模型未必能调用工具。审批前看过的 Diff 可能已过期。另开一个客户端还可能让正在执行的任务被标为中断。

| 决策顺序 | 本次发现 | 立即行动 |
| --- | --- | --- |
| 恢复可验证的构建 | 当前提交的 Windows CI 在 lint 失败。干净副本能复现，构建后重跑 lint 通过 | 先做 [R01](./agent-backlog-2026-12-28.md#r01-从干净安装恢复-ci)，把干净安装设为回归起点 |
| 打通真实任务 | 默认模型与工具协议存在冲突，连接测试没有携带工具 | [R02、R03](./agent-backlog-2026-12-28.md#r02-统一模型侧工具名与自动评估参数) 修协议，R14 做真实双协议验收 |
| 保护用户工作 | 旧审批覆盖后续编辑，同一轮超出工具调用上限，活跃 Run 被误恢复，均已本地复现 | [R04–R07](./agent-backlog-2026-12-28.md#r04-让文件审批绑定用户实际看到的版本) 优先处理写入、授权、预算和执行归属 |
| 补回承诺过的功能 | 续聊、Agent 与预算设置、完整输出、历史删除、事件分页还有缺口 | [R08–R13](./agent-backlog-2026-12-28.md#b-m2-产品与审计补全) 按原验收标准复核，[R15–R18](./agent-backlog-2026-12-28.md#c-取得真实任务和发布证据) 收齐评测和发布证据 |
| 缩小同类产品差距 | 最短的高价值工作流是“先看计划，继续修改，验证结果，必要时撤回” | 优先 [N01–N03](./agent-backlog-2026-12-28.md#d-同类工具对照产生的九项候选改进)，按原依赖在 M2 验收后接入本地 MCP。Super Agent 保留 M4 顺序 |

本报告按“可能损失用户工作、阻断主要场景、影响可验证性、日常使用收益”排序。R、N 是本次分析的索引，未修改正式任务状态。下文区分**项目记录**、**本次实测**、**代码或协议比对**和**产品建议**。调研范围是面向用户的桌面、CLI 和开发环境 Agent，未做市场份额排名、竞品实机跑分或付费模型调用。

## 1. 项目自身记录的工作

依据 [TASKS 当前实施状态](../TASKS.md#当前实施状态) 展开各任务标题，并核对 [README](../README.md)、[SPEC](../SPEC.md)、[Provider 调研](./provider-model-catalog.md)、源码、测试、CI 与评测基线。核对时 GitHub 的[开放 Issue](https://github.com/wilmer-ai/joymind/issues?q=is%3Aissue+is%3Aopen) 和[开放 PR](https://github.com/wilmer-ai/joymind/pulls?q=is%3Apr+is%3Aopen) 查询均返回 0 条，仓库源码中未发现额外的 TODO、FIXME 或未勾选任务清单。口径限于这些可见来源。

| 阶段 | 总数 | 标记完成 | 进行中 | 未开始 | 剩余重点 |
| --- | ---: | ---: | ---: | ---: | --- |
| M0 工程基础 | 6 | 6 | 0 | 0 | 构建顺序、预算与事件需复核 |
| M1 单 Agent 与 CLI | 10 | 6 | 4 | 0 | 两种协议、真实文件修改、评测 |
| M2 桌面 | 12 | 10 | 2 | 0 | 安装升级与 P0 验收 |
| M3 扩展 | 6 | 0 | 0 | 6 | MCP、扩展、记忆、诊断 |
| M4 Super Agent | 8 | 0 | 0 | 8 | 调度、隔离、治理与效果验证 |
| **合计** | **42** | **22** | **6** | **14** | **20 项正式里程碑任务未完成** |

另有 4 项持续要求。22 项只代表文档标记，工作量和发布就绪度不宜按任务数折算。下文的复核项与原任务有重叠，不与 20 项相加。

### 1.1 六项进行中的任务

| 正式任务 | 已有基础 | 剩余工作与关闭条件 |
| --- | --- | --- |
| [JM-M1-002](../TASKS.md#jm-m1-002实现-openai-兼容-provider-adapter) OpenAI 兼容适配 | 本地 HTTP/SSE、流式拼接、错误与取消测试 | 修工具名和模型路由，选一个真实兼容服务跑流式、工具调用和结果回传，保留脱敏记录 |
| [JM-M1-003](../TASKS.md#jm-m1-003实现第二类独立-provider-adapter) 第二种协议 | 已有 Anthropic Messages 适配器和本地测试 | 核对工具契约，真实账号验证独立消息格式、用量、取消与能力降级。任务备注中“待选厂商”需与实现同步 |
| [JM-M1-008](../TASKS.md#jm-m1-008集成完整-agentruntime-执行循环) 完整循环 | 脚本 Provider 已能触发审批和真实文件写入，有恢复测试 | 真实模型从读取、提议、Diff、批准到写后校验，保留拒绝、取消、重启和无进展证据 |
| [JM-M1-010](../TASKS.md#jm-m1-010建立版本化任务评测与故障注入) 评测 | [基线](../evals/baseline.json) 有两个场景标签，[程序](../evals/src/index.ts#L9-L35) 实跑 1 个脚本任务 | 按 SPEC §22.3 扩大任务集，按配置记录成功率、Token、费用可用性、耗时和回归差异 |
| [JM-M2-007](../TASKS.md#jm-m2-007完成桌面打包自动启动恢复与发布检查) 打包与恢复 | 项目记录 Windows 解包版及其测试已过，已有启动中断扫描和迁移 | 完成干净 Windows 安装、升级备份与恢复、降级保护、崩溃恢复、分发安全检查和发布说明 |
| [JM-M2-008](../TASKS.md#jm-m2-008执行-p0-发布验收与文档同步) P0 发布 | 已有使用说明和部分自动化证据 | 依赖其他 M2 任务、M1-003 和 M1-010。按 §23.2 九项出报告，列平台与已知限制，当前尚不具备签收条件 |

### 1.2 十四项未开始的任务

以下保留 [M3](../TASKS.md#7-m3mcp-与-extension-生态) 与 [M4](../TASKS.md#8-m4super-agent) 的正式编号和依赖。根据[批次规则](../TASKS.md#批次-4扩展与-super-agent)，M3 整体完成后再进入 M4。

| 正式任务 | 交付和验收要点 | 直接依赖（省略 JM-） |
| --- | --- | --- |
| JM-M3-001 | 本地 MCP stdio，发现、名称映射、工具快照、取消、超时和故障恢复，统一走 ToolRuntime | M2-008 |
| JM-M3-002 | MCP 设置、启停、命令与环境展示、最小环境和脱敏日志 | M3-001、M2-005 |
| JM-M3-003 | 扩展清单、兼容检查、启停、权限变更再确认 | M2-008 |
| JM-M3-004 | 隔离的 Extension Host、版本化通信、资源限制和崩溃隔离 | M3-003 |
| JM-M3-005 | Agent Pack 和工作区记忆，支持查看、编辑、删除、禁用与保留策略 | M3-003 |
| JM-M3-006 | 按范围导出脱敏诊断包，备份恢复后保持事件顺序 | M3-001 |
| JM-M4-001 | 父子 Run、根预算、权限交集、层级限制和取消传播 | M3-004 |
| JM-M4-002 | TaskGraph 与 DAG 调度，拒绝环依赖，限制并发，传播失败 | M4-001 |
| JM-M4-003 | Supervisor 的结构化计划、去重、重规划和停止条件 | M4-002 |
| JM-M4-004 | 子任务独立上下文、显式产物交换、结果来源和恢复 | M4-001 |
| JM-M4-005 | 资源锁、默认串行写、worktree 或临时目录隔离、冲突与清理 | M4-002、M1-006 |
| JM-M4-006 | 桌面与 CLI 展示任务图、子 Run 树、层级审批和根任务取消 | M4-003、004、005 |
| JM-M4-007 | 同任务比较单 Agent 与多 Agent 的成功率、费用、耗时和冲突 | M4-006 |
| JM-M4-008 | 按 SPEC §23.3 做 P2 验收，补齐限制、文档和真实模型证据 | 其余 M4 任务 |

### 1.3 持续要求、已知边界和待决策事项

- [JM-X-001～004](../TASKS.md#9-横向任务与持续要求) 分别要求每个里程碑做安全审查、文档与规格同步、依赖与第三方许可治理、性能和容量回归。仓库中未见完整的发布许可清单和性能基线报告。版本锁文件可用于生成依赖清单。
- [README 已知边界](../README.md#安全与隐私原则) 已提示路径检查与实际使用之间的符号链接或 junction 竞态、跨进程没有实时事件推送、厂商账号未验收。下文发现的普通并发编辑覆盖和活跃任务误中断是另外两种问题。
- [SPEC §28](../SPEC.md#28-明确保留的产品决策) 保留六项决策。M2 要定上下文预算与计价口径、Windows 之外的平台顺序。M3 要定扩展隔离和签名强度、工作区记忆保留期。M4 要定专家集合与调度默认值。远程 Runtime 仍待评估。
- [SPEC §4.3](../SPEC.md#43-p1-扩展场景) 写了后台长任务和审批通知，M3 清单没有独立条目。[§24.2](../SPEC.md#242-发布产物) 还列出 CLI 分发、版本化 schema、迁移说明和第三方声明。建议明确各自产物及所属阶段，扩展 schema 随 M3 交付。

## 2. 对照实现后需要重新验收的内容

### 2.1 “连接成功”与“模型能完成工具任务”之间的差距

目录共有 9 个入口，含 7 家厂商、自定义兼容端点和 Scripted。远程请求实际经过 [OpenAI 兼容与 Anthropic 两条适配路径](../packages/providers/src/factory.ts#L20-L36)。[连接测试](../packages/providers/src/factory.ts#L39-L57) 使用空工具列表，看到结束事件就返回成功。[离线默认实现](../packages/runtime/src/index.ts#L21-L39) 在没有脚本时回显目标。

本次在隔离副本用模拟响应检查实际发出的请求结构，未向厂商发送请求。下表中的兼容性判断来自代码与官方契约，不能代替外部实测。

| 复核点 | 证据与影响 | 建议 |
| --- | --- | --- |
| 工具命名（R02） | 6 个工具名称都含点号，包括 `fs.write`、`shell.exec`。两个适配器直接发送内部名，工具历史也沿用内部名。[OpenAI 适配器](../packages/providers/src/openai-compatible.ts#L40-L53) · [请求](../packages/providers/src/openai-compatible.ts#L92-L110) · [Anthropic 适配器](../packages/providers/src/anthropic.ts#L50-L64) · [请求](../packages/providers/src/anthropic.ts#L110-L130) | 两份官方工具名规则均不接受点号。保留内部命名空间，在协议边界生成可逆、无碰撞别名，回放也走同一映射。[OpenAI 工具定义](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) · [Anthropic 工具定义](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools) |
| 自动模式（R02） | [默认提示](../packages/core/src/defaults.ts#L7-L12) 要求非只读调用附带 `__joymind_permission`，实测发给模型的 `fs.write` schema 只声明 path、content，并设 `additionalProperties: false`。[运行时](../packages/core/src/runtime.ts#L277-L289) 支持事后剥离，但严格遵循 schema 的模型无法合规提交评估 | 仅在 auto 的模型侧扩展非只读工具 schema，宿主先解析再剥离。缺失或非法评估保持询问。脚本直接产生参数的测试不能证明真实模型能输出它 |
| OpenAI 默认路径（R03） | [默认模型](../packages/providers/src/catalog.ts#L39-L43) 为 `gpt-6.1-sol`，本次捕获的请求走 `/chat/completions`。官方说明该模型和 GPT-6 Astra 调工具需要 Responses API。[模型说明](https://developers.openai.com/api/docs/models/gpt-6.1-sol) · [函数调用指南](https://developers.openai.com/api/docs/guides/function-calling) | 按模型及端点选择协议。支持前限制受影响组合的工具模式，提供确已验证的组合，区分“能对话”和“能执行任务” |
| DeepSeek 多轮（R03） | 默认思考模式在带工具的后续请求中有专用状态回传要求。[官方指南](https://api-docs.deepseek.com/guides/thinking_mode/) 当前 [流解析](../packages/providers/src/openai-compatible.ts#L145-L199) 和 [消息转换](../packages/providers/src/openai-compatible.ts#L40-L55) 未处理该字段，存在首轮正常、第二轮失败的风险 | 在 Provider 内部按协议处理必要状态，或显式选择已验证的非思考路径。避免把私有协议状态写入普通事件、UI 和日志，覆盖连续两次工具往返 |
| 能力声明（R03、R14） | [兼容适配器](../packages/providers/src/openai-compatible.ts#L78-L80) 与 [Anthropic](../packages/providers/src/anthropic.ts#L96-L98) 均忽略具体模型，固定返回支持工具和结构化输出，未提供实际上下文窗口。CLI [configured](../packages/cli/src/index.ts#L98-L101) 只看是否注册了对象 | 分开显示已配置、可连接、已验证工具能力和未验证四种信息。新增端点或模型后先跑无副作用探测，再验收真实工作区 |

### 2.2 已复现的运行问题

用临时目录、独立 SQLite、Scripted Provider 或内存模型输入复核。下列小实验可以直接改为回归用例。个别实验刻意选取很小的预算，以便在一次运行内观察边界。

| 编号与关联原任务 | 复现输入 | 实际结果与影响 |
| --- | --- | --- |
| R04 · M1-006、M2-004 | 文件初值 A，Agent 请求改为 B。出现 Diff 后另行保存 C，再批准原请求 | 只出现 1 次审批，最终是 B，C 被覆盖。[审批复核](../packages/core/src/runtime.ts#L323-L356) 比对工具参数，[写入](../packages/tools/src/fs.ts#L157-L180) 重新读文件但不比较审批时的版本 |
| R06 · M0-006、M1-008 | `maxToolCalls=1`，同一模型响应包含两次只读列表调用 | 执行了 **2 次**后才进入 `budget_exceeded`。[检查位置](../packages/core/src/runtime.ts#L268-L278) 在外层循环，[批内](../packages/core/src/runtime.ts#L310-L369) 未逐次检查 |
| R06 · M0-006 | `maxTokens=1`，末轮上报 5 入、4 出。另设 `maxNoProgressSteps=1`，连续三轮重复列同一空目录 | 前者用量为 9，仍显示 completed。后者执行三次并正常完成。[预算定义](../packages/core/src/types.ts#L14-L23) 有无进展字段，[检查函数](../packages/core/src/runtime.ts#L373-L379) 未使用。费用只有可选用量字段，价格规则仍待定 |
| R06 · M1-001、008 | 模型输出部分文本后返回 `done.reason=length` | 任务按普通完成结束。[执行循环](../packages/core/src/runtime.ts#L282-L305) 未按模型结束原因区分截断与正常完成 |
| R07 · M0-004、M1-008 | 两个 Runtime 连接同一 SQLite。A 模拟延迟生成，B 调用与[桌面启动](../packages/desktop/src/main.ts#L276-L286)相同的恢复扫描 | A 未崩溃，状态从 running 变成 interrupted。[扫描](../packages/core/src/runtime.ts#L170-L191) 未区分活跃执行者。另测 B 取消 A，`run.cancelled` 后仍收到 A 的文本增量，取消未传给原实例的 AbortSignal |
| R08 · M1-004 | 窗口 3,000，带 5,000 字符参数的工具调用后接短结果。另测 13,000 字符用户目标 | 前者保留结果却丢失配对调用，后者按项目自身估算为 3,252 Token，超过窗口。[裁剪](../packages/core/src/context.ts#L7-L30) 逐条倒选，补回首条用户消息后没有复核总量 |
| R08、R09 · M2-002、006 | 显式复用同一个 workspaceId、sessionId，连续创建两次 Run，记录第二次模型请求 | 第二次仅收到系统提示和新目标。复用 Session ID 未引入上轮决定。[新 Run 构造](../packages/core/src/runtime.ts#L56-L79) 与恢复同一 Run 是两条不同路径 |
| R10 · M1-009、M2-006 | 用 SPEC §19 示例传 `--agent coding-assistant`，用 §14.1 示例预算校验，再以非 TTY 运行需审批的 `--json` 任务 | CLI 不识别 `--agent`。示例的 `maxWallTimeMinutes` 被只接受秒的严格 schema 拒绝。非交互默认没有写入且退出 5，但 stdout 多出一行非 JSON 提示。[CLI](../packages/cli/src/index.ts#L30-L76) · [规格示例](../SPEC.md#141-agentdefinition) |
| R11 · M1-007、M2-003/004 | Shell 产生 9 字节输出，限制 3 字节。另一命令写 stderr 后以 3 退出 | 内层 `truncated=true`，外层元数据为 false，Artifact 数为 0。失败结果只保留退出说明，未保留原 stderr，未见 `tool.output`。对比 [Shell](../packages/tools/src/shell.ts#L103-L162)、[Core 包装](../packages/core/src/tool-runtime.ts#L17-L39) 和 [工具包包装](../packages/tools/src/index.ts#L79-L95) |
| R12 · M0-005、M2-002 | 在同一 SQLite Run 中写入 100,000 条短事件，只读取 `runtime.events(id, 0)` 的第一条，观察 Store 返回行数 | 首次读取未传 limit，一次返回 **100,000 条**。Store 已支持分页，[Runtime](../packages/core/src/runtime.ts#L89-L109) 和[桌面订阅](../packages/app/src/App.tsx#L177-L193) 尚未用上。此项测的是读取量，未测 UI P95 |
| R12 · M2-002 | 将 seq=2 的完成事件先交给 reducer，再传 seq=1 的启动事件 | 事件列表顺序正确，快照却退回 running。[reducer](../packages/app/src/state.ts#L96-L118) 依据到达顺序更新快照，每次追加还复制并排序事件数组 |

### 2.3 代码审阅发现的缺口与规格冲突

- **授权边界（R05）。** 默认 ask、工具白名单、路径校验、最小环境、超时和取消已经存在。[§12.5](../SPEC.md#125-审批与权限模式) 允许 auto 在模型给出合法 execute 时免逐次审批，[§3.4](../SPEC.md#34-默认安全权限在模型之外执行) 和 [§12.4](../SPEC.md#124-路径与命令安全) 又要求宿主强制约束高风险行为。[当前决策](../packages/core/src/runtime.ts#L338-L362) 缺少独立的按资源、命令、网络和风险收窄授权的策略层。[Shell](../packages/tools/src/shell.ts#L79-L94) 限定启动目录和环境。Node 将 cwd 定义为进程工作目录，不能据此承诺操作系统级隔离。[Node 子进程文档](https://nodejs.org/api/child_process.html) 建议先明确宿主的拒绝和强制询问优先级，再决定自动化范围。[OWASP 最小权限与高影响操作审批](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- **审批与恢复（R04、R07）。** [审批表](../packages/storage/src/sqlite.ts#L181-L190) 有过期列，但 [Approval 类型](../packages/core/src/types.ts#L176-L178) 和当前决策链未落实有效期、同类授权和撤销。桌面可填拒绝原因，审批卡仍缺工具版本与来源。[命令处理](../packages/core/src/runtime.ts#L112-L167) 把审批更新、事件与命令去重记录分开写，需故障注入验证中间崩溃的一致性。已有 [unknown 副作用拒绝自动恢复测试](../packages/runtime/src/runtime.test.ts#L170-L194) 应保留。
- **会话和配置（R09、R10）。** [桌面启动参数](../packages/desktop/src/contracts.ts#L35-L54) 只有目录、目标、Provider、模型和权限模式，[Main](../packages/desktop/src/main.ts#L180-L201) 克隆默认 Agent。已有历史 Run 分页，尚缺工作区与会话导航、继续会话、Agent 选择、预算编辑、产物浏览和删除影响确认。[Store](../packages/core/src/store.ts) 也未提供删除入口。CLI 的 `--approve` 可以批量确认待审批请求，需与 [§19 非交互策略](../SPEC.md#19-cli-规范) 对齐。
- **可追溯性（R11–R13）。** 已有事件、结果和 Artifact 元数据接口。主循环未接入产物创建和完整读取，未接 Shell 的 onOutput 回调，缺少 [§10.2](../SPEC.md#102-p0-event-类型) 中的模型、预算、产物事件和 [§22](../SPEC.md#22-可观察性与评测) 的聚合统计。工具内容及 Diff 可直接进入事件，需统一大小、脱敏和保留策略。还应验证终态清理活动 Run、订阅者和晚到工具结果的展示。
- **发布链（R15–R18）。** [迁移测试](../packages/storage/test/sqlite.test.ts#L104-L135) 已验证模拟 v1 升级至 v3 后保留 Run 和 Event。[迁移程序](../packages/storage/src/sqlite.ts#L589-L608) 未见升级前备份、恢复向导、未来版本拒写。[桌面打包](../packages/desktop/package.json#L8-L15) 固定使用 `--dir`。[共享存储 E2E](../packages/e2e/tests/shared-store.spec.ts#L8-L30) 用 Runtime 预置记录并启动源码目录，未调用真实 CLI，也未读取 `JOYMIND_EXECUTABLE`，需另测安装后的双向互读。

## 3. 与十款主流及同类工具的工作流对照

截至 2026-12-28 查阅下列官方资料。选取标准是与 Joymind 的使用场景重合，兼顾多模型开源客户端、编程助手、桌面知识工作与异步任务。表中第二列描述对方公开能力，第三列是对 Joymind 的建议。厂商版别、平台和授权范围可能不同。

| 对照工具 | 官方文档能确认的做法 | 对 Joymind 的启发与取舍 |
| --- | --- | --- |
| OpenAI Codex | 线程内审阅 Diff、评论，worktree 隔离并行改动，复用技能和自动化。[官方产品介绍](https://openai.com/index/introducing-the-codex-app/) | 现在用户能逐次看写前 Diff，仍需在任务结束时审阅所有变化。先做结果清单与按文件撤回，M4 再做并行写隔离（N02、N07、M4-005） |
| Claude Code | 细粒度权限规则、可选系统级 Bash 隔离、复原文件与对话的检查点，支持独立上下文子任务。[权限规则](https://code.claude.com/docs/en/permissions) · [沙箱](https://code.claude.com/docs/en/sandboxing) · [检查点](https://code.claude.com/docs/en/checkpointing) · [并行任务](https://code.claude.com/docs/en/agents) | 将“是否需要用户批准”和“批准后可以碰哪些资源”分开。先把宿主边界、回滚范围和预算做实，再开放委派（R05、N02、N09） |
| Cline | Plan 模式只读和搜索，转 Act 后继承上下文，支持比较并恢复检查点。[Plan 与 Act](https://docs.cline.bot/core-workflows/plan-and-act) · [检查点](https://docs.cline.bot/core-workflows/checkpoints) | ask 只决定遇到写操作时是否询问。增加真正只读的规划阶段，计划获认可后单独授权执行（N01） |
| OpenCode | 通过 AGENTS.md 注入项目约定，支持发现本地模型，以及本地和远程 MCP 配置。[项目指令](https://opencode.ai/docs/instructions/) · [模型](https://opencode.ai/docs/models/) · [MCP](https://opencode.ai/docs/mcp-servers/) | 利用现有自定义端点增加本地连接向导，显示能力验证结果。仓库说明只作为上下文。MCP 优先 stdio（N03、N04、M3-001/002） |
| Qwen Code | 提供可选可信目录，项目 MCP 与 hooks 首次出现或变更时有审批机制，另有检查点和技能。目录信任功能默认关闭，部分授权模式有例外。[可信目录](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/trusted-folders/) · [检查点](https://qwenlm.github.io/qwen-code-docs/en/users/features/checkpointing/) · [技能](https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/) | 区分“用户打开目录”和“同意执行该目录的配置”。配置变化后重新确认命令和权限（N03、M3-002、N05） |
| goose | 可在桌面与 CLI 使用扩展，把目标、参数、指令与工具选择保存成可重复流程，支持本地模型。[扩展](https://goose-docs.ai/docs/getting-started/using-extensions/) · [Recipes](https://goose-docs.ai/docs/guides/recipes/session-recipes/) · [模型配置](https://goose-docs.ai/docs/getting-started/providers/) | 复用 AgentDefinition，先提供“审阅仓库”“整理资料”等可检查模板。扩展安装另走授权和隔离（N04、N05、M3-003～005） |
| Google Antigravity | 按工作区续聊、分支、压缩对话，并用 Walkthrough 展示修改与验证结果。[会话管理](https://antigravity.google/docs/cli/conversations/) · [结果说明](https://antigravity.google/docs/walkthrough/) | 用户应能追问“刚才改了什么、哪些没验证”，从结论回到对应文件、命令和产物（R08、R09、R11、N07） |
| Grok Build（Cursor 文档入口现跳转至此） | 开工前澄清需求并允许编辑计划，浏览器工具可验证应用、查看控制台和网络信息。[计划](https://docs.grok.com/build/agents-window/agent/plan-mode) · [浏览器](https://docs.grok.com/build/agents-window/agent/tools/browser) | 先补用户澄清和可编辑计划。浏览器仅在域名授权、会话隔离、产物脱敏落实后试点（N01、N08） |
| GitHub Copilot | 从 Issue 或对话进入计划、修改、PR 评审，并能自动执行重复的仓库工作。[GitHub 官方概览](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) | 优先生成可复制的本地变更说明、验收记录和 PR 草稿。外部写入保留显式确认，避免依赖云端后端（N06、N07） |
| Claude Cowork | 项目聚合文件、指令与记忆，支持本地文件、可编辑的办公交付物与云端定时任务。[官方指南](https://support.claude.com/en/articles/13345190-get-started-with-claude-cowork) | 除代码任务外，优先验证“整理目录并生成可查看的报告”。先做本地产物和待审批通知，区分本机运行与关机后仍可工作的云执行（R11、N05、N06） |

### 3.1 哪些差距值得尽快补齐

1. **跨任务的连续性。** 用户切换模型或重启后应能接着处理同一项目。先做显式会话续聊、摘要、文件引用与删除，再讨论默认长期记忆。这样既减少重复说明，也便于控制发给不同厂商的数据。
2. **修改可以预审、验证和撤回。** “审批了哪些动作”“现在文件是什么状态”“能否恢复我自己的编辑”是三个问题。把只读计划、版本校验、结果 Diff、验证证据与选择性撤回作为同一使用流程设计，避免把运行状态恢复误当成文件恢复。
3. **明确告诉用户哪些能力可用。** 多厂商、双语、共用 Runtime、SQLite 审计是已有基础。把“端点 × 模型 × 协议 × 工具验证时间”展示出来，能比继续增加静态模型名更直接地减少失败。离线演示与真实本地推理分别标注。
4. **先让扩展有受控入口。** M3 的本地 MCP 路线值得保留。优先跑通一个真实 Server 的发现、授权、调用、取消和停用，再做更多扩展类型。若支持一键添加，应在执行前展示完整命令和参数并取得同意。[MCP 安全实践](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) · [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector)
5. **延后重投入功能。** 完整插件市场、团队云端、无人值守跨设备任务和任意并行写入目前对核心问题帮助有限。后续只读子任务可先用相同任务集对比单 Agent 的质量、延迟和总成本，再决定推广范围。

## 4. 发布证据与可复核结果

### 4.1 本次执行了什么

本机为 macOS 27.2.1 Apple Silicon，临时目录从 `git archive HEAD` 提取，Node.js 22.24.0、pnpm 11.22.0、Electron 45.2.3。使用临时工作区、测试数据库、隔离的 Electron 数据目录和模拟 Provider。未读取用户模型密钥，未执行真实付费推理，未向远端发布。以下结果以未改代码的副本为准，另列诊断实验。

| 检查 | 结果 | 解读 |
| --- | --- | --- |
| [Windows CI #1](https://github.com/wilmer-ai/joymind/actions/runs/42975886290/job/130374740148) | 失败 | 日志显示安装通过，lint 报 1,047 个错误，类型检查、测试、构建、E2E 和 eval 全部跳过。该记录对应本次提交 |
| 干净副本按 [CI 顺序](../.github/workflows/ci.yml#L7-L21) 执行 | 安装通过，lint 同样报 1,047 个错误。继续单独执行 typecheck 报 TS2307 | [内部包导出](../packages/core/package.json#L1-L6) 指向 dist 中的声明文件。干净目录尚未生成这些文件，触发大量类型解析连锁错误 |
| `pnpm build` 后重跑 `pnpm lint` 和 `pnpm typecheck` | 三项均通过 | 建议先生成依赖声明或调整构建顺序。无需全局关闭类型安全规则 |
| `pnpm test` | 失败，已执行的 Vitest 用例 99 过、2 败 | 失败均在 [menu.test.ts](../packages/desktop/src/menu.test.ts#L6-L26)，[macOS 多出应用菜单](../packages/desktop/src/menu.ts#L67-L69)。递归任务中断，独立运行 E2E |
| `pnpm test:e2e` | Electron 二进制就绪后完整重跑，4 过、2 败 | [桌面设置](../packages/e2e/tests/desktop.spec.ts#L94-L98) 固定菜单列表，[权限测试](../packages/e2e/tests/permissions.spec.ts#L39-L46) 固定第一个菜单为 File。CLI、桌面审批写入及共享历史通过 |
| 补充类型检查 | E2E 包单独执行 tsc 报 8 处，evals 通过 | 两个包未设 typecheck 脚本，根命令的 `--if-present` 会跳过。错误集中于环境变量、可空输出流、可选属性 |
| `pnpm eval` | 1/1 通过 | 唯一任务用 Scripted 发起并自动批准一次实际写入。无法据此推算通用成功率，也未验证 [P0 评测集至少 80%](../SPEC.md#14-成功指标) |
| `pnpm dist` 与包内冒烟 | macOS arm64 解包应用构建通过，指定其可执行文件运行审批写入 1/1 通过 | 关闭签名身份自动发现，仅验证本地解包应用。尚未验证 Windows 安装、签名、公证、升级回退或 Linux |

**菜单对照实验**　仅在临时副本调整三个测试文件，使断言包含 macOS 应用菜单，并按标签查找 File。桌面单测 10/10、E2E 6/6 通过。随后还原临时测试，项目中的原断言未变。该结果说明应修正平台假设，不能记作当前分支全绿。

建议复核时从全新目录开始，记录四个独立阶段的退出状态。下列顺序用于复现首次检查与构建后检查的差别。

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck

pnpm build
pnpm lint
pnpm typecheck

pnpm test
pnpm test:e2e
pnpm eval

pnpm --filter @joymind/e2e exec tsc --noEmit -p tsconfig.json
pnpm --filter @joymind/evals exec tsc --noEmit -p tsconfig.json
```

### 4.2 SPEC §23.2 九项发布门槛

| 条件 | 当前证据 | 还缺什么 |
| --- | --- | --- |
| 1. 创建 Workspace 和 Session | Store 和启动路径能创建，桌面可选目录 | 验证重复进入同一目录、选择会话和续聊，见 R09 |
| 2. 两个 Adapter 流式对话 | 两类协议均有本地自动化 | 真实兼容端点和独立 Messages 端点的任务记录，见 R14 |
| 3. 工具修改真实工作区 | CLI、桌面源码及 macOS 解包版均验证过脚本驱动写入 | 真实模型驱动的修改和验证，见 R14 |
| 4. 未审批不写入 | 默认 ask 未批准不落盘，auto 和 autonomous 有专门语义 | 按模式区分授权路径，补过期、文件变化、拒绝、并发和高风险覆盖，见 R04–R05 |
| 5. Diff、终端输出和错误可看 | 写前 Diff 可看，截断和失败输出有丢失 | 端到端流式输出、完整受限产物、错误及退出码，见 R11 |
| 6. 暂停、恢复、取消和重启 | 有运行时测试，副作用未知拒绝自动重放 | 补双实例、真实进程中断、待审批恢复和终止确认，见 R07 |
| 7. 桌面与 CLI 共享数据 | 复用 Runtime，桌面可读 Runtime 预置历史 | 验证实际安装包和 CLI 双向写读，区分“能读历史”与“能控制活跃 Run”，见 R07、R17 |
| 8. 数据库升级保留历史 | 模拟旧库迁移通过 | 真实旧版本样本、备份还原、失败和降级保护，见 R16 |
| 9. 自动化、类型及构建通过 | 当前 Windows CI 失败，macOS 原测试失败 | 干净 CI、显式类型检查、测试全绿并关联版本，见 R01、R18 |

完整 P0 还需遵守 [SPEC §29](../SPEC.md#29-规范完成定义) 的真实 Provider、平台披露和文档一致性要求。建议把本节作为发布记录的起点，逐行补上提交、平台、模型、数据样本、命令、结果与脱敏证据。具体拆分见[优先任务清单](./agent-backlog-2026-12-28.md)。
