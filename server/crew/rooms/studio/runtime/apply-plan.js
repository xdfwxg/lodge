import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { buildStages } from '../../../room-types/studio.js'
import { workspaceOf } from '../runtime/workspace.js'
import { systemNotice } from '../../../notices.js'
import { deliverSystem } from '../../../system-delivery.js'
import { leadMemberOf } from '../../../room-members.js'
import { memberDisplayName } from '../../../members/labels.js'
import { activateStage } from '../plan/stage-transitions.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { roundGateOf } from '../round-gate.js'
import { instancesAtNeed } from '../../../instances.js'
import { probeVisionForTask, syncMemberVision, visionRequirementOf } from '../../../vision.js'
import { boundaryOf, sandboxFactsOf } from '../../../../../shared/round-boundary.js'
import { isAbsolutePath } from '../../../../../shared/crew-proposal.js'
import { decidePlan, preparePlan } from '../plan/plan-decision.js'
import { nextContractRevision } from '../../../contract-revision.js'
import { withStepIdentity } from '../../../rounds/step-identity.js'
import { queueStudioEffect } from '../effects/queue.js'
import { applyRoundChange } from '../../../rounds/command.js'

// 退回是平台在教规划师改：给三次机会再停下来问人。三次都改不对，说明不是措辞问题。
const rejectionLimit = 3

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
        const sent = await deliverSystem({
          store,
          roomId,
          memberId: lead.id,
          text: '这一轮的方案已经定过，新方案没有生效。要改这一步就调用 rewind 退回，或交给人决定重做；不要再用 submit_plan。',
          label: '方案重复提交提醒',
          send: (memberId, text, options) => sendToMember(roomId, memberId, text, options),
        })
        toldLead = sent.delivered === true || sent.queued === true
      } catch {}
    }
    store.appendMessage(roomId, {
      kind: 'system',
      text: lead === null || toldLead ? text : `${text}（没能通知规划师，它下一次提交还会撞上同一条规则。）`,
    })
    return
  }
  // 房间在等人回答规划师的问题：方案落地会把这个待答问题清掉，等于替人答了。
  // 只有方案被退回时的问题（带 planBlock）例外——那份问题就是等下一版方案来回答的。
  if (typeof room.openQuestion === 'string' && room.openQuestion.trim() !== '' &&
    (room.planBlock === null || room.planBlock === undefined)) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: '房间还在等你回答上面的问题；先回答，再让规划师提交方案。',
    })
    return
  }
  let instances = await instancesAtNeed(engine)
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
  const reject = async message => {
    const current = store.readRoom(roomId) ?? room
    const round = current.workRound ?? {}
    const count = Number(round.planRejections ?? 0) + 1
    // message 可以带两句：text 给规划师（带字段名和修法），plain 给房间（普通人的话）。
    // 对用户只说发生了什么、下一步做什么；plan.inputs 这类字段名不进主界面。
    const detail = typeof message === 'string' ? message : String(message?.text ?? '方案的格式不对')
    const plain = typeof message === 'object' && message !== null && typeof message.plain === 'string' && message.plain.trim() !== ''
      ? message.plain.trim()
      : '方案没有通过检查'
    applyRoundChange(store, roomId, now => {
      now.planRejections = count
      return { events: [{ type: 'plan.rejected', payload: { count, message: detail } }] }
    })
    const lead = leadMemberOf(current)
    const clean = detail.replace(/[。．.]+$/u, '')
    if (count < rejectionLimit && lead !== null && typeof sendToMember === 'function') {
      // 退回的时候把事实再给一遍：重试那一回合看不到开场的引擎清单，只写“不合规”它会再猜一次。
      // 这条必须送到：忙就排队，彻底送不到时留在房间里。
      // 这是给规划师的内部提示，不是房间文案：先拼好再交，避免被文案门禁当成用户可见的 text。
      const planReminder = [
        `队伍或方案还不合规：${clean}。`,
        `这台机器上能用的是 ${offered()}。engine 只填引擎名，模型不用写。`,
        `${workspaceFact()}改一版，再用 submit_plan 提交。`,
      ].join('')
      void deliverSystem({
        store,
        roomId,
        memberId: lead.id,
        text: planReminder,
        label: '方案修改提醒',
        send: (memberId, text, options) => sendToMember(roomId, memberId, text, options),
      }).catch(error => {
        systemNotice({ store, roomId, text: '方案修改提醒没有送到规划师；待处理。', error })
      })
      return
    }
    // 卡片要带上“谁能改”：规划师能改的给重试按钮，目标或机器的问题交给用户。
    const fix = typeof message === 'object' && ['planner', 'goal', 'machine'].includes(message?.fix)
      ? message.fix
      : 'planner'
    systemNotice({
      store,
      roomId,
      text: `方案还没通过：${plain}。这一轮先停在这里；在下面告诉规划师怎么改，它会再提交一版。`,
    })
    // 话说“等你看”，就要有一个看得见、回得了的入口：问题卡会拦住规划师再提交，
    // 用户回复时解除它并把话送到规划师手里，等于重新给一次组队机会。
    // openQuestion 和 planBlock 是轮次字段，只能走 updateRound（用 updateRoom 写会被守卫拒绝）。
    const waiting = applyRoundChange(store, roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = '方案还没通过：告诉规划师怎么改。'
      // 同一句原因又回来了：说明再交一版未必有用，卡片上要说出来。
      const repeated = typeof current.lastPlanBlock?.plain === 'string' && current.lastPlanBlock.plain === plain
      current.planBlock = { plain, fix, technical: clean, at: Date.now(), ...(repeated ? { repeated: true } : {}) }
      return { events: [{ type: 'question.asked', payload: { text: current.openQuestion } }] }
    })
    if (waiting !== null) emit?.('room', waiting)
  }

  if (result?.proposal === undefined) {
    await reject(result?.error ?? '方案的格式不对')
    return
  }
  let proposal = result.proposal
  // 方案只能在“对齐这一步正等人交方案”时落地：状态和身份由命令目录判定。
  const gate = roundGateOf({ room, action: 'plan.submit', by: COMMAND_BY.LEAD, stageIndex: 0 })
  if (gate.ok !== true) {
    await reject(gate.text)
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
    const waiting = applyRoundChange(store, roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = '这台机器的沙箱保护不完整：修好后再继续。'
      current.planBlock = {
        plain: `这台机器缺少 ${gaps.length} 项硬保证：${labels}。修好后再继续。`,
        fix: 'machine',
        technical: gaps.map(gap => gap.label ?? gap.id).join('、'),
        at: Date.now(),
      }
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
    const waiting = applyRoundChange(store, roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = '这台机器的保护还没检查过：检查完成后在这里回复继续。'
      current.planBlock = {
        plain: '这台机器的保护还没检查过，工作室不会在没检查的机器上开跑。',
        fix: 'machine',
        technical: 'sandbox readiness unchecked',
        at: Date.now(),
      }
      return { events: [{ type: 'question.asked', payload: { text: current.openQuestion } }] }
    })
    if (waiting !== null) emit?.('room', waiting)
  }
  // 要看图却没有一双能看的眼睛：不是规划师能改的措辞问题，也不是空画面；这一轮先停给人。
  // “还没确认”和“确认看不见”分开说：探测失败不能冒充这台机器没有眼睛。
  const stopForVision = async state => {
    const unknown = state === 'unknown'
    const text = unknown
      ? '这一步要看效果图，但这台机器上还没确认谁能看图。先检查这台机器上谁能看图，或把这一步改成只判文字和检查结果。'
      : '这一步要看效果图，但这台机器上没有能看图的验收员。先装一个能看图的模型，或把这一步改成只判文字和检查结果。'
    systemNotice({ store, roomId, text })
    const waiting = applyRoundChange(store, roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = text
      current.planBlock = {
        plain: unknown
          ? '这一步要看效果图，但这台机器上还没确认谁能看图。'
          : '这一步要看效果图，但这台机器上没有能看图的验收员。',
        fix: 'machine',
        technical: unknown ? '还没确认谁能看图' : '没有能看图的验收员',
        at: Date.now(),
      }
      return { events: [{ type: 'question.asked', payload: { text: current.openQuestion } }] }
    })
    if (waiting !== null) emit?.('room', waiting)
  }
  // 执行官要读输入里的图：没有能看的人，先停，不让人开工后再猜。
  const stopForWorkerVision = async state => {
    const unknown = state === 'unknown'
    const text = unknown
      ? '这一步的输入里有图，但这台机器上还没确认执行官能不能看图。先检查这台机器上谁能看图，或去掉视觉输入。'
      : '这一步的输入里有图，但这台机器上没有能看图的执行官。换一个能看图的模型，或去掉视觉输入。'
    systemNotice({ store, roomId, text })
    const waiting = applyRoundChange(store, roomId, current => {
      if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
      current.openQuestion = text
      current.planBlock = {
        plain: unknown
          ? '这一步的输入里有图，但还没确认执行官能不能看图。'
          : '这一步的输入里有图，但这台机器上没有能看图的执行官。',
        fix: 'machine',
        technical: unknown ? '还没确认执行官能不能看图' : '没有能看图的执行官',
        at: Date.now(),
      }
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
  // 目标点名的文件必须有一个归属：要么是这一步的产出（在工作包里），要么是输入（写进 plan.inputs）。
  // 平台不从文字猜“这是原图还是产出”，由规划师在方案里说；两边都没有就退回让他归类。
  // 真房：原图和检查脚本被当成“漏掉的产出”连退两次——因为当时没有“输入”这个字段。
  const repoRoot = typeof room.repoPath === 'string' && room.repoPath !== '' ? room.repoPath : ''
  const declaredInputs = Array.isArray(proposal.plan.inputs) ? proposal.plan.inputs : []
  // 输入必须真的存在：点了名却找不到，多半是路径写错，等执行官跑起来才发现就白烧一轮。
  const missingInputs = repoRoot === ''
    ? []
    : declaredInputs.filter(path => !isAbsolutePath(path)).filter(path => !existsSync(join(repoRoot, path)))
  const prepared = preparePlan({ proposal, instances })
  proposal = prepared.proposal
  if (prepared.pending.length > 0 && typeof engine?.ensureEngine === 'function') {
    const ensured = await Promise.all(prepared.pending.map(id => engine.ensureEngine(id)))
    const failed = ensured.find(item => item?.error !== undefined)
    if (failed !== undefined) {
      await reject(`${failed.error}；这台机器上能用的是 ${offered()}`)
      return
    }
    instances = await engine.instances()
  }
  // “谁需要眼睛”由契约决定：视觉输入归执行官，视觉交付只有被 evidence 要求盖住时才需要验收员看。
  const visionRequirement = visionRequirementOf({
    goal: room.goal,
    plan: proposal.plan,
    contract: proposal.contract,
  })
  // 方案里出现要看的结果时，先问这台机器上谁能看；否则组队只会按“没声明”当成看不见。
  instances = await probeVisionForTask({
    engine,
    instances,
    visual: visionRequirement.workerInput || visionRequirement.verifierEvidence,
  })
  // 探测结果写回了引擎事实；老成员的身体也要跟着更新，否则提示词还按“看不见”教它。
  const synced = syncMemberVision({ store, roomId, instances })
  if (synced !== null) emit?.('room', synced)

  const decision = decidePlan({
    room,
    proposal,
    instances,
    boundary,
    missingInputs,
    workspaceCapabilities: workspaceOf(room).capabilities(),
    visionRequirement,
  })
  if (decision.ok !== true) {
    if (decision.action === 'stop-gaps') {
      await stopForGaps(decision.gaps)
      return
    }
    if (decision.action === 'stop-unchecked') {
      await stopForUnchecked()
      return
    }
    if (decision.action === 'stop-vision') {
      await stopForVision(decision.visionState)
      return
    }
    if (decision.action === 'stop-worker-vision') {
      await stopForWorkerVision(decision.visionState)
      return
    }
    await reject(decision)
    return
  }
  proposal = decision.proposal
  const { needed, swaps, notices, verifiers: verifierCrew, highRisk, engineSites } = decision
  for (const text of notices) store.appendMessage(roomId, { kind: 'system', text })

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
  // 名字是给人看的标签：规划师不写时用角色名，引擎只决定谁来干，不变成成员名。
  const takenNames = new Set((store.readRoom(roomId)?.members ?? []).map(member => String(member.name ?? '').toLowerCase()))
  const nameFor = executor => {
    const base = String(executor.name ?? '').trim() || '执行官'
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

  const current = store.readRoom(roomId)
  // 启动态只有规划师，房间的交付路径还指着规划师的只读副本；组队后改到第一位执行官的 worktree。
  const firstWorker = crew.find(item => item.role === '执行官')
  const workerPath = firstWorker === undefined ? '' : (current.worktrees?.[firstWorker.memberId] ?? '')
  let contractRevision = null
  let workIndex = -1
  try {
    // 风险等级随队伍一起落库：开几位验收员由它决定。
    applyRoundChange(store, roomId, round => {
      round.highRisk = highRisk === true
      return { events: [] }
    })
    // 合同的第一版身份：哈希 + revision + 变更记录；计划从它推导，不另写一份契约。
    contractRevision = nextContractRevision({
      contract: proposal.contract,
      actor: 'planner',
      reason: '方案提交',
    })
    const planForStages = {
      ...proposal.plan,
      contract: contractRevision === null
        ? proposal.contract
        : {
          ...proposal.contract,
          revision: contractRevision.revision,
          hash: contractRevision.hash,
          parentHash: contractRevision.parentHash,
          changes: contractRevision.changes,
        },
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
    const stages = withStepIdentity({
      goalId: current.workRound?.goalId ?? current.activeRoundId ?? 'round',
      roundId: current.workRound?.id ?? current.activeRoundId ?? 'round',
      stages: built.stages,
      previousStages: current.stages,
      contractRevision: planForStages.contract?.revision ?? null,
    }).map((stage, index) => (
      index === 0 ? { ...stage, state: STAGE_STATE.passed, passedAt: Date.now() } : stage
    ))
    workIndex = stages.findIndex((stage, index) => index > 0 && stage.spine !== true)
    // 计划落库是这一拍的提交点：它和成员是同一件事。落不进去就把刚开出来的成员撤掉，
    // 但对齐的等待保留——下一版方案可以从干净状态再来，不会留下“有人没计划”的半间房。
    const committed = applyRoundChange(store, roomId, round => {
      round.plan = planForStages
      round.stages = stages
      // 方案落地：上一次停在等人的原因不再成立，卡片收掉。
      round.planBlock = null
      round.lastPlanBlock = null
      round.openQuestion = null
      // 界面房间停在“等你看合同”；评测/脚本房间平台校验后直接开工。
      round.contractApproval = current.approval === 'human' ? 'pending' : 'approved'
      // 开工前的边界卡：计划能写什么、这台机器的保护检查过没有，随轮次保存，界面和回执读同一份。
      // 引擎自己的控制面和开发网站分开写：它是引擎启动要连的，不是这轮干活要去的。
      round.boundary = { ...boundary, engineSites }
      // 有独立工作包时，这一轮按并行派发；单个包仍按流水线。编排和计划同一次提交。
      round.orchestration = needed > 1 ? 'parallel' : round.orchestration
      if (workIndex >= 0) activateStage(round, workIndex)
      return { events: [{ type: 'plan.applied', payload: { members: crew.map(item => item.memberId), stages: stages.length } }] }
    })
    if (committed === null) throw new Error('这一轮已经不在了')
  } catch (error) {
    await rollback()
    try {
      await reject({
        text: `方案没能落地：${String(error?.message ?? error).slice(0, 300)}`,
        plain: '方案没能落地，再试一次',
      })
    } catch {
      // 轮次本身写不进去时，至少留一条房间消息，别让这一拍静默消失。
      store.appendMessage(roomId, {
        kind: 'system',
        text: '方案没能落地；成员已经撤回，稍后再试一次。',
      })
    }
    return
  }
  // 计划已经落库，再把交付路径改到第一位执行官的 worktree。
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
  // 合同版本是事实，计划只是它的投影；平台自动批准只用于脚本/评测房间，
  // 界面房间的人批准由 approveContract 转换补上（下一刀）。
  if (contractRevision !== null) {
    const roundId = current.workRound?.id ?? current.activeRoundId ?? null
    if (roundId !== null) {
      try {
        const approvedAt = Date.now()
        store.appendFacts?.({
          roomId,
          roundId,
          actor: 'planner',
          facts: [
            {
              type: 'contract.proposed',
              idempotencyKey: `contract:${roundId}:${contractRevision.revision}:proposed`,
              payload: { ...contractRevision, planRevision: 1 },
            },
            ...(current.approval === 'human'
              ? []
              : [{
                type: 'contract.approved',
                idempotencyKey: `contract:${roundId}:${contractRevision.revision}:approved`,
                payload: { ...contractRevision, approvedBy: 'platform', approvedAt, planRevision: 1 },
              }]),
          ],
        })
      } catch (error) {
        systemNotice({ store, roomId, text: '合同的版本没能落账；这一步仍按方案继续。', error, show: false })
      }
    }
  }
  const crewText = crew.map(item => `${item.role} ${memberDisplayName(store.readRoom(roomId), item.memberId)}（${item.engine}）`).join('、')
  store.appendMessage(roomId, { kind: 'system', text: `队伍已经开好：${crewText}。` })
  for (const swap of swaps) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `规划师点的 ${swap.from} 在这间房里起不来：${swap.reason}；执行官改用 ${swap.to}。`,
    })
  }
  emit?.('room', store.readRoom(roomId))
  if (workIndex >= 0 && current.approval !== 'human') {
    const roundId = current.workRound?.id ?? current.activeRoundId ?? null
    try {
      const queued = await queueStudioEffect({
        store,
        live,
        roomId,
        roundId,
        kind: 'studio.dispatch',
        payload: { stageIndex: workIndex },
        dedupeKey: `studio.dispatch:${roundId}:${workIndex}:1`,
        fallback: () => {
          const current = store.readRoom(roomId)
          if (current !== null && current !== undefined) {
            const gate = roundGateOf({
              room: current,
              action: 'dispatch',
              by: COMMAND_BY.SYSTEM,
              stageIndex: workIndex,
            })
            if (gate.ok !== true) {
              systemNotice({ store, roomId, text: `第一步没有开始：${gate.text}` })
              return undefined
            }
          }
          return live.startStage(current, workIndex)
        },
      })
      if (queued.handled !== true && queued.queued !== true) {
        systemNotice({ store, roomId, text: '队伍开好了，但第一步没能开始；待处理。' })
      }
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
