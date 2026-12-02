# 沙箱作为产品特色：边界卡、边界回执、本机证明

这份方案回答一个问题：沙箱怎么从“基建”变成房间里的**可见承诺**——这才是“坚强的后盾”该有的样子。原则只有一条：优秀的设计服务于项目；优秀的部分才用，其余自己做，只借思想。

## 一、三个用户能感知的时刻

| 时刻 | 用户看到什么 | 背后的事实 |
| --- | --- | --- |
| 开跑前：**边界卡** | 这一步能碰什么：只写这个包、能读仓库、不出网、工具就这几样；本机缺哪条保证写清楚。一屏一个决定：开始。 | `grant` + 平台从计划推出的需求 + 能力事实 |
| 交付时：**边界回执** | 跑在什么边界里、中途被边界挡过什么、哪条保证是降级的。用户看到的不是“我们很安全”，而是“它试过读别人的副本，被挡住了”。 | 回合 `grant`、拒绝事件、能力差距 |
| 任何时候：**本机证明** | “检查这台机器的沙箱”：逐条显示 `granted/degraded/unsupported`。沙箱立不起来时工作室本来就拒绝建房，现在能看见为什么。 | 能力报告与基准 |

**越界即事实**：拒绝事件进时间线；超出范围的动作走已有的 `request_scope` 当场申请。边界不是墙，是会说“不”并给下一步的墙。

## 二、架构：一套 policy 是我们的，后端可替换

1. **统一 policy 是租约**（`TurnInputs` / `TurnSandbox`），不是厂商 schema。它只描述语义：可写根、读拒绝、读放行、代理出网与回环端口、设备、剪贴板、配额。
2. **后端是编译器**：macOS 用我们自己的 Seatbelt 规则；Windows/Linux 各自实现（MXC 的 ProcessContainer 是 Windows 候选）。换后端不改契约、驱动、执行器。
3. **能力由探针定义**：`base-rs/sandbox-capabilities.json` 只定义“哪组探针组成哪条能力”，期望值仍在基准里；三态由基准结果算出，落成 `sandbox-capability.json`。
4. **三态与失败关闭**：`granted`（探针全过）、`degraded`（能做但弱，写明弱在哪条）、`unsupported`（做不到）。房间依赖的硬保证 `unsupported` → 不开回合，不静默降级。
5. **事实可缓存，不每回合跑**：安装/首次启动、升级或切换后端时跑一次基准并落盘；运行时经 `LODGE_CAPABILITY_FILE` 只读。打包版的首次启动自己跑（把同一套探针和假引擎随包带上），开发态用 `npm run sandbox:capabilities`。回合 `grant` 带 `backend`、`capabilities.gaps` 与探针报告的指纹。
6. **复现包**：canonical policy hash（哈希我们的策略，不哈希厂商 JSON）、后端与 schema 版本、探针套件版本与结果、`os_build`、输出哈希、rerun 命令。边界事实随 `grant` 落进交付证据，产品把它压成一份可下载的 JSON。

## 三、实现现状（2026-12-01）

