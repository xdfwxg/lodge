import { handoffBriefGoalText } from '../../../../shared/handoff-brief.js'
import { defaultModelOf } from '../../../../shared/engine-readiness.js'

const briefSection = handoffBrief => {
  const text = handoffBriefGoalText(handoffBrief)
  return text === '' ? '' : `\n交接简报：\n${text}`
}

// engine 和 model 要分开写：模型 id 自己可能带斜杠（deepseek/deepseek-flash），
// 写成 engine/model 的串会被拆错，规划师会把厂商名填进 engine。所以箭头分开、并说清别拆。
export const engineOptionsLine = engines => {
  const list = (Array.isArray(engines) ? engines : [])
    .filter(item => item?.available !== false && (
      defaultModelOf(item) !== '' || item?.models?.source === 'cli'
    ))
  if (list.length === 0) return ''
  const options = list
    .map(item => {
      const model = defaultModelOf(item)
      return model !== '' ? `${item.id} → ${model}` : `${item.id} → （model 留空，用 CLI 自己的模型）`
    })
    .join('；')
  return `可用引擎（engine）与默认模型（model）：${options}。engine 只填箭头左边那一项；model 填箭头右边整串，带斜杠也照抄，不要拆开。不确定就留空 model（用这台引擎的默认模型），不要写厂商名或别的模型名——这台机器上没有的名字会被退回。`
}

export const alignmentPrompt = (goal, handoffBrief = null, engines = [], suite = []) => [
  `目标：${goal}${briefSection(handoffBrief)}`,
  engineOptionsLine(engines),
  // 项目套件是上一轮真正绑定改动的检查；已经在当前版本上跑过，先看结果再决定沿用。
  ...(Array.isArray(suite) && suite.length > 0
    ? [
      '这个项目已经验证过的检查（已经在当前版本上跑过；目标没要改它们就保留）：',
      ...suite.slice(0, 10).map(item => {
        const label = item.status === 'passed' ? '通过'
          : item.status === 'failed' ? '没通过'
            : item.status === 'timeout' ? '超时'
              : item.status === 'error' ? '跑不起来'
                : ''
        const examples = Array.isArray(item.examples) && item.examples.length > 0
          ? `（例子：${item.examples.map(example => `${example.input} → ${example.expect}`).join('；')}）`
          : ''
        return `- ${label === '' ? '' : `${label} · `}${item.command}${item.statement === '' ? '' : ` — ${item.statement}`}${examples}`
      }),
    ]
    : []),
  '如果目标里有一个只有用户能拍板、且会改变结果的分叉，先调用 lodge_gate_ask_decision 提交决策卡（2–3 条路 + 推荐）；这一回合不要写计划、不要派活、不要 @ 任何人。没有这种分叉再往下走。',
  '你的工作目录就是这次任务的仓库副本，等同仓库根；按它工作，不要问仓库根在哪，也不要因为目录看起来空就停下来。',
  '没有分叉就调用 lodge_gate_submit_plan 提交契约、方案和队伍：契约先写清 1–6 条可观察结果（id、要求、看到什么算做到）以及边界、非目标、关键假设；每个阶段写清交付物（做完会得到什么）、clauseIds（引用契约 id，所有 outcome 都要分配到阶段）、工作包（标题/文件/负责的 clauseIds，每条阶段要求都要落到一个包；包里的文件是这一步**产出**的，只读的输入——原图、检查脚本、数据——写进 plan.inputs，系统不从文字里猜哪是输入）、执行官们（含 engine/model）。每条可观察结果都写 acceptance：能亲眼看到的用 { kind: "evidence", examples: [{ input, expect }, …] }——1 到 4 条，一条走正常路径、其余挑边界（空串、标点、全角、下划线、大小写混合），input 是能原样重跑的命令，expect 是它应得的输出（平台在交付副本里逐条跑、把输出和 expect 比；执行官照它写检查，检查命令由执行官交回时给，你不用猜）；只能人判断的用 { kind: "judgment", why }。done 由契约自动派生，不要再写一份。',
  '行为要变的步骤默认 behavior 是 change：交付的证明必须能在改动前的版本上失败；重构或保持行为不变的步骤写 behavior: preserve。',
  '你负责拆解：顺序、依赖、并行、风险、每一步交付什么，以及每条结果怎么算做到。不写实现步骤，也不猜代码里的命令；能亲眼看到的给一个例子，命令由执行官交回时给，平台验它绑不绑这次改动。',
  '队伍规则：你只写执行官（含 engine/model），engine 只从上面列出的引擎里选；验收员由平台按阶段结构开——普通步骤一位，高风险步骤（并行工作包，或改到依赖清单、锁文件、CI/配置、.env）两位，优先和执行官不同厂商，你不用写，也不用替它选模型；同一阶段的工作包文件不能重叠；有几块独立工作包就开几位执行官（最多 3）；两个包改同一批文件、或互相依赖，就并成一个包、一位执行官；给代码写的测试和那份代码是同一个包（写测试的人要对着实现写）；工作区不能合并时只开一位。这些组队规则是你要自己满足的：方案不合规就自己改一版再提交，不要拿包怎么拆、要几位执行官去问用户。',
  '先在回复里用两三句人话说清为什么这么拆、这次不做什么；不要复述目标，不要贴 JSON。',
  '这一回合只提交方案和队伍：不要 @ 任何人，不要自己派活；平台会校验、开通成员并开始第一步。',
].filter(Boolean).join('\n')

export const directPrompt = (goal, singleMember, handoffBrief = null, engines = []) => [
  `目标：${goal}${briefSection(handoffBrief)}`,
  engineOptionsLine(engines),
  '口径可能影响结果时，先用一句话把你采用的口径写死；不要停下来问用户，也不要 @ 用户。',
  singleMember
    ? '这是单人房间：直接在当前工作区完成，不要等人对齐。'
    : '这个房间没有单独的规划师：直接在当前工作区完成，不要等人对齐。',
].join('\n')
