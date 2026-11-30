import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { engineReady } from '../../../../../shared/engine-readiness.js'
import { executorsNeeded, pathsOf, writesPath } from '../../../../../shared/crew-proposal.js'
import { buildStages } from '../../../room-types/studio.js'
import { workspaceOf } from '../runtime/workspace.js'
import { systemNotice } from '../../../notices.js'
import { leadMemberOf } from '../../../room-members.js'
import { memberDisplayName } from '../../../members/labels.js'
import { verifierPoolIssue } from '../../../../../shared/verifier-pool.js'
import { planVerifierCrew } from './verifier-crew.js'
import { activateStage } from './stage-transitions.js'
import { readVerifierPool } from '../../../verifier-pool.js'
import { COMMAND_BY, commandRefusal } from '../../../../../shared/studio-commands.js'
import { instancesAtNeed } from '../../../instances.js'
import { firstSyntaxErrorOf } from '../../../checks/command-syntax.js'

// 退回是平台在教规划师改：给三次机会再停下来问人。三次都改不对，说明不是措辞问题。
const rejectionLimit = 3

// 目标里点名的文件（带扩展名，或带目录）必须在某个工作包里：包就是写边界，
// 漏掉的文件会在回合结束时被当成越界退回，交付永远差一块。
// 路径词的取法和方案校验共用一份（`shared/crew-proposal.js` 的 `pathsOf`）。
const goalFileOf = value => String(value).trim().replace(/^\.\//, '').replace(/[.,。；;]+$/u, '')
export const goalPathsOf = goal => pathsOf(goal)

// 规划师提交的方案与队伍：先校验策略，再开通成员，最后把阶段接上并派第一步。
// 任何一步失败都不半建：已经开出来的成员撤掉，对齐继续等下一版。
export const createPlanApplier = ({ store, engine, live, emit, memberAdd, memberRemove, sendToMember = null, verifierPool = undefined }) => {
  const applying = new Set()
  const apply = async (roomId, result) => {
  const room = store.readRoom(roomId)
  if (room === null || room.roomType !== 'studio') return
  if (room.workRound?.plan !== null && room.workRound?.plan !== undefined) {
    // 一轮只组一次队。再提交方案不能悄悄丢掉：说清楚它没生效，并告诉规划师改路。
    const recent = (store.readMessages(roomId) ?? []).slice(-20)
    const told = recent.some(message => message?.kind === 'system'
      && String(message.text ?? '').includes('这一轮的方案已经定过'))
    if (told) return
    const text = '这一轮的方案已经定过；新提交的方案没有生效。要改这一步就退回它，或交给人决定重做。'
    const lead = leadMemberOf(room)
    let toldLead = false
    if (lead !== null && typeof sendToMember === 'function') {
      try {
        await sendToMember(
          roomId,
          lead.id,
          '这一轮的方案已经定过，新方案没有生效。要改这一步就调用 rewind 退回，或交给人决定重做；不要再用 submit_plan。',
        )
        toldLead = true
      } catch {}
    }
    store.appendMessage(roomId, {
      kind: 'system',
      text: lead === null || toldLead ? text : `${text}（没能通知规划师，它下一次提交还会撞上同一条规则。）`,
    })
    return
  }
  const reject = async (message) => {
    const current = store.readRoom(roomId) ?? room
    const round = current.workRound ?? {}
    const count = Number(round.planRejections ?? 0) + 1
    store.updateRound(roomId, now => {
      now.planRejections = count
      return { events: [{ type: 'plan.rejected', payload: { count, message } }] }
    })
    const lead = leadMemberOf(current)
    const clean = String(message).replace(/[。．.]+$/u, '')
    if (count < rejectionLimit && lead !== null && typeof sendToMember === 'function') {
      void sendToMember(roomId, lead.id, `队伍或方案还不合规：${clean}。改一版，再用 submit_plan 提交。`).catch(() => {})
      return
    }
    systemNotice({
      store,
      roomId,
      text: `组队没有通过：${clean}。这一轮先停在这里，等你看；你可以直接告诉规划师怎么改，它会再提交一版。`,
    })
    // 话说“等你看”，就要有一个看得见、回得了的入口：问题卡会拦住规划师再提交，
    // 用户回复时解除它并把话送到规划师手里，等于重新给一次组队机会。
    // openQuestion 是轮次字段，只能走 updateRound（用 updateRoom 写会被守卫拒绝）。
    const waiting = store.updateRound(roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = '方案还没通过：告诉规划师怎么改。'
      return { events: [{ type: 'question.asked', payload: { text: current.openQuestion } }] }
    })
    if (waiting !== null) emit?.('room', waiting)
  }

  if (result?.proposal === undefined) {
    await reject(result?.error ?? '方案的格式不对')
    return
  }
  const proposal = result.proposal
  // 契约例子是平台以后要交给基座原样跑的命令：shell 解析不了的那条永远跑不出结果。
  // 门禁工具在提交时已经拦过一次；这里兜住文本回退那条路，不让两条路给出不同的判定。
  const syntaxBroken = firstSyntaxErrorOf(
    (proposal.contract?.outcomes ?? []).flatMap(outcome => (
      (outcome?.acceptance?.examples ?? []).map(example => example?.input ?? '')
    )),
  )
  if (syntaxBroken !== null) {
    await reject(`契约里这条例子写错了：「${syntaxBroken.command}」—— shell 说：${syntaxBroken.error}。例子是平台要原样重跑的命令，引号、括号要配平；改对再提交。`)
    return
  }
  // 方案只能在“对齐这一步正等人交方案”时落地：状态和身份由命令目录判定。
  const refusal = commandRefusal({ command: 'submit_plan', room, by: COMMAND_BY.LEAD, stageIndex: 0 })
  if (refusal !== null) {
    await reject(refusal.text)
    return
  }
  // 目标点名的文件必须有一个归属：要么是这一步的产出（在工作包里），要么是输入（写进 plan.inputs）。
  // 平台不从文字猜“这是原图还是产出”，由规划师在方案里说；两边都没有就退回让他归类。
  // 真房：原图和检查脚本被当成“漏掉的产出”连退两次——因为当时没有“输入”这个字段。
  const repoRoot = typeof room.repoPath === 'string' && room.repoPath !== '' ? room.repoPath : ''
  const declaredInputs = Array.isArray(proposal.plan.inputs) ? proposal.plan.inputs : []
  // 输入必须真的存在：点了名却找不到，多半是路径写错，等执行官跑起来才发现就白烧一轮。
  const missingInputs = repoRoot === ''
    ? []
    : declaredInputs.filter(path => !existsSync(join(repoRoot, path)))
  if (missingInputs.length > 0) {
    await reject(`plan.inputs 里这些文件在仓库里找不到：${missingInputs.join('、')}；输入必须已经存在，路径按仓库根写。`)
    return
  }
  const named = goalPathsOf(room.goal).filter(path => (
    !declaredInputs.some(input => path === input || path.startsWith(`${input}/`))
  ))
  const planned = new Set(proposal.plan.stages.flatMap(stage => (
    Array.isArray(stage.packages) ? stage.packages : []
  ).flatMap(pkg => (Array.isArray(pkg.files) ? pkg.files : []).map(goalFileOf))))
  // 包里的文件可以是目录（`tools/`），按前缀算覆盖，不能只认一字不差的路径。
  const missingFiles = named.filter(path => !writesPath(planned, path))
  if (missingFiles.length > 0) {
    await reject(`目标里点名的这些文件既不在工作包里，也没写进 plan.inputs：${missingFiles.join('、')}。要写的放进工作包（包就是写边界），只读的写进 inputs；系统不猜。`)
    return
  }
  // 给规划师列可选模型之前先检查一遍：不检查就没有模型可选。
  const instances = await instancesAtNeed(engine)
  const byId = new Map(instances.map(item => [item.id, item]))
  // 退回时说清这台机器上能用什么：只说“找不到”会让同一个错再犯一次。
  const offered = () => instances
    .filter(item => item?.available !== false && (
      (typeof item?.models?.default === 'string' && item.models.default !== '') ||
      item?.models?.source === 'cli'
    ))
    .map(item => `${item.id}（${item.models?.default ? `默认模型 ${item.models.default}` : '模型由 CLI 决定'}）`)
    .join('；')
  // 模型名是这台机器的配置，不是规划的决定：写错或没写就用引擎的默认模型，直接改对，
  // 不为此退一轮。只有引擎找不到才退回——那会改变队伍本身。
  const modelNotes = new Map()
  const normalizeModel = member => {
    const instance = byId.get(member.engine)
    const optionIds = (Array.isArray(instance.models?.options) ? instance.models.options : [])
      .map(option => (typeof option === 'string' ? option : option?.id))
      .filter(id => typeof id === 'string' && id !== '')
    const defaultModel = typeof instance.models?.default === 'string' ? instance.models.default : ''
    const given = typeof member.model === 'string' ? member.model.trim() : ''
    if (given !== '' && (given === defaultModel || optionIds.includes(given))) return given
    const chosen = defaultModel !== '' ? defaultModel : (optionIds[0] ?? '')
    if (chosen !== '' && given !== chosen) {
      member.model = chosen
      modelNotes.set(member.name ?? member.engine, `${member.name ?? member.engine} 用 ${member.engine}/${chosen}`)
    }
    return chosen
  }
  // 这台机器只有一台能干活的引擎时，引擎名写错也直接改对：没有第二条路可选，
  // 退一轮只是多烧一次模型。有多台时引擎是规划真正的选择，写错要退。
  // “能干活的引擎”按同一份可用性规则算：装了但没有工具面或不会先问人的（claude/codex v1）不算。
  const ready = instances.filter(item => item?.available !== false && engineReady(item, { requireActing: true }))
  const workable = member => {
    const instance = byId.get(member.engine)
    return instance !== undefined && ready.includes(instance)
  }
  for (const member of proposal.crew.executors) {
    // 名字写错、或者写的是装了但这一版还不能动手的引擎（claude/codex v1），都按同一件事处理：
    // 这台机器只有一条路时直接改对并说明；有多条路时引擎是规划真正的选择，要退回。
    if (!workable(member)) {
      if (ready.length === 1) {
        member.engine = ready[0].id
        modelNotes.set(member.name ?? member.engine, `${member.name ?? member.engine} 用 ${ready[0].id}`)
      } else {
        await reject(`${byId.get(member.engine) === undefined ? `找不到引擎 ${member.engine}` : `${byId.get(member.engine).name ?? member.engine} 这一版还不能在工作室干活`}；这台机器上能用的是 ${offered()}。engine 只填引擎名，模型由引擎的默认值决定`)
        return
      }
    }
    normalizeModel(member)
  }
  const pool = verifierPool === undefined ? readVerifierPool() : verifierPool
  // 装好了但这一版还不能动手的引擎也是事实：说“只装了一家”会骗人。
  const idleNames = instances
    .filter(item => item?.available === true && !ready.includes(item))
    .map(item => item.name ?? item.id)
  const idleText = idleNames.length === 0 ? '' : `${idleNames.join('、')} 已装好，但现在还不能在工作室干活。`
  const needed = executorsNeeded(proposal.plan.stages)
  if (proposal.crew.executors.length !== needed) {
    await reject(needed === 1
      ? '这一版只有一块独立工作包，只留一位执行官。'
      : `方案里有 ${needed} 块互不重叠的工作包，需要 ${needed} 位执行官。`)
    return
  }
  if (needed > 1 && workspaceOf(room).capabilities().merge !== true) {
    await reject('这个工作文件夹不能合并改动；把工作包并成一位执行官能做的一步。')
    return
  }
  // 验收员由平台按阶段结构开：普通一位，高风险两位，优先和执行官不同的程序。
  // 规划师不再选，少一次猜、少一轮退回，也不会出现“两位却互相抵消”的局面。
  const verifierPlan = planVerifierCrew({
    stages: proposal.plan.stages,
    executors: proposal.crew.executors,
    instances,
    pool,
    prefer: room.verifierPreference ?? null,
  })
  if (verifierPlan.error !== undefined) {
    await reject(verifierPlan.error)
    return
  }
  const verifierCrew = verifierPlan.verifiers
  // 点名要用的验收员用不上时说出来，不悄悄换一个（评测会以为量的是那个模型）。
  const wantedVerifier = room.verifierPreference ?? null
  if (wantedVerifier !== null && !verifierCrew.some(item => item.engine === wantedVerifier.engine)) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `点名要用的验收员（${wantedVerifier.engine}）在这台机器上用不了；这一轮按规则挑了别的。`,
    })
  }
  const poolWarnings = []
  for (const verifier of verifierCrew) {
    // 平台按风险自己挑的小快模型不需要“没测过”的提醒：那是它的默认值，不是人的决定。
    const issue = verifierPoolIssue({
      pool,
      engine: verifier.engine,
      model: verifier.model,
      declared: verifier.fast === true,
    })
    if (issue.error !== undefined) { await reject(issue.error); return }
    if (issue.warning !== undefined) poolWarnings.push(issue.warning)
  }
  // 高风险入口：没有一位实测过的验收员，不在这一步上开工。
  // 探针是 qualify 的唯一来源；没有记录就先准备一位，或把这一步拆成低风险。
  if (verifierPlan.slots > 1 && !verifierCrew.some(verifier => verifier.basis === 'eligible')) {
    await reject('这一步是高风险，需要一位有实测记录的验收员；先准备一位，或把这一步拆成低风险。')
    return
  }
  if (verifierCrew.length < verifierPlan.slots) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `这一步是高风险，但只有 ${verifierCrew.length} 位可用的独立验收员；这一轮按现有成员验收。${idleText}`,
    })
  }
  if (verifierPlan.selfReview) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `验收员和执行官用的是同一个程序；这一轮照实记成同源复核，不算独立复核。${idleText}`,
    })
  }
  for (const warning of poolWarnings) store.appendMessage(roomId, { kind: 'system', text: warning })

  const added = []
  const rollback = async () => {
    for (const memberId of added.reverse()) {
      try {
        const current = store.readRoom(roomId)
        if (current !== null) await memberRemove.remove(current, { memberId })
      } catch {}
    }
  }
  const crew = []
  for (const executor of proposal.crew.executors) {
    const addedResult = await memberAdd.add(store.readRoom(roomId), {
      role: 'worker',
      name: executor.name ?? '',
      engine: executor.engine,
      model: executor.model,
    })
    if (addedResult?.ok !== true) {
      await rollback()
      await reject(addedResult?.error ?? '执行官没能开出来')
      return
    }
    added.push(addedResult.body.memberId)
    crew.push({ role: '执行官', ...executor, memberId: addedResult.body.memberId })
  }
  for (const verifier of verifierCrew) {
    const verifierResult = await memberAdd.add(store.readRoom(roomId), {
      role: 'verifier',
      name: verifier.name ?? '',
      engine: verifier.engine,
      model: verifier.model,
      // 低风险步骤派快模型验收：记在成员上，复核没跑完时平台要换回强模型再来。
      ...(verifier.fast === true ? { fast: true } : {}),
    })
    if (verifierResult?.ok !== true) {
      await rollback()
      await reject(verifierResult?.error ?? '验收员没能开出来')
      return
    }
    added.push(verifierResult.body.memberId)
    crew.push({ role: '验收员', ...verifier, memberId: verifierResult.body.memberId })
  }

  // 复核依据落成事实：哪一位验收员对应哪一类探针证据（实测过 / 次数不够 / 没有记录）。
  // 判定时按它标注“参考”，交付前由人决定要不要自己再核一次——不是派了又说它不算数。
  const reviewBasis = {}
  for (const verifier of crew) {
    if (verifier.role !== '验收员' || typeof verifier.basis !== 'string') continue
    reviewBasis[verifier.memberId] = { engine: verifier.engine, model: verifier.model, basis: verifier.basis }
  }
  // 风险等级随队伍一起落库：完成关要用它判“高风险有没有独立复核”。
  store.updateRound(roomId, current => {
    current.highRisk = verifierPlan.slots > 1
    if (Object.keys(reviewBasis).length > 0) current.reviewBasis = reviewBasis
    return { events: [] }
  })

  const current = store.readRoom(roomId)
  // 启动态只有规划师，房间的交付路径还指着规划师的只读副本；组队后改到第一位执行官的 worktree。
  const firstWorker = crew.find(item => item.role === '执行官')
  const workerPath = firstWorker === undefined ? '' : (current.worktrees?.[firstWorker.memberId] ?? '')
  if (typeof workerPath === 'string' && workerPath !== '') {
    store.updateRoom?.(roomId, roomNow => {
      roomNow.repoPath = workerPath
      const branch = roomNow.branches?.[firstWorker.memberId]
      if (typeof branch === 'string' && branch !== '') {
        roomNow.primaryBranch = branch
        // 复核副本按 room.branch 同步；启动态没有这个字段，组队后补上。
        roomNow.branch = branch
      }
      return { events: [] }
    })
  }
  const planForStages = {
    ...proposal.plan,
    contract: proposal.contract,
    stages: proposal.plan.stages.map(stage => ({
      title: stage.title,
      deliverable: stage.deliverable ?? '',
      behavior: stage.behavior === 'preserve' ? 'preserve' : 'change',
      ...(Array.isArray(stage.clauseIds) ? { clauseIds: stage.clauseIds } : {}),
      ...(Array.isArray(stage.packages)
        ? {
          packages: stage.packages.map(item => ({
            title: item.title,
            files: item.files ?? [],
            clauseIds: [...new Set((Array.isArray(item.clauseIds) ? item.clauseIds : []).map(String).filter(Boolean))],
          })),
        }
        : {}),
    })),
  }
  const built = buildStages({
    title: String(current.goal ?? '').trim() || current.name,
    plan: planForStages,
    align: true,
  })
  // 对齐这一步由方案本身收口；第一步工作阶段直接开跑。
  const stages = built.stages.map((stage, index) => (
    index === 0 ? { ...stage, state: STAGE_STATE.passed, passedAt: Date.now() } : stage
  ))
  const workIndex = stages.findIndex((stage, index) => index > 0 && stage.spine !== true)
  store.updateRound(roomId, round => {
    round.plan = planForStages
    round.stages = stages
    if (workIndex >= 0) activateStage(round, workIndex)
    return { events: [{ type: 'plan.applied', payload: { members: crew.map(item => item.memberId), stages: stages.length } }] }
  })
  // 有独立工作包时，这一轮按并行派发；单个包仍按流水线。orchestration 属于轮次。
  store.updateRound(roomId, current => {
    current.orchestration = needed > 1 ? 'parallel' : current.orchestration
    return { events: [] }
  })
  const crewText = crew.map(item => `${item.role} ${memberDisplayName(store.readRoom(roomId), item.memberId)}（${item.model}）`).join('、')
  store.appendMessage(roomId, { kind: 'system', text: `队伍已经开好：${crewText}。` })
  if (modelNotes.size > 0) {
    // 引擎和模型不是规划的决定：补成这台机器的实际值时说出来，别让房间以为原样生效了。
    store.appendMessage(roomId, { kind: 'system', text: `引擎和模型按这台机器补上了：${[...modelNotes.values()].join('、')}。` })
  }
  for (const warning of poolWarnings) {
    store.appendMessage(roomId, { kind: 'system', text: warning })
  }
  emit?.('room', store.readRoom(roomId))
  if (workIndex >= 0) {
    try {
      await live.startStage(store.readRoom(roomId), workIndex)
    } catch (error) {
      systemNotice({ store, roomId, text: '队伍开好了，但第一步没能开始；待处理。', error })
    }
  }
  }
  // 同一间房只跑一次组队；两个 submit_plan 同时到达时，第二个直接忽略。
  return async (roomId, result) => {
    if (applying.has(roomId)) return
    applying.add(roomId)
    try {
      return await apply(roomId, result)
    } finally {
      applying.delete(roomId)
    }
  }
}