- **回环必须同时放行 IPv4 和 IPv6**：Seatbelt 的 `(remote ip "localhost:PORT")` 只匹配 IPv6；真房第一次 hello-proof 里 codex 执行官直连 `127.0.0.1` 的出口代理被判越界，模型请求全被挡，回合挂到租约到期。现在每个本机端口渲染 `(remote tcp "localhost:PORT")`（对 IPv4、IPv6 和 v4-mapped 都匹配，真房验证过），单测锁住。基准也补了盲区：以前“代理答 403”和“沙箱拦了代理”都算 denied，现在直连必须是 EPERM、经代理必须是代理自己答 403，这样“出网只走代理”才真的被量到。
- **macOS 后端**：我们自己的 Seatbelt（规则见 `base-rs/src/sandbox/seatbelt.rs`）。`sandbox-exec` CLI 被 Apple 标弃用多年，但 Seatbelt 内核机制仍在，App Sandbox 底层就是它；对“本机跑任意 CLI 引擎”没有公开的轻量替代。Claude Code、Codex、MXC 的 macOS 后端都在用。弃用风险按“换后端”处理，不按“重写产品”处理。
- **MXC**：只作为 Windows 后端候选（ProcessContainer），macOS 上不再当默认执行路径。`LODGE_SANDBOX_BACKEND=mxc` 只在一个带 `mxc-sandbox` feature 的实验构建里可用（默认构建与打包都不带它，Linux 也不再默认落到它；没有后端就是 `none`，不假装有）；实验构建由 `check:base` 的 `cargo check --features mxc-sandbox --tests` 守住，不再静默腐烂。Windows 上线前必须在构建期移除 MXC 的强制遥测。
- **policy-only 已实测并否决**：MXC 自己的 policy 在 macOS 上 standard 34/38、strict 27/35；读隔离、`.git` 只读、回环端口、unix bind、配额都表达不了。
- **边界回执**：结果卡与下载的交付记录都带“运行限制：只写这个包 · 不出网 · N 项保护不完整”，缺项可展开；中途被边界挡过的动作也进回执（结果卡“中途被运行限制挡住 N 次”，交付记录“越界”一节），原话照抄，不重算。
- **边界卡与计划时核对**：已实现（`shared/round-boundary.js`、`server/crew/rooms/studio/runtime/apply-plan.js`、`ui/src/room/studio/boundary-card.js`）。方案落地时从计划推出每一步能写哪些文件，并把房间的读/出网与这台机器的保护检查（能力报告）一起存进轮次；界面在时间线最上方画一张边界卡（只写方案里的工作包 · 能读仓库 · 出网方式 · 本机保护状态），和回执读同一份事实。**报告明确说硬保证做不到时，方案不落地**，房间停在一条可读的原因上等人修机器；退回给规划师只会再撞一次，所以不走退回。**没检查过也不开跑**：`checked !== true` 同样停下并说清，不把“未知”当“没问题”。报告必须是这台机器的这个后端跑出来的：基座 health 只交出这一后端的报告或 null，产品不再各判一遍。
- **首次启动的基准**：已实现。打包版首启时由主进程跑随包带上的同一套探针（`build/capability` → `resources/app/base-rs`，假引擎有可执行位），结果写到 `userData/sandbox-capability.json`，基座经 `LODGE_CAPABILITY_FILE` 只读；没有报告（或后端不符时基座交 null）、**探针套件版本变了、应用升级过**才跑；刚跑过没成功会等 12 小时再试，不在每次启动刷屏。开发态仍用 `npm run sandbox:capabilities`（`base-rs/serve.mjs` 指向 `.data/sandbox-capability.json`）。打包布局用同一份脚本实测过：从 `app/base-rs` 起探针、`app/server` 取客户端，36/36 + 负对照 34/34 + 严格档 35/35 全绿并写出报告。
- **复现包**：已实现。回合 `grant` 带 `policyHash`（对语义边界做 SHA-256，不哈希渲染后的规则）、`osBuild`、探针报告的 `schema/version/hash/checked`；交付证据额外记每个交付文件的 `sha256`。**出网账随回执和包走**：每回合 `grant.sites` 是声明的网站清单，digest 的 `egress` 是实际去过的远程主机（按主机汇总、拒绝也记），复现包把两者并排，结果卡用一句话说清“这轮只连过……”。**指纹齐不齐写在包里**：读不到、超过 8 MB、超过 200 个上限的文件分别进 `outputsSkipped` / `outputsOmitted`，`outputsComplete` 直接回答“这份包是不是全的”。结果卡详情里的「下载复现包」给出一份 JSON：房间/轮次、机器事实、每一回合的边界指纹、输出哈希、在交付副本里重跑的命令。
- **权限等级**：已实现（`shared/trust-level.js`、`ui/src/room/studio/create.js`、`ui/src/room/permission-dialog.js`）。开房时只问一个“权限”：最稳 / 标准 / 放手，每个等级就是一组既有策略（默认标准 = 原来的默认）；权限对话框收成同一个等级选择，改过任意一项的房间以“自定义”打开，仍可逐项调整。等级不引入新语义，租约仍从同一组键推导——`server/crew/turn-lease.test.js` 断言等级与逐项设置得到同一份租约。
- **审批的等待有上界**：基座给每个回合记下墙上截止时刻，审批端点的等待取 `min(人的窗口, 回合剩余)`（至少 500ms 让端点回话）；回合落终态（结束、失败、取消）时，还在等这个回合回答的卡立刻按拒绝收口。引擎不会再为一个已经不在的回合等十分钟，也不会在验收的 5 分钟预算里被一张卡拖死。
- **出网清单**：已实现（`shared/egress-scope.js`、`server/crew/turn-lease.js`、`base-rs/src/egress.rs`）。房间等级把“能去哪些网站”物化成一份平台维护的清单（包源与代码托管；最稳 = 只连模型；验收员永远只连模型），随租约写进这一回合的 `lease.sites`。基座开局时记下，出口代理只认“模型主机 + 这份清单”：不在清单里的连接当场拒绝，并把拒绝作为事实写进时间线（`network-outbound host:port`），运行中不再逐条询问。边界卡从“只走代理”变成“能去 N 个开发网站”，展开列出具体主机。改清单是显式的边界编辑：拒绝旁边一个动作「允许这个网站并重试这一步」，写一句理由，网站进这间房的清单和边界历史（卡上能查“边界改过几次、为什么”），下一回合的租约才带上它。
- **本机证明**：已实现（`ui/src/room/sandbox-check-dialog.js`）。房间菜单「检查这台机器的沙箱」打开一张清单：严格档的每条保护逐条显示“有 / 有折扣 / 做不到”，并写清检查时间；数据就是基座 health 带出的同一份能力报告，和 `npm run sandbox:capabilities` 的产物同源。没有报告（或报告来自别的后端）就如实说“还没检查过”，不假装全绿。
- **越界事件的噪音边界**：真实引擎启动时会摸 `~/Library/Preferences`、`~/Library/Caches`、`$TMPDIR` 同级的系统缓存 `C`（Spotlight 的 `mds`）、卷根条目（`/.fseventsd`、`/mnt`）和 mDNS、元数据服务的 unix socket；这些是系统管道，不是用户的活数据，不进时间线。**写**这些位置仍然是真实越界，照报；用户数据、真实出网、进程执行照旧。网络目标的原始形态（`remote:*:64504`）也不直接上界面，措辞在 `shared/denial-copy.js` 里说成“连到端口 64504”。
- **文案归属**：基座只交事实（操作、路径、能力状态）；房间里的越界措辞在 `shared/denial-copy.js`，能力标签与“哪条是硬保证”在 `shared/capability-guarantees.js`，都由文案门禁覆盖。
- **越界事件**：已实现（`base-rs/src/sandbox/denial.rs`）。给这一回合的每条 deny 规则打标签，`/usr/bin/log stream` 读沙箱报告，就绪/收尾 marker 证明日志流在听、并保证收尾前读完；拒绝变成房间里一条带回合身份的事实。只留数据层面的越界（文件、网络、执行），引擎启动时的系统探测（mach、设备、locale 文件）不进时间线；去重、限 20 条，回合照常收尾。验证见 `base-rs/denial-capture.test.mjs`。

