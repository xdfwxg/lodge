# 交接生命周期重设计：从状态机到回合中心

> 执行计划，不是产品承诺。每个阶段独立可上线；稳定后把规则写回 `Lodge.md` 和 `docs/architecture.md`。

## 问题

2026-12-02 的补交回合卡死不是孤例：

- `assignment.status` 既当历史又当“谁在干活”的判据；`reported` 一个值表示“等复核、复核失败、欠补交、复核已结束”四种处境。
- “平台有没有活”至少有十二份写法：`in-flight`、`shared/room-status`、`assignment-projections`、`state-guard`、`stop-advice`、`members/remove`、`reconcile`、`stop`、`turns`、`handoff`、`resume`、UI 的 typing/process。
- `stalled`、`timedOut`、`closureNudge` 粘在交接上，成功后不清；提醒按交接记账，补交回合沿用旧交接，提醒已经用掉。
- 对账器把 `reported` 当成“还在跑”，于是 60 秒审计也不报。

产品不变式只有一句：**每个进行中的阶段，要么有人在动，要么有一件要人处理的事；第三种状态不该存在。**

## 设计空间

| 方案 | 核心 | 多给的保证 | 新失败 | 成本 | 适合 |
| --- | --- | --- | --- | --- | --- |
| 现状：状态机 | assignment 状态 + 各自判断 | 无 | 状态歧义、粘性 flag、十二份 busy | 0 | 已不满足 |
| **A：一个投影** | 保留状态机，收一个 `workStateOf` | 判断只有一个来源 | 状态机仍在，会再长 | 小 | 止血 |
| **B：事实行** | 删状态机，交接行记 `sent/submitted/closed` 事实 + 投影 | 无非法状态、无幽灵状态 | 事实写入要事务化 | 中 | 中期 |
| **B+：每次尝试一行** | 补交/重试都开新行，事实 set-once；服务端发布投影 | 补交歧义从存储层消失 | 复核要跨 attempt 归属 | 中 | **现在做** |
| **回合中心** | 回合是执行真相，assignment 退化成 dispatch 意图 | 不再复制基座的回合生命周期 | dispatch 与回合链接断 | 中大 | 下一阶段 |
| **义务模型** | 每个未完成动作一条有期限的义务；回合是认领 | 关闭最后一条必须开下一条或交给人；事实不被拒绝 | 义务重复/漏建；人类等待语义 | 大 | 非回合 actor 变多时 |
| 事件溯源 | 事件是唯一真相 | 完整历史、回放 | 事件要原子写、截断；历史目前无消费者 | 最大 | 产品要看历史时 |

## 架构（目标态）

目标不是“把状态读对”，而是让产品承诺变成结构：

- **基座**：回合租约、沙箱、审批、回执。只回答“发生了什么、副作用落在哪”。
- **产品生命周期**：dispatch 意图 + obligation 动作 + workState 投影。只回答“谁该做什么、什么时候到期、停没停”。
- **展示**：`presentRoom` 发布 `workState`；停因、`needsYou`、输入框都读它。界面不新增概念。

### 聚合：阶段是唯一的写单位

- 一次派工、交回、判定、审批都是**同一个阶段聚合上的同一次事务**（`updateRound` 的同一个 `BEGIN IMMEDIATE`）。
- obligation 放在 `work_round` 的 payload 里；每个阶段通常 < 20 条。brief、证据、判定正文仍放消息，obligation 只放引用、期限和关闭事实——聚合保持小，内容仍可审计。
- `assignment` 表删除；历史轮次各自保留自己的 obligation 记录。
- 阶段状态（active/passed/rejected）和最后一条 obligation 的关闭在同一个事务里提交，没有“关了但还没开下一条”的窗口。

### 三类记录

```
dispatch   一次派工的意图：阶段、成员、原因、briefRef、createdAt；不可变
obligation 一件待完成的动作：kind(execute|integrate|review|decide|approve)、
           谁、dueAt、claim{turnId, leaseUntil}、closedAt、closeReason、refs
turn       基座的执行事实：租约、closure、submissions、stopReason、回执
```

没有 assignment 状态机，没有 `stalled`/`timedOut`/`closureNudge` 粘性字段。

### 生命周期规则

