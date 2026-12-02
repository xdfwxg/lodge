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
| **义务模型** | 每个未完成动作一条有期限的义务；回合是认领 | 关闭最后一条必须开下一条，写路径硬约束 | 义务重复/漏建；人类等待语义 | 大 | 非回合 actor 变多时 |
| 事件溯源 | 事件是唯一真相 | 完整历史、回放 | 事件要原子写、截断；历史目前无消费者 | 最大 | 产品要看历史时 |

## 架构（目标态）

目标不是“把状态读对”，而是让产品承诺变成结构：

- **基座**：回合租约、沙箱、审批、回执。只回答“发生了什么、副作用落在哪”。
- **产品生命周期**：dispatch 意图 + obligation 动作 + workState 投影。只回答“谁该做什么、什么时候到期、停没停”。
- **展示**：`presentRoom` 发布 `workState`；停因、`needsYou`、输入框都读它。界面不新增概念。

### 三层与唯一真相

| 层 | 拥有 | 不拥有 |
| --- | --- | --- |
| 基座 | 回合、租约、沙箱、回执、审批通道 | 房间、阶段、谁该动 |
| 生命周期 | dispatch 意图、obligation、workState 投影 | 引擎能力、工具面、模型、提示词 |
| 展示 | workState、stop/needsYou、卡片 | 自己推导 busy/stuck |

### 数据模型

```
dispatch    一次派工的意图：阶段、成员、原因、brief；不可变
obligation  一件待完成的动作：谁、什么、到期、被谁认领、何时关闭
turn        基座的回合事实：租约、closure、submissions、stopReason、回执
evidence    交付与判定的正文，仍在消息里；obligation 只引用
```

没有 assignment 状态机，没有 `stalled`/`timedOut`/`closureNudge` 粘性字段。

### 事务与不变量

- **closeAndOpen**：每个事实在同一个事务里关闭一条 obligation、开启下一条。关闭最后一条时没有下一条，提交失败。
- **进行中的阶段**：至少有一条未关闭 obligation 或一个被认领的回合；零条是结构错误，展示成可见的卡，而不是沉默。
- **唯一性**：同一阶段、同一成员、同一动作最多一条未关闭 obligation。
- **人的等待不是卡**：审批、决策、回答的 obligation 不按普通超时处理；人答了才关闭。
- **回合是认领**：引擎回合 claim 一条 obligation；租约到期未完成，obligation 回到未认领，房间亮卡，不靠 flag。
- **投影是纯函数**：`workStateOf({ dispatch, obligations, turns, humanFacts, now })`，不读环境、不写库；服务端把它发布进 `presentRoom`。

### 接口

```js
workStateOf(...) → { stage, phase, acting, waitingOn, stuck, because, since }
```

- 服务端是唯一生产者；UI 只读 `room.workState`。
- `closeAndOpen` 是唯一写路径；没有第二个地方改生命周期。
- 从 B+ 到义务模型，`workStateOf` 的返回形状不变，只换输入的事实来源。

## 原则对齐

| 原则 | 架构怎么满足 |
| --- | --- |
| 不裁剪 agent 能做什么 | 生命周期只记录动作和收口，不限制工具、技能、模型、提示词；能力仍由引擎和租约决定 |
| 只保证看得见、停得下、交得回 | 每条动作有 obligation 和回执；卡住是投影；租约可撤；closure 是回合硬事实 |
| 约束落在副作用上 | 沙箱、租约、审批不变；obligation 不新增权限，只记录“谁该做” |
| 不占用户时间 | 不新增设置和中间确认；房间自己推进，只有卡住或不可逆时出现一张卡；用户事后否决 |
| 时间花在引擎干活上 | 平台只做记录、推导和收口；不替引擎理解、不评测、不排位 |

**用户 30 秒内看到什么**：开房、说目标、房间自己跑；正常时不打扰；停住时只有一张“这一步停住了，继续/重做”的卡。没有新的状态词，没有“义务”这个词。

