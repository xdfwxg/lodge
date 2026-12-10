# 真实运行记录

只记自动测试覆盖不到、实际跑过的路径。自动能力以 `npm test`、`npm run test:ui` 和 `docs/bots.md` 为准。

## 2026-12-10 · 事实契约落地后的全量评测

- 环境：Lodge `http://127.0.0.1:8787`，基座 `http://127.0.0.1:8799`；沙箱 on；引擎 pi / codex / claude。本机 `claude` CLI 走 DeepSeek anthropic 端点（`api.deepseek.com/anthropic`，`deepseek-v4-pro`）；界面标签不等于真实厂商。
- 自动：`npm test` 3120 通过；`check:chain`（155 条）、`check:docs`、`check:facts`、`check:unused` 通过。评测在最新工作树上重启服务后跑，工作树改动当时未提交。
- 房间评测：`npm run eval:rooms -- --validate` 九题独立尺子全 ok；全量 `npm run eval:rooms -- --parallel 2` **8/9 通过**，p50 235,148ms / p95 1,204,135ms，返工 3 次（涉及 2/9 次运行），人工救 0、空转 0、停在卡上 0，成本未报告（9 次运行都没有用量）。
  - 失败 `bird-polish`：验收员判退回，指出候选提交（HEAD）是干净的，但工作区有未提交改动，`assets/bird-fixed.svg` 相对 HEAD 两处改动让 c1/c3 变红。根因已查到：验收员自己上一回合用 `sed` 改过复核副本、没有恢复，平台催它再判时没有重置副本，下一回合就把自己留下的改动当成交付判了。已改为每次叫验收员之前把副本重置到这一拍的候选提交（`review.copy_refresh_failed` 记失败事实，不因此作废复核）。复跑一次又在规划阶段停住：规划师选了看不了图的 `pi`；已把每台引擎的看图能力写进规划师的引擎清单。
  - `bird-polish` 修复后复验（2026-12-10）：第一张验收票在复核开始后 28s 判通过，第二张验收员仍在逐条复跑渲染/反例/原图哈希时，20 分钟评测上限到点，房间被暂停并记为 not-delivered；30 分钟上限的复跑被会话/应用停止，没有最终结果。时间账：执行官单回合约 960s、70,166 输入 / 77,789 输出 token；规划约 17s。任务包完整（完整目标、o1–o4 及例子、认领文件、基线、渲染与看图能力、proof 形状），慢在输出量和复核深度，不是缺事实。
  - `report-numbers` 2 次返工后通过（651s），`verify-catch` 132s 通过；全量结果里没有因缺事实停住的房间。
- 定向（全量前，同一轮改动）：`--case report-numbers,verify-catch,bird-polish` 1/3；`verify-catch` 通过；`bird-polish` 退回后重做未交回；`report-numbers` 的验收员撞 5 分钟墙后平台自动重试，20 分钟评测上限到点。全量重跑时同一题通过。
- 清理：13 间“评测 · …”房间全部 archive → delete；只留用户房间 `room-lodge`。

## 2026-12-09 · 返工链路与全量 dogfood