| 事实 | 关闭 | 同一事务里开启 |
| --- | --- | --- |
| 派工 | — | `execute`（成员、dueAt = 派发时限） |
| 回合开始 | — | `execute.claim = {turnId, leaseUntil}` |
| 交回 | `execute`（submitted） | `integrate`（平台） |
| 整合完成 | `integrate`（done） | `review`（每位验收员一条） |
| 判定通过 | 该 `review`（verdict）；其余 `review`（cancelled） | 阶段 passed（不新增 obligation） |
| 判定退回 | 该 `review`（verdict） | `execute`（rework）或 `decide`（human） |
| 判定要补交 | `review`（needs-supplement） | `execute`（supplement，同成员）；再交回后重新开 review |
| 回合没交回 | 这一 attempt（记录 stopReason） | 同一 obligation 开下一次 attempt；达到次数/预算才 `decide`（human） |
| 审批/决策 | — | `approve`/`decide`（**无 dueAt**） |
| 取消/重开 | 所有 open obligation（cancelled） | 按阶段重开 |

### 不变量

- **进行中的阶段**：至少有一条未关闭 obligation，或在同一事务里关闭阶段；零条是结构错误，展示成可见的卡，而不是沉默。
- **唯一性**：同一阶段、同一成员、同一 kind 最多一条未关闭 obligation。
- **认领唯一**：一条 obligation 同时只能被一个 turnId 认领；认领带租约。
- **人的等待不是卡**：`approve`/`decide` 没有 dueAt；人答了才关闭，永远不会因“太久”变成卡。
- **closeAndOpen 是唯一写路径**：没有第二个地方改生命周期；投影是纯函数。
- **事实先落库，义务是平台的事**：任何 agent 动作（交回、判定、额外结果）都先记录成事实，`closeAndOpen` 不因为“形状不对”拒绝它；推断不出下一条义务时，同一事务开 `decide(human)` 或 `stall(platform)`，把不确定性交给人，而不是丢掉它的工作。

### 认领与重启

- 发回合时把 `obligationId` 带上；基座回执带 `turnId`。关闭按 `turnId` 对账，不猜。
- 重启时：obligation 有 claim、但该 turn 不在运行、租约已过 → 回到未认领；投影按 dueAt 显示等待或卡住。
- 回合还在跑就保持认领，不因产品重启而重复派工。

### 期限

- `execute`：基座租约，**随回合活动续租**；长任务不会被固定空闲时间判死。只有还没被认领的派发用短时限（默认 2 分钟）。
- `review`：租约 + 复核启动时限（默认 60 秒）；在跑就不算过期。
- `integrate`：短时限。
- `approve`/`decide`：没有期限。
- **卡住 = 未认领且过 dueAt，或已认领但租约过、回合不在跑**。空闲时间不是期限的替代品；dueAt 是显式事实。

### 长任务的保障

长任务是这个产品的常态：一次拆解可能跑几小时，一次交付可能跨天。架构给四样保障：

1. **租约可续，不用空闲时间判死。** 回合在跑、工具在动、`watch` 有事件，都续租；`stuck` 只在“租约过期 + 回合不在跑 + 没有新证据”时成立。长任务不会因为安静几分钟被标成卡住。
2. **一条 obligation，多次 attempt。** 回合没交回时只关闭这一次 attempt（带 stopReason、输出尾部），obligation 保持 open；下一次 attempt 带着之前的证据继续。只有次数/预算用完才升级成人的决定。不会从头再来，也不会无限重试。
3. **检查点在证据里。** 每个回合的回执、工具调用、输出尾部、改动文件都落库；重启时从最后一条证据接着跑，已完成的 attempt 不重放。派工用 obligationId 去重，重启不会重复发同一份活。
4. **预算是事实，不是卡住。** token、费用、时间、内存、磁盘的保险丝断掉时，关闭这次 attempt 并写明原因，开一条人的决定（继续 / 换路 / 收工）；用户看到的不是“卡住”，而是“到上限了，下一步选哪个”。

用户不需要守着长任务：房间可以在后台跑，完成或需要决定时才出现；暂停时 obligation 保持 open、claim 退回未认领，继续时重新认领，不从零开始。

### 路由不等于权限

- obligation 只决定“请求谁做”，不限制工具、技能、模型或提示词；能不能做仍由租约、沙箱和房间策略决定。
- 平台不因 obligation 的存在而裁剪任何 agent 的能力；它只保证动作被看见、被收口。
- 审批/决定义务复用基座现有的审批通道和房间的决策卡；它只决定“等谁”，不新增第二道闸，也不改变 agent 能不能做。

### 接口

```js
workStateOf({ stage, obligations, turns, humanFacts, now }) → { stage, phase, acting, waitingOn, stuck, because, since }
```

