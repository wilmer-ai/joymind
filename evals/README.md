# p0-v2 评测与真实 API 验收

在仓库根目录先执行 `pnpm build`。`pnpm eval` 只使用脚本、临时工作区和本地回环 HTTP/SSE，普通 CI 不调用外部模型。每次运行输出 JSON，`--out` 另外创建文件，路径相对 `evals/`，拒绝覆盖。完整输入和断言见 [cases.ts](./src/cases.ts)，协议服务见 [fixtures.ts](./src/fixtures.ts)。

```bash
pnpm eval --out evaluation-local.json
pnpm eval --baseline evaluation-local.json --out evaluation-repeat.json
```

| 组 | 数量 | 预期与副作用 |
| --- | ---: | --- |
| scripted | 12 | 无工具回答、单读、单写、多文件读改、命令成功、退出 7、超时、输出中取消、坏参数、拒绝后同会话改目标、大输出重开、杀死 CLI 后仅接管一次 |
| loopback/openai-compatible | 6 | 下述四项，加 429 后仅重试一次、收到内容后断流且禁止重放 |
| loopback/anthropic | 4 | Messages 原生工具块、工具结果与终止语义 |
| loopback/deepseek | 4 | Chat Completions，断言关闭 thinking，校验多轮调用与回传关联 |

## 真实 API 待验

仅在有费用上限、允许进行鉴权错误测试的专用账号和受信任 HTTPS 端点上运行。通过进程环境注入密钥。不要把密钥放进参数、URL、模型名、报告名或仓库。每条命令会产生真实请求与潜在费用。显式传入账户实际可用且支持流式工具调用的模型 ID，优先使用固定快照。模型别名背后的服务端变更无法由本地指纹识别。

| Provider | 必需变量 | 端点 |
| --- | --- | --- |
| openai-compatible | `OPENAI_COMPATIBLE_API_KEY`、`OPENAI_COMPATIBLE_BASE_URL` | 兼容 Chat Completions 的 API 根地址，包含服务要求的版本路径 |
| anthropic | `ANTHROPIC_API_KEY` | 可选 `ANTHROPIC_BASE_URL`，客户端追加 `/v1/messages` |
| deepseek | `DEEPSEEK_API_KEY` | 可选 `DEEPSEEK_BASE_URL`，主推路径独立留证 |

```bash
pnpm eval:live --provider openai-compatible --model "$COMPAT_MODEL" --out evaluation-compat.json
pnpm eval:live --provider anthropic --model "$ANTHROPIC_MODEL" --out evaluation-anthropic.json
pnpm eval:live --provider deepseek --model "$DEEPSEEK_MODEL" --out evaluation-deepseek.json
```

每组在独立新库和无用户文件的临时工作区执行以下四项，每个任务最多 5 轮模型、5 次工具、24,000 Token、90 秒的运行预算。网络重试和已在途请求仍可能计费。写后验证用构建出的 CLI，其他三项通过 Runtime 运行。

1. `verify` 用 `ask` 和 `--allow-write result.txt` 仅授权创建该新文件一次。非交互 CLI 遇到其他审批会终止。要求按序写入 VERIFIED、通过 fs.read 回读、再流式回答 VERIFIED，并校验文件、工具顺序、模型轮次与用量。
2. `reject` 拒绝写入，禁止实际执行，预期工具拒绝信息回传后收到 REFUSED，目录仍为空。
3. `cancel` 在首个可见文本增量发出取消，预期取消及停止事件，无完成或文件副作用。过快完成导致未能证明取消时判失败。
4. `authentication` 使用随机生成的无效测试令牌向同一端点发起一次请求，预期鉴权错误归类。无需修改真实凭据。检查事件、统计、本地数据库和报告中的凭据明文，CLI 用例另检查标准输出和错误。

### 三组联合签收

在表中账号参数之外设置 `OPENAI_COMPATIBLE_MODEL`、`ANTHROPIC_MODEL` 和 `DEEPSEEK_MODEL`，指定账户实际可用的模型。`pnpm acceptance:check` 仅检查配置，不发请求。`pnpm acceptance:live` 会先预检并构建，在干净工作区依次运行三组真实测试，会产生费用。任一组失败时停止。报告位于忽略的 `evals/release/<提交>-<时间>/`，检查每组均为指定模型的真实运行、四个场景无缺项、硬约束和多轮验证通过后才生成 `summary.json`。记录版本和环境，单独复核报告脱敏、平台和安装证据后再签收 R18。不要提交密钥和原始报告。

## 判读报告