## 四、为什么这是更好的设计

- **特色有了形状**：别的 agent 产品说“我们沙箱隔离”；Lodge 能说“每一步你都能看见边界、看见越界、本机验证”。这是 30 秒内能感受到的差别。
- **后盾是产品本身**：agent 做得越多，用户越需要一个能审计、能停、能复跑的边界；这是“房间是一等本体”的延伸，不是外挂。
- **零新机制**：`grant`、能力报告、拒绝事件都已在产出；缺的是把它们放到用户面前。
- **多平台一致**：能力卡对每个平台一样，底层差异变成一行事实，用户不用理解 Seatbelt 还是 ProcessContainer。

## 五、借鉴与取舍

- **anthropics/sandbox-runtime（Claude Code 的沙箱）**：借显式最小名单（Mach、sysctl、IOKit 不给通配）、fail-closed、出口只走代理、按真实路径判拒绝；不借它的 runtime 当依赖。
- **Codex**：借平台分档（Seatbelt / Landlock+seccomp / Windows MXC）、边界跟回合走、审批挂回合；不借“把 MXC policy 当契约”。
- **Claude Code 的取舍**：每个动作都在边界里跑、出网问人是对的；但它默认 fail-open、越界只报错。我们反过来：默认 fail-closed，越界进时间线成为事实。
- **共同教训**：统一 API ≠ 统一安全，平台差距必须作为事实输出；能力三态就是这条教训的落地。

### MXC 逐项判断（优秀才用，不好就自己做，只借思想）

| MXC 的部分 | 判断 | 我们的做法 |
| --- | --- | --- |
| Windows `ProcessContainer`（AppContainer + Job） | **优秀，值得用** | Windows 后端优先接它；这是它真正替我们省掉的硬骨头。 |
| 生命周期 / `SpawnStdio::Inherit` / stdio 管道 | 有参考价值，我们的包装已稳定 | 可用可不用，不为它改驱动。 |
| `captureDenials` 的设计（打标 + `log stream` + marker） | **思想优秀，实现自己写** | 借思路：它和 `profileOverride` 互斥，而我们的 macOS 规则正是走 override；自己实现后实测标签能在统一日志里读到，marker 用来证明日志流已经在听、并保证收尾前读完。 |
| macOS 的 policy 表达力 | **不优秀** | 不用它当 macOS 策略（policy-only 实测 34/38、27/35）。 |
| Windows 强制遥测、preview 契约 | **不优秀，不能当地基** | 构建期移除遥测；契约永远是我们的租约。 |

