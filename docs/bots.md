# Agent 平台的设计

本文回答：Lodge 围绕 agent 做哪些事、为什么这样做，以及实现、运行、界面和验收的事实。全文分三部分：**地图**（做什么、为什么）、**手册**（怎么实现）、**状态**（现在到哪、哪些已验证）；状态里的计划、方向和历史都按日期读，落地前不改变当前行为。

> **文档边界**：`Lodge.md` 是产品规则、通用原则和判断内核的唯一来源；本文只写 agent 平台的实现、运行、界面规格和验收，以及这些原则在平台层的落地。两边冲突时，产品判断以 `Lodge.md` 为准，实现事实以本文为准；同一个事实只在一处定义。本文不重述产品规则：每条实现写“对应 `Lodge.md` 哪条 + 怎么实现 + 证据在哪”。
>
> **读法**：第一部分是结构和边界，不读代码也能懂；第二部分是实现细节，规则仍以 `Lodge.md` 为准；第三部分是状态、计划和方向，按日期读，不属于地图。

**原则：平台不裁剪 agent 能做什么，只保证它做过的事看得见、停得下、交得回；约束落在副作用上，不在能力上。**

**本节目录**：[第一部分 地图](#第一部分地图做什么为什么边界在哪) · [第二部分 手册](#第二部分手册怎么实现落在哪个文件) · [第三部分 状态](#第三部分状态现在到哪哪些已验证按日期读)

**产品是轻的：只给 agent 赋能，不占用户的时间。** 用户的时间该花在真正干活上——想清要什么、看结果、决定下一步，而不是读我们的过程、维护我们的设置、替 agent 过它的卡。尺子不是“功能全不全”，是“这一下之后，用户少花了多少时间”。所以：一屏一个决定；能默认的做对，不设成选项；边界卡只为拦住做不了的事，不为人管边界；过程收进详情，结果放在最先看到的地方；需要人持续照看才成立的功能，砍掉或重做。

本文按三部分读：**地图 → 手册 → 状态**。地图回答“做什么、为什么、边界在哪”，不读代码也能懂；手册回答“怎么实现、落在哪个文件”，规则仍以 `Lodge.md` 为准；状态回答“现在到哪、哪些已验证”，按日期读，不当地图。

# 第一部分：地图（做什么、为什么、边界在哪）

## 目标

Lodge 是本地优先、以房间为一等本体的多 agent 工作台：**聊天室把一件事说清楚，工作室把一件事做出来。**

用户只做三件事：说目标、回答最多几个带推荐答案的问题、看结果后说继续 / 退回 / 叫停。房间留下目标、契约、阶段、证据、判定和交付；换成员、换引擎、换身体，房间还在。

Agent 平台的目标只有三条：

1. **不裁剪能力**：目标、边界、验收交给 agent；循环、工具、上下文归引擎。平台只约束副作用。
2. **看得见、停得下、交得回**：每回合有事实和回执；越界有事实；停止有唯一判据；交付带可重跑的证明。
3. **长任务可托付**：可停、可续、可重做、可换人；失败落在模型或合同上，不落在调度上。

**非目标**：不做通用编排框架、不做云端多租户、不替模型做理解、不做通用记忆系统、不承诺零失败、不把“多 agent”当卖点。

## 必须原则

这十条是 [Lodge.md 的原则总表](../Lodge.md#原则总表) 在 agent 平台的展开，是摘要，不是第二套定义；与原则总表冲突时，以原则总表为准。

| 原则 | 一句话 |
| --- | --- |
| **约束副作用，不约束思考** | 工具面、写边界、审批、沙箱管住能做什么；推理路径、措辞和工具选择留给模型。 |
| **房间是真相，任务包是投影** | 目标、阶段、契约、证据、判定只在房间；任务包只服务一次交接，不存档。 |
| **语义归模型，机制归 harness，规则归业务** | 理解、生成、选路归模型；循环、上下文、审批归 harness；完成、权限、证据、金额归业务。 |
| **完成只认验收，证据优先于自述** | 机器能验的不交给模型；判不了的才交给验收员；人只事后否决。 |
| **边界落在动作前** | 能用测试、类型、接口、门禁拒绝的，不写进提示词；提示词只留理解和措辞。 |
| **过程控制归引擎和监督面** | 房间不持有回合 API、存活时钟、重试编排；被停先续跑，续不了才重开。 |
| **能力从事实来，不从排名来** | 装没装、登录没有、工具面是事实；发现即可见，登记后同一套规则；好坏让任务说。 |
| **长任务是常态** | 心跳是唯一判活；预算是保险丝；可停、可续、可退回，不用人守着。 |
| **人只处理不可逆、不可验证、改变方向的事** | 其余默认自动；人拿到的是能看、能退回的交付，不是逐步确认。 |
| **产品轻，默认值就是产品** | 一屏一个决定；能默认的做对；过程收进详情，结果放在最先看到的地方。 |

## 产品特色

这些是 Lodge 与其他 agent 产品不同的地方；完整定义在 [Lodge.md 的「产品北极星」与「原则总表」](../Lodge.md#产品北极星)，这里只保留 agent 平台最独特的摘要。产品取舍用 `Lodge.md` 的「判断内核」：四问两则、两条边界和冲突顺序，不另立一套标准。

- **房间是一等本体，轮次才是工作单位。** 目标、成员、阶段、证据、结论、工作区都属于房间；完成只结束这一轮，房间回到空闲，换成员、换引擎、换身体，房间还在。
- **两条腿都完整。** 聊天室负责说清楚，工作室负责做出来；两者都是完整产品，不是大厅和车间，也没有第四种底层角色。
- **完成是验收，不是自述。** 规划师只拆解，执行官每步执行，验收员每步自验；机器能验的不交给模型，判不了的才交给验收员；人只事后否决。
- **交付自带证明。** 证明随 `submit_work` 提交，平台在干净副本里跑；改变行为的步骤必须改动前红、交付后绿；没有 verified 证明不能确认。
- **契约是唯一判据。** 每条要求落到阶段和工作包，完成清单是契约的投影；执行官和验收员读同一份，平台是唯一裁判。
- **平台只做三件事：给边界、给事实、给收口。** 不替 agent 理解、不替它跑 loop、不替它决定下一步；能默认的做对，卡只在挡住时出现。
- **真相只有一份。** 房间、阶段、证据、判定落在持久存储；事件是事实，聊天是投影；一个词、一张表、一个函数，旧数据直接清，不留兼容层。
- **长任务是常态。** 可停、可续、可重做、可换人；心跳是唯一判活，预算是保险丝；失败落在模型或合同上，不落在调度上。
- **本地优先。** 跑在用户自己的仓库和已登录的 CLI 上；没有账号，没有上传，数据不外送。
- **接入即胜任，不排名。** 装得上、能交回的引擎默认能干好自己那份活；平台不评测好坏、不按“测没测过”打折，也不替 agent 做它自己能做的事。
- **优秀才用。** 新能力先回答：它让系统更会验收，还是只是更会表演自主？没有真实调用点、没有证据、没有第二个实现，就不加。
- **只约束副作用，不约束思考。** 工具面、权限、审批、工作副本和门禁管住能做什么；推理路径、措辞和判断留给模型。
- **可复现的地方给复现，不可复现的地方给账本和否决。** 平台不假装所有工作都能机器验证；判断类工作看理由和后果，记录照实留下。
- **按摩擦放宽，不按想象放宽。** 越界被拦一次记一条；人看过“挡在哪、挡了几次”再决定要不要放宽。
- **事故即门禁。** 每条规则都来自一次真实失败，并落成一条会红的测试；政策是事故的函数，不是想象的函数。
- **物理厚、协议薄、语义放开、证据硬、人放少。** 物理约束不交给模型自觉；协议只承载状态与转移；判定留给模型；收口靠可重跑的证据；人只出现在不可逆、不可验或会改变方向的地方。
- **好用先于好看，好看来自克制。** 一屏一个决定；默认值就是产品；岛是唯一讲故事的地方，其他界面保持安静；每个状态都要设计，命名不解释。
- **谁被监督，谁不判自己。** 桌面壳从外面探活、杀进程重启；服务自己的自检只给没有监督者的 CLI/dev 兜底。监督只决定继续或停止，不改写业务结论。
- **边界是唯一不变量，一步就是一次事务，只信复现。** 成员的手碰不到盒子外；工作副本、授权单、预算、期限、证据和提交构成一次事务；平台在干净副本里自己重跑，不靠“我说做完了”。
- **明确不做。** 工具名权限（会过时）、每引擎适配层（越多越亏）、把流程写进提示词（模型换代就失效）、每个动作都问人（能力增长后必被关掉）、exec 白名单（会把 node/git 生态打断）。

## 设计思想

- **房间是账本，引擎是执行者。** 房间写契约、派 assignment、收证据、判验收；引擎自己跑 loop、用工具、管上下文。平台不抢 loop，不替 agent 踩节拍。
- **先边界、事实、收口，再谈智能。** 智能归引擎，结构归产品；新增功能先回答它属于边界、事实还是收口。
- **失败便宜且可见。** 能停、能续、能退回、能换人，比“更自主”重要；失败要成为事实，不是沉默。
- **不猜能力，不排名。** 不预检好坏，不做评分和可派活集；失败即事实，给下一步。
- **事实只留一份。** 一个概念一个词，一个判断一处推导；旧数据直接清，不为旧字段留兼容层。
- **引擎是画像，协议是驱动。** 一台引擎的差异写成一份画像，不写成产品里的名字表或按引擎名的分支；产品只跟实例的 id、别名、显示名、能力和边界说话。
- **文档是承诺。** 没有新判断不新增文档；新增判断先改已有的一份；计划完成即并入正式文档并删除，不养档案。
- **为长期任务赢，不靠模型或提示词。** 差异化在连续性、证据、恢复和人的介入点；模型只做理解与计划，完成、权限、证据和金额的判定留在代码。

### 工程纪律（从真实事故里留下的）

- **替换不是追加。** 给引擎传工具白名单会关掉名单外的一切；挂了 MCP 的回合必须把 MCP 工具带进名单。名字不可用就是没选到，不回退成“全给”。
- **工具调用要落成事件。** 只有文本流没有活动，房间就拿不到提交；工具开始/结束要成对落，结束带 `ok` 和结构化回执。
- **模型错误也是正常收尾。** 终态必须带原因，不能把 404 记成“完成 + 空回复”。
- **只在无副作用时重试。** 还没有正文、也没有工具调用之前断了才重发一次；已经有输出或工具调用不重跑，被信号杀死的回合也不重试。
- **预算归产品，执行归基座。** 数字由 `shared/turn-budget.js` 声明，基座缺声明时用安全默认并执行；“还活着吗”不是预算项，心跳才是唯一判活。
- **轮次字段只能用 `updateRound` 写。** `updateRoom` 拒绝轮次字段；终态轮拒绝写入。能写成回归测试的就写成测试。
- **重启路径要真的重启一遍。** attach 失败只在启动日志里出现一行，单测抓不到这类状态错层；杀进程再拉起比十次单测更能抓到。
- **探测不等于可用。** 登录探测只证明有凭证；真实请求才是证据。报告里写“探测到登录”，不写“可用”。
- **通过的判定要能被拒绝。** PASS 的 `falsify` 必须在复核副本里跑通；找到反例还判 PASS 要被拒；覆盖表要求原样抄契约，模型改写要被拒。
- **停下来的回合不是交付。** 被停下/失败的回合不写结果证据、不进复核；停进程归基座或监督面，房间不按时间判停。
- **复核超时量沉默，不量干活。** 验收员在窗口里有自己的动静就重新起算；真静满一个窗口才结束这一拍。
- **PASS 撞上不能重跑的证明是退回，不是等人。** 交付证明重跑失败时，验收员的 PASS 不成立，按验收退回走同一条返工路。
- **复核与签收用同一套通过条件。** 一份事实只能有一个判定入口；PASS 不能因为暂停被闷死，系统收口失败要落一条系统消息。
- **复核的验收员在发起时固定。** 同一份证据的补发只找还没回报的人，成员后来变化只影响下一拍；复核副本重建也回到这一拍的候选提交，不按源仓库 HEAD。复核请求没送到时，证据不记成“已送审”。
- **补交是一个模块（2026-12-09）。** `runtime/review/supplement.js` 是唯一入口：先写 `supplement = { stage, targets, at }` 事实再投递，按实际送达的成员收窄；补交回合被收下后清掉。补交回合没有 `submit_work` 时落 `proof-supplement` 停因，亮“补交时没有交回证明”的卡，不再静默停。所有催补交只能调用 `requestProofSupplement`；门禁会拒绝自己写 `supplement` 或只发文案的路径。
- **失败的 attach 要拆干净，关闭要有期限。** 失败路径先 `detach` 再标记；`shutdown` 用超时上限兜底，避免僵尸进程。
- **诊断先读账本。** 终态、digest、stage 状态都在库里，先读再下结论。

### 形状预算（2026-12-05）

**新能力先消失进已有形状，而不是长出一个新功能。** 判断标准不是“代码能不能复用”，而是用户要不要为它多学一个名词、多一个入口、多一个决定。能落进房间已有的对象/动词，就不要新增页面、卡片类型、状态词或顶层字段。

- **先修形状，再放能力。** 已有形状本身错了时（例如回合采集把命运写在 390 行 if 里），先改形状，不把新能力硬塞进去；否则只是把复杂度藏得更深。
- **字段有家。** 新的阶段级事实进 `stages[i]`、`waits`、`review`、`contract` 这些已有子对象；不因为实现方便就给 `workRound` 加第 52 个顶层字段。新顶层字段必须对应一个用户能说出的第一等概念。
- **一张人卡。** 人要做决定时复用 `DecisionCard` 的形状；只有决策语义真的变了才加变体，不按“哪个模块需要”长新卡。
- **一个状态词。** 内部可以有多台状态机（房间、轮次、阶段、聊天），界面只投影一个状态词；同一件事不能既叫 `wait` 又叫 `needsYou` 又叫 `blocked`。
- **先删再建。** 新能力如果能被已有能力吸收，就删掉重复入口；删不掉时才新增，并写清它为什么不是重复。

**当前的形状债**（不是功能清单，是下次动刀的位置）：`workRound` 已有 51 个顶层字段；人决定卡在代码里有 11 个组件；`needsYou` 与 `wait` 仍是两份“在等什么”。新能力先按上面的预算走，不急着一次重排。

## 产品从哪来

房间是一等本体：**聊天室**用规则让多个 agent 围绕一个话题讨论，**工作室**用分工让多个 agent 围绕一个目标协作。成员可以是不同引擎，也可以是同一引擎的多个人——产品不挑“更聪明的那个”，它让不同的智慧落在同一个记录上。

**平台卖的不是智能，是结构。** 谁在做、做到哪、凭什么算做完、什么时候该停、结果怎么交回来。agent 越强，这一层越薄，但结构不会消失：总要有人持有记录、边界、停的人和交回的路。

**给每个新功能的尺子：如果 agent 强一倍，这个功能还成立吗？** 房间、分工、证据、停、交回成立；替它写例子、替它决定哪边错不成立。

**已知的失衡**：代码重量集中在验收机器上。判断层应当随 agent 变强而变薄——多用运行事实，少用形状规则。

## 平台只做三件事

这些是 agent 自己做不到的；除此之外的事，平台不替它做，也不拿到用户面前。

**一、给边界**

- 一回合一份租约（`server/crew/turn-lease.js`）：工具面、工作副本读写、MCP、预算、网络、审批、沙箱档位合成一个对象，构造时校验，拼错即失败。
- 沙箱只约束副作用（`base-rs/src/sandbox/`）：写只允许自己的副本与临时目录，别人的副本、基座数据、凭据连读都拒绝，出网只走声明出口；立不起来就拒绝这一回合。被挡住的动作是事实，不是沉默：这一回合的拒绝规则带标签，基座读本机沙箱日志，把文件、网络、执行上的越界写成一条带回合身份的消息（`sandbox/denial.rs`）；引擎启动时的系统探测不算越界，不进时间线。开工前还有一张边界卡：方案落地时从计划推出能写哪些文件、能去哪些网站，和这台机器的保护检查一起存进轮次；报告只是事实，缺报告或存在硬缺口不再拦住方案，真实回合仍由沙箱约束（`shared/round-boundary.js`、`runtime/apply-plan.js`）。
- 外部动作不禁止、先问人（`kernel/live/approvals.js`）：推送、安装、删除、发送走审批卡，规则只看副作用。**问人不挑引擎**：pi / ACP 走引擎自己的通道；没有原生通道的（claude / codex）由基座 MCP 网关在转发外部工具前走同一个审批端点；拒绝、问不通或超时都不执行。Windows 上默认放行除删除外的外部动作，删除不管房间等级一律要人确认（`approvalNeededFor`）；macOS 默认只在删除、推送/发布、对外发送、安装、提权这五类动作上问人，访问公开网页不占卡，放手等级全放行。出网不在运行中问人：能去哪些网站由房间等级在开工前物化成清单，随租约走，代理按清单放行、清单外当场拒绝并记成事实（`shared/egress-scope.js`、`base-rs/src/egress.rs`）。引擎自己的控制面（画像里的 `controlHosts`，如 codex 的 `chatgpt.com`）按同一等级放行：最稳不放，标准和放手放行并在边界卡上单列「程序自己的网络」，不混进开发网站（`shared/engine-fit.js`）。
- 按步的形状批一次（`server/crew/approval-shape.js`）：批准一次，这一步同类动作放行并记账；换一类、换一步重问。卡片在按下前说清覆盖范围。
- 角色决定“不做什么”，不决定“只能做什么”（`shared/role-definitions.js`、`tool-scope.js`）：规划师只读、执行官写、验收员只判——分工，不是能力裁剪。边界由沙箱只读副本、租约工具面和回合门禁强制，不按引擎能不能收窄工具面来挑角色。

**二、给事实**

- 结构化交回（`shared/gate.js`、`gate/mcp-server.js`、`gate/tool-registry.js`）：只认 `submit_work` 的摘要、文件、认领项和证明；文字不是结果。工具面（`GATE_TOOLS`）与执行器（`gate/tools/`）分表，名字由测试固定；证明随 `proof` 字段提交，平台在**这份交付**的干净副本上跑支持的类型，红就当场退回。
- 契约例子写进上下文（`runtime/gate-context.js`）：派发时把要求与例子写进副本；交回时回显期望、实际、命令，不拦交回。例子是期望，平台不执行它；验收员对照执行官交回的实际输出判。
- 证据与回执（`runtime/turn-capture.js`）：谁、跑了什么、退出码、改了哪些文件。判定时平台结论留在判定上，不要求交付自证。
- 越界可见：包外改动退回并写进时间线；回合中改到包外已跟踪文件即停（`runtime/boundary-watch.js`），要改先申请（`request_scope`），放行只记一处。提交时才发现、已经提交的包外改动先交回执行官退回，不进复核；同一阶段第二次仍越界就停成越界停因，不让人等一张没有动作的签收卡。交付自身的 blocker（包外改动、证明无效）在收口时落成可处理的停因；返工在跑时规划师不交方案、不开卡，缺口等重做回来再补。
- 回执兜底（`runtime/turn-state.js`）：工具事件整条丢了、回执里同一次成功的提交还在时，按回执补回这条调用；被拒的调用不补，后到的活动事件替换回执副本，不重复计数。
- **回响只给能改变下一步的那一条**（2026-12-02）：判据只有一句——引擎能不能因此做出不同且正确的下一步？能、而且就是这次动作 → 回在同一次工具结果里；能、但要下一回合 → 注入那位成员下一回合的提示词；不能 → 只进房间事实，不进上下文。回响必须同时满足：归属（关于它刚做的动作）、及时（下一次决策之前）、可执行（说清能改什么）、一致（同一种动作永远同一条规则）。停因表（`crew/blocked.js`）一张表、两个读者：人看的文案和引擎能执行的备注；每个停因必须显式归到“告诉引擎”或“故意不告诉”，由测试守住。不把平台的所有动作都塞进提示词——过程话会占满上下文，也会训练引擎围着检查器优化。
- 重放不重复（`store.js` 的 `frame_claim`、`server/engine.js`）：一条流、持久游标、按 id upsert；一个状态一条事件。

**三、给收口**

- 停的判定只有一处（`server/crew/stop.js`、`runtime/stop.js`）：从审批、问题、交接、复核、越界这些事实推；**基座 idle/tool 判停已关，房间也不再按时间判活，存活只归监督面**。
- 失败收口（`runtime/review/session.js`、`delivery/handoff.js`）：拒绝逐条说缺什么；重试有界；同一检查两次同样跑红就停，交回契约的主人。
- 判定分层：机器能验的只有可执行事实（检查绑住改动、证明在干净副本里重跑、空白/尺寸等像素事实、覆盖与越界按事实核对）；例子是期望，平台不执行，由验收员对照实际输出判；模型只判判不了的（judgment、diff 外的代价）。契约强度只数两份：复核信和交付卡各写一行「X 条可重跑检查 · Y 条只能人判断」，不新增卡；验收员据此分配注意力。
- 契约到目标的引用逐字核对：每条要求带 `covers`，把目标里对应的一句原样抄进去；平台只做子串核对（找不到、没引用就退回重写），不替规划师判断理解。执行官看不到整段目标，契约里的这句原话随要求一起给它；验收员也看到同一句，判的是目标那句话。
- 目标覆盖：目标按句读，每句要么被某条要求的 `covers` 接住，要么在非目标里写明不做；复核信和交付卡各显示一行，漏句在复核前显形（`shared/goal-coverage.js`）。这是可见性，不是语义判断。
- 验收员带可复跑 `check` 的 blocker/major finding 是交付事实，直接交执行官返工；`coverageGaps`（契约漏了行为）和 `contractConflicts`（两条要求/例子互斥）是契约问题，交规划师改验收方式。交付事实和覆盖缺口同时出现时先修交付，不把“实现已经不对”当成“补一条检查就好”；契约自身矛盾例外：矛盾没解开，执行官再改也满足不了，先交规划师。同一阶段交给规划师改契约最多三次，到线停成可处理的停因；规划师一轮里给的几条改动一起落地、只重开一次复核，不会只生效最后一条。
- 既有测试是判分标准：这一步改了断言、删了检查，平台在收口前按测试改动指纹识别为改判分标准，交规划师（`review.standard_edit_routed`）：接受就把新判据写进契约，不接受就退回恢复原测试。它不按普通交付放行，也不占执行官返工预算；同一版改动经规划师改过契约后不再重复拦，改出新的测试版本要重新确认。
- 判定属于它看的那版契约：契约一改，旧票作废，必须按新标准重新复核，不沿用上一次的通过结论（`reviewState` 按 `contractRevision` 过滤旧票）。改版后的复核按新要求重新发起，旧判定不参与计数。
- 例子必须能区分“删除”和“替换”：同一个输入，标点删掉和换成 `-` 得到同一个期望，就是没有区分力的例子；平台在提交方案和改验收方式时直接拒绝（`ambiguousExampleOf`），不等到复核才发现。
- 契约给了例子的要求一律由验收员逐条给结论：例子是期望不是命令，平台不执行它，不能因为执行官那条检查跑绿就省略；平台按 `needsVerifierOf` 把这类要求强制放进复核范围和覆盖表。渲染图接近空白时，验收员判通过也会被平台按像素事实改判退回（`review/checks/visual.js`）；视觉效果好不好看由人看，不进验收员的覆盖表。
- 决定的粒度按步：平台按事实能判的不出卡；分工与证据交给角色，留痕；只有不可逆、朝外的事到人手里。
- 完成只事后否决：验收通过即完成；人拿到的是能看、能退回的交付卡。已经通过却收不了口（还有交接没合上、契约要求没判定）也落成停因，不停在一张没有动作的签收卡上。
- 两份证明打架时找契约的主人（`runtime/review/owners.js`）：谁错是一张表。

## 整条链路的 16 段

（2026-12-08）工作室主链从用户输入目标，到产品、基座、引擎，再回到证据、复核和交付，只有这 16 段；每段只有一个代码落点。“还能更好”只写方向和触发条件，不写待办。聊天室是另一条五段链，见本节末；界面是这些段落上的投影，规格在「界面与文案」，不单列一段。

| # | 环节 | 代码落点 | 这一段由谁保证 | 还能更好吗 |
| --- | --- | --- | --- | --- |
| 1 | 目标路由 | `actions/room/lodge.js`、`rooms/create/` | 主持只决定开聊天还是工作室；目标、附件、来源一起进新房 | 结构化目标表单；首屏成本高于收益，不做 |
| 2 | 建房与准备 | `rooms/create/provision.js`、`workspace.js`、`readiness` | 工作副本、成员、技能、MCP、沙箱、预算一次备好；起不来当场拒绝 | 建房前不跑引擎自检；真跑不起来由回合事实说明 |
| 3 | 规划与组队 | `shared/crew-proposal.js`、`runtime/apply-plan.js`、`engine-fit.js` | 契约结构、阶段、工作包、clauseIds、引擎可用性在这里校验 | **有**：目标覆盖报告；见「给收口」 |
| 4 | 轮次与状态 | `shared/studio-commands.js`、`round-gate.js`、`rounds/command.js`、`shared/round-reducer.js` | 动作 × 状态一张表；15 个入口由覆盖测试锁住，测试会扫描实际调用点；快照和事件同事务 | 纯事件源 reducer 已落地（2026-12-09）；golden replay 用真实 SQLite 对账 |
| 5 | 任务包与门禁 | `task-package.js`、`runtime/gate-context.js` | 任务包是一次投影，带内容 hash；门禁上下文只放这一步要用的例子、边界和认领 | 直接交给引擎原生 task；引擎接口不统一，不做 |
| 6 | 交接与队列 | `delivery/handoff.js`、`assignments.js`、`base-busy.js` | 摘要键去重；只有送达失败能重开；基座忙有 30 分钟上限 | **没有更好**：基座无队列，产品持账本是对的 |
| 7 | 角色与引擎 | `shared/role-definitions.js`、`runtime-port.js`、`members/add.js` | 角色定义是唯一出处；引擎能力是声明的事实；端口有契约测试 | 第二个 runtime 出现前不预造 |
| 8 | 执行边界 | `boundary-watch.js`、`write-boundary.js`、`egress`、审批、基座沙箱 | 基座守工作副本根与出网；产品守回合中/回合后的包边界；外部动作先问人 | 按文件在 OS 层收窄写权限；会挡住回合中扩包，暂不做（2026-12-08 决定） |
| 9 | 采集与收据 | `turn-capture.js`、`result.js`、`check-receipts.js` | 回合只采一次；工具调用结构化；回执补全被截断的入参，工具事件丢了也能补回 | **有**：回执兜底；见「给事实」 |
| 10 | 监督与恢复 | `supervisor-runner.js`、`rooms/live/liveness.js`、`resume.js`、`waits.js`、`dead-letter.js` | 存活只看 heartbeat；等待有 TTL；重启续接 | **有**：进程 SIGKILL 后持久化恢复演练 + 状态重放用例 |
| 11 | 复核与验收 | `acceptance/acceptance.js`、`review/settlement-routes.js`、`review/outcomes/`、`review/request/`、`proof-runner.js` | `settle.js` 只做共享收口；路线表首命中，失败按主人表分路；平台短路先走同一次一票收口 | 高风险房加独立目标复核；探针红了再上 |
| 12 | 收口与交付 | `complete.js`、`delivery.js`、`auto-accept.js` | 验收通过即完成；收不了口落停因；人只事后否决 | **没有更好**：完成 = 验收通过是产品规则 |
| 13 | 人的决定 | `stop.js`、`items.js`、决策卡 | 一屏一个决定；同时只开一张卡；常见细节默认 | 决定卡形状门；卡数上升再加 |
| 14 | 历史与续轮 | `history-contract.js`、`memory.js`、`rounds/start.js`、`rooms/live/retire.js` | 每回合历史合同；已批准记忆；上一轮交付；归档回收 | 语义检索；当前体量不划算 |
| 15 | 成本与预算 | `shared/usage.js`、`rounds/budget.js`、`evals/rooms/costs.mjs` | 用量事实带 costStatus；未知不冒充 0；预算只按已知下限 + token 保险丝 | 引擎报真实费用；基座 heartbeat 目前没有费用 |
| 16 | 评测与门禁 | `evals/rooms/`、`scripts/gates.mjs`、`check:undef` | 真房评测 + 独立尺子；静态门禁查未声明名字 | **有**：失败路径用例、kill/restart 演练、关键模块覆盖 |

**16 段之外的落点**：`server/crew/accounting.js`（每回合账本）、`plan/contract-approval.js`（高风险合同人批）、`runtime/next-action.js`（四源下一步）、`runtime/member-copy.js`（决定副本对齐）、`review/fast-path.js`（小任务快路）、`review/checks/evidence-refs.js`（判定引用校验）、`acceptance/verification-obligations.js`（验证账与 `ready`）、`ui/src/room/studio/brief*.js`（一步简报）。它们挂在第 3、4、10、11、12、13 段上，不新增段。

**聊天室的行动地图（工作室主链之外的五段）**：主持分流（`rooms/create/lodge.js`、`rooms/chat/host-intent.js`、`chat/chief.js`）→ 请人与席位（`rooms/chat/cast.js`、`shared/chat-stances.js`、`shared/chat-voice.js`）→ 发言与消息投影（`rooms/chat/projection.js`、`rooms/chat/scheduler.js`）→ 结论与交接简报（`rooms/chat/brief.js`、`shared/handoff-brief.js`）→ 转工作室或归档（`rooms/chat/service.js`、`rounds/start.js`）。规则见 `Lodge.md` 的「聊天室」与「两条腿」。聊天室不走工作室的 16 段，也不共用工作室的账本投影。

## 约束落在哪一层

先问一句：这条规则能不能让代码拒绝？能，就不写进提示词。提示词只留给模型真正擅长的事：理解目标、取舍、措辞。

| 约束 | 代码落点 | 钉住它的测试 |
| --- | --- | --- |
| 工具面按角色裁剪 | `server/crew/tool-scope.js` | `tool-scope.test.js` |
| 外部动作先问人 | `server/crew/external-actions.js`、`kernel/live/approvals.js` | `external-actions.test.js`、`live-approvals.test.js` |
| 下一棒由系统递，模型不写 @ | `rooms/studio/delivery/relay.js`；`@` 只在 `kernel/live/bus.js` 生成；建房 `followMentions: false` | `relay.test.js`、`live-chat.test.js` |
| 工作包是写边界 | `delivery/write-boundary.js`、`runtime/result.js` | `write-boundary.test.js`、`result-boundary.test.js` |
| 证明随交回提交 | `shared/proof.js`、`delivery/proof-runner.js` | `proof.test.js`、`proof-runner.test.js` |
| 完成只认验收 | `acceptance/acceptance.js`、`runtime/review/*` | `server/crew/rooms/studio/acceptance/acceptance.test.js`、`review-flow.test.js` |
| 轮次、阶段、聊天各只有一张转移表 | `shared/states.js`、`kernel/round.js`、`plan/stage-transitions.js` | `states.test.js`、`round.test.js`、`service-stages.test.js` |
| assignment 只有事实，没有状态机 | `assignments.js`、`assignment-projections.js` | `assignments.test.js`、`work-state.test.js` |
| 分层与禁止编排框架 | `layer-boundaries.test.js`、`negative-list.test.js` | 同名测试 |
| 用户文案不漂 | `shared/product-copy.js` | `ui/src/copy.test.js`、`server/crew/copy.test.js` |

## 实现结构

`Lodge.md` 的[原则总表](../Lodge.md#原则总表)是唯一判断源；这里只留实现事实。

**形态。** Node 24、ESM、无框架；UI 用 React 19 + Vite；桌面用 Electron 壳。基座是本仓库的 Rust 薄基座 `base-rs/`，默认 8799；数据在 SQLite 单文件（`SCHEMA_VERSION=10`，版本不一致拒绝启动）和房间目录的 `transcript.jsonl` / 证据里。旧数据不迁移，`npm run data:reset` 重建。

**目录。**

- `server/crew/rooms/studio/{plan,delivery,runtime,acceptance}/`：规划与阶段、交付与交接、运行时编排、验收与判定；验收规则一条一个文件。
- `server/crew/{kernel,store,actions}/`、`server/http.js`、`server/app.js`：状态与转换、仓库与事务、HTTP 动作、传输与组合根。
- `shared/` 是纯契约；`ui/src/` 是界面；`electron/` 是壳；业务只写 `server/crew/`，驱动差异在 `server/base.js`，依赖只向内。
- 平台的目标是多平台，macOS 先做；沙箱是“中性边界 + 可替换后端”，契约只写能力需求，新平台的后端必须过同一套攻击基准，不改房间契约。基座不认识房间、阶段、工作包、判定；它只认识声明（租约字段、画像、沙箱输入）。
- 独立性是事实不是闸：同源与否由 `server/crew/independence.js` 算出，写进交付卡和摘要（独立复核 / 同源复核 / 你来确认），换身体和收尾都不因它拦。

**房型是策略，不是第二套房间模型。** `Room` 记录是唯一实体；`room-types/*` 是描述符，`rooms/<mode>/kind.js` 只装配创建运行、只读投影和生命周期三组窄接口；新增模式 = 描述符 + kind + 视图 + 自己的动作入口，不改 `Room`、另一间房或共享房间协议。运行期不切换房型；底层角色仍是规划师、执行官、验收员三类。

**不可拆分标尺。** 一个模式的创建记录、等待信号和只读投影能独立测试、独立变化，所以各自成模块；房间身份、消息和交接必须一起保持一致，所以留在房间本体。

**五层与门禁。** 内核 → 业务 → 驱动/端口 → 传输 → 界面。`server/api-contract.js` 是显式协议：每个接口的方法、路径、回应形状和鉴权口径；路由表就是它本身，少处理函数或写下表外接口，启动即失败。依赖方向由 dependency-cruiser 拒绝：`no-circular`、`ui-not-to-server`、`server-not-to-ui`、`shared-not-to-node`、`crew-not-to-transport`、`kernel-not-to-room-engines`、`chat-not-to-studio` 等。`shared/` 不 import `node:`；`electron/` 不 import `server/` 或 `ui/`。

**状态图。**

```text
房间  idle / active / paused / stopped / archived
  └─ 轮次  planning → active → completed / rejected / failed / superseded / stopped
       ├─ 工作室  阶段 pending → active → passed；交接只记 sent / submitted / closed 事实
       └─ 聊天室  discussing → summarizing → concluded → discussing
```

- 房间与轮次是两层事实；交接没有状态机，`work-state.js` 只回答“这一刻谁在动、在等谁、算不算卡住”。`stopOf` 是“停没停”的唯一事实，`needsYou` 只是它的投影。
- 轮次终态不回退；退回是重新打开阶段或新建交接，不改终态记录。开始、完成、停止、退回、失败、作废在同一个事务里改轮次、房间指针和事件。
- 建房把项目、房间和第一轮当成一次提交写；任何一张表失败都一起回滚，不留下半间房。组队的计划落库是提交点：成员先开出来，计划写不进去就把新成员撤回，对齐继续等下一版；房间在等用户回答问题时，方案不落地，不替人清掉问题。
- 建房接口直接带方案也过同一套契约校验：边界、非目标、每条要求的验收方式、可见要求的例子和 clause id 都要成立，不能从 API 绕开规划师的规则。首轮派发失败时，方案已经落库的房间标成 `setup` 停因；用户说一句就把同一阶段重新派发，不是一间看起来在跑、其实没人动的房。

**链路归属（状态只从这里写）。**

| 链路 | 唯一入口 | 谁拥有状态 |
| --- | --- | --- |
| 派发 | `rooms/studio/command.js` → `effects/queue.js` → `runtime.handleWork`/`runDispatch` | 效果队列；不直接叫成员 |
| 转移门 | `rooms/studio/round-gate.js` + `shared/studio-commands.js` | 动作 × 状态表 |
| 阶段转移 | `shared/stage-transitions.js`（`rooms/studio/plan/stage-transitions.js` 只是 facade） | 阶段状态 |
| 结果与证据 | `runtime/worker-result.js` + `runtime/result.js` | 证据、候选和写边界 |
| 复核 | `runtime/review/session.js`（检查点）+ `request/verdict/settle` | 复核轮次 |
| 规划决定 | `plan/planner-decision.js`（判定）+ `runtime/planner-routing.js`（落决定、交接） | `lastPlannerDecision` |
| 补交 | `runtime/review/supplement.js` | 一次性补交事实 |
| 停因 | `rooms/studio/block.js` + `blocked.js`（文案） | `room.blocked` |
| 暂停/恢复 | `pause.js` | `state`、`pauseReason`、`idle`、`noProgress`；用户、额度、监督面、成员异常、审批、换身体、复核放行只在各自出口留事件 |
| 等待 | `waits.js` | `workRound.waits` |
| 证据窗口 | `rooms/studio/acceptance/evidence-window.js` | 最后一次重做之后交回的证据；认领对账和检查收集读同一份 |
| 等人回答 | `rooms/studio/runtime/plan-wait.js` | `openQuestion`、`planBlock`、`lastPlanBlock`；方案没过、缺事实、预算到线都写同一份等待，已有卡时不叠第二张 |
| 续接 | `runtime/resume.js` + `plan/resume-decision.js` | 重启后的同一份交接 |
| 交接与合并 | `delivery/handoff.js` + `delivery/integration.js` | assignment 与集成结果 |

`round-gate-coverage.test.js` 锁住入口清单和这些写路径：新链路自己写 `blocked`/`supplement`/`openQuestion`/`planBlock`、绕过队列或另开阶段状态表都会红；`pause.test.js` 锁住暂停/恢复只有一个写形状。
- 终态轮拒绝写入；`shared/work-round.js` 是轮次字段的唯一清单，`shared/states.js` 是状态与转移的唯一清单。
- 轮次写入只走命令层：`applyRoundEvents({ store, roomId, events })` 用纯 reducer 把语义事件算成状态，快照和事件同事务；事件带 `applied_seq`，阶段状态由 `shared/stage-transitions.js` 校验。旧的 `*.applied` / `round.patched` 补丁只在重放旧日志时认。
- 工作室的四类入口（HTTP 动作、gate 工具、持久队列、回合捕获/规划师回合）共用 `shared/studio-commands.js` 的“动作 × 状态”表和 `rooms/studio/round-gate.js` 的适配：允许、拒绝（带原因）、或者现在不行等人（`wait`）。
- 聊天室得出结论后在同一间房进入执行（`chat → studio`），不是另开一间房：讨论期的成员身体和群先从 live 摘下，工作室存好、接上后才退役，平台生成的讨论临时目录同时收掉；人选的非 git 文件夹是用户数据，不删。工作室没建起来就把聊天室原样接回，讨论不丢。进入执行和界面建房同一条规则：合同先由人看过（`approval: 'human'`），交接简报里的分歧由人在结论卡上确认后再开工。

**数据与队列。**

- `room` 存房间；`work_round` 存一轮的目标、计划、阶段、门、决策、费用、预算和交付；`messages` 存时间线并带 `work_round_id`；`room_event` 存结构化事件；`assignment` 存交接事实；`work_item` 是唯一持久队列；`project` 只做轮次分组；`profile` 存当前用户；`frame_claim` 记“这一份已经落过”；`message_fts` 是本房间的历史索引。
- 房间级消息 `work_round_id=NULL`；工作室消息归当前轮，轮次结束后到达的归最后一轮；聊天室保持房间级连续。证据和结论都是消息。
- `work_item` 先落库再执行：定时、审批、重试、聊天轮次和启动回收都进它，带租约、退避、`dedupe_key` 和死信；每房单活，房间之间并发。`dedupeKey` 只在 pending / leased / done 时挡重复，failed 时清掉，让同一意图能重试。
- `transcript.jsonl` 先追加并 fsync，再写 SQLite；轮次级目标、结论和证据文件可重建。启动时只补“日志已写、库没写”的消息。
- 基座按 `(group, sendId)` 落 `send_receipts`；同一 `sendId` 在 running / completed 时重投返回原受理，不另起回合。

**恢复与排查。**

- 重建一间房：`npm run data:rebuild -- --room <id> [--round <id>]`。只读重放：`npm run replay:round -- --room <id>`、`npm run replay:chat -- --room <id>`；只报差异，不改状态、不补造内容。
- 回合和帧的采集有账本：`frame_claim(room_id, key)` 让基座重放、重连、重启后再送一次也只落一次；SSE 游标在 `.data/base-cursor`，只用于续接，不作业务真相。
- 重启路径要真的杀进程再拉起：attach 失败只在启动日志里出现一行，单测抓不到这类状态错层。


**工作区与身体。** 产品规则见 [Lodge.md 的「工作区与身体」](../Lodge.md#工作区与身体)；这里只写实现。git 仓库用独立 worktree，普通目录原地修改；原地目录没有独立复核副本，验收员在同一个目录只读，不写结果。依赖默认复制到每个成员；`.env` 只给执行官，规划师和验收员的只读副本会删掉它。并行执行官各在自己的 worktree 里做，结束后由系统集成，冲突停下交给人。验收员在自己的只读副本里跑检查；副本的探活、刷新、重建只有一个拥有者（`workspace/copies.js`）。电脑是一种工作区：选“在这台电脑上干活”就是同意，提供方是外部 MCP，必须配置本机回环的 `LODGE_DESKTOP_MCP_URL`（约定 `http://127.0.0.1:8897/mcp`），没配或不是回环就拒绝建房。聊天室没有工作区，永远不碰用户的电脑。

**已知迁移与缺口。**

- 外部动作的事实归基座仍在迁移：基座 `BOUNDARY_CROSSING` 决定是否越界，产品 `EXTERNAL_RULES` 只决定“要不要问人、卡上怎么写”；目标形态是基座把结构化 `boundary` 带回来，产品只消费。
- “跑一条命令”仍有两套实现：判定工具自己 `spawnSync`，平台的证明/反例走基座 `/api/sandbox/run`；目标形态是判定工具只提交结构化结果，命令统一由执行端口跑。
- 没做：引擎不持凭据（模型流量由基座代理注入 key）；所有离开盒子的效果走平台出口；claude 的原生审批卡；codex 的沙箱校验；探索型步骤的“可复核来源”形态。
- Windows 沙箱后端已写、尚未真机验收；Windows 桌面版默认 `LODGE_SANDBOX=off`（不要求管理员安装，开箱即用），显式设 `on` 且已用 `--sandbox-install` 装好时才启用标准档。Linux 没有后端，不假装有。

## 给后续 agent 功能的七条规则

1. 新能力先问：它约束的是副作用还是能力？能落在副作用上，就别砍能力。
2. 新状态必须有一处推导，不许每个模块各写一个“停没停”。
3. 新证据必须有运行事实（谁跑的命令、输出、退出码），不许只信自述。
4. 新交接的身份必须包含所有影响语义的输入；去重必须留痕。
5. 新拒绝必须可执行，并发生在动作前——隔一个回合才出现的拒绝是愿望。
6. 新预算或限制迟到点要停、交回人，并写明理由——限制是保险丝，不是判断。
7. 新控制先问：它在限制边界，还是在替 agent 踩节拍？后者放回运行面；房间不得拥有回合 API 或存活时钟。

## 游戏厅（狼人杀，2026-12-16）

独立于房间引擎的演示/评测模块，放在 `server/arena/`，复用基座引擎接入与沙箱，不新增房型。

- **规则内核**（`werewolf/rules.js`）：纯状态机，固定种子发牌；6 人局（2 狼人、预言家、女巫、2 村民），夜晚顺序为狼刀 → 查验 → 女巫用药，白天依次发言后投票，平票不出局。每个席位只能看到 `observationOf` 给出的视角，别的身份和夜间动作不出现在视角里。
- **裁判 MCP**（`werewolf/mcp-server.mjs`）：每席一份 `gated:false` 的基座 MCP 服务，只读本席位 `.werewolf/turn.json`，把合法动作追加到 `.werewolf/actions.jsonl`；工具为 `wolf_observe`、`wolf_speak`、`wolf_wolf_speak`、`wolf_night`、`wolf_vote`。工具名按当回合允许集合裁剪，非法动作当场拒绝并返回原因；宿主在真实状态上再校验一次。
- **引擎与隔离**（`werewolf/runner.js`）：每席一个独立基座 bot/群和工作目录，租约只挂本席位的游戏 MCP、不给原生工具、只走模型代理、不开放额外网站。每回合前宿主写 `turn.json`，回合结束后读 `actions.jsonl`；引擎返回空回合催一次（30 秒上限），超时或仍不提交按规则确定性兜底并留痕。整局日志和用量落在 `.data/arena/matches.json`，基座 bot/群/MCP 在对局结束后清理。
- **固定赛制与成绩**（`werewolf/league.js`）：固定牌局种子和配对轮换，按角色平衡累计胜率为主指标，附 Wilson 95% 区间、按身份胜率和兜底/违规计数；样本少于 3 场提示样本不足。局内隐藏引擎名，结束揭晓。
- **观战页**（`server/arena/server.js` + `public/index.html`）：单页直播/回放/历史与成绩单，默认隐藏身份和夜间动作，可切上帝视角；读同一份事件账。
- 运行：`npm run arena:wolf`（默认 `127.0.0.1:8789`；`ARENA_PORT`、`ARENA_DATA_DIR`、`WEREWOLF_TURN_TIMEOUT_MS` 可覆盖）。测试见 `server/arena/werewolf/rules.test.js`、`server/arena/werewolf/mcp-server.test.js`、`server/arena/werewolf/league.test.js`、`server/arena/werewolf/runner.test.js`。

## 文档地图

- `docs/bots.md`（本文）：agent 平台的目标、必须原则、设计思想、实现结构、运行、界面和验收，以及任务包和事实投影。
- `Lodge.md`：产品规则、房间细节、通用原则与判断内核。
- `CLAUDE.md`：协作契约。

计划文档完成即删：稳定下来的规则并进这两份，不再保留 `docs/plans/`。没有新判断不新增文档。

## 阅读顺序

`shared/role-definitions.js` → `server/crew/tool-scope.js` → `turn-lease.js` → `shared/turn-budget.js` → `rooms/studio/runtime/turn-capture.js` → `kernel/live/*` → `stop.js` → `shared/gate.js` → `gate/mcp-server.js` → `acceptance/*`。

G+ 当前：`supervisor.js` → 房间 reducer。出现第二个心跳读者时，再把 `run-facts.js` 抽成独立端口。

产品与角色细节在 `Lodge.md`；实现、运行、界面与验收都在这份里。

# 第二部分：手册（怎么实现、落在哪个文件）

## 任务包：房间交给引擎的结构化事实

（定于 2026-12-03）

**任务包是房间的一次投影，不是第二份任务。** Lodge 的一等本体是房间、阶段、契约和证据；任务包只是把一次交接需要的事实收拢成一个临时对象，让 prompt、门禁和投递看到同一份。它不落库、不能编辑，也不是新的任务定义。通用 agent 框架通常把 task 当顶层对象，框架负责队列、状态和重试；Lodge 的顶层对象始终是房间，任务包只服务一次交接。

一次任务包包含：

- `identity`：房间、轮次、阶段、成员、assignment 和 turn 的身份；
- `goal` 与当前 `stage`：这一步的交付物、`kind`、`behavior` 和 `clauseIds`；
- `workPackage`：这一拍产出哪些文件、负责哪些契约要求；
- `acceptance` / `contract`：从房间契约投影出的要求、边界、非目标和假设；
- `inputs`：只带 `inputId / name / mime / sha256` 的输入身份，不带本地路径；
- `environment`：工作副本身份和当前成员的工具面；
- `history`：这一回合拿到哪段会话、会话何时重置、完整 transcript 在哪里，以及房间事实的压缩简报；
- `evidence.proof`：证明的提交形状（`kind`、`entry`、`steps`）；它不是工作区文件。

最早想要的是 `goal + inputs + acceptance + evidence` 四件。四件是骨架，现在的包更丰富，但四件都在：

| 骨架 | 包里的位置 | 多出来的事实 | 为什么需要 |
| --- | --- | --- | --- |
| `goal` | `goal` + `stage` | 当前阶段的交付物、`kind`、`behavior`、`clauseIds` | 目标属于整间房；引擎还要知道这一拍具体交付什么 |
| `inputs` | `inputs` + `environment` | 输入身份、工作副本身份、当前成员工具面 | 只给输入，不知道在哪做、能做什么 |
| `acceptance` | `acceptance` + `contract` + `workPackage` | 契约要求、边界/非目标/假设、写范围和负责的要求 | 只给验收会丢掉边界和写范围 |
| `evidence` | `evidence.proof` | 证明的类型和提交形状 | 派发时还没有结果证据，这里只能给“怎么证明” |

`evidence` 在包里是**证明契约**，不是回合结束后的结果证据；结果证据由回合捕获写回房间。`identity` 和 `history` 也是包的一部分：前者供认领和回执对齐，后者定义会话范围、重置点和 transcript 引用，不是把整场对话复制一份。

所以现在的结构化任务包是：**四件骨架 + 阶段 + 工作包 + 契约 + 环境 + 历史**；多出来的每一块都有消费者，不是把字段堆大。

派发时生成一次：`studioWorkerPrompt` 渲染它，`writeGateContext` 从它取要求和 proof，`handoffTrigger` / `deliverToMember` / `deliverToBase` 用同一份 `inputs / environment` 投递；start 和 review 的交接也各自生成一次并贯穿。`assignmentId` 在交接账本落定后回填，投递和回执看到同一个身份。输入路径由 surface 解析：base 用只读根，图片只在驱动声明了 `imageFlag` 时走原生参数。

四条约束：

1. **房间是真相，任务包是投影。** 参数、契约、历史都从房间读；包不存档、不改写房间。
2. **一份包贯穿三份提示词、门禁和投递。** 规划师、执行官、验收员都只从 `taskPackageOf` 渲染：规划师的 goal / handoffBrief / engines / checks / history，执行官的 stage / workPackage / acceptance，验收员的 goal / stage / stages / acceptance / contract / done / constraints / decision，全部来自同一份包；视图不各自再读 room。工作室每个成员都有工作文件夹；没选文件夹时用 plain 空目录开工，缺路径时派发失败。执行官 prompt 只放当前动作和读取指针，验收例子、边界和 proof 形状留在 gate-context；gate 也从包的 `requirements` 取要求，不另读房间拼一份。proof 不是工作区文件，执行官在 `submit_work` 里提交。
3. **输入是身份，不是路径。** `inputs` 只带身份；路径由 surface 解析，换 surface 不改任务语义。
4. **约束落在结构上。** 工作包是写边界，契约是验收判据，proof 是随交回提交的结构化证据，沙箱和门禁负责执行；不靠提示词自觉。

结构化任务信封本身不新。Lodge 独有的不是“给 agent 一个信封”，而是这层倒置：**房间先于任务，任务包只做一次投影，同一份包贯穿提示词、门禁和投递。** 不新增编排层，不保存第二份任务，也不把“任务只是一段 prompt”。

任务包比“目标 / 边界 / 验收”三样多：阶段、工作包、输入、环境和历史都在里面。多出来的是“这次交接是谁、在哪、凭什么算做到”的事实，不是思考路径；平台仍不规定先调哪个工具、按什么顺序想。

### 从投影到合同

（定于 2026-12-06）

目标不是再加一层任务系统，而是把现有投影做实：**同一份包 → 可复现的任务内容快照 → 带运行环境的检查收据 → 看得见的合同。** 任务包仍不落库；在现有 `room_event` 里记录一条不可变的 `task.package` 事实，assignment / evidence / verdict 只引用它。不新增 task 表、队列或第二套状态。

**第一层：同一份包（已落地）**

- `taskPackageOf` 是唯一装配器；`alignmentPrompt(pkg)`、`studioWorkerPrompt(pkg)`、`verifierPromptOf(pkg)` 都只读包，不再从 `room` 重算 goal / stage / stages / acceptance / contract / done / constraints / decision。
- 规划师需要的 handoffBrief、engines、已验证检查、历史放进入包的 `planning` / `history`；验收员需要的完成条件、约束、阶段位置也从包取。
- `gate-context` 从包的 `requirements` 取要求；派发、复核、返工、续接都渲染同一份包。
- 验收员提示词把契约里所有带例子的要求都带上；平台检查跑绿只说明绑定，不能因此省略例子。
- 门禁：`a provided task package is rendered instead of re-projecting the room`；验收员提示词只认传入的包，不再在内部回读房间。
- 三份提示词同源，但不是同一个角色投影：`taskContent`（目标、阶段内容、契约、验收要求、输入、基线、环境里的共享能力 workspace / render）跨角色一致；成员级能力（vision / role）和时效只进这一回合的能力信封，不进 hash。`planning`、`workPackage`、`evidence` 是角色视图。hash 和比较都只落在 `taskContent` 上。
- 这一层解决“包说一套、房间说一套”，也是后三层的底座；包不唯一，快照和收据都没有意义。

**第二层：可复现的任务内容快照（已落地）**

参考 GitHub 的 commit / tree 与 CI build artifact，而不是只借一个 hash：

- 定义 `taskContent`、`packageSchemaVersion` 和 canonical JSON：hash 只覆盖声明的字段，序列化顺序固定，展示字段不参与。
- `taskContentHash = sha256(canonical(taskContent))`，只含角色无关的稳定事实：目标、阶段内容（index / title / deliverable / kind / behavior / clauseIds / dependsOn）、契约 revision + hash、验收要求、输入 hash、baseline head、环境里的共享能力（workspace / render）hash。
- **不参与内容 hash**：成员、assignment、turn、阶段运行状态、`lastChecks`、展示用 heading、规划师的 engines/checks、assignment 的 `workPackage`。`workPackage` 和交付身份另记 `assignmentHash` / `deliveryId`，避免执行官、验收员、返工重试各自算出一个不同的“包”。
- **第一小步已落地（2026-12-06）**：`taskPackageOf` 生成 `packageSchemaVersion`、`taskContent` 和 `taskContentHash`；测试覆盖跨角色、跨重试、跨阶段状态稳定，以及合同变化时 hash 变化。
- **第二小步已落地（2026-12-06）**：规划师首次开口、执行官派发和验收员复核前，按 `taskContentHash` 幂等写一条 `task.package` 事实；payload 是 `packageSchemaVersion`、`taskContentHash`、完整 `taskContent` 快照和 `createdAt`。契约 revision/hash、阶段、验收要求、baseline、输入和共享环境能力都在快照里；成员级能力在 gate-context 的信封里，不改变任务身份。
- 同一 `taskContentHash` 只写一次；`assignment.created` 和 assignment context 只带 `taskContentHash`，不复制内容。同一 `taskContentHash` 必须能从 manifest 重建，不依赖当前房间；hash 只是指针，manifest 才是快照。
- **第三小步已落地（2026-12-06）**：`assignmentHash = sha256(canonical(taskContentHash, memberId, reason, workPackage))`，写进 assignment context / `assignment.created` 和结果证据；`deliveryId` 就是证据 id，检查收据用它。合同不变、只换人或换工作包时，`taskContentHash` 不变，`assignmentHash` 变。
- 不做完整包归档。等出现跨机器成员、离线复现或审计要求“交付时的包原样”，才把 manifest 升级成不可变 artifact；那时再承担第二套生命周期和失效规则。

**第三层：检查收据（已落地）**

参考 GitHub Checks、Buildkite / CircleCI 的 job receipt：

- **第一小步已落地（2026-12-06）**：契约检查跑完后按条写 `check.receipt`，带 `taskContentHash`、`deliveryId`（证据 id）、`deliveryRef`、`clauseIds`、`command`、`cwd`、`status`、`exit`、`durationMs`、`stdoutHash`、`output`、`baselineStatus`、`mutationStatus`、沙箱运行环境（backend / osBuild / sandbox / policyHash / 能力报告）和 `at`。`review.acceptance`、verdict 的 `acceptanceChecks` 和交付卡带 `receiptId`；原有的状态/命令摘要保留给界面，输出和运行环境只存在收据里。
- **第二小步已落地（2026-12-06）**：交付自检和复核时的证明重跑，入口和每个 step 各写一张收据；验收员反例命令和它的基线执行也各写一张。`falsifyRuns` 的 run/base 带 `receiptId`，verdict 消息和 `verdict.recorded` 带 `proofReceiptIds`。
- **第三小步已落地（2026-12-06）**：交付投影带收据摘要；交付卡的检查行优先用 `check.receipt` 生成，复现包的重跑命令也以 `contract` / `delivered` 收据为准。旧 `evidence.proof` 只在没有收据的老交付上回退。
- **第四小步已落地（2026-12-06）**：验收员提示词优先读交付自检的 `self-check` 收据，按入口 / step / 状态 / 改动前 / 输出渲染；`unsupported` 类型和没有收据的老房间仍从旧 proof 补一句。
- **第五小步已落地（2026-12-06）**：自检失败、还没有证据 id 时也写收据，`deliveryId` 为空、`deliveryRef` 指向交付的候选/HEAD；失败的那次平台执行不再是无主事实。
- **第六小步已落地（2026-12-06）**：每张收据带 `artifactSetHash` 和 `artifactCount`，对交付文件清单做稳定指纹；文件本身仍在证据的 `outputs` 里，收据只留引用，不复制清单。
- **第七小步已落地（2026-12-06）**：新交付的 `evidence.proof` 只留判定摘要（status / kind / 入口命令 / failedOutput / weak）；完整输出、step 和运行事实只在 `check.receipt`。老房间的全量 proof 仍可回退。
- 遗留：旧 `evidence.proof` 只作老房间和 unsupported 的回退；老数据清掉后可以删。
- 验收检查和反例通过 `receiptId` 引用；交付卡、复现包和验收员提示读收据，完整输出在 `check.receipt`。
- 验收员、返工包和交付卡读同一张收据；“重跑”复用同一 command、`taskContentHash` 和运行环境，输出可回看。
- 收据只证明“这份任务内容上、在这个环境里跑了什么”，不替代验收判断；artifact 和完整输出要留引用，不能只留 stdout hash。

**第四层：看得见的合同（进行中）**

参考 Linear 的验收标准、GitHub PR 的 checks 列表：

- **第一小步已落地（2026-12-06）**：工作室顶栏多了「这一步」，打开只读的「这一步要交什么」：目标、这一步要交什么、每条要求的说明 / 例子 / 最新检查收据、边界 / 不做 / 假设、`taskContentHash` 短号和格式版本。完成后同一页显示这一步通过或退回。
- **第二小步已落地（2026-12-06）**：历史轮次顶部也开同一个只读合同页，内容来自这一轮自己的 `task.package` / `check.receipt`，不读当前房间；有多步时可以在合同页切换这一步。
- 工作包（改哪些文件）是执行官自己的执行细节，不进内容 hash，也不进合同页；合同页只显示要交的交付物和验收要求。
- 只读，不能编辑；不新增决定，不重复岛和交付卡已有的状态。没有 `task.package` 的老房间不显示入口，也不假装有合同。
- 工作前就能看到“要交什么、怎么算做到”；完成后同一张表显示通过 / 退回。这是人和验收员看的合同，不是新的任务系统。
- 这一屏从 `task.package` 和 `check.receipt` 渲染，不从当前 room 重新拼一份；否则历史包会随着房间状态变化。历史轮次用这一轮自己的 manifest，有多步时在合同页里切换。

**不做什么**

- 不新增 task 表、队列、状态机或通用 task 对象；房间仍是唯一真相。
- 不把完整包做成可编辑对象；只在 `room_event` 里留一份不可变 manifest，哈希和收据都是证据，不是第二份任务。
- 不在 assignment / evidence / verdict 各存一份 `packageHash`；一个事实只有一位主人，其余只引用。
- 不让例子替代 statement：statement 是规则，example 是证据。
- 不让模型自己写检查收据；平台跑、平台记，验收员只判断。

**验收门**

- 内容 hash：同一阶段交给执行官、验收员、返工重试，`taskContentHash` 相同；合同、输入或 baseline 改变时不同；阶段状态、显示 heading、`lastChecks`、`workPackage` 改变时不能变。`workPackage` 的变化由 `assignmentHash` 记。
- manifest：从 `task.package` 能重建当时内容；`taskContentHash` 只有一个 owner；assignment / evidence / verdict 只带引用。规划师、执行官、验收员三条派发路径都已写 manifest，assignment.created 和 context 已带 `taskContentHash` / `assignmentHash`。
- 收据：同一份内容、同一条命令、同一运行环境可重跑；收据带 `deliveryId`、运行环境、输出和 artifact 集合指纹；不替代判定。契约检查、证明重跑、反例和失败自检收据已覆盖；交付卡、复现包和验收员提示已读收据。
- 可见合同：一屏从 manifest 和 receipts 渲染；没有新增决定，也不随着当前 room 改写历史。工作室顶栏和历史轮次都有入口；历史轮次打开这一轮自己的合同，并可切换步骤。

### 提示词分层

提示词按四层装配，同一件事只留一份：

- **角色 soul**（`shared/role-definitions.js`）：身份、立场、说话习惯；不写工具协议、交接和输出格式。
- **模式契约**（`server/crew/prompt-modes.js`、各房型 `memberSoul`）：交接、工具动作、房型纪律；一个房型注入一次。
- **回合 prompt**（`alignmentPrompt`、`studioWorkerPrompt`、`verifierPromptOf`、`speakerPrompt`、`hostIntentPrompt`）：只放这一拍的事实和读取指针；schema 形状交给工具参数和 gate-context。
- **格式与 schema**：`CHAT_FORMAT` / `SUMMARY_FORMAT` / `STUDIO_FORMAT` / `VERDICT_FORMAT` 和 gate 工具描述；别处只引用，不抄第二份。

门禁：`prompt-layering.test.js` 锁住角色不拿工具协议、回合不抄角色/格式、隐藏主持的路由只放 soul；`prompt-golden` 固定模型实际看到的样本。

### 任务链完整性

**产品负责把链装齐，agent 负责把这一棒做完。** 缺事实是产品缺陷，不用提示词补；agent 没做完是 agent 的能力问题，不靠加提示词掩盖。每一棒都必须带够下一棒能独立判断和动手的事实：

| 一棒 | 必须带的事实 | 装配 / 测试 |
| --- | --- | --- |
| 用户 → 规划师 | 目标原文、交接简报/历史、可用引擎、项目已验证的检查、人的决定 | `alignmentPrompt`；`handoff-matrix.test.js` |
| 规划师 → 执行官 | 完整目标原话、合同版本、整轮阶段/依赖/剩余交付步骤、交付物、工作包与 clauseIds、起点基线、gate-context（验收例子/边界/proof 形状/claim）、返工 NCR 或上一拍补充 | `studioWorkerPrompt` + `writeGateContext`；`handoff-matrix.test.js` |
| 执行官 → 验收员 | 完整目标原话、当前合同版本、步骤位置/剩余交付步骤、结果证据（diff/文件/结果说明）、平台 proof 与检查、交付起点、之前的退回（不含执行对话）、只能人判的要求及例子、判定格式 | `verifierPromptOf`；`handoff-matrix.test.js` |
| 验收员 → 执行官（返工） | 完整执行官视图 + NCR | `studioWorkerPrompt({rework})`；`handoff-matrix.test.js` |
| 验收员 → 规划师（覆盖缺口 / 契约矛盾） | 合同全文、当前计划、交付 diff、测试 diff、缺口或矛盾的两条要求 | `amendAcceptancePrompt` |
| 改动既有测试 → 规划师 | 交付 diff、改过的测试文件与测试 diff、测试改动指纹、当前契约 | `gradingStandardPrompt`；`settle.test.js` |
| 验收通过 → 交付 | 合同版本、每条要求的证据/判定、交付清单（candidate、收据、判定、产物哈希、技能/MCP、输入、commit） | `traceOfDelivery`；`server/crew/rooms/studio/delivery/delivery.test.js` |
| 重启/续接 | 原任务包完整重发，不是只有一句“继续” | `resumeBodyOf`；`resume.test.js` |

**交付清单。** 验收通过后的 `delivery.snapshot` 就是本次交付的清单（`manifestVersion: 1`）：房间/轮次/目标、契约版本和 hash、每条要求、每个阶段的 candidate 与证据/判定、收据引用、产物 sha256、技能/MCP 指纹、运行 grant、输入身份、completedAt/commit。`traceOfDelivery` 生成，完成事务里和快照一起写；之后只读。

重试、退回、并行都走同一个任务包构建器，不另拼一份。验收员的 5 分钟/40 次工具预算是产品给的上限，不是缺失链：到点没判完，平台把“复核没拿到结论”的卡交给的人，而不是让房间静默停住。换身体不是换任务链：在同一成员线程上换引擎和设定，历史与任务包留在原线程，不需要重发；成员身份、证据和交接都不变。

**派发的等待只算真正送到的交接。** 没送达（`deliveryFailedAt` 且没有 `sentAt`）算失败，不算“还在等”：并行派发里一个成员送不到，其余人的合并不会被一个不会来的结果卡住；同一条交接之后重发成功，才重新算等待。基座群聊正忙时，规划和验收的重做进持久队列等它空出来，不记成“重做失败”。义务按语义键配，包的稳定身份是它在阶段里的位置，不是这一次派发的数组下标——只看“谁、哪一步、开着”会把上一包的义务配给这一包。

**续接、迟到和写边界读同一份交接。** 服务重启后补 `mark-result`，要带上原回合的成员、交接、repairScope 和证明，不能把结果记到房间集成目录上；已经交回过的旧回合不再写第二份结果。回合中的写边界读当前交接下发的 `repairScope`，冲突修复回合不会因为恰好在改别人的包文件被自己人拦停。证明命令里读写 VCS 状态的门禁也认 shell 引号和 `git -c` / `--git-dir` 这类前置参数。

### 事实契约：每一拍必须带着什么（2026-12-10）

任务包是房间的唯一投影；这一节把它变成**可检查的契约**：每种回合列出必需事实，发送前核对，缺一项就不发，不让引擎从提示词里猜。

| 回合 | 必需事实 | 缺了会怎样 |
| --- | --- | --- |
| 规划师 · 方案 | 目标原文、约束/非目标/假设、已有证据与检查、可用引擎及已查过的看图能力（有则带）、项目记忆、输出 schema | 方案空泛、反复问人、拆错、选了看不见输入的引擎 |
| 规划师 · 决定（`decision` / `grading`） | 触发事实（判定/契约矛盾/测试改动）、当前契约版本+条款+例子、交付 diff；改判测试时还要测试改动和测试 diff，以及两个出口（`amend_acceptance` / `submit_decision`）及后果 | 说“没有交付”、按旧契约判、空转 |
| 执行官 · 派发/返工 | **完整目标原话** + 这条要求的 `covers`、当前契约版本+条款+例子、工作包文件/边界/非目标、起点基线（有则带）、上一次退回的 NCR/findings（有则带）、要跑的检查与 proof 形状、输出 schema | 按错例子实现、扩大范围、交回形状不对 |
| 验收员 · 复核 | 完整目标原话、**当前契约版本+条款+例子**、这一步交付物/完成条件、实际交付 diff/文件/结果、平台检查与 proof 结果、之前退回、盲评规则、判定 schema、**它判的是哪一版契约** | 旧结论锚定、假通过、重复报同一个矛盾 |
| 执行官 · 补交 | 完整目标原话、当前契约版本、这一步验收要求、实际交付 | 认领错条款、补交形状不对 |
| 规划师 · 收尾 | 完整目标原话、当前契约版本、这一步交付 | 总结按旧版本或凭空写 |

四条保证：

1. **单一来源。** `taskPackageOf` 是唯一的装配器；回合 prompt、gate-context、投递和完整性检查读同一份包。决定/复核回合的核对在同一份任务包旁读 `delivery`（diff/文件/结果）和 `testChanges`（改动文件/指纹），不另造一份事实表；续接读的也是这一份。
2. **发送前核对。** `missingTurnFactsOf(kind, pkg)` 按表检查；派发、返工、复核、补交、收尾、规划师决定和重启续接都走它。
   - **核对**：缺就先去补（读证据、算 diff、取契约版本）；补不到就停下，不发这一拍。
   - **记账**：记一条 `turn.facts_missing`，形状只有一份：`kind/stage/missing/owner`（外加这一拍的 `evidenceId/memberId` 等）；连续重试的同一缺口只留第一条。
   - **归属**：通知里说清谁补——目标归用户，契约/验收归规划师，其余归平台。
   - **指标**：房间视图汇总成 `factGaps`（当前轮次数、按回合、按事实、按谁来补、最后一次，另带全房间总数），复盘和评测读这一份。
   - **停住**：复核已经收口却发不出决定/收尾时，落一张可见的停因卡，不留在“进行中”。
3. **过期即缺。** 契约版本、证据 id、阶段状态和当前房间对不上，按“缺”处理；旧票、旧例子不进包。
4. **引擎不猜。** 引擎自己缺事实时走 `ask_question` / `ask_decision`，平台记录这次询问；平台在发送前发现缺事实时按第 2 条停住，不把猜测当成结果。

边界：完整目标是所有角色的原话输入，范围由工作包/边界/非目标约束，不靠隐藏目标；验收员仍盲评（有目标/契约/交付/检查，没有执行对话）；输出引用 gate schema，完成由闭环监督检查；契约改版时 `contract.amended` 递增 `sessionEpoch`，下一拍换会话边界，并在提示最前面写清“这是第 N 版，旧结论作废”。规划师做测试改动决定时，提示里带测试 diff（只截改动段并限长），不只给文件名。续接时把交接 context 里记的 `contractRevision` 和当前版本比；版本变了，按核对过的任务包（含原工作包和退回原因）重新渲染提示词，不把旧版说明当成新任务发回去。验收员每一回合开始前，复核副本重置到这一拍的候选提交；它上一回合自己跑反例改过的文件，不带进下一回合。

落地状态：1）事实契约 + 完整性门 + 测试（所有交给引擎的发送路径）已落地；2）输出与闭环部分落地（闭环监督已接）；3）基座能力事实未开始——只在需要按能力路由时再做。

## 事实日志与投影

（定于 2026-12-04）

房间仍是唯一真相，但真相的落法变了：轮次的业务事实只追加到 `room_event`，`room`、`work_round`、`assignment`、`contract_revision`、`work_obligation`、`ncr` 都是投影。

- **是事实**：合同提出/批准/改版、计划提出、义务创建/关闭/返工、交接创建/送出/交回/关闭、证据、判定、NCR、起点基线、交付快照、人的决定。
- **不是事实**：流式 token、busy、光标、滚动位置、临时 UI 状态。它们只活在运行时，不写日志。
- **大对象不塞进事件**：diff、输出、截屏留在已有的证据/复现包里，事件只带内容哈希。
- **事实带类型和载荷版本**（`server/crew/rounds/facts-schema.js`）：加字段先升版本，不改写旧事实；未登记的旧类型在重建时忽略，前向兼容。
- **投影可以从日志重建**：`npm run data:rebuild -- --room <id> [--round <id>]`。测试会删掉投影再重建，必须与原来一致。
- **不做大爆炸**：旧数据在上线 schema v10 时一次清掉，没有旧房间迁移；消息和聊天室暂走原表，下一片再迁。流式状态永远不事件化。

这条边界是十年布局的地基：换引擎、换房型、加审计、做多机同步，都只改投影和适配器，事实不动。

## 工作室展示层：事件语言、交接卡与一条链（2026-12-05）

工作室主界面只有一条连续的链：规划师排期 → 交接 → 执行 → 复核 → 结果。数据层换成 `items` 后，链的形状、交接卡和 `@` 药丸不变；换的是适配器、分页和长任务的分组。

### 不可动的视觉契约

- **交接是一张卡，不是一条系统小字**：说话人（from）+ `@成员` 药丸（to）+ 步骤标题（`第 N 步「…」`）+ 一句人话。
- **步骤号只给可交付步骤**：`目标对齐` 和 `验收与结论` 是阶段，不占步骤号；规划师标题里的 `第 N 步：` 不再显示，标题只留交付物名，系统统一补一次编号。编号和标题清洗只读 `shared/step-label.js`。
- 基准形态（验收时按这张卡看）：`执行官 → @验收员 第 2 步「造 hello.txt 与检查器」结果好了，请复核。`
- `@` 只给房间里的真实成员做药丸，用 `ui/src/room/message-view.js` 的 `MentionText`，样式在 `ui/src/crew.css` 的 `.crew-mention`；不认识的名字保持普通文字。
- 交接卡进主链，不进后台账本。后台账本只留阶段回执、自动重试、没有动作的运行提示。
- 交付后首屏只给结果：结果名、内容、验收通过/退回和一个打开动作；目标、检查、边界、出口主机、验收理由都在「详情」里。上方的过程就是证据，不再汇总到结果卡，卡片正面保持干净。边界卡折成一行（这一轮的边界 · 本机保护齐全）；执行官的结果气泡只留结果句，后续解释折进「详细说明」。
- 目标是用户说的话：作为右侧用户气泡放在这一轮最前面，不画成系统目标栏。房间由 API、定时任务或评测创建、本身没有这条用户消息时，界面补这一条；用户自己已经说过同一句就不重复。
- 正文排版按 Claude：16px / 24px，段间 16px，列表项间 4px；正文 400，名字和真正强调处 600，不用 700。行内代码和代码块 13px / 20px，文件路径显示成行内代码。正文不自动加粗，粗体只来自成员自己写的 `**`。
- 行内代码里的文件路径可点；判定结论、交接句和系统提示这类纯文本里的路径也按同一份解析识别。点开交给系统默认程序，相对路径以房间工作文件夹为根，`~/` 在打开前还原。命令、URL、包名和 `owner/repo` 这类标识符保持文字。解析在 `shared/file-path.js`，打开入口仍是 `ui/src/system.js` 的 `openPath`。
- 所有代码块共用一条头：Markdown 围栏显示语言，命令、证据、合并冲突、交付说明和产物内容显示用途；右边是复制，复制的是块里的原文，成功后按钮短暂显示「已复制」并播报状态。实现只有 `ui/src/primitives.js` 的 `CodePanel` 一份，样式在 `ui/src/crew.css` 的 `.code-panel-*`。
- `Cmd+K`（Windows/Linux 是 `Ctrl+K`）打开一个动作面板：一个输入框搜「接着做这件事」「历史」「复制结果」「退回重做」「重试这一步」和房间里的文件路径；上下选、回车执行、ESC 关闭。工作室顶栏也有一个「动作」入口，带当前平台快捷键，触屏也能打开同一个面板。输入框按标准 combobox 暴露（`aria-expanded` / `aria-controls` / `aria-activedescendant`），上下键时读屏跟着当前项。文件项按来源带根（消息用房间工作文件夹，交付物和改动用交付工作文件夹），最多 60 条。「复制结果」只复制第一句结果，后面的过程解释留在消息和证据里；判定规则在 `shared/result-text.js`。已交付房间没有单独的「重试」，搜「重试」会落到「退回重做」，避免把已完成的一步说成能原地重跑。动作投影在 `ui/src/room/studio/command-palette.js` 的 `commandItemsOf`，只对工作室开放。
- 窄屏（≤760px）不弹预览/边界模态：两者收进输入条上方的 `.studio-context-dock`，各自展开；时间线里的同一份预览和边界在窄屏隐藏，宽屏保持原位置。预览与结果卡读同一份产物和读取缓存（`ui/src/room/studio/preview-data.js`）。
- 同一个成员的连续消息只画一次说话人；中间夹过程组、换人，或隔了五分钟，就重新起一块。
- 结果卡状态只有四种：有验收且全过写「验收员判通过」，有验收没过写「验收员判退回」（都标明是验收员的判断，不是平台结论），没有验收写「已交付 · 未验收」，人放行过写「你放行了这一步」；只有通过和放行带绿色勾。「接着做」「退回重做」和「以后每周也这样」常显，下载/聊天等图标动作悬停出现。
- 结果卡详情带上一轮的四组事实（文件、重做、用时、费用），同一目标再来时一眼看出差在哪；只给摘要，不把上一轮完整轮次塞进房间视图。
- 慢不是错误，但慢要收口：一步超过 8 分钟，平台在时间线说一次「比预期慢」。执行官最近 3 分钟还有工具/证据活动时算仍在推进，只提示、不打断；确实停住没有进展的执行官收成「没交回」（基座按 `incomplete` 落终态，不是失败），再补一条「先把现在的产物交回，不要再精修」，交回后照常验收。没有人在跑时只提示，给出继续等 / 说一句换个做法 / 点停止的入口；过程组一直显示这一步已经用了多少分钟。只报一次，不自动停人，也不改判。
- 主链每条内容都有归属：成员或平台。没有归属的聊天不进主链；运行限制归到触发它的成员 / 回合，进交付卡，不生成匿名气泡或“—”。例：`file-write-create ...` 是某个执行官回合的运行限制，应该归到该成员 / 回合并进交付卡；不能变成中间一枚无主气泡，也不能显示“—”。这由 items 适配器一次解决，不单独打补丁；重构完成后这类气泡不会进入主链。
- 一条链不按轮次切章节；长任务用目标、步骤、尝试分组，仍在同一条链上。

### 交接卡链路与责任

事件语言和归属只负责事实；交接卡是它们的一个视图，视图不许再从文本猜结构。

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| 房间事件 / assignment | `from`、`to`、`stage`、`reason`；谁被叫醒、哪一拍 | 不拼 UI、不解析 `@` |
| items 适配器 | 把事件投影成 handoff item：`actor=from`、`to` 成员 id、`stepId`、`stepTitle`、`summary` | 不生成文案、不决定样式 |
| transcript | handoff item 直接交给 `HandoffCard`；普通聊天不再合成 handoff | 不解析名字、不再伪造 system message |
| `HandoffCard` | 说话人用 `from`；`@` 药丸用 `to` 的成员 id + 当前名字；步骤用 `stepId` / `stepTitle`；正文只留人话 | 不从 summary 找 `@`，不猜步骤 |
| `handoffText` / `handoffSentenceOf` | 完整文本供消息、导出、回放；卡片只取人话 | 不决定卡片结构 |
| 聊天渲染 | 普通成员消息里的 `@` 保持普通文字；蓝色药丸只表示系统交接 | 不把 `@` 当路由 |

当前：handoff 只写 `handoff.recorded` 事件，不写 system message；时间线、导出、回放都读同一事件。`passedNext`、`missingCheck`、`allPassed` 这类系统转场走同一形状。责任：projection / assignment 写事件，items 投影 view model，transcript 把 item 交给 `HandoffCard`，`handoffText` 只生成人话；旧消息不留兼容 shim。

**换人先落卡。** 交接事件在平台决定换人时写，不等投递回执：投递失败也要留下“这一棒交给了谁”，再由系统提示投递失败。items 适配器再兜一层：主链上连续两条不同成员的 item 之间没有 handoff 事件时（规划师被义务叫醒、成员在群里直接回话），补一张 `from → to` 的接手卡；已有 handoff 覆盖的下一棒不重复补。因此界面不会出现“突然多一个人”。

### 事件语言

房间层 8 种，详情层 4 种。事件是适配器的输入，不是 UI 的第二种真相；item 的生命周期见下一节，不另算房间事件类型。

| 层 | 类型 | 含义 | 谁产生 | 主链 |
|---|---|---|---|---|
| 房间 | `plan` | 规划师排期；改版带 `revision` | 规划师 | 开头一条，旧版折叠 |
| 房间 | `handoff` | 系统投递的交接 `from → to` | 系统 | 交接卡 |
| 房间 | `work` | 执行官做了什么、交回了什么证明 | 执行官 | 工作条目，细节折叠 |
| 房间 | `review` | 验收员的判定和理由 | 验收员 | 验收卡 |
| 房间 | `block` | 不是人决定的挡住 | 平台 | 可见的挡住条目 |
| 房间 | `decision` | 要人做的决定：问题、审批、合并、复核超时 | 平台 / 规划师 | 决定卡，永远在窗口内 |
| 房间 | `result` | 阶段或目标的最终结果 | 平台 | 链尾结果卡 |
| 房间 | `talk` | 讨论 | 成员 | 折叠；没有结构化事实时不吞 |
| 详情 | `command` / `change` / `approval` / `reasoning` | 事件下可展开的细节 | 对应成员或平台 | 不单独占链 |

- `decision` 与 `block` 分开：`decision` 一定等人；`block` 一定不等人，能自动恢复的写恢复动作，不能恢复的升级成 `decision`。
- `plan` 是房间事件，不是开场白；同一目标跨轮沿用 `goalId`，改版只换 `revision`，旧版折叠。
- `talk` 只有在没有结构化事实时才留在主链；关键阻塞必须先落成 `block / review / decision`。只有 `talk` 时，主链明确显示“有过程话，但没有可判定事实”，不静默吞掉。

### 归属与归一化

**目标**：主链像一个人交接工作：每一条先看得到“谁”，再看得到“做了什么”，最后看得到“交给谁 / 下一步”。没有归属的内容不进主链。

读起来应该像同事交接：“执行官交回 `hello.txt` 和检查器，交给验收员复核”，不是一串没有主语的日志。

**一条归一化路径**：基座事件 → `normalizeMessage` → projector → item。UI 不猜作者、不按文本猜类型、不补名字；归一化只在一处。

| 基座事件 | 归一化后 | 主链 | 归属 |
|---|---|---|---|
| 人的消息 | `chat` | 气泡 | `you` |
| 成员的文本 | `chat` | 气泡 | `authorRef → 成员` |
| 工具活动 | `work` 详情 | 过程折叠 | `authorRef → 成员` |
| 运行提示 / 越界拒绝 | `notice / denial` | 交付卡或平台事实 | `authorRef → 成员`；解析不到则 `platform` |
| 系统交接 | `handoff` | 交接卡 | `from / to` 都是真实成员 |
| 证据 / 判定 | `work / review` | 工作卡 / 验收卡 | 提交成员 |
| digest / 内部提示 | 不进主链 | 账本 | 平台 |
| 解析不到作者 | 不进主链 | 账本 | 保留 `source / turnId`，不伪造 |

- **没有 `executor` 兜底**：解析不到 `authorRef` 就不编一个成员 id，也不显示“—”；进账本或平台事实。
- **交接卡必须有 `from / to / step / summary`**：系统投递；`@` 药丸只给真实成员；目标无效时不生成交接，留一条可见事实。
- 成员不写交接句、不写名字或 `@`；交接卡的文字只由系统生成（`handoff-text.js`），模型只汇报结果和卡点。
- **运行限制不是聊天**：`file-write-create ...` 这类原文先归一成 `denial`（`operation / target / turnId / actor`），措辞由 `denialTextOf` 生成；主链不显示原文，交付卡说“谁 · 被运行限制挡住：试过写 …”。
- **去重不丢归属**：同一条 `chat / evidence` 合并时保留 `actor / turnId / source`；合并后的 item 仍有唯一 actor。
- **每条主链 item 必须有 `actor`**（成员 id、`you` 或 `platform`），可选 `actorName`；没有 actor 的 item 只能进账本 / 交付卡。

**验收**：

- 归一化表逐类用例；未知 `authorRef` 不落到 `executor`，主链不出现“—”。
- `file-write-create` 用例：归一化成 `denial`，归属到触发回合的成员，交付卡可见，主链无原文气泡。
- 交接用例：`from / to` 都是真实成员，卡片有 `@` 药丸和步骤；目标无效不生成交接。
- 换人用例：只有成员消息、没有 handoff 事件时，主链仍出现 `from → to` 接手卡；已有 handoff 覆盖的下一棒不重复补；投递失败时交接卡仍在。
- 去重用例：`chat / evidence` 合并后 `actor / turn` 不变。

### item 生命周期

- 8 种房间事件和 4 种详情是语义；item 的 `started / updated / completed` 是适配器层的更新协议，不是新的房间事件类型。
- 每条 item 带 `status`（`running / done / failed / blocked / cancelled`）和 `startedAt / updatedAt / completedAt`；`id` 稳定，后续更新按 id 替换，不新增一条。
- 离散事件（`plan / handoff / review / decision / result`）创建即 `done`；`work` 和详情 `command / change` 可以先 `running`，输出到达时更新同一条，完成时置 `done`。
- 迟到更新只能补同一条 id 的细节，不能重排当前链，也不能把已完成的条目改回 `running`。
- UI 不根据 `messages` 自己拼生命周期；`items` 的 `status` 就是唯一状态。

### 适配器与身份

- `presentRoom` 产出 `items`。主链、岛、决定卡只读 `items`；适配器读 `room_event` 和投影，`messages` 只留给聊天室、旧记录和账本，UI 不再自己解析消息。
- 结构化 item 读事实：`handoff.recorded` / `evidence.recorded` / `verdict.recorded`；`talk` 读聊天消息；plan / decision / result 读轮次投影。
- `items` 是 step 账本 + 事件的展示投影；它不新增写状态，也不和 step 账本各存一份事实。
- 适配器先解析归属再产出 item：base `authorRef` / `turnId` → 成员；解析不到成员的运行事实（如 `file-write-create ...`）不进主链，归到交付卡的“运行限制”或账本，不能变成 `—` 聊天气泡。
- item 字段：`id / kind / status / startedAt / updatedAt / completedAt / at / actor / from / to / stepId / stepTitle / goalId / attemptId / contractRevision / summary / detailRef / action / links / source / revision / seq`。大对象放 `detailRef`，不复制进 item。
- 适配器把 `workState / needsYou` 合进 item 的 `status / action`；UI 不直接读房间状态。需要等人的事实必须落成 `decision` item，不能只留在 `needsYou`。
- `goalId` 落 `work_round.goal_id`，goal 是独立投影，同一目标跨轮继承；`stepId` 随阶段持久化；`attemptId` 用 dispatch assignment id。一个 step 的多次尝试共享 `stepId`，按 attempt 折叠。
- 稳定顺序：`revision → seq → at`；迟到事件只能补历史，不能把当前链重新排序；`id` 是身份，后续同 id 更新替换原 item，`id + kind + source` 只用来去重首次创建。
- 多验收员：每个验收员一条 `review`，同一步下分组；全部结算后才出 `result`；单条 `review` 通过不出结果。
- 服务端分页 / 窗口化；游标是 `goalId + seq`；默认窗口是“当前 goal + 当前 step 附近 + 所有未处理的 `decision` / `block`（包括旧 goal）”。完整记录走分页，窗口不能漏掉未处理的卡。
- 适配器按 `(round revision, last seq)` 缓存；计划 / 合同改版时失效。
- 聊天室不走这套；聊天室继续用原消息投影。

### 一条链与长任务

- 主链只展示当前目标：目标 → 步骤 → 尝试。当前步展开；过去步一行，展开后仍是完整交接卡（含 `@` 药丸）；未来步只给数量；尝试折叠；链尾是该目标的结果；旧目标折叠成一行结果。
- 不按轮次切章节、不把结果置顶、不在顶部再放一张候选卡；实时状态只归岛。
- 长任务不截断历史：窗口化只影响一次加载多少，不影响顺序和身份；回到当前步只滚动，不改数据。

### 长任务身份与窗口

- **目标给一条链划边界**。`goal` 是独立投影，不拥有写状态：`id / roomId / title / status(open|done|blocked|cancelled) / createdAt / completedAt`；`work_round.goal_id` 指向它。用户开始一件事时建 goal；说“继续”、暂停后恢复、返工都沿用同一个 goal；用户提出新任务才建新 goal。`goal.status` 由指向它的轮次状态投影出来，规则只有 `shared/goal.js` 一份，不手写。主链只展示当前 goal；历史按 goal 分组，同一目标的轮次（承诺的每一期）收成一组并标出目标状态，单轮目标仍是一行。历史里当前目标展开，旧目标收成一行，点开看它的各轮；每组最近的 5 轮排在最前，更早的收在“更早的 N 次”里。轮次多时历史顶部有搜索，按目标或轮次标题过滤。
- **同一目标的又一轮**。从交付结果许下的承诺沿用那个 goal，之后每一期都传到同一 goal；改口下期重建 goal。交付后只说一句“继续 / 接着做”，开同一 goal 下的新一轮；带了新内容的话仍按新任务开新 goal。`startRound` 只接受本房间已有的 goal id，外部请求不能把轮次挂到别的目标上。又一轮的任务包带一段只读的房间历史（按目标检索），执行官接着上一轮的结果做，不从头猜。动作面板（⌘K）在交付后给出“接着做这件事”，并把“历史”放在同一处；结果卡、承诺卡和链顶的历史行也都能直达；历史打开时落在当前目标上，并标出“当前”。
- **lastSeen**：纯 UI 读游标，按 `roomId + goalId` 存在本机；读标记取 `items` 的 `at`（事件和消息的 `seq` 是两套序列，不能横向比较），回来时算一句“上次之后：N 步完成 · N 件事等你”；不写回房间、不改判定，完成只算验收通过的步骤。
- **步骤用 `stepId`，不用阶段序号**。`stepId` 随阶段 / 工作包持久化；计划改版保留已有阶段的 `stepId`，新增阶段才发新 id；改标题不改 id；拆 / 并阶段必须显式给出旧 → 新映射。id 带轮次作用域，同一 goal 的新一轮不会复用旧 stepId。分组键是 `goalId + stepId`，`semanticKey` 只服务义务，不承担展示分组。
- **尝试**：一次 dispatch assignment 是一个 attempt；resume 同一会话不新增 attempt；重新派发才新增。一个 step 下的多个 attempt 折叠，不另起步骤。
- **交接卡始终显性**：当前 step 展开；过去 step 只收起工作、聊天和过程组，交接卡仍直接显示，不折进详情，也不把 `@` 药丸降级；未来 step 只给数量。
- **并行包**：一个 step 可以有多个 package / assignment。链上它们同属该 step；岛显示主执行者或“N 位在做”，仍只给一个动作；该 step 的 `result` 等所有包和验收结算后才出。
- **talk 的来源**：`talk` 由聊天投影生成，只有 `talk` 允许读 `messages`；结构化 item 只读 `room_event` / 投影，`messages` 与事件冲突时跟事件。聊天消息仍是聊天室、旧记录和账本的存储，不成为结构化链的第二真相。
- **窗口**：打开的房间先给最近 400 条消息，“加载更早”把消息窗口翻倍（上限 5000），服务端按同一份过滤返回并带 `hasEarlier`；结构化 items 来自当前一轮的 `room_event`，不随消息窗口截断；加载进来的上一轮消息不并入当前步骤。跨目标旧卡不由窗口兜底：开新一轮的转移门要求没有未处理的 decision / question，旧轮次和旧卡在历史里，不会被新目标盖住。

### 可靠性契约

- **一个写根**：`room_event` 是写真相；step 账本、goal、checkpoint、lastSeen 都是投影。goal 不拥第二份合同、计划或步骤；它从账本读出来。
- **终态**：每个 step 有且只有一个终态 `done / failed / blocked / cancelled`；每个 goal 以 `done / blocked / cancelled` 结束。监督面丢心跳或超时，step 必须落到 `failed / blocked` 并给一个动作，不能无限 `running`。
- **合同版本**：合同仍是验收的唯一依据，不是被废弃。每个 step / attempt 带 `contractRevision`；合同改版用 `contract_revision.impact`（clauses / stages / obligations）只让受影响的步骤 `stale` 或重验，没受影响的保持有效；没有影响映射时，保守地把引用变更条款的步骤标 `stale`。goal 结果只对最新批准合同成立，不能把旧合同的“通过”直接当目标通过。
- **checkpoint 是投影**：从账本算，带 `goalId + lastSeq/hash`；与账本不一致就重算，不信任模型总结。模型可以给一句“摘要”，必须标成摘要，不能成为事实。
- **未处理项永远可见**：所有未处理的 `decision / block`（包括旧 goal）都在窗口和岛；折叠、分页、旧目标收纳都不能藏掉它们。开新一轮的转移门要求没有未处理的 decision / question，旧卡不会被新目标盖住。
- **幂等**：dispatch / attempt / result / evidence 都带幂等键；重复投递、重复交回只更新同一条 item / result，不新增；失败要可见，且只有一个动作。
- **规模**：goal 读模型有快照 + `applied_seq` + 索引，按 `(goalId, seq)` 增量投影；长任务不做全量重放，消息窗口不截断当前一轮的结构化 items。
- **lastSeenSeq**：每个用户 / goal 的读游标，不是房间事实；首版用 `items.at` 做读标记（`seq` 跨事件 / 消息不可比），回来时与当前事实算一句“上次之后：N 步完成、N 个决定等你”，不新开链、不写回事实、不用模型总结。完成只算验收通过的步骤（`review.passed`）。

### 岛

- `liveOf(items)` 只读 `items`；`workState` / `needsYou` 已由适配器合进 `status / action`，岛不再读房间状态。只回答：在做什么、谁在做、下一步、一个动作。
- 优先级：`decision > block > review > work > plan > result`。岛的状态必须等于链上最后一件房间级 item，不能自己算一套。
- 动作是封闭集合：`open-decision / allow-site / resume / retry / view-result / view-progress`；一次只给一个，且来自最后一件房间级 item 的 `action`，没有 `action` 就不给按钮。
- 并行包：岛显示主执行者或“N 位在做”，仍只给一个动作；链上多个执行条目同属一个 `stepId`。
- 回来时：岛或目标头显示一句“上次之后：…”，由 `lastSeenSeq` 到当前事实算；不新开链、不写事实、不用模型总结。
- 实时流只更新岛和链上的当前条目；不新开第二套“运行中”块。

### 结果门槛

- `review` 通过只表示这一步的判定；阶段 `passed` 或目标完成才出 `result`。
- 结果按这一步的 `contractRevision` 验；合同改版后旧结果标 `stale`，不能直接算目标结果。
- `result.scope` 是 `step | goal`；链尾只放一个目标结果，步骤结果挂在步骤下。
- 结果卡链接交付、证据和复现包；不重复贴完整证明。

### 验收

- 8 种房间事件和 4 种详情各有一条适配器用例；`handoff` 用例必须断言 `@` 药丸、`from`、`to`、步骤标题和文本。
- item 生命周期：同 id 更新、`running` 在完成前可见、迟到更新不新增、不乱序、不把 `done` 改回 `running`。
- 归属：主链每条 item 有 `actor`；解析不到 `actor` 的运行事实进交付卡 / 账本；主链不出现“—”。
- 适配器以 `room_event` 为准；`messages` 与事件冲突时，items 跟事件。
- 目标：继续 / 暂停保持同一个 goal；承诺的每一期沿用创建它的 goal，改口下一期开新 goal；新任务开新 goal；跨轮只能继承本房间的 goal；goal result 只在目标完成时出现；历史按 goal 分组，当前目标展开、旧目标收一行，最近 5 轮在前，轮次多时可搜索。
- 步骤：计划改版保留 `stepId`；同名步骤跨轮不合并；rework 尝试折在同一 step 下。
- 交接显性：当前和过去 step 的交接卡都直接显示；过去 step 只折叠工作 / 聊天 / 过程；展开不丢 `@` 药丸。
- 并行包：岛显示主执行者或“N 位在做”，仍一个动作；result 等所有包和验收结算。
- talk：只有 talk 读 `messages`；结构化 items 与 `messages` 冲突时跟事件。
- 窗口：当前一轮的结构化 items 不被消息窗口截断；加载进来的上一轮消息不并入当前步骤；有未处理的 decision / question 时不能开新一轮。
- 可靠性：每个 step 只有终态；每个 goal 有 result 或 blocker；合同改版后旧结果标 `stale` 或重验。
- checkpoint：与账本不一致时重算；模型摘要不成为事实。
- 幂等：重复 dispatch / result / evidence 不新增 item 或 result。
- 规模：goal 快照 + `applied_seq` 重建一致；消息窗口不截断当前一轮的结构化 items；未处理卡由转移门保证可见。
- lastSeen：摘要从事实算，不新开链、不写事实、不用模型总结。
- 主链快照：交接卡按上面的基准显示；阶段回执、自动重试、没有动作的提示不在主链。
- 长任务：目标 / 步骤 / 尝试分组、当前步展开、旧步一行；未处理卡由转移门保证，不会被新一轮盖住。
- 岛：只读 `items`，优先级、一个动作、与最后一件房间级 item 一致；`workState / needsYou` 不直接进 UI，没有 `action` 的 item 不产生按钮。
- `result`：单条 `review` 通过不出结果；阶段 `passed` 或目标完成才出。
- 聊天室回归不变。

**边界**：不改聊天室；不加第四种角色；不把 `messages` 当主链；不把交接藏进账本；不在主链外再造一条并行时间线。

## proof 的类型与消费者

（定于 2026-12-04）

`proof` 是随 `submit_work` 交回的结构化证据，不是工作区文件：

```json
{
  "kind": "command",
  "entry": "node tools/check.mjs",
  "steps": [{ "run": "node tools/check.mjs", "outcomes": ["c1"] }]
}
```

- 平台执行 `command`，在隔离副本里跑入口和 steps；steps 的 `outcomes` 把结果映射到契约要求。
- 平台不支持的类型（例如 `visual`）不执行，也不因此判失败；原样交给验收员或人判断。证据的可信度由消费者负责，不由平台假装它能跑。
- 辅助脚本要写进工作包，和别的交付文件一样过写边界；不能用“proof 点名了”绕过。
- 证明命令和历史一样，是证据的一部分，进入复现包；它不是第二份任务，也不是新的状态机。

**边界：** 现在只做 `command`。新增 `http` / `visual` / `approval` 等类型时，先加验证器和消费者，再让平台声明支持；不预造只有形状没有执行的类型。

## 长任务

长任务是常态，不是边界情况。一回合一份租约，租约随活动续；心跳是唯一判活，房间不持有存活时钟，阶段截止和交接租约已删。预算和保险丝断掉是停因，不是卡住：写下可读原因，交回人决定继续、换路还是收工。一次交接可以有多条回合，终态是事实，交接本身不因一次没交回就判死；被停先 resume 同一会话。目标与迁移见文末「G+：房间没有运行时」；交接事实的现状见本文的「assignment 表：先不删」。

## 不猜能力，不替它做

（定于 2026-12-01）

- **接入即胜任**：装得上、能交回的引擎默认能干好自己那份活。平台不评测验收能力，不按“测没测过”打折，也不因“没测过”拒绝或降级派活。接口事实（能否挂 MCP、能否跑命令）仍要判——那是装不装得上。
- **不做引擎自己能做的事**：不替它判断、不预先假设它做不到。选小快模型、按历史记录排位、静默纠正它写错的名字，都属于替它做。
- **产品是宿主，不是引擎能力的裁判**（2026-12-05）：房间、契约、证据、审批、沙箱和队列不认识具体引擎，换引擎只换身体；但不能把“引擎等价”当目标。四项差异必须写成可见事实并各有契约测试——会话续跑（claude 声明 `--resume`，codex 声明 `exec resume <id>`，其余每轮重建）、工具面收窄（只有 `exact` 驱动；只影响审批能否降级，不用来拒绝角色）、控制面出网（`controlHosts`，按房间等级放行）、成本上报（不报记未知，不拿 0 冒充）。产品层不追引擎特性；缺的是驱动能力就补驱动，差异照实说，不悄悄兜底。
- **产品只认引擎**：认知的最小单位是引擎，不是模型。计划和成员只写引擎；模型是引擎自己的身体，产品不知道、不选择、不记录、不显示。产品一旦知道模型，就会开始校验、纠正、显示、按模型排位——都是替引擎做决定。
- **默认单线，验收按风险**（2026-12-15）：一个阶段默认一个包、一位执行官；只有各块真正独立且并行收益大于合并和复核成本时才拆。验收员普通任务一位；高风险只由受保护文件等平台可判的事实触发两位，并行本身不再自动翻倍。
- **交回即验，证明事实只有一份**（2026-12-15）：`submit_work` 当场核对工作包要求是否全部认领、`evidence` 要求是否都有带 `outcomes` 的证明步骤；平台跑出的检查只存在证明的 `outcomeChecks` 里，复核和未覆盖对账都从同一份证明派生，不再另存 `checks` 副本。
- **执行官由工作包显式指派**（2026-12-15）：`crew.executors` 是带 `id` 的执行官名单，每个工作包的 `executor` 引用其中一位；同一阶段的并行包分给不同执行官，顺序阶段可以复用同一位或换一位。平台只校验引用完整、同阶段不重复、每位执行官至少分到一个包、文件不重叠和工作区可合并，不再用“最多并行包数”去猜人数；分配随工作包写进计划，派发、写边界和验收读同一份。
- **结构归规划师，引擎归平台**（2026-12-01）：规划师写拆解和执行官位；一台引擎能不能在这个位置开工，由平台按房间等级和这台机器的画像决定。规划师点名能用就照用，不能用由平台换一台能开工的，并在时间线里说清换了谁、为什么；点名的验收员用不上照旧明说，不悄悄换。引擎启动或续跑一定要连的自家服务要在画像里声明（`capabilities.controlHosts`），发现层原样交给产品；最稳（只连模型）只收没有控制面的引擎，标准/放手放行并在边界卡上单列；验收员不额外给房间网站；普通房间可以用自带控制面的引擎，只连模型的房间仍按等级拦。画像只写引擎自己的事实，不写房间的判断；能不能开工由平台按等级和画像算，不由引擎自荐。
- **环境的事实归平台**（2026-12-01）：沙箱的系统服务按租约能力生成（联网就有 TLS 服务，走代理就有系统代理配置，原生 CLI 就有文件事件），不按引擎名字补名单；引擎不先跑冒烟回合占席位；真开工的失败照实回报，不把一次模型/网络失败变成“引擎不可用”。失败必须可见且有界：启动后连续重连、一次工具都没动，十秒内收口；被外部停下的回合也带走输出尾部、出网账和租约。这类问题的处理是“有界、可见的失败”，不是假装机制上不可能。
- **眼睛属于执行官和屏幕，不属于验收员**（2026-12-08）：视觉只来自显式声明——输入看目标带的 `<attached-image>` 和 `plan.visualInputs`，交付看契约 `acceptance.visual: true`；不从文件扩展名猜。输入里有图时，执行官必须能看：看不到或没确认就停，不先开工再猜。交付的视觉结果由规划师按 `kind` 分成两件事：`evidence + visual:true` 只写图的客观事实（渲染成立、非空白、尺寸/格式、像素检查），平台做客观检查，验收员按例子核对交付的实际输出，不需要验收员有眼睛；`judgment + visual:true` 写画面内容或美感（完整、像不像、风格），交给人看过再定，验收员不替人签字，也不进覆盖表。验收员只判文字、检查和客观事实，能不能看图不进选人、复核入口或交付卡；交付卡只写 `judgedBy`（机器、人、混合）和预览缺了哪些外部资源。**“还没确认”和“确认看不见”分开说**：探测失败不是这台机器没有眼睛。看不到图的引擎不拿图片附件，只拿平台量到的像素数字。只做图片/渲染图，不做视频。成员身体记录这份能力，探测结果在派发和复核前回填；提示词、门禁和平台检查读同一份。
- **期望归规划师，命令归执行官**（2026-12-01）：规划师的例子是期望——用户会做什么、应当看到什么；平台**不执行**它，验收员对照执行官交回的实际输出来判。可执行命令只有一个作者：执行官；平台跑它，并用“改动前红、交付后绿、变异后仍红”验它绑不绑这次改动。同一阶段退回三次就停下问人（`MAX_STAGE_REWORKS`），不再让同一件事在平台和成员之间打转。退回已经排进返工时，规划师不再开决策卡（`plan/rework-pending.js`）：让重做先交回，有要决定的事再开卡。
- **常见默认不占用户**：字符范围、命名、格式、排序这类有常见默认的细节由规划师自己定并写进假设；只有会改变方向的取舍才开决策卡，不把房间停在一个人人都会说“按常见的来”的问题上。
- **可逆的卡自己走**：决策卡开卡时必须标明能不能事后改（`reversible`）。能改的（配色、范围、顺序）等两分钟没人回就按推荐项继续，记 `decision.defaulted`，人仍可随时改方向；不能改的（花钱、对外发布、删除）一直等人。评测把可逆卡等待期算“在等”，不算停住。
- **证明只有一份，随交回提交**（2026-12-01，2026-12-04 改为结构化 proof）：可执行检查不再写进工作区文件，也不是单独的 `checks`。执行官在 `lodge_gate_submit_work` 的 `proof` 字段交回：`kind` 为 `command` 时，`entry` 是一条重跑命令，`steps` 每条写 `run` 和它证明的 `outcomes`；平台在交付的干净副本里跑它，把结果映射到契约要求，复核只读同一份事实。证明不属于工作包：规划师不规划它，把它写进包会被方案校验当场退回。平台当前只执行 `command`；其他 `kind` 不硬跑，原样交给验收员或人判断。读 VCS 状态的命令（`git status/diff/log`）和引用成员私有目录（`.lodge/`）的证明在 `submit_work` 当场拒绝，不用等平台跑一遍再退回；验收员的反例命令同样不跑这一类：改动绑定由平台自己算。没有第二份环境、也没有第二个可执行字符串的作者。
- **平台保持干净**：每层只做一件事；答不出「这是边界/事实/收口里的哪一件、该在哪一层」的代码，删掉或移走。不留第二套机制、第二个真相、第二种兜底。
- **实现收尾已完成（2026-12-01）**：探针池、`basis`、`advisory`、基于它们的完成关、选人时的模型分级都已删除；验收员默认用引擎的默认模型，只按结构和声明能力开人（几位、优先不同程序、点名优先）；验收提示词默认用 2026-12-07 预注册盲测选出的最小集合，通用复核教练已删，视觉预览和像素检查块保留（记录在 `evals/rooms/ablation/`）。交付后仍可退回：结果卡上的「退回重做」会把房间重新打开。

### 能力信封

（定于 2026-12-08）

每个成员回合在派发/复核前生成一份能力信封，写进 `.crew/gate-context.json` 的 `environment`；任务包、门禁 `tools/list`、提示词和交付卡读同一份。它不是新真相：从引擎画像、成员身体、`room.render` 和工作区 capabilities 派生，不落独立存储。

原则落成四步：**声明**（引擎画像、成员身体、房间 render、工作区 capabilities）→ **协商/探测**（视觉探针、基座 renderInfo、沙箱自检）→ **投影给消费者**（任务包、gate-context、提示词、门禁、交付卡）→ **诚实回退**（三态；未知不冒充没有）。反模式只有两条：同一个能力留两份事实；未知当 false。

- **共享/稳定与成员/易变分开。** `workspace`、`render` 是房间级事实，跨成员一致，进 `taskContent` 和 `taskContentHash`；`vision`、`role`、`checkedAt` 只进这一回合的 gate-context，不进 hash。同一阶段交给执行官和验收员的任务身份必须相同；能力事实变了才变，时间戳和成员差异不改变任务身份。
- **三态，不把未知当没有。** 每个能力记 `available / unavailable / unknown`；`imagesChecked`、`render` 的 null/undefined、探测失败都各归其位。需要看输入图的调用前探测；探测不到就按 unknown 回退，提示词如实写“没确认”，不冒充“看不到”或“能看到”。交付视觉不探测：机器判客观、人判主观。
- **门禁工具面等于能力面。** `tools/list` 按信封过滤 `render_image` / `compare_images`；`.lodge/env` 只负责执行位置（基座地址、渲染器路径），派发和复核前由 `writeMemberEnv` 刷新；房间的 `render` 事实也在派发/复核前对一次 `renderInfo`，读不到就保留旧事实。工具不再承诺信封里没有的能力。
- **一个消费者契约。** 选人（计划期）读引擎画像 + 执行官输入视觉需求；执行官/验收员提示词、gate-context、门禁列表读同一份信封；漂移由契约测试和“提示词不得承诺信封外能力”的门禁拒绝，不靠提示词自觉。
- **不新增用户决定。** 能力信封内部生效；缺渲染器或执行官看不到输入图时，平台在停因或交付事实里写清，不开设置、不加卡、不让人替平台配能力。

## 角色：厚在保证，薄在表面

（定于 2026-12-02）

每个角色只让「自己那一份保证」变厚，并且不再复述别人已经给出的事实。厚薄按事实的归属分，不按谁更聪明分。

| 谁 | 变厚的东西 | 变薄的东西 | 只回答一个问题 |
| --- | --- | --- | --- |
| 规划师 | 契约：交付物、怎么算做到、能亲眼看到的「输入 → 输出」、判不了的理由 | 计划：不写实现方案，不写验收命令 | 要什么，怎么算做到 |
| 执行官 | 交付：真实文件、`submit_work.proof`、绑住这次改动的检查、认领的要求 | 叙述：不自证完成，不写验收结论 | 做了什么，怎么证明 |
| 验收员 | 保证：把平台判不了的要求判穿，给一条能撞交付的反例 | 表面：不逐条复述平台已有事实，不重跑证明，不新增机制 | 剩下的要求成不成立 |
| 平台 | 事实：租约、回执、边界、命令结果、检查与改动的绑定 | 判断：只做机械判定，不替角色理解需求，也不写用户句子 | 发生了什么，能不能做，绑不绑 |
| 人 | 否决：看得到、退得回 | 日常介入：不在中间逐卡确认 | 接受，还是退回 |

三条边界：

- **一个事实只有一位主人。** 验收员说「检查都过了」不是保证，检查结果归平台；它的保证是「这几条判不了的要求不成立，这是反例」。转述别人已经给出的事实，是把表面做厚、把保证做薄。
- **约束越早越厚，解释越晚越薄。** 租约、边界卡、proof 在交付前把话说死；交付后的解释越少越好。
- **每层只回答一个问题，答第二个就是越界。** 规划师写命令、执行官判自己、验收员重跑平台已跑的事实、平台做语义裁决、人替 agent 过卡，都是同一类错误。门禁守的是这条：例子不执行（`runtime/gate-context.js`）、命令只有一个作者（`shared/proof.js`）、proof 只通过结构提交、读 VCS 状态的命令在门口拒绝、每个停因必须显式归到「告诉引擎」或「不告诉」（`crew/blocked.js`）。

不合并规划师与验收员：定契约的人不能同时判自己。不让规划师写命令：命令必须由知道代码的人写、由平台验绑定。不让平台判语义：机器能验的已经归平台，判不了的那一点才交给验收员。

### 角色技能与房间投影

- `shared/role-toolbox.js` 是三角色常驻技能的唯一清单，技能文件在 `skills/role-packs/`，由 `server/skill-packs.js` 在组合根通过基座技能库导入并审核。

| 房型 / 角色 | 技能 | 形态 |
|---|---|---|
| 规划师 | `lodge-plan`、`lodge-design` | 2 个基座技能 |
| 执行官 | `lodge-build`、`lodge-diagnose`、`lodge-ui` | 3 个基座技能 |
| 验收员 | `lodge-review`、`lodge-ui`、`lodge-security` | 3 个基座技能 |
| 聊天室成员 | 不挂工程技能；只读文件、只读公网、`chat-voice`、`chat-stances` | 提示模块 |
| Lodge 主机器人 | `listen / auto-grill / route / close`（`LODGE_HOST_RULES`） | 内置提示 |
| 房间层 | 各房型的 `issues.js` / `retro.js` | 只读投影 |

- 共 7 个唯一基座技能、8 个角色挂载；`lodge-ui` 由执行官和验收员共用。合并前的 18 个技能已停用，名字留在 `RETIRED_SKILLS` 里，旧成员换身体或自定义时会被清掉。
- 技能只负责挂载：Lodge 调 `engine.setBotSkills`，基座每轮只把清单（名字 + 一句话）交给引擎，正文按需读，不整段拼进 system prompt。`SKILL.md` 是方法说明，不是权限。
- 挂载有两道保证：启动时导入并审核，正文变了的旧包先删再导入；`body.js` 挂技能失败会删掉刚建的 bot，建房失败。技能库未就绪或未打开不再挡住建房，缺的技能按空处理。单成员最多 8 个技能，每回合固定提示词有 `npm run check:prompts` 的预算门禁。
- 聊天成员不继承工程技能，外部动作仍由审批桥拦住；必须使用会先问人的引擎（原生审批通道或网关审批任一），两条都没有的模型在建房前就被拒绝。
- 各房型的 `issues.js` / `retro.js` 是只读投影，不是技能：在组装房间视图时计算，模型看不到，也不花 token；它们不写房间状态，也不新增角色。

## 基座在守什么

基座住在机器这一侧，替上层守两件事：**副作用**（进程、文件、网络、谁能动手）和**事实**（谁跑了什么、退出码、改了哪些文件、提交了什么）。它不认识房间、角色、阶段、验收。

它只提供五件：

1. **执行边界**：沙箱、写边界、出口代理、受控的跑命令 / git / 截图 / 渲染；
2. **审批通道**：外部动作问谁、谁答、答不上就拒绝；
3. **事实与回执**：回合终态、工具调用、提交的全量入参、用量；
4. **引擎接入**：发现、探测、按画像驱动；
5. **稳定契约**：一条 SSE + 持久游标 + 类型化帧。

边界落在三处：

- **上行**：产品只说“怎么跑”（引擎、租约、目录、命令），不说“算不算做到”；
- **下行**：基座只说“发生了什么”，不替产品判定；
- **门禁在基座内部**：回合归属（不在群里的身体不能替群说话）、租约字段（写错的取值当场拒绝，不按默认值猜）、沙箱根、出口白名单与仅回环的审批端点、工具授权名单（选择器写法错了不静默丢弃）、审批超时即拒绝、进程树与预算（调用方只能收窄，不能放开到无上限）、回合标记（setsid / 双 fork 出去的子孙在收尾时按标记收掉；标记靠环境继承，自己清空环境再起的进程认不出标记，但沙箱的读写和网络仍随进程走）。三个沙箱入口（跑命令、git、截图）同一套根规则：调用方声明这次要碰的目录，声明外一律拒绝。
- **worktree 的 git 元数据也在源仓库里（2026-12-09）**：候选提交、复核补丁、阶段对齐的 reset/clean 写的是源仓库 `.git/worktrees` 下的 index/refs；这些调用同时声明工作副本和源仓库两个根。仓库放在 `/tmp` 这类系统临时目录也能提交，不要求用户搬仓库。
- **配额是保险丝，按事实做**：进程树看门狗每 2 秒数一次进程、采一次常驻内存，超限整组停掉，把事实写进回执：哪种上限、量到多少、进程数、按名字分组的进程大小（能看出是引擎、浏览器还是校验脚本）；基座不写句子，房间里的文案由产品从这些事实渲染；每 10 秒量一次回合目录的增长（`du`），超过写预算（默认 2 GiB）也停，磁盘余量下限每拍都查。采样在阻塞线程里做，`du` 自带时限；工作目录包含回合临时目录时不单量——没声明 cwd 时工作目录就是 `TMPDIR`，量它既慢又不是这一回合的账。macOS 没有 cgroup，内存只能采样；磁盘也不能用 statfs 的余量差——APFS 把可清理空间算进 free，写几百 MB 余量可能不动。不用 rlimit 假装配额（`RLIMIT_AS` 在 macOS 上不生效）。
- **规则按最小集合给**：Mach 服务、sysctl、IOKit、IPC 都是显式名单，没有通配授权，剪贴板不在名单里；规则集对照 `anthropics/sandbox-runtime`（Apache-2.0，见 `third_party/sandbox-runtime-NOTICE.txt`）。唯一的例外是截图渲染器：Chrome 自己要一组私有 Mach 服务，它拿整套 mach-lookup、剪贴板仍挡；引擎回合没有这个例外。
- **专业渲染是基座能力（2026-12-06 / 2026-12-07）**：基座自带 `lodge-render`（resvg 0.50），把 SVG 渲成 PNG；`lodge-render audit` 读 PNG 交回尺寸、颜色数、明暗对比和空白判定，基座用 `/api/render/audit` 把它交给产品，平台的客观视觉审计走这一份，不再依赖 macOS 的 `sips`；HTML/CSS 走基座已有的浏览器截图入口，二者共用尺寸、倍率、背景和像素裁剪，回执带 sha256、字体环境指纹和渲染器版本。基座健康检查声明它，房间在建房和每轮派发前各对一次（变了才写回），产品把二进制放进成员工作区的 `.lodge/bin`，地址与路径写进 `.lodge/env`。成员通过 `lodge_gate` 的 `render_image` 调渲染（SVG 和图片比较交给基座的受限执行，HTML 由 MCP 进程同步调基座截图入口），用 `compare_images` 比较两张 PNG（changed / ratio / maxDelta / meanDelta，可出差异图）。视觉类交付在复核前由平台自动出预览：HTML 由基座的截图入口先把工作区内的 CSS、图片、字体和普通脚本内联成自包含页面再截（外链、module 脚本和超大资源保持原样，缺失清单随截图回执交回），首屏之外再截一张页底（同一窗口高度，基座只把这次渲染的 body 上移到页底，vh 布局不变；两图相同不重复上传），SVG 走基座渲染器、透明稿用棋盘格底，位图用原图；预览随证据交给验收员和交付卡；任务输入里的图片作为「输入」参考图一并附上（不计入交付文件，验收提示会说明先附的是参照物）——发现能力不靠引擎“想起来调用工具”。视觉交付要能离线打开：交回时平台检查 HTML 里的外部资源，有外链就退回，执行官在还能改的时候看到（不再靠提示词重复这条规则）；没内联的缺口写进验收提示和交付卡；交付卡另写整轮视觉由机器核对还是由人判断（`judgedBy`），不再记验收员能不能看图。SVG 预览在基座受限执行里跑（进程树、内存、磁盘、断网都由基座守），HTML 截图本来就在基座的渲染沙箱里。**平台 MCP 与基座回环（2026-12-09）**：gate 进程随引擎在回合沙箱里，沙箱只放行 URL 型 MCP 和审批端口；基座给平台自己的 MCP 进程加 `LODGE_IN_TURN_SANDBOX=1`，gate 回连基座失败时用同一沙箱里的 `.lodge/bin/lodge-render` 副本执行 `render_image` / `compare_images`；没有这个平台标记绝不本地执行成员可改的二进制。基座端口不因此放进沙箱。引擎自己决定什么时候渲染、渲染给谁看；产品不做渲染器，也不按引擎或任务类型开分支。
- **沙箱开没开是显式事实**：`box: off` 时工作室建房会被拒绝（“沙箱没有打开”），聊天室照常；不假装有边界。
- **两道闸，两个问题**：基座管“这一刻这个动作能不能做”（按回合+目标缓存），产品管“这一步还问不问”（按步+类）；前者是授权，后者是提问策略，不是两份真相。

## 引擎发现与入场：规划师出人，预检事实，失败即事实（2026-12-02）

> 产品规则，不是现状；与旧的自检准入表述冲突时，以本节为准。落地分两条线：引擎准入先按本节改造；G+ 修运行时。两条可并行。

**总规则：安装是用户自己的事，产品不提供安装入口；用户装到系统能看见的地方（PATH、常见目录、环境变量），发现层就该看到。本机找到的 agent 都能进可用清单；没找到的不冒充已装，也不提供安装入口。装了但还没接入的，第一次要用时自动检查/登记，打开设置或建房时也会自动探测内置画像的 Agent；失败就说原因；登录由产品提供。产品不判断引擎好不好。规划师从这间房能用的清单里出人、点名引擎，平台只按房间等级和角色做结构适配；任务跑起来，行不行由引擎自己证明，不行就如实说“因为引擎 X，这件事没法做”，并给下一步。**

**“发现即登记、登记即同权”不是“同等权限”**：本机找到就能进清单，登记后同权；但能不能当成员、能当哪个角色，按房间等级和引擎可用性决定；规划师只读、验收员不额外给房间网站、执行官能写——角色分工由副本和门禁强制，不按工具面收窄方式挑引擎。

**代码现状（2026-12-15）**：发现层扫的是内置画像、`~/.lodge/agents/` 用户画像和已知 Agent 名单（`KNOWN_AGENTS`），不是任意二进制；列表只读已记录的事实，不在渲染列表时执行用户机器上的程序。内置画像覆盖 Pi、Claude Code、Codex，以及用 ACP 驱动接进来的主流 Agent：Gemini CLI、Antigravity、Cursor、GitHub Copilot、OpenCode、Qwen Code、Kimi Code、Grok Build、Factory Droid、DeepSeek Harness、Cline、Goose、Kiro、Qoder、Augment、Amp、OpenHands、Mistral Vibe、CodeBuddy、Junie、Kilo。画像目录由构建脚本自动纳入（新增引擎只加一份 JSON），别名、显示名、安装目录、登录配置（`seedPaths`）和控制面都在画像里；产品按实例的 id / aliases / name 通用匹配，不再维护第二张别名或显示名表。ACP 画像统一带回工具、MCP、权限请求和判定收口能力，检查时先做 `initialize` 握手，握手不通就标不可用并说明原因，不冒充能驱动；`KNOWN_AGENTS` 里没有画像的本机 CLI 在第一次真的要用时自动跑一次冒烟、写画像（`ensureEngine`）。没有手动「接入」入口；设置页只列本机找到且能驱动的 Agent，打开设置或建房时自动探测未检查的引擎。登记后进同一张清单、同一套 `engineReady` / `engineFitReason`；这里的“同权”是“同一张清单、同一套规则”，不是“同等能力”：plain-text 引擎能聊天但进不了工作室，角色边界和房间等级仍然拦。

### 接入：装是用户的事，接是产品的事（2026-12-05）

- **不替用户安装第三方 CLI**：不在 Lodge 里跑 `npm i -g`、不改 PATH、不做引擎市场。没装的不列；用户装到 PATH / 常见目录后刷新即可。真要代装，只能 pin 到具体版本 + 明确同意的卡，那是另一块信任面，当前不做。
- **接入自动发生**：内置画像（含主流 ACP Agent）发现即探测、探测即登记；设置页只列本机找到且能驱动的 Agent，不再摆手动「接入」入口；名单里没有画像的引擎第一次真的要被用且还没接入时自动登记。
- **严格档也能登录**：画像用 `seedPaths` 声明引擎自己的登录与配置目录（相对用户 HOME，如 `.gemini`、`.config/opencode`）；严格档把这些路径拷进一次性假 HOME，拒绝绝对路径和 `..`，真 HOME 其余部分仍读不到。
- **续跑探针晚一期**：接入冒烟今天只认方言、工具面和 MCP，不猜 `resume`；`resume` / `resumeArgs` 是画像里的事实，并有驱动契约测试。等真实用户提出，或某类方言能稳定拿到 session id 时，再把“两个小回合验证记得上一句”加进接入；猜一个旗标不算适配。
- **不追每台引擎的会话，先把回灌做厚**：房间的线程是唯一真相，引擎会话只是一次缓存。水位为空（新会话、不能续跑、失败/停止后重来）时，带最近 12 条全文 + 更早最多 24 条一行摘要；真正续上的回合只补增量。换引擎、换协议，长讨论都不失忆。
- **改选条件**：多数用户装了 3 台以上未适配引擎，或长线程回灌成本明显时，再做通用 resume 探针；某台引擎的 JSON 流稳定给出 session id 与续跑合同时，直接写画像比通用探针便宜。

### 引擎画像与接入的设计（2026-12-15）

**一台引擎的全部差异是一份画像；同一份引擎身份只出现一次。** 把“接入主流 Agent”做成数据，而不是为每家写一段分支：

- **协议归驱动，引擎归画像。** 一条 ACP 驱动覆盖所有说 ACP 的 Agent；claude、codex 保留各自方言驱动。新增引擎先加画像，只有出现新协议或新装配形状时才写驱动；驱动里不按引擎名字写分支。
- **画像拥有全部引擎事实。** `id`、`display`、`aliases`、启动 `args`/`env`、安装目录 `searchDirs`、严格档要带进假 HOME 的 `seedPaths`、控制面 `controlHosts` 和能力声明都在画像里。`build.rs` 从 `profiles/` 目录自动生成内置清单，加画像不改 Rust 文件；`platform.rs` 只留通用包管理器目录，产品层不再维护别名表或显示名表。
- **产品只跟实例说话。** 基座实例返回 `id / aliases / displayName`；`shared/engine-id.js` 统一做名字匹配（规划师归名、成员绑定和显示名共用）。引擎身份不复制到 `server/engine.js` 或 `delivery/record.js`。
- **发现是只读的，检查由真实需要触发。** 列表不执行用户机器上的程序；检查按二进制指纹缓存。ACP 画像先做一次 `initialize` 握手，不通过就标不可用并写原因。握手只证明协议在，不证明 `session/new` 的 MCP 工具能调通；能力声明仍要由真实回合证明，某个画像验证不足就降级它的 `contracts`，不假装通过。
- **边界跟引擎走，不跟名字走。** 严格档 HOME 是一次性目录；画像的 `seedPaths` 按相对路径拷进沙箱，拒绝绝对路径和 `..`，真实 HOME 其余部分仍读不到。沙箱、租约和门禁不认识具体引擎，也不为某个引擎名开特例。
- **不做第二套清单。** 不在产品层加引擎别名/显示名表，不在平台目录里按引擎名补安装目录或认证目录，不把“进程在、版本能报、握手能通”当成“能交回”，不自动安装第三方 CLI 或猜用户路径。
- **改选条件：** 画像多到公共能力重复成为维护负担时，才在画像层加默认/继承（仍保留按引擎覆盖）；ACP Registry 这类外部目录只有在能 pin 版本并补齐 `seedPaths`/`controlHosts` 后再考虑接入；出现 ACP 带不动判定工具或必须用独有能力（续跑、模型选择、图片等）的引擎，才为那台引擎加专用驱动或方言。

### 归属

- **基座（`base-rs/`）**：只报事实——发现、定位、版本/参数、指纹、注册冒烟/ACP、登录探测、控制面声明、引擎事实存储。它不知道房间、角色和“该不该列”。
- **`server/base.js`**：基座 API 适配，不加产品判断。
- **`shared/`**：三态事实、房间/角色适配、`unknown` 语义、无排名。
- **`server/crew/`**：准入编排——列表、第一次用自动登记、成员/身体、登录动作、义务。
- **`ui/`**：只列本机找到的、状态和动作、登录卡。

一句话：**基座回答“这台机器上有什么、起不起得来”；产品回答“谁能进这间房、当什么角色、界面怎么显示”。**

### 三条结构原则

- **单一清单 = 单一真相源**：发现、建房、规划师、`offered` 共用一张表、一个快照；按视图标出“能用 / 不能用 / 为什么”，不另存第二份。
- **预检事实、不预检好坏**：只查便宜的、确定的事实；查不到就写 `unknown`；不排名、不评分、不隐藏；剩下的让任务说。结构适配不是排名。
- **没有死胡同**：不能用时，说清原因（没接入 / 没登录 / 没工具面 / 房间等级不允许 / 起不来），给一个动作（自动登记 / 登录 / 换身体 / 换房间等级）。

### 规则

1. 发现本机找到的引擎，全部进清单；装了但没接入的，第一次要用时自动检查/登记，设置里也可主动接入；产品不提供安装入口。规划师从这间房能用的清单里出人、点名引擎；平台按房间等级和角色做结构适配（换身体，并说清换了谁、为什么）；用户可改。
2. 成员 = 名字 + 角色；身体 = 引擎。换引擎是换身体，不换成员、不新开义务。成员名不自动取引擎名：规划师没写名字时用角色名（执行官），引擎只决定谁来干；界面上引擎放在成员名旁边作次级信息（如「执行官 · Pi」），不替代名字。
3. 派活就直接派；要用时先查这次需要的几项便宜事实（本地、不跑模型）：装没装/已接入是前提，登录不知道可以试，边界不知道不放行；已知不行就自动登记/开卡/适配。不做就绪判定。
4. 失败原因翻成人话，挂在义务上；给一个动作。动作做完，同一条义务继续；不新开一拍。换身体/换引擎不算新开。
5. 换身体/换成员可以；规划师点名优先，平台在清单里适配，不按分数。
6. 来源可见；来源未知也可见。
7. 角色边界不是等级：规划师只读、验收员不额外给房间网站、执行官能写；边界由沙箱只读副本、租约工具面和回合门禁强制，不按引擎能否收窄工具面拒绝角色。
8. 完成只认验收；引擎失败不算交付，也不写成“完成”。

### 一张表，一个清单

表只记引擎事实：`engine_id` / 来源、装没装、已接入（有驱动 / 已登记）、登录态、工具面、控制面、上次检查、上次跑通、上次时间。

检查只看五件事：装没装、登录没有、房间等级、角色边界、工具面。另有一个前提：**已接入**。这五件够做决定，但房间等级和角色边界不是直接探测，它们要读两个底层事实：控制面（引擎启动要连的自家服务）和工具面。每件只有三态：行 / 不行 / `unknown`（不知道）；查不到写 `unknown`，不写 false。

- **装没装 / 已接入是前提，不是“试试”**：没装 → 不列；装了没接入 → 内置画像在打开设置/建房/第一次使用时自动检查登记，名单里没有画像的第一次要用时自动登记（只跑一次冒烟）；不知道 → 检查/登记；没有接入就没有派活这回事。
- **发现是自动的**：列表/刷新时扫 PATH、环境变量和常见安装目录（macOS 的 Homebrew/local；Windows 的 npm、WindowsApps、scoop、volta、chocolatey、`.codex\bin` 等）；已知 agent 的装没装是廉价事实，不用用户填。没找到的不进可用清单，不提供安装入口，也不要求手动输入路径。不扫全盘、不猜路径。发现后第一次要用时自动检查/登记（只跑一次冒烟）；登录由产品提供。
- **登录**：已知不行 → 登录卡；`unknown` → 派活，失败后开卡。多数驱动只有 `unknown`，不要拿一个通用标志当“没登录”。
- **边界（房间等级、角色边界、工具面、控制面）**：已知不行 → 换身体或换房间等级；`unknown` → 不当作“能”，换一台能确认的，确认不了就说清，不派。
- **能力 / 结果**：已知行或登录未知 → 派活；失败后如实说原因，仍是事实。
- 没有全局就绪状态机、评分或可派活集；只有这一次的六件事。
- 人 / 建房 / 设置：列本机找到的（可用 / 未接入 / 未检查），带动作；没找到的不作为可用项，设置页尾写明名字并用“命令名或程序路径”兜底（命令名再扫一次，路径直接接入），也能接入名单之外的本机程序。规划师 / `offered`：这间房能用的子集，标出被排除的原因；同一张表、同一快照。

规划师可以点名这间房能用的清单里任何一台；不能用的人能在设置里看到，带“第一次派活时自动检查/登记”或“换房间等级”，不是静默消失。

### 预检：只查事实，不判好坏

要用它干这件事的那一刻，查这次真正需要的几项；本地读取优先，不跑模型回合；查不到写 `unknown`：能力上是“试试”，边界上不是放行；装没装/已接入是前提，没有接入先登记，不派。接入登记可以跑一次冒烟回合，那是登记动作，不是每次派活的预检。不做评分、排名、全局状态机、可派活集。剩下的让任务说。

事实是建议，不是保证：查完到派活之间世界会变；回合失败仍是最终真相。

晚失败更贵，便宜的事实更值钱；事实换模型、换引擎、换协议都还成立，分数不成立。

### 失败分支

- 装了没接入 → 第一次要用时自动检查/登记；说清它能不能进工作室。
- 版本缺参数或跑不通 → 回合如实报原因；升级或换身体。
- 没登录 / 授权过期 → 登录卡；登录后原地继续。
- 没工具面 / 交不回 → 说清它不能当这个角色；换身体。
- 房间等级不允许 → 换房间等级或换身体。
- 找到了但起不来 → 说事实；换身体或修复 / 安装。
- 跑了但没有产出（空转）→ 换身体/换引擎；同一原因连续两次就停，不无限重试。
- 规划师点名不能当这个角色 → 平台换一台能开工的（换身体，时间线说清）；没有能换的才退回说明。

### 验收测试

- 装了但没接入的引擎出现在清单；第一次要用时自动登记后能被选；设置里也有「接入」；不静默排除。
- 没装的不进任何列表；没有安装入口；不显示成“不可用的引擎”。
- 接入入口只做接入：任意本机程序可按路径接入，失败原因原样给用户；接入不安装、不改 PATH、不下载代码。
- 用户自己装好一个已知引擎，刷新后自动出现；不需要添加步骤；登录由产品提供。
- 非标准路径且不在 PATH：不列、不猜、不扫全盘；用户把它加进 PATH 后出现。
- 没登录 / 等级不匹配 / 没工具面：已知就开卡/适配；`unknown` 按能力/边界分流；不静默排除。
- 五件事 + 已接入各自三态的表驱动测试：行 / 不行 / `unknown`；能力上的 `unknown` 派活，边界上的 `unknown` 不放行；前提未知走检查/登记。
- 未声明控制面的引擎，在只连模型的房间不放行；不能靠“空列表”当成“没有控制面”。
- 按需检查只跑本地探测，不跑模型；接入登记的一次冒烟不算预检。
- 不知道和来源未知都出现在清单，不隐藏；任务仍是最终验证。
- 人 / 建房 / 设置只列本机找到的；规划师 / `offered` 看这间房能用的子集，标出被排除的原因；同一张表、同一快照。
- 不出现评分、全局就绪状态机、可派活集；失败原因来自引擎/回合事实，不是产品猜的。

### 十年后

| 不变 | 会变 |
| --- | --- |
| 一条清单，发现即可见 | “本机装好” → “能连上、能启动” |
| 装好就发现/登记 | “接入” → 协议握手 / 注册表 |
| 预检事实、不预检好坏 | “登录” → “授权” |
| 按需、本地的事实检查 | 事实检查变成协议握手 |
| 失败即事实，没有死胡同 | “房间等级” → “策略 / 边界档” |
| 规划师出人，平台只做结构适配 | 引擎从本地进程变成远程 agent |
| 角色边界 ≠ 能力等级 | 列表的展示方式 |
| 来源可见 | 来源从路径变成签名 / 身份 |

一句话：**产品不判断引擎好不好；装到能看见的地方就发现，登录我们给，发现即可登记使用；再看看房间等级和角色边界；能便宜知道的先知道，不知道就 `unknown`；剩下的让任务说。规划师出人，平台只做结构适配；不行就如实说因为引擎怎么了，给下一步。**

## 沙箱：契约是我们的，门禁是探针，后端可替换

- **契约是我们的租约**（`TurnInputs` / `TurnSandbox`），不是任何厂商的 JSON policy。厂商策略只是后端的缓存；换后端，契约不动。
- **探针是门禁**。38 条攻击基准定义“能力”（沙箱关的负对照 34 条、严格档 35 条）；`granted / degraded / unsupported` 挂在能力上，不挂在后端上。安装、升级或切换后端时跑一遍并把结果落盘，运行时只读这份事实；房间把硬保证缺口写进边界事实，不再挡住方案落地；`degraded` 写清弱在哪一条。打包版由启动器在首次启动时跑；dev 由 `scripts/dev.mjs` 在缺 `.data/sandbox-capability.json` 时补跑一次 `npm run sandbox:capabilities`；没有报告也能建房开跑。
- **后端可替换**。`apply(Command)` 是唯一接缝：macOS 默认用 Seatbelt（规则见 `sandbox/seatbelt.rs`）；Windows 用预建的 AppContainer 槽位 + ACL + WFP + Job Object（`sandbox/windows.rs`、边界由 `sandbox/win_plan.rs` 算）。安装时一次管理员权限建好固定数量的槽位；Windows 桌面版默认不启用沙箱（`LODGE_SANDBOX=off`），显式打开才用；运行时按回合借一个槽位，并发回合各用一个身份，超过槽位数 fail closed，不会退化成共享身份。可写授权按回合收回，WFP 只放行回环代理端口。真机尚未验收；能力基准目前只在 macOS 跑，Windows 没有能力报告也能开工作室。沙箱档位由平台决定：租约不写 `profile` 时基座按 `sandbox::default_profile()` 走（macOS 严格档，Windows 标准档），健康检查把 `sandbox_profile` 交给产品，界面和边界卡读同一份。MXC 的 ProcessContainer 只作为这套身份模型的设计来源，不是运行依赖；沙箱只有 macOS 和 Windows 两个后端，别的平台是 `none`。Windows 目标在 macOS 上至少做编译校验：`cargo check --target x86_64-pc-windows-gnu`。
- **复现包**随交付带上：canonical policy hash、厂商 schema 版本、探针套件版本与结果、backend、os_build、输出哈希、出网账（声明的网站清单与实际连接并排），以及 rerun 命令。

## 运行与恢复

**开发。**

```bash
npm install
npm run dev          # 服务 8787 + UI 5173
npm run base:rs:serve # 基座 8799
npm test             # 单测
npm run test:ui      # 界面端到端（Playwright + axe）
npm run build        # 构建 ui/dist
npm run desktop      # 构建后启动 Electron
```

`npm run dev` 会打印一行 `LODGE_ACTION_TOKEN <uuid>`；写请求不带它会被 403 拒绝。本机脚本驱动开发服务器时把它传回去，例如 `LODGE_ACTION_TOKEN=<uuid> npm run eval:rooms`。开发模式需要基座在 8799（`CREW_BASE_URL` 可覆盖）；发布包会把基座打进去，用户不需要仓库或系统 Node。

**数据在哪里。**

- 源码数据在仓库 `.data/`；桌面数据在 `~/Library/Application Support/lodge/data`；基座数据在 `.../lodge/base-data`；日志在 `.../lodge/logs/server.log`。
- SQLite `crew.db` 是房间、消息、交接和审计的唯一真相；`transcript.jsonl` 是可读镜像和恢复日志。
- 启动前和每 6 小时留 `backups/crew-<时间>-<原因>.db`，保留 10 份；启动检查 `integrity_check`，坏库拒绝启动。
- 恢复：先退出 Lodge，再 `npm run data:restore -- --list` / `--latest` / `--backup <file>`；桌面版加 `--data-dir "$HOME/Library/Application Support/lodge/data"`。恢复前自动留 `pre-restore` 快照。
- 重置工作区：`npm run data:reset -- --workspaces` 先归档到 `.data/backups/workspaces-<ts>/` 再删除，归档失败就中止；`--no-archive` 才直接删。破坏性命令支持 `--dry-run`。
- 删房会在同一个事务里清掉库内属于这间房的数据（消息、事件、作业、轮次、项目），但不删工作副本；没人认领的副本用 `npm run gc:worktrees` 干跑列出，确认后 `-- --apply` 删除。基座资源按实例归属回收，启动只删本实例盖章且当前房间没有引用的资源。

**验证入口。** 真实环境只读冒烟 `npm run smoke:real`；Lodge 浸泡 `npm run lodge:soak`（默认 20 分钟）；长聊天压测 `npm run soak -- --minutes 30`；基座成绩单 `npm run base:rs:scorecard`。它们不调模型或只在明确需要时调，不放进 `check:done`。

**桌面与发布。** Electron 壳只做三件事：启动 Lodge 服务、把同源 UI 装进窗口、寻找或启动基座。`npm run package:mac` 构建 macOS zip，ad-hoc 签名，不公证、无自动更新；首次打开需在「隐私与安全性」点「仍要打开」。`npm run package:win` 在 Windows 本机构建 x64 NSIS 安装包（`electron-builder.yml` 的 `win` / `nsis`），未签名，首次运行会被 SmartScreen 拦一次；`.github/workflows/windows.yml` 是手动触发，只出 artifact，暂不进发版（默认 `runtimes=clean`）。所有默认打包都不带 Pi 或其他 agent runtime（`prepare:runtimes -- --none`，用用户本机装好的 CLI），包体小 100–200MB、构建也少一步下载解压；发版 workflow 同样不打 runtime。server 在 asar 外运行、以 `resources/app` 为根：`prepare:server-deps` 从源码的静态导入推出它的运行时依赖（目前只有 nodemailer）复制到 `resources/app/node_modules`；`platform/` 和 `skills/role-packs/` 也随包带在同一个根下。否则装到 `/Applications` 或 `Program Files` 时 Node 解析不到 asar 里的依赖、import 不到 `platform/paths.js`，服务直接起不来；缺 `skills` 则建房时装不上角色技能。web 形态的系统选择器在 macOS（osascript）和 Windows（PowerShell 的 WinForms 对话框）有实现，其它平台如实提示粘贴路径（`server/system-dialog.js` 的 `supportsPicker`）。Windows 沙箱后端还没有真机验收：桌面版默认不启用沙箱（`LODGE_SANDBOX=off`），工作室不检查能力基准（Windows 上跳过 `stop-unchecked`）；显式打开沙箱时仍是标准档。Linux 不打包。

**外部入口。**

- webhook：房间菜单「外部事件…」开启后拿到地址；`POST /api/webhooks/<room>/<token>`，body 是 `{ text, id }`，同一 `id` 幂等。消息以「外部事件」进时间线；聊天室会接话，工作室只记录，不自己开工。令牌只存在房间记录上，房间删了入口就没了。
- 常驻承诺：交付卡里的「以后每周也这样」生成 `room.promise`，默认周五 18:00；复用 `work_item` 的 `promise.tick`，不新建 routine 表。到点开一轮普通轮次，验收通过自己收口；房间忙、暂停或停着就跳过这一期，不排队；关掉应用错过的，下次打开补一次。承诺从交付结果许下时沿用那个 `goal`，之后每一期都是同一目标下的新一轮；改口下一期重新建目标。承诺卡上也有“历史”，直接看这件事各期。邮件投递走 `email.send` 工作项，配置在 `~/.lodge/smtp.json`（600）或 `LODGE_SMTP_URL` / `LODGE_EMAIL_FROM`，密码不回显、不进房间和日志。邮件是外部写操作：发送失败不自动重试（超时不能证明没发出去），记成“不确定”并进死信，由人核对后显式再发一次。
- 受控浏览器：每位成员默认只读公网，`chrome-devtools-mcp@1.13.0` 按需注册到基座；独立临时 profile、headless，禁止输入、JS 求值、本地文件和本机地址。没准备好时拿掉这项能力，房间照常开始。
- 邮箱：左下角「你」里连接，只问发件邮箱和应用密码；常见服务商的主机、端口和加密按地址自动识别，点「测试」先保存再发一封测试信。密码只存本机、不回显、不进房间和日志。

**本地信任边界。** 服务只监听回环；浏览器请求必须同源、写请求必须是 JSON，桌面版写操作还要动作令牌；其他本机进程按“同一个用户”信任。这是单用户本机产品，不是多用户隔离。

**平台的路径边界。** 成员交回的路径是成员输入，不是平台路径：证据里的文件只读这一回合自己的工作副本（按真实路径校验，软链指到外面的不读）；平台写 `.lodge/env`、`.lodge/bin`、`.crew/gate-context.json`、预览和验收员截图副本前先验真实目录，目标可能是软链时先移除链接、再写独立文件；`.env` 复制不跟随悬空软链。`.lodge/env` 在工作区里、成员能改写，所以判定工具的基座地址以平台启动它时的进程环境为准，不读文件；渲染和比较只走基座的受限执行，平台不直接跑成员工作区里的 `lodge-render`。

## 界面与文案

**入口只有三层，不再加第四个全局按钮。**

| 层 | 入口 | 规则 |
|---|---|---|
| 主入口 | Lodge 输入框 | 用户只说一句话；主机器人判断是聊、是问、还是开房 |
| 手动出口 | 侧栏「＋」 | 直接打开「新房间」，默认工作室；聊天室是底部的「先聊聊」 |
| 上下文动作 | 结论后的「转成工作室」、交付后的「聊一聊这次成果」 | 只在结论或交付已经出现时出现 |

新增一个全局入口，必须先删掉一个；否则把它放进 Lodge 的判断，或放进已有对话框。

**原则见 [Lodge.md 的「界面与语言」](../Lodge.md#界面与语言)；这里只写规格。**

- 打开就落在 Lodge 常驻对话里；说一句，它判断要交结果还是先聊，再开对应的房。侧栏「＋」默认工作室，想聊天点「先聊聊」，不需要先理解房型。
- 同时有多件事时只推最先要处理的一张，其余用一句「还有 N 件事等你处理」排队；处理完一张，下一张自然出现。
- 只有真正等人处理的提问、审批、失败和交付才通知；进度、重试和后台建议不弹，同一间房短时间内不重复。
- 停止可用；不自动 push、不自动合并、不产生不可逆操作。
- 平台不代写气泡；交接由系统投递，聊天按公平顺序；房间只记账和叫醒。
- 时间线只保留会让人等待或需要人处理的事；阶段回执、自动重试和没有动作的运行提示留在后台账本。系统交接进主链，渲染成带 `@成员` 药丸的交接卡（见「工作室展示层」）。技术提醒放在能行动的地方（交付卡、详情）。
- 没有让用户做的事，不要 @ 用户；`@` 只给真实成员。

**尺寸与颜色。**

| 用途 | 字号 / 行高 | 字重 |
|---|---|---|
| 页面 / 对话框标题 | 20 / 26 | 600 |
| 卡片、结果、阶段、结论标题 | 14 / 22 | 600 |
| 正文、聊天 | 14 / 22 | 400 |
| 标签、按钮、说话人 | 13 / 20 | 500；主按钮和说话人 600 |
| 计数、状态、辅助信息 | 12 / 18 | 400 |
| 工作记录、检查、审批、提问的正文 | 13 / 20 | 400 |

只用 400 / 500 / 600 三档；强调先用 600 字重和留白，不靠放大字号。间距只用 4 / 8 / 12 / 16 / 24 / 32 的 4px 网格；按钮和输入框 8，菜单和块 12，结果卡、结论卡、对话框、聊天气泡、输入条 16，胶囊和标签 999。所有颜色来自 `ui/src/theme.js` 的 token，不写一次性色值；一个 accent，荧光绿只表示完成和进度；卡片是平的，只有浮层才投影；灵动岛是唯一允许玻璃、模糊、双层阴影、细颗粒和弹簧形变的地方。细颗粒只在岛上，透明度随明暗主题调（`.bt-island::before`、`.crew-island-done::before`）；`prefers-reduced-transparency`、`prefers-contrast: more` 和 forced-colors 下关闭。
表单面全局只有一套：标签 15/600，输入 48px 高、12px 圆角、`--bt-field-bg` 浅面，弹窗主按钮 44px；聊天室和工作室的输入条、侧栏搜索也读同一组字段 token。新房间只问目标和文件夹，房间名、权限和电脑工作区收进「高级选项」；`.crew-new-room` 只负责这个弹窗的宽度和标题骨架。

**灵动岛。** 休息 216×44，只放当前一步；悬停长到 400×54，露出目标、步骤轨和下一步；有提醒时一直展开，第二行只放那件事；打开是 30 圆角面板。只在状态变化时动一次，尊重 `prefers-reduced-motion`。

**工作室的一步简报。** 岛讲目标和步骤；岛下一行（`room/studio/brief-line.js`）只补四件事：谁在做或在等谁、验证账（已验几条、几条已放行、几条没过、几条高风险）、最后一条已验证的事实和谁验的、要你拍板时那一个「去处理」。数据全部从服务端投影读（`nextAction`、`verification` 的 `counts`/`obligations`、最近判定、`wait`、`pendingDecision`），界面不另推一份；有 `nextAction` 时只认它，没有时退回现场字段。没有可说的就不占位置。逐条明细默认收起（`<details>`）：只列没过、已放行、待判和高风险的条款，已验的留在计数里，并注明谁验的、下一步归谁；全部验完且没有高风险时不再铺明细。已在示例工作室上做过一次确定性的视觉核对（不依赖模型）：岛、简报、结果卡和输入条在同一屏，简报读作“已验 1/1 · 最新：……（验收员验的）”。

| 状态键 | 工作室 | 聊天室 |
|---|---|---|
| `running` | 当前步骤 / 进行中 | 正在聊 |
| `waiting` | 等你决定 | 聊到这儿了 |
| `idle` | 空闲中 | 还没开始聊 |
| `paused` | 已暂停 | 已暂停，随时接着聊 |
| `stopped` | 已停止 | 已停止 |
| `archived` | 已归档 | 已归档 |
| `done` | 已交付 | —（聊天没有交付） |

判定顺序：归档 → 停止/暂停 → 聊天阶段和运行标志 → 等你 → 已交付。侧栏每行只留一个可见状态词；归档默认折叠成一行 `已归档 · N`。

灵宠是《山海经》里的朏朏，只住在岛上沿：安静时眨眼、打哈欠、睡着，鼠标靠近会贴过来；不进入正文、不通知。浅色用线稿，暗色换奶白配色，不反相。

灵宠只说环境状态，边界见 [Lodge.md 的「灵宠」](../Lodge.md#灵宠)；实现上同一时刻最多一句，白名单在 `ui/src/goal-island/pet-line.js` 的 `petLineOf(room, state)`，视图不自己判断。

**卡片与动作。** 一行最多一个主操作，主操作在右；按钮写动作：开工、转成工作室、继续做、回聊天室。决策卡是一张单选卡：灰底问题头、整行选项、每个选项带代价、推荐标记和底部「按这个继续」；旁边只有一个「先不做」。同一时间只开一张。方案连续三次没通过时，房间底部是一张「方案没通过」卡：原因用普通人的话说，主动作按谁能改来定。审批卡先写谁想做什么、要动的东西和一句后果；命令折在「看命令」；系统不建议时「先别做」是主按钮。结果卡、开场卡圆角 16，里面的记录卡 12，不嵌套卡片；聊天、结果、工作记录共用同一条内容宽度。

**产品语言。** 文案规则见 [Lodge.md 的「界面与语言」](../Lodge.md#界面与语言)；用词表和禁用词以 `shared/product-copy.js` 为准，改文案后跑 `npm test`。

**验证。** `npm test`、`npm run build`、`npm run test:ui`；Playwright + axe 覆盖首屏、结果卡、目标面板、窄屏暗色、灵动岛视觉基线，检查明暗主题、窄窗口、键盘焦点和减少动态效果。

## 验证义务与三链联动

（2026-12-10 起分批落地；详细工作稿在本地 `plans/`。）

**目标**：规划师、执行官、验收员读同一张要求状态表；验收员只处理它真正能判的东西；三个角色都快、准、负责。

**义务**：每条契约 outcome 一条验证义务：

- `verification`：`machine`（平台跑检查/证明+变异）、`semantic`（验收员判例子/语义）、`visual`（客观检查+人）。
- `owner`：`platform` / `verifier` / `human`。
- `state`：`open → verified | rejected | waived`；`rejected` 按 `route` 回执行官或规划师；`waived` 是人放行这一步后的事实。
- `evidenceRefs`：收据 id、判定、预览 id；平台校验引用真实存在，不校验观点。

**已实现（代码/测试）**（`acceptance/verification-obligations.js`，纯派生，不建表；规则见 `Lodge.md` 六条第 3 条，这里只写实现和证据）：

1. **派生视图**：用契约 outcome、`check.receipt`、`verdict`、`preview` 推出每条要求的状态；打开的工作室房间在 `view.verification` 暴露 `{obligations, counts}`。没有契约的老房按阶段交付物退化成一条语义义务。判定和收据都绑定交付与**这一步自己的**契约版本（契约只改部分阶段时，未受影响的阶段保持原版本）：契约改版后，旧票不计入新义务；新收据带执行时的 `contractRevision`，重新复核产生的新收据算数，旧收据不跟过来。
2. **机器门**：契约里能机器判的要求在验收员回合前结清。有红收据、弱收据（变异没杀掉/空白通过）或根本没有机器检查时，平台落一张判定、记 `review.short_circuit`（`reason: 'machine-gate'` 或 `'red-check'`），直接退回执行官，不起验收员回合。
3. **按义务返工**：返工包只带还开着的要求——机器收据红了/没绑住、语义判定不过的那些条款；NCR 的 `clauseIds` 和交接的 `context.clauseIds` 用同一份，提示词里写明“这次只退回这些要求”。验收员已经逐条判过 pass 的条款留在外面，不陪绑重做。推不出条款（老房没有契约）时退回整步派发。
4. **完成门**：`decideComplete` 读完阶段判定再读同一张账本。有复核证据（判定或收据）的步骤，每条非人义务都必须终态：语义要求没判、机器要求没有一条收据绑住、判过没过，都停在原地，用界面词说清差哪条；只有人判的视觉要求不在这里挡。人放行一步时，这一步的义务记 `waived`（`human_release` 消息是事实），按人的决定收口。没有复核证据的老交付（或手动通过的步骤）仍按阶段判定收口，账本不替它断言“没人验过”。
5. **`uncertain` 的出口**：`judgments[].decision` 增加 `uncertain`（也认“不确定/拿不准”），通过时 pass 之外只能是 uncertain。一票 PASS 带 uncertain 时不落 `review.passed`，记 `review.uncertain_routed`，交给规划师改验收方式（`amendAcceptancePrompt` 的 uncertainties 段，先对齐规划师副本）；交付本身被判 fail 时仍先回执行官返工，契约问题等下一轮复核。同一阶段计入契约预算（和覆盖缺口、契约矛盾共用 3 次上限，到线停下问人）。
6. **契约质量门**：`plan/contract-approval.js` 机械判高风险——会改受保护文件（依赖/锁文件/CI/环境配置），或有要求只能由人判断。命中时合同停在 `contractApproval: 'pending'`，`approval: auto` 的房间也不自动开工；`approve-contract` 只认“合同在等你批准”这一个事实。脚本/评测房由 harness 代批一次并记账（`rescues.contract`），合同本身仍过 `crew-proposal` 的逐条可验证校验。
7. **同源要诚实**：跨厂商才算独立复核。高风险又只有同一个程序能验收时，计划落一条“不算独立复核、交付后请你抽查”；交付清单的 `review.humanSampleRequired` 为 true，不把同源记成独立。
8. **小任务快路**：`review/fast-path.js` 在每条要求都是 evidence、平台检查全绿且绑住改动、没碰受保护文件和既有测试、改动都在计划写过的文件里、且不是高风险时，平台直接落一条 pass 判定并推进，不起整轮验收员；事实记 `review.fast_path`。任何一条不满足就照常复核。
9. **只判语义残差、引用真实证据**：复核提示只把需要验收员亲手核对的要求列成清单（平台判不了的和契约给了例子的；视觉人判项除外），其余要求以平台检查结果一段带过。`judgments[].evidenceRefs` 只认这一拍真实存在的 `file:` / `check:` / `preview:` id；判通过时没有有效引用会被催一次，再犯这一拍作废。引用 id 清单直接写在复核提示里，不让模型自己猜。
10. **契约依赖与就绪度**：可观察结果可以写 `dependsOn`（最多 4 条契约 id）。平台只接受指向**更早步骤**的依赖：同一步、更晚步骤或不存在的 id 在提案校验时退回；依赖随任务包和 gate-context 交给执行官，作为“这一棒接在哪”的上下文。验证账给每条义务派生 `ready`（这一步已 active/passed，且依赖的步骤都已 passed）；阶段顺序就是调度器，调度器层不另造——依赖不允许跨越尚未通过的步骤，例外的状态会在账本里显形。

**已验证（真实房）**：旧基线（2026-12-04 之前）10 间真实房 9/10、p50 149 秒、rework 2；验证的是旧代码。2026-12-11 落地的规则——高风险合同人批、小任务快路、同源抽样、`uncertain` 出口、风险深度——只有代码和单测，真实房一次没跑；在跑出完成率、返工、停住、成本和验证可信度之前，它们只算假设。

每条规则要看的指标：高风险合同人批只在真高风险（受保护文件/只能人判断）的房子里停下，低风险房不被误拦；小任务快路不降低被跳过步骤的完成率、不升返工；高风险同源房确实出现人工抽查，不把同源记成独立；`uncertain` 都到规划师，不被当成通过或退回；高风险条款都由验收员或人看过，低风险条款能由绑定收据结清。

**未实现**：

- 验收员的复核副本仍包含整份交付（判 judgment 要求要读代码）；尚未按残差裁剪输入文件。
- 可验证性门仍是 `shared/crew-proposal.js` 和 `shared/contract.js` 的现有校验，没有独立入口。
- 义务 id 持久化：派生视图的稳定身份是 `(stage, clauseId)`，不新增表。

**已经成立、不再单列**：并发复核快照（所有验收员的副本都用同一个 `reviewRef`，副本不同、快照相同）；一问一答澄清（轮次只有一个 `openQuestion`，回答清掉后直接送回规划师）；按义务就绪度调度（见第 10 条，依赖只指向更早步骤，阶段顺序即调度）。

**不做**：第二套任务系统或第二张义务表；让规划师写验收命令；让验收员改文件或派活；默认双验收员；把形式化方法/保障案例做成全局默认。

## 协作边界：同一产物、一个下一步、预算出口（2026-12-11）

**问题不是模型不会协作，是平台的边界没闭合。** 2026-12-11 的真实对照里，两次失败是同一形态：验收员已经 PASS，平台把“这一步改了原有测试”交给规划师；规划师在自己的副本里跑 `git status` / `npm test`，看到的是开工前的旧代码，于是判“交接与实际不符”并退回，房间随后既没有在跑的回合，也没有等待或卡片。另一次是执行官返工后自己停下，房间静默到超时。

### 借鉴什么，不借鉴什么

| 先进做法 | 代表 | Lodge 借鉴 | 不借鉴 |
| --- | --- | --- | --- |
| 不可变产物、按 ref 审 | CI、SWE-bench、GitOps、Bazel | 复核、改判、完成都指向同一份 candidate ref / hash；角色自己的副本只能是基线，并明确标注 | 不引入内容寻址存储或新表 |
| 总状态 + 对账循环 | Temporal、Step Functions、Kubernetes controller | 一个活动回合恰好一个下一步：在跑的回合、带主和期限的等待、要人拍的卡、或队列里的命令；对账循环补下一步 | 不引入工作流引擎 |
| 显式交接契约 | Anthropic orchestrator-worker、OpenAI Agents SDK handoff | 任务包 + NCR + 义务账本 + 产物引用 + 预算，随交接走 | 不靠聊天记录重建上下文 |
| 监督是控制面 | K8s controller、durable execution | 借的是“监督只做控制面”的分工，不是 K8s 的结论；Lodge 的规则只有一条：监督决定继续、重试还是停，不改写业务结论 | 不加第四个监督角色 |
| 结构化澄清 | HITL 状态机 | 一问一答落库，卡上只留一个决定 | 不做自由聊天澄清 |
| 依赖先于调度 | 黑板架构、工作图 | 先让契约写出 `dependsOn`（只指向更早步骤），阶段顺序就是调度器，账本派生 `ready`；不引入工作图 | 不引入调度器层 |

链的产品判断和六件事（一份真相、一份产物、一张验证账、一个下一步、一笔可算的账、一个 30 秒的界面）见 `Lodge.md` 的「目标形态：六件事，不再漂移」；这里只写落地约束。

### 四条硬约束

1. **判断看同一份产物**（规则见 `Lodge.md` 六条第 2 条）：复核、改判、完成都针对同一份 candidate ref（`review.js` 的复核副本已经是这一份）；规划师做测试改动 / 契约决定时，要么拿到同一份候选的只读副本，要么在提示里明确“你的副本是基线，判断只看这份 ref 和 diff”。
2. **一个活动回合只有一个下一步**（规则见 `Lodge.md` 六条第 4 条）：在跑的回合、带 owner 和期限的等待（`waits.js`）、要人拍的卡、队列里的命令由 `runtime/next-action.js` 派生；四者都没有由对账补，不让“安静”被当成“在跑”。
3. **预算要有出口**（规则见 `Lodge.md` 六条第 5 条）：8 分钟慢线先看执行官有没有最近 3 分钟的工具/证据活动——还在推进就只提示、不打断；真正停住的才让执行官交回（`interruptBot` 带 `outcome: "incomplete"`，补交提醒接在原 `nudge` 路径上）；20 分钟 `STAGE_BUDGET_MS` 到线时落一张卡（继续等 / 换做法 / 停）。不能只留一条“比预期慢”的提示让房间静默超时；暂停/停下的房间不再计时。
4. **covers 结构化**（规则见 `Lodge.md` 六条第 3 条）：平台从目标里抽出候选句子并给 id，规划师只选 id；不让弱模型逐字抄目标原句、再被校验退三次。

**落地（2026-12-11）**：1）`runtime/member-copy.js` 在规划师做测试改动、契约缺口和退回决定前，把它的副本对齐到这一拍候选；找不到副本时留 `decision.copy_*` 事实，不静默跳过。2）`runtime/next-action.js` 把四个来源（在跑的回合、带主和期限的等待、要人拍的卡、队列命令）派生在同一处，调度器的 `checkSlow` 据此补一次 `resume`；“全部步骤已过、轮次还活着”也算缺口，交给 `resume` 收口。对账跑过仍没有下一步时记 `room.next_action_unrepaired`，不再把它当处理完静默吞掉。要人拍的卡包括合同批准、开放问题、停因、决策、签收和引擎审批。房间视图带 `nextAction`（在跑/等待合并成一棒，人卡和队列各算一类），界面只认这一份派生；两类独立下一步同时出现记 `room.next_action_conflict`，平台不猜哪一个对。3）`STAGE_BUDGET_MS` 20 分钟，到线用现有的超时卡停下，不再等外部超时。4）`covers` 接受 `g1`、`g2` 这类句子 id；规划提示在原句前标 `[g1]`，`normalizeCrewProposal` 和建房入口在归一化时还原成原句。回归见 `member-copy`/`next-action`/`slow-stage`/`crew-proposal` 的测试；真实对照待模型余额恢复后重跑。

**一笔可算的账（2026-12-11）**：每个回合落一条 `turn.accounted`（`server/crew/accounting.js`）：engine、vendor（这个仓库里厂商就是引擎）、引擎自报的 model、input/output tokens、`tokensStatus`、`costMicroUsd` 和 `costStatus`。引擎没报用量或费用就是 `unknown`，不拿 0 冒充免费；没报模型就不写，不拿成员声明冒充实际。被停下/暂停的回合由基座按流式帧累计已发生的用量（digest 带 `usageReported`），不再记成 0；从没报过的回合记 `unknown`。交付清单的 `accounting` 汇总本次交付的引擎/模型/token/费用，混合时是 `partial`。评测 `evals/rooms` 报 p50/p95、费用、返工和停住。

**风险分级到每条义务（2026-12-11）**：验证账的每条义务带 `risk`（`high` / `normal` / `low`）和 `depth`（`machine` / `review` / `human`）。高风险 = 这一步会写受保护文件、结果是视觉、或要求只能由人判断；有绑定收据的条款是低风险；其余是常规。验证深度跟着风险走：高风险永远要验收员判或人看，低风险可以由平台收据结清（有例子的语义要求也一样），常规风险交验收员。小任务快路只接“全部义务都是 machine 且已 verified”的步骤；交付清单的 `review.highRiskObligations` 报这份交付有几条高风险要求。能力/成本路由仍只在评测对照里手动开（`--executor-engine`），没有按账本自动开。

### 顺序与验收

这四条是 `Lodge.md` 六件事里第 2、3、4 件的切片；实现顺序是同一产物、一个下一步先行，预算出口和 covers 跟上。总顺序以 `Lodge.md` 的「施工顺序只有一条线」为准。验收用文本题（`report-numbers`、`verify-catch`）确认“判定通过后静默停住”归零、规划师不再报“副本与交接不符”。`bird-polish` 的输入带图，视觉能力会强制执行官用能看图的引擎，不能作为“便宜执行”的对照。

**不做**：为了协作再加一个编排 Agent、把阶段屏障换成并发调度、或把模型路由写成规则分类器；这三件事都越过“语义归模型、机制归平台”的边界。

## 控制面：转移门 + 全量 reducer（2026-12-04 决定，12-09 落地）

**结果**：2026-12-04 先做转移门；2026-12-09 按域完成全量 reducer——命令层只发语义事件，`reduceRound` 是唯一转移函数，`applyRoundChange` 已删除，`updateRound` 只作为命令层写快照的底层入口，生命周期仍由 store 事务写。golden replay 用真实 SQLite 对账（`replay-golden.test.js`）。

**为什么**：最近一周在同一个生命周期里修了 7–8 个“动作错位/没人接手”的问题（覆盖口径、弱证明签收死路、复核迟到判定被吞、旧返工动作绕过房间状态、409 推迟、空转记账、规划师空转、评测 stall）。每个都是真 bug、都带回归测试；但它们集中指向同一个缺失抽象——**控制面没有一张“现在允许发生什么”的单一状态表**，每条入口各自检查一小部分。控制面是照入口长的，不是照状态长的。

**转移门（已落地）**

- 一个 `roundGateOf({ room, action, ... })`：动作是封闭集合（开轮、派发、复核、签收、退回、重问、重排、回答、暂停/停止/继续、拒绝、失败、换目标、合并、完成），每个动作声明所需状态（轮次 active、阶段 active、轮次 id 对得上、没有未答决策/开放问题、不在暂停、没有在跑的一轮），返回允许 / 拒绝原因 / 需要等待。
- 轮次生命周期的状态条件不另列：门直接查 `ROUND_TRANSITIONS`（`roundTransitionOf`），和 `transitionRound` 共用同一张表；门里只写事件名（stop/reject/fail/supersede/resume）。
- 动作名也是命令行的一部分（每行 `actions`）；`COMMAND_ACTIONS` 由 `STUDIO_COMMANDS` 派生，不再维护第二份 action map。覆盖测试检查每个命令至少有一个动作名、动作名不重复。
- 四类入口的状态检查都读同一张表：HTTP 动作、gate 工具调用被捕获时的回合采集、持久队列 `handleWork` 与内联执行、规划师回合与重启续接。MCP 工具本身在沙箱里，只做形状校验；真正的房间状态在回合捕获时判，不把过期状态塞进沙箱。命令目录仍是 `shared/studio-commands.js`，入口适配在 `rooms/studio/round-gate.js`；旧的 `work-guard.js` 已收进同一张表。
- `roundGateOf` 只判**前置条件**，不执行转移；效果仍在入口，投影仍在读模型。随机序列测试有自己的阶段模拟器，不在命令表里，也不能当成“门后状态已经被保证”。
- `queueGateOf` 返回允许 / 拒绝 / 现在不行等人（`wait`）；队列据此丢弃过期动作或推迟。内联执行也必须过同一个 `queueGateOf`，不能只让调度器过门。入口覆盖由 `round-gate-coverage.test.js` 锁定，新增入口要登记；结构检查之外，每个入口还要有“拒绝时不写”的语义用例。
- 平台效果也过门：建房后的首次派发、验收通过后的自动下一步走 `dispatch`；归档前停轮走 `round.stop`。这些不是新的外部入口，但同样不能绕过表。
- **影子对比**：新入口先照旧判断，门只把不一致写成 `gate.disagreement`，不改行为；差异清零后再把入口判断换成门。当前没有命令停留在影子阶段；新增入口仍按这个顺序接入。
- **接受等人**：契约本身有歧义、需要人拍板时，房间停在决策卡上等人——这是产品选择，不是缺陷；评测按 `needsYou` 记 `humanStops`，和静默停住分开统计。只有不可逆的卡会一直等；可逆的卡到期按推荐项继续，不把房间晾在一个人事后能改的问题上。
- 测试：把四个已修 bug 各写成一条用例，再加一条“回放真实房事件，每一步都过同一个门”。验收标准：每个入口在门拒绝时不写库、不派活；影子差异清零后才逐命令收口。

**全量 reducer（2026-12-09 已按域落地）**

- 2026-12-06 时的现状：轮次控制状态约 35 个字段，散在 `work_round.payload`；轮次写入统一走 mutator（当时统计 54 处，跨 25 个文件）；合同/义务/NCR/基线已走事件 + 投影，`rounds/replay.js`、`rebuild.js` 已有对账和重建雏形。
- 四刀：
  1. 事件模型定稿：补全轮次生命周期事件（round/plan/stage/dispatch/review/question/decision/merge/budget/idle），只写“发生了什么”。
  2. 纯 reducer + 选择器：`reduceRound(state, event)` 零 IO；复核会话的 stale、计时器全部变成派生状态；UI 字段不变。
     - 快照（`work_round`）要带 `applied_seq` 和事件 schema 版本：读取 = 快照 + 后续事件，全量重算只留给恢复和测试。今天 `room_event` 有 `seq`/`v`，`work_round` 只有行 `version`，没有已应用的 seq；上 reducer 前先补这一列，并用 `version` 做乐观锁。
  3. 命令层唯一入口：`applyCommand → { events, effects }`，所有入口只发命令；副作用（发送、截图、沙箱）在事务后幂等执行。
  4. 按域五批删掉这些 `updateRound` 写入：计划/阶段 → 复核 → 交付完成 → 排队派发 → 终止/暂停。2026-12-09 已完成命令层迁移；`updateRound` 只作为命令层写快照的底层入口，生命周期仍由 store 事务写，投影和重建是登记过的 privileged writer。
- 迁移：旧事件不含控制事件，旧房不承诺从空状态完整重放；按「旧房从快照起步，新轮次必须能从 `round.started` 长回」处理，不删 `.data/`，也不写旧 API 兼容 shim。golden replay 录 5–10 间真实房；新轮次删掉 `work_round` 后必须能从事件长回同一视图。
- 风险：事件设计错要版本化；reducer 里禁止时间/随机/IO；投影性能靠快照 + 增量。
- 验收：这些直接写路径清零；四个旧 bug 的重放测试通过且对应场景在转移表里是非法命令。

**第一刀 + 全量收口（2026-12-05）**：`work_round` 加 `applied_seq`（老库补列，快照视为当前真相、水位回填到已有事件；新轮次从 0 开始，事务里随最后一条事件推进）。新增纯 `shared/round-reducer.js` 与 `rounds/command.js`：

- 等待事实完全由语义事件驱动（open / close / overdue）；复核会话由 `review.synced` 检查点驱动，重启后从投影恢复。
- 其余所有轮次写入（计划/阶段、交付、队列、暂停、用量、预览等）曾统一走 `applyRoundChange`；2026-12-09 起已按域迁移为语义事件，mutator 入口删除。当时的形状：命令层把 mutator 的变化算成结构化变化集，事件按写入的域命名（`plan.applied` / `stage.applied` / `delivery.applied` / `review.applied` / `turn.applied` / `usage.applied` / `pause.applied` / `round.applied`），payload 是 `{ changes: [{ field, from, to } | { field, from, removed: true }], stages?: [{ stage, from, to }] }`；阶段只改状态时写逐阶段迁移，不重写整份数组。域从这次写入的域事件前缀或变化的字段推断，也可以用 `{ domain }` 显式指定；调用方只看见同一个入口，不再直接碰 `updateRound`。旧日志里的 `round.patched` 和 `{ fields, removed }` 形状仍由 reducer 认。
- 直接写快照由 `server/crew/rounds/round-command.test.js` 扫描源码拒绝：除命令层和 store 定义外，`store.updateRound(`、`writeWorkRound`、`applyRoundPatch` 和 raw `UPDATE work_round` 都只能出现在登记过的写入器里。动作层不再注入 `updateRound`。
- 阶段状态再加一道规则：`shared/states.js` 的 `STAGE_TRANSITIONS` 由 reducer 校验；旧的 `stage.applied` 补丁仍校验 from/to。语义事件按域迁移后，阶段转移统一走 `shared/stage-transitions.js`。

**Batch 0：事件目录与字段所有权（2026-12-09）**：`shared/round-events.js` 是轮次事件的唯一目录，登记类型、版本、四类归属（改状态 / 只记录 / 投影 / 房间级）和“字段 → 事件”所有权矩阵；`FACT_TYPES` 并入这一份，`PROJECTED_FACT_TYPES` 从它派生。`ROUND_FIELDS` 仍是 room/round 的持久化边界，另设 `ROUND_STATE_FIELDS` 给重放完整性用，不把 `status` 塞进 `ROUND_FIELDS`。`reduceRound` 改由注册表驱动，严格模式下未知类型/版本、以及已登记但还没有 reducer 的事件都会报错；生产路径仍按非严格模式读取旧日志。过渡期的 `applyRoundChange` 曾检查变化的轮次字段有没有被本次事件声明（该入口已删）；现在 `applyRoundEvents` 直接要求字段所有者事件在场。`*.applied` / `round.patched` 只留给旧日志，语义事件不复用这个名字。

同时修掉一处轮次事实漏水：`sessionEpoch`、`scopeGrants`、`boundaryRetries`、`selfCheckRetries`、`reviewRetried`、`supplement` 以前落在房间 payload，退回阶段不会换会话，新一轮还会继承旧授权和旧计数。现在六者都是 `ROUND_FIELDS`，新轮次由 `buildRound`/`buildRoundFromRoom` 清零；`applyRoundEvents` 的重放规则是“快照 + `applied_seq` 之后、同一 `round_id`、截到第一条终态事件”。真实 SQLite 的重放基线在 `server/crew/rounds/replay-golden.test.js`：水位后的事件先被重放看见、应用后快照追上、终态后迟到的事件不进窗口。

**Batch 1：自包含写入口（2026-12-09）**：等待、决策、规划师决定、合同批准、输入组和单步停因改成语义事件：`question.asked/answered`、`decision.asked/answered`、`planner.decided`、`contract.approved`、`round.inputs`、`stage.blocked`。`plan-wait.js` 只发事件，不再传 mutator；规划师的两处 `lastPlannerDecision` 和决策卡也走同一入口。`applyRoundEvents` 遇到“纯状态事件但没有改变任何字段”会回滚，不留下重复的问题卡；只记录/投影的事件仍然落日志。边界加网站（egress）仍写房间字段并带无轮次回退，留到后续批次。

**Batch 2：计划提交与契约改版（2026-12-09）**：`plan.committed` 一次带上计划、阶段、边界、合同批准、编排和等待卡清空；`plan.rejected` 记退回次数，`plan.high_risk` 记风险等级；`contract.amended` 一次带上改版后的合同、受影响阶段、检查水位和认领计数重置，并用读到的合同 revision 做乐观并发，版本已变就回滚。`apply-plan.js` 和 `turns.js` 的这三处不再传 mutator；合同改版的历史仍留在事件 payload 的 `changes` 里。

**Batch 3：阶段（2026-12-09）**：阶段转移规则移到 `shared/stage-transitions.js`，运行时和 reducer 读同一份；`stage.passed/activated/rewind/rework`、`stage.scope_granted`、`stage.base`、`stage.repaired`、`stage.updated`、`stage.boundary_retry`、`stage.self_check`、`stage.verification_only`、`merge.conflict/resolved`、`stage.unblocked`、`round.idle_surfaced`、`usage.recorded` 都有 reducer。停因写入收进 `rooms/studio/runtime/blocked-write.js`，`markBlocked` 负责构造形状、保留更具体的原因并落事件。剩 22 处 `applyRoundChange` 在复核补交、交付合并、聊天用量和房间字段（`turnCount`/`noProgress`），留到 Batch 4/5。

**Batch 4：复核 / 交付 / 用量（2026-12-09）**：补交一次性事实改走 `supplement.requested/consumed`；认领提醒和复核重试改走 `review.claims_missing`、`review.retried`（同时固定本轮验收员和证据 id）；人工解决合并走 `merge.resolved` 并记 `resolvedAt`；预览改走 `preview.captured`；聊天用量走 `usage.recorded`。`previews.js` 生产路径改成 `savePreviews` 端口，测试仍可用 `updateRound`。剩 `applyRoundChange` 只在房间字段（`turnCount`/`noProgress`）、动作层端口和下一批的生命周期写入里。

**Batch 5：生命周期与重放基线（2026-12-09）**：`round.started` 升到 v2，载荷带完整初始快照；`startWorkRound` 和建房两条路（`rooms/create/create.js`、`service.js`）在同一个事务里写它，并把 `applied_seq` 推进到它的 seq。`round.stopped/rejected/failed/superseded/reopened/resumed/completed` 都有 reducer；终态事件带 `at`，重放能落下完成时间。启动时的 `applied_seq` 回填只对“刚补列”的老库做一次，不再把新轮次的 0 水位误标成已应用完。真实 SQLite 重放基线新增“新轮次从空状态 + `round.started` 长回同一阶段状态”。全量收口（2026-12-09）：`applyRoundChange` mutator 已删除，动作层不再注入 `updateRound`。房间进度（`turnCount`/`noProgress`）改走 `updateRoom`，暂停时用 `question.cleared` 清轮次字段；预算恢复拆成 `budget.raised` + 房间写；退回次数归零走 `plan.retried`，边界加网站走 `boundary.amended`（房间字段仍写房间）。`updateWorkRound` 和 `previews.js` 的 `updateRound` 回退已删除；终态只读由 `finishWorkRound` 的终态检查覆盖。

**P0 收口（2026-12-09）**：`boundary.amended` 补上 reducer，活动轮次的边界卡会真的加上网站；生命周期事件标成 `storeOnly`，`applyRoundEvents` 直接拒绝，避免 `status` 被半应用；`finishWorkRound` 把 `stopReason/completedAt/completedCommit/completion` 等业务字段一起放进终态事件，重放能落下完成提交和交付快照。`shared/round-events.js` 移除没有生产者的幽灵事件，`turn.*`/`handoff.*`/`verifier.*`/`delivery.*`/`approval.*` 等历史事件登记为 ignored，严格重放不再被真实日志打断；新增门禁“每个 reduced 事件都有 reducer 或显式 storeOnly”。投影写 `work_round` 时也推进 `applied_seq`，水位不再落后于已投影的事实。`plan-wait` 和 `blocked-write` 已移进 `runtime/`，纯层不再写库。

**P1 收尾（2026-12-09）**：`shared/stage-transitions.js` 不再认识 studio 的 `FINAL_TITLE`；收尾阶段的合并由 server 的 facade 传入 `mergeTrailing/finalTitle`，事件带着这两个标记，reducer 按标记走同一份规则。`rounds/replay.js` 的阶段转移改为调用 shared 的 `activateStage/passStage/rewindTo`，不再自己改 `stage.state`。写路径门禁扩到 `writeWorkRound`、`applyRoundPatch` 和 raw `UPDATE work_round`，每类只允许登记过的 store/projection 写入器；`updateRound` 现在会拒绝任何非 `ROUND_FIELDS` 的房间字段变化，`updateRoom` 继续拒绝轮次字段。证据窗口仍是两个口径：复核结果用 `max(reworkFloor, turnFloor)`，认领和检查用 `reworkFloor`——这是两种语义，不是重复，后续若要合并先改语义。

# 第三部分：状态（现在到哪、哪些已验证，按日期读）

## 验收与真实运行

**怎么跑。**

```bash
npm test                 # 服务端、共享契约和 UI 单元测试
npm run test:ui          # 界面端到端
npm run check:acceptance # 跑下面表里链接的 Node 单测，确认用例还在
npm run check:sandbox    # 沙箱三遍基准（macOS）
npm run base:rs:test     # 薄基座契约、持久化、驱动、沙箱、杀进程矩阵
npm run eval:rooms       # 真实房间评测（需要 8787 + 8799）
npm run eval:chat        # 真实群聊探针（需要 8787 + 8799；没有聊天室时自己建一间，用完清理）
npm run text:usage       # agent-facing 文字的使用报告（只读房间数据）
npm run eval:ablation    # 验收提示词盲测（预注册规则见 evals/rooms/ablation）
```

`text:usage` 从房间真实的 read 活动列出 agent-facing 文字：指令型文本按“没被打开”找死文字，参考文档只报事实；`CLAUDE.md` 和技能是引擎自动加载的，读活动看不出来，这部分只能靠盲测。`eval:ablation` 按预注册规则跑 `full/domain/minimal` 三组验收提示词，用独立尺子的通过数裁决；规则和结果在 `evals/rooms/ablation/`。

`npm run check:done` 跑完整门禁；`check:ci` 从同一份 `scripts/gates.mjs` 派生，CI 把 `test` 和 `base` 拆成两个并行 job，合起来仍是完整清单。默认不自动跑 CI 或门禁，只有明确要求时再跑。每步有 15 分钟上界，失败按失败处理，不降级成提示。真实模型评测（`eval:rooms` 实跑、浸泡、真实驱动）不进 CI：没有稳定凭据，也没有可接受时限，发版前人工跑。

| 能力 | 自动用例 |
| --- | --- |
| 建房、成员组合、roster 推荐 | `server/crew/rooms/create/room-create.test.js`、`server/crew/rooms/create/roster.test.js`、`server/crew/members/add.test.js`、`server/crew/members/remove.test.js` |
| 聊天主持、公平顺序、轮次、自然总结 | `server/crew/rooms/chat/live-chat-room.test.js`、`server/crew/rooms/chat/service-chat.test.js`、`server/crew/rooms/chat/host-intent.test.js`、`shared/room-status.test.js` |
| 聊天结论进工作室：共识、分歧、未定和下一步进交接简报 | `shared/handoff-brief.test.js`、`server/crew/rooms/chat/brief.test.js`、`ui/src/room-seeds.test.js` |
| 工作室阶段、验收、重做走同一张命令表 | `server/crew/rooms/studio/runtime/service-stages.test.js`、`server/crew/rooms/studio/acceptance/gates.test.js`、`shared/studio-commands.test.js`、`server/crew/rooms/studio/delivery/commands-random.test.js` |
| 契约是唯一真相，每条要求落到阶段和工作包 | `shared/crew-proposal.test.js`、`server/crew/rooms/studio/runtime/apply-plan.test.js`、`server/crew/rooms/studio/acceptance/coverage.test.js` |
| 交付自带证明，缺一条或跑红不能确认 | `server/crew/rooms/studio/acceptance/verification-proof.test.js`、`server/crew/rooms/studio/delivery/proof-runner.test.js`、`server/crew/rooms/studio/runtime/review-flow.test.js` |
| 工作包是写边界，验收员只读自己的副本 | `server/crew/rooms/studio/delivery/write-boundary.test.js`、`server/crew/rooms/studio/acceptance/read-boundary.test.js`、`server/crew/workspace/guard.test.js` |
| 认领和交回共用 claim id，接力不依赖模型写 @ | `server/crew/rooms/studio/delivery/relay.test.js`、`server/crew/rooms/studio/delivery/handoff.test.js`、`server/crew/assignments.test.js`、`shared/gate.test.js` |
| 持久队列、租约回收、重试退避、每房单活 | `server/crew/rooms/scheduler.test.js`、`server/crew/rooms/studio/runtime/worker-capture.test.js`、`server/crew/rounds/long-task-recovery.test.js` |
| 监督面先 nudge 再 pause，房间不按时间判停 | `server/crew/supervisor.test.js`、`server/crew/supervisor-runner.test.js`、`server/crew/work-state.test.js`、`server/crew/stop.test.js` |
| 轮次生命周期、旧轮只读、可只读重放 | `server/crew/store-rounds.test.js`、`server/crew/store.test.js`、`server/crew/rounds/replay.test.js`、`server/crew/rounds/replay-chat.test.js` |
| 角色技能、技能包预算、提示词和文案 | `server/skill-packs.test.js`、`shared/role-toolbox.test.js`、`server/crew/prompt-modes.test.js`、`ui/src/copy.test.js` |
| 数据重置前归档，数据库与工作区成对恢复 | `server/crew/data-recovery.test.js` |
| 界面首屏、窄屏、无障碍和预算 | `e2e/product.spec.mjs`、`e2e/budget.spec.mjs`、`e2e/visual.spec.mjs` |
| 沙箱与基座契约 | `base-rs/sandbox-run.test.mjs`、`base-rs/pi-driver.test.mjs` |

**没在自动覆盖里的。** 真实模型完成一整间房（靠人工 dogfood）；真实 `git push`、远端分支和 PR（需要外部仓库和凭据）；macOS 打包、ad-hoc 签名和桌面壳（手工 smoke）；Windows 安装包与 Windows 系统选择器（需要一台 Windows 真机）；常驻承诺的真实一期和真实 SMTP；成员 shell 的 OS 级包边界（macOS 已有 Seatbelt，包级文件边界仍在回合后对账）。没做的隔离、没看见的图、没验证的能力，都说出来，不做假覆盖。

**最近真实运行（2026-12-05）。** `hello-proof` 房 `room-68e2d1b1`：PASS、delivered、verdict pass、rework 0、wait=null、108.7 秒、无人工救、无空转；验证据说重跑了 `hello.txt` 与 `tools/check.mjs` 的正反例。真实引擎可用：pi / codex / claude；本次成本记账未知，按未知计，不用 0 冒充。

**加一条能力时。** 先写能复现用户路径的自动用例，放在最靠近业务的那一层；在覆盖表加一行，写清需要真实模型、真实基座还是外部服务；房间动作只改 `server/route-table.js` 的动作清单，`route-sweep` 会检查处理器和 HTTP 路由；跑 `npm run check:acceptance`，确认表里引用的用例都还在。

## 状态：现在的对照（历史，按日期读，不属于结构地图）

| 原则 | 落在哪 | 成立 |
| --- | --- | --- |
| 看得见 | 回合取证、例子上下文、时间线事件 | 是 |
| 停得下 | `stop.js` 一处推导；存活由监督面按心跳回答，房间不持有存活时钟 | 是 |
| 交得回 | `submit_work`、写边界、判定分层 | 是 |
| 判得了的不靠自觉 | 检查和证明在干净副本里重跑、空白/尺寸等像素事实、文案与依赖门禁 | 是 |
| 规矩落在动作前 | 回合中越界即停；`request_scope` 当场申请 | 是 |
| 不对身体下判断 | 身体只带 engine；模型由引擎画像决定；同源只写进交付卡 | 是 |
| 不占用户的时间 | 一屏一个决定、能默认就默认、过程收进详情、卡只在挡住时出现 | 是 |

## 状态（计划）：G+，房间没有运行时（阶段 1、2 已实现，剩余项见下）

> 阶段 1、2 已落地（2026-12-03）：监督面接管存活判断，房间时钟、lease、重派和时间窗归属已删；工作室的命令判定移入 `plan/`，执行留在 `runtime/`，由门禁保证纯度；聊天调度去掉了 idle/busy 等待。仍未完成的是目标态里的几处事件化，以及「门禁」第 1、5 条（`run-facts` 仍未独立、评测指标仍只做诊断）；第 2–4 条已满足或覆盖，逐条写在「目标态」「门禁」两节。

**目标不变**：房间是一等本体；工作室里 @ 寻址派任务；规划、执行、验收三个角色对照目标接龙；人只在决策、审批、退回时出现，不在每一步完成时逐卡确认；无人值守的长任务。

**只改一件事**：房间不再拥有回合。循环归引擎，顺序和验收归房间（作为事实），存活时钟只归监督面。房间从“运行时”退成“消息 + 事实 + 门”；这和 agent 赋能模型同构——不是控制模型，而是给模型工具和闭环。这里的“运行时”指调度回合、持有存活时钟的那一层；房间仍计算义务、投影消息，只是不调度、不计时。

### 为什么是 G+（设计空间）

协调一个 agent 干活，需要回答三个问题：谁拥有循环、谁拥有顺序、谁拥有验收。循环必须归引擎（否则就是我们在修的错误）。剩下两个只有四种组合：

| 顺序 | 验收 | 结果 | 判断 |
| --- | --- | --- | --- |
| 平台（义务） | 平台（合同） | **G+** | 唯一同时满足“三角色接龙”和“无人值守可托付” |
| 模型（指挥者） | 平台 | 规划师自己 @ 执行、验收 | 失去“三步一定按序发生”的平台保证；与设计初衷冲突 |
| 平台 | 模型 | 房间排顺序，验收靠 agent 自觉 | 验收结论不可审计；平台只剩证据，没有判定 |
| 模型 | 模型 | 群聊里几个 agent 自由发挥 | 连“谁欠什么”都没有；无人值守只剩碰运气 |

再少一点控制——去掉 @、义务、验收——得到的是聊天室，不是工作室；再多一点控制——把循环拿回房间——就是今天在修的错误。**G+ 是这个设计空间的固定点。**

### 限制落在哪

**「只要是限制就不是好的设计」这条不成立。** 好的设计不是没有限制，是限制只落在边界上，不落在思考上。Claude Code 自己就是一堆限制：工具面窄、上下文有预算、写操作有沙箱、危险动作要审批；它聪明不是因为没限制，是因为限制在边界，不在节拍器。把沙箱、证据、验收全去掉，得到的不是更聪明，是一个不可托付的进程。

| 限制 | 例子 | 判断 |
| --- | --- | --- |
| 边界 | 可写范围、claim、proof、验收、审批 | 保留。没有它们，你不敢让 agent 无人值守 |
| 过程 | 回合时钟、重派、逐回合收窄工具、思考不算活 | 删。它们直接砍内循环 |
| 资源 | token、时间预算 | 宽且可见。是保险丝，不是“卡没卡”的判据 |

### 三张皮

| 面 | 拥有 | 不拥有 |
| --- | --- | --- |
| 运行面（引擎、基座） | 回合循环、工具、上下文、续跑、预算执行、心跳、终态回执 | 业务对错、下一步派给谁 |
| 合约面（房间） | 目标、阶段边界、可写范围、验收契约、证据、义务 | 回合 API、存活时钟、重派 |
| 监督面（独立进程或独立会话） | nudge / pause / stop；唯一的存活时钟与心跳窗口；只写监督事实 | 改写业务结论、替 agent 选路径、直接写业务消息 |

运行面内部再分一次：**回合循环、工具、上下文、续跑归引擎；沙箱、审批、进程与预算执行、回执、心跳转发归基座。** 心跳里的“模型请求在飞”由驱动产生，基座只转发——不是基座自己猜“多久没输出”。

### 房间的接口

- 能写：`postMessage(roomId, text, { mentions, stage, obligationId })`。
- 能读：成员心跳事实（`turn.state`、`heartbeatAt`、`lastOutputAt`、`modelRequestOpen`、`toolRunning`、`budget`）。目前由成员同步直接交给监督面，还没有单独的 `run-facts` 模块。队列长度是房间自己的投影，不在运行事实里。
- 不能有：`startTurn / stopTurn / resume / lease / retry`。没有这些入口，“调度进程”这类错误在类型上不可表达。
- 租约由运行面按合约构造（边界、预算、工具面）；房间只声明，不持有。
- 不能读模型的思考内容；只读运行事实与交付证据。
- `workState` 仍是显示投影：回答“在等谁、欠什么”，不回答“卡没卡”；存活从监督面读心跳事实（当前没有独立 `run-facts` 模块）。
- `claim` 必须带 `dispatch` / 义务 id；归属按这个 id，不按时间窗。

### 接龙怎么发生

派发是消息加事实：一条 @ 消息，一条 `dispatch` 记录（阶段、成员、消息 id）。引擎被提到就开回合。交回走 `claim_task / submit_work / submit_verdict`；房间从事实算义务，下一条 @ 由义务推进——事件驱动，不是回合驱动。归属靠 claim id，不靠回合时间窗。

agent 的一天：收到 @ 的目标和 brief → 自己决定怎么做 → claim → 做 → submit + proof → 验收。被停或心跳断，监督只做一件事：提醒它继续，或者开人卡。没有人给它计时。

合约由规划师写：目标、交付物、怎么算做到；边界和预算由平台按房间等级定，随合约一起交给运行面。规划师的 plan 是 `submit` 的一种（合约提交）；执行官 claim 后交交付与 proof，验收员交 verdict；机器能验的平台验，判不了的才到验收员。房间只读这些事实，不读推理。完成只认验收，不认自述。

人也是义务：决定、审批、尝试用尽才开卡；不等时钟，也不在每一步完成时逐卡确认。外部动作仍按边界问人，这条不变。

并行阶段就是同时开多条义务；`claim` 的 set-once 保证一条义务只被认领一次，`dispatch` 按身份去重，重复 @ 不产生第二份工作。

### 平台只需要知道什么

平台只剩一条消息通道、一份事实、一个**存活**时钟；协调复杂度从 N 个调度点降到一个。资源预算由运行面执行，是另一类保险丝，不参与“卡没卡”的判断。它不需要知道 agent 在想什么，只需要知道谁欠什么、交付了没有。零失败不承诺——模型方差和合同歧义不会因为架构消失，只会暴露得更清楚。

重启从事实重放：义务、证据、交付都在库里，房间不靠内存里的调度状态恢复。

引擎按角色能力在装配时确定（只读、工具面、控制面），不在每回合换；不满足就换引擎，不拒房。

监督只产出 `nudge / pause / stop / dispatch-missing` 事实；@ 仍由房间投影发出，监督不直接写业务消息。

心跳由运行面按回合发：`turn.heartbeat { modelRequestOpen, toolRunning, lastOutputAt }`；断流以最后一条心跳为准。监督面的心跳窗口是唯一的时间参数，按引擎实测设，不是 agent 的思考上限。排队不是活着的证据：当前回合卡住时，排队的活也轮不到；队列长度由房间投影，不进心跳。提醒一次仍无心跳才开人卡。

### 投递：队列在房间，基座只给忙/结束事实（2026-12-05）

- **基座明确没有队列**：`/api/groups/:id/queue` 回 404，线程忙时 `start_turn` 回 409，心跳里没有 queue 字段。这是边界，不是缺口：基座只回答“这一轮忙不忙、结束没有、这次受理没有”，不持有待办。
- **房间用现有 outbox 投递**：人的消息已经走“409 → 落成待发 → 到点重投 → 超时标成没发出去”（`member.resend`）；系统消息（复核催问、规划师提醒、验收要求没改成）必须接进同一条路，不再各自 `catch` 后静默继续。
- **按 intent 声明能不能丢**：复核请求、决策/问题、验收催问必须送到；旁白和可有可无的提醒允许丢。送不到就写一条可见的“没送到”事实，不假装房间在等。
- **回执在房间**：房间记 attempts / delivered / failed；基座给的是“忙 / 结束 / 受理”的即时事实，不是投递状态机。
- **不新增队列**：复用 `work_item` 的 dedupe / 延迟 / 重试；“派发队列是义务，不是第二张队列表”不变。
- **已落地（2026-12-05）**：`system-delivery.js` 统一系统消息的排队/重投/到期失败，`member.deliver` 由持久队列执行；复核催问、规划师提醒、方案退回提醒、补交提醒、接回一轮的唤醒都走它；规划师旁白是 best-effort，忙只记 `narration.skipped`，不再往房间塞“没开口”。唤醒没送到（非忙）落一条可见的“待处理”，不再只写日志。
- **旁白不和人抢回合（2026-12-08）**：验收员退回理由随交接发给执行官，不再额外唤醒规划师；只有人带回新决定时才让规划师说一句，且排在执行官投递成功之后。同一重做消息只叫一次，忙就丢，不重试。
- **派发先落效果，再投递（2026-12-08）**：人点重做/重试、退回、验收通过后的下一步都先写 `studio.dispatch` 效果再送；基座群聊忙就留队等空，不把新阶段留在 active 却没人开工。队列里的重做必须带来源（人 / 验收员 / 规划师 / 平台），缺省按人处理，免得执行官和旁白把话说到别人头上；同一去重键只派一次，dedupe 命中不再走当场投递。
- **一个命令信封，一个派发口（2026-12-09）**：派发命令只在 `rooms/studio/command.js` 生成 `{action, stageIndex, rework, note, source, actor, only, beat}`；人 / 验收员 / 规划师 / 平台都填 `source`，缺省按人。所有入口先写 `studio.dispatch` 持久效果，再由 `handleWork` 统一过 `queueGateOf` 和执行；直接调 `live.startStage/reworkStage/retryMember` 只留在无队列的测试回退，`check:chain` 会拦住新的直接调用。日常链路改动跑 `npm run check:chain`（150 条、约 0.4 秒），真实房间的长跑不拿来当内环。
  设计只有三句：**来源和这一拍的身份属于命令本身**，不靠调用方另传；**入口只写效果，不直接叫成员**；**效果只由 `queueStudioEffect` 入队、`handleWork`/`runDispatch` 一个执行器过门并开工**。内联队列和外部动作共用同一个入队助手，不再各写一套 append/claim/门；直接调用是测试替身的退路，不是第二条生产路径。
- **死信说人话（2026-12-05）**：工作项重试用尽后，房间消息带 `kind / target / lastError` 和一句“哪件事、给谁、为什么没成”，再按 kind 给一个能做的动作（再发一次 / 让它接着做 / 重新发起 / 再叫一次；认不出的 kind 落“待处理”），同时记 `work.dead` 事件；`reclaimWork` 的回收行也带 `payload / last_error`，不再只有“有一个后台动作没成功”。
- **改选条件**：只有基座开始托管远程 runtime 或多进程 worker 时，投递才成为 runtime 端口的能力；那时队列长在 runtime 边界，不长在 group store。当前薄基座不重估。

### 长任务

- **心跳是活着的唯一判据**：模型请求在飞、工具在跑、有输出，都是心跳；思考不算空白。
- **先续跑，再重开**：被停先 resume 同一会话；resume 不可用才发一条新的 @，并且算一次尝试。目前 `claude`（`--resume`）和 `codex`（`exec resume <id>`，整条续跑参数模板）声明续跑；`pi` / ACP 每轮重建，按 `thread_context` 回灌最近 12 条全文和更早的摘要，不假装有连续性。
- **次数熔断**：返工上限、重派上限是业务规则；到上限开人卡，不静默重试。
- **预算是保险丝**：token、时间、磁盘上限到点停，写清原因，开人卡；不用它判断“卡没卡”。
- **停点可见**：模型没回音、命令卡住、预算用完、义务一直没被认领、验收没开始，各是一条事实、一句人话。派工送出后一个窗口没有任何回合，监督面产出 `dispatch-missing` 并把房间交回人；阶段到点仍然只是义务状态，不是存活判据。

### 目标态

- 房间的读取是纯投影：`事实 → 状态 + 要发的消息`。`plan/`、`acceptance/` 已由门禁保证不写库、不发送、不写文件、不持有回合对象或定时器；写库、发送和文件动作都在 `runtime/` 适配层。工作室 `runtime/` 已没有定时器：规划师唤醒只投递不等待，缺决定的 settle 删除，`boundary-watch` 改为每条工具活动触发一次，`auto-accept` 状态变更即确认。剩下的定时器都在适配或业务层（审批超时、流式防抖、重连退避、持久工作项、聊天交互提问）。
- 存活判断以监督面的心跳窗口为准，派工另有一条“送出后没有回合”的预期；这是目前唯一的判活路径，资源预算另算，不参与判活。聊天室排到谁发言的等待已改为回合事件驱动，不再按时间；送出也记 `chat` 派工预期，群线程任意心跳到达即销账。只有人对主持人的交互式提问保留一次 120s 上限，那是请求上限，不判活。
- 协议只有四种核心动作：`dispatch / claim / submit / verdict`（`submit` 含 plan 与 work）；非法顺序在门禁被拒，不靠房间兜。`request_scope / ask_decision / amend_acceptance` 是边界与合同修订，不在运行序列。
- assignment 表不再承担调度；claim 就是工作记录。
- “什么算做到”写进合同——这是产品内容，不是架构；合同写不好，再聪明的 agent 也协调不好。

### 迁移

**阶段 0：止血（2026-12-03 完成）**

- 运行面加心跳事实 `turn.heartbeat { modelRequestOpen, toolRunning, lastOutputAt }`；心跳先由驱动侧从进程与流状态产生，基座能直接发更好。监督面先做成独立模块（自己的定时器、只读 `run-facts`、不 import 房间），影子运行，只记不拦；接管前再评估是否拆成独立进程。
- 角色引擎在装配时配对：规划、验收用能只读的引擎，执行用 claude / codex；不满足就换引擎，不拒房。
- 被停先 resume；不再默认新开一拍，重派只做兜底。

**阶段 1：收权（2026-12-03 完成）**

- 监督面先接管存活判断（影子 → 生效），再删房间时钟；它有自己的 worker 事件循环，不和房间共用主循环。
- 租约只在运行面构造；房间只声明边界与预算。
- 已删房间的存活判断：`workState` 的 idle 判死、`LOST_DISPATCH_MS`、复核 60 秒启动窗口、90 秒无动静打断、阶段截止当 liveness、`assignment.lease`。
- 基座只留 `maxMs` 资源上限；idle/tool 判停已删，存活窗口归监督面；回合一停因改成结构化 `stopDetail`。
- `dispatchRetries` 与默认新开一拍已删；回合没跑完如实收口，被停先 resume。
- `stop.js` 只回答“业务上该不该停”；存活与终止归监督面。
- `state-guard` 的 stuck 判定已删；结构不变量保留。
- 派工预期（2026-12-03）：每次送出后监督面按成员记一条预期，成员心跳销账；一个窗口没有任何回合开工，产出 `dispatch-missing`，房间暂停并交回人。
- 房间定时器继续减少（2026-12-03）：规划师缺决定的 120s settle 已删，催办靠派工预期和下一次回合采集收口；`auto-accept` 的 400ms 延迟已删，阶段收尾在状态变更时直接确认。

**阶段 2：收成 reducer（2026-12-03 完成）**

- 房间侧只留投影和策略：`work-state` / `obligations` 是纯读法；回合状态、计时器和发送动作在 `runtime/` 适配层。`start / complete / apply-plan / service-stages / stage / reconcile / review / suite / gate-context / auto-accept / turn-state` 都已移入 `runtime/`，`plan/` 与 `acceptance/` 由门禁保证不写库、不发送、不持有计时器或回合状态。
- 命令判定（2026-12-03）：complete、start、stage 命令、apply-plan、review 全套、handoff、resume、planner、dispatch、结果采集、回合采集，以及规划师意图与合并判定都在 `plan/`；`runtime/` 只执行副作用。`layer-boundaries.test.js` 拒绝 `plan/`、`acceptance/` 里的库写入、发送、文件写入和定时器。
- 回合命运（2026-12-05）：一回合该被忽略、判迟到、暂停、补交提醒一次、按停止收口、算空回合，还是交给结果管线，由 `plan/turn-capture-reducer.js` 的纯规则表决定；顺序是迟到 → 停止 → 空回合。`runtime/turn-capture.js` 只建上下文，`runtime/turn-capture-effects.js` 按 reducer 给出的顺序执行副作用；入口里不再按命运写 if。规划师与复核仍是独立门，不塞进这张表。
- 回合处理的半途而废要看得见（2026-12-05，Phase 3a）：入口先领 `turn:<id>`，全部效果落定后才写 `turn:captured:<id>`；重放时只有 attempt 没有 captured，说明上一进程死在半路。此时不把半套效果重放成两套，只写一次 `turn.capture_incomplete` 事件和一句“待处理”，并把 usage / receipt / guard / stageTime 的 claim 先落好。自动补跑（Phase 3b）的触发条件和前置幂等见「已知的补丁与根修」里的「3b 的触发条件」。
- 协议收窄：执行官先 `claim_task` 再 `submit_work`，`submit_verdict` 只在带 `review: true` 的复核上下文里可用；`request_scope` / `ask_decision` / `amend_acceptance` 是边界与合同修订，不进运行序列。
- `claim_task` 的上下文带 `dispatchId`（就是这一拍 Assignment id）；`submit_work` 必须带同一个 claim id。回合归属只认 claim id，不再用开始时间窗。
- assignment 表只剩交接事实（谁、哪一步、什么时候发/交/关）；租约、回合时间窗和重派都已删除。表本身之后单独一期再评估删除。
- 聊天调度去时钟（2026-12-03）：删掉 `waitIdle`、`isIdle` 端口和 409 busy 轮询；下一位只在上一位回复到达后发出，宿主忙时直接回一句可读的话，基座忙不再跳过整轮。
- 聊天室接回（2026-12-08）：人点“接回”或监督面叫醒时，`resume` 真的重开已经在跑的讨论（从已说过的位置续），只是清掉主持的“正在看”；没有在跑的讨论不另开一轮。连接中断的房间不再拿上一拍的 `running` 标记显示“正在聊”。Lodge 入口房如果主持还在、基座里的群聊丢了，也会整段换掉通道，房间记录和对话不动。
- 聊天回复与工作室等待事件化（2026-12-03）：聊天的回复等待改为回合事件（`signals.js`），排到谁发言不再按时间；送出记 `chat` 派工预期，由群线程心跳销账，没有回合由 `dispatch-missing` 停住。`askPlanner` 只投递不等待；`boundary-watch` 改为工具活动触发，工作室 `runtime/` 不再持有定时器。
- 交接重放（2026-12-03）：`replayRound` 能重建交接身份（谁派的、上一拍是谁）；brief / context 仍只存在表里，删表继续延期。

### 要删 / 要留

| 删 | 留 |
| --- | --- |
| 回合时钟、重派、逐回合收窄工具、思考不算活 | @ 投影、义务、claim / readback、proof / acceptance、交付卡 |
| 房间对存活与卡住的判断、目录看门狗 | 房间对“谁欠什么”的判断 |
| assignment lease、回合时间窗归属、阶段截止当 liveness | 可写范围、角色工具面、审批、出网清单、沙箱、证据、验收、人卡 |

### 门禁（测试，不靠自觉）

1. **部分**：依赖门禁已锁 `crew` 不 import `base` / `engine` 适配器；心跳目前由成员同步直接交给监督面。`run-facts` 还没有独立模块，但只有 `supervisor.js` 一个读者（门禁锁住），没有第二个消费者前不需要抽。
2. **已满足（机械部分）**：心跳字段只由 `supervisor.js` 读；定时器持有者是闭集白名单，工作室 `runtime/` 已无定时器；聊天唯一的定时器是交互式提问上限，不判活。
3. **已满足（机械部分）**：判活定义为“读心跳字段，或产出 `nudge / pause / dispatch-missing`”；三条门禁分别锁住心跳读取、判活事实产出和定时器白名单。
4. **已覆盖**：thinking-only 回合保持 claimed（`work-state.test.js`）；停止不产生新 assignment、resume 仍是同一条交接（`live-turns.test.js`）；心跳丢失 → 提醒一次 → 人卡、派工没有回合 → `dispatch-missing`（`supervisor.test.js`）。
5. **部分**：`npm run eval:metrics` 已能从评测结果算续跑率（被停后最终交付 / 被停）和重复派工率（同一交接键的额外 assignment / 全部工作交接）；口径在 `evals/rooms/metrics.mjs`。误杀率在新监督面按构造为 0（只有心跳窗口过去才 pause），保留为监督面测试断言，不再当生产指标。更早的临时复跑已被 2026-12-04 的 9/10 基线取代。

验收 G 不看“感觉更自由”，看一件事：下一次 agent 思考五分钟，系统不杀它、能续跑、能交付；如果还失败，失败点必须落在模型或合同上，不再落在调度上。这就是“轻松协调”的可检验定义。

### 实现现状（2026-12-04）

这一节只记录代码里已经有的，避免下一轮重复造；不是新计划。

| 面 | 代码里已有 | 不要再造 |
| --- | --- | --- |
| 会话 | `sessionScope` 由房间给：工作室按 `workRound + sessionEpoch`，聊天室按讨论轮（`rooms/session-scope.js`）；基座按（线程、成员、驱动）保存句柄，稳定指纹变了就不续。`claude`（`--resume`）和 `codex`（`exec resume <id>`）声明续跑；`pi` / ACP 每轮重建，pi 固定 `--no-session`，`thread_context` 回灌最近 12 条全文，更早的压成摘要。不能续的引擎发新 @，`resumedAt` 保证只试一次。 | 不要按“每个身体一个会话”再造一层；缺的是驱动能力就补驱动 |
| 队列 / 投递 | 房间的义务和投影是队列真相；基座明确没有队列（`queue` 接口 404、忙时 409），只给“这一轮忙 / 结束”的事实。人的消息已有 409→待发→重投→超时可见（`member.resend`），系统消息也走同一条路；`engine.steerRoomQueue` 对没有队列的基座如实回 `refused`。 | 不要新增产品队列表，也不要把待派发消息下沉到基座 |
| 心跳 / `run-facts` | 基座发 `turn.heartbeat`，成员同步只转发；只有 `supervisor.js` 读心跳字段，`layer-boundaries.test.js` 锁住。没有单独的 `run-facts` 模块，也还没有第二个读者。 | 没有第二个消费者前不抽 `run-facts`；抽了只是改名 |
| 边界变化 | 改权限 / 加成员 / 移除成员都先过 `bodyChangeBlocker`，忙时直接拒绝；边界按轮次固定。 | 不要造“边界变化消息”协议 |
| 证明 | `submit_work.proof`，平台只跑 `command`，在隔离副本里过 `runSandboxed`；不支持的 kind 原样交验收员或人。 | 不要再加 proof 文件或第二套 checks |
| 停止 / 存活 | `stop.js` 只答“业务上该不该停”；监督面按心跳 nudge / pause / dispatch-missing；房间没有存活时钟。 | 不要把存活判断放回房间或基座 idle/tool |
| assignment | 只有事实行 + `assignmentPhaseOf` 派生；没有状态机和转移表。 | 不要再加 assignment 状态机或粘性 flag |

### assignment 表：先不删（2026-12-04）

assignment 表现在是**事实行**，不是状态机：`sentAt / submittedAt / closedAt / closeReason / deliveryFailedAt` 加 `brief / context` 落在行里，phase 由 `assignmentPhaseOf` 从事实派生；没有 `ASSIGNMENT_TRANSITIONS`、粘性 flag 或状态字符串。

**删表继续延期。** 不是因为“想统一”，而是现在的事实源还不够替代它：

- `room_event` 是尽力写、按 5000 条截断（`store/timeline.js` 的 `pruneEvents`），不能当唯一真相；`replayRound` 只重建阶段和 phase，不重建 `brief / context / resumedAt`。
- 恢复需要 `brief.prompt`（续接叫醒）、`context.base`（整合基线）、`context.repairScope / parallel`（返工和采集）、`resumedAt`（重试熔断）。这些今天只在表里；`assignment.created` 事件没有 brief/context，`resumedAt` 的 `updateAssignment` 也不发事件。
- 表写入和事件写入不在同一事务：`recordFact` 先改表再 `appendEvent`；`emitAssignmentEvent` 失败只记日志。照现在的路径删表，崩溃窗口会留下无法重建的交接。

真要删，顺序是：先收口所有直接 `store.readAssignments` 读点；再让表写入和事实写入进同一事务，`created` 带完整 `brief / context`，`resumedAt` 和 brief 改写也有事件；重建投影时逐字段对比，加崩溃注入和真实评测；最后才删表。做不到这些，表继续当唯一事实行。

阶段 4（义务表 / `closeAndOpen` 同事务不变量）和阶段 5（事件溯源）继续等信号：没有停住类 bug、非回合 actor，或“历史上谁动过几次”成为用户要看的交付物，就不做。

### 验证边界（2026-12-04）

机制存在不等于产品已验证。当前能说的是：

- **单回合内循环完整**：基座不按 idle/tool 判停，监督面只看心跳；**跨回合 `claude` 与 `codex` 真正续会话**，`pi` / ACP 每轮重建上下文，回灌最近 12 条全文和更早的摘要。
- **多引擎协作已有真实交付**：2026-12-04 的 `hello-proof` 用 pi 规划师、codex 执行官、claude 验收员跑完三阶段，188 秒交付，独立检查在 worker/verifier 副本都通过；更复杂的 `self-check-recovery` 停后续跑暴露了验收路由问题，已修为“带 check 的 blocker/major finding 先交执行官返工”。
- **高质量交付的机制在**（command proof、隔离副本、写边界、验收）；结构化 proof 后已有三引擎真实交付，但复杂任务仍在验证：2026-12-04 的 10 间真实交付基线为 9/10；更早的临时复跑已被取代。
- `check:done` 不跑真实房间；真实评测是单独的 `npm run eval:rooms`，需要 Lodge 8787 和基座 8799。

### 改选条件

- 消息驱动的顺序确定性不够 → 退到 A：房间保留 dispatch API，但只写消息。
- 基座给不出心跳事实 → 退到 C：先调参。
- 产品愿意放弃“平台保证三步按序” → 才考虑指挥者模式；当前不做。

### 边界

G+ 之后的工作是工程和合同，不是继续找更自由的架构。最难的部分剩下“什么算做到”：合同写不好，再聪明的 agent 也协调不好——这是产品内容，不是架构。自由不是去掉边界，是边界之内不再有人替你踩刹车。

## 方向（非现状）：发动机，不是仪表盘

> 方向判断，不是排期。G+ 是它的工程路径；这一节回答工作室最终该长什么样。聊天室仍然只有规则，不套这一层。

用户看到的是：写下目标、看到有人在做、回来收下或退回。引擎、成员池、租约、调度都在幕后。

- **引擎**：注册表 + 能力声明（工具、上下文、模态、子 agent、成本）+ 健康事实；不是排名。
- **房间**：少量有名常驻成员 + 义务；成员身份不匿名复用。
- **租约**：角色、范围、预算、证据；干完退休，成员事实留下。
- **消息**：派发 / @ 按义务；旁路提问走有界的 `call_agent`，进私有线程并留痕；不做自由聊天总线。
- **验收**：证据账本；人只事后否决。
- **调度**：沉到引擎；房间不持有回合和时钟，也就是 G+。

### 做 / 砍 / 重想

- **做**：能力声明、角色租约、会话续跑、证据账本。这四样越往后越值钱。
- **砍**：成员池、自动入房、能力分、质量分、无义务的自由互叫；把“多 agent”当卖点。
- **重想**：不是“怎么控制多个 agent”，是“怎么让用户不用想 agent 也能把事办成”。

判断标准只有一句：**agent 强十倍，这个功能还成立吗？** 成立的留下；不成立的，都是发动机，不该上仪表盘。多 agent 是发动机，不是仪表盘；房间越薄，产品越像产品，越不像控制台。

## 状态（计划）：路线图（2026-12-04）

**当前位置**：合同优先的轮次基底已落地（只追加事实、合同版本、义务、持久队列、交付追溯），真实房的 rewind 义务链已验证。2026-12-04 修复后的 10 间真实交付基线 **9/10**（rescues 0、空转 0、p50 149 秒、rework 2），本窗退出条件达到；唯一失败是验收员抓到外部尺子覆盖不到的契约缺口后，房间正确地停下等人拍板。产品面收口也已走到可检验的一步：侧栏每行一个可见状态词、交付岛带主产物、一屏只推一张决定卡、归档默认折叠；产品负责人只看首屏 30 秒，能说清房间在做什么、要不要他、交付了什么（记录见本文「验收与真实运行」）。下一阶段进入 7–12 周的合同深化：同类任务第二次做时合同和检查可复用、返工次数下降、合同改版带影响面。合同复用已有完整对照：5 个 case 各自在同一仓库跑两遍，第二遍从已批准记忆里沿用上一版合同（自检恢复、slice-sheet、verify-catch 的大部分条款逐字一致），10 次运行全部交付、0 返工；返工下降在这组题上测不到（两遍都没有返工）。已补两道会返工的题：`unicode-slug` 校准触发过一次验收退回（兼容字符被转写而不是删掉），`report-numbers` 用退款负数、重复 id 和精确金额设陷阱；但三组两遍对照的第一遍仍是 0 返工，下降还缺“第一遍已经返工”的样本。合同改版的影响面（改了几处、影响第几步、几条旧检查作废）已经上交付卡。实验还暴露并修掉四处会让房间停住的问题：覆盖口径矛盾、弱证明签收死路、复核迟到判定被吞掉（验收员第一回合没跑完、平台重发后，新判定被当成旧回合的迟到回复），以及旧返工动作在决策卡打开后仍被派发（队列到点前现在重新核对轮次与阶段状态）。方案三次不过时，房间现在出「方案没通过」卡：原因用普通人的话说，主动作按谁能改来定。记录见本文「验收与真实运行」。

| 窗口 | 目标 | 退出条件 |
| --- | --- | --- |
| 0–2 周 | 真实交付基线 | 10 间真实房至少 8 间不需要人工救；空转房间 0；交付追溯每条要求能点开证据 |
| 3–6 周 | 产品面收口 | 没看过文档的人 30 秒内知道房间在做什么、要不要他做、交付了什么；一屏一个决定 |
| 7–12 周 | 合同深化 | 同类任务第二次做，合同和检查可复用；返工次数下降；合同改版带影响面 |
| 3–6 个月 | 角色与经济性 | 合并规划/执行后首次交付率不降；成本与时延进交付卡和评测；多房间“谁在等我” |
| 6–12 个月 | 事件化扩面与审计 | 任意历史房可完整重放；交付包可独立回答“谁、对哪版合同、用什么证据、判了什么” |

排序原则：真实房证据优先于单测绿；先删后加；合同是产品；每个阶段都有退出条件，不靠感觉。

不做：工作流引擎、第四个角色、第二个队列；交付稳定之前不做多机、多用户、插件市场。

判断优秀：真实房首次交付率 ≥ 8/10；交付能沿“合同 → 证据 → 判定”读完；人只做开头那个决定；同类任务第二次更快、更便宜；换引擎、换房型、下个任务不需要再讲一遍规则。

## 基座当前的能力与缺口（2026-12-02）

这一节是盘点，不是原则；原则在上面「基座在守什么」。

### 现在有的

| 能力 | 入口 / 事实 |
| --- | --- |
| 执行边界 | 沙箱、写边界、出口代理；受控执行 `POST /api/sandbox/run`、`/git`、`/capture`；回合租约 |
| 审批通道 | `POST /api/approvals`；外部动作先问人，答不上就拒绝 |
| 回合事实与回执 | digest（终态、工具数、用量、出网账）、outputTail、沙箱拒绝、`turn.started/completed` |
| 回合活体事实 | `turn.heartbeat`（每 5 秒）：模型请求、工具、最后输出、预算剩余 |
| 结构化停因 | digest 的 `stopDetail`（现在只有 wall 与 `maxMs`；idle/tool 判停已删） |
| 监督面 | worker 自己的事件循环；nudge 接回同一会话，pause 停下当前回合并开人卡；基座不再用 idle/tool 判停 |
| 引擎接入 | discovery、registration、profiles、引擎自检、lastTurn |
| 稳定契约 | 一条 SSE、持久游标、类型化帧（message / runtime / group）、帧校验 |
| 配额 | 进程树、内存、磁盘、单文件；超限整组停并写进回执 |
| 会话与历史 | sessions、groups / messages、cards、attachments、skills、MCP servers |
| 平台执行者 | 受控 git、截图渲染、证明/反例执行；只接受声明根 |
| 专业渲染 | `lodge-render`（resvg）：SVG → PNG，尺寸 / 倍率 / 背景 / 裁剪；HTML 走截图入口（基座内联本地 CSS/图片/字体、可截页底）；成员工具 `render_image` / `compare_images`；路径随健康检查声明，产品写进成员环境 |

### 需要加的（base-rs）

无。

队列长度属于房间自己的投影，不进基座心跳：基座不拥有待派发消息。产品侧的独立监督面与被停先 resume 已落地，见文末「G+」。

### 已删除（2026-12-02）

`work_watch`（目录监听，产品从未消费）、`usage` 表（只写不读）、`meta` 表（无人读写）、`leases` 存储（父租约删掉后只写不读）、父租约 `parentId/covers`、旧入口 `settings.engine`、`Lease` 的范围字段（驱动只用 id）。

### 不属于基座

房间、阶段、角色、验收、派发、证据判定——这些是产品的事。基座只回答“发生了什么、能不能做、预算还剩多少”。

### 语言边界与迁移（2026-12-02）

三处都换 Rust 技术上可行，但不建议现在一起换；它们不是同一层。

| 部分 | 现在 | 全 Rust 可行 | 决定 |
| --- | --- | --- | --- |
| 发现 / 基座事实 | Rust | 已经是 | 留在 `base-rs` |
| 准入规则（谁能进、什么角色、`unknown` 怎么处理） | JS | 可行 | 留在 `shared` / `server/crew` |
| G+ 运行时 | JS 已落地（阶段 1、2），`run-facts` 尚未抽出 | 可行 | 继续 JS dogfood；稳定后只抽纯 reducer / run-facts |

- **基座只报事实**：发现、定位、版本/参数、指纹、注册冒烟/ACP、登录探测、控制面声明、事实存储。它不知道房间、角色和“该不该列”。
- **准入规则是产品策略**：放 `shared` / `server/crew`，不塞进 `base-rs`；否则薄基座会开始知道房间。
- **G+ 的 JS 形态已落地（阶段 1、2）**：先继续在真实房间 dogfood；契约稳定、瓶颈实测成立后再 port。
- **性能不是理由**：房间慢在模型回合，不在 Node；Rust 不会缩短一次模型调用。
- **真要全 Rust**：只在“单一二进制 / 团队 Rust-first / G+ 设计已冻结 / 实测 reducer、run-facts 是瓶颈”同时成立时做；分阶段先抽纯状态机，房间规则、提示词、验收和 UI 契约留在产品层。

一句话：**基座留 Rust，准入规则留产品层，G+ 先用 JS 跑实；稳定后只把纯 reducer / run-facts 抽 Rust。**

## 已知的补丁与根修（2026-12-05）

这不是新计划，是把仍在用补丁顶着的几处写下来，免得下一位把它们当成已解决。按“随系统发展会爆”的概率排序；有方案的写方案，没到点的写触发条件。已经在别处写了细节的，只指过去，不重复。

这张表在 2026-12-05 收口后基本清空：1–6 已根修，#7 只剩测量策略；之后投递/队列和回合采集两轮结构收口补成 8/9。现在没有已知的产品代码补丁，唯一刻意保留的是 3b 的触发条件。

| # | 问题 | 现在是补丁 | 根修 | 触发 / 顺序 |
| --- | --- | --- | --- | --- |
| 1 | 平台消息投递 | 人的消息有 409→待发→重投；系统消息各自 `catch` | 系统消息接进同一 outbox，按 intent 声明能不能丢 | 已落地 2026-12-05；见「投递」节 |
| 2 | 存活判据 | 三只钟：idle 60 秒、心跳 nudge/pause、评测 quiet 180 秒 | 等待开始时写一条 wait 事实，预期事件到达时清掉 | 已落地 2026-12-05；见下 |
| 3 | 控制面状态写入 | 转移门只拦动作，75 处 `updateRound` 仍直接写 | 命令层 → 事件 → 唯一 reducer；快照带 `applied_seq` | 已落地：全部轮次写入走命令层；复核、计划、交付、暂停等域事件已拆；运行面内存标记按现有路径重建 |
| 4 | 复核状态在内存 | `createReviewSession` 是内存对象，重启后为空 | 跟 reducer 一起迁成事实投影，不单独再打补丁 | 已落地 2026-12-05（检查点 + 重启恢复）；语义事件随后拆 |
| 5 | 能力事实有两份 | `engine.js` 静态表写 `resume: false`；画像没有版本 | 能力只读基座快照；画像带版本，旧画像按未知重探 | 已落地 2026-12-05；见下 |
| 6 | 基座资源回收 | 靠 bot 描述、群名和路径猜“这是 Lodge 的” | 资源带实例归属（lease / owner），只回收本实例确认死亡的资源 | 已落地 2026-12-05；见下 |
| 7 | 评测器的判停 | 并行失败后退回串行；用 quiet 猜停住 | #1/#2 修完后，并行重回正式测量 | 并行已回归评测；基线仍串行，属测量策略 |
| 8 | 投递/队列契约不完整 | 系统消息、死信、租约、跨房型路由各自补一段 | outbox、可见性、`lease_token`、`sendId` 收据、dedupe 生命周期、聊天队列项权威 | 已落地 2026-12-05；见「系统消息可见性与队列租约」 |
| 9 | 回合采集策略在流程里 | `captureTurnBody` 450 行，命运分支和副作用混在一起，dedupe 靠内存集合 | 纯 `reduceTurnFate` 规则表 + effect 执行器 + attempt/captured 标记 | Phase 1–3a 已落地；3b 触发条件见下 |

### 3b 的触发条件（回合采集自动补跑）

3a 现在的行为是：入口先领 `turn:<id>`，全部效果落定后才写 `turn:captured:<id>`；重放时只有 attempt、没有 captured，只写一次 `turn.capture_incomplete` 和一句可见的“待处理”，**不自动重放半套效果**。3b 才会自动补齐。

**触发（任一出现再做，不提前做）：**

- 真实房或评测里第一次出现 `turn.capture_incomplete`；
- 一次重复或缺失证据被追到回合采集中途；
- 回合处理变成多进程/异步 worker，或新增第三种引擎协议。

**前置幂等（缺一不做）：**

- `settle` / `integrate` 的成员事件按 `turnId` 幂等，重放不重复写 `stage.member_failed` / `stage.member_done`；
- 规划师动作有“已处理”标记，补跑不重复发催问/决定；
- 结果管道的 evidence、`turn.completed`、`markResultReady`、progress 都有 claim；
- 有一套崩溃注入测试（在每个 effect 后杀进程）和真实房回归，证明只补缺失、不补第二份。

**替代方案**：3b-lite——只给加法/重复类效果补 claim，自动补跑只覆盖“还没进 planner/result”的回合。代价是覆盖不全，收益是风险小。没有更好的设计能同时做到覆盖完整和零重复；完整 3b 必须以上面的幂等为前提。

### wait 事实（#2，已落地 2026-12-05）

等待事实写在 `workRound.waits`：`{ key, kind, owner, stage, expectedEvent, since, deadline }`。发起方负责写（复核请求、派工），预期事件到达时清掉；人卡（决策/问题/审批）本身就是等待事实，不再写第二份。`currentWaitOf(room)` 只回答一个等待：先人卡，再取最早到期的平台等待；对外房间状态带 `wait`，评测和界面读同一份。停住从“安静了”变成“等的事件没来”。

- 复核：请求送出时按验收员各开一条，预期 `review.verdict`；判定到达、复核作废或轮次收口时清掉。
- 派发：任务送出时按执行官各开一条，预期 `work.submitted`；交回结果或轮次收口时清掉。阶段已不在 active 的旧等待不参与判断。
- 到期：`checkIdle` 每秒扫描一次，写一条 `wait.overdue` 事实和一句“还在等X；已经超过 N 分钟”，同一条只报一次；不自动停、不自动重试。
- 期限只是“把停住说出来”的界，比一个回合预算（30 分钟）宽，当前 45 分钟；不是新的存活判据。
- 只有 `active` 的房间有等待；停下、暂停、已完成的房间由人卡（`needsYou`）说，不背一个不会到期的等待。
- 评测：quiet 计时退成兜底；停住时读 `room.wait`，报告写“在等什么”，不再只写“安静了 180 秒”。
- 替代方案是按子系统各自计时；代价是每加一种等待就多一只钟，且永远说不清停在哪一步。这里没有更好的设计。

### 复核状态（#4，已落地 2026-12-05）

复核会话每次变化都写一份检查点事实 `review.synced`，落在 `workRound.review`：谁在看、看的是哪份证据、完整的请求事实（验收口径、证明结果、证据、交接）、催问计数、票数、过期与收口原因、迟到集合。重启后 `createReviewCoordinator` 从这份投影恢复会话，迟到的判定仍能按原请求判——不再只活在内存里。同步点：发起/收口/放下/催问/判定计数；检查点走 `rounds/command.js`，和快照同事务。

复核域的语义事件已落：`review.requested`、`review.claims_missing`（催补认领）、`review.timeout`（过期）、`review.passed`、`review.cancelled`、`verdict.recorded`；`review.synced` 只负责重启恢复。旁白待发标记、集成队列和定时器仍在内存，重启后按现有路径重建。

### 系统消息可见性与队列租约（2026-12-05）

- **可见性在写入时声明，不在渲染时猜。** `systemNotice` 默认进主时间线；只有明确的后台账本消息才传 `show: false`。原来按文案关键词判断的 `NEEDS_USER` 规则已删：它会把“继续没成功”“停止没成功，再试一次”“没能叫规划师收尾；这一步仍等你确认”这类用户动作失败判成静默。直接 `appendMessage(kind: 'system')` 仍只进账本；死信、投递没送到、复核重发失败、规划师没交决定、读不到工作副本这些已改走 `systemNotice`。
- **队列每次领取带租约 token。** `completeWork` / `failWork` / `deferWork` 必须带当前 token，晚到的旧处理器改不动新一次尝试；`reclaimWork` 用 `UPDATE … RETURNING` 原子地把到期死信标成 failed；效果队列和工作室的乐观当场执行也先按 id 领取（不消耗重试预算），没有绕过租约的直接完成。
- **调度器先占房再做 await。** 两拍 `tick` 交错时，同一间房仍然只有一个 worker；占不到活就立刻释放。
- **系统投递是跨房型的。** `member.deliver` 由 `live.handleWork` 统一重投，走房型已有的 `sendToMember`；工作室和聊天室都不各写一份。放进某一个房型，换房型就会重试到死信。房间还没接上时先推迟（5 秒），不在 attach 之前把消息重试成死信。
- **`sendId` 在基座是真幂等键（2026-12-05）。** 基座按 `(group, sendId)` 落 `send_receipts`：running / completed 的重投返回同一份受理，不再起第二个回合；failed / stopped / incomplete / expired 不挡下一次尝试，续接失败后仍可用同一 `sendId` 重跑。系统消息投递在入队时生成一次 `sendId`，`member.deliver` 的每次重投都用同一个；调用方显式给的优先。
- **死信不占 dedupe 位。** 工作项变成 failed 时清掉 `dedupeKey`；pending / leased / done 仍然挡重复。否则一条 `email.send` 或 `studio.dispatch` 重试到死信后，同一意图再也排不上，人按“可以再发一次”操作却什么都不会发生。
- **聊天室的持久队列项是“这一轮要跑”的事实。** 入队和 `chat.running` 是两笔写，进程可能在中间退出；`handleWork` 看到同一 round、未收尾、未被叫停的项就 `start(resume)`，不会因为 running 还没落库把这一轮丢掉。旧轮次的残留项和用户叫停的一轮仍然丢弃。

### 能力事实只有一份（#5，已落地 2026-12-05）

静态能力表里的 `resume: false` 已删：续跑只由画像的 `resume` / `resumeArgs` 声明，能力事实只从基座快照读。自动注册写画像时盖 `schemaVersion`；加载用户画像时版本不符就跳过，不按默认值猜。内置画像也带版本。

版本过旧的用户画像不静默消失：发现层把 `~/.lodge/agents` 里版本不符的画像列成 `unsupported`，原因写“附带的设置是旧版本，重新接入一次就能用”，并带上已知入口；设置里的「接入」按这个入口重探一次、写回当前版本。重新接入之前它不会被当成可用引擎，也不会被选进房间。

- 能力只从基座快照读，适配层不再维护第二张表。
- 画像带 `schemaVersion`；升级后重新探一次，旧画像列成 `unsupported`（不参与选人），不按默认值猜。
- 发现名单（`KNOWN_AGENTS`）与画像注册表只留一个真相：画像优先，名单只补没有画像的已装 Agent。

### 基座资源归属（#6，已落地 2026-12-05）

实例身份由数据目录的规范路径派生（`crew/instance-id.js`，同目录重启和清空 `.data` 都不变，换目录就是另一份实例）。创建 bot/群时带 `lodge.instance`；启动回收只删本实例盖过章、且当前房间没有引用的资源，其他实例盖章的一律不碰。无归属的旧资源不再猜，只有 `LODGE_CLEAR_BASE_ON_FRESH=1`（或 `gc:base --apply --force`）时才按旧规则清一次。名字、描述和路径只用于展示，不再用于判定归属。

### 评测的判停（#7）

`--parallel` 从 8/10 掉到 7/10、出现静默停住后，我们把并行降成冒烟、基线保持串行。这是把产品问题变成了测量约束：两间房同时跑就出现的 409，正是用户会遇到的。#1/#2 修完后，并行重新成为正式测量，quiet 只做兜底。

**不是补丁的地方**：房间作为唯一真相、事件日志与投影、一引擎一画像、协议驱动、沙箱契约、转移门本身——这些是刻意的结构。它们周围的写入、投递和回合采收集已按 #1/#2/#3/#8/#9 收口；剩下只有 3b 的自动补跑，按上面的触发条件再做。
