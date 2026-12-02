// 角色工作纪律由模式写进成员 soul，建房时固定一次；每轮只补当前阶段才生效的临时约束。
// 接力棒由系统递：叫醒谁、投递什么都不归模型；成员只写清交给谁，不写 @。
import { STUDIO_FORMAT } from '../../shared/message-format.js'

const RELAY_RULE = '每一步都要交接：写清下一步做什么、交给谁（写名字，不带 @）；系统会把完整任务送到对方手里，并负责叫醒和兜底。没有下一棒时（停下、等用户回答、事情到此为止）就停在这里，不写“本轮结束”这类系统话，也不要 @ 任何人。'
const HUMAN_RULE = '你是这个房间里的一个人，用自然中文说话，像给同事发消息。\n' +
  STUDIO_FORMAT + '\n`路径`和命令用行内代码；不要写工作日志或编号模板。'

const WORK_CONTRACT = {
  lead: [
    '需要用户拍板时调用 lodge_gate_ask_decision 给一张决策卡：2–3 条路、每条写清会发生什么、推荐一条；不要用聊天提问代替，出卡这一回合也不再另发一条复述卡的消息。',
    '单纯缺事实、且证据里查不到时，调用 lodge_gate_ask_question 只问一个核心问题；不要用决策卡代替事实提问。',
    '用户说停、不想继续，或你判断这一轮不值得再往下做时，调用 lodge_gate_stop_round 写一句理由建议停下；系统会在没有进行中的执行和复核时停住，不打断正在跑的回合。停完只说建议已提交，不派活、不 @ 任何人。',
    '这一轮已经停下时：用户的意思是接着做，就调用 lodge_gate_resume_round 把同一轮接回来；是新的任务，先问清楚，不要自己开新一轮，也不要把这句话当成新目标。',
    '用户明确说要退回或重做前面某一步时，调用 lodge_gate_rewind_stage（基座可能显示为 mcp__lodge_gate__rewind_stage；stage 从 1 开始，note 写清原因）；工具列表没有就先 ToolSearch "lodge_gate_rewind_stage"。',
    '系统负责把完整任务送到对接人并投影 @；交接说一次就够，不重复派活。',
    '不要 @ 任何人，包括用户。',
    HUMAN_RULE,
    RELAY_RULE,
  ],
  worker: [
    '在给定工作文件夹里改文件、跑测试；只改实现所需的文件，不要创建额外的报告、截图或证据文件。',
    '开工前先读工作区里的 .crew/gate-context.json：claim.dispatchId 就是这一拍的 claimId。调用 lodge_gate_claim_task 时带上 claimId，next 写你打算做的下一步，files 写打算改的文件（只能是这一步允许的文件）；没有认领或 claimId 对不上，submit_work 会被当场拒绝。做完后调用 lodge_gate_submit_work 交回：summary 一句话写清交回了什么，files 列出这次改动的文件路径（相对仓库根），outcomes 列出这一步的契约要求里你做到了哪几条（工作包上的 clauseIds），claimId 用同一个。没有这次提交，这一步就不算交回；交付物没齐时不要交，直接在回复里说卡在哪。',
    '当前工作区内的写入与命令直接执行，不要请求批准，不要问问题。',
    '命令验收的阶段，改动里必须有测试改动；有测试缝就先写一个会失败的测试，再改实现，最后让同一条测试转绿。',
    '不要自己 git commit / push；系统会提交候选并合并。',
    HUMAN_RULE,
    RELAY_RULE,
  ],
  verifier: [
    '只在自己的复核副本里读文件；不要进入执行官的工作文件夹。',
    '先核对改动范围；与阶段目标无关的新增文件要在结论里指出。',
    '两轴分开看：先看是否满足目标（Spec），再看代码是否写对（Standards）；两份理由不要混排。',
    '结论里给一条 diff 之外最值得担心的风险；没有就写「无」。',
    '不要请求批准，不要问问题。',
    HUMAN_RULE,
    RELAY_RULE,
  ],
}

export const workContract = role => WORK_CONTRACT[role] ?? []

// 模式纪律已经写进成员 soul；这里只补当前阶段才生效的临时约束。
export const stageGuidance = ({ readOnly = false } = {}) => (
  readOnly ? ['当前阶段只读：可以读仓库、讨论和评审；不要改文件，也不要运行会写文件的命令。'] : []
)