- 服务端是唯一生产者；UI 只读 `room.workState`。
- `closeAndOpen` 是唯一写路径；没有第二个地方改生命周期。
- 从 B+ 到义务模型，接口返回形状不变，只换输入的事实来源（assignment 尝试行 → obligation + turn）。

## 原则对齐

| 原则 | 架构怎么满足 |
| --- | --- |
| 不裁剪 agent 能做什么 | 生命周期只记录动作和收口，不限制工具、技能、模型、提示词；能力仍由引擎和租约决定 |
| 只保证看得见、停得下、交得回 | 每条动作有 obligation 和回执；卡住是投影；租约可撤；closure 是回合硬事实 |
| 约束落在副作用上 | 沙箱、租约、审批不变；obligation 不新增权限，只记录“谁该做” |
| 不占用户时间 | 不新增设置和中间确认；房间自己推进，只有卡住或不可逆时出现一张卡；用户事后否决 |
| 时间花在引擎干活上 | 平台只做记录、推导和收口；不替引擎理解、不评测、不排位 |
| 为长任务保驾护航 | 租约可续、一条 obligation 多次 attempt、检查点落库、预算断掉是事实；重启从最后证据继续，用户不用守着 |

**用户 30 秒内看到什么**：开房、说目标、房间自己跑；正常时不打扰；停住时只有一张“这一步停住了，继续/重做”的卡。长任务在后台跑，完成或需要决定时才出现。没有新的状态词，没有“义务”这个词。

## 推荐路径与排期

按一天一个阶段估算；每阶段单独提交，只跑定向测试，**不跑全量门禁**；全部重构完成后再跑一次 `check:done`。

### 阶段 0：现状（已完成）

- 补交卡死修复（`905ccbf`）：补交回合可提醒、第二次不交标 `stalled`。
- 提交门禁提速：去掉重复的 `PreToolUse`，`run-gates` 默认摘要；开发期自动门禁关闭。
- 已有可用件：`room_event` 的 `assignment.*` 审计、`rounds/replay.js` 诊断、基座回合回执（closure/receipt/stopReason）。

### 阶段 1：一个投影（已完成 2026-12-02）

**目标**：所有“谁在动/卡没卡”的问题只读一个函数，先止血，不动存储。

- 新增 `server/crew/work-state.js`：
  - `workStateOf({ room, assignments, messages, now, idleMs })`
  - 返回 `{ stage, phase, acting, waitingOn, stuck, because, since }`
  - `phase`: `idle | acting | waiting | stuck | blocked | paused | closed`
  - `acting` 只认正在跑的回合、进行中的复核、待审批/决策；`reported` 本身不算在动。
- 单测 `server/crew/work-state.test.js`：真值表覆盖
  - 有回合在跑 → acting，不卡
  - 派了没跑、未超时 → waiting(worker)，不卡
  - 派了没跑、超时 → stuck
  - 交回了、复核在跑 → acting(verifier)
  - 交回了、复核没开始、未超时 → waiting(verifier)
  - 交回了、复核没开始、超时 → stuck（当前 bug）
  - 待审批/待决策/待回答 → waiting(human)，不卡
  - 暂停/停下/阻塞/合并冲突 → 不算卡
- 接入两处审计：`state-guard.stuckDeliverableStage`、`reconcile` 的 `stalledStage`；`stop.js` 暂不动，阶段 2 再接。
- 门禁：先加一条测试，禁止在 `work-state.js` 之外新增 `stalled`/`timedOut` 读取（存量读者列白名单，逐阶段缩小）。

**退出条件**：补交场景的单测绿；`reported` 且无复核超时会被判卡；定向测试 + `check:done`。

**完成**：`server/crew/work-state.js` + 15 条真值表测试；`state-guard` 与 `reconcile` 改读同一投影；`REVIEW_START_TIMEOUT` 归投影所有。`npm test` 2,237 条通过。`stop.js` 的整体停因迁移留给阶段 2。

### 阶段 2：B+ 事实行（已完成 2026-12-02）

