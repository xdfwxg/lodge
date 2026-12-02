import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { engineReady } from '../../../../../shared/engine-readiness.js'
import { executorsNeeded, pathsOf, writesPath } from '../../../../../shared/crew-proposal.js'
import { isProofPath } from '../../../../../shared/proof.js'
import { buildStages } from '../../../room-types/studio.js'
import { workspaceOf } from '../runtime/workspace.js'
import { systemNotice } from '../../../notices.js'
import { leadMemberOf } from '../../../room-members.js'
import { memberDisplayName } from '../../../members/labels.js'
import { planVerifierCrew } from '../plan/verifier-crew.js'
import { activateStage } from '../plan/stage-transitions.js'
import { COMMAND_BY, commandRefusal } from '../../../../../shared/studio-commands.js'
import { instancesAtNeed } from '../../../instances.js'
import { boundaryOf, sandboxFactsOf, unsupportedGapsOf } from '../../../../../shared/round-boundary.js'
import { roomPolicyOf } from '../../../../../shared/room-policy.js'
import { controlHostsOf, engineFitReason, engineFitsRoom } from '../../../../../shared/engine-fit.js'
import { normalizeSites } from '../../../../../shared/egress-scope.js'

// 退回是平台在教规划师改：给三次机会再停下来问人。三次都改不对，说明不是措辞问题。
const rejectionLimit = 3