## 六、实施顺序

| 阶段 | 状态 | 验证 |
| --- | --- | --- |
| 1. 边界回执 | **已做**：结果卡与交付记录显示运行限制与不完整项 | 单测覆盖 `grant` 透传与文案门禁 |
| 2. 越界事件 | **已做**：规则打标 + `log stream` + marker，拒绝进时间线；系统探测不进 | `base-rs/denial-capture.test.mjs`：真实拒绝出现一条归属本回合的事实，回合照常 completed |
| 3. 边界卡 + 计划时核对 | **已做**：从计划推边界；硬保证做不到、或这台机器没检查过时，都在计划阶段停下并说清；开工前的卡与回执同一份事实 | `shared/round-boundary.test.js`、`server/crew/rooms/studio/runtime/apply-plan.test.js`、`ui/src/room/studio/boundary-card.test.js` |
| 4. 信任等级 | **已做**：开房与权限对话框都收成 最稳 / 标准 / 放手；改过的房间以“自定义”打开 | `shared/trust-level.test.js`、`server/crew/turn-lease.test.js`、`ui/src/room/permission-dialog.test.js`、`ui/src/room/studio/create.test.js` |
| 5. 本机证明 | **已做**：房间菜单里的清单，逐条三态 + 检查时间；无报告时如实说没检查过 | `ui/src/room/sandbox-check-dialog.test.js`、`e2e/sandbox-check.spec.mjs` |
| 6. 复现包 | **已做**：边界指纹/系统版本/探针报告指纹/输出哈希（含跳过与超限）/重跑命令压成一份 JSON | `base-rs/src/sandbox/plan.rs` 单测、`shared/repro-bundle.test.js`、`server/crew/rooms/studio/runtime/result.test.js` |
| 7. 首次启动基准 | **已做**：打包版首启、升级、换套件版本时跑同一套探针并落盘 | `electron/capability-check.test.js`、`scripts/prepare-capability.mjs`、打包布局实测 |
| 8. 出网清单 | **已做**：等级 → 平台维护的网站清单；租约携带、代理按清单拒绝、拒绝进时间线；边界卡列出站点 | `shared/egress-scope.test.js`、`server/crew/turn-lease.test.js`、`base-rs/sandbox-bench.test.mjs`、`base-rs/src/egress.rs` 单测、`ui/src/room/studio/boundary-card.test.js` |

每步用现有门禁验收：`npm run check:sandbox`、`check:base`、`npm test`、`check:acceptance`。阶段内不新增沙箱机制，只把已有事实放到用户面前。

## 七、代价、风险与改选条件

- **代价**：拒绝捕获要维护打标与日志读取；交付重放只重跑检查、不重跑整轮，会增加交付时间。
- **风险**：拒绝捕获可能漏报（日志里认不出标签时安静跳过，不假装捕获）；计划推导可能不准（退回“按角色默认 + 运行时发现”）。
- **改选条件**：真实用户只跑玩具任务、不关心本机安全，这套就是过度设计——但那和“把真活交给本机 agent”的前提相反；Apple 移除 Seatbelt，换容器/microVM；MXC 的 macOS 能力补齐并通过全部基准，可重新考虑它。

## 八、设计到此为止，下一步是证据

三个用户能感知的时刻——开房、开跑、交付——都已有对应设计。剩下决定产品成色的不是设计，是**一次真实交付**：它在当前执行路径下能不能交回、边界回执里有没有真话。如果那次交付暴露出设计没覆盖的约束（多用户、远端、合规证明），那才是下一轮设计的起点。

## 九、不做的

- 不把“我们用了 MXC / Seatbelt”写进界面——用户不关心实现。
- 不做单独的沙箱设置页——边界属于每一步，不属于设置。
- 不让用户手工配置能力——平台推导，人来否决。
- 现在不做语义 IR 重构——不改变用户能看到的东西；等第二个后端真上机、痛感出现时再做。

## 十、一句话

**沙箱的特色不是“隔离更强”，是“每一步的边界都看得见、越界有事实、交付能重放”。** 架构保证这套承诺不被厂商 schema、单个平台或一次 preview 绑走。