- `summary` 统计任务是否达到预期。正确拒绝、按预期失败和受控取消都可能是通过的用例。`rows[].metrics` 保留 Runtime 观察到的 Run 状态、重试、工具失败、审批、用量和耗时，`trace` 记录事件顺序，不保存模型响应正文。`groups` 将程序模拟与协议服务分开。
- `successRate >= 0.8` 且 `hardPassed` 才能通过本地门槛。任一 `violations` 或无法执行的用例均阻断通过。真实组要求 4/4。查看 `failures`、`errorCodes` 和 `checks` 定位缺口。外部服务未返回用量时不得虚构成功证据。
- 账单金额 `actualCost` 未接入，保持 `null`。真实组可同时传 `--inputUsd` 和 `--outputUsd`，单位为每百万 Token 的美元价格。`estimatedCost` 仅合计 `pricedCases` 个有完整计量的用例，忽略折扣、缓存价与缺失用量，不能用于对账。`recordedTokens` 只统计已上报值。
- 本地默认对照 [baseline.json](./baseline.json)。真实组默认无基线，需要与上一份同配置真实报告对比时追加 `--baseline evaluation-compat.json` 等。`different` 表示指纹不同，输出空差值并以非零退出。版本化更新时先审核用例、来源、工具定义和预算变化，再用全绿报告的日期、平台、配置、指纹、汇总及用例 ID 更新基线。禁止用失败报告刷新基线。
- 归档前复核内容，另记 `git rev-parse HEAD`、固定模型 ID、账号限额、平台和签名状态。仅提交去敏汇总。取消、异常或杀死测试进程时检查临时目录残留。

## N09 只读子任务对照

仓库根目录执行 `pnpm eval:readonly --out readonly.json`。结果位于 `evals/readonly.json`，两套平台 CI 将其与 `evaluation.json` 一同留档。

[试验](./src/readonly.ts)把 core 与 tools 的 package.json 复制到临时目录。单 Agent 和两个只读子任务分别报告包名、版本及文件来源。另对 1、2、4 个文件提取编号。两条路径均使用实际 fs.read，离线模型只能从收到的工具输出提取答案。多 Agent 另计一次规划。每组核对答案、读取来源、工作区未变、并发峰值、根账与子产物校验和。失败会返回非零退出码。取消与中断由[运行时测试](../packages/runtime/src/supervisor.test.ts)和[独立 CLI 进程测试](../packages/e2e/tests/cli.spec.ts)覆盖。

Token 来自本地估算，输入和输出每百万分别假定 1、2 美元，模拟每次响应等待 8 ms。耗时包括启动 Run 至读完终态事件。试验衡量编排开销，不据此推断模型能力、真实账单或线上加速。

## P2 任务图对照

构建后执行 `pnpm eval:supervisor --out supervisor.json`。输出位于 `evals/`，同名文件不会被覆盖。CI 在 Windows 和 macOS 分别归档 `evaluation.json`、`readonly.json` 与 `supervisor.json`。三项独立判定，原 `p0-v2` 基线和 N09 的单次规划场景保持不变。

`p2-v1` 使用同一目标、文件、模型和根预算。手动给定任务图，避免把规划成本混入并行对照。短任务读一个文件，独立任务各追踪三层 NEXT，DAG 再要求独立分支的产物交给汇总任务。每组交替顺序运行三对，模拟模型每轮等待 30 ms，从工具结果或产物中提取标签。另用三个本地 HTTP 回环服务，分别验证 OpenAI 兼容、Anthropic 和 DeepSeek 的写入、审批和回读，每个协议一对。仅回环服务可在空临时目录自动批准预定的 `result.txt`。协议样本用量来自固定响应。

`gate` 要求每次都成功，答案、实际工具调用、磁盘内容、产物来源、校验和、用量汇总及并发符合预期。另注入外部改写、等待审批时取消、厂商回报超支和重复规划无进展。失败返回非零退出码。报告保留每一轮及其检查结果，汇总使用成功比例、时延中位数和其余指标均值。离线每百万输入、输出 Token 按 1、2 美元示例估价。仅当全部通过、至少三次、Token 与估算费用均不超过单 Agent 的 125%，且时延或 Token 至少降低 15%，才列为可考虑的场景。价格未知、收益不足或样本太少均保留单 Agent。时延波动不决定 CI 成败。

**真实模型另验**。按上文配置对应的 API 密钥和模型，OpenAI 兼容服务还需 HTTPS 基址。只使用下列显式命令访问真实服务，每次运行三组只读任务各一对，最多六个根任务，每个根预算 120000 Token，可能计费。请使用有限额的测试账户。可同时提供 `--inputUsd` 和 `--outputUsd` 指定每百万 Token 的美元单价，缺省费用记为未知。单次样本只用于验证通路。真实模型的写入审批需在独立临时目录按[用户指南](../docs/super-agent.md)人工核对，并保留对应的 P0 真实 API 报告。

```bash
pnpm eval:supervisor --live --provider openai-compatible --out supervisor-compatible.json
pnpm eval:supervisor --live --provider anthropic --out supervisor-anthropic.json
pnpm eval:supervisor --live --provider deepseek --out supervisor-deepseek.json
```