// 目标里点名的文件（带扩展名，或带目录）必须在某个工作包里：包就是写边界，
// 漏掉的文件会在回合结束时被当成越界退回，交付永远差一块。
// 路径词的取法和方案校验共用一份（`shared/crew-proposal.js` 的 `pathsOf`）。
const goalFileOf = value => String(value).trim().replace(/^\.\//, '').replace(/[.,。；;]+$/u, '')
export const goalPathsOf = goal => pathsOf(goal)

// 规划师提交的方案与队伍：先校验策略，再开通成员，最后把阶段接上并派第一步。
// 任何一步失败都不半建：已经开出来的成员撤掉，对齐继续等下一版。
export const createPlanApplier = ({ store, engine, live, emit, memberAdd, memberRemove, sendToMember = null }) => {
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
  let instances = await instancesAtNeed(engine)
  let byId = new Map(instances.map(item => [item.id, item]))
  // 退回时说清这台机器上能用什么：只说“找不到”会让同一个错再犯一次。
  // 只讲引擎：模型是引擎自己的事，列出来只会让它再写一遍。
  const offered = () => instances
    .filter(item => item?.available !== false)
    .map(item => item.id)
    .join('、')
  // 普通目录不能合并、也不能原地开第二位执行官：这是工作文件夹的事实，退回时一并给。
  const workspaceFact = () => (workspaceOf(room).capabilities().merge === true
    ? ''
    : '这个工作文件夹是普通目录：一步只能有一位执行官，工作包不能再拆。')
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
      // 退回的时候把事实再给一遍：重试那一回合看不到开场的引擎清单，只写“不合规”它会再猜一次。
      void sendToMember(roomId, lead.id, `队伍或方案还不合规：${clean}。这台机器上能用的是 ${offered()}。engine 只填引擎名，模型不用写。${workspaceFact()}改一版，再用 submit_plan 提交。`).catch(() => {})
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
  // 方案只能在“对齐这一步正等人交方案”时落地：状态和身份由命令目录判定。
  const refusal = commandRefusal({ command: 'submit_plan', room, by: COMMAND_BY.LEAD, stageIndex: 0 })
  if (refusal !== null) {
    await reject(refusal.text)
    return
  }
  // 这台机器明确做不到的硬保证，退回给规划师只会再撞一次：说清楚，停在这里等人修。
  const stopForGaps = async gaps => {
    const labels = gaps.map(gap => gap.label ?? gap.id).join('、')
    systemNotice({
      store,
      roomId,
      text: `这台机器缺少 ${gaps.length} 项硬保证：${labels}。工作室不能在没有这些保证的情况下开跑；这一轮先停在这里，修好沙箱后再继续。`,
    })
    const waiting = store.updateRound(roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = '这台机器的沙箱保护不完整：修好后再继续。'
      return { events: [{ type: 'question.asked', payload: { text: current.openQuestion } }] }
    })
    if (waiting !== null) emit?.('room', waiting)
  }
  // 没有报告（或报告来自别的后端）：不是“做不到”，但也不是“检查过”。先停，等机器检查完。
  const stopForUnchecked = async () => {
    systemNotice({
      store,
      roomId,
      text: '这台机器的保护还没检查过：工作室不在没有检查的机器上开跑；这一轮先停在这里，检查完成后再继续。',
    })
    const waiting = store.updateRound(roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = '这台机器的保护还没检查过：检查完成后在这里回复继续。'
      return { events: [{ type: 'question.asked', payload: { text: current.openQuestion } }] }
    })
    if (waiting !== null) emit?.('room', waiting)
  }
  // 边界事实只有一份：计划决定能写哪些文件，房间策略决定出网，机器的保护检查决定哪条保证不完整。
  const sandboxReady = typeof engine?.readiness === 'function' ? await engine.readiness().catch(() => null) : null
  const facts = sandboxFactsOf({
    capabilities: sandboxReady?.capabilities ?? null,
    backend: sandboxReady?.sandboxBackend ?? null,
  })
  const boundary = boundaryOf({ plan: proposal.plan, room, facts })
  const blockedBy = unsupportedGapsOf(boundary)
  if (blockedBy.length > 0) {
    await stopForGaps(blockedBy)
    return
  }
  // 没检查过不是“没问题”：工作室不在没有检查的机器上开跑，等检查落盘再继续。
  if (boundary.checked !== true) {
    await stopForUnchecked()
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
  // 证明清单不是产出也不是输入：执行官随交付写，规划师不用把它放进包或 inputs。
  const named = goalPathsOf(room.goal).filter(path => (
    !isProofPath(path) && !declaredInputs.some(input => path === input || path.startsWith(`${input}/`))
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
  // 规划师常把引擎写成 CLI 的名字（claude-code、pi-cli）：按这台机器上的实例清单归一化，
  // 前缀对得上且只有一台算认出来；对不上或对出两台就退回，仍然不猜。
  const canonicalEngine = name => {
    const text = String(name ?? '').trim()
    if (text === '' || byId.has(text)) return text
    const hits = instances.filter(item => {
      const id = String(item?.id ?? '')
      return id !== '' && (text.startsWith(`${id}-`) || text.startsWith(`${id}_`) || id.startsWith(`${text}-`))
    })
    return hits.length === 1 ? hits[0].id : text
  }
  // 先把名字归一化，再对还没接的引擎做一次登记：第一次真的要用时才跑，不在列表里预跑。
  for (const member of proposal.crew.executors) member.engine = canonicalEngine(member.engine)
  const pending = [...new Set(proposal.crew.executors
    .map(member => byId.get(member.engine))
    .filter(instance => instance?.state === 'unsupported' || instance?.state === 'unknown')
    .map(instance => instance.id))]
  if (pending.length > 0 && typeof engine?.ensureEngine === 'function') {
    const ensured = await Promise.all(pending.map(id => engine.ensureEngine(id)))
    const failed = ensured.find(item => item?.error !== undefined)
    if (failed !== undefined) {
      await reject(`${failed.error}；这台机器上能用的是 ${offered()}`)
      return
    }
    instances = await engine.instances()
    byId = new Map(instances.map(item => [item.id, item]))
  }
  // 引擎是规划真正的选择：写错就退回并列出这台机器上能用的，平台不代改（哪怕只有一台）。
  // 模型不在这里：每台引擎用自己的默认模型，产品不选、不验、不纠正。
  const ready = instances.filter(item => item?.available !== false && engineReady(item, { requireActing: true }))
  const workable = member => {
    const instance = byId.get(member.engine)
    return instance !== undefined && ready.includes(instance)
  }
  // 引擎归平台：规划师点名的是“我想用谁”，能不能用由房间等级和这台机器的事实决定。
  // 点得对就照用；点得不对（比如只连模型的房间里点了一台要连自家控制面的引擎）由平台换一台能开工的，
  // 并在时间线里说清换了谁、为什么——不悄悄换，也不为一件平台能决定的事退回规划师。
  const policy = roomPolicyOf(room)
  const swaps = []
  const fits = instance => engineFitsRoom(instance, policy, { role: 'worker' })
  for (const member of proposal.crew.executors) {
    if (!workable(member)) {
      await reject(`${byId.get(member.engine) === undefined ? `找不到引擎 ${member.engine}` : `${byId.get(member.engine).name ?? member.engine} 这一版还不能在工作室干活`}；这台机器上能用的是 ${offered()}。engine 只填引擎名`)
      return
    }
    const chosen = byId.get(member.engine)
    if (fits(chosen)) continue
    const replacement = ready.find(fits)
    if (replacement === undefined) {
      await reject(`${engineFitReason(chosen, policy, { role: 'worker' })}；这台机器上没有能在这一档开工的引擎。把房间等级改成标准，或换一台不需要自己控制面的引擎。`)
      return
    }
    swaps.push({ from: chosen.name ?? chosen.id, to: replacement.name ?? replacement.id, reason: engineFitReason(chosen, policy, { role: 'worker' }) })
    member.engine = replacement.id
  }
  // 装好了但这一版还不能动手的引擎也是事实：说“只装了一家”会骗人。
  const idleNames = instances
    .filter(item => item?.available === true && !ready.includes(item))
    .map(item => item.name ?? item.id)
  const idleText = idleNames.length === 0 ? '' : `${idleNames.join('、')} 已装好，但现在还不能在工作室干活。`
  const needed = executorsNeeded(proposal.plan.stages)
  if (workspaceOf(room).capabilities().merge !== true && proposal.crew.executors.length > 1) {
    await reject('这个工作文件夹是普通目录：一步只能有一位执行官；把工作包并成一位能做的一步')
    return
  }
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
    prefer: room.verifierPreference ?? null,
  })
  if (verifierPlan.error !== undefined) {
    await reject(verifierPlan.error)
    return
  }
  const verifierCrew = verifierPlan.verifiers
  // 边界卡上“引擎自己的控制面”这一行：只列这一轮真会用到的引擎，去重后交给同一份边界事实。
  const engineSites = normalizeSites([
    ...proposal.crew.executors.flatMap(member => controlHostsOf(byId.get(member.engine))),
    ...verifierCrew.flatMap(item => controlHostsOf(byId.get(item.engine))),
  ])
  // 点名要用的验收员用不上时说出来，不悄悄换一个（评测会以为量的是那个模型）。
  const wantedVerifier = room.verifierPreference ?? null
  if (wantedVerifier !== null && !verifierCrew.some(item => item.engine === wantedVerifier.engine)) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `点名要用的验收员（${wantedVerifier.engine}）在这台机器上用不了；这一轮按规则挑了别的。`,
    })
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

  // 组队发生在规划师自己的回合里：它自己在跑不算“房间在忙”。
  const ignoreBusy = [leadMemberOf(room)?.id].filter(id => typeof id === 'string' && id !== '')

  const added = []
  const rollback = async () => {
    for (const memberId of added.reverse()) {
      try {
        const current = store.readRoom(roomId)
        if (current !== null) await memberRemove.remove(current, { memberId }, { ignore: ignoreBusy })
      } catch {}
    }
  }
  // 名字是给人看的标签：规划师不写时用引擎自己的名字；重名加序号，房间才分得清谁是谁。
  const takenNames = new Set((store.readRoom(roomId)?.members ?? []).map(member => String(member.name ?? '').toLowerCase()))
  const nameFor = executor => {
    const base = String(executor.name ?? '').trim() || String(byId.get(executor.engine)?.name ?? executor.engine)
    let name = base
    let index = 2
    while (takenNames.has(name.toLowerCase())) {
      name = `${base}${index}`
      index += 1
    }
    takenNames.add(name.toLowerCase())
    return name
  }
  const crew = []
  // 组队发生在规划师自己的回合里：它自己在跑不算“房间在忙”。
  for (const executor of proposal.crew.executors) {
    const addedResult = await memberAdd.add(store.readRoom(roomId), {
      role: 'worker',
      name: nameFor(executor),
      engine: executor.engine,
    }, { ignore: ignoreBusy })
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
    }, { ignore: ignoreBusy })
    if (verifierResult?.ok !== true) {
      await rollback()
      await reject(verifierResult?.error ?? '验收员没能开出来')
      return
    }
    added.push(verifierResult.body.memberId)
    crew.push({ role: '验收员', ...verifier, memberId: verifierResult.body.memberId })
  }

  // 风险等级随队伍一起落库：开几位验收员由它决定。
  store.updateRound(roomId, current => {
    current.highRisk = verifierPlan.slots > 1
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
    // 开工前的边界卡：计划能写什么、这台机器的保护检查过没有，随轮次保存，界面和回执读同一份。
    // 引擎自己的控制面和开发网站分开写：它是引擎启动要连的，不是这轮干活要去的。
    round.boundary = { ...boundary, engineSites }
    if (workIndex >= 0) activateStage(round, workIndex)
    return { events: [{ type: 'plan.applied', payload: { members: crew.map(item => item.memberId), stages: stages.length } }] }
  })
  // 有独立工作包时，这一轮按并行派发；单个包仍按流水线。orchestration 属于轮次。
  store.updateRound(roomId, current => {
    current.orchestration = needed > 1 ? 'parallel' : current.orchestration
    return { events: [] }
  })
  const crewText = crew.map(item => `${item.role} ${memberDisplayName(store.readRoom(roomId), item.memberId)}（${item.engine}）`).join('、')
  store.appendMessage(roomId, { kind: 'system', text: `队伍已经开好：${crewText}。` })
  for (const swap of swaps) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `规划师点的 ${swap.from} 在这间房里起不来：${swap.reason}；执行官改用 ${swap.to}。`,
    })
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