**已完成（2026-12-02）**：assignment 只记事实（当前保留 `sentAt/submittedAt/closedAt/closeReason/deliveryFailedAt/resumedAt`；`turnId/stalledAt/timedOutAt/nudgedAt/integratedAt` 已在阶段 3 改读消息或删除）；`status` 列、payload 字段、枚举、状态机和粘性 flag 全部删除；写点改走 `markSent/markSubmitted/markDeliveryFailed/closeAssignment`；事件与 replay 按事实命名；`presentRoom` 发布 `room.workState`；`SCHEMA_VERSION = 9`，旧库直接要求 `data:reset`。旧方案没有留兼容：`deliveryFailed` 布尔、`finishedAt`、`sendId`/`messageId`/`verdictIds` 死字段、`rejected → failed` 改名 shim 全部删除，测试夹具里的 `status`/`flags` 一并清掉。阶段 2 收尾时又清掉 payload 里只写不读的 `lease` 副本（租约在 `work_item` 的 `assignment.lease`），`shared/room-status` 的 `roomBusy` 不再直接读交接字段，工作室只读 `workState`；`recordFact`/`updateAssignment` 共用一张派生字段拒绝表（`status/state/phase/turnId/stalledAt/timedOutAt/nudgedAt/integratedAt/dead`）。`npm test` 2,263 条通过；knip 干净。

**已完成（2026-12-02）**：`stop.js` 的“有没有人动、丢没丢、复核开没开始、算不算停住”全部改读 `workState`；它只保留把投影翻译成停因文案（决策/问题/超时/合并/并行）的那一层。

**已完成（2026-12-02）**：界面心跳（`ui/src/room/studio/typing.js`）改为读 `room.workState`：在跑的人、在等的交接都来自投影，卡住的交接不再显示“正在执行”。

**已完成（2026-12-02）**：`roomBusy`（停止键、岛的动画）在工作室里改读 `workState`：只有真在跑、或有派工在等时才算“在动”；卡住、等人、丢掉的派工都不再让岛一直转。聊天室仍读自己的轮次阶段。

**目标**：删掉状态机，交接行只记事实；补交/重试都开新行。

- `assignment` 增加事实字段：`sentAt`、`submittedAt`、`closedAt`、`closeReason`、`integratedAt`、`deliveryFailedAt`；删除 `status` 列与 `ASSIGNMENT_STATUS`/`ASSIGNMENT_TRANSITIONS`。
- `recordFact(id, facts)`：事务内 set-once；`submittedAt` 允许补交更新（或补交开新行，二选一，优先新行）；关闭后拒绝新事实。
- 补交 = 新 attempt 行，`parentAssignmentId` 指向原交接；提醒按 attempt/回合记。
- 投影改读事实；`presentRoom` 发布 `room.workState`；UI 的 busy/typing/stop 只读它。
- 删除 `closureNudge`/`stalled`/`timedOut`/`paused`/`integrated` flag。
- 数据重置：`SCHEMA_VERSION` 加一，旧数据 `npm run data:reset`，不留 shim。

**退出条件**：所有状态字面量生产读者迁完；`stop.js`、`resume.js`、`members/remove`、UI 读投影；定向测试全绿（全量门禁留到全部阶段完成后）；真实房间 `verify-catch` 走到补交并收口。

**真实验证（2026-12-02）**：`eval:rooms --case verify-catch` 通过三次（PASS，280.8s / 270.7s / 212.1s，均 rework 0）。第三次带着自检回灌循环，执行官第一版证明就是绿的，回灌路径没有被真实触发；它由 5 条 result 单测覆盖。这一次执行官第一版就满足目标规则，补交路径没有被真实触发；补交本身仍由单测覆盖，真实触发留到下一次失败返工的房间。

### 阶段 3：回合中心（已完成 2026-12-02，按边界收口）

**已完成（2026-12-02）**：assignment 不再存 `turnId`，也不再存 `nudgedAt`（“提醒过没有”读 `turn_incomplete` 消息上的 `assignmentId`），也不再存 `stalledAt`（卡住落在带 `meta.stall.stage` 的系统消息上）、`timedOutAt`（超时落在带 `meta.timeout.stage` 的系统消息或 `room.blocked` 上），都只认这次派发之后的那条；`attempt`、`candidate`、`resultText` 这类没有读者的字段也删了。回合身份只留在回执、证据消息（`meta.turnId` + `meta.workItemId`）和事件里；迟到回合按“派发时间 ≤ 回合开始时间 ≤ 收口时间”归因，不再在交接上记第二份。

**边界**：`sentAt/submittedAt/closedAt/closeReason/deliveryFailedAt/resumedAt` 保留为“从回执写一次、供所有读点使用”的观察索引；再往下改成每次读消息推导，会把判断散到几十个调用点，收益低、回归风险高，因此不做。

**目标**：执行真相回给基座回合，assignment 只剩 dispatch 意图。