- 环境：Lodge `http://127.0.0.1:8787`，基座 `http://127.0.0.1:8799`；沙箱 on；引擎 pi / codex / claude。本机 `claude` CLI 走 DeepSeek anthropic 端点（`api.deepseek.com/anthropic`，`deepseek-v4-pro`）；界面标签不等于真实厂商。
- 自动：`npm test` 3020 通过；`npm run test:ui` 49 通过、1 跳过；`npm run check:chain` 约 150 条、0.4 秒；`check:docs`、`check:acceptance`（49 条）、`check:regressions`、`check:prompts`、`check:unused`、`check:undef`、`check:base` 通过。
- 设计收敛（2026-12-09）：派发命令收成 `rooms/studio/command.js` 的单一信封；所有入口先写 `studio.dispatch`，由 `queueStudioEffect` 入队、`handleWork`/`runDispatch` 统一过门和执行；内联队列和外部动作不再各写一套 append/claim/门。直接 `live.startStage/reworkStage/retryMember` 只留在无队列的测试回退，`check:chain` 拦住新的直接调用。真实房间长跑不再作为内环，改用 `check:chain`。
- 房间评测：`npm run eval:rooms -- --validate` 九题独立尺子全 ok。`bird-polish` 真实运行 PASS：1 次返工，792,715ms，verdict pass，delivered；7 个回合，输入 112,757 / 输出 90,407 tokens，成本未报告。过程是验收员退回 c4（缺“与原图内容对比”的可机验检查）→ 平台把退回理由随交接发给执行官（提示词原文是“验收员说上一轮结果不对”，不是规划师或人）→ 执行官补上读 `assets/bird.png` 的测试 → 验收通过。规划师在退回后没有额外开口，没有出现“投递失败 → 唤醒规划师 → 更忙”的循环。
- 规划评测：`npm run eval:planning-probe` 0/3（2 份契约，1 份未提交）。不是链路卡死：一份目标让规划师开了“存改写前还是改写后”的决策卡；另外两份把“不新增依赖 / 不联网 / 不改 package.json / 不新建文件”只写进了交付条款，没有写进边界。`eval:planning` 脚本不存在，实际脚本是 `eval:planning-probe`。
- 聊天评测：`npm run eval:chat` PASS（模型回答，工具调用 0 次）；旧记录里的 `room.seatBots` 失败没有复现。
- 图工具真实房间（2026-12-09）：`room-89069e31`（仓库在系统临时目录）完整交付：worker 调 `render_image` 生成 render.png（200×120、2083 字节、sha256 1e48c78…），verifier PASS，房间 completed。`room-51afd16e`（仓库在 `/tmp`）候选提交成功、证据落库，验证了源仓库根修复；平台随后要求补 proof，未等它走完就清理。
- 图工具最小真实房间（2026-12-09）：`room-1a51a1e1`（`/tmp` 仓库）worker 调 `render_image` 生成 `render.png`（200×120、2083 字节），候选提交和证据落库；平台催补交后，补交回合被收下并发起复核（此前会被当作旧回合丢掉）。复核认为三条证明命令没跑绿，房间进入返工；图工具本身已成功。
- 补交加固（2026-12-09）：催补交收进 `runtime/review/supplement.js`，先写事实再投递、按送达收窄、收下即清；补交回合没交回时落 `proof-supplement` 停因并亮“补交时没有交回检查”的卡；门禁锁定“只有 supplement 模块写事实、只有 review/request 发催补交文案并调用模块”。
- 链路归属（2026-12-09）：`room.blocked` 收进 `rooms/studio/block.js` 的 `blockedOf`/`blockedEventOf`，门禁禁止裸写对象或事件；阶段状态、复核检查点、等待事件和单形状房间字段各有 owner 测试；`obligations.claimsOf` 重命名为 `actingClaimOf`，`runtime/planner-decision.js` 重命名为 `planner-routing.js`，`room-types/studio.validateRoster` 重命名为 `validateStudioRoster`；同名不同义的概念不再共用一个名字。
- 现场问题（已修，2026-12-09）：`/tmp` 仓库的 worktree 候选提交报 `Operation not permitted`；原因是 git 元数据在源仓库 `.git/worktrees`，候选提交只声明了工作副本根。修法：`submit`、复核补丁、阶段 reset 同时声明源仓库根。git 测试覆盖了这次声明。
- 现场问题（已修，2026-12-09）：执行官回合里 `render_image` 三次返回 `fetch failed`，验收员改用本地 `resvg`。原因是 gate MCP 进程随引擎在回合沙箱里，沙箱只放行 URL 型 MCP 和审批端口；stdio 的 `lodge_gate` 没有基座端口，回环 fetch 被拒。修法：基座给平台自己的 MCP 进程加 `LODGE_IN_TURN_SANDBOX=1`；gate 回连失败时用同一沙箱里的 `.lodge/bin/lodge-render` 副本执行 `render_image` / `compare_images`，没有这个标记绝不本地执行。基座端口没有放进沙箱。单测通过（gate 渲染 + 基座标记），下一次真实房间运行复核。
- 清理：规划探针房间已 stop / archive / delete；bird 评测房间由脚本收口；没有动用户房间。

## 2026-12-09 · 清空数据后的全量 dogfood

- 环境：Lodge `http://127.0.0.1:8787`，基座 `http://127.0.0.1:8799`；沙箱 on；引擎 pi / codex / claude。本机 `claude` CLI 走 DeepSeek anthropic 端点（`api.deepseek.com/anthropic`，`deepseek-v4-pro`）；界面标签不等于真实厂商。
- 清场：先停 Lodge/基座，`npm run data:reset -- --workspaces`；DB 备份到 `.data/backups/crew-1796814009730-pre-reset.db`，工作区归档到 `.data/backups/workspaces-1796814009730`，`CrewWorkspaces` / `CrewWorktrees` 清空后重启。
- 自动：`npm test` 3073 通过；`npm run test:ui` 49 通过、1 跳过；`check:docs`、`check:acceptance`（49 条）、`check:regressions` 通过。
- 房间评测：`npm run eval:rooms -- --validate` 九题独立尺子全 ok；正式跑 `npm run eval:rooms -- --keep` **7/9 通过**，p50 185,480ms、p95 1,202,067ms，返工 4 次、涉及 2/9 次运行，人工救 0、空转 0、停在卡上 1 次，成本未报告（9 次运行都没有用量）。
  - 失败 `bird-polish`：规划师开了「要不要上色」的决策卡，房间停在等人，没有交付 `assets/bird-fixed.svg`。不是链路 stall，是自主决策问题。
  - 失败 `self-check-recovery`：外部 6 条规则全过，但验收员按契约例子判退回并用了 3 次返工；契约里 `collapse-dash` 的 `a!!!b → a-b` 与 `strip-other` 的“除字母数字`-`和中文外删除”互斥。房间停在返工预算上，不是执行失败。
- 规划评测：`npm run eval:planning-probe` **3/3** 契约提交、隐藏要求全接住；p50 13,228ms / p95 15,851ms，成本未报告。`eval:planning` 脚本不存在，实际脚本是 `eval:planning-probe`。
- 聊天评测：`npm run eval:chat` PASS（模型回答，工具调用 0 次）；旧记录里的 `room.seatBots` 失败没有复现。
- 清理：12 间评测/探针房全部 stop → archive → delete；残留的 3 个空 worktree 目录已删；Lodge 房间未动。
