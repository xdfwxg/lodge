# Lodge · 架构

> 本文回答：服务端怎么分层、数据真相在哪、交接和门禁怎么走、边界靠什么固定。
> 通用判断与**原则总表**见 [Lodge.md](../Lodge.md#原则总表)，界面规则见 [design.md](design.md)，运行与运维见 [operations.md](operations.md)。

## 形态

- 服务端 Node 24，ESM，无框架；UI React 19，`createElement`，Vite；桌面 Electron 壳，macOS 发 ad-hoc 签名 zip。
- 工作室按职责分四个子目录：`rooms/studio/acceptance/`（验收与判定：acceptance、gates、review + 六条 checks）、`plan/`（规划与阶段：apply-plan、stage、progress）、`delivery/`（交付与交接：proof-runner、integration、handoff、write-boundary）、`runtime/`（运行时编排：turn-capture、planner-turn、worker-result、result）。验收规则一条一个文件，加规则只加文件。
- 「停没停」只有一份事实：`crew/stop.js` 的 `stopOf(room, messages)`。顺序固定为房间级的人的事（审批卡、问答卡、连接）→ 阶段级显式停住（`blocked`，越界读不算）→ 房间级暂停 → 房型自己的待办；房型只把 `stopOf` 挂在自己身上回答“这一步缺什么”，不再各写一份判断。“为什么停住”是一份词表加一份措辞表：`shared/states.js` 的 `BLOCKED_REASON` 只列真正会被写的理由（越界读不算），`crew/blocked.js` 给每个理由一句话，并声明它算不算“等人”；同一张表还有第二个读者——引擎：写边界、读边界、超时这类停因给一句下一回合能执行的备注（改了什么、先申请还是拆小），重派时注入同一位成员的提示词；检查卡死、重做预算用完这种没有可执行下一步的停因不写，不把过程话塞进上下文。没登记的理由如实说“这一步停住了”，不冒充“执行超时”；`blocked.test.js` 扫所有写 `blocked` 的地方，写了词表外的理由就红。界面、侧栏、灵动岛、评测都读这一个返回值；`needsYou` 字段就是它的投影。**工具在跑的时候，输出是看得见的**：pi 的帧里每有输出就发一帧 `tool_execution_update`（`partialResult.content[].text`），基座把它落成一条活动更新——每条调用每秒最多一条、只在变长时发、只留最后 2 KB，房间的行内状态因此能显示“在跑什么、正在打什么”。claude 的 CLI 不把工具输出流回来，那边仍然只有开始和结束。
**写的模型和实际跑的模型对不上，也要留一条事实**：引擎自己报的模型随回合终态走——claude 的 init 帧有 `model`，pi 的 `message_end.message.model` 也有（真机帧验证：`deepseek-flash`），两路都读；房间拿它和成员声明的模型比，不一致写一条 `member.model_drift`。ACP 的会话里没有读到模型字段（本机没有 ACP 引擎可验），那里暂时没有这条可比，不猜。真房曾出现房间写着 Claude、实际跑在 pi 上，平台当时没有任何事实能发现。

「这一步在等谁」同样只有一份定义：`crew/work-state.js` 读交接、回合、人的待办，`obligations.js` 只投影“谁欠什么”。房间不再按时间判活：没有 idle 判死、丢失派工窗口或阶段截止；回合活不活由监督面按心跳回答。**归属只认 claim id**：`claim_task` 和 `submit_work` 都带 `dispatchId`（这一拍 Assignment id），`assignmentForTurn` 不再用回合开始时间窗；迟到回合也认自己的 claim。**交接列表是停因的输入，不能靠缺省**：`presentRoom` 造出的房间永远带 `assignments`（没有交接就是空数组），`studioStop` 缺这个字段直接报错——以前用 `?? []` 静默兜底，换一个调用方（自动返工、CLI、评测）就会得到一张看起来正常、实际错的停因卡。
- 复核自己再分四块，`review.js` 只做入口：`review/session.js` 管一轮复核的状态（谁在看、什么时候收口，房间的复核状态只有这里可写），`review/request.js` 发起（副本、渲染图、提示词），`review/verdict.js` 判一票算不算数（两条通道 + `review/checks/`），`review/settle.js` 决定一轮结束后去哪（人数凑齐→交付/收尾，退回→返工/交给人）。复核提醒和不活动打断已删；存活归监督面。
- 基座是本仓库的 Rust 薄基座（`base-rs/`），HTTP 接入，默认 8799；只有一个实现，没有可切回的旧基座。
- 数据在 SQLite 单文件 + 房间目录的 transcript 与证据里。

## 设计理念

下面是 Lodge 的实现判断；通用原则见 [Lodge.md](../Lodge.md)。

- **房间长期存在，轮次才是工作单位。** 完成只结束这一轮；房间回到空闲，工作区和成员留下。
- **规则和管道分开。** `kernel/` 只写状态和转换；`store/` 只写事务和仓库；`actions/` 只写 HTTP 动作；`rooms/*` 只写房型执行。规则不依赖 SQL、端口或具体引擎。
- **传输面是一份显式协议。** `server/api-contract.js` 列出每个接口的方法、路径、回应形状（json / events / bytes / static）和鉴权口径（none / token / room）；**路由表就是它本身**：`http.js` 只提供每个接口的处理函数（`METHOD path` 为键），分派器按契约顺序匹配；模块加载时对账（少处理函数或写下表里没有的接口，启动即失败），`server/api-contract.test.js` 再锁一次形状与参数匹配。房间动作仍由 `route-table.js` 的 `ROOM_ACTIONS` 说了算。这是照 Codex App Server 的做法：协议是产品面的一份显式产物，不是散在 if 里的路径。
- **五层各有各的活，规则能拒绝。** 内核（`kernel/`：状态与转换）→ 业务（`rooms/`、`service`：房间、阶段、验收）→ 驱动（`base-rs/drivers` + `server/base.js` 端口）→ 传输（`http.js`、`app.js`：解析、鉴权、投影、装配）→ 界面（`ui/`、`electron/`）。Claude Code 与 Codex 的形状与此一致：内核不认传输，传输只做翻译，界面是纯客户端；差异只在传输形态——它们的本地面是 stdio（Codex App Server 的 JSONL、Claude Code 的 MCP/SDK），我们的界面是 web 渲染层，所以传输必须是回环 HTTP（Codex 的 Web 版同样是 HTTP+SSE）。**没有照抄的两处**：发现文件（`~/.claude/ide/*.lock` + `kill(pid,0)`）——我们的客户端都由桌面壳或评测直接拿到端口，加了没人用；stdio 传输——浏览器拿不到管道。
- **五层现在的依赖门禁（全部验证过会拒绝）**：`no-circular`、`ui-not-to-server`、`server-not-to-ui`、`ui-not-to-electron`、`ui-not-to-node`、`shared-not-to-node`、`shared-not-to-app`、`shell-not-to-server-modules`、`crew-not-to-transport`、`kernel-only-through-kinds`、`kernel-not-to-room-engines`、`rooms-not-to-base-adapters`、`chat-not-to-studio`、`studio-not-to-chat`、`crew-core-not-to-adapters`。
- **每层不知道上层。** `shared/` 是纯契约（不 import `node:`，判据怎么用由调用方注入，例如 `openablePath` 的 `stat`/`realpath`）；`ui/` 只 import `shared/`；桌面壳 `electron/` 只拉起子进程和窗口，不 import `server/` 或 `ui/`；`server/crew` 不 import `http.js`/`app.js`。三条都由 dependency-cruiser 拒绝，不靠自觉（`shared-not-to-node`、`shell-not-to-server-modules`、`ui-not-to-server`、`server-not-to-ui`）。**判定也不跨层**：服务是不是活着，由壳从外面 TCP 探活（`electron/launch.mjs` 的 `probePort`）后杀进程重启，服务自己的自检只给没有监督者的 CLI/dev 兜底。
- **一个持久队列。** 定时、审批、重试和启动回收都进 `work_item`；先落库再执行，租约、退避、去重和死信同表。每次领取带一个 `lease_token`，完成 / 失败 / 推迟都要带当前 token，晚到的旧处理器改不动新一次尝试；到期的死信由 `UPDATE … RETURNING` 原子标成 failed。死信不是一句“后台动作没成功”：房间消息带 kind / target / lastError 和一句人话，并记 `work.dead` 事实。
- **一层一个状态。** 房间说 `idle/active/paused/stopped/archived`；轮次说 `planning/active/completed/rejected/failed/superseded/stopped`；界面不再用一个 `complete` 同时表示两者。
- **事务边界就是业务边界。** 轮次开始、完成、停止、退回、失败、作废都在一个事务里改轮次、房间指针和事件；不允许“阶段全过但房间卡住”。
- **已验证的能力不重写。** gates、验收、workspace、engine 是执行能力，不是这次要换的管道；内核只负责把它们组织成可恢复的长期工作。
- **为长期任务赢，不靠模型或提示词。** 差异化在连续性、证据、恢复和人的介入点；模型只做理解与计划，完成、权限、证据和金额的判定留在代码。

## 控制放在哪一层

通用判断见 [Lodge.md 的「控制放在哪一层」](../Lodge.md#控制放在哪一层)；这里只留 Lodge 的路线取舍。

**几条路线怎么摆。** 它们不是同一层的替代品：

| 路线 | 回答什么 | 什么时候赢 | 陷阱 | Lodge 的取舍 |
| --- | --- | --- | --- | --- |
| 薄循环、模型主导 | 谁决定下一步 | 模型强、错误可逆、任务开放 | 误读成“没有 harness” | 语义层采用；状态与权限仍在平台 |
| 自进化 harness | 谁写约束 | 有稳定评测、重复任务多 | 没有外部 oracle 就是奖励黑客 | 以后只做技能结晶，先评测再让人批 |
| 原生能力优先 | 能不能少靠拐杖 | 下一代底座；安全/审计之外 | 拿未来能力做当前保证 | 北极星；只删语义脚手架，不拆物理 |
| 模块化 / 可插拔 | 怎么组合 | 多模型、多部署、确有第二实现 | 抽象税 | 只在模型、workspace、验收有第二实现时端口化 |
| 操作系统式平台 | 状态和长时运行放哪 | 多任务、长任务、要恢复和审计 | 做成通用内核，忘了产品 | 房间/轮次/证据/队列就是这层 |
| 独立验收 | 谁判对错 | 质量可被证据裁决 | 两个模型互评不是验收 | 确定性检查 → 证据 → 人 |

- **顺序：平台 > 独立验收 > 薄循环 > 选择性模块化 > 原生能力（方向）> 自进化（最后）。**
- “薄循环”是**任务流程薄**，不是 harness 薄。Claude Code 的循环由模型推进，但权限、上下文压缩、hooks、技能、审计一样不少；它砍掉的是外部写死的 DAG。
- 自进化只做“成功回合 → 候选技能”：先提案、先评测、再让人批准；不改权限、重试和流程。没有稳定 oracle 的自我进化，是在优化一个它自己定义的分数。
- 原生能力的路线图是“让语义脚手架可删”，不是“拆掉安全与审计”；审计、权限、证据不会因为模型变强而消失。
- 新机制先过五问：写的是**流程**还是**物理**？失败可逆吗？能被**证据**裁决吗？有没有第二个真实实现？它让系统更会**验收**，还是只是更会**表演自主**？

## 分层

```text
Electron / Web
      │ HTTP + SSE
ui/src/store.js              ← 唯一的 UI 传输适配层
      │
views + room/<kind>/view.js  ← 房型视图策略
──────── HTTP / SSE 边界 ────────
server/index.js              ← 进程入口（监听、信号、退出）
server/app.js                ← 唯一组合根
service.js                   ← 路由分发与用例组合
应用层：rooms/*、kernel/live/*
领域层：room-types、gate、assignments、verifiers、orchestration、presentation
端口：crew-ports、runtime-port、workspace/ports、surface-port、threads
适配器：store、engine、workspace、surfaces/base
```

依赖只向内：领域层不依赖应用层、端口或适配器；应用层只用注入的端口；适配器只在组合根装配；UI 不 import `server/crew`。

## 可信模型：边界、事务、复现

平台不该信配置，更不该信模型的自述。三句话：

1. **边界是唯一不变量。** 成员的手碰不到盒子外：只写自己的副本和回合目录，读有拒读名单（别人的副本、基座数据目录、凭据表），出网只有基座代理 + 白名单。这一层由内核执行，不依赖引擎自觉，也不依赖它有没有工具钩子——换引擎、引擎加新工具，边界不用改。
2. **一步就是一次事务。** 工作副本（隔离）＋授权单（能读什么、写哪里、连哪些主机）＋预算（时间、工具调用）＋期限（过期作废）＋证据（证明跑过）＋提交（合并进房间）。平台只做三件事：开事务、验事务、提交事务。
3. **只信复现。** 你说做完了，平台在干净副本里自己重跑：改动前必须红、改动后必须绿。验收员的判断是参考，不是事实；引擎是谁、模型多强，都不进这个定义。

### 授权单随结果进证据（已实现）

基座在开回合时就把**实际落下去的边界**记进回合账本，落终态时写进 digest：`{work, scratch, network, read, limits, sandbox}`。Lodge 把它挂到结果证据的 `meta.grant` 上，复核员看到的不只是“结果”，还有“它是在什么边界里跑出来的”。这不是请求，是平台自己的事实——引擎改不了，也不能转述。

**回合租约与回执。** 一回合的完整授权只有一个对象：`settings.lease = { tools: {native, deny, contract}, work: {copy}, mcp: {servers, auto}, closure, approval, budget, profile, limits, network }`。Lodge 的 `turn-lease.js` 构造它，`body.js` / 换身体 / 改房间策略 / 主持人席位都只传这一个对象；适配层透传，基座只读 `settings.lease`，不再逐字段重建——新增一条声明只改一处，不会在某个白名单里被悄悄丢掉（`workCopy` 和 `contractTools` 都曾经这样丢过）。终态时 digest 带 `receipt`：实际生效的租约、逐个工具调用（名字、成功与否）、判定工具的提交号（`submissionId`）。业务读回执取提交，不再从活动文本里刮；没有发生就是没有。

**闭环（closure）。** 规划、执行、验收三个角色的租约写 `closure: { mode: "required", tool: "submit_plan | submit_work | submit_verdict" }`：只有**这个角色自己的**提交工具能关闭回合，别的提交不算数。一个回合跑完却没有交回，基座就记成新的终态 `incomplete`，回执带 `closure: {required, submitted}`——**文字不是结果**。执行官有了自己的结构性出口 `submit_work`（摘要 + 改动文件清单，相对仓库根），只对这个角色放行；被记成 `incomplete` 的回合先收到一次提醒（同一工作项只提醒一次；提醒本身就是一条带 assignmentId 的系统消息，不再另记时间），交了才算数，否则这一步按“没有交回”亮出退回重做的卡。

**开工前的读回。** 派发时平台把这一步允许改的文件写进成员副本的 `.crew/gate-context.json`；执行官动手前必须调用 `claim_task`，写下下一步和打算改的文件，平台按允许清单校验。没有认领，`submit_work` 会被当场拒绝。读回不是角色提示，而是门禁的结构。

**交回后的平台自检。** 执行官提交后，平台在干净副本里原样跑它声明的证明：跑红、没有证明文件或格式不对，就先交回同一位执行官一次（按阶段和最近一次重做计），附命令、退出码和输出尾部；自检绿了才进入复核。这样执行官能修的失败在复核之前就回到它手里，不再浪费验收员一轮。

**契约在门口校验。** 租约在构造处做形状校验（枚举、必填键：写错 `work.copy` 或 `profile` 会当场抛，不再静默降权）。回合结束时房间把**回执里的租约**和角色对照：闭环工具不是这个角色的、租约没要求闭环，都会写一条 `receipt_mismatch` 系统消息——对不上就留痕，不猜谁对。终态时 digest 带 `receipt`：实际生效的租约、逐个工具调用（名字、成功与否）、判定工具的提交号（`submissionId`）。业务读回执取提交，不再从活动文本里刮；没有发生就是没有。

### 驱动必须声明自己能表达多细（已实现）

**能力握手，不是引擎名单**：基座在 `/api/instances` 的 `capabilities.scope` 里报自己能把角色面表达多细——`exact`（能按工具收窄）、`coarse`（只有沙箱档位，分不开“执行”和“写”）、`off`（没有工具面）；没报就是 `unknown`。Lodge 的 `shared/engine-scope.js` 只读这份握手，**不认识任何具体引擎**；建房体检（`body-check.js`）拿它问一句：这个引擎能不能表达这一步的角色面？表达不了就拒绝，并说清原因——不悄悄忽略，也不拿近似冒充精确。codex 的“能执行、不能写”（验收员）就是被它拦下来的那一类。同一份 `capabilities.scope` 也决定租约能不能省掉逐次审批（`exact` 才行）、房间能不能落到“只连模型”，以及权限对话框里那一档开不开；这些地方都不再按引擎 id 猜。

### 收口前对一次总账（已实现）

单步复核问的是“这一步的证明跑绿没有”；收口时再问一次跨步骤的那一问：整轮目标的每条要求，所属那一步有没有跑绿的证明。`acceptance/outcomes.js` 的 `outcomeProofGaps` 负责对账，`review/checks/outcome-proofs.js` 在最后一步的复核里执行：缺一条就把验收员的 PASS 改写成平台拒收，写清缺的是第几步的哪条要求（`verified` 之外都算缺：`missing`/`failed`/`weak`/没有归属）。规划师的方案本来就强制带契约、每条要求必须落到某个阶段，所以“有契约的房间”从规划那一刻起，整轮要求的归属就是确定的；没有契约的房间只剩历史演示数据。

“哪条判定算数”也只有一份：`shared/attempt.js` 的 `currentVerdictOf` 只认重做线（`reworkFloor`）之后、绑定最新结果的判定。完成前置条件和交付追溯都读它；返工前的通过，或还绑在上一份证据上的通过，都不再算数。人明确放行（`human_release`）晚于当前判定时是一等覆盖，仍然算通过；放行之后又出现新的退回，则不再覆盖。

### 合同复用与改版影响（2026-12-04）

已交付房间的合同随工作区记忆一起保存；记忆人审通过后，同一个文件夹里新建房间时，规划师的对齐提示会带上最近两版合同（条款、看到什么、例子、边界），并明确“同类任务可沿用，目标不同就忽略”。合同本身仍按房间独立版本化，复用只是提示词的输入，不是第二份合同。

合同改版（`contract.amended`）在 revision/hash/parentHash/changes 之外记录 `impact`：改到的条款、受影响阶段、open 义务、因验收方式改变而作废的旧检查。它随事实投影到 `round.plan.contract`，交付卡在“合同要求”下显示一行“本版改了 N 处 · 影响第 X 步 · N 条旧检查作废”。

### 三条纪律

- **一切皆事件**：房间、证据、授权、否决、效果请求都进日志；平台可以被删掉、从日志重建。
- **事故即门禁**：每条规则都必须来自一次真实失败，并落成一条会红的测试。政策是事故的函数，不是想象的函数。
- **按摩擦放宽（已实现记账，流程待人）**：越界被拦一次记一条——`server/crew/friction.js` 把“谁、哪一步、想做什么、被哪条边界挡”写进本轮 `frictions`（最多 20 条）。读别人的副本、改了工作包之外的文件都会留痕；**收盘复盘里有读者**：这一轮被挡了几次、挡在哪几步，人看过再决定要不要放宽，不按想象放宽。

### 明确不做

工具名权限（会过时）、每引擎适配层（越多越亏）、把流程写进提示词（模型换代就失效）、每个动作都问人（能力增长后必被关掉）。**也不做 exec 白名单**：会把 node、git 生态打断，最后只能开一条大缝；执行这一维仍靠“出圈才问”。

### 边界判定的事实归基座（迁移中）

外部动作现在有两份命令正则：基座 `pi-base-extension.mjs` 的 `BOUNDARY_CROSSING`（决定这一下要不要问）和产品 `server/crew/external-actions.js` 的 `EXTERNAL_RULES`（决定审批卡写什么、按什么范围放行）。两边规则会漂。

目标形态：基座在工具事件/回合回执里带回结构化事实 `boundary: { crossed, kind }`，产品只消费，不再维护第二份边界正则。迁移顺序：

1. 基座扩展在 `tool_call` 判定后把 `boundary` 挂到事件上（codex/claude 走统一的活动记录与 digest）；
2. 适配层 `server/engine.js` 把它放进活动的工具字段；
3. `external-actions.js` 优先读结构化事实，正则只作为旧基座的回退；
4. 回退删掉后，产品侧不再新增边界规则；新边界一律加在基座。

迁移完成前：产品侧 `EXTERNAL_RULES` 只决定“要不要问人、卡上怎么写”，不再承担沙箱边界；新的沙箱边界只写基座的 `BOUNDARY_CROSSING`。

### 执行端口只有一条（迁移中）

判定工具（`server/crew/gate/mcp-server.js`）是基座按 MCP 注册拉起的独立进程，它自己用 `spawnSync('sh', …)` 跑交付自查和契约例子；平台的证明/反例则走注入的执行端口（基座 `/api/sandbox/run`）。同一个“跑一条命令”有两套实现。

目标形态：判定工具只提交结构化结果，命令一律由平台的执行端口跑；或者基座把执行端点交给 MCP 子进程，工具进程只调用、不自己起 shell。迁移前：`checks/command-syntax.js` 只做语法解析（`sh -n`）、不执行命令；真正的执行只走 `command-runner.js` 那一条。

### 还没做的（诚实清单）

- 引擎不持凭据（模型流量由基座代理注入真 key）——做了它，strict 盒才能对所有引擎成立；
- 一道门：所有离开盒子的效果走平台出口。新主机在开工前由等级物化成清单（`lease.sites`），清单外当场拒绝、运行中不问；push/publish、对外发消息按效果审批，不按工具；
- claude 的 `approve` 工具（审批卡这一档；现在是租约放行 + 沙箱边界）；
- codex 的 sandbox 校验（选了档位要确认引擎真的应用了）；
- 探索型步骤的“可复核来源”形态（`{引用, 可复核的命令/链接, 结果}`）：工作室的每一步都有交付物、已有证明；给没有 diff 的步骤造这个形态，现在没有真实调用点。

**降级说清楚**：聊天室没有交付物，保证只到“记录 + 可否决”；判断类工作只能看理由和后果。平台承诺“可复现的地方给复现，不可复现的地方给账本和否决”，两者都不藏。

## 房型是策略

房间是唯一实体，运行模式是挂在房间上的策略，不是另一套房间模型。

| 单元 | 职责 | 变化原因 |
| --- | --- | --- |
| `Room` 记录 | 目标、成员、状态、阶段、Assignment、证据、交付；唯一实体 | 房间协议 |
| `room-types/*` | 名称、默认成员、能力矩阵、创建纯规则；不持有运行时 | 产品描述符 |
| `rooms/<mode>/kind.js` | 只装配模式策略；成员、需要你、记录、投影各自成模块 | 模式组合 |
| 模式内模块 | 聊天：`service` 认领消息、`scheduler` 编排、`prompts` 写提示、`brief` 取上一轮结论、`issues` 做投影；工作室：`needs` 判等待、`record` 写约束和开场、`issues` 做阶段/复盘投影、`review` 协调复核、`review-prompts` / `review-policy` 只管复核文案与判定规则、`runtime/diagnostics` 只写回合诊断；各自可独立测试 | 单一职责 |
| `rooms/kinds.js` | 唯一注册表；把策略裁成 `mode` / `presentation` / `lifecycle` 三组窄接口 | 组合与替换 |
| `service.js` | 路由与业务编排；模式差异优先走注册表钩子，具体模式用例在组合点装配 | 用例流程 |
| `ui/src/room/*` | 房间壳、房型视图、岛、共享展示；不 import `server/crew` | 呈现 |

**接口与依赖**

- 模式差异依赖 `roomModeForType`、`roomModeOfRoom`、`roomPresentationOfRoom`、`roomLifecycleOfRoom`；三组接口分别回答“怎么建/怎么跑”“只读投影什么”“哪些动作会改状态”。轮次启动、成员能力这类差异走策略钩子；`service.js` 作为组合点装配具体模式用例。
- 模式差异的依赖方向是 `service → 注册表 → kind`、`kind → shared/ports`；反向 import、UI import 服务端、聊天室和工作室互 import 都由测试拦住。基座群聊线程只经 `ports/threads` 暴露，房型不直接 import `rooms/live` 的适配器。
- 新增模式 = 描述符 + kind + 视图 + 自己的动作入口；不改 `Room`、另一间房或共享房间协议。运行期不切换房型；底层角色仍是规划师/执行官/验收员三类。

**为什么这么分**

- **策略模式**：房型是运行策略，不是第二套房间模型；调度/圆桌/专项/接力共用同一份房间、成员和 Assignment 协议。
- **接口隔离**：创建运行、只读投影和生命周期分开，调用方只拿需要的那组，避免房型接口膨胀。
- **开闭与替换**：注册表和契约测试保证新模式可替换；关键生命周期已走钩子，剩余模式路由集中在用例入口，不再扩散到房间本体。
- **不可拆分标尺**：一个模式的创建记录、等待信号和只读投影能独立测试、独立变化，所以各自成模块；`kind.js` 只负责把它们装配成同一份策略。房间身份、消息和交接必须一起保持一致，所以留在房间本体。

## 基座切片（薄基座）

Lodge 只依赖基座的一小片；这一片足以跑起聊天室和工作室。换实现（包括 Rust）时按这份契约验收，基座的其他能力不属于 Lodge。

**端点（10 组）**

- `/api/bots`：成员身体——创建、改、删、技能、叫停、引擎绑定。
- `/api/groups`：房间群、成员、@ 开关、持有、已读。
- `/api/threads/`：线程历史与订阅前的事件。
- `/api/events`：SSE 流（`delta` / `message` / `room`）。Lodge 整个进程只开一条：开局是具名事件 `event: hello`（带游标与 `resumed`），之后按 `?threads=` 只送订阅了的线程，引擎再按线程扇出给房间与成员。`resumed: true` 的含义是“从你的游标到现在，一帧都没落下”——回放窗口装不下、游标跑到了最新序号前面，都算没接全，客户端据此去历史里补，而不是悄悄漏掉中间。
- `/api/instances`、`/api/config`：运行时、模型目录；`/api/instances/vision` 让一台引擎真的看一张图，结果写回图片能力。
- `/api/mcp/servers`：MCP 增删改查；按回合的 gate 配置由 Lodge 用工具范围生成。
- `/api/attachments`、`/api/files`：附件与文件；`/api/inputs`：把一组附件物化到引擎可读的只读根（产品只给组 id 和附件名）。
- `/api/skills-library`：技能库（列表 / 读取 / 导入 / 启用 / **删除**；同名导入不覆盖，要换正文就删掉旧的再导入新的）。

**端口方法**：见 `server/crew/runtime-port.js`——turns / rooms / members / cards / observability，加 `mcp` 命名空间。业务只调用这些方法；实现缺少任何一个，启动即失败。

**事件与不变量**

- `delta` 只带增量；`message` 已归一化为 kind/text/meta；`room` 是规范化 Room。
- 一次回合：started → 若干 delta/message → completed；中断、取消、超时都必须有终态。
- 权限卡走 `request.opened` → `answerCard`；卡片带 `requestId`、`requestType`、**真实工具名**（不是确认问句）、`summary`。
- 线程、会话和 resumeCursor 由基座持有；Lodge 只存引用。
- **会话续跑是一次活的缓存，不是成员的记忆。** 基座按（线程、成员、驱动）保存句柄；Lodge 传一个不透明的 `sessionScope`（工作室一个工作回合、聊天室一轮讨论），基座只保存和比较。续跑还要求稳定指纹（模型、角色与技能、工具面、可写范围、站点清单、沙箱边界、工作目录）与工作目录一致；任何一项变了就丢掉旧句柄和文件，下一回合从完整上下文重来。水位只在回合成功结算后推进；失败、停止或崩溃时留空，下一回合把上下文重发一遍，重复几条比丢几条安全。digest 的 `session` 只写 `resumed` 和原因，排障先看这一条。
- **续跑是驱动能力，不是统一行为。** 目前 `claude` 与 `codex` 声明续跑：claude 用 `--resume <id>`，codex 用 `exec resume <id>`（单独一份完整参数模板，因为它的 resume 子命令不接受 `--sandbox`）；`pi` / ACP 每轮重建（pi 固定 `--no-session`，ACP 每轮 `session/new`），靠 `thread_context` 回灌最近 12 条全文，更早的压成一行一条的摘要。没有续跑时仍发完整上下文；被停后重开算一次尝试，`resumedAt` 保证不会无限重发。
- **历史合同只回答一次“这一回合拿到哪段历史”**：`server/crew/history-contract.js` 给出 `scope`、`resetsWhen`、`transcript`（完整日志路径、条数、最后 id/seq）和 `brief`（工作室是成员交接包，聊天室是上一轮结论）；聊天室另有 `recent`（最近讨论的原文切片）。`deliverToBase`、工作室提示词、验收员提示词和聊天调度读同一份；`transcript.jsonl` 是完整日志，`brief`/`recent` 只是房间事实的投影，`historyBriefOf` 是规划师的额外只读检索，不改合同。
- **引擎控制面是启动条件，不是用户网站。** 驱动画像声明的 `controlHosts`（Codex 的 `chatgpt.com` / `ab.chatgpt.com`）只在有出口代理时并入这一回合的网站清单，并随 `grant.sites` 进证据；`network=none` 时直接拒绝起回合，不静默撞墙。
- 用量与 digest 由基座记账；Lodge 只读。

**数据归属**

- 基座：bot、群、线程、消息流、会话、用量、附件。
- Lodge：房间、阶段、证据、判定、交接、工作区、预算。
- 房间真相不写进基座；基座里的群只是投递通道。

**agent runtime 不在基座里**

pi、claude 这类引擎是可替换的子进程：`scripts/prepare-runtimes.mjs` 按平台下载预编译二进制到 `build/runtimes/` 并固定版本，驱动 `server/drivers/*.ts` 只负责 spawn、streaming JSON-RPC 和事件翻译。基座（包括 Rust 薄基座）不内嵌任何引擎实现，只做进程监督、协议、审批转发和 MCP 代理。

**发现 = 驱动自己的声明跑一遍，列表只读记录。** 每台引擎的全部事实写在它的驱动模块里（`DriverSpec`：命令名与显式入口、帮助参数、驱动依赖的参数、能力面），发现层遍历这份清单，不再有一张单独的 agent 表和一份按 `kind` 手写的能力表。加一家新引擎 = 加一个模块和一行注册。

三条规矩：

1. **列表不执行程序。** `/api/instances` 只读数据目录里的引擎事实，冷启动零进程；有了命令但没检查过的引擎标 `unknown`（“还没有检查过这台引擎”），不拿“命令存在”冒充可用。
2. **探针只在真实需要时跑。** `POST /api/instances/probe` 由 Lodge 在真要用某台引擎时调：建房、加成员、换身体、规划师选模型，以及用户打开建房流程或登录后。结果按**二进制指纹**（路径 + 修改时间 + 大小）落盘：CLI 升级或换安装位置会让记录失效并重探。
3. **能力是验证过的主张。** 探针跑一次版本和帮助，核对驱动依赖的参数（例如 pi 的 `--extension`、claude 的 `--strict-mcp-config`、codex 的 `--skip-git-repo-check`）；缺一个就标 `unavailable` 并写清缺哪个，不声明任何能力面。跑通的一回合是同样硬的证据：它把这台引擎记成可用。图片能力另有 `POST /api/instances/vision`：给一张已知颜色的图，只有模型正文答对才写 `images: true`；结果按二进制指纹缓存在引擎事实里，同时写 `imagesChecked`，普通发现列表不执行程序，也不把已检查的结论抹掉。

今天能驱动的引擎全部来自同一张注册表（`base-rs/profiles/*.json` + `~/.lodge/agents/*.json`）：pi（`pi-rpc` 协议模块，自带审批扩展；`scope: exact`）、claude 与 codex（`exec-json` 通用驱动）、以及任何注册或手写的画像。规则是**一台引擎一份声明（数据），一种协议一个驱动（代码）**——外部引擎永远不需要代码，只有出现新协议才有模块。今天有三套协议：`exec-json`（一次性 CLI 画像）、`pi-rpc`（pi 常驻会话 + 审批扩展）、`acp`（Agent Client Protocol：握手 → 开会话 → 推正文/工具调用/权限请求）。装了但还没接驱动的 Agent **仍然列出**（`unsupported`，界面写“还不能用”，只报装没装、不执行、不声明能力）：用户装了什么必须查得到，能不能用另说；选择器仍然只认 `available`。目前这份“已知 Agent”名单是 pi / claude / codex / gemini / opencode / cursor-agent / aider；名单之外的程序不扫盘猜，但用户可以主动选程序文件接入。**设置里的「本机的 Agent」读的是同一份记录**：可用、没检查过、不可用以及原因（缺参数、没找到命令、登录失效），每台可以单独重新检查或登录，全部检查一次也只走同一个探针端点；“还不能用”的一行给一个明确的「接入」，页尾还有「接入其他程序…」。

pi 以 `--no-session` 运行，基座的线程仍是唯一历史；驱动每轮把线程最近的消息和成员的 soul 一起交给它，所以模型换代或会话结束都不影响房间记忆。**技能按需读**：提示词里只列“名字 + 一句话”的清单，正文写进回合目录，由扩展注册的 `use_skill` 工具现取（读到的只能是这个成员分到的技能），真实探针 `npm run base:rs:skill:real`。claude 拿同一份清单，正文由一个只有 `use_skill` 的 stdio MCP 服务器现取：`--mcp-config` + `--strict-mcp-config`，只放行 `mcp__lodge_skills__use_skill` 这一个工具；不走原生 skill 机制，那会把用户级和项目级技能也带进来，成员看到的会比房间给的多。真实探针 `npm run base:rs:claude:skill`。**会话续跑（claude）**：线程 × 成员 × 驱动三个键对上、上一回合把会话写下来了，这一回合就带 `--resume <id>` 接着它的会话往下说，只补它没见过的消息（水位是上一回合提示词里最后带上的一条消息，自己说过的话不再重放）；会话文件找不到、或续跑的回合失败，就丢掉句柄、下一回合从完整上下文重来。会话目录是基座数据目录下的 `engines/<bot>`（`CLAUDE_CONFIG_DIR`，每成员一份、跨回合保留）：它在基座数据目录里，沙箱规则整片拒绝后由 `late_allow` 排在最后单独放开——别的成员和基座的库仍然读不到；工作副本落在被挡目录（HOME、数据目录）里时走同一条晚放行。第一次用这个目录会把用户自己的 `settings.json` 带进来（CLI 从配置目录读端点和令牌）。claude 仍是每回合新进程；工具面按租约的 `nativeTools` 打开（read/grep/find/ls → Read/Grep/Glob，write/edit → Write/Edit，bash → Bash），没声明的回合仍然 `--tools ""`。非交互回合用 `--permission-mode bypassPermissions`：租约里给过的工具直接放行，边界由基座沙箱保证；审核卡这一档 claude 没有，房间里会记下“不会先问你”。房间声明的 MCP 服务器（含 gate）与技能服务器合成一份 `--mcp-config`，工具调用和结果落成活动、提交号进回执——工作室能判断它交没交回。codex 的 MCP 服务器按 `-c mcp_servers.<name>.command/args/env` 挂进回合（房间的 `mcpServers` 翻译成 codex 配置），工具 item 落成活动和回执；codex 用自己的技能目录：每个成员一份持久的 `CODEX_HOME`（`engines/<bot>/codex`，和 claude 的会话目录同一套晚放行），技能按 `<name>/SKILL.md` 写进 `$CODEX_HOME/skills`，清单和正文都由 codex 自己发现与读取，提示词里什么都不加；真实探针 `npm run base:rs:codex:skill`。**会话续跑（codex）**：从 `thread.started.thread_id` 记下会话句柄，rollout 落在 `$CODEX_HOME/sessions/<年>/<月>/<日>/rollout-…-<id>.jsonl`；下一回合用 `exec resume <id>` 接着讲，水位和“失败/停止就重发完整上下文”与 claude 相同。会话文件按“文件名以 id 结尾”在成员会话目录里递归找，路径编码不归我们拼。codex 的 `--sandbox` 在基座沙箱存在时用 `danger-full-access`——外面已经有 seatbelt / Job Object，它再套一层自己的沙箱会在里面起不来（`sandbox_apply: Operation not permitted`），工具全哑；没有基座边界时才退回它自己的只读沙箱。

**加一台本机 Agent：画像，不是模块。** 通用驱动 `drivers/exec_json.rs` 只认协议和几个装配开关，其余全是画像数据：

| 画像字段 | 回答什么 |
|---|---|
| `binary` / `helpArgs` / `requiredFlags` | 怎么找、怎么验（缺参数就不可用） |
| `dialect` | 输出方言：`codex-exec-json`、`claude-stream-json`、`plain-text` |
| `args` / `env` / `credentials` | 参数模板（`{model}` `{sandbox}` `{scratch}` `{prompt}` `{system}`）、环境变量、凭据文件 |
| `mcp` / `skills` / `system` | MCP 怎么挂、技能怎么给、系统提示走参数还是提示词前缀 |
| `capabilities` | 工具面、能不能交回、流式、原生审批通道（`approvalReview`）、外部 MCP 工具会先问人（`mcpApproval`）、角色面粒度 |

内置画像在 `base-rs/profiles/`，用户画像放 `~/.lodge/agents/*.json`（同名覆盖内置）。加一台新引擎先写画像；只有出现新协议（例如 ACP）才需要动代码。版本过旧的用户画像不能驱动，但发现层仍把它列成 `unsupported` 并带上入口，设置里「接入」一次就会重探、写回当前版本。

**自动注册（`registration.rs`）**：`POST /api/instances/register {id | path}` 对一台还没接驱动的本机 CLI 跑一次冒烟回合——按 `-p`、`--print`、`--message`、位置参数、stdin 的顺序试调用形状，用一句“跑 `echo lodge-ok` 再回 lodge-ok”同时认方言（codex 事件流 / claude 事件流 / 纯文本）和工具事件。认出来的形状写成画像（带显式路径），顺手跑一次探针标成可用；认不出来就登记成 `plain-text` 最低档——**发现即可用，能力分级，不因为“我们还没支持”而排除**。

注册的入口是基座 `POST /api/instances/register`，产品层走 `POST /api/engines/register`。Lodge 不替用户安装第三方 CLI：没装的不出现，用户自己装到 PATH、常见目录或环境变量后刷新即可发现。「本机的 Agent」只列本机找到的（可用、没检查过、装了但还没接入）；“还不能用”的那一行给「接入」，页尾的「接入其他程序…」让用户选本机程序文件。第一次真的被点名/选中时，适配层仍会自动登记，用户不必先手动接入。注册跑一次冒烟回合，成功后按结果说清它是“能进工作室”还是“只会说话”。驱动随 Lodge 发版，不在运行时下载代码，也不会为了接入去安装任何东西。

边界要说清：注册的冒烟回合**不套基座的回合沙箱**——它要读这台 CLI 自己的登录信息与配置，套进去就跑不起来。它只在第一次真的要用这台引擎时执行、工作目录是 `.data/registration/` 下的临时目录、有超时；真正的回合仍然走沙箱与租约。

**ACP 先试**：如果这台 CLI 说 ACP（用 `--experimental-acp` / `--acp` 握手，收到带 `protocolVersion` 的回应），注册直接写成 `driver: acp` 的画像——工具、MCP（`session/new` 里交过去）、权限请求（`session/request_permission` 走审批卡）都是协议自带的，能力面 `tools + contracts + approvalReview` 一次到位。Gemini CLI 与 Zed 系 Agent 走这条路。

**能不能进工作室看第二次冒烟**：认出方言后，注册会挂一个只有 `ping` 的 MCP 服务器（`probe-mcp.mjs`），让这台引擎真的调用一次；事件流里出现这次工具调用，才写 `tools: true` + `contracts: true`，之后它能被自动分进工作室。挂不上 MCP 或调不动的，`contracts: false`，留在聊天档，界面会说“只会说话”。

**为什么先削这一层**

基座厚重是因为它替很多产品干活——会议、电话、连接器、apps、邮件、云同步、团队、例程、记忆日志、agents bridge、浏览器/电脑/VPS；Lodge 一个都不用。先锁契约，再决定实现语言；三道门是：端口契约测试、端点白名单（`server/base-slice.test.js`）、`eval:rooms`。

**Rust 放哪**

- **适合 Rust**：进程监督、CLI 的流式 JSON-RPC 解析、并发与背压、MCP stdio/HTTP 代理、SQLite、SSE、平台沙箱（macOS seatbelt，Windows 见下）、单二进制分发。
- **留在 TS**：房间、阶段、证据、验收、gate、提示词、界面——这些是产品真相，不跟着基座换语言。
- **迁移顺序**：契约测试 → 薄基座并行跑（同一份端口）→ 按端点切换 → 老基座只作 fallback → `eval:rooms` 通过后删掉旧路径。
- **骨架**：`base-rs/` 已落 SQLite 持久化与重启恢复、事件身份与 SSE 重放、回合终态、权限卡、自动发现，以及 fake / pi / claude / codex 四个驱动；`npm run base:rs:test` 覆盖契约、持久化、pi、claude 与 codex 驱动、沙箱和孤儿清理，`base:rs:conformance` 用同一份形状检查跑新旧基座，`base:rs:pi:real`、`base:rs:claude:real` 与 `base:rs:codex:real` 各跑一次真实模型回合。
- **成员工具面与技能**：租约里的 `tools.native` 是成员的工具授权；Lodge 按成员权限派生（读→read/grep/find/ls，写→write/edit，执行→bash）。基座不藏工具：pi 的全部工具都交给运行时，扩展按授权在调用时拦，没授权或被房间禁止的手看得见、用不了，并说明原因——藏起来会让 agent 不知道自己能申请什么，也会随 pi 升级漏掉新工具；授权名单不做硬编码白名单，pi 升级多出的工具声明就能用。技能库（`/api/skills-library`）存 SKILL.md 正文、同名不覆盖，分配挂在 bot 上；system prompt 里只放技能清单（名字 + 一句话），正文按需读。
- **MCP**：`/api/mcp/servers` 存服务器定义；回合开始把成员声明的服务器写成临时配置，由基座注入的小扩展注册（`base-rs/src/drivers/pi-base-extension.mjs`），租约里的 `tools.deny` 翻成 pi 的 `--exclude-tools`。Lodge 的 `lodge_gate` 与浏览器服务器都能挂上；外部工具的审批卡已随扩展接通：成员 `approval: ask` 时，非只读、非房间契约、非 auto 的 MCP 工具先开审批卡，拒绝就不执行；真实 pi + 真实 MCP 服务器有端到端探针 `npm run base:rs:mcp:real`（允许才会执行、拒绝不执行）。**没有原生审批通道的引擎不再另开一扇门**：它们的 MCP 网关在转发 `tools/call` 前先问基座审批端点（见下一条），能力面如实报 `mcpApproval: true`。用户级 `mcp.json` 隔离仍未做。
- **MCP 网关**（`base-rs/src/mcp_gate.rs`，`--mcp-gate`）：每个外部服务器前挂一层基座进程，只做三件事——结果按预算裁（默认 8000 字符，多块文本共用一份预算）、全文落在回合临时目录、工具面封顶（默认 64 个，描述裁到 600 字）。截断的提示里给出路径，另注册一个 `lodge_mcp_read`（按 `offset`/`limit` 分段读回，只认本回合落盘目录，不问审批卡）——不依赖成员有没有原生读文件工具。网关不改协议；**引擎没有原生审批通道时，它在转发每条外部 `tools/call` 前向基座审批端点询问**：端点用回合注册表校验 thread/bot/turn 三个 id，按已有的卡片通道等人回答（十分钟超时按拒绝），网关只认 `allow` 才转发，拒绝、问不通、超时都回一条可读的工具错误且不执行。原生通道已经在问的引擎（pi / ACP）由回合装配关掉这层，不重复问。平台自己声明的 `gated: false` 服务器不过网关；工作区已经同意的 `mcp.auto` 提供方不再逐条问——沿用的是同一份租约声明。上游命令和网关自己的配置通过 `LODGE_MCP_UPSTREAM` 分开，审批变量只留在网关进程里。**两种传输走同一套规则**：stdio 服务器直接被包；URL 型（含本机回环的电脑操作桥）前面加一层只搬字的传输桥 `base-rs/src/mcp_http_bridge.mjs`（stdio ↔ HTTP，带会话头、声明过的请求头、SSE 和普通 JSON 两种回答），网关照旧包住它——连线和策略分开，不存在“换一种接法就绕开预算”的门。桥脚本每回合按需落到回合临时目录，不写用户目录。`npm run base:rs:test` 里有两个不连模型的探针：`base-rs/mcp-gate.test.mjs`（stdio）和 `base-rs/mcp-http-gate.test.mjs`（URL：会话复用、请求头、SSE、裁剪与落盘）。
- **附件与文件**：`/api/attachments`（图片上传、按名读回）与 `/api/files`（原文件名上传）。名字由基座生成（uuid + 扩展名），元数据入库、字节落盘到数据库同目录的 `attachments/`；带路径的名字一律 404，单件上限 12 MB。产品发消息时把附件名交给 `/api/inputs`，基座在 `inputs/<组>/` 物化一份只读文件（sha256 幂等，内容变了拒绝），回合只把这次组根加进沙箱；产品不拼路径，基座不认房间。`sendTurn` 带 `inputGroups`，Codex 这类有原生图片旗标的驱动直接 `-i`，其余引擎从任务环境里的只读路径读。
- **工具活动**：pi 的 `tool_execution_start/end` 落成 activity 消息，界面靠它显示这一回合做了什么；判定提交以 digest 的 `receipt.submissions` 为准，活动里的 input 只是预览。活动消息带 `step.target/detail`（命令或路径的短摘要，不替人判断该不该做）；开始那条不写 `ok`，房间据此知道它还在跑。同一次调用在时间线上只有一行：Lodge 的投影按 `itemId + turnId` 复用第一次的 id，后到的回执覆盖前一条，不把一次 bash 记成两条。digest 的 `toolCalls` 是本回合真实发生次数（驱动计数），诊断和界面不再自己猜。
- **工具审批**：每回合都给 pi 挂一个基座扩展（`base-rs/src/drivers/pi-base-extension.mjs`）。只读工具（read/grep/find/ls）直接放行；`bash` 只问外部和不可逆的动作（联网、装包、发布、提权、改远端、`http(s)://`），写工具只问工作副本之外的路径，本机读写和执行由沙箱兜底——否则验收员跑一条 `ls` 就要等人，没人看着的房间一定停住（真房第七到十轮就是这样卡住的）。写工具和外部 MCP 工具在 `approvalMode=ask` 时走 `extension_ui_request → 审批卡`，人拒了就 block 并说明原因；`lodge_gate` 的契约工具不算外部动作。`approvalMode=auto` 直接放行。扩展还按 `LODGE_GRANTED_TOOLS` 强制工具授权：没授权的手在 `auto` 下也拦，并写明原因。**边界问题只问一次归属**：基座只回答“这条命令会不会越过沙箱边界”（`BOUNDARY_CROSSING`，联网 / 装包 / 发布 / 提权，有测试），因为沙箱和出口代理在基座、而且必须当场同步决定要不要打断回合；卡一旦开出来，kind、风险和建议全归业务——`external-actions.js` 是唯一的动作分类表，`action-gate.js` 只看 kind、成员角色和房间约束，不再重认一遍命令。
- **能力与副作用**：基座不限制 agent 能做什么，只保证做过的事看得见、停得下。工具不藏：pi 的全部工具都交给运行时，成员能用哪些由房间授权在调用时拦（没授权、被禁止的手看得见、用不了，并写明原因）；`tools.native` 的声明不再经过基座硬编码白名单，pi 升级多出的工具声明就能用。预算是资源保险丝而不是能力上限（工具调用数与墙上时间给足，房间可以续；存活由监督面判断：模型请求在飞、工具在跑、最近有输出，任一成立就算活（见下文「预算」）。）等人回答审批卡可以等满这一回合，不会到 15 分钟就把卡丢掉。留在基座里的限制只有副作用边界：外部动作审批、沙箱的文件与网络、资源上限。
- **出口门（默认开）**：基座进程起一个本地 HTTP/CONNECT 代理，pi 和它拉起的工具只认 `HTTP(S)_PROXY`，沙箱网络规则同时只允许连这个代理端口；代理远程按主机白名单放行（各家 `*_BASE_URL` 的主机、常见厂商主机、`LODGE_EGRESS_ALLOW` 追加），**本机回环只按端口**放行（`*_BASE_URL` 指向本地模型时收其端口，`LODGE_LOCAL_PORTS` 追加），远程名字解析到回环/内网/链路本地（含云元数据地址）也一律拒绝，其余 403 并计数。回环不能按主机放行：基座和 Lodge 的控制 API 就在回环上，放开主机等于给成员一条绕过边界调平台的路（已修，fake-pi 契约锁住）。`/api/health` 报 `egress: proxy|off` 与 `egress_blocked`；代理起不来就拒绝启动（fail closed）；`LODGE_EGRESS=off` 是显式退路。pi 启动期网络动作用 `PI_OFFLINE=1` 关掉，避免绕过代理。**非模型的出口先问人（2026-12-01）**：沙箱把 `HTTP(S)_PROXY` 写成 `http://<turn-id>@127.0.0.1:<port>`，代理从 `Proxy-Authorization` 的用户名认出回合（对照回合注册表），按（回合, 主机, 端口）只问一次——批过的形状在这一步里有效，换一步重新问；条目随回合结束作废，不落盘。问的是同一个 `/api/approvals`（**审批端点单独监听**：沙箱只放行审批端口，产品 API 端口不进沙箱，引擎碰不到受限执行和文件端点）：`tool: "egress"`、`detail: "host:port"`，并带 `host` / `port`（连同 threadId / botId / turnId），应答仍是 `{behavior: "allow"|"deny"}`；模型厂商主机自动放行、不进审批（模型自己的出口代理不变），回环仍只按声明端口。没人回答、端点不通一律拒绝：连接断开并回一条可读原因（HTTPS CONNECT 的客户端只看得到 403，原因在 403 正文和基座日志里）。没有 turn id 的连接退回原来的静态白名单。**边界**：只覆盖走 HTTP(S) 代理的流量，SSH 等非 HTTP 出网不经过它、仍由沙箱挡；引擎自己的遥测（如 codex 的 chatgpt.com）也会成为一张 egress 卡，产品可以按主机记住或拒绝。
- **事件真相只在存储里**：基座分配序号、入环形缓冲、广播在同一把锁里完成，广播顺序就是序号顺序；订阅端按 `seq <= last` 去重，所以顺序错了就真的会丢一条。写库按事件 id 就地更新（重发补送是正常的），序号撞车则报错、健康状态可见，绝不覆盖另一条历史；启动时序号读不到直接拒绝启动，不拿 0 顶上。SSE 断线补帧只补“比库里最新的还新”的那一段崩溃窗口，更旧的（早被裁剪）不会再以新序号塞回尾部。
- **沙箱（macOS 默认开，`LODGE_SANDBOX=off` 可退）**：`base-rs/src/sandbox/` 分三层——`plan.rs` 是唯一的构造函数，把显式输入（工作副本、别人的工作副本（同房与跨房）、基座数据目录、HOME、出口代理）算成一份边界值 `TurnSandbox`；`seatbelt.rs` 只把值渲染成 SBPL、把命令包进 `sandbox-exec`，不判断什么该允许；`mod.rs` 提供 `apply`（代理环境、每回合引擎目录、平台包装）与 `state`。**要沙箱却立不起来就拒绝这一回合**（fail closed），不静默降级；`/api/health` 的 `box` 字段报告 on/off。边界：**读默认只给白名单（严格档是默认，见本节末尾），标准档才放开读**；无论哪一档，**别人的工作副本（同房与其他房间）、基座数据目录、以及 `plan.rs` 里唯一一份凭据表**（`.ssh`、`.aws`、`.gnupg`、`.config/gh`、`.config/gcloud`、`.config/op`、`.npmrc`、`.netrc`、`.pypirc`、`.git-credentials`、`.cargo/credentials*`、`.docker/config.json`、`.kube/config`、Chrome/Firefox/Safari/Edge/Brave 的配置）**连读都拒绝**；写只允许成员自己的副本、回合临时目录、系统临时目录与用户临时根（钥匙串模块缓存在这里）、`/dev/null`、`/dev/stdout`、`/dev/stderr`、`/dev/fd/{1,2}`，工作副本里的 `.git` 只读；**副本本身也要有写权限**——没有写、也没有执行权限的成员（聊天参与者）拿到的副本是可读不可写的。这条只看租约里的一个声明：`work.copy: read-write | read-only`（由 Lodge 按成员权限算出，缺声明按不可写），基座不从工具名单推导，也不靠引擎自觉（codex 这类自带 shell 的引擎只能靠这层挡）。规则结论借用旧基座 `server/bot-box/seatbelt.ts`（Apache-2.0，见其 `LICENSE`/`NOTICE`）。沙箱里 pi 用每回合的引擎目录（`PI_CODING_AGENT_DIR` 指向临时目录里的拷贝），不碰真实 `~/.pi`；登录仍走系统钥匙串。**环境只带声明过的几样**（PATH/HOME/TMPDIR/编码/终端/TLS），平台凭据与平台变量一概不进孩子；**信号只作用于沙箱内的进程**（`target same-sandbox`），成员管得了自己的工具，碰不到基座和 Lodge；**剪贴板 mach 服务（`com.apple.pasteboard*`）被拒**，成员读不到也写不进用户剪贴板；setuid 程序（`ps`、`sudo` 等）在沙箱里执行不了，提权路径一并堵住，代价是依赖它们的工具不可用；**回合临时目录有公共根**，别的回合的目录（含引擎凭据拷贝）读不到、写不进，自己的目录最后重新放开；**出口解析到回环/内网/链路本地地址的主机名一律不连**，并按解析出的地址直连，避免 DNS 重绑定。单测覆盖规则渲染与去重（含“会挡住自己的 deny 规则不收”），fake-pi 契约测断言 HOME 写被拒、兄弟副本读不到，真实 pi 回合在默认沙箱下跑通。**证明/反例走基座受限执行**：`POST /api/sandbox/run` 只接受声明根（`LODGE_WORK_ROOTS` 加系统临时目录）下的 work，整轮不出网（`Network::None`），超时杀进程组，环境和回合共用同一份 scrub；Lodge 的 `proof-runner` 不再 spawn 命令，入口清单里只剩平台自己的工具。**平台执行者要有边界**：git、lsof、sips、截图渲染逐个登记，并声明它的写/读/网边界与对应测试。**受控 git**（`POST /api/sandbox/git`，2026-12-01）：给定声明根里的目录、git 的 argv 和超时，用和回合同一套限制去跑（进程树看门人、RLIMIT、`Network::None`、超时杀进程组），返回 stdout/exit；目录必须在声明根下，argv 里 `-C` / `--git-dir` / `--work-tree` / `--git-common-dir` 和一切绝对路径都必须在声明根内，`-c` 只放行身份与输出格式（`user.name` / `user.email` / `core.quotepath` / `core.excludesFile`），`--exec-path` / `--upload-pack` / `--receive-pack` / `--config-env` 一律拒绝；基座不知道副本、房间和工作包是谁的。产品侧的 `server/crew/workspace/git.js` 整条同步调用栈都走这个端点（`server/base.js` 的同步桥：一次 HTTP 请求，子进程只搬请求和回答，没有第二条执行路径）；产品为每次调用声明要碰的目录（`roots`，绝对路径、真实存在的目录、一次最多 8 个）——启动声明的根之外，用户选的源仓库可以在任何地方，产品是声明它的人。测试 `base-rs/sandbox-git.test.mjs`：声明根内 clone / status / commit、根外目录 403、绝对路径逃逸 403、超时连孙进程一起收掉。**截图器**（`POST /api/sandbox/capture`，`base-rs/src/render.rs`）：读声明根里的页面，只写声明根里的输出目录和一次性 profile；网络用 `Network::None` + 死代理 + host 规则关死；页面以 `data:` 来源交给 Chrome（不透明来源读不到 `file://`，也跳不过去）。渲染器是唯一被允许在**用户临时目录**里绑 unix socket（浏览器的进程间会合）和注册 `com.google.Chrome.` 前缀 mach 服务的执行者——两项都只按声明放行，TCP 监听仍然一律不许；浏览器自己的沙箱不再套一层（嵌套起不来，`--no-sandbox`，边界归基座）。产品侧 `server/crew/screenshot.js` 只剩端口：产品说截哪份、放哪里，`previews.js` 决定什么时候截；组合根把基座客户端注入进来，测试进程注入本地替身。测试 `base-rs/sandbox-capture.test.mjs` 用真实 Chrome：出图且尺寸对、`file://` 图读不到、页面里的远程资源一个也发不出去、根外路径和输出目录被拒、超过 2 MB 的页面如实回“没有图”。代价：相对资源不加载，预览需自包含；超过 2 MB 的 HTML 跳过预览。**目录变更事件已删除（2026-12-02）**：产品从未消费 `work.changed`；`work_watch` 已从基座移除，目录变更不再作为回合事实。**资源上限与声明**：单文件上限由租约声明（`lease.limits.fileBytes`，默认 512 MiB，1 MiB–8 GiB），包装层用 `RLIMIT_FSIZE` 落到整棵进程树；进程数由看门人每 2 秒数一次**整棵进程树**（按 ppid 递归，不只看进程组——工具调用可以自己换组），超限连树带组一起停掉并把事实写进回执（哪种上限、量到多少、进程数；默认 128，最小 4），房间文案由产品渲染；双 fork + `setsid` 之后被过继给 launchd 的进程不在树上，这是已知边界；磁盘余量低于 1 GiB（`LODGE_MIN_FREE_BYTES` 可调）就不开跑。`lease.network: "none"` 的成员整轮不出网，没声明才走基座默认代理。**严格档是默认**：租约不写 `profile` 时，macOS 上走严格档——HOME 换成回合里的一次性目录，读只给白名单（系统、引擎安装、工作副本、临时目录、钥匙串），钥匙串目录链回真实位置供登录，引擎的登录与模型配置拷进这份一次性目录（pi 的 `auth/models/settings`、claude 的 `settings/.credentials/.claude.json`），git 全局配置指向空文件；**产品自己注册的 MCP 服务器**可以在服务记录里声明 `readRoots`（脚本所在的产品目录），严格档只放开这些声明过的读根——否则服务器起不来，工具在列表里、一调就错。交回内容随回合回执上交，不再需要写根。不放开整个 `/tmp`：只放开那一个目录。**链接出来的工作副本**：worktree 的 `.git` 只是指向源仓库的指针，git 的元数据在 `<源仓库>/.git` 里；严格档只放开这一层**读**（`status`/`diff` 要用），写仍然拒绝（提交归平台），源仓库的工作树（可能含 `.env`）仍在允许根之外。`plan.rs` 用真实 `sandbox-exec` 断言 `git status` 必须成功、`git commit` 必须失败。显式写 `profile: "standard"` 才放开读。Windows 没有严格档后端，那里没声明就仍旧走标准档。标准档与严格档共用同一个值和一个后端。**工作室也走严格档（2026-11-30 切换）。** 之前判定工具交不回方案，根因不是读根：门禁在每次成功调用后把完整入参写进固定的 `/tmp/lodge-gate-spool`（为了让沙箱外的 Lodge 读到同一份），而严格档的写白名单只到用户临时根（`$TMPDIR`），`/tmp` 不在里面，写失败把每次调用改判成 `ok:false`——规划师的 bash 正常、判定工具却永远交不回。入参改随回合回执上交后，门禁不再写任何文件；`base-rs/src/sandbox/plan.rs` 有一条回归把真实门禁脚本放进真实渲染的严格规则里跑 `initialize → submit_plan`，`npm run base:rs:pi:real` 也在真实 pi + 严格档下交回了方案，于是规划/执行/验收一起切到严格档。**codex 也在严格档里跑通**：它的配置从 `CODEX_HOME`（回合临时目录）读，凭据由基座读文件后注入 `DEEPSEEK_API_KEY`，不碰真实 `~/.codex`；真机曾经在启动时报 `Operation not permitted`，根因不是凭据，是 `/etc` 这个写法不在读白名单（只给了 `/private/etc`，而 Seatbelt 按打开时的路径匹配）。`plan.rs` 有一条回归把真实 codex 放进真实渲染的严格规则里跑 `mcp list`。代码里不再有按引擎的例外。某位成员需要放开时显式写 `profile: \"standard\"`——这是退路，不是默认。**能力契约**：边界之内 node 可执行、`npm test` 离线可跑、git 状态可读；git 提交必须被拒（`.git` 只读，提交归平台）；**本地监听默认不允许**；只有声明的 MCP 提供方（本机回环 URL，比如电脑操作桥）按端口放行，端口从服务器声明里取，不另开一张网；其余 MCP 走 stdio；装包、浏览器预览、推送不在默认契约内，走“按成员声明”。**基准可执行化**：`npm run check:sandbox` 用 38 条真实系统调用断言定义“优秀”（负对照 34 条、严格档 35 条）（标准档 + 负对照 + 严格档三遍）（读/写/连接/环境/信号/临时目录/静态入口），全绿才算达标；它跑三遍：沙箱开、沙箱关做负对照、严格档；关的那遍必须反过来（读得到、写得进、连得上），证明探针真的碰到了东西，不是读了个不存在的路径。它接进 `check:done`（macOS；其他平台如实跳过），红着就拦提交。
- **Windows 沙箱的参考实现（Claude Code / sandbox-runtime）**：官方文档现在仍写明“沙箱跑在 macOS、Linux、WSL2；原生 Windows 上命令不隔离”，原生 Windows 实现在开源运行时 `srt`（`srt-win.exe`）里，还是 alpha；Claude Code 2.1.311 的二进制里已带这套接线。做法：一次提权安装创建专用账户 `srt-sandbox`（一次 UAC），之后每个沙箱命令以该账户运行，会话期不再弹 UAC；网络用 WFP 过滤器按该账户的 SID 下发（机器级、按 sublayer GUID 隔离，端口范围与 loopback 必须和安装时一致，不一致就拒绝开会话；按 SID 过滤，装完不用注销）；文件边界用 NTFS ACL：profile 读授权但排除凭据库（SSH/GPG、云与浏览器登录、密码管理器、注册表 hive），拒绝项写成 deny ACE，清理靠 `srt-win acl recover`；进程再套 write-restricted token、Job Object 和 AppContainer。已知坑：Schannel 系的 TLS 客户端（`curl.exe`、PowerShell 的 `Invoke-WebRequest`、.NET `HttpClient`、`dotnet restore`、`winget`）在沙箱里连不上 HTTPS，官方说没有绕法；WFP 按 SID 匹配，系统服务流量和换 token 的进程不受管；读边界不隔离——任何沙箱会话都能读被保留的根；默认失败时降级成不隔离，要显式开 `failIfUnavailable` 才是 fail closed。可借的：网络策略按身份而不是按端口、一次提权安装、安装态与会话态的一致性校验、运行时放在可写范围之外。不借的：整份 profile 读授权（我们只需要成员自己的副本、回合临时目录和显式根）、默认 fail open（基座已经是 fail closed）、把 Job Object 当隔离（它只管进程树）。
- **失败诚实**：pi 把模型错误也按正常消息收尾（`stopReason=error`），基座把这种回合记成失败并带上原因，不当成空回复完成。claude 的 `result.is_error`、`subtype=error_*` 或 `stop_reason=error` 同样记失败；进程在给出 result 前退出时用 stderr 尾巴作原因，没有就写「claude 没有给出终态就退出了」。codex 只有 `turn.completed` 才算完成；`turn.failed`、顶层 `error` 后退出、或没有 `turn.completed` 的退出都记失败，原因取 error message 或 stderr 尾巴。注意：真实 codex 每次都会发一条 `item.completed` 且 `item.type=error` 的告警（例如模型元数据缺失），它不是终态，不能拿它把成功回合判死；只有退出时始终没有 `turn.completed`，才把这条 item 的 message 当失败原因。
- **审批卡：谁有通道谁问，没有的由网关问**。pi（和 ACP）有原生审批通道（`approvalReview`），越过边界的工具调用当场弹卡；claude 与 codex 没有原生通道，但外部 MCP 工具由基座网关在转发前问（`mcpApproval`），人拒绝就不执行。两者对外是同一张卡、同一套回答通道。原生工具仍按各自的边界处理：pi 的扩展会问越过边界的本地命令，claude / codex 的本地命令边界是沙箱的读隔离与出网白名单。能力面把这两件事分开报（`approvalReview` / `mcpApproval`），产品选人时两者任一为真都算“会先问”。
- **claude 的边界**：每回合 spawn 一次 `claude -p --output-format stream-json --verbose --tools <租约> --permission-mode bypassPermissions -- <prompt>`（`--tools` 是可变参数，`--` 把提示词留给位置参数）。没声明的回合 `--tools ""`；工具调用和结果映射成活动与回执，所以工作室里能交回方案/判定。**没有原生审批通道**（`approval_review: false`）；外部 MCP 工具由网关在转发前问（`mcp_approval: true`），其余边界是沙箱的读隔离与出网白名单；**不发内容增量帧**。空 model 不传 `--model`，由 CLI 自己的 `~/.claude` 配置决定厂商与端点；环境经 `scrub_env` 清掉 `ANTHROPIC_*` / `CLAUDE_CODE_*`，密钥由 CLI 自己读 settings。沙箱、low-disk、时间预算、stderr 尾巴和进程组/看门人沿用 pi 这一套；标准档与严格档（`profile: "strict"`）都跑通真实回合——严格档的 HOME 是一次性目录，沙箱会把 `~/.claude/settings.json`、`.credentials.json` 和 `~/.claude.json` 拷进去，端点和登录由 CLI 从这份拷贝读，钥匙串照常链回真实位置。
- **codex v1 的诚实边界**：每回合 spawn 一次 `codex exec --json --skip-git-repo-check --sandbox <mode> -c ... -m deepseek-chat -- <prompt>`，cwd 是成员工作副本，外面照旧套沙箱、low-disk、时间预算、stderr 尾巴和进程组/看门人。`<mode>` 在基座沙箱存在时是 `danger-full-access`：codex 自己的沙箱在我们的 seatbelt / Job Object 里起不来（`sandbox_apply: Operation not permitted`），工具会全哑；边界归基座，codex 只当搬用工。没有基座边界时才退回它自己的 `read-only`。**没有原生审批通道**（外部 MCP 工具由网关先问，`mcp_approval: true`）、不计工具预算、也不发内容增量帧。工具面与交回能力已经够进工作室；原生本地命令仍只靠沙箱边界。只接 DeepSeek：provider 配置由驱动写死（`wire_api` 只接受 `responses`），模型默认 `deepseek-chat`。凭据在 `~/.codex/deepseek.key`（权限 0600，内容是纯 key，可带一个尾换行）；基座读出、去掉尾部空白，**只给 codex 子进程**注入 `DEEPSEEK_API_KEY`（`command.env`，不进 `ENV_KEEP`，不全局设置）。文件不存在也照常 spawn，让 CLI 自己的错误成为失败原因。`CODEX_HOME` 指到回合临时目录，codex 的 session/日志不写真实 `~/.codex`。**严格档已验证真实回合**：配置从 `CODEX_HOME` 读，key 由基座注入环境；曾经失败的原因是系统配置走 `/etc` 这个别名、而严格档只放行了 `/private/etc`，补上别名后 `npm run base:rs:codex:real` 在严格档下跑通（普通回合 + 工具写文件）。
- **能力面决定成员能不能用**：`/api/instances` 的 `capabilities` 带 `tools`（能不能动手）、`contracts`（交不交得回）和两个审批事实（`approvalReview` 原生通道 / `mcpApproval` 网关审批）。成员选的引擎不会被悄悄换掉：显式选择保留；要动手的工作室执行官落在没有工具面或交不回结果的引擎上，建房直接拒绝并说清原因，不降级、不换引擎。
- **房间权限（产品层）**：`shared/room-policy.js` 是三项设置的唯一来源——改文件（直接改 / 每次改动都问）、上网（模型 + 允许的网站 / 只连模型）、外部动作（高风险动作先问 / 直接做）。新房间默认第二列；策略决定成员是否要在基座停下来问（`approvalOf`）和用哪个出口代理（`networkModeOf`：默认白名单，或只放行模型厂商的第二个代理 `egress::provider_allowlist`）。审批桥按房间策略决定哪些卡停下来；保存时逐成员落到基座，任一成员失败就把已落的退回。旧房间没有 `policy` 时按它们实际运行的方式读，不拿新默认改写历史房间。**能落地的范围**：只有支持按成员收窄工具面的引擎（目前是 pi）才能把“直接做 / 只连模型”落下去；其他引擎继续逐次问，房间里有这类成员时“只连模型”直接拒绝，不装成已生效。外部动作的“先问”靠命令分类器认常见模式（推送、安装、删除等），不认识的脚本可能漏；要每一步都问，选文件那一组的“每一步都问我”。
- 已验证：一间真实工作室在薄基座上从规划走到交付（`room-f656468c`，见验收日志）；claude 驱动在真实 CLI（本机指向 DeepSeek 的 anthropic 端点）上跑通一轮 `Reply with exactly: ok`；codex 驱动在 `codex-cli 0.172.0` + DeepSeek `deepseek-chat` 上、默认沙箱内跑通一轮 `Reply with exactly: ok`。外部 MCP 工具的网关审批已在真实 codex（0.172.0 + DeepSeek、严格档沙箱）上走通：卡出现、回答允许、`ping` 真的执行。仍缺：claude / codex 的原生本地命令审批（越过边界的 bash 仍只靠沙箱）、用户级 `mcp.json` 隔离、Windows 沙箱的真机验证（后端已按预建 AppContainer 槽位 + WFP + ACL + Job Object 写进 `base-rs/src/sandbox/windows.rs`，见 [operations](operations.md#windows-基座进行中)；装好前 `box` 报 off。可写授权按回合收回：参数包记录本回合授予的路径，引导进程退出时撤销，基座收尾再兜底。身份是每回合一个 AppContainer 槽位，并发回合各用一个，超过槽位数 fail closed。Windows 目标在 macOS 上做编译校验：`cargo check --target x86_64-pc-windows-gnu`）。
- **能力对照**：`server/base.js` 调用的每个端点（bots / groups / threads / events / instances / config / skills-library / mcp/servers / attachments / files / inputs）在 `base-rs` 都有实现；`server/base-slice.test.js` 的白名单即契约，新增端点是契约决定。

## 从旧基座借来的（值得抄的经验）

旧基座（OpenMausBot OSS）已从仓库与发布链路删除；它文档里的几条经验已经改写成我们自己的机制，留在下面备查（原文在上游仓库的历史里，不在本仓库）。

- **`--tools` 是替换，不是追加**：给 pi 传白名单会关掉名单外的一切，包括用来暴露 MCP 工具的 `codemode`。挂了 MCP 的回合必须把 `codemode` 带进名单（`base-rs/src/drivers/pi.rs`），否则成员能看见工具说明却调不到。旧基座的 pi 驱动自己挂 MCP，所以它的文档没有这个坑；我们用了 pi 内置 MCP，就得自己带。
- **名字不可用就是没选到，不回退成全部**：`native:*` / `mcp:server:tool` 选择器里，一个不存在的名字只代表没选到，不代表“那就全给”。基座的 `exclude_tools_of` 按这条翻译。
- **工具调用要落成事件**：Lodge 的判定靠活动消息里的回执（`submissionId`）取完整入参；只有文本流没有活动，房间就永远拿不到提交。`tool_execution_start/end` 要成对落，结束带 `ok` 与结构化回执。
- **模型错误也是正常收尾**：pi 用 `stopReason=error` 走 `message_end → turn_end → agent_end → agent_settled`，不看这个字段就会把 404 记成“完成 + 空回复”。终态必须带原因。
- **无副作用重试**：回合在**还没有正文、也没有工具调用**之前就断了（进程起不来、流中断、空转窗口到点），基座重发一次；退避 200ms 起、翻倍、±10% 抖动（对齐 Codex），重试在时间线上留一行“重试”活动。已经有输出或工具调用的回合不重试——重跑会重复写文件；被信号杀死的回合（用户中断、外部 kill）也不重试，那是有人要它停。pi 自己的 API 层重试（`willRetry`）仍由 CLI 负责，平台不叠第二层请求重试。
- **预算归产品，执行归基座**：数字（工具调用数、墙上时间、单文件与进程上限）由 Lodge 在 `shared/turn-budget.js` 声明，基座缺声明时用安全默认并执行，终态写清为什么停。**“还活着吗”不是预算项**：没有空闲窗口、也没有命令窗口，基座不再按“有没有输出行”判停——思考中的沉默是正常的。存活由监督面读基座心跳判断（模型请求在飞 / 工具在跑 / 最近有输出），只有心跳整个消失才 nudge、再 pause；房间自己没有存活时钟。**等待还要看得见**：岛和房间的行内状态直接写「谁 · 等了多久 · 在做什么」，心跳和派工预期是事实，超时窗口只是兜底。**平台等待是一份事实**：复核请求和派工送出时按成员写 `workRound.waits`（kind / owner / stage / expectedEvent / since / deadline），预期事件到达时清掉；人卡（决策 / 问题 / 审批）本身就是等待，`waits.js` 的 `currentWaitOf` 先人卡后平台等待，对外房间状态带 `wait`。`checkIdle` 每秒扫一次到期等待，只写一条 `wait.overdue` 事实和一句人话，不自动停、不自动重试；评测停住时读同一份，报告写“在等什么”，quiet 计时退成兜底。旧基座的 `runtime-contract` 还给过无进展止损的规则；我们保留它在 `progress.js` 里数“有没有产出”，不数消息条数。
- **轮次字段只能用 `updateRound` 写**：`updateRoom` 会拒绝 `ROUND_FIELDS`（usage、openQuestion、stages…），在事件回调或 attach 里抛错会把房间打断。已经踩过两次：聊天室 usage、工作室暂停时清 `openQuestion`。能写成回归测试的就写成测试。
- **重启路径要真的重启一遍**：房间 attach 失败只会在启动日志里出现一行，随后无限重试；一次真实的“杀进程再拉起”比十次单测更能抓到这类状态错层。
- **探测不等于可用**：`pi auth check` 只证明有凭证；模型请求仍可能 404。报告里写“探测到登录”而不是“可用”，并且把真实请求当唯一证据。
- **验收的通过条件要能被拒绝**：PASS 的 `falsify` 命令必须在复核副本里跑通；找到反例还判 PASS 要被拒。覆盖表的 `item` 要求原样抄契约，模型改写就会被拒——这两条都在真实工作室里拦住过不成立的通过。
- **停下来的回合不是交付**：digest 投影带基座的终态（`stopReason`），房间据此分路；被停下/失败的回合不写结果证据、不进复核。停进程由基座取消执行，或由监督面 pause 调取消；房间不按时间判停。
- **复核超时量沉默，不量干活**：复核定时器每到一个窗口先看验收员在这段时间里有没有自己的动静（工具活动、回答），有就重新起算；真静满一个窗口才结束这一拍。验收员跑一条三分钟的命令不该被当成“没回来”；它自己的回合另有基座预算兜底。
- **PASS 撞上不能重跑的证明是退回，不是等人**：交付提交的 `proof` 重跑失败时，验收员的 PASS 不成立，按验收退回走同一条返工路直接送回执行官（带上干净副本里的真实失败原因），房间不停在“等人点重试”。
- **复核与签收必须用同一套通过条件**：这次真房出现过“复核员判了 PASS、签收却拒绝”：签收要求 `proof.status = verified`（交付带能重跑的 `proof`），复核只重跑“已有的证明”，没有证明时等于零条、直接放行。现在复核在 PASS 前也看同一个状态，缺证明就当场拒绝，并说清“先让执行官补 proof”。一份事实只能有一个判定入口。
- **通过的判定不能被暂停闷死**：房间可能在等复核时被“连续无进展”暂停；判定到达后如果只是收口失败，房间就永久停在“已通过却收不了口”。复核通过先恢复暂停（`resumePausedForReviewPass`），系统收口失败要落一条系统消息，不能 `catch(() => {})` 吞掉。
- **失败的 attach 要拆干净**：attach 半途失败只标记断线，会把已建好的订阅/SSE 留在后台；每 30 秒重试一次就多留一批，实测一个进程攒了 200+ 条 CLOSED 连接。失败路径先 `detach` 再标记。
- **关闭必须有期限**：收到 SIGTERM 后 `server.close()` 已经执行、`app.stop()` 却卡在订阅上，进程会变成“监听了已经关掉、还占着端口”的僵尸。`shutdown` 用 5 秒上限兜底，到点照常退出。
- **诊断先读账本**：两次把已经正常收尾的回合当成“卡死在模型请求”——一次是 `codemode` 被关掉（规划师自己在 digest 里写了原因），一次是复核接口传错了阶段序号。终态、digest、stage 状态都在库里，先读再下结论。

**不要照搬的部分**：team cloud、phone、composio、meeting、例程这些宽度是它服务多个产品换来的，Lodge 不用。复用其代码要保留 Apache-2.0 的 `LICENSE`/`NOTICE`。

### 旧基座文档里已经写明的坑（我们不必再踩一遍）

下面每一条都出自它自己的文档，括号里是出处；右边的“我们的对应”是已经踩过或写进机制的。

- **验证只在隔离环境动**：`AGENTS.md` 写明先在隔离夹具里验证，绝不拿用户的真实应用和数据做写操作。我们踩过：`check:done` 的端到端 Lodge 连上了 8798 的真实薄基座，把房间的 bot/群清空。
- **一条规则要落进类型、测试或 lint**：`AGENTS.md` 的注释规则说，需要一段话解释的“意外”应该改代码；规则放类型/测试，不写进提示词或注释。对应我们的“能落成门禁的不靠自觉”。
- **崩溃循环要收敛成一次事故**：`docs/team-incidents.md` 给重试上限（同一线程重试两次，第三次停下解释；一小时五次后静音）、迟到报告不能重做已经完成的工作、停掉的工作不算事故。我们踩过：复核超时 → 重做 → 又把旧证据送审，反复循环。
- **终态只写一次，唤醒只看终态**：`docs/runtime-contract.md` §2。我们已按这条做（`claim` 一次终态、`turn.completed` 只是投影）。
- **无进展止损的规则**：`docs/runtime-contract.md` §2——连续两次没有成功工具调用、或同一错误三次，判 `stalled`；执行预算才是兜底。我们只做了计数预算和墙上时间，规则留给 Lodge 的 `progress.js`。
- **同一对话的回合不重叠，子任务只能向下派生**：`docs/runtime-contract.md` §2（拒绝把工作派回祖先、同请求去重）。我们已有 per-thread 互斥；去重留给 Lodge。
- **工具选择器语义**：`docs/tool-selection.md`——名字不可用就是没选到，不回退成全部；Allow/Exclude 的边界各有上限。已在基座的 `exclude_tools_of` 里照做。
- **读自己的文件不问人**：`docs/approval-levels.md`——bot 读自己的说明书、技能、记忆和对话目录永不弹卡；别的都要显式授权，Full access 下请求方可以替人回答。我们的审批卡还没做到“按自身目录自动放行”，先记下。
- **沙箱只给这一回合该看见的**：`docs/bot-box.md`——只有工作目录和 bot 自己的目录、私有 `/tmp`、别的 bot 的数据不存在；依赖 CPU 计数的程序会因 `/sys` 缺失自杀（exit 134）。我们的 macOS 沙箱按这条收边界；第二平台是 Windows（Linux 不做），Windows 后端还没做，`box` 字段如实报 off。
- **暂停是一个开关，拒绝要说怎么恢复**：`docs/pausing-bots.md`——暂停立即停掉所有在做的事，新工作被拒绝时写明“已暂停、如何恢复”，不静默丢。我们的“无进展暂停”目前只写一句“可以接着聊”，还没做到逐条交代。
- **钱按回合结算一次，封顶从内存判断**：`docs/verification/spend-cap.md`——回合一旦 settle 就计费，不能因为落库延迟重复记账；到顶后所有入口一律 409。我们的用量只有基座一份账本；**每轮默认 500 万 token**（`DEFAULT_ROUND_TOKEN_BUDGET`），开轮时显式给 `budgetTokens` 可改。费用上限（`DEFAULT_ROUND_BUDGET_MICRO_USD`，5 美元）只在引擎上报成本时生效——今天的引擎只报 token，所以真正兜底的是 token 那一条。**额度用完只有一种收场**（`server/crew/rounds/budget.js`）：把房间停成 `pauseReason: budget`、落一句系统消息、发一条事件；工作室开阶段、聊天室再开一轮、用户直接发消息都调这一个入口，谁也不再各写一份。**暂停不是死锁**：人点「继续」是决定再花一轮，上限加倍（`nextBudgetTokens`），否则点完下一句话会立刻又停。**花钱入口有门禁**：`server/crew/spend-gate.test.js` 登记了所有能叫醒模型的地方（`live.send` / `sendToMember` 等），开新活的一律要求 `pauseForBudget` 在场；新增一个没登记的调用就直接红，约定不靠自觉。
- **界面和文案的硬规则**：`DESIGN.md`——安静、说人话、每个状态都要设计、不新增设置、不新增打断、借感觉不借形式。和 `docs/design.md` 同一条思路。
- **本机只监听回环，变更要有一次性能力**：`SECURITY.md`——服务只绑 127.0.0.1，公开变更需要桌面每次启动的能力令牌或配对会话。我们目前同样是回环 + action token。
- **不做**：把房间规则塞进基座；为了性能重写模型协议；为了对齐上游去补基座用不到的功能。

## 从 Antigravity 2.0 对照来的

Google Antigravity 2.0（2026-05）是同一类机制的另一份实现：桌面编排台 + CLI + SDK，动态子 Agent、`/swarm`、`/teamwork`、每个子 Agent 独立 worktree、审批冒泡到父会话。只取机制做对照，不取分层。

- **它有的，我们已经有**：子 Agent 生命周期（回合终态 `completed/stopped/failed/expired`，中断有终态，重启把 running 补成失败并写原因）、fan-out 汇总（工作室并行工作包用 `allSettled`，失败暂停房间而不是假装完成）、每成员独立工作副本（外加 seatbelt、每回合引擎目录、出口代理）、审批分层（房间三项 + 角色权限 + 外部动作分类器）、逐条工具活动与用量账本。
- **审批超时不借**：它的模型是“等人审批 / 超时到期”两种终局；我们的超时只暂停房间、卡保持 pending，人回答后原地恢复，先答后超时与先超时后答各只生效一次（`server/crew/kernel/live/approval-bridge.test.js`）。超时替人拒绝等于平台替人做决定，不采纳。
- **唯一待证实的差异**：它的并行项一个失败会取消兄弟；我们是一个失败暂停房间、兄弟把自己那一回合跑完。差别是暂停后是否继续烧 token。按摩擦账本处理：真实房间出现兄弟回合在暂停后继续跑，再改；改之前先把“取消兄弟”的语义定清楚（取不取消、取消写不写失败终态、算不算房间失败），不顺手抄一行 `Promise.race`。
- **不借的**：产品/harness/编排/模型一体的分层（我们的边界是基座只管会话，编排留在 Lodge）；跑编排脚本前逐份人工批准（我们的契约是人只事后否决）；绑定单一厂商、闭源的 SDK。

## 数据与真相

- SQLite `room` 存长期工作室、成员、工作区和 `idle/active/paused/stopped`；`work_round` 存一轮的目标、计划、阶段、门、决策、费用、预算和交付；`project` 存轮次分组和北极星。
- `messages` 存时间线并带 `work_round_id`；`work_round_id=NULL` 是房间级消息，当前视图会带上它，旧轮详情只读该轮。工作室消息写入时归到当前轮，轮次结束后到达的消息归最后一轮；聊天室保持房间级连续。证据和结论都是消息。
- `room_event` 存结构化轮次/运行时事件，带 `idempotency_key`；`assignment` 存房间内交接并带 `work_round_id`。旧轮和新轮在存储上就分开。
- `work_item` 是唯一的持久队列：定时、审批、重试和恢复都走它，带 `attempts/max_attempts/available_at/lease_until/lease_token/dedupe_key/last_error`。`enqueueWork` 是唯一入口，同一个 id 再投一次表示重设到点时间；轮次结束时同事务作废属于该轮的待办，领取过期后按退避重试，耗尽即死信并通知人。`dedupeKey` 只在 pending / leased / done 时挡重复：工作项变成 failed 时清掉 key，同一意图的重试能重新排上，不会被死信永久占位。
- 轮次快照带 `applied_seq`：`work_round` 行记录已经应用到的 `room_event.seq`，事务里随最后一条事件推进；老库打开时补列并把水位回填到已有事件（快照视为当前真相）。等待事实走 `shared/round-reducer.js` 的纯转移 + `rounds/command.js` 的语义事件；其余轮次写入也全部收进同一个命令层：`applyRoundChange(store, roomId, mutate)` 把变化算成结构化变化集，事件按域命名（`plan.applied` / `stage.applied` / `delivery.applied` / `review.applied` / `turn.applied` / `usage.applied` / `pause.applied` / `round.applied`；域从域事件前缀或变化字段推断，可显式指定），payload 为 `{ changes: [{ field, from, to } | { field, from, removed }], stages?: [{ stage, from, to }] }`；阶段只改状态时不重写整份数组。reducer 应用后写回快照，快照和事件同事务。阶段状态另由 `shared/states.js` 的 `STAGE_TRANSITIONS` 校验：from 必须等于当前状态，to 必须在表里；同一写入没有 `stage.*` 意图事件会被命令层拒绝。旧日志的 `round.patched` 与 `{ fields, removed }` 仍认。除命令层和 store 定义外，源码里不允许出现 `store.updateRound(`（`round-command.test.js` 扫描拒绝）；域语义事件随后按域替换补丁，不改变写入路径。复核会话用同一通道写检查点 `review.synced`（`workRound.review`），重启后从投影恢复请求事实，迟到判定仍能处理。
- 调度器不认识房型：到期项交给 `live.handleWork`，房型按 `kind` 处理自己的活（`approval`、`chat.round`）。新增一种长期动作只需注册一个处理器，不改调度器和存储。存活不在队列里：回合停滞由监督面按心跳 nudge/pause，阶段截止和交接租约已删。
- 基座是跨数据目录常驻的：Lodge 创建 bot/群时带 `lodge.instance`（由数据目录规范路径派生），启动回收只删本实例盖章、且当前房间没有引用的资源；其他实例的一律不碰。无归属的旧资源只有 `LODGE_CLEAR_BASE_ON_FRESH=1` 时才按旧规则清一次，名字和路径不再用于判定归属。
- 工作室的四类入口（HTTP 动作、gate 工具、持久队列、回合捕获/规划师回合）共用一张“动作 × 状态”表：命令目录在 `shared/studio-commands.js`，入口侧的适配在 `rooms/studio/round-gate.js`。表回答三件事：允许、拒绝（带原因）、或者现在不行等人（`wait`）。队列拿到拒绝时，轮次/阶段过期的动作直接丢弃（记一条 `work.dropped`），房间在等决策或回答时推迟 30 秒再来。队列只认“到点了”，不等于“这一步还要它”——真房出现过决策卡刚开、上一拍的返工还是把执行官派了出去。
- 聊天室也有持久时钟：一轮讨论进行时占一条 `chat.round` 工作项，`chat.turns` 落了已发言次数；进程重启后从下一次发言续跑，不把整轮从第一句重来。发送前先落 `chat.pending`（第几回合、谁、之前的消息 id）；重启时用它在基座历史里找已经到达的回复，找到就补账，找不到只记一次未回应，不重发。
- 交接只记事实；存活与停人归监督面。阶段截止和交接租约已删，不再入队；一个回合跑太久由监督面按心跳 nudge/pause，资源上限由基座 `maxMs` 兜底。
- 存储拆成 `store/` 仓库：`work.js`、`rounds.js`、`timeline.js`、`assignments.js`、`projects.js`；`store.js` 只做打开、组合和房间视图。房间写入和轮次写入是两条显式路径：`updateRoom` 只写房间自己的字段，`updateRound` 才读写当前轮次；终态轮拒绝写入。轮次字段清单在 `shared/work-round.js`，两边共用。开新一轮时轮次和用户消息在同一个事务里落库，收口时结论消息和轮次完成也在同一个事务里落库；启动失败可以安全恢复。HTTP 动作按动作族放在 `actions/room/{lodge,run,admin,round}.js`，`room-actions.js` 只做分派，`service.js` 只做组合根。
- `SCHEMA_VERSION=8`；版本不一致直接拒绝启动，运行 `npm run data:reset` 重建。旧数据不迁移、不留兼容字段；同一份状态只有一套读法。
- 历史检索是房间自己的索引：`message_fts` 在消息追加/更新时维护；`searchMessages(roomId, query, {limit, before})` 只在本房间查，跳过活动噪声。规划师最多拿到 4 行只读简报，命中的消息 id 记 `history.brief`，只作参考，不是新指令。
- 基座幂等键 `meta.baseId` / `meta.sendId` 有表达式索引；流式收口和回显对账按 id 查一条，不再为了去重把整间房读进内存。长聊天的成本随新增消息增长，不随历史总量平方增长。基座自己也按 `(group, sendId)` 落 `send_receipts`：同一 `sendId` 在 running / completed 时重投返回原受理，不再起第二个回合；failed / stopped / incomplete / expired 不挡下一次尝试。
- 房间目录 `transcript.jsonl` 先追加并 fsync，再写 SQLite；轮次级目标、结论和证据文件可重建。
- 当前用户是全局资料（`profile` 表一份），房间展示和 agent 上下文从它读，不再各存 `humanName`；改昵称后下一次快照即全局生效。
- 一轮完成只结束这一轮：工作室回到空闲；下一轮在同一工作室开，旧轮保留为可回看的轮次。
- 没有全局成员表，也没有全局 Assignment 表；成员和交接跟着房间走。证据与 verdict 正文留在消息里，Assignment 只存引用。
- 记忆只存指针和结论：目标、结论、改动文件路径、退回理由和 commit；不存文件正文、附件内容或 `.env`，写之前统一脱敏。
- 秘密脱敏走 `shared/secrets.js`：提示词经 `sanitizeUntrusted`，证据在入库前，记忆在写入前，日志经 `server/crew/log.js`；`systemNotice` 只把人需要看的一句写进时间线。
- 规划师和验收员的只读副本永远不含 `.env`；执行官才拿本地环境。普通目录、git worktree 和原地目录三条路径都有测试固定。
- **成员副本的生命周期只有一个拥有者**（`workspace/copies.js`）：探活、刷到某一拍、坏了就地重建都由它决定，provider 只提供机制；复核发起和对账器都只问“现在是什么状态”，不再各自实现一遍探活和重建。创建和销毁仍各只有一条路（`members/add.js`、`members/remove.js`）。每个注册的工作区实现都要过同一份副本端口一致性测试（`workspace/provider-copies.test.js`：探活、刷新、重建三只脚都在，且从无到有、删掉后恢复、重复刷新都成立）；新 provider 漏一只脚在提交前就红。返回的是操作之后世界上真实的状态，不是调用声称做了什么——provider 在路径越界时会静默不动，只有回来再问一次才不会被它骗过去；执行官的工作副本坏了只报不删，能重建的只有派生副本（验收员）。
- 通知只给真正等人处理的事：进度、重试和后台建议不弹；同一间房 5 分钟内不重复，规则在 `shared/quiet.js`。
- 存储实现可替换，但业务真相必须落在支持约束与事务的持久存储。

## 状态图

```text
房间  idle / active / paused / stopped / archived
  └─ 轮次  planning → active → completed / rejected / failed / superseded / stopped
       ├─ 工作室  阶段 pending → active → passed
       │            └─ 交接  sent / submitted / closed 事实；谁在动、等谁、卡没卡由 work-state.js 投影
       └─ 聊天室  discussing → summarizing → concluded → discussing
```

- 三层是事实：房间、轮次、房型状态。交接只记事实（派了、交了、关了），没有状态机；`work-state.js` 回答“这一刻谁在动、在等谁、算不算卡住”，界面、停因和对账都读它。`stageStatusOf` 的 `blocked/waiting` 和注意力里的“等你处理”是派生，不是第四层。
- 房间主时间线只有三个角色的消息和结果卡；系统交接、阶段回执和完成记录留在后台账本，不作为成员发言展示。规划师每轮用自然中文说计划：先结论，再按格式分点（下一步和交给谁 / 怎么算过 / 做完是什么样），不套模板标签；正常派活由系统私下投递，不再叫规划师重复一句话。
- 注意力只列真正等人动手的事：审批、提问、阻塞、冲突、退回、超时和规划师交给人处理。`review`（验收员在看）和验收通过后的 `signoff` 只是进度，带 `actionable: false`，不进入待处理队列、不弹通知、不把灵动岛变成“等你决定”。验收通过不再需要人确认。
- 轮次终态不回退；退回是重新打开阶段或新建交接，不改终态记录。
- 工作室的验收通过/退回、交接的下一棒由 `relay.js` 决定；聊天的阶段转换由 `rooms/chat/state.js` 的表决定。
- 读模型只在 `shared/room-status.js` 和各房型自己的状态模块；界面不拼状态。岛的状态映射见 [design.md 的「灵动岛」](design.md#灵动岛)。
- **列表读摘要、详情读全量**：`/api/state` 对没打开的房间只读最近 150 条消息和 120 条交接（停因和注意力要用这两样），打开的那间用 `?open=` 或 `GET /api/rooms/:id` 单独取全量；房间一多，把每个房间的整段历史都搬进每次快照的端点会第一个塌。
- 共享状态不是一个大对象：`shared/states.js` 定义值，`shared/room-status.js` 用一组纯函数回答“房间在哪、轮次在哪、现在是否已交付、这一步/聊天在干什么”。消费者按问题取，不拿一份包含所有字段的快照；`presentRoom` 只组合投影，不复制状态。
- 这样做的代价是消费者可能组合错（比如把历史交付当成当前交付）；用状态目录、单一读模型和测试约束，而不是靠一个万能对象兜住。
- 加成员只影响之后的派发和复核；当前阶段的 assignees 和在跑的复核轮次固定，规划师唯一且不能移除。

### 状态是投影：单写者、不变量、影子

- **真相是事实**（消息与事件），`stage.state`、`round.status` 是它们的投影；从时间线能反推“这一步到底有没有结果”。
- **单写者是存储**：`store.updateRoom/updateRound`。所有入口都从这里落库；组合根注入 `roundGuard`，在 mutate 之后、提交之前跑（`server/crew/rooms/studio/runtime/state-guard.js`）。
- **不变量**：至多一个 active 阶段；终态轮次没有 active 阶段；方案的每个阶段落到轮次；至多一个规划师；电脑工作区至多一位执行官。
- **影子投影**：已通过的交付阶段必须有这一步的 `evidence` 事实；不一致记 `state.violation`，不复制复核逻辑。
- **示例房是夹具**：`demo: true` 的房间不参与判定。它的状态是给人看的样例，没有引擎维护、也没有结果证据；用真实房间的不变量判它，只会让新用户第一次打开就看到坏房。真实房间照旧严格。
- **模式**：默认 strict（回滚并抛错）；`LODGE_STATE_GUARD=shadow` 只记事件和日志、不拦，用来排查一条告警是不是真的。
- **拒绝要有出口**：非法转移必须是一个返回值或一条消息，静默 `return` 不算；能同步判定的让 gate 工具直接回给模型。
- **边界**：不变量只守我们想到的规则；它把“错得无声”变成“错得可见/写不进去”，不保证零错误；外部失败（工作树被删、基座挂掉）仍在。
- **基座不参与**：房间状态机属于 Lodge；基座只有回合生命周期。
- **下一步**：业务命令目录（`submit_plan / rework / verify / signoff` 收成一张数据表），gate 工具同步返回拒绝；strict 下的违例先补成测试或门禁，不靠“下次注意”。

## 轮次生命周期

- 状态：`planning | active | completed | rejected | failed | superseded | stopped`。终态不再回退。
- 同一房间最多一个 open round（数据库部分唯一索引）；`room.activeRoundId` 为空或指向 open round。
- 开始、完成、停止、退回、失败、作废都走同一条事务：更新轮次、清 `activeRoundId`、设 `lastRoundId`、房间回 `idle`，再写事件。
- 完成要求所有阶段 passed 且没有未终态交接；失败只结束这一轮，不把房间变成终态。
- 房间暂停不改变轮次状态；恢复继续同一轮。顺序是停止 → 归档 → 删除：运行中的房间不能归档；暂停的房间可以直接归档，归档时走 `stopRound` 把这一轮正式停掉；未归档的房间不能删除。归档设 `archivedAt`，恢复回到 idle，不重新打开终态轮。
- 运行时按 room+round 生命周期创建和释放；停止、完成、归档、删除都会清掉 stage timeout、自动重做和待确认卡。`rooms/studio/runtime/turns.js` 只做装配，结果收集、规划师决定、回合采集和重启续跑分别在 `rooms/studio/runtime/` 的四个模块里。
- 回合和帧的采集有账本：`frame_claim(room_id, key)` 记“这一份已经落过”，基座重放、重连、重启后再送来一次也只会落一次；账本随房间一起删。SSE 游标存在 `.data/base-cursor`（`streamId:seq`），只用来让重启后的第一条连接尽量接着上次，不作为业务真相。
- 状态读模型：`roomStatusOf` 只返回 `idle/active/paused/stopped/archived`；`roundStatusOf` 管轮次；`idleDelivered` 表示当前是否已交付；`stagesCompletedOf` 表示所有阶段是否已经走过；`stageStatusOf` 把阶段状态和阻塞、待回答、待拍板收成一个词；`chatStatusOf` / `chatStartedOf` 把聊天阶段、运行标志和首条发言收成一个词。界面和记忆写入都只读这些函数，不自己拼状态。
- 状态目录：`shared/states.js` 是唯一清单，收拢房间、轮次、阶段、交接、聊天、work item、审批、复盘记忆、注意力和交接消息等状态与转移表；服务端和共享层的状态读写都从这里取常量，`shared/states.test.js` 还会扫源码，防止裸状态字符串回潮。
- 事件覆盖：轮次开始/终态、阶段派发/通过/重做/退回、交接的每次状态变化、聊天的每次阶段变化都写 `room_event`；`round.started` 带阶段快照。事件只做审计和重放，不回写业务状态。
- 只读重放：`npm run replay:round -- --room <id> [--round <id>]` 从事件重建阶段和交接状态，和当前数据库对比；只报告差异，不改状态。实现见 `server/crew/rounds/replay.js`。聊天室用 `npm run replay:chat -- --room <id> [--round <n>]` 把 `chat.round_started / speaker / summary_started / conclusion / continued` 和消息串起来，回答这一轮谁说了什么、结论从哪来；重启补账事件只进事件流，不参与重放；实现见 `server/crew/rounds/replay-chat.js`。

### 长任务

长任务按“回合链”处理，不按单个回合的超时处理：

- 回合的租约随活动续；看门狗按进程、磁盘、内存的硬上限停，不按“安静多久”停。停下的回合带输出尾部、出网账和回执。
- 一次交接可以有多条回合；每次回合的终态是事实，交接本身不因一次没交回就判死。重启按未收口的交接和最后一条证据续跑，`frame_claim` 防止重放。
- 预算和保险丝断掉是停因，不是卡住：房间把它写成可读的原因，并交回人决定继续、换路还是收工。
- 目标态（见 `docs/bots.md` 的「assignment 表：先不删」）把“一次交接、多次尝试、claim id 认领、关闭即开下一条”做成结构，长任务不依赖任何一处超时。

## 两种“交接”

- **交接简报**：聊天结论进入工作室的输入，字段是 `handoffBrief`（主题、共识、分歧、未定、约束、待办）；建房请求和房间记录都用这个名字。它不是房间内的成员接力。
- **工作拍**：房间内的一次派活，持久对象是 Assignment；Handoff 指“把这一拍交给谁”的动作，`handoff` 消息只是它的界面投影。验收员各自算一拍；交给人的 `handoff.human` 不算工作拍。

## Assignment

发起人、接收人、阶段、原因、brief、状态、结果、证据引用、裁决引用、父交接、时间戳。

- 接收人是房间成员；同 id 对应同一次交接，重复创建返回原记录，不覆盖证据。
- **一拍的身份由平台从账本事实派生**（`delivery/handoff.js` 的 `beat`）：`{fresh:true}` 是“就是要再发一次”，每次生成新身份；`{message|evidence|verdict:id}` 指认账本里已存在的一件事，同一件事重投幂等；`{attempt:n}` 是同一步同一位成员的第几次重试。调用方不能传自拼的字符串——真房里被吞掉的交接，都是两个不相干的动作凑出了同一个键；认不出的形状直接报错，不悄悄退化成“没有拍”。
- 状态链：`created → sent → reported → passed`，另分 `failed / rejected`；只通过一个 transition 入口改，校验和写入同一事务；终态不回退，唯一例外是送达失败（记录上 `deliveryFailed` 为 true）：同一拍重新投递成功后回到 `sent`，不新建记录，重试前清掉 `finishedAt`、上次错误，并用这次传入的 brief/context 更新账本；工作失败不能走这条路。
- 交接原因：`dispatch / rework / retry` 是工作交接；`review` 是执行官交给验收员复核；`summary` 是验收通过后交给规划师收尾；`decision` 是退回后交给规划师做例外决定。
- 人不是房间成员：交给人的交接写 `handoff.human` 事件，不硬塞成 Assignment；交接事件里带 `reason` 和 `actionRequired`。
- 复核轮次在发起时把验收员固定到 `stages[i].reviewers`；之后加验收员只影响下一轮，不回头要求新成员对上一轮的证据补判定。
- 加成员只影响之后的交接：只能加执行官或验收员，规划师唯一且不能移除；当前阶段的 assignees 和在跑的复核轮次不改；有未结束交接的成员不能移除。
- 派发状态和阶段任务从 Assignment 现算，不写回房间；交接卡按 id 找记录，按引用取证据。
- 返工指向被退回的那条；复核指向被复核的执行；收尾和例外决定分别指向刚才那条复核。
- 历史分页 `GET /api/rooms/:id/assignments`；每房保留最近 2000 条终态交接，未收口的不清理。
- **webhook 入口**：房间动作 `webhook`（enable/rotate/disable）把令牌写在房间上；`POST /api/webhooks/:room/:token` 是唯一不走桌面动作令牌的写入口，鉴权就是那个令牌（常量时间比较），按 `id` 幂等。消息作者是 `webhook`（界面显示「外部事件」）；聊天室因此接话，工作室只记录。
- **每一棒的事实必须装齐**：任务包和提示词按 `docs/bots.md` 的「任务链完整性」渲染；缺字段是产品缺陷，不靠提示词补。测试锚在 `handoff-matrix.test.js` 与 `resume.test.js`；续接重发完整任务包，不只发一句“继续”。

## 状态与事件

- **真相是状态表，不是事件流。** 房间、轮次、阶段、交接、聊天阶段、work item、审批都是显式状态；`room_event` 是追加日志，用于审计、幂等和重放，不用来重建全部状态。这不是完整的事件溯源。
- **事件覆盖**：房间创建、暂停/恢复/归档/成员错误，轮次开始与终态，阶段派发/通过/重做/退回，交接的每次状态变化（含复核、收尾、例外决定），交给人，复核请求/判定/超时，结果证据，自动重做停止，聊天阶段变化、总结和重启补账（`chat.turn_recovered` / `chat.turn_missed`）、历史简报（`history.brief`，只记命中的消息 id）。
- **没有做的事**：没有 command/projection 两套写路径，没有事件版本与 upcaster，没有事件级快照；事件保留上限 5000 条，旧事件会被裁剪；交接事件在状态提交之后写，写失败只警告、不回滚业务状态。
- **线程跟着主人走**：删掉 bot 或群时，若这条线程不再被任何 bot/群引用，它的事件、回合、用量、卡和会话在同一个事务里一起删；基座启动时再扫一次旧库留下的孤儿线程，真的删掉了才 `VACUUM` 把空页还给磁盘。不级联的话，删房间只删了入口，历史永远留在库里（真库：74 MB 里 11 万条事件属于已经不存在的线程）。活着的线程一条不少。
- **重放范围**：`npm run replay:round` 只重建工作室一轮的阶段状态和交接状态，不重建消息正文、verdict 内容或证据文件；`npm run replay:chat` 只把聊天轮次事件和已落库的消息对成时间窗，回答谁说了什么、结论从哪来，不判断结论对不对，也不重跑模型。`round.started` 带阶段快照；没有快照的旧轮次只能重放交接并给出 warning。两种重放都只读，不改写状态；缺失的结论或发言只报 warning，不补造。
- **项目状态**：project 只是轮次分组和北极星，没有独立生命周期；它不参与门禁、不执行、不验收。页面上说的“进行中/已交付”是最近一轮的轮次状态，不是 project 状态。project 记录里没有 status 字段。
- **扩展路线**：如果“可追溯”成为产品需求，只对轮次生命周期做事件溯源（事件成为写入口，补事件版本和快照），消息、证据和交接仍保持状态表；不把整间房的数据改成事件流。

## 后台队列

- 后台动作只有一张表：`work_item`。定时、审批超时和聊天轮次都写这里；没有第二套 timer 表。
- 基座群队列只管已经送出消息的排队和插话（`steerRoomQueue` 三态：steered / refused / indeterminate），不是任务队列；任务派发仍由房间义务推进，`work_item` 只放定时、审批和聊天轮次，不新增第二套待派发队列。
- 先落库再执行：调用方写入 `work_item` 后才返回；处理器由 `rooms/scheduler.js` 领取。`id` 必须稳定；需要按来源去重时传 `dedupeKey`。没有 `dedupeKey` 时，同一个 `id` 再投是重设到点时间，会重置 attempts。
- 当前生产入口：
  - 审批超时：`approval.id`
  - 聊天轮次：`chat-run:<room>:<round>`
  - 常驻承诺：`promise.tick:<room>:<nextAt>:<version>`
  - 邮件投递：`email.send:<room>:<round>`
- 每房单活、房间之间并发：调度器用 `running` 集合占住房间，慢聊天不会挡住别的房间的审批或截止；租约 60 秒，过期回收，失败按 1s→300s 退避，最多 3 次。
- 还没进队列：webhook 和基座 routines 尚未接线。用户消息和直接 `@` 走请求路径，不是 `work_item`，只有成员正忙、基座 409 拒收这一个例外：点名/群发的那句先落成待发（`meta.pending`），排一条 `chat.resend` 等成员空出来重投，等待不计尝试，超过 2 小时标成「没发出去」；和 Lodge 自己说话是问答，原地等它说完（最多 20 秒）再问，不排队。聊天靠 `chat.pending` 和 `chat.round` 续跑，工作室靠轮次、Assignment 和回合事件续跑。
- 新接一个外部来源时，先给它稳定的 source id；没有稳定 id 就用 `dedupeKey`。不要为它新建第二张收件箱或计时器表。

## 常驻承诺（定时）

定时不是一张 routine 表，也不是第二个调度器；它是房间上的一件“说好的事”，复用同一个 `work_item` 时钟和普通轮次。对外叫「说好的」或「每周给你」，代码里是 `room.promise`。**当前只支持工作室、每周/每天、本地时间、一个房间一件。**

- 形状：`room.promise = { text, schedule: { every: 'week' | 'day', weekday?, at }, delivery: { channel: 'room' | 'email', to, mode: 'always' | 'changes' }, status: 'active' | 'paused' | 'stopped', nextAt, runs, misses, lastRunAt, lastRoundId, lastRunStatus, lastChange, version }`。`text` 就是下一轮的目标；`delivery` 只是一次投递，不改变轮次。
- 到点：`work_item` 里一项 `promise.tick`，id 带 room、nextAt 和 version；到点启动一轮普通轮次；开跑前再读一次版本，用户暂停或改口就不开。同一时刻只有一项 tick，房间忙就不开，不排队也不并发。
- 忙、暂停或房间停着：这一期跳过，记 `promise.skipped`，不排队；下次到点再来。关掉应用错过的到期项，下次打开补一次，并在房间说一句「这一期是补上的」。
- 连续没开起来：跳过和启动失败都记一次 `misses`，成功开跑清零；连续 3 次没能启动就把承诺置为 `stopped`，不再排下一期，房间说一句「这件事停了；要跑就重新开始」。人重新开始是一段新的连续计数。
- 启动失败：记 `promise.failed`，不重试同一期；排下一期，并用一句人话说没开起来。
- 归档 / 删除：归档把活动承诺置为 `stopped`（`stoppedReason: 'archived'`）并取消已排的 tick；删除同样先取消 tick。取消归档不会自动恢复，要人按「重新开始」。
- 控制：现在跑一次（同一条 tick，`manual`）、暂停/恢复、改一下、不做了；恢复和改口都会重新算下一次。
- 对比：一期交付记一个内容指纹（结论 + 文本产物 + 文件路径），记 `lastChange = first | yes | no`；卡片说“第一期 / 上次有变化 / 上次没变化”。指纹不含轮次 id，同样的内容跨轮仍算没变化。
- 邮件投递：承诺的 `delivery.channel === 'email'` 时，一轮交付后平台排一条 `email.send:<room>:<round>`（dedupe 同 id），正文优先取这次产出的文本，其次取结论和文件路径；发件箱是 `work_item`，重试 3 次，成功/最终失败都记在承诺上。`mode=changes` 时，没变化不发，只说一句“这次和上次一样”。地址和密码来自设置界面的 `~/.lodge/smtp.json`（600）或 `LODGE_SMTP_URL` / `LODGE_EMAIL_FROM`，不进房间、不进提示词；设置接口只回连接状态和发件人，不回密码。
- 本地时钟：由 `rooms/scheduler.js` 领取；关掉应用不跑，下次打开补一次；没有后台常驻，也没有云。准点送达要后台代理，目前不做。
- 边界：只在工作室；承诺不能绕过审批、预算和外部动作门禁；主观任务仍靠第一期人看，不假装客观。YouTube/GitHub 的“找什么”由这一轮的目标和成员的只读网络工具完成；平台不另建趋势 API，也不把来源写死。
- 下一步（未做）：轮次间对比、连续无变化自动停、发现重复后提议、后台常驻。先跑真实一周，记做到率、有用率、想停率、每期成本，再决定加什么。

## 执行与验收

验收和权限的规范性判断卡在 [bots.md 的「约束落在哪一层」](bots.md#约束落在哪一层)；这里只讲它们怎么走。

- 规划师派发给执行官；证据就绪后系统请求验收员复核。默认接力由 `server/crew/rooms/studio/delivery/relay.js` 决定：验收退回直接交回执行官；通过时中间步骤自动收口并派发下一步，最后一步交回规划师收尾；只有重做预算用完、合并冲突或没有可执行官时才回到规划师/人。
- 验收通过即完成：中间步骤自动推进，最后一步由界面自动确认（`rooms/studio/runtime/auto-accept.js`，400ms 后走 `accept`），不需要人再点确认；`accept` 仍会重跑 `gateFor`（结果证据、证明、全部验收员 PASS）。PASS 必须带覆盖、重跑的证明、反例和 diff 外的风险；工具没挂上时这些字段从文本 json 读，平台照常执行和核对，缺一项就不通过。房间字段 `autoDeliver` 只影响没有界面自动确认的调用方（例如承诺任务）。门禁不满足就交给人处理。
- 工作室成员的立场是角色定义上的稳定字段（`ROLE_DEFINITIONS.stance`），提示词展开、界面可读，不靠每轮临时编一句；成员的项目经历不另存，交接包里从房间已有的证据和判定回看“你在这个房间的经历”，事实仍只有房间一份。
- 工作室只有一个共享房间：派发、复核、退回、通过都由系统在群聊发一条带 @ 的投影；投递不依赖模型点名。两种房间建房时都在基座写 `followMentions: false`，成员回复里的 @ 不再唤醒下一棒；聊天室先保证今晚请到的人各说一次（一轮默认今晚人数 + 2 次发言），再按立场互补。提示词投递走成员自己的执行线程：并行派发一直是，盲评复核现在也是；群聊只留一条可读的 @ 投影，验收员不会被执行对话污染上下文。
- 用户停下回复走 `interrupt`：取消当前回合和未终态交接，房间保持 `active`；不写 `pauseReason`，也不要求再点继续。
- 平台在每步交回时收集结果证据：候选人提交、diff、改动文件和执行官的结果说明；验收员在自己的只读副本里自己找证据、读文件、跑检查。没有结果证据就不进入复核。
- **任务环境由 harness 写，不由模型从目标文本里猜**：每次成员投递都带 `【任务环境】`——工作文件夹、本次 `inputs` 的只读路径、当前成员的工具面。输入既作为 `inputGroups` 进沙箱，也作为任务环境列给引擎；规划师、执行官、验收员看到的是同一份。绝对输入路径不参与仓库文件的识别，`plan.inputs` 只写仓库内的只读输入。
- **base 版任务包是房间的投影，不是第二份任务**：`task-package.js` 把 `goal`、当前阶段、`acceptance`、`inputs` 身份、`environment`、`history` 和 `evidence.proof` 收成一份临时对象。派发时生成一次：`studioWorkerPrompt` 渲染它，`writeGateContext` 从它取要求和 proof，`handoffTrigger`/`deliverToMember`/`deliverToBase` 用同一份 `inputs/environment` 投递；start 和 review 的交接也各自生成一次并贯穿。包不落库、不能编辑，输入路径仍由 surface 解析；远端 surface 以后消费同一份包，而不是再写一套任务定义。
- **原生图片参数只给声明了通道的驱动**：只有 profile 的 `imageFlag` 非空（目前是 Codex 的 `-i`）才把图片路径作为原生附件传进去；没有通道的引擎继续拿任务环境里的只读路径，用文件工具读，不伪造一个它看不见的 image block。
- 执行官只写自己的工作包：平台按派发顺序把人对应到包（一个执行官时拿走该步全部包）。工作包同时是写边界和证明边界的唯一依据：规划师提交的方案里每个阶段至少一个包，每个包必须写清**这一步产出**的文件和它负责的 `clauseIds`；仓库内的只读输入（数据、检查脚本）写进 `plan.inputs`，用户附件由任务环境提供、不写 `plan.inputs`——目标里点名却不在这些位置的文件当场退回，因为平台不从文字里猜“这是原图还是产出”（真房：切图的方案因为把原图当成漏掉的产出连退两次）；阶段里的每条契约要求都要落到一个包，否则方案被退回。回合结束后在 git 工作副本里把包外的改动退回去，并在时间线留一句；越界事实写进结果证据的 `meta.outOfBounds`，验收员能看到。证明不属于任何包，也不是工作区文件：规划师不能把它写进包，方案校验会当场退回；执行官在 `submit_work` 的 `proof` 字段提交，平台在交付副本里跑支持的类型。并行阶段每个执行官随自己的交付提交 proof，合并后平台在集成副本上逐条跑；不再有根证明与分片文件，也没有“争同一个分片”的路径。**修复回合是唯一例外**：平台点名要解的冲突文件就是那一回合的范围，不然唯一被派去修的人反而写不了它们。这个范围**随交接一起下发**（`context.repairScope`），边界不读 `stageRepairs` 现推——并行时别人的成功会清掉那本账，正在跑的修复回合就会被自己的边界退回去。复制目录和原地目录在阶段起点记文件清单，交付时做差检测包外改动；它们没有可回退的版本，所以包外改动会直接挡住确认，等人处理。
- 验收员的证据只能来自自己的复核副本：PASS 的工具调用如果指向别人工作树或集成目录，判定会被退回重问。读边界现在更早生效：群里每出现一次工具调用，房型守卫就核对一次路径，读到别人的工作副本会立刻叫停这位成员的回合（`engine.interruptBot`）并把这一轮标成 `blocked.reason = read-boundary`；回合结束时还会再对账一次。OS 层由基座自己的沙箱兜底（`base-rs/src/sandbox/`，默认开，`LODGE_SANDBOX=off` 可退）：每回合一份 `TurnSandbox`，严格档把 HOME 换成一次性目录、读只给白名单；别人的副本、基座数据和凭据连读都拒绝，出网只走声明代理。被挡住的动作作为带回合身份的事实进时间线；开工前的边界卡与房间里的本机检查读同一份事实。沙箱设计与实现见本文的「基座切片（薄基座）」与 `docs/bots.md` 的「沙箱」。
- 交付自带证明：可执行检查只有这一份，随 `submit_work` 的 `proof` 字段提交，不是工作区文件。结构是 `{ "kind": "command", "entry": "命令", "steps": [{ "run": "命令", "outcomes": ["契约要求 id"] }] }`：`entry` 是一条重跑命令，每条 step 用 `outcomes` 标出它证明的契约要求；规划师和执行官都不再单独提交检查。平台在一次性副本里原样执行 entry 和每条 step（超时 120 秒，环境去掉密钥变量，输出脱敏）：全绿是 `verified`，任何一条红是 `failed`，没有证明是 `missing`，格式不对或引用成员私有目录（`.lodge/`）是 `invalid`；读工作区状态的命令（`git status/diff/log` 等）在门口就拒绝——改动绑定由平台自己算。平台当前只执行 `command`；其他 `kind` 标为 `unsupported`，交给验收员或人判断。行为要变的步骤（`behavior: change`）还会在阶段起点跑一次 entry：改动前也绿记 `weak`（没有绑定这次改动），改动前就红才是它应有的样子。结果随结果证据入库为 `meta.proof`（`status`、`entries`、`steps`、`weak`、`behavior`），交付卡只显示入口和「已证明 / 未证明」。证明的辅助脚本必须写进工作包、随交付走（例如 `tools/`）；`.lodge/`、临时目录和工作区外的文件不随交付走，干净副本里没有它们，证明引用它们会被判 `invalid`，房间会带着真实原因让执行官补。
- 证明要绑定这次改动：平台把同一份证明在阶段起点（`stageBases[stage]`）的副本上再跑一次。阶段默认 `behavior: change`，证明在改动前也必须失败；前后都绿的证明标记 `weak`，不能确认。重构或保持行为不变的步骤由规划师标 `behavior: preserve`，这时前后都绿才是对的。签收时如果这一步的交付**一个文件都没改**，平台把它按验证步骤收口（`behavior` 记为 preserve，房间里留一条说明）：没改文件的步骤证明不了“改了行为”，但它本身就是一次核对，交付的改动由前面那一步的检查绑住。真正改了文件、证明却也在改动前绿的步骤仍然被挡住，并作为“停下等人”出现在房间里，不会安静地停在原地。
- 验收员只负责判断和补刀：**证明由平台在验收员自己的复核副本里重跑一次**（`review/request.js` 调 `runProof`，`behavior: preserve` 只问“能不能重跑”），结果作为交付事实进判定；不再要求模型把命令原样再打一遍——重跑是副作用，归平台，模型只读结果。每一个 PASS 都要提交至少一条反例命令（工具可用时在 `submit_verdict.falsify`，工具没挂上时在文本 json 的 `falsify`），由平台在复核副本和阶段起点各执行一次，两次结果都记进判定（`falsifyRuns`）。反例命令同样只看内容和行为：读 VCS 状态的命令不跑，先退回让验收员换一条——交付的改动已经提交，`git status/diff/log` 在复核副本上读不到它，跑绿跑红都不是反例。平台只认一种事实：命令在交付上跑红就是反例。两边都绿不否决——验收员可以自己构造两边状态（先 `git archive` 旧版本再补上新检查），那样的命令本来就该两边都绿；“这条命令够不够狠”是验收员的判断，记录给人看，不替它裁决。保持行为的步骤（`behavior: preserve`）反过来：改动前就红说明旧行为已经变了，同样是反例。缺反例、缺风险、缺覆盖都按不通过收口，不因为走文本就放行。
- 复核提示不只看 diff 尾巴：改动从开头给到 32k 字符，文件清单最多 200 个；超出的部分明确标出来，让验收员在副本里按文件读全文。判定必须有亲手验过的工具痕迹，读一个改动文件或跑一条检查都算。
- 多个执行官并行时各在自己的 worktree 里做，结束后集成；冲突停下交给人。
- 一轮只组一次队：规划师在同一轮再提交方案不会生效；房间会明说没生效，并让它改走退回重做或交给人，不静默丢弃。非 git 的复制工作区用阶段起点的文件清单做三方合并，删除也会传播；两边改了同一路径或改成不同内容就停成冲突。
- 验收员按只读角色处理：回合结束后工作区守卫会把它在任一副本（包括自己的复核副本）留下的改动退回，再按退回后的副本重跑证明和反例；原生写工具无法按角色收窄，所以边界落在“写了也留不下、判定仍按原样复核”，不是提示词。没有第二厂商时明确标「模型自查」。
- 工具面按角色切到单个工具：规划师的 `lodge_gate` 没有 `submit_verdict`，验收员只留 `submit_verdict`，派活、拍板、退回、停下只归规划师；执行官和聊天成员完全没有 `lodge_gate`。这是基座 `toolScope` 的逐工具选择器，不是提示词约定。
- 判定工具收到的完整入参不靠活动预览：基座的活动记录为界面裁剪（长方案会变成 `[additional data omitted]`），所以回执里带回 `submissionId` 和**这次提交的全量入参**（有 256 KiB 上限，超了截断并标 `inputTruncated`），房间直接读回执再走同一套校验。以前上层要在 `/tmp/lodge-gate-spool` 里自己落一份、自己 GC、还要向基座声明写根——那是把基座本来就有的东西又实现了一遍；文件通道已经删掉。
- 规划师只拆解，执行官每步执行，验收员每步自验，人只事后否决。规划师**能跑只读命令**（副本声明 `work.copy: read-only`，跑命令改不了任何文件）——它写的例子平台会原样跑，所以先自己跑一遍看真实输出，再写 `expect`；它写清每一步的 `deliverable`，把每条契约要求落到阶段和工作包（`clauseIds`），每条要求标 `acceptance.kind`（`evidence` 能亲眼看到，并给 1–4 个能原样重跑的例子 `examples: [{input, expect}]`——一条正常路径、其余挑边界 / `judgment` 只能人判），不猜代码里的检查命令；检查命令由执行官在 `submit_work` 的 `checks` 里给，平台在交付副本上跑，并用“退回改动前”“只退回实现”两次跑法验它绑不绑这次改动；**交回时门禁先在执行官当前的交付上跑一遍这些检查**，红的当场退回、同一个回合里就能改（真房连续两轮栽在“检查读不存在的字段 / 把期望写反”，却要等复核整轮退回）；契约自己的例子也在交回回执里先跑一遍并在对不上时给出期望/实际——执行官还拿着代码，能在同一个回合里把输出改对；例子本身写错时不拦交回，仍交规划师（真房：例子是在代码还不存在时写的，改输出的人却不在场）；复核时例子在同一份副本里再跑，标准输出和 `expect` 对不上就是没做到；验收员负责覆盖表、判断类要求和 diff 外风险。**方案只认 `submit_plan` 工具**：阶段、工作包、clauseIds 和队伍必须结构化，文本方案不解析——这是契约，不是平台替 agent 挑通道；判定（通过 / 不通过）仍然工具和文字两条通道都认。
- **交付链：契约是唯一判据，平台是唯一裁判。** 四个交接，每个只对账同一份契约，不由上一个角色发表意见：

  | 交接 | 上游交什么 | 平台怎么对账 | 谁修 |
  |---|---|---|---|
  | 目标 → 契约 | `outcomes`（要求 + 可观察结果）、`acceptance.kind`（`evidence` 能亲眼看到，必须带 1–4 个能重跑的例子 `examples: [{input, expect}]` / `judgment` 只能人判）、阶段与工作包的 `clauseIds` | 每条要求都有验收方式；阶段的每条要求都落到一个包 | 规划师 |
  | 契约 → 执行 | 每拍的工作包与 clauseIds | 按包派活；写边界只放行包内文件 | 规划师 |
  | 执行 → 验收 | `submit_work` 的 `summary` / `files` / `outcomes` / `checks` | 认领覆盖阶段要求；每条 evidence 要求至少一条检查，检查里要有契约给的例子；检查在交付副本里跑，起点也绿、把实现退回还绿都不算 | 执行官 |
  | 验收 → 交付 | `submit_verdict` 的 `coverage` / `judgments` / `coverageGaps` 与 `falsify` | 覆盖表逐条对上；judgment 逐条成立。检查跑红或契约例子没对上时，**复核入口当场判**（`review.short_circuit`）：红检查回执行官，检查全绿只有例子打架交规划师，都不起验收员回合；有缺口不许通过 | 验收员、规划师、人 |

  退回按故障类型派：绑不住改动的检查、跑红的检查回执行官；覆盖缺口回规划师（`amend_acceptance` 改这一条要求的验收方式，旧命令作废，执行官交新的）；目标本身要取舍回人。

  **判定的形状在工具入口当场核对**：复核时 Lodge 把这一步的契约要求写进验收员自己的副本（`.crew/gate-context.json`，派发时同一份也写进执行官的工作副本，gate 用它做交回前的例子自查），`submit_verdict` 在 gate 里对照覆盖表，缺哪条当场回错，模型在同一回合里补齐——不用等回合结束、房间退回、再起一回合。**只改了例子时沿用已通过的票**：交付没变、平台按新例子复跑通过，就沿用验收员对同一份交付的结论（`review.reused`），不再对同一份东西验第二遍。

  **验收员有单独的预算**：40 次工具调用、5 分钟上限（执行官用 1000 次 / 30 分钟；真空转由两分钟空闲窗口先停）。它只判平台判不了的部分——例子能不能从原话推出来、改动有没有越界、judgment 成不成立、diff 之外的代价；平台跑过的检查和例子不重跑。到点没交判定，这一拍按“复核没拿到结论”处理，平台会自己重发一次，再失败才交给人——卡住的复核最坏六分钟，不是挂到墙上预算。

  一次复核失败的**事实与主人**只有一张表（`runtime/review/owners.js`）：平台自己没跑成（`platform-fault`）→ 平台，谁也不返工、先停下；检查没绿 / judgment 不成立 / 证明或反例跑红 → 执行官；例子没对上（检查全绿）/ 覆盖缺口 / 重做预算用完 → 规划师。`settle` 只读这张表分路，交付本身错了先修交付；加一种证明＝加一行事实，不在分支里再加一个 if。证明红没红也只有一份定义（`acceptance/proofs.js`：检查没绿或例子没对上），复核门、签收门、项目套件读同一份。**同一条检查两次以同样的方式跑红，就停**：平台拒收时按“命令 + 退出码 + 输出尾巴”算一枚指纹，同一个阶段上一次平台拒收的指纹一样，就不再落第二笔返工，而是以 `check-stuck` 停住交给人——再退一轮也不会变（真房：执行官编了一条不存在的命令当检查，退一次改不对就会再退一次）。
**两份证明有一份是契约的，就先问契约的主人**：检查跑红、同时契约自己的例子也跑不上时，这一拍交给规划师判（它拿得到平台的实测输出，可以说“例子写错了”或“实现没做到”），不再默认退给执行官——真房规划师把一句人话写成例子、执行官照抄成检查，平台退了三轮执行官，它没错。只有检查红、例子成立，才回执行官。**平台自己没跑成不是成员的错**：执行端口拒绝（例如 403「工作目录不在声明范围内」）或这台机器跑不了时，检查既不算红也不算绿（`CHECK_UNRUN`），复核入口和复核门都如实停下（`review.platform_stalled`），不叫验收员、不让执行官返工——改什么都不会让执行端口好起来。2026-11-29 的真房里，正是把这条 403 读成了“命令没跑完”，催验收员换命令，白跑了一整轮。

  **一次抖动不等于一次停摆**：验收员回合没跑完（被停下、挂住）时，平台先把这一拍自动重发一次（`review.retried`），连续失败才如实收口。人都能看见的卡，只留平台试过之后仍然剩下的那一个决定；内部名词（复核、回合、探针）不上主界面。

  契约例子有两种结果，按事实分路：**跑起来了、输出对不上**是两份证明在打架——检查也跑红时是交付的问题，回执行官；检查全绿、只有例子没对上时平台不判谁错，交给契约的主人（`review.example_routed`）：规划师要么退回执行官（实现没做到，`submit_decision` 写 rework），要么改掉例子（契约写错，`amend_acceptance` 换一条能原样重跑的例子），平台按新例子重跑。**跑不起来**（命令写错、环境不认）只记事实交给验收员，验收员判断是例子本身写错（写 `coverageGaps` 交规划师改契约）还是交付缺东西——不拿一条写错的例子去逼执行官。例子在平台跑之前只是提示词里的展示品，跑过之后才是契约自己那份证据；`evidence` 也就真正等于“机器能看见”。

  **房间不变量**：`work-state` 只回答“这一步在等谁、谁欠什么”；它不再按时间判“停没停”，也不再产生 `stalled`。存活由监督面按心跳回答；回合没交回、复核没开始都只是义务状态。阶段怎么往前走同样只有一处：`plan/stage-transitions.js` 的 `passStage` / `activateStage`，签收（`runtime/service-stages.js`）和方案落地（`runtime/apply-plan.js`）都调它，不再各自写 `stages[i].state = …`。项目套件只收绑定过这次改动的检查（不 vacuous，或把实现退回后会红），连同契约给的例子一起留下；新任务对齐时先跑这些命令，并把例子交给规划师。还没变成结构的两处：judgment 类要求仍由验收员裁（契约本身规定的，平台算不了）；受保护文件的确认仍是提示词加异步催——gate 进程拿不到房间上下文，2026-11-29 的真实房里验收员三次没填这个字段，复核作废。下一步要么让 gate 拿得到房间上下文当场拒收，要么换更强的验收员复跑。

- 交付能不能验收只回答一次：`rooms/studio/acceptance/acceptance.js` 把平台对交付本身能说的事实收成一份契约（证明的状态/缺哪条/改动前是否也绿/包外改动/改动文件），`acceptanceOf` 一处裁决（这些事实 + 这一阶段的判定）。复核用它决定要不要提前退回，签收用它做最后一道门；两处只负责把 blocker 翻成给人看的一句话，不各自再判断一遍。加一条验收规则只改这一份，不在调用方补 if。
- 四条判定硬约束：验收 PASS 必须写一条 diff 之外的风险（没有写「无」，这一项由判定契约本身校验，不另立签收门）；PASS 必须带 `coverage`，逐条写清本步交付物（最后一步还包括 `plan.done`）的要求原文和实际核对的证据，缺一条就退回重问，第二次仍缺则本轮回合不通过；PASS 之前必须亲手验过——本回合至少读一个改动文件或跑一条检查，只有判定的 PASS 不算；PASS 必须在 `submit_verdict.protectedFiles` 里逐条确认受保护文件（依赖清单、锁文件、CI/配置，以及被改动的既有测试；新增测试不算，没有 diff 时按测试文件保守处理）。前三层由判定工具入口和复核协调器共同拦，不靠提示词自觉。
- 判定工具拒收的调用不算提交：回执带 `isError`（`ok:false`）时，这一票按「没收到」处理，平台不拿它的入参顶替；重交的提示里带工具的原话，连续两次都拒就收口成「判定被工具拒了，没有形成结论」。不这么做，模型会落回文字判定——文字带不了覆盖表，再被覆盖规则判成「没有逐条覆盖」，房间给出的原因就和实际发生的事不一样了。
- 交付阶段默认盲评，而且是上下文边界：复核信、催问和提醒只投递到验收员自己的线程（`privateRoom`），群聊里只有一条 @ 投影；验收员不拿执行官的过程话。决策阶段才放开对话。
- 验收员先核证据、再读代码，只按本步目标和验收标准判；目标外的重构、美化或新功能不作为退回理由。这是提示词纪律，不是硬门禁。
- 验收员不做能力检测（接入即胜任，定于 2026-12-01）：装得上、能交回的引擎默认能验收，平台不跑探针、不按过往记录排序或排除、不降级判定；选人只按结构——普通一步一位，高风险两位，优先和执行官不同的程序，建房时点名的优先；模型默认用引擎的默认模型。没有“完成关”：验收通过就交付，同源与否只写在交付卡上，不决定能不能收尾。人看过结果不满意时可以从交付卡退回，已交付的房间重新打开。
- 过程是时间线的一部分：`activity` 按消息顺序分组，连续调用收成一行；工具名不上主界面，动作由 `toolLabelOf` 说成中文；费用、重做和记忆只在最新一组的展开里，不另开过程面板。
- 验收通过后阶段自动收口；最后一步与「验收与结论」合并，不需要人确认。人看结果不满意时，从交付卡退回这一步重做（已交付的房间会重新打开）；退回不删记录，交付记录照实留下。

## 决策卡

- 只有规划师能发起：目标里出现只能由用户拍板、且会改变结果的分叉时，调用 `lodge_gate_ask_decision` 提交一张卡（问题、2–3 条路、每条路的结果、推荐）；这一回合不写计划、不派活。
- 契约在 `shared/decision.js`：选项 id 小写且唯一，每条必须有 `effect`，推荐必须在选项内；状态只有 `open / answered / cancelled`。卡片是轮次字段 `pendingDecision`，同一轮只开一张，新的 ask 在已开卡时被忽略。
- 房间等待时，`studioNeedsYou` 投影成 `decision`，灵动岛和侧栏显示同一个问题；卡片从状态渲染，不做聊天文本解析。用户选完走 `decision` 动作：记答案、落一条「选：…」的用户消息、把问题与所选效果私下送回规划师，规划师按这个方向继续；「先不做」只关卡，不唤醒规划师。
- 等卡期间基座群聊里只留规划师：其他成员暂时移出基座群，@ 也收不到；作答只叫醒规划师，等它排完、第一次给执行官派活时再把全员放回。这里不用基座的“挂起”，因为挂起会被一次 @ 直接唤醒；成员名单仍由房间状态维护，界面始终显示三位角色。
- 单纯缺事实不走决策卡：规划师调用 `lodge_gate_ask_question` 只问一个核心问题，轮次进入 `openQuestion` 暂停；用户在下方的输入框回答后清空并继续。决策卡和提问是两种不同的暂停，不互相冒充。
- 系统不自作主张选项、不替人选、不兜底改判；模型负责理解分叉和写选项，业务负责一张卡、一次选择、一次续跑。

## 聊天室

- 共享房间 + 隐藏主持；成员没有独立 worktree，也没有阶段、证据和验收裁决。聊天室只读文件和只读公网，不执行交付。只读浏览器由 `grantBrowserToAll` 在建房时挂到 `body.spec.mcp`；成员卡只把它标成不可编辑的“只读浏览器（系统）”，不混进可编辑的 MCP 列表。
- 输入只认结构化 `mentions`：不带 `@` 交给主持；主持自己判断回答还是开轮，只有用户明确要求再讨论时才开，明确拒绝时主持不开。点名具体成员时直接交给那个人，并在用户消息上标 `direct`；轮次运行中直接点名会被拒绝，等这一轮结束或先叫停。`@所有人` 是开一轮受配额限制的讨论，正在讨论时明确说等这一轮结束。手打 `@名字` 不算点名。
- Lodge 对话开房时，主持同时给出 `goal`；建房用这个目标，不用最后一句动作短语。例如“找人一起评”会落成“一起评价短篇《开锁》哪里好、哪里要改”。目标缺失时才回落到用户原话。
- 主持每轮都拿到一个平台事实：上一次开房之后人说了几句（`exchangesSinceRoom`，开房消息带 `openRoomId`，没有开过就从第一句算）。第一句允许问一个关键问题；第二句起提示必须给出房间或直接回答；信息不齐也先开房，把不确定写进 `goal`。判断仍是模型的，平台只给事实和上限。
- 从这里开出去的房写 `sourceRoomId` / `sourceName`；Lodge 主持回合会读取最近三个未归档子房的状态和最后一轮结论。开房消息里的 `openRoomId` 是同一个当前真相，两个来源按房间创建顺序去重后取最近三间。子房已经出结论时，主持直接接着结论说，不再让用户等或把内容贴过来。
- 聊天室只有两种模式：`open` 和 `round`，由 `chat.phase` 派生 `chatModeOf`，不另存一份 mode。轮次运行中的直接点名被拒绝，轮次结束自然回到开放。
- 班底是 `shared/chat-defaults.js` 里的固定六人（名字、性格、说话习惯、固定问题），建房时全量开通；第一轮由主持从六人里请 2–6 位并给每人一句今晚的焦点（`rooms/chat/cast.js`），阵容写进 `chat.castIds` / `chat.castFocus`，之后固定。开场卡由平台从班底和焦点渲染，不额外让主持说话。
- 发言顺序由 `rooms/chat/scheduler.js` 逐位选择：一轮默认 **今晚人数 + 2** 次发言——先每人一次，多出的两次按 `proposer → critic → synthesizer` 互补补问，同一人最多两次；房间存了更低的上限就按更低的来。“先别说”在轮中即时生效。主持先给结论，必要时用不超过 3 个短点（总长不超过 100 字）；用户明确要分点/分条/清单/列表/待办/表格时才用六段结构，六段仍映射到 `consensus`、`disagreements`、`unknowns`、`constraints`、`todos`。
- 聊天室开轮前检查房间预算；用量到顶时拒绝继续并提示等决定，不在长聊里无声烧钱。**普通发消息也过同一道门**（`actions/room/round.js` 在交给房型之前先看额度）：额度用完的房间连主持都不叫，钱不会从最常用的入口漏出去。用户消息的认领在 `rooms/chat/service.js` 的 `handleMessage`：叫所有人、点名、交给主持和等待文案都归聊天室；`actions/room/round.js` 只按房型 id 分派，不认识聊天策略。
- 发言提示和总结提示在 `rooms/chat/prompts.js`，调度器只编排和落状态；初始 `chat` 状态由 `room-types/chat.js` 的 `initialChatState` 一处生成，Lodge 复用。界面读 `chatStatusOf` / `chatStartedOf`，不直接拼 `room.chat`。
- 成员之间不靠 `@` 接力；两种房间建房都写 `followMentions: false`。隐藏的让位/举手信号已经删除，成员回复里的 `@` 不唤醒人。
- 续跑靠 `chat.pending`、`chat.round` 工作项和本轮已发消息恢复计数；结论后房间不关，继续讨论走新的轮次。
- 可回看：`npm run replay:chat -- --room <id> [--round <n>]` 只读重放一轮的叫名、发言、总结和结论；结论是自动摘要时明确标出，没有发言或结论只报缺口。
- 上下文分三层：上一轮结论由 `chatBriefOf` 从 `chat_conclusion` 的 handoffBrief 取成共享简报，每位发言人都会拿到；`speakerPrompt` 再带上一位的原话和立场，让“接话”有对象；成员自己只带一句 `voice`（说话习惯，最多 30 字，只进 soul，不改工具面、不生成技能）。不给每个人各背一份履历。界面在发言行用两字标签显示固定立场（提议 / 质疑 / 收束），标签只读 `member.stance`，不参与判定。
- 隔离由 `server/crew/negative-list.test.js` 固定：聊天模块不读阶段、证据或 verdict，工作室模块不读 `room.chat`。

## 中期事件

运行中的事件不静默丢弃，按房型选择排队、并进当前 Run 或打断：

| 场景 | 处理 |
| --- | --- |
| 聊天室：不带 `@` | 交给主持；主持判断回答还是开轮，只有用户明确要求再讨论才开，明确拒绝时不开 |
| 聊天室：点名成员 | 只叫今晚班底里、没被静音的人；直接交给被点名的人，不占当前轮次，用户消息标 `direct`；其他人交给主持 |
| 聊天室：`@所有人` | 开一轮受配额限制的讨论；正在讨论时明确说等这一轮结束 |
| 聊天室：成员回复 `@` | 不唤醒下一棒；顺序由房间调度 |
| 工作室：阶段执行中的用户消息 | 直接交给规划师；工作室群 `followMentions` 关着，@ 不会唤醒，系统用 `sendToMember` 投递 |
| 工作室：审批卡 | 暂停房间，等确认；超时走持久 `work_item` |
| 工作室：晚到/旧回合 | 只认当前步骤和证据，旧回合丢弃并留事件 |
| 工作室：用户叫停 | 取消当前回合和未终态交接，房间保持可继续 |
| 定时器 | 写 `work_item`，到点由每房 worker 处理 |

规则：同一间房同一时刻只跑一个 worker；房间之间并发；事件要么排队，要么明确打断，不能既不改状态又不说明。
- 外部动作识别（推送、安装、删除、对外发送、提权、联网）是**准入**规则：按命令语义决定要不要停下来问人，不是安全边界；脚本可以绕开关键词。真正的边界是运行时权限、只读副本和审批桥，别把这段识别说成“外部动作都会被拦住”。

## 角色技能与房间投影

- `shared/role-toolbox.js` 是三角色常驻技能的唯一清单。技能文件在 `skills/role-packs/`，由 `server/skill-packs.js` 在组合根通过基座技能库导入并审核；不改基座源码。

| 房型 / 角色 | 技能 | 形态 |
|---|---|---|
| 规划师 | `lodge-plan`、`lodge-design` | 2 个基座技能 |
| 执行官 | `lodge-build`、`lodge-diagnose`、`lodge-ui` | 3 个基座技能 |
| 验收员 | `lodge-review`、`lodge-ui`、`lodge-security` | 3 个基座技能 |
| 聊天室成员 | 不挂工程技能；只读文件、只读公网、`chat-voice`、`chat-stances` | 提示模块 |
| Lodge 主机器人 | `listen / auto-grill / route / close`（`LODGE_HOST_RULES`） | 内置提示，不占基座技能 |
| 房间层 | 各房型的 `issues.js` / `retro.js` | 只读投影，经 presentation 钩子 |

- 共 7 个唯一基座技能、8 个角色挂载；`lodge-ui` 由执行官和验收员共用。合并前的 18 个技能已停用，名字留在 `RETIRED_SKILLS` 里，旧成员换身体或自定义时会被清掉，不再挂载。
- 聊天室没有 `grill-me`，也没有工程技能；主机器人自己判断何时追问，聊天成员只保留表达、席位和只读上下文。
- 成员技能仍走 `member.skills → body.spec.skills → engine.setBotSkills`。`body.js` 和 `body-swap.js` 合并角色技能：内置在前，自定义追加，最多 8 个；旧房间换身体时补上角色包。成员详情里的技能列表和 MCP 列表是只读展示：技能从角色包读，MCP 从成员授权读，不在成员卡里改。
- 技能的“调用”：Lodge 只负责挂载（`engine.setBotSkills` → 基座 `PUT /api/bots/:id/skills-library`，名单存为 bot 的 `assignedSkills`）；基座每轮只把**清单**（名字 + 一句话）交给引擎，正文按需读，永远不整段拼进 system prompt。技能库里的其他技能进不来。Lodge 不执行技能内容，`SKILL.md` 是方法说明，不是权限。
- 挂载有三道保证：启动时 `ensureRoleSkillPacks` 把包导入并审核（正文变了的旧包先删再导入，不保留旧副本），失败记 `ready=false`，不静默；建房前 `create.js` 检查 ready 和 `features.skillsLibrary`，不过就在造工作区前拒绝；`body.js` 挂技能失败会删掉刚建的 bot，建房失败。单成员最多 8 个技能；每回合的固定提示词有预算门禁（`npm run check:prompts`）。
- 模型是否真读某个 `SKILL.md` 由模型判断，机制上不强制；能强制的是验收门禁和角色规则。核对看启动日志 `role skill packs: 7 ready`，或 `GET /api/bots/<id>/skills-library` 的名单。
- 规划师只有两个技能：`lodge-plan` 管论证、问清、拆阶段、工作包和组队（执行官按包定数，验收员默认一位）；`lodge-design` 管术语、边界和契约。`grill-with-docs`、`to-spec`、`to-tickets` 不装原版，避免多出 GLOSSARY/ADR、spec 文件或外部 ticket 三个真相源。
- 聊天成员是 `participant`，不继承工程技能；只有只读文件、只读公网、`chat-voice` 和 `chat-stances`。外部动作仍由审批桥拦住。聊天室必须使用会先问人的引擎——原生审批通道（`approvalReview`）或网关审批（`mcpApproval`）任一即可；两条都没有的模型在建房前就被拒绝，不能把只读写在提示词里假装实现。
- 验收员用 `lodge-review`：自己定怎么验、自己跑检查，只看本阶段目标和交付物；must-fix 必须挂一条会失败的 check，只有 minor 就判通过；不引入 subagent，不把多个验收员的意见合并成分数。
- 各房型的 `issues.js` / `retro.js` 是只读投影，不是技能：在每次组装房间视图（`presentRoom`）时通过 presentation 钩子计算，模型看不到，也不花 token。工作室把阶段投成 issue，聊天把结论/待办投成 issue；复盘只引用真实返工、超时或用满轮次。它们不写房间状态，也不新增角色。**慢在哪只说一句**：每个回合把 `{哪一步、谁、多久}` 记进轮次的 `stageTimes`（迟到的回合记不上就算了，不影响这一拍），复盘在最慢的一步超过两分钟时加一句 `第 2 步用了 2 分 52 秒，其中验收 2 分 15 秒`（`shared/step-time.js` 一份定义）；只有某一位占到六成才点名，快的一步什么都不说——给用户看的是「哪里值得管」，不是秒表。

## 工作室组队

- 建房只问目标（和可选文件夹）；工作室先只开规划师一个 bot，阶段只有「目标对齐」。成员、模型和怎么拆都由规划师决定，用户不排组织架构。
- 规划师用 `lodge_gate_submit_plan` 提交方案与队伍：契约（可观察结果、边界、非目标、假设）、阶段（标题、交付物、是否保持行为不变）、工作包（标题/文件/负责的 clauseIds）、执行官与一到三位验收员（默认一位，含 engine）。每条要求标 `evidence`（能亲眼看到，必须带 1–4 个例子 `examples: [{input, expect}]`；命令由执行官交回时给）或 `judgment`（只能人判）；命令和验收方法都不由规划师写。平台先做契约门禁：至少一条边界、至少一条非目标、每条结果都有可观察标准、每个阶段至少一个工作包且每个包写清文件和负责的 clauseIds、契约条款全部落到阶段和工作包；再做角色、引擎、厂商、合并和包独立性校验，最后用内部成员开通流程建 bot/worktree/群成员。校验不过把具体错误回给规划师改一版，三次失败后停在等人：入口有一条给规划师的技术版原因（字段名、修法），轮次里同时记 `planBlock`——一句给用户的话、谁能改（规划师 / 目标 / 机器）和同一原因是否又出现；界面按它出卡片，规划师能改的给「让它再改一版」，目标或机器的问题才让用户动手。
- 高风险阶段默认两位验收员：同一阶段有并行工作包，或工作包改到依赖清单、锁文件、CI/配置、`.env` 时，机器上有两家厂商就要求两位来自不同厂商的验收员，全部通过才收口。只有一家时不拦开工，但房间会明确写「同源复核，不算独立复核」。实测误放率过高的验收模型会被验收员池拒绝。
- 工作包决定人数：同一阶段里文件互不重叠、且都写了文件的包才能并行，几位执行官就接几个包，一一对应；没有文件或文件重叠按一位执行官串行。
- 规划师的停止和决策卡是建议：`stop_round` 只写理由，系统在没有进行中的执行和复核时才真正停，不打断正在跑的回合；决策卡由人选择，暂停/恢复和能不能现在出卡归系统。重做次数、预算和超时也不因建议而放宽。
- 建房 API 不接收 `orchestration`，计划阶段也不接收 `assignees`：编排由系统按工作包独立程度决定，派活由系统按工作包和人数分配；带了直接拒绝，不静默忽略。
- 用户不能加/减工作室成员；成员登录失效或额度用完可以换 engine 修故障，不能改提示词、技能或 MCP。
- 聊天室也不让人选成员：建房只问话题，固定六人班底一次开通，主持人按话题请 2–6 位；用户只能静音和换引擎，不加、不删、不改人设。

## 附件与视觉证据

- 附件不落房间存储：上传是 `POST /api/attachments` 的薄代理，文件进基座附件库；消息只带 `meta.attachments` 和 `<attached-image>` / `<attached-file>` 标记。发回合前产品按组调用 `POST /api/inputs` 拿到只读路径，轮次里保存 `inputs`（组 + 文件），返工和验收沿用同一份。
- 图片按引擎能力走原生附件（Codex 的 `-i`）或只读路径（`Read` / `view_image`）；文本文件带正文，其它文件留路径；数量、大小和路径形状在消息动作里校验。带图建房时先跑 `/api/instances/vision` 探针，模型正文答对颜色才把 `images` 写成 true；不凭引擎名字猜。
- HTML 交付在复核前由平台渲染成图：`previews.js` 决定什么时候截、截哪份，`screenshot.js` 只把请求交给组合根注入的截图端口，渲染由基座登记的平台执行者跑（`POST /api/sandbox/capture`，浏览器在基座边界里，`data:` 来源 + 断网）；`visual-audit.js` 做像素检查，结果记到房间。
- 验收判定可带 `visual: { seen, colors, contrast }`；平台在交付卡上区分「没核对」「没看到」「看到」。成员 `body.capabilities` 记录声明的图片和工具能力，声明不是验证。
- 验收员选身体时先选声明能看图的实例，其中再优先不同厂商；没有能看图的才退回跨厂商复核。

## 边界靠测试固定

完整映射见 [bots.md 的「约束落在哪一层」](bots.md#约束落在哪一层)；这里只列结构和门禁。

- 分层与依赖方向：`layer-boundaries.test.js`、`negative-list.test.js`、`boundary.test.js`。
- 房型契约与 UI 边界：`rooms/kinds.test.js`、`architecture.test.js`。
- 死代码与依赖图：`npm run check:unused`、`npm run check:deps`；规则在 `knip.jsonc`、`.dependency-cruiser.cjs`。
- 真实评测：`evals/rooms/`；固定题、外部脚本核对，不追求单次最好成绩。

## 监督边界

- 监督只决定“继续还是停下”，不改写业务结论；它有自己的 worker 事件循环，只读回合心跳。
- 存活只有一个时钟：监督面的心跳窗口。房间不按时间判停，阶段截止和 assignment 租约已删；资源预算由基座 `maxMs` 执行，不参与判活。
- 停的动作是 resume 同一会话或 pause 当前回合；pause 会取消回合并开一张人卡。
- 跑偏与收尾的最终裁决是人：验收卡、审批卡、停止/接回工具都在人手里。

## 电脑操作

电脑不是一项能力，也不是一项权限，而是一种**工作区**：工作室在哪里干活。建房时默认给一个文件夹；要碰这台电脑，勾选“在这台电脑上干活”——选这一下就是同意。聊天室没有工作区，所以永远不碰用户的电脑。

- **选“这台电脑”就是同意。** 旁边只有一句话：它会看见并操作你的屏幕，随时可以停。没有单独的授权卡、没有租约、没有逐条确认；剩下的全是工作室已有的东西：计划、阶段、执行、证据、验收、停。
- **工作区提供手，不提供新的产品概念。** 和 worktree、普通文件夹一样，工作区是一个实现：它决定交付物放哪里、能对什么动手。加手机、远程桌面，是加一个工作区实现，不是加一个功能。
- **计划和证据照旧。** 规划师在方案里写清要做什么；每个动作、截图、回执进房间时间线；验收看结果（文件、回执、页面状态），不看过程；完成 = 验收通过。
- **登录、支付、验证码交给人。** 在房间里问一句，人接手做完再继续；agent 不代填凭据。
- **停沿用现有的中断。** 人动鼠标键盘，agent 让开；停是暂停这一轮，不是给能力设上限。
- **不做的**：权限轴、租约卡、首次授权卡、接管面板、每步确认、统一工具表、默认虚拟机、默认监看模型。这些都在替 agent 决定能做多少，agent 越强越碍事。
- **随 agent 变强**：计划更准、执行更顺，工作区不变；平台一行不用改，改的只是房间默认。
- **只剩三样不能删**：在哪里干活（建房时一次）、证据（房间的既有事实）、停（随时）。其余全部由 agent 自己决定。
- **落点**：工作区实现（和 worktree/plain 同一个接口）声明“能对桌面动手”；提供方跑在沙箱外，经宿主 MCP、专用回环端口和每回合令牌接进来，工具事件和截图走附件/活动管线；建房的“在哪里干活”多一个选项；聊天室没有工作区。界面只多这一个选项和一句话。
- **现状**：房型、工作区、授权和沙箱端口已经接好；真正操作电脑的提供方仍是外部 MCP 服务器（必须配置 `LODGE_DESKTOP_MCP_URL`，本机回环地址、带端口，约定 8897），没配或不是回环就拒绝建房。验收：聊天室没有这双手；选了“这台电脑”不在干活中途再问；证据可复核；停立即生效；换一种工作区不改房间引擎。
- **基座只约束副作用**：一回合的预算（工具调用数、墙上时间）是资源保险丝，不是能力上限；等人回答审批卡可以等满这一回合，不会到 15 分钟就把卡丢掉；工具不藏、只按授权拦。

## 下一步（已排队，不抢跑）

租约、回合回执和闭环（`submit_plan` / `submit_work` / `submit_verdict`、`incomplete` 终态）已经落地（见上文「回合租约与回执」）。下面按顺序排队；每层都写清触发条件，不到点不动手。

### 0. 已修：并行阶段只剩一位执行官时复核被吞掉（2026-11-28 真房）

- **观察到的事实**：`hello-proof` 房 `room-d8eceea1` 第 2 步，验收员乙 `reject`、验收员甲被取消；平台派了重做，执行官重新执行并用 `submit_work` 交回、`integrated: true`；之后这一阶段停在 `active`，没有新的复核请求（`reviewDue` 为空、无复核分配），房间空转。
- **根因**：集成层用"只剩一位执行官"当"回合采集已经送过审"的代理。并行阶段一位失败后也只剩一位，而并行路径的回合采集从不送审——复核就这样被吞掉。
- **修法**：改由调用方明说 `alreadyReviewed`（管线尾传 `true`，并行路径不传），集成层不再猜；回归测试先红后绿。

### 4. 复核按工作项收集判定（第 3 步剩下的部分）

- **为什么**：判定提交已经全部走回执；但复核的计票、时限和缺人处理仍按阶段从消息里推断，是"平台推断"最后一块。
- **第一步**：把复核的候选、计票和截止挂到工作项（work item）上，判定按 item 收集；阶段只做汇总。
- **完成**：复核不再读消息推断谁交了、还差几票；"复核没开始 / 没交回"都成了记录下来的事实。
- **代价**：一次千行级状态机改造；先有上面第 0 条的修复和真实房间的稳定记录再动。

### 1. 房间状态改为可重建投影（事件即事实）

- **为什么**：今天房间的真相是 `room` 表的可变 payload，`messages` / `room_event` 是旁路，恢复逻辑另写一份。字段漂移、时间窗补丁、投影漏字段都源于"两处真相"。
- **第一步**：先写一条常驻测试，断言"折叠日志 == 当前 payload"（只读比对，不改写路径）；再把 `updateRoom` 改成每次变更必须同时写事件。
- **完成**：房间可从日志完整重建；崩溃恢复与正常读取走同一段代码；`reviewDue` 这类"记录事实"的补丁逐条消失。
- **触发条件**：再出现一次 payload 与流水不一致的事故，或第一次需要按日志回放排障。
- **代价**：1–2 周；测试长期绿之前不翻转写路径。

### 2. 每步的产物闭环（产物即提交）

- **为什么**：今天的"完成"是模型说一段话、工具回一段 JSON，平台在解读。结构化 `proof` 证明这条路可行，但只用在最后一步。
- **第一步**：以回合回执（已上线）作为唯一提交通道，为每个工作包定义 closure manifest：文件哈希 + 证明命令 + 结果。
- **完成**：平台自己跑绿才算这一步成立；验收员的工作变成"我挑的反例红没红"；文本判定、spool 读回、活动文本解析一起删掉。
- **代价**：1–2 周；先在一个固定评测题上跑通，再推广。

### 3. 边界即权限（包级写根）

- **为什么**：越界写今天是"事后发现、回退、记账"；回退多了丢改动，少了放过。
- **第一步**：把工作包的 `files` 翻成沙箱可写根（seatbelt 已支持路径列表），先只对 git 工作区开。
- **完成**：包外写入从构造上不可能；回滚与包外对账删掉；`node_modules`、临时目录这类逃生口显式列出。
- **代价**：2–3 天加真实并行房间验证；先按评测房开，再默认。

三层共同的约束：基座只负责跑和记，验收、放宽、暂停仍然是 Lodge 的判断；不为事件源牺牲首屏（物化视图保留），不在没有真实需要前动手。

## 已知边界

- 单用户、本地仓库、本地 CLI；不是云端或多人组织。
- 不是通用文件系统沙箱；没做的隔离不说做了。
- 截图由平台驱动 Chrome，是当前例外；之后可收成工具。
- 验收员声明能看图，不等于运行时真的看见；`seen` 才是事实。

## 许可

产品 MIT；基座是本仓库的 Rust 实现，沙箱规则改写自 OpenMausBot OSS 的 bot-box（Apache-2.0，归属与许可证随包）；Pi 为 MIT。第三方 notices 随包。
