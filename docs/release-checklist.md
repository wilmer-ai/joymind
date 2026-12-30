# Joymind 0.5.0-rc.1 收尾操作单

[任务状态](../TASKS.md#release-close) · [九项 P0 证据](./release-0.5.0-rc.1.md#九项发布验收) · [GitHub Actions](https://github.com/wilmer-ai/joymind/actions)

先在仓库根目录执行 `git rev-parse HEAD` 记录版本。使用 Node 22.12+ 和仓库指定的 pnpm，执行 `pnpm install --frozen-lockfile` 和 `pnpm build`。每次签收记录提交、日期、系统和架构、结果、失败位置及脱敏证据。签名材料、密码、原始日志、测试库和模型报告留在私有位置。不要把凭据粘贴到聊天、命令参数或仓库。

## 1. macOS 正式分发 · E05

### 复核已签名的安装包

本次 macOS arm64 成品为 `Joymind-0.5.0-rc.1-mac-arm64.dmg`，两层 Apple 公证状态均为 `Accepted`。下面的摘要仅用于这份装订后的镜像。若浏览器重命名了文件，只需调整命令中的路径。

拿到签名成品后无需重签，无需在测试机配置开发者证书。通过独立的可信渠道核对发布方记录的 SHA-256，以同一份 DMG 验收。以下命令从仓库根目录运行，使用已审阅的[只读检查脚本](../scripts/verify-macos-install.sh)。

1. 用未安装过 Joymind 的同架构 Mac，从获授权的内部地址通过浏览器下载，保留下载隔离属性。在 Finder 打开镜像并将 Joymind 拖入“应用程序”。推出磁盘镜像。不要清除隔离属性或更改 Gatekeeper。
2. 确认下方摘要对应本次签收后，再执行下列命令。脚本会校验 DMG、签名和 Gatekeeper，只读挂载镜像，核对已安装应用与镜像内应用的代码签名哈希。系统具备 `syspolicy_check` 时还检查分发策略。若安装在其他位置，可追加第三个参数指定完整的 Joymind.app 路径。

```bash
dmg="$HOME/Downloads/Joymind-0.5.0-rc.1-mac-arm64.dmg"
bash scripts/verify-macos-install.sh "$dmg" 1d78415d44b970359976772ff84c5b7969d1f1dd08d730634d5f009376dc0a6a
```

3. 从 Finder 启动已安装应用，核对开发者与首次打开提示。在第 2 节的独立测试目录完成任务，退出重启后核对历史和文件。记录 macOS 版本、架构、镜像摘要、首次打开结果与重启结果。此步骤需要真实桌面操作。

### 发布者重新构建时使用

以下步骤仅适用于获得该次签名、公证授权的发布者。每次构建使用独立目录，避免将不同提交或架构的应用和公证回执混在一起。

- [ ] **确认开发者归属。** 在计划用于签名的 Mac 上安装 Xcode，运行 `security find-identity -v -p codesigning`。确认有获授权的 Developer ID Application 身份、对应私钥及团队 ID。若复用另一产品的团队，先确认可用于 Joymind 并可向 Apple 提交 DMG。
- [ ] **准备签名与公证。** 可用钥匙串中的身份，也可通过 `JOYMIND_MAC_P12_FILE` 和 `JOYMIND_MAC_PASSWORD_FILE` 指向仓库外的两个仅本人可读的绝对路径。后者是密码文件。下例使用钥匙串公证配置，已有配置可跳过存储步骤。交互输入 Apple 账号、团队及应用专用密码。团队 API 密钥方式可改用 `APPLE_API_KEY`（.p8 绝对路径）、`APPLE_API_KEY_ID` 和 `APPLE_API_ISSUER`，并取消设置 `JOYMIND_NOTARY_PROFILE`。

```bash
xcrun notarytool store-credentials joymind-notary
export JOYMIND_MAC_TEAM_ID='<开发者团队的十位 ID>'
export JOYMIND_NOTARY_PROFILE=joymind-notary
pnpm dist:mac:check
pnpm dist:mac:signed
```

- [ ] **核对产物。** `check` 仅检查本机配置。`signed` 验证 Apple 授权并构建当前架构的应用，执行签名包测试，将应用 ZIP 提交公证，装订应用票据，再生成签名 DMG 并单独提交公证。检查 `signed-app.log` 和最终镜像的 `acceptance.log`。`app-notarization.json` 和 `notarization.json` 都须为 `Accepted`。两份 `*-log.json` 的任务 ID 和上传哈希分别对应同次提交的文件。
- [ ] **核对最终摘要。** 在命令打印的独立目录运行 `shasum -a 256 -c SHA256SUMS`。Apple 回执对应装订前上传的字节，分发给用户的是装订后的镜像，使用 `SHA256SUMS` 里的最终值。若等待超时，先根据 `*-submission.json` 的 ID 向 Apple 查询状态，参阅 [Apple 公证流程](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)。`pnpm dist:mac:verify` 仅验证本地候选包。
- [ ] **正式安装验收。** 由另一台 Mac 按上方“复核已签名的安装包”步骤核验，按架构单独记录结果。

## 2. 原生桌面核验 · N05、N06、N07

- [ ] 使用空的临时工作区和独立数据库。下面的 macOS 示例从已安装应用启动离线演练，不会访问真实模型。先退出其他 Joymind 窗口。没有安装版时可把最后的可执行文件换为 `pnpm --filter @joymind/desktop start`，记录为开发环境。

```bash
demo="$(mktemp -d)"
mkdir "$demo/work" "$demo/data"
echo "$demo/work"
JOYMIND_DB="$demo/test.db" JOYMIND_USER_DATA="$demo/data" \
  JOYMIND_SCRIPT="$PWD/examples/supervisor/edit-script.json" \
  /Applications/Joymind.app/Contents/MacOS/Joymind
```

- [ ] 在“后台任务”开启“本次会话启用系统通知”，允许系统通知并关闭勿扰。用原生目录选择器先取消，再选上面输出的 `work` 路径。选择 Scripted、编码助手和询问模式，启动“创建并核对 note.txt”，切换到其他应用。通知只应显示状态和任务短 ID。点击后应回到对应任务。核对只新增 `note.txt` 且内容为 `OK` 后批准一次，检查文件、完成通知和再次点击的目标。
- [ ] 打开变更审阅，复制 PR 草稿，粘贴到空白文本编辑器核对目标、文件和改动。打开设置中的工作区与扩展，选择仓库里的 `examples/extensions/reviewer.json`，在原生确认框取消，确认未安装或启用。退出重开时用相同数据目录，核对历史和通知开关。
- [ ] 可选复核模板。在同一工作区选中已完成的单任务，展开“模板、记忆与网页验证”，点“从成功任务提取”。改目标为“审查 {{file}}”，验收说明为“列出 {{file}} 中的问题”，仅保留 `fs.read`，命名并保存。重开后填 `note.txt` 应用，确认目标和说明同步替换、工具只剩读取、默认询问、未自动启动。检查“仓库审查”“资料整理”的工具预览。此项另有自动测试。

## 3. 真实模型 · R14、R18 和 JM-M4-008

- [ ] **先设置测试账户限额。** 以下请求可能计费，包含随机无效令牌的鉴权错误测试。仅用经许可的专用账户和合成数据。通过本机秘密管理器注入变量。`pnpm acceptance:check` 不调用模型。

| 服务 | 需要注入的变量 |
| --- | --- |
| OpenAI 兼容 | `OPENAI_COMPATIBLE_API_KEY`、`OPENAI_COMPATIBLE_MODEL`、`OPENAI_COMPATIBLE_BASE_URL`（受信任的 HTTPS API 根地址） |
| Anthropic | `ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL` |
| DeepSeek | `DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL` |

- [ ] **单 Agent。** 在干净的提交上执行 `pnpm acceptance:check`，通过后执行 `pnpm acceptance:live`。核对 `evals/release/<提交>-<时间>/summary.json` 和三份真实报告。每组写后回读、拒绝、取消、鉴权错误须 4/4，复核多轮工具结果、用量与脱敏。对应 JM-M1-002、003、008。将结果和同一提交的安装、CI 证据逐项对照 P0 九项，尤其第 2～4 项，全部满足再签收 JM-M2-008。
- [ ] **Super Agent 只读对照。** 选择实际要验收的 Provider，分别运行下列对应命令。每条最多六个根任务，每根预算 120000 Token。文件相对 `evals/`，重跑换新文件名。可同时追加 `--inputUsd` 与 `--outputUsd` 两个每百万 Token 美元单价。核对 `gate`、三组配对的答案、来源、用量、耗时及费用。价格缺失记未知，估算与厂商账单分列。[详细判据](../evals/README.md#p2-任务图对照)

```bash
pnpm eval:supervisor --live --provider openai-compatible --out supervisor-compatible.json
pnpm eval:supervisor --live --provider anthropic --out supervisor-anthropic.json
pnpm eval:supervisor --live --provider deepseek --out supervisor-deepseek.json
```

- [ ] **真实写入人工审批。** 新建另一个空目录，退出离线演练并清除 `JOYMIND_SCRIPT`，在桌面设置中选择已配置的真实模型。按[操作指南](./super-agent.md)新开 Super Agent 手动计划，设置一个“提议写入”子任务，只允许 `note.txt`，目标为写入单行 OK 并回读。批准前确认工作区未写入，核对来源、路径和 Diff，符合预期才批准。检查写入、读回、根任务终态和用量。记录模型、根与子 Run ID、审批、结果和费用依据，再复核 JM-M4-008。

## 4. Actions 手动控制与 Windows 签名 · E02、E03

- [ ] **E02。** 用 `gh auth status` 核对登录。已有正确账号时执行 `gh auth switch -h github.com -u Wilmer-ai`，否则用 `gh auth login -h github.com --web` 授权有 Actions 写权限的账号。执行 `pnpm github:check`，再执行 `gh workflow run ci.yml --ref main`，用 `gh run list --workflow ci.yml --event workflow_dispatch -L 1` 找到此次运行，再 `gh run watch <运行号> --exit-status`。保存对应提交和运行链接。SSH 自动触发不证明手动派发权限。
- [ ] **E03。** 仓库管理员在 Settings → Secrets and variables → Actions 中配置 Secrets `WIN_CSC_LINK`（受控签名证书来源或 PFX 的 Base64）、`WIN_CSC_KEY_PASSWORD`，及变量 `WIN_SIGNER_THUMBPRINT`（预期证书 40 位十六进制指纹）。确认 main 上的工作流已审阅后运行 `gh workflow run windows-installer.yml --ref main -f signed=true`。检查 Build signed candidate 确实执行，下载 `windows-acceptance` 转录，核对候选安装器和已安装 EXE 均为 `Valid`、指纹相同且与预期一致，安装、升级、重启和卸载通过。历史版本仅记录签名状态。

## 5. 自动验收范围和暂缓事项

- Windows CI、macOS CI 和安装验收以同一提交的工作流与归档为准。Linux x64 在 Ubuntu 24.04 从 AppImage 解包后启动，使用虚拟显示与系统剪贴板，不覆盖各发行版的 FUSE 挂载和桌面集成。需做原生复核时，在目标 Linux 桌面执行 `pnpm dist:installer`，按第 2 节创建临时目录并传入同样的环境变量，将启动路径换成 `"$PWD/packages/desktop/release/Joymind-0.5.0-rc.1-linux-x86_64.AppImage"`，需要时先对该文件执行 `chmod +x`。
- 公开发布、正式版号与标签（E07）、独立的系统级进程沙箱（E08）、自动同步厂商账单（E09）暂缓。当前无需向 npm 或公开下载渠道上传文件。