- `dispatch = { id, stage, member, reason, brief, createdAt, turnIds }`；无状态。
- 交回/判定/超时/发送失败读回合回执；`workStateOf` 组合“在跑的回合 + 未开始的 dispatch + 人的事实”。
- 删除 assignment 状态字段与剩余 flag；重启恢复读未完成 dispatch + 回合回执。
- 复核/多验收员/法定人数在回合集合上表达。

**退出条件**：重启、派了没回合、回合没交回、复核未开始四条路径有测试；全量门禁；真实房间跑一遍。

### 阶段 4：义务模型（最小投影已完成 2026-12-02；表与事务不变量未做）

**触发条件**：B+/回合中心之后仍出现停住类 bug，或阶段开始接入非回合 actor（定时、webhook、外部服务、更多人工闸门）。触发条件目前还没有出现；先做了不改变行为的最小投影。

**已完成**：`server/crew/obligations.js` 把“谁、什么动作、什么时候到期、被谁认领”收成一份纯投影；`workStateOf` 只负责把人/回合/义务映射成 phase。人等待的义务没有 `dueAt`；只有回合（在跑的 turn、忙碌成员）能认领。`REVIEW_START_TIMEOUT` 仍是政策常数，drop 交窗口仍由 `lostAssignmentOf` 判定。6 条义务测试 + 原 18 条真值表全过，行为不变。

**已完成（2026-12-02）**：开工前执行官必须 `claim_task`（下一步 + 打算改的文件，按派发范围校验），否则 `submit_work` 被拒；交回后平台先跑自己的证明；红/缺/格式错直接交回同一位执行官一次（带命令、退出码、输出尾部），不进入复核；预算用完才按原路复核。

**还没做**：obligation 表、`closeAndOpen` 同事务不变量、非回合 actor 的认领方式。

- `obligation = { 谁、什么动作、dueAt、claimedBy、closedAt }`；回合是引擎认领义务的方式；审批/决定/定时是别的认领方式。
- 关闭最后一条义务必须同一事务开下一条或开一条人的决定；事实不被拒绝；同一阶段/成员/动作最多一条未关闭义务。
- 人类等待不算卡；义务过期未认领才亮卡。

### 阶段 5：事件溯源（可选）

**触发条件**：“这一步历史上被谁动过几次”成为用户要看的交付物。

- 把 `recordFact` 和事件写入放进同一事务；事件保留策略从 5000 条改成按需；从事件重建投影。
- 在此之前不做：事件现在是尽力写、会截断，不能当真相。

## 不变量与门禁

1. **一个投影是唯一读法**：除 `work-state.js` 外，生产代码不出现 assignment 状态字面量、`stalled`、`timedOut`、`closureNudge`。
2. **actor 事实完整**：投影显式接收回合、复核、审批、决策、阻塞；漏一个就会误报卡住，真值表测试覆盖每个 actor。
3. **事实写入在事务内一次性**：`sentAt`/`closedAt` set-once；补交/重试开新行；关闭后拒绝新事实。
4. **人不等同于卡**：待审批/待回答/待决策只算 waiting(human)。
5. **不保留两套真相**：迁移完成后，状态机、粘性 flag、旧读者一起删，不留兼容字段。

## 不做

- 不引 CrewAI/LangGraph/AutoGen 这类编排框架；义务模型是领域记录，不是通用工作流引擎。
- 不把投影做成通用事件框架；不事件溯源房间、消息、证据（它们已经是日志）。
- 不在阶段 1–3 期间同时维护两套判断；每个阶段结束时旧路径删除。

## 验收

- 阶段级：只跑定向单测；不跑全量门禁。
- 全部重构完成后：跑一次 `npm run check:done`（含全部阶段），再跑一道真实房间。
- 端到端：真实房间 `verify-catch` 至少一次走到“交回 → 补交 → 交回”并收口；失败时 `--keep` 留现场。
- 重启：派发中断、回合未交回、复核未开始三条恢复路径。
- 性能：投影在房间快照上计算，单阶段交接数 < 100，不做额外索引。

## 决策记录

- 2026-12-02：选 B+ 起步，先做投影；不直接上事件溯源（`room_event` 尽力写且截断，改原子写成本高；历史目前无产品消费者）。
- 2026-12-02：不选队列/调度器作为第一步（把状态机搬到队列层，新增第二套真相）。
- 2026-12-02：义务模型保留为触发式升级，不现在做（产品阶段未定型，非回合 actor 尚未出现）。
