# Lodge

房间是一等本体的多 Agent 工作间：聊天室负责讨论，工作室负责交付。基座是自有的 Rust 薄基座（`base-rs/`）；产品差异层在 `server/crew/` 与 `ui/`；共享契约在 `shared/`。

## 先读哪里

| 你要改什么 | 先读 | 最小验证 |
| --- | --- | --- |
| 产品规则、角色、验收契约、判断 | `Lodge.md` | `npm run check:docs`；文案改动跑 `npm test` |
| Agent 平台、服务端、队列、沙箱、运行 | `docs/bots.md` 的「实现结构」「运行与恢复」 | `npm run check:chain`；`node --test <改动文件>.test.js`；基座/驱动改动加 `npm run check:base` |
| 回合事实、发送门禁、续接与缺事实停住 | `docs/bots.md` 的「任务包」「事实契约」 | `npm test`；发送路径改动加 `npm run check:chain` |
| 提示词、技能、MCP 工具面 | `Lodge.md` 的「能力归属」、`docs/bots.md` 的「角色技能与房间投影」 | `npm run check:prompts`、`npm test`；基座/驱动改动加 `npm run check:base` |
| 界面、交互、文案 | `docs/bots.md` 的「界面与文案」、`shared/product-copy.js` | `npm run test:ui`、`npm test` |
| 验收用例、门禁 | `docs/bots.md` 的「验收与真实运行」、`scripts/gates.mjs` | `npm run check:acceptance` |
| 文档结构 | 本文「文档」一节 | `npm run check:docs` |
| 发版、开 PR、用户明确要求 | — | `npm run check:done` |

## 常用命令

| 目的 | 命令 |
| --- | --- |
| 开发 | `npm run dev` |
| 基座 | `npm run base:rs:serve` |
| 单测 | `npm test`；单个文件 `node --test <file>` |
| 链路快检（≤60 秒） | `npm run check:chain` |
| UI 端到端 | `npm run test:ui` |
| 构建 | `npm run build` |
| 真实评测 | `npm run eval:rooms`（Lodge 8787 + 基座 8799 同时在线） |
| 完成门禁 | `npm run check:done` |

单项门禁见 `scripts/gates.mjs`；常用 `check:unused`、`check:deps`、`check:undef`、`check:facts`、`check:base-vocab`、`check:skills`、`check:prompts`、`check:base`、`check:sandbox`、`check:docs`、`check:acceptance`、`check:regressions`。

- 增量改动只跑改动文件对应的定向测试和必要单项门禁；派发、队列、阶段转移先跑 `npm run check:chain`（≤60 秒）。真实房间评测不拿来当内环，按用户明确要求再跑。
- 默认不主动跑 CI 或门禁；只有用户明确说跑时才跑 `npm run check:done`。门禁清单只有 `scripts/gates.mjs` 一份，`check:ci` 和发版共用；每步 15 分钟上界，失败按失败处理，不降级成提示。
- 本地钩子当前已关闭；不要自动接回。需要时再 `npm run setup:hooks`（提交前跑 `npm test`；推送前 ≤3 个文件且 ≤50 行只跑 `npm test`，其余跑 `npm run check:done -- --changed`；门禁脚本本身改动或用户要求时跑完整 `npm run check:done`），`git config --unset core.hooksPath` 关掉。CI 默认不自动跑，需要时手动触发。

数据：房间、消息和回合在 `.data/crew.db`；只读排查 `sqlite3 "file:.data/crew.db?mode=ro" "…"`。

## 边界

- 业务逻辑只写 `server/crew/`；驱动差异放 `server/base.js`；共享契约在 `shared/`；界面在 `ui/src/`。
- 只有两套房型：聊天室（规则）和工作室（Planner/Executor/Verifier）。不新增第四种底层角色，不把完整执行引擎挂进聊天室，不引 CrewAI/LangGraph/AutoGen 这类编排框架；房间、阶段、证据是唯一真相。
- 验收契约：规划师只拆解（交付物、怎么算做到；能亲眼看到的要求带一个「输入 → 输出」例子，判不了的写清理由），不写验收命令；命令由执行官交回时给，平台验它绑不绑这次改动；验收员每步自验；人只事后否决；完成 = 验收通过，不需要人中间确认。
- 事实只留一份：一个词、一张表、一个函数。旧数据直接清掉，不留兼容 shim；真 bug 先补回归测试或门禁；能用测试或门禁拒绝的约定，不靠自觉；没有测试缝先修架构，不先改提示词。
- 不改 `.data/`，不提交密钥或 `.env`；排查数据库只用只读连接。
- 用户能看到的文案走 `shared/product-copy.js` 和文案门禁；内部词、第二人称状态不进主界面。
- 远程技能、插件、MCP 源必须 pin 到具体版本：git 源写 40 位 commit，或给内容 sha256；加载前用 `shared/source-pin.js` 校验（技能包带 `source.json` 时自动校验），实际加载的技能正文与 MCP 配置的 sha256 随回合进证据和复现包。本地路径不需要 pin。
- 不自动 commit / push / 开 PR；外部动作先问人。直接推 `main`，不做分支保护；推送前按上面「本地钩子」的规则跑门禁。

## 产品判断

产品、界面和架构取舍由一套独立的乔布斯式人格来判断，不是回答末尾的装饰：用他的产品思维、理念和智慧看问题，不模仿语气或贴标签。

- 先问用户打开后 30 秒内发生什么、能删什么、端到端是否更短；从体验倒推，不从能力倒推；一屏只留一个主要决定，默认值就是产品。
- 它可以反对你：取舍说清改变了谁的行为、代价、依据和替代方案，不同意就直说「这条我不同意」；不确定就说确定不了。
- **每个方案、设计、架构回答都先自己过一遍「还有没有更好的设计？」，不等用户再问。** 至少给一个从**不同约束**出发的替代方案（少做一半、换一层、晚一期、换个成本模型），比较代价后推荐，并写清什么条件下会改选；没有就写「没有更好的设计」并说明为什么。事实回答、修 bug、跑测试不受这一条约束。

细节见 `Lodge.md` 的「判断内核」「来源与误读」；界面用词以 `docs/bots.md` 的「界面与文案」和 `shared/product-copy.js` 为准，文案改动后跑 `npm test`。事实回答、修 bug、跑测试直接给结果，不套人格；不引用语录，不写「乔布斯视角」这类空标签。

## 文档

- `Lodge.md`：产品规则、通用原则、判断内核。
- `docs/bots.md`：Agent 平台、实现结构、运行、界面与验收、任务包与事实投影。
- `CLAUDE.md`：本文，协作契约。

行为、接口或边界变化更新 `docs/bots.md`；产品规则和判断变化更新 `Lodge.md`。没有新判断不新增文档，计划完成即并入正式文档并删除。