## 推荐路径与排期

按一天一个阶段估算；每阶段单独提交、单独验证，不把下一阶段的改动混进来。

### 阶段 0：现状（已完成）

- 补交卡死修复（`905ccbf`）：补交回合可提醒、第二次不交标 `stalled`。
- 提交门禁提速：去掉重复的 `PreToolUse`，`run-gates` 默认摘要；开发期自动门禁关闭。
- 已有可用件：`room_event` 的 `assignment.*` 审计、`rounds/replay.js` 诊断、基座回合回执（closure/receipt/stopReason）。

### 阶段 1：一个投影（0.5–1 天，当前）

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

### 阶段 2：B+ 事实行（1 天）

**目标**：删掉状态机，交接行只记事实；补交/重试都开新行。

- `assignment` 增加事实字段：`sentAt`、`submittedAt`、`closedAt`、`closeReason`、`integratedAt`、`deliveryFailedAt`；删除 `status` 列与 `ASSIGNMENT_STATUS`/`ASSIGNMENT_TRANSITIONS`。
- `recordFact(id, facts)`：事务内 set-once；`submittedAt` 允许补交更新（或补交开新行，二选一，优先新行）；关闭后拒绝新事实。
- 补交 = 新 attempt 行，`parentAssignmentId` 指向原交接；提醒按 attempt/回合记。
- 投影改读事实；`presentRoom` 发布 `room.workState`；UI 的 busy/typing/stop 只读它。
- 删除 `closureNudge`/`stalled`/`timedOut`/`paused`/`integrated` flag。
- 数据重置：`SCHEMA_VERSION` 加一，旧数据 `npm run data:reset`，不留 shim。

**退出条件**：所有状态字面量生产读者迁完；`stop.js`、`resume.js`、`members/remove`、UI 读投影；全量 `check:done`；真实房间 `verify-catch` 走到补交并收口。

### 阶段 3：回合中心（1 天）

**目标**：执行真相回给基座回合，assignment 只剩 dispatch 意图。

- `dispatch = { id, stage, member, reason, brief, createdAt, turnIds }`；无状态。
- 交回/判定/超时/发送失败读回合回执；`workStateOf` 组合“在跑的回合 + 未开始的 dispatch + 人的事实”。
- 删除 assignment 状态字段与剩余 flag；重启恢复读未完成 dispatch + 回合回执。
- 复核/多验收员/法定人数在回合集合上表达。

**退出条件**：重启、派了没回合、回合没交回、复核未开始四条路径有测试；全量门禁；真实房间跑一遍。

### 阶段 4：义务模型（2–3 天，触发式）

**触发条件**：B+/回合中心之后仍出现停住类 bug，或阶段开始接入非回合 actor（定时、webhook、外部服务、更多人工闸门）。

- `obligation = { 谁、什么动作、dueAt、claimedBy、closedAt }`；回合是引擎认领义务的方式；审批/决定/定时是别的认领方式。
- 关闭最后一条义务必须同一事务开下一条；同一阶段/成员/动作最多一条未关闭义务。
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

- 阶段级：定向单测 + `npm run check:done`（重大改动跑全量）。
- 端到端：真实房间 `verify-catch` 至少一次走到“交回 → 补交 → 交回”并收口；失败时 `--keep` 留现场。
- 重启：派发中断、回合未交回、复核未开始三条恢复路径。
- 性能：投影在房间快照上计算，单阶段交接数 < 100，不做额外索引。

## 决策记录

- 2026-12-02：选 B+ 起步，先做投影；不直接上事件溯源（`room_event` 尽力写且截断，改原子写成本高；历史目前无产品消费者）。
- 2026-12-02：不选队列/调度器作为第一步（把状态机搬到队列层，新增第二套真相）。
- 2026-12-02：义务模型保留为触发式升级，不现在做（产品阶段未定型，非回合 actor 尚未出现）。
